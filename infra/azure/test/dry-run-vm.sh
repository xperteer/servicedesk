#!/usr/bin/env bash
#
# Trockenlauf von servicedesk-vm.sh gegen eine Attrappe der Azure CLI (test/mock/az).
#
# Geprüft werden Ablauf, Reihenfolge, Wiederholbarkeit, der Umgang mit Geheimnissen und das Zusammenspiel
# mit dem Host (Einstellungen, erzeugte Skripte, Rückmeldungen) – nicht Azure selbst. Den Host bildet die
# Attrappe nach; wie infra/host/install.sh auf einem echten Ubuntu arbeitet, steht in docs/HOST.md.
# Voraussetzungen: bash, python3 mit PyYAML, git, tar.
#
#   infra/azure/test/dry-run-vm.sh        (oder: npm run test:infra)
#
# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
export MOCK_AZ_STATE
MOCK_AZ_STATE="$(mktemp -d)"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$MOCK_AZ_STATE" "$SCRATCH"' EXIT
export PATH="$HERE/mock:$PATH"
export SD_ASSUME_YES=1 SD_RETRY_INTERVAL=0 SD_STATE_ATTEMPTS=3 SD_STATE_INTERVAL=0 SD_HEALTH_INTERVAL=0 SD_HEALTH_ATTEMPTS=2
export MOCK_PLAIN_SECRET=1
# Der Trockenlauf darf weder eine lokale Einstellungsdatei noch Variablen der aufrufenden Shell übernehmen.
: >"$SCRATCH/leer.env"
export SD_SETTINGS_FILE="$SCRATCH/leer.env"
unset SD_APP_HOSTNAME SD_ADMIN_EMAILS SD_ENTRA_CLIENT_ID SD_ENTRA_CLIENT_SECRET SD_ROTATE_SECRETS SD_RESOURCE_GROUP SD_PREFIX SD_LOCATION \
  SD_DNS_LABEL SD_SSH_SOURCE SD_VM_SIZE SD_VM_DISK_GB SD_TLS_MODE SD_ACME_EMAIL SD_BACKUP_RETENTION_DAYS SD_MAX_UPLOAD_MB SD_LOG_LEVEL \
  SD_MAIL_MAILBOX SD_MAIL_TICKET_TAG SD_MAIL_SYNC_INTERVAL_SECONDS SD_MAIL_MAX_ATTACHMENTS_MB SD_MAIL_GRAPH_TENANT_ID SD_MAIL_GRAPH_CLIENT_ID SD_MAIL_GRAPH_CLIENT_SECRET \
  SD_PORTAL_HOSTNAME SD_PORTAL_APP_NAME SD_PORTAL_ENTRA_CLIENT_ID SD_PORTAL_ENTRA_CLIENT_SECRET

# Das Skript packt den eingecheckten Stand. Damit der Trockenlauf auch mit nicht eingecheckten Änderungen
# den aktuellen Stand prüft, arbeitet er auf einer Kopie des Arbeitsverzeichnisses (ohne Git).
COPY="$SCRATCH/repo"
mkdir -p "$COPY"
if git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  (cd "$REPO" && git ls-files -z --cached --others --exclude-standard | tar --null -T - -cf - 2>/dev/null) | tar -xf - -C "$COPY"
else
  tar -C "$REPO" --exclude=./node_modules --exclude=./.next --exclude=./.git -cf - . | tar -xf - -C "$COPY"
fi
SCRIPT="$COPY/infra/azure/servicedesk-vm.sh"
OTHER="$COPY/infra/azure/servicedesk-azure.sh"

PASSED=0
ok() {
  PASSED=$((PASSED + 1))
  printf '  ✓ %s\n' "$1"
}
fail() {
  printf '\n  ✗ %s\n' "$1" >&2
  [[ -f "$MOCK_AZ_STATE/last.out" ]] && tail -15 "$MOCK_AZ_STATE/last.out" >&2
  exit 1
}
run() { "$SCRIPT" "$@" >"$MOCK_AZ_STATE/last.out" 2>&1; }
calls() { grep -c -- "$1" "$MOCK_AZ_STATE/calls.log" || true; }
line_of() { grep -n -- "$1" "$MOCK_AZ_STATE/calls.log" | head -1 | cut -d: -f1; }
reset_log() { : >"$MOCK_AZ_STATE/calls.log"; }
fresh() {
  rm -rf "$MOCK_AZ_STATE"
  mkdir -p "$MOCK_AZ_STATE"
}
said() { grep -q -- "$1" "$MOCK_AZ_STATE/last.out"; }
# Wert aus den Einstellungen, die der (nachgebildete) Host zuletzt erhalten hat.
conf() { sed -n "s/^$1=//p" "$MOCK_AZ_STATE/host/install.conf"; }
# Zuletzt bzw. als n-tes auf dem Host ausgeführtes Skript.
last_script() { cat "$MOCK_AZ_STATE/runcmd/$(cat "$MOCK_AZ_STATE/host/runs").sh"; }
host_runs() { cat "$MOCK_AZ_STATE/host/runs" 2>/dev/null || echo 0; }
entra() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$MOCK_AZ_STATE/entra/app-$1" "$2"; }
# Was der (nachgebildete) Host nach der letzten erfolgreichen Installation behalten hat, z. B. host_kept mail_secret.
host_kept() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$MOCK_AZ_STATE/host/env" "$1"; }
blobs_left() { find "$MOCK_AZ_STATE/blob/deploy" -type f 2>/dev/null | wc -l | tr -d ' '; }
FQDN_PATTERN='^servicedesk-[0-9a-f]{8}\.germanywestcentral\.cloudapp\.azure\.com$'
APP_1="99999999-8888-7777-6666-000000000001"
SECRET_1="abc8Q~Echt.Wirkender_Schluessel-1"

echo "Erstbereitstellung"
run deploy || fail "deploy schlägt fehl"
ok "deploy läuft vollständig durch"
[[ "$(line_of '"signed-in-user"')" -lt "$(line_of '"group", "create"')" ]] || fail "Administrator muss vor dem ersten Anlegen feststehen"
[[ "$(calls '"provider", "show", "--namespace", "Microsoft.Compute"')" == "1" && "$(calls '"provider", "register"')" == "0" ]] || fail "Ressourcenanbieter werden nicht geprüft"
ok "klärt den Administrator und prüft die Ressourcenanbieter, bevor etwas angelegt wird"

python3 - "$MOCK_AZ_STATE/nsg/sd-vm-nsg" <<'PY' || fail "Firewall-Regeln falsch"
import json, sys
rules = json.load(open(sys.argv[1]))
assert set(rules) == {"web-http", "web-https"}, rules
assert rules["web-http"]["port"] == "80" and rules["web-https"]["port"] == "443", rules
PY
grep -q '"vm", "create".*"--nsg-rule", "NONE"' "$MOCK_AZ_STATE/calls.log" || fail "vm create ohne --nsg-rule NONE"
grep -q '"vm", "create".*"--authentication-type", "ssh"' "$MOCK_AZ_STATE/calls.log" || fail "vm create ohne SSH-Schlüssel"
grep -q '"vm", "create".*password' "$MOCK_AZ_STATE/calls.log" && fail "vm create mit Kennwort"
ok "von außen sind nur 80 und 443 offen; SSH bleibt gesperrt, Anmeldung nur mit Schlüssel"

FQDN="$(conf APP_HOSTNAME)"
[[ "$FQDN" =~ $FQDN_PATTERN ]] || fail "Adresse unerwartet: $FQDN"
grep -q "\"--web-redirect-uris\", \"https://${FQDN}/api/auth/callback\"" "$MOCK_AZ_STATE/calls.log" || fail "Umleitungs-URI passt nicht zur Adresse"
grep -q '"public-ip", "create".*"--sku", "Standard", "--allocation-method", "Static"' "$MOCK_AZ_STATE/calls.log" || fail "öffentliche Adresse nicht statisch"
ok "feste öffentliche Adresse mit DNS-Namen; Adresse des Hosts und Umleitungs-URI stimmen überein"

[[ "$(conf TLS_MODE)" == "auto" && "$(conf ENTRA_TENANT_ID)" == "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" && "$(conf ENTRA_CLIENT_ID)" == "$APP_1" ]] || fail "Einstellungen des Hosts falsch"
[[ "$(conf INITIAL_ADMIN_EMAILS)" == "stefan.test@xperteer.example" && "$(conf ACME_EMAIL)" == "stefan.test@xperteer.example" ]] || fail "Administrator nicht übernommen/kleingeschrieben"
[[ "$(conf ENTRA_AUTO_PROVISION)" == "false" && "$(conf ROTATE_DB_PASSWORD)" == "0" ]] || fail "Vorgaben falsch"
grep -q "\"servicedeskEntraAppId=${APP_1}\"" "$MOCK_AZ_STATE/calls.log" || fail "App-Registrierung wird nicht an der Ressourcengruppe vermerkt"
ok "Host erhält Adresse, Mandant, Client-ID und den ersten Administrator (kleingeschrieben)"
[[ "$(conf ENTRA_CLIENT_SECRET)" == "$SECRET_1" && "$(entra "$APP_1" 'len(d["secrets"])')" == "1" ]] || fail "Clientschlüssel fehlt beim ersten Einrichten"
ok "ein neuer Host bekommt genau einen neuen Clientschlüssel"

[[ "$(conf BACKUP_URL)" =~ ^https://sdvm[0-9a-f]{8}\.blob\.core\.windows\.net/backup$ && "$(conf BACKUP_PREFIX)" == "sd-vm" ]] || fail "Sicherungsziel falsch: $(conf BACKUP_URL)"
[[ "$(conf BACKUP_SAS)" == *"si=servicedesk-host"* && "$(conf BACKUP_SAS)" != *"sp="* ]] || fail "Die Sicherung muss die Zugriffsrichtlinie verwenden"
python3 - "$MOCK_AZ_STATE" <<'PY' || fail "Zugriffsrichtlinie oder Aufbewahrung falsch"
import json, os, sys
state = sys.argv[1]
policy = json.load(open(os.path.join(state, "sas-policy", "backup-servicedesk-host")))
assert policy["permissions"] == "c", policy  # nur anlegen: nicht lesen, überschreiben oder löschen
lifecycle = json.load(open(os.path.join(state, "lifecycle", os.listdir(os.path.join(state, "lifecycle"))[0])))
rules = {r["definition"]["filters"]["prefixMatch"][0]: r["definition"]["actions"]["baseBlob"]["delete"]["daysAfterModificationGreaterThan"] for r in lifecycle["rules"]}
assert rules == {"backup/": 30, "deploy/": 1}, rules
PY
ok "Sicherung: Der Host darf nur neue Sicherungen anlegen; Aufbewahrung 30 Tage"

SCRIPT_1="$(last_script)"
# shellcheck disable=SC2016  # $D soll hier wörtlich stehen: Es wird erst auf dem Host aufgelöst.
[[ "$SCRIPT_1" == *"MODE=config"* && "$SCRIPT_1" == *"sp=r"* && "$SCRIPT_1" == *'--config "$D/install.conf"'* ]] || fail "Skript für den Host unerwartet"
[[ "$SCRIPT_1" == *"trap 'rm -rf \"\$D\"' EXIT"* ]] || fail "Der Host räumt die geladenen Dateien nicht auf"
[[ "$(host_runs)" == "1" ]] || fail "Die Installation wurde nicht genau einmal gestartet"
ok "Host lädt Anwendung und Einstellungen mit einer Signatur, die nur lesen darf, und räumt danach auf"
tar -tzf "$MOCK_AZ_STATE/uploaded/source.tar.gz" >"$SCRATCH/inhalt.txt"
{ grep -q '^\./infra/host/install\.sh$' "$SCRATCH/inhalt.txt" && grep -q '^\./\.release$' "$SCRATCH/inhalt.txt" && grep -q '^\./package-lock\.json$' "$SCRATCH/inhalt.txt"; } || fail "Archiv unvollständig"
grep -qE '(^|/)(node_modules|\.next|\.git)(/|$)|settings\.env$|/\.env$' "$SCRATCH/inhalt.txt" && fail "Archiv enthält lokale Dateien"
ok "das Archiv enthält die Anwendung samt Installationsskript, aber keine lokalen Dateien"
[[ "$(blobs_left)" == "0" ]] || fail "hochgeladene Dateien wurden nicht gelöscht"
[[ -z "$(find "${TMPDIR:-/tmp}" -maxdepth 2 -name install.conf -newer "$SCRATCH/leer.env" 2>/dev/null)" ]] || fail "temporäre Datei mit Einstellungen wurde nicht gelöscht"
ok "hochgeladene Dateien und temporäre Dateien mit Geheimnissen sind gelöscht"
grep -q "U3RvcmFnZUtleQ==" "$MOCK_AZ_STATE/calls.log" && fail "Schlüssel des Speicherkontos steht auf einer Befehlszeile"
grep -q "Echt.Wirkender" "$MOCK_AZ_STATE/calls.log" && fail "Clientschlüssel steht auf einer Befehlszeile"
grep -qE "Echt.Wirkender|U3RvcmFnZUtleQ|Signatur" "$MOCK_AZ_STATE/last.out" && fail "Geheimnis erscheint in der Ausgabe"
ok "keine Geheimnisse auf Befehlszeilen oder in der Ausgabe"
{ said "SERVICEDESK_INSTALL_OK" && said "antwortet (Zertifikat gültig"; } || fail "Rückmeldung des Hosts oder Erreichbarkeit fehlt in der Ausgabe"
ok "zeigt die Rückmeldung des Hosts und prüft die Erreichbarkeit von außen"

echo "Wiederholter Lauf"
reset_log
run deploy || fail "zweiter deploy schlägt fehl"
for created in '"vm", "create"' '"storage", "account", "create"' '"group", "create"' '"public-ip", "create"' '"nsg", "create"' '"ad", "app", "create"' '"credential", "reset"'; do
  [[ "$(calls "$created")" == "0" ]] || fail "wiederholter Lauf legt erneut an: $created"
done
[[ -z "$(conf ENTRA_CLIENT_SECRET)" && "$(entra "$APP_1" 'len(d["secrets"])')" == "1" ]] || fail "wiederholter Lauf erzeugt einen neuen Clientschlüssel"
ok "wiederholter Lauf legt nichts doppelt an; der Clientschlüssel bleibt auf dem Host"
[[ "$(calls '"policy", "create", "--container-name", "backup"')" == "1" && "$(calls '"policy", "update"')" == "0" && "$(calls '"policy", "show"')" == "0" ]] || fail "Zugriffsrichtlinie wird nicht mit „policy create“ verlängert"
ok "die Zugriffsrichtlinie der Sicherung wird bei jedem Lauf verlängert („policy create“ legt an oder ersetzt)"

echo "Clientschlüssel und Kennwörter"
reset_log
rm -f "$MOCK_AZ_STATE/host/env"
RUNS_BEFORE="$(host_runs)"
run deploy || fail "deploy auf einem Host ohne Clientschlüssel schlägt fehl"
[[ "$(($(host_runs) - RUNS_BEFORE))" == "2" && "$(calls '"credential", "reset"')" == "1" ]] || fail "fehlender Clientschlüssel wird nicht in einem zweiten Anlauf nachgeliefert"
[[ "$(conf ENTRA_CLIENT_SECRET)" == "abc8Q~Echt.Wirkender_Schluessel-2" && "$(entra "$APP_1" '[s["keyId"] for s in d["secrets"]]')" == "['key-2']" ]] || fail "alter Clientschlüssel wurde nicht entfernt"
ok "kennt der Host keinen Clientschlüssel, wird einer erzeugt und nachgeliefert; der frühere wird entfernt"
reset_log
SD_ROTATE_SECRETS=1 run deploy || fail "deploy mit SD_ROTATE_SECRETS schlägt fehl"
[[ "$(conf ROTATE_DB_PASSWORD)" == "1" && "$(conf ENTRA_CLIENT_SECRET)" == "abc8Q~Echt.Wirkender_Schluessel-3" ]] || fail "Erneuerung kommt nicht beim Host an"
[[ "$(entra "$APP_1" '[s["keyId"] for s in d["secrets"]]')" == "['key-3']" ]] || fail "nach der Erneuerung sind alte Clientschlüssel noch gültig"
[[ "$(line_of '"credential", "delete"')" -gt "$(line_of '"run-command", "invoke"')" ]] || fail "alter Schlüssel wurde vor der Installation entfernt"
ok "SD_ROTATE_SECRETS=1: neues Datenbankkennwort und neuer Clientschlüssel; alte Schlüssel erst nach Erfolg entfernt"
reset_log
MOCK_INSTALL_FAILS=1 SD_ROTATE_SECRETS=1 run deploy && fail "fehlgeschlagene Installation muss zum Abbruch führen"
{ said "next build" && said "arbeitet unverändert weiter"; } || fail "Fehlermeldung des Hosts wird nicht gezeigt"
[[ "$(calls '"credential", "delete"')" == "0" && "$(entra "$APP_1" 'len(d["secrets"])')" == "2" ]] || fail "nach einem Fehlschlag wurde der bisherige Clientschlüssel entfernt"
[[ "$(blobs_left)" == "0" ]] || fail "nach einem Fehlschlag bleiben hochgeladene Dateien liegen"
ok "scheitert die Installation: Meldung des Hosts sichtbar, bisheriger Clientschlüssel bleibt gültig, Ablage geleert"
run deploy || fail "deploy nach einem Fehlschlag schlägt fehl"
MOCK_INSTALL_FAILS=conflict run update && fail "fehlgeschlagene Installation muss zum Abbruch führen"
{ said "Conflicting peer dependency" && said "Die Installation auf dem Host ist fehlgeschlagen"; } || fail "Fehlschlag mit dem Wort „Conflict“ in der Ausgabe wird falsch gedeutet"
said "läuft noch ein anderer Befehl" && fail "Fehlschlag der Installation wird als belegter Host gemeldet"
ok "ein Fehlschlag wird nicht mit einem belegten Host verwechselt, auch wenn die Ausgabe „Conflict“ enthält"
reset_log
RUNS_BEFORE="$(host_runs)"
MOCK_TRANSIENT_ERROR="storage blob upload" run update && fail "fehlgeschlagenes Hochladen muss zum Abbruch führen"
{ said "konnte nicht in das Speicherkonto" && [[ "$(host_runs)" == "$RUNS_BEFORE" ]]; } || fail "nach fehlgeschlagenem Hochladen wurde der Host trotzdem angestoßen"
ok "scheitert das Hochladen, wird abgebrochen, bevor der Host angestoßen wird"
SD_ROTATE_SECRETS=true run deploy && fail "ungültiges SD_ROTATE_SECRETS muss abgelehnt werden"
[[ "$(host_runs)" == "$RUNS_BEFORE" ]] || fail "ungültige Einstellung erreicht den Host"
SD_ENTRA_AUTO_PROVISION=1 run deploy || fail "SD_ENTRA_AUTO_PROVISION=1 wird nicht angenommen"
[[ "$(conf ENTRA_AUTO_PROVISION)" == "true" ]] || fail "SD_ENTRA_AUTO_PROVISION=1 kommt nicht als true beim Host an"
run deploy || fail "deploy schlägt fehl"
ok "Einstellungen werden vorab geprüft und einheitlich an den Host gegeben"
SD_ENTRA_CLIENT_ID=12345678-aaaa-bbbb-cccc-1234567890ab SD_ENTRA_CLIENT_SECRET="mit'Hochkomma" run deploy && fail "Clientschlüssel mit nicht unterstützten Zeichen muss abgelehnt werden"
said "ENTRA_CLIENT_SECRET enthält Zeichen" || fail "Hinweis auf nicht unterstützte Zeichen fehlt"
reset_log
SD_ENTRA_CLIENT_ID=12345678-aaaa-bbbb-cccc-1234567890ab SD_ENTRA_CLIENT_SECRET="vorgegeben8Q~Schluessel" run deploy || fail "deploy mit vorgegebener App-Registrierung schlägt fehl"
[[ "$(conf ENTRA_CLIENT_ID)" == "12345678-aaaa-bbbb-cccc-1234567890ab" && "$(conf ENTRA_CLIENT_SECRET)" == "vorgegeben8Q~Schluessel" && "$(calls '"ad", "app"')" == "0" ]] || fail "vorgegebene App-Registrierung nicht übernommen"
said "/api/auth/callback" || fail "Umleitungs-URI wird nicht genannt"
ok "vorgegebene App-Registrierung: übernommen, nichts in Entra ID verändert, Umleitungs-URI genannt"
run deploy || fail "Rückkehr zur eigenen App-Registrierung schlägt fehl"

echo "Robustheit"
MOCK_RUN_BUSY=1 run deploy && fail "belegter Host muss zum Abbruch führen"
said "läuft noch ein anderer Befehl" || fail "Hinweis auf den belegten Host fehlt"
ok "läuft auf dem Host noch ein Befehl: verständlicher Abbruch"
python3 - "$MOCK_AZ_STATE/vm/sd-vm" <<'PY'
import json, sys
machine = json.load(open(sys.argv[1])); machine["power"] = "VM deallocated"; json.dump(machine, open(sys.argv[1], "w"))
PY
reset_log
run status || fail "status einer angehaltenen Maschine schlägt fehl"
{ said "VM deallocated" && said "az vm start"; } || fail "status nennt den Zustand der angehaltenen Maschine nicht"
for command in "logs web" "backup" "run uptime" "restore"; do
  # shellcheck disable=SC2086  # mehrere Wörter sind hier gewollt
  run $command && fail "„$command“ auf einer angehaltenen Maschine muss abbrechen"
  said "ist angehalten" || fail "„$command“ erklärt die angehaltene Maschine nicht"
done
[[ "$(calls '"run-command", "invoke"')" == "0" && "$(calls '"vm", "start"')" == "0" ]] || fail "Abfragen starten eine angehaltene Maschine oder stoßen den Host an"
ok "angehaltene Maschine: status nennt den Zustand; logs, backup, run und restore brechen mit Hinweis ab"
run deploy || fail "deploy mit angehaltener Maschine schlägt fehl"
{ [[ "$(calls '"vm", "start"')" == "1" ]] && said "wird gestartet"; } || fail "angehaltene Maschine wird nicht gestartet"
ok "eine angehaltene Maschine wird gestartet"
MOCK_VM_STATE=Failed run deploy && fail "fehlgeschlagene Maschine muss zum Abbruch führen"
said "Zustand „Failed“" || fail "Zustand der Maschine wird nicht gemeldet"
ok "Maschine im Zustand „Failed“: Abbruch mit Hinweis"
MOCK_HEALTH=000 run deploy || fail "nicht erreichbare Adresse darf deploy nicht scheitern lassen"
{ said "antwortet von hier aus noch nicht" && said "Zertifikat wird beim ersten Start angefordert"; } || fail "Hinweis zur Erreichbarkeit fehlt"
ok "Adresse noch nicht erreichbar: Hinweis auf das Zertifikat statt Abbruch"
reset_log
SD_SSH_SOURCE=203.0.113.7 run deploy || fail "deploy mit SD_SSH_SOURCE schlägt fehl"
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert r["ssh"] == {"priority": 200, "port": "22", "source": ["203.0.113.7"]}, r' "$MOCK_AZ_STATE/nsg/sd-vm-nsg" || fail "SSH-Regel falsch"
run deploy || fail "deploy ohne SD_SSH_SOURCE schlägt fehl"
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert "ssh" not in r, r' "$MOCK_AZ_STATE/nsg/sd-vm-nsg" || fail "SSH-Regel bleibt bestehen"
ok "SD_SSH_SOURCE öffnet SSH nur für die genannte Adresse; ohne die Angabe wird wieder gesperrt"
reset_log
SD_ALLOWED_SOURCES=203.0.113.7,198.51.100.0/24 MOCK_HEALTH=000 run deploy || fail "deploy mit SD_ALLOWED_SOURCES schlägt fehl"
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert r["web-https"]["source"] == ["203.0.113.7", "198.51.100.0/24"] and r["web-http"]["source"] == ["Internet"], r' "$MOCK_AZ_STATE/nsg/sd-vm-nsg" || fail "Zugriffsbeschränkung falsch"
said "auf bestimmte Adressen beschränkt" || fail "Hinweis zur Zugriffsbeschränkung fehlt"
run deploy || fail "deploy ohne SD_ALLOWED_SOURCES schlägt fehl"
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert r["web-https"]["source"] == ["Internet"], r' "$MOCK_AZ_STATE/nsg/sd-vm-nsg" || fail "Zugriffsbeschränkung bleibt bestehen"
ok "SD_ALLOWED_SOURCES beschränkt die Anwendung (443) auf die genannten Adressen; Port 80 bleibt für das Zertifikat offen"
SD_ALLOWED_SOURCES="büro" run deploy && fail "ungültige Zugriffsbeschränkung muss abgelehnt werden"
SD_ALLOWED_SOURCES="203.0.113.7,2001:db8::/32" run deploy && fail "IPv6-Angaben müssen abgelehnt werden (der Host hat nur IPv4)"
RUNS_BEFORE="$(host_runs)"
SD_MAX_UPLOAD_MB=999 run deploy && fail "Upload-Grenze außerhalb des zulässigen Bereichs muss abgelehnt werden"
SD_LOG_LEVEL=laut run deploy && fail "unbekannte Protokollstufe muss abgelehnt werden"
[[ "$(host_runs)" == "$RUNS_BEFORE" ]] || fail "ungültige Einstellungen der Anwendung erreichen den Host"
SD_SSH_SOURCE="überall" run deploy && fail "ungültige SSH-Quelle muss abgelehnt werden"
SD_VM_DISK_GB=8 run deploy && fail "zu kleiner Datenträger muss abgelehnt werden"
SD_DNS_LABEL="Groß_Schreibung" run deploy && fail "ungültiger DNS-Name muss abgelehnt werden"
ok "ungültige Einstellungen werden abgelehnt, bevor etwas geschieht"
SD_MAX_UPLOAD_MB=50 SD_LOG_LEVEL=debug SD_BACKUP_RETENTION_DAYS=90 SD_ENTRA_AUTO_PROVISION=true run deploy || fail "deploy mit geänderten Einstellungen schlägt fehl"
[[ "$(conf MAX_UPLOAD_MB)" == "50" && "$(conf LOG_LEVEL)" == "debug" && "$(conf ENTRA_AUTO_PROVISION)" == "true" ]] || fail "geänderte Einstellungen kommen nicht beim Host an"
grep -q '"daysAfterModificationGreaterThan": 90' "$MOCK_AZ_STATE"/lifecycle/* || fail "Aufbewahrung nicht übernommen"
ok "geänderte Einstellungen (Upload-Grenze, Protokollstufe, Aufbewahrung) werden angewendet"

echo "Eigene Domain"
reset_log
SD_APP_HOSTNAME=servicedesk.xperteer.example MOCK_HEALTH=000 run deploy || fail "deploy mit eigener Domain schlägt fehl"
[[ "$(conf APP_HOSTNAME)" == "servicedesk.xperteer.example" ]] || fail "eigene Domain kommt nicht beim Host an"
grep -q '"--web-redirect-uris", "https://servicedesk.xperteer.example/api/auth/callback"' "$MOCK_AZ_STATE/calls.log" || fail "Umleitungs-URI folgt der eigenen Domain nicht"
said "servicedesk.xperteer.example CNAME servicedesk-" || fail "nötiger DNS-Eintrag wird nicht genannt"
ok "eigene Domain: Host und Umleitungs-URI folgen ihr; der nötige DNS-Eintrag wird genannt"
run deploy || fail "Rückkehr zur Azure-Adresse schlägt fehl"

echo "E-Mail-Anbindung"
MAIL_APP="abcdef01-2345-6789-abcd-ef0123456789"
MAIL_SECRET="mail8Q~Eigener.Schluessel_fuer-das-Postfach"
[[ "$(grep -c '^MAIL_' "$MOCK_AZ_STATE/host/install.conf" || true)" == "0" ]] || fail "ohne SD_MAIL_MAILBOX erhält der Host MAIL_-Angaben"
{ said "E-Mail-Postfach:      ausgeschaltet" && said "E-Mail:  ausgeschaltet"; } || fail "ausgeschaltete E-Mail-Anbindung wird nicht genannt"
said "docs/MAIL.md" && fail "Hinweis auf docs/MAIL.md ohne Postfach"
ok "ohne SD_MAIL_MAILBOX: keine MAIL_-Angaben für den Host, die Übersicht nennt die Anbindung als ausgeschaltet"
reset_log
RUNS_BEFORE="$(host_runs)"
SD_MAIL_MAILBOX="kein-postfach" run deploy && fail "ungültige Postfachadresse muss abgelehnt werden"
said "SD_MAIL_MAILBOX" || fail "Meldung nennt SD_MAIL_MAILBOX nicht"
SD_MAIL_MAILBOX="support@xperteer" run deploy && fail "Postfachadresse ohne Domainendung muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_TICKET_TAG=sd run deploy && fail "Ticketkürzel in Kleinbuchstaben muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_TICKET_TAG=VIELZULANG run deploy && fail "zu langes Ticketkürzel muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_SYNC_INTERVAL_SECONDS=10 run deploy && fail "Abrufintervall unter 30 Sekunden muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_MAX_ATTACHMENTS_MB=500 run deploy && fail "zu große Anhangsgrenze muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID=keine-guid SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy && fail "Anwendungs-ID, die keine GUID ist, muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy && fail "Clientschlüssel ohne Anwendungs-ID muss abgelehnt werden"
said "SD_MAIL_GRAPH_CLIENT_ID" || fail "Meldung nennt SD_MAIL_GRAPH_CLIENT_ID nicht"
grep -q "Eigener.Schluessel" "$MOCK_AZ_STATE/last.out" && fail "Fehlermeldung gibt den Clientschlüssel aus"
[[ ! -s "$MOCK_AZ_STATE/calls.log" && "$(host_runs)" == "$RUNS_BEFORE" ]] || fail "ungültige E-Mail-Einstellungen führen zu Aufrufen in Azure oder erreichen den Host"
ok "ungültige E-Mail-Einstellungen (Adresse, Kürzel, Intervall, Grenze, Registrierung) werden abgelehnt, bevor etwas geschieht"
reset_log
SD_MAIL_MAILBOX=Support@Xperteer.Example run deploy || fail "deploy mit SD_MAIL_MAILBOX schlägt fehl"
[[ "$(conf MAIL_MAILBOX)" == "support@xperteer.example" && "$(conf MAIL_TICKET_TAG)" == "SD" && "$(conf MAIL_SYNC_INTERVAL_SECONDS)" == "60" && "$(conf MAIL_MAX_ATTACHMENTS_MB)" == "20" ]] || fail "Postfach oder Vorgaben kommen nicht beim Host an"
[[ "$(grep -c '^MAIL_GRAPH_' "$MOCK_AZ_STATE/host/install.conf" || true)" == "0" ]] || fail "ohne eigene Registrierung erhält der Host MAIL_GRAPH_-Angaben"
grep -qE '^MAIL_(GRAPH|LOGIN)_BASE_URL=' "$MOCK_AZ_STATE/host/install.conf" && fail "Testeinstellungen (Basisadressen) gelangen zum Host"
ok "SD_MAIL_MAILBOX: Der Host erhält das Postfach (kleingeschrieben) und die Vorgaben; es gilt die App-Registrierung der Anmeldung"
[[ "$(calls '"permission"')" == "0" && "$(calls 'Mail\.')" == "0" && "$(calls '"credential", "reset"')" == "0" ]] || fail "deploy verändert Berechtigungen oder Schlüssel der App-Registrierung"
{ said "E-Mail-Postfach:      support@xperteer.example" && said "Postfach support@xperteer.example, App-Registrierung ${APP_1}" && said "docs/MAIL.md"; } || fail "Übersicht oder Hinweis auf docs/MAIL.md fehlt"
ok "deploy erteilt der App-Registrierung keine Graph-Berechtigung, nennt das Postfach und verweist auf docs/MAIL.md"
reset_log
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_TICKET_TAG=HELP SD_MAIL_SYNC_INTERVAL_SECONDS=120 SD_MAIL_MAX_ATTACHMENTS_MB=10 \
  SD_MAIL_GRAPH_TENANT_ID=kunde.onmicrosoft.com SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy || fail "deploy mit eigener Registrierung für das Postfach schlägt fehl"
[[ "$(conf MAIL_TICKET_TAG)" == "HELP" && "$(conf MAIL_SYNC_INTERVAL_SECONDS)" == "120" && "$(conf MAIL_MAX_ATTACHMENTS_MB)" == "10" && "$(conf MAIL_GRAPH_TENANT_ID)" == "kunde.onmicrosoft.com" ]] || fail "geänderte E-Mail-Einstellungen kommen nicht beim Host an"
[[ "$(conf MAIL_GRAPH_CLIENT_ID)" == "$MAIL_APP" && "$(conf MAIL_GRAPH_CLIENT_SECRET)" == "$MAIL_SECRET" && "$(host_kept mail_secret)" == "$MAIL_SECRET" ]] || fail "eigene Registrierung oder ihr Schlüssel kommen nicht beim Host an"
grep -q "Eigener.Schluessel" "$MOCK_AZ_STATE/calls.log" && fail "Clientschlüssel des Postfachs steht auf einer Befehlszeile"
grep -q "Eigener.Schluessel" "$MOCK_AZ_STATE/last.out" && fail "Clientschlüssel des Postfachs erscheint in der Ausgabe"
said "App-Registrierung ${MAIL_APP}" || fail "die Übersicht nennt die eigene Registrierung nicht"
[[ "$(blobs_left)" == "0" ]] || fail "hochgeladene Einstellungen wurden nicht gelöscht"
ok "eigene App-Registrierung für das Postfach: Angaben und Schlüssel erreichen den Host – nie über Befehlszeile oder Ausgabe"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" run deploy || fail "deploy ohne erneute Angabe des Schlüssels schlägt fehl"
[[ -z "$(conf MAIL_GRAPH_CLIENT_SECRET)" && "$(conf MAIL_GRAPH_CLIENT_ID)" == "$MAIL_APP" && "$(host_kept mail_secret)" == "$MAIL_SECRET" ]] || fail "der Schlüssel des Postfachs bleibt nicht auf dem Host"
ok "ohne erneute Angabe bleibt der Schlüssel des Postfachs auf dem Host (gleiche Registrierung)"
reset_log
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="abcdef01-2345-6789-abcd-000000000000" run deploy && fail "andere Registrierung ohne Schlüssel muss zum Abbruch führen"
{ said "SD_MAIL_GRAPH_CLIENT_SECRET" && said "arbeitet unverändert weiter"; } || fail "fehlender Schlüssel des Postfachs wird nicht erklärt"
[[ "$(calls '"credential", "reset"')" == "0" && "$(host_kept mail_client)" == "$MAIL_APP" && "$(host_kept mail_secret)" == "$MAIL_SECRET" ]] || fail "nach dem Abbruch wurden Schlüssel erzeugt oder Einstellungen des Hosts verändert"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" SD_MAIL_GRAPH_CLIENT_SECRET="mit Leerzeichen" run deploy && fail "Schlüssel mit nicht unterstützten Zeichen muss abgelehnt werden"
said "MAIL_GRAPH_CLIENT_SECRET enthält Zeichen" || fail "Hinweis auf nicht unterstützte Zeichen im Schlüssel des Postfachs fehlt"
ok "andere Registrierung ohne Schlüssel oder Schlüssel mit unzulässigen Zeichen: Abbruch mit Hinweis, der Host bleibt unverändert"

echo "Aktualisieren"
reset_log
RUNS_BEFORE="$(host_runs)"
rm -f "$MOCK_AZ_STATE/uploaded/install.conf"
run update || fail "update schlägt fehl"
[[ "$(last_script)" == *"MODE=keep"* && "$(cat "$MOCK_AZ_STATE/host/mode")" == "keep" && "$(($(host_runs) - RUNS_BEFORE))" == "1" ]] || fail "update startet keine reine Aktualisierung"
{ [[ "$(host_kept mailbox)" == "support@xperteer.example" && "$(host_kept mail_secret)" == "$MAIL_SECRET" ]] && said "Postfach support@xperteer.example"; } || fail "update verändert die E-Mail-Einstellungen des Hosts"
[[ ! -e "$MOCK_AZ_STATE/uploaded/install.conf" && "$(calls '"ad", ')" == "0" && "$(calls '"generate-sas", "--name", "backup"')" == "0" ]] || fail "update überträgt Einstellungen oder fasst Entra ID an"
for created in '"vm", "create"' '"nsg"' '"public-ip", "create"' '"storage", "account", "create"' '"group", "create"'; do
  [[ "$(calls "$created")" == "0" ]] || fail "update verändert die Umgebung: $created"
done
[[ "$(blobs_left)" == "0" ]] || fail "update lässt hochgeladene Dateien liegen"
ok "update spielt nur die neue Version ein: keine Einstellungen, keine Geheimnisse, keine Änderung an Azure oder Entra ID"
MOCK_INSTALL_FAILS=1 run update && fail "fehlgeschlagenes update muss zum Abbruch führen"
said "arbeitet unverändert weiter" || fail "Hinweis nach fehlgeschlagenem update fehlt"
ok "scheitert das update, wird das gemeldet – die bisherige Version läuft weiter"
run deploy || fail "deploy ohne SD_MAIL_MAILBOX schlägt fehl"
[[ "$(grep -c '^MAIL_' "$MOCK_AZ_STATE/host/install.conf" || true)" == "0" && -z "$(host_kept mailbox)" && -z "$(host_kept mail_secret)" ]] || fail "deploy ohne SD_MAIL_MAILBOX schaltet die E-Mail-Anbindung nicht aus"
ok "update behält die E-Mail-Einstellungen; ein deploy ohne SD_MAIL_MAILBOX schaltet die Anbindung aus und entfernt den Schlüssel des Postfachs"

echo "Kundenportal"
portal_tag() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tags"].get("servicedeskPortalAppId", ""))' "$MOCK_AZ_STATE/group/$1"; }
reset_log
[[ "$(grep -c '^PORTAL_' "$MOCK_AZ_STATE/host/install.conf" || true)" == "0" && "$(calls 'portal')" == "0" ]] || fail "ohne SD_PORTAL_HOSTNAME erhält der Host PORTAL_-Angaben"
SD_PORTAL_HOSTNAME="https://support.xperteer.example" run deploy && fail "Hostname mit https:// muss abgelehnt werden"
said "SD_PORTAL_HOSTNAME" || fail "Meldung nennt SD_PORTAL_HOSTNAME nicht"
SD_PORTAL_HOSTNAME="$FQDN" run deploy && fail "das Portal unter der Adresse der Anwendung muss abgelehnt werden"
said "unterscheiden" || fail "Hinweis auf einen eigenen Namen fehlt"
SD_PORTAL_ENTRA_CLIENT_ID="abcdef01-2345-6789-abcd-ef0123456789" SD_PORTAL_HOSTNAME=support.xperteer.example run deploy && fail "Anwendungs-ID ohne Schlüssel muss abgelehnt werden"
[[ "$(calls '"ad", "app", "create"')" == "0" && "$(calls '"credential", "reset"')" == "0" ]] || fail "trotz ungültiger Angaben wurde eine Registrierung angelegt"
ok "SD_PORTAL_HOSTNAME: ungültige Namen, der Name der Anwendung und eine Anwendungs-ID ohne Schlüssel werden abgelehnt"

SD_PORTAL_HOSTNAME=Support.Xperteer.Example run deploy || fail "deploy mit Kundenportal schlägt fehl"
PORTAL_APP="$(portal_tag rg-servicedesk)"
[[ -n "$PORTAL_APP" && "$PORTAL_APP" != "$APP_1" ]] || fail "die App-Registrierung des Portals ist nicht an der Ressourcengruppe vermerkt"
[[ "$(entra "$PORTAL_APP" 'd["displayName"]')" == "xperteer Support-Portal" && "$(entra "$PORTAL_APP" 'd["audience"]')" == "AzureADMultipleOrgs" ]] || fail "Name oder Kontotyp der Registrierung des Portals falsch"
[[ "$(entra "$PORTAL_APP" 'd["redirect"]')" == "https://support.xperteer.example/api/portal/auth/callback" && "$(entra "$PORTAL_APP" 'len(d["secrets"])')" == "1" ]] || fail "Umleitungs-URI oder Clientschlüssel des Portals falsch"
[[ "$(entra "$APP_1" 'd["redirect"]')" == "https://${FQDN}/api/auth/callback" ]] || fail "die Registrierung der Mitarbeiter wurde verändert"
[[ "$(conf PORTAL_HOSTNAME)" == "support.xperteer.example" && "$(conf PORTAL_ENTRA_CLIENT_ID)" == "$PORTAL_APP" && -n "$(conf PORTAL_ENTRA_CLIENT_SECRET)" && "$(host_kept portal_secret)" == "$(conf PORTAL_ENTRA_CLIENT_SECRET)" ]] ||
  fail "Hostname, Registrierung oder Schlüssel des Portals kommen nicht beim Host an"
grep -q "Echt.Wirkender" "$MOCK_AZ_STATE/calls.log" && fail "Clientschlüssel des Portals steht auf einer Befehlszeile"
{ said "Kundenportal:         https://support.xperteer.example" && said "support.xperteer.example CNAME ${FQDN}" && said "docs/PORTAL.md"; } || fail "Übersicht, DNS-Hinweis oder Verweis auf docs/PORTAL.md fehlen"
ok "SD_PORTAL_HOSTNAME: eigene App-Registrierung (mehrere Mandanten, nur openid, profile, email), Schlüssel und Hostname gehen an den Host; Hinweis auf den DNS-Eintrag"

reset_log
SD_PORTAL_HOSTNAME=support.xperteer.example run deploy || fail "wiederholtes deploy mit Kundenportal schlägt fehl"
[[ "$(calls '"ad", "app", "create"')" == "0" && "$(calls '"credential", "reset"')" == "0" && "$(calls "\"ad\", \"app\", \"update\", \"--id\", \"$PORTAL_APP\"")" == "1" ]] || fail "wiederholtes deploy legt neu an oder erzeugt Schlüssel"
[[ -z "$(conf PORTAL_ENTRA_CLIENT_SECRET)" && -n "$(host_kept portal_secret)" ]] || fail "der Host behält den Schlüssel des Portals nicht"
run update || fail "update mit Kundenportal schlägt fehl"
[[ "$(host_kept portal)" == "support.xperteer.example" ]] || fail "update verändert die Einstellungen des Portals"
python3 - "$MOCK_AZ_STATE/host/env" <<'PY2'
import json, sys
env = json.load(open(sys.argv[1]))
env["portal_secret"] = ""
json.dump(env, open(sys.argv[1], "w"))
PY2
reset_log
SD_PORTAL_HOSTNAME=support.xperteer.example run deploy || fail "deploy mit verlorenem Schlüssel des Portals schlägt fehl"
[[ "$(calls '"credential", "reset", "--id", "'"$PORTAL_APP"'"')" == "1" && "$(entra "$PORTAL_APP" 'len(d["secrets"])')" == "1" && -n "$(host_kept portal_secret)" ]] || fail "fehlender Schlüssel des Portals wird nicht ersetzt (oder der alte nicht entfernt)"
ok "wiederholbar: Registrierung abgeglichen, Schlüssel bleibt auf dem Host; fehlt er dort, entsteht ein neuer und der alte wird entfernt"

run deploy || fail "deploy ohne SD_PORTAL_HOSTNAME schlägt fehl"
[[ "$(grep -c '^PORTAL_' "$MOCK_AZ_STATE/host/install.conf" || true)" == "0" && -z "$(host_kept portal)" && -z "$(host_kept portal_secret)" ]] || fail "deploy ohne SD_PORTAL_HOSTNAME schaltet das Portal nicht aus"
said "Kundenportal:         ausgeschaltet" || fail "Übersicht nennt das Portal nicht als ausgeschaltet"
ok "ein deploy ohne SD_PORTAL_HOSTNAME schaltet das Portal aus und entfernt dessen Schlüssel vom Host"

cp -a "$MOCK_AZ_STATE" "$SCRATCH/zustand-vor-portal"
SD_RESOURCE_GROUP=rg-portal SD_PREFIX=pp SD_PORTAL_HOSTNAME=portal.kunde.example run deploy || fail "deploy einer zweiten Umgebung mit Portal schlägt fehl"
OTHER_PORTAL="$(portal_tag rg-portal)"
[[ -n "$OTHER_PORTAL" && "$OTHER_PORTAL" != "$PORTAL_APP" && "$(entra "$OTHER_PORTAL" 'd["displayName"]')" == "xperteer Support-Portal (rg-portal)" ]] || fail "zweite Umgebung: eigene Registrierung des Portals fehlt"
SD_RESOURCE_GROUP=rg-portal SD_PREFIX=pp run destroy || fail "destroy der zweiten Umgebung schlägt fehl"
[[ "$(calls "\"ad\", \"app\", \"delete\", \"--id\", \"$OTHER_PORTAL\"")" == "1" && "$(calls "\"ad\", \"app\", \"delete\", \"--id\", \"$PORTAL_APP\"")" == "0" ]] || fail "destroy entfernt die Registrierung des Portals nicht (oder die einer anderen Umgebung)"
ok "destroy entfernt auch die App-Registrierung des Kundenportals – nur die der eigenen Umgebung"
# Die Attrappe führt Maschinen und Gruppen nicht getrennt genug: Danach gilt wieder der zuvor gesicherte Zustand.
rm -rf "$MOCK_AZ_STATE"
mv "$SCRATCH/zustand-vor-portal" "$MOCK_AZ_STATE"

# Eingecheckter Stand: Aus einem Git-Verzeichnis wird nur ausgerollt, was eingecheckt ist.
git -C "$COPY" init -q
git -C "$COPY" -c user.name=Test -c user.email=test@example.invalid add -A >/dev/null
git -C "$COPY" -c user.name=Test -c user.email=test@example.invalid commit -q -m "Stand für den Trockenlauf"
echo "nicht eingecheckt" >"$COPY/NICHT-EINGECHECKT.txt"
echo "SD_ENTRA_CLIENT_SECRET=darf-nie-ins-archiv" >"$COPY/infra/azure/settings.env"
SD_SETTINGS_FILE="$SCRATCH/leer.env" run update || fail "update aus einem Git-Verzeichnis schlägt fehl"
tar -tzf "$MOCK_AZ_STATE/uploaded/source.tar.gz" >"$SCRATCH/inhalt.txt"
grep -qE 'NICHT-EINGECHECKT|settings\.env' "$SCRATCH/inhalt.txt" && fail "Archiv enthält nicht eingecheckte Dateien oder die Einstellungsdatei"
[[ "$(tar -xzOf "$MOCK_AZ_STATE/uploaded/source.tar.gz" ./.release)" == "$(git -C "$COPY" rev-parse --short HEAD)" ]] || fail "Stand (Commit) fehlt im Archiv"
said "nicht eingecheckt" || fail "Hinweis auf nicht eingecheckte Änderungen fehlt"
ok "aus einem Git-Verzeichnis: nur der eingecheckte Stand, mit Commit-Kennung und Hinweis auf offene Änderungen"
rm -f "$COPY/NICHT-EINGECHECKT.txt" "$COPY/infra/azure/settings.env"

echo "Betrieb"
reset_log
run status || fail "status schlägt fehl"
{ [[ "$(last_script)" == *"servicedesk-status"* ]] && said "VM running"; } || fail "status zeigt den Zustand nicht"
ok "status: Adresse, Zustand der Maschine, Erreichbarkeit und Zustand auf dem Host"
run logs worker || fail "logs schlägt fehl"
[[ "$(last_script)" == *"journalctl -u servicedesk-worker -n 40"*"tail -c 3800"* ]] || fail "logs fragt das falsche Protokoll ab"
run logs datenbank && fail "unbekanntes Protokoll muss abgelehnt werden"
ok "logs: Protokolle von Web, Worker, Webserver, Sicherung und Installation"
run run 'systemctl restart caddy' || fail "run schlägt fehl"
[[ "$(last_script)" == *"systemctl restart caddy"* ]] || fail "run führt den Befehl nicht aus"
STATUS=0
MOCK_HOST_EXIT=3 run run 'false' || STATUS=$?
[[ "$STATUS" == "3" ]] || fail "run gibt den Status des Befehls nicht weiter (erhalten: $STATUS)"
ok "run: Wartungsbefehle ohne SSH; der Status des Befehls wird weitergegeben"
MOCK_NO_EXIT_MARKER=1 run run 'uptime' && fail "ein auf dem Host vorzeitig beendetes Skript muss als Fehlschlag gelten"
said "nicht bis zum Ende" || fail "vorzeitig beendetes Skript wird nicht erklärt"
MOCK_NO_EXIT_MARKER=1 run update && fail "eine Installation ohne Abschlussmeldung des Hosts muss als Fehlschlag gelten"
run update || fail "update schlägt fehl"
ok "meldet der Host kein Ende des Skripts, gilt der Lauf als fehlgeschlagen – auch wenn die Ausgabe Erfolg zeigt"
run backup || fail "backup schlägt fehl"
MOCK_BACKUP_FAILS=1 run backup && fail "fehlgeschlagene Sicherung muss gemeldet werden"
ok "backup: Sicherung sofort ausführen; ein Fehlschlag wird gemeldet"

echo "Sicherungen zurückspielen"
run backups || fail "backups schlägt fehl"
said "noch keine" || fail "leere Liste wird nicht gemeldet"
run restore && fail "restore ohne Sicherung muss abbrechen"
for stamp in 20261010-021700 20261011-022100 20261012-021900; do
  mkdir -p "$MOCK_AZ_STATE/blob/backup/sd-vm/$stamp"
  echo "teil" >"$MOCK_AZ_STATE/blob/backup/sd-vm/$stamp/db.dump.teil-000"
done
echo "x  5  db.dump.teil-000" >"$MOCK_AZ_STATE/blob/backup/sd-vm/20261010-021700/MANIFEST"
echo "x  5  db.dump.teil-000" >"$MOCK_AZ_STATE/blob/backup/sd-vm/20261011-022100/MANIFEST"
mkdir -p "$MOCK_AZ_STATE/blob/backup/anderer-host/20261013-020000" && echo "x" >"$MOCK_AZ_STATE/blob/backup/anderer-host/20261013-020000/MANIFEST"
run backups || fail "backups schlägt fehl"
{ said "20261010-021700" && said "20261011-022100"; } || fail "vollständige Sicherungen fehlen in der Liste"
said "20261012-021900" && fail "unvollständige Sicherung (ohne MANIFEST) wird angeboten"
said "20261013-020000" && fail "Sicherung eines anderen Hosts wird angeboten"
ok "backups: listet nur vollständige Sicherungen dieses Hosts"
SD_ASSUME_YES=0 run restore </dev/null && fail "restore ohne Bestätigung darf nichts verändern"
[[ ! -e "$MOCK_AZ_STATE/host/restored" ]] || fail "restore hat ohne Bestätigung zurückgespielt"
run restore || fail "restore schlägt fehl"
[[ "$(cat "$MOCK_AZ_STATE/host/restored")" == "20261011-022100" ]] || fail "restore nimmt nicht die jüngste vollständige Sicherung"
[[ "$(last_script)" == *"sp=r"*"servicedesk-restore"* && "$(last_script)" != *"si=servicedesk-host"* ]] || fail "restore verwendet keine eigene Lesesignatur"
run restore 20261010-021700 || fail "restore mit Zeitangabe schlägt fehl"
[[ "$(cat "$MOCK_AZ_STATE/host/restored")" == "20261010-021700" ]] || fail "restore spielt nicht die gewählte Sicherung zurück"
run restore 20261012-021900 && fail "unvollständige Sicherung darf nicht zurückgespielt werden"
run restore '../anderer-host/20261013-020000' && fail "Sicherung außerhalb des eigenen Hosts darf nicht zurückgespielt werden"
ok "restore: mit Bestätigung, jüngste vollständige oder gewählte Sicherung, über eine kurzlebige Lesesignatur"

echo "Abgrenzung der Varianten"
reset_log
"$OTHER" destroy >"$MOCK_AZ_STATE/last.out" 2>&1 && fail "das Container-Apps-Skript darf die Bereitstellung des Hosts nicht entfernen"
[[ "$(calls '"group", "delete"')" == "0" ]] || fail "fremde Variante wurde gelöscht"
ok "destroy des Container-Apps-Skripts entfernt die Bereitstellung des Hosts nicht"
SD_ROLLOUT_ATTEMPTS=3 SD_ROLLOUT_INTERVAL=0 "$OTHER" deploy >"$MOCK_AZ_STATE/last.out" 2>&1 && fail "Container-Apps-Variante darf nicht in die Gruppe des Hosts ausrollen"
said "Variante „vm“" || fail "Hinweis auf die vorhandene Variante fehlt"
ok "die Container-Apps-Variante rollt nicht in die Ressourcengruppe des Hosts aus"
run update >/dev/null 2>&1 || fail "update nach abgewiesenem Fremdlauf schlägt fehl"
# Die Attrappe unterscheidet Ressourcen nur am Namen – ein anderes Präfix steht für eine andere Umgebung.
SD_RESOURCE_GROUP=rg-andere SD_PREFIX=zz run status && fail "status ohne Host muss abbrechen"
said "noch keinen Host" || fail "Hinweis auf fehlenden Host fehlt"
SD_RESOURCE_GROUP=rg-andere SD_PREFIX=zz run update && fail "update ohne Host muss abbrechen"
ok "status und update ohne Host: verständlicher Abbruch"

echo "Abbrüche vor dem Anlegen"
fresh
MOCK_DNS_TAKEN=1 run deploy && fail "vergebener DNS-Name muss zum Abbruch führen"
said "SD_DNS_LABEL" || fail "Ausweg bei vergebenem DNS-Namen wird nicht genannt"
[[ "$(calls '"vm", "create"')" == "0" ]] || fail "Maschine wurde trotz fehlender Adresse angelegt"
ok "vergebener DNS-Name: Abbruch mit Ausweg, bevor die Maschine entsteht"
fresh
MOCK_VM_SIZE_UNAVAILABLE=1 run deploy && fail "nicht verfügbare Größe muss zum Abbruch führen"
said "SD_VM_SIZE" || fail "Ausweg bei nicht verfügbarer Größe wird nicht genannt"
[[ "$(calls '"ad", "app", "create"')" == "0" ]] || fail "App-Registrierung wurde vor der Maschine angelegt"
ok "Größe nicht verfügbar: Abbruch mit Ausweg, noch keine App-Registrierung"
run deploy || fail "deploy nach behobenem Abbruch schlägt fehl"
ok "nach einem Abbruch setzt ein erneuter Lauf fort"
[[ "$(calls 'ubuntu-24_04-lts:server:latest')" != "0" && "$(calls 'server-arm64')" == "0" ]] || fail "Standardgröße muss das x64-Abbild verwenden"
fresh
SD_VM_SIZE=Standard_D2pls_v6 run deploy || fail "deploy mit ARM-Größe schlägt fehl"
[[ "$(calls 'ubuntu-24_04-lts:server-arm64:latest')" == "1" ]] || fail "ARM-Größe muss das ARM-Abbild verwenden"
ok "ARM-Größe (Standard_D2pls_v6): das passende Abbild wird von selbst gewählt"
fresh
MOCK_SIGNED_IN_UPN="gast_firma.de#EXT#@xperteer.onmicrosoft.com" run deploy && fail "Gastkonto muss zum Abbruch führen"
[[ "$(calls '"group", "create"')" == "0" ]] || fail "trotz Gastkonto wurde etwas angelegt"
MOCK_NOT_LOGGED_IN=1 run deploy && fail "ohne Anmeldung muss abgebrochen werden"
said "az login" || fail "Hinweis auf az login fehlt"
ok "Gastkonto oder fehlende Anmeldung: Abbruch vor dem ersten Anlegen"
fresh
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="abcdef01-2345-6789-abcd-ef0123456789" run deploy && fail "eigene Registrierung für das Postfach ohne Schlüssel muss auf einem neuen Host abgelehnt werden"
said "SD_MAIL_GRAPH_CLIENT_SECRET" || fail "Hinweis auf SD_MAIL_GRAPH_CLIENT_SECRET fehlt"
[[ "$(calls '"create"')" == "0" && "$(calls '"provider", "register"')" == "0" ]] || fail "trotz fehlendem Schlüssel des Postfachs wurde etwas angelegt"
ok "neuer Host, eigene Registrierung für das Postfach ohne Schlüssel: Abbruch vor dem ersten Anlegen"
mkdir -p "$SCRATCH/ohne-host" && cp -R "$COPY/infra" "$COPY/package.json" "$SCRATCH/ohne-host/" && rm -rf "$SCRATCH/ohne-host/infra/host"
"$SCRATCH/ohne-host/infra/azure/servicedesk-vm.sh" deploy >"$MOCK_AZ_STATE/last.out" 2>&1 && fail "unvollständiges Repository muss zum Abbruch führen"
[[ "$(calls '"group", "create"')" == "0" ]] || fail "trotz unvollständigem Repository wurde etwas angelegt"
ok "unvollständiges Repository: Abbruch, bevor in Azure etwas entsteht"

# Frühere Fassungen des Container-Apps-Skripts vermerkten die Variante noch nicht – wohl aber die App-Registrierung.
fresh
mkdir -p "$MOCK_AZ_STATE/group"
printf '{"location": "germanywestcentral", "tags": {"servicedeskManaged": "true", "servicedeskEntraAppId": "99999999-8888-7777-6666-000000000009"}}' >"$MOCK_AZ_STATE/group/rg-servicedesk"
run deploy && fail "eine Gruppe mit einer älteren Container-Apps-Bereitstellung darf nicht übernommen werden"
said "Variante „container-apps“" || fail "ältere Container-Apps-Bereitstellung wird nicht erkannt"
[[ "$(calls '"ad", "app"')" == "0" && "$(calls '"vm", "create"')" == "0" ]] || fail "trotz fremder Bereitstellung wurde etwas angelegt"
fresh
mkdir -p "$MOCK_AZ_STATE/group"
printf '{"location": "germanywestcentral", "tags": {"servicedeskManaged": "true"}}' >"$MOCK_AZ_STATE/group/rg-servicedesk"
run deploy && fail "eine von der älteren Fassung angelegte Gruppe (ohne App-Registrierung) darf nicht übernommen werden"
run destroy && fail "die Bereitstellung der anderen Variante darf nicht entfernt werden"
[[ "$(calls '"group", "delete"')" == "0" && "$(calls '"vm", "create"')" == "0" ]] || fail "fremde Gruppe wurde verändert"
ok "eine ältere Container-Apps-Bereitstellung ohne Variantenvermerk wird erkannt und nicht übernommen"

echo "Automatisch ausrollen aus GitHub"
fresh
SD_GITHUB_REPO=xperteer/servicedesk run github-setup && fail "github-setup ohne Host muss abbrechen"
said "deploy" || fail "Hinweis auf fehlenden Host fehlt"
run deploy || fail "deploy schlägt fehl"
reset_log
: >"$MOCK_AZ_STATE/gh.log"
gh_var() { cat "$MOCK_AZ_STATE/gh-vars/$1" 2>/dev/null || true; }
rbac() { python3 -c 'import json,os,sys; d=sys.argv[1]; items=[json.load(open(os.path.join(d,f))) for f in sorted(os.listdir(d))] if os.path.isdir(d) else []; print(eval(sys.argv[2], {"items": items}))' "$MOCK_AZ_STATE/$1" "$2"; }
group_tag_value() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tags"].get(sys.argv[2], ""))' "$MOCK_AZ_STATE/group/rg-servicedesk" "$1"; }
RG_SCOPE="/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg-servicedesk"
run github-setup && fail "ohne erkennbares Repository muss github-setup abbrechen"
said "SD_GITHUB_REPO=inhaber/name" || fail "Hinweis auf SD_GITHUB_REPO fehlt"
SD_GITHUB_REPO='xperteer/servicedesk;rm -rf' run github-setup && fail "ungültiges Repository muss abgelehnt werden"
SD_GITHUB_REPO=xperteer/servicedesk SD_GITHUB_BRANCH='../main' run github-setup && fail "ungültiger Zweig muss abgelehnt werden"
SD_ASSUME_YES=0 SD_GITHUB_REPO=xperteer/servicedesk run github-setup </dev/null && fail "github-setup ohne Bestätigung darf nichts anlegen"
said "Ressourcen anlegen, ändern oder löschen kann sie nicht" || fail "github-setup erklärt vor der Rückfrage nicht, was angelegt wird"
[[ "$(calls '"role"')" == "0" && "$(calls '"ad", "app", "create"')" == "0" && "$(calls '"tag", "update"')" == "0" && "$(grep -c variable "$MOCK_AZ_STATE/gh.log" || true)" == "0" ]] ||
  fail "github-setup hat ohne Repository, mit ungültigen Angaben oder ohne Bestätigung etwas angelegt"
ok "github-setup: nur mit Host, gültigem Repository und Zweig sowie nach Bestätigung"

MOCK_GRAPH_LAG=2 MOCK_RBAC_LAG=3 SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup schlägt fehl"
DEPLOY_APP="$(group_tag_value servicedeskDeployAppId)"
DEPLOY_ROLE="$(group_tag_value servicedeskDeployRoleId)"
[[ -n "$DEPLOY_APP" && "$DEPLOY_APP" != "$APP_1" && -n "$DEPLOY_ROLE" ]] || fail "App-Registrierung und Rolle für das Ausrollen sind nicht an der Gruppe vermerkt"
[[ "$(entra "$DEPLOY_APP" 'd["displayName"]')" == "xperteer ServiceDesk - Ausrollen (GitHub)" && "$(entra "$DEPLOY_APP" 'len(d["secrets"])')" == "0" && "$(entra "$DEPLOY_APP" 'd["redirect"]')" == "None" ]] ||
  fail "die App-Registrierung für das Ausrollen hat einen Schlüssel, eine Umleitungs-URI oder den falschen Namen"
[[ "$(entra "$DEPLOY_APP" '[(c["name"], c["subject"]) for c in d["federated"]]')" == "[('github-actions', 'repo:xperteer@4242/servicedesk@987654:ref:refs/heads/production')]" ]] ||
  fail "die Anmeldung für GitHub Actions ist nicht auf Repository (mit unveränderlichen Kennungen) und Zweig beschränkt"
[[ "$(rbac rbac-def '[(r["assignableScopes"], sorted(r["actions"])) for r in items]')" == "[(['$RG_SCOPE'], ['Microsoft.Compute/virtualMachines/instanceView/read', 'Microsoft.Compute/virtualMachines/read', 'Microsoft.Compute/virtualMachines/runCommand/action', 'Microsoft.Compute/virtualMachines/start/action', 'Microsoft.Network/publicIPAddresses/read', 'Microsoft.Resources/subscriptions/resourceGroups/read', 'Microsoft.Storage/storageAccounts/listKeys/action', 'Microsoft.Storage/storageAccounts/read'])]" ]] ||
  fail "die Rolle hat andere Rechte als die, die update braucht, oder gilt nicht nur für die Ressourcengruppe"
[[ "$(rbac rbac-asg '[(a["scope"], a["principalId"][-12:], a["roleDefinitionId"].rsplit("/", 1)[1]) for a in items]')" == "[('$RG_SCOPE', '${DEPLOY_APP: -12}', '$DEPLOY_ROLE')]" ]] ||
  fail "die Rolle ist nicht genau der App-Registrierung für das Ausrollen und nur für die Ressourcengruppe zugewiesen"
[[ "$(calls '"role", "assignment", "create"')" == "4" && "$(calls '"ad", "sp", "create"')" == "3" ]] || fail "Verzögerungen in Entra ID und Azure werden nicht abgewartet"
[[ "$(gh_var AZURE_CLIENT_ID)" == "$DEPLOY_APP" && "$(gh_var AZURE_TENANT_ID)" == "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" && "$(gh_var AZURE_SUBSCRIPTION_ID)" == "11111111-2222-3333-4444-555555555555" ]] ||
  fail "die Kennungen stehen nicht in den Variablen des Repositorys"
[[ "$(gh_var SD_RESOURCE_GROUP)" == "rg-servicedesk" && "$(gh_var SD_PREFIX)" == "sd" && "$(cat "$MOCK_AZ_STATE/gh-vars/.repo")" == "xperteer/servicedesk" ]] || fail "Ressourcengruppe oder Präfix fehlen in den Variablen"
[[ "$(calls '"credential", "reset"')" == "0" && "$(calls '"ad", "app", "update"')" == "0" && "$(calls '"run-command"')" == "0" ]] ||
  fail "github-setup erzeugt Schlüssel, ändert die App-Registrierung der Anmeldung oder fasst den Host an"
ok "github-setup: App-Registrierung ohne Schlüssel, Anmeldung nur für Repository und Zweig, Rolle nur mit den Rechten von update und nur für die Gruppe"
ok "github-setup wartet Verzögerungen in Entra ID und Azure ab und trägt die Kennungen als Variablen im Repository ein"

reset_log
SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "wiederholtes github-setup schlägt fehl"
[[ "$(calls '"create"')" == "0" && "$(calls '"role", "definition", "update"')" == "1" && "$(group_tag_value servicedeskDeployAppId)" == "$DEPLOY_APP" ]] ||
  fail "wiederholtes github-setup legt etwas doppelt an oder gleicht die Rechte der Rolle nicht ab"
SD_GITHUB_REPO=xperteer/servicedesk SD_GITHUB_BRANCH=release run github-setup || fail "github-setup mit anderem Zweig schlägt fehl"
[[ "$(entra "$DEPLOY_APP" '[c["subject"] for c in d["federated"]]')" == "['repo:xperteer@4242/servicedesk@987654:ref:refs/heads/release']" ]] || fail "ein anderer Zweig ersetzt die bisherige Anmeldung nicht"
git -C "$COPY" remote add origin https://github.com/xperteer/servicedesk.git
run github-setup || fail "github-setup mit Repository aus der Adresse von origin schlägt fehl"
git -C "$COPY" remote remove origin
[[ "$(entra "$DEPLOY_APP" '[c["subject"] for c in d["federated"]]')" == "['repo:xperteer@4242/servicedesk@987654:ref:refs/heads/production']" ]] || fail "Repository aus origin oder Standardzweig production nicht erkannt"
ok "wiederholbar: nichts doppelt, Rechte abgeglichen; ein anderer Zweig ersetzt den bisherigen; Repository aus origin"
MOCK_GH_REPO_CREATED=2025-03-01T10:00:00Z SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup für ein älteres Repository schlägt fehl"
{ [[ "$(entra "$DEPLOY_APP" '[c["subject"] for c in d["federated"]]')" == "['repo:xperteer/servicedesk:ref:refs/heads/production']" ]] && said "SD_GITHUB_SUBJECT=repo:xperteer@4242/servicedesk@987654"; } ||
  fail "ältere Repositories: Form mit Namen und Hinweis auf die Form mit Kennungen fehlen"
MOCK_GH_LOGGED_OUT=1 SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup ohne GitHub CLI schlägt fehl"
{ [[ "$(entra "$DEPLOY_APP" '[c["subject"] for c in d["federated"]]')" == "['repo:xperteer/servicedesk:ref:refs/heads/production']" ]] && said "AADSTS700213"; } ||
  fail "ohne GitHub CLI: Form mit Namen und Hinweis auf die Fehlermeldung des ersten Laufs fehlen"
SD_GITHUB_SUBJECT='repo:xperteer@1/servicedesk@2:ref:refs/heads/production' SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup mit SD_GITHUB_SUBJECT schlägt fehl"
[[ "$(entra "$DEPLOY_APP" '[c["subject"] for c in d["federated"]]')" == "['repo:xperteer@1/servicedesk@2:ref:refs/heads/production']" ]] || fail "SD_GITHUB_SUBJECT wird nicht übernommen"
SD_GITHUB_SUBJECT='repo:*:ref:refs/heads/production' SD_GITHUB_REPO=xperteer/servicedesk run github-setup && fail "ein Platzhalter in SD_GITHUB_SUBJECT muss abgelehnt werden"
SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup schlägt fehl"
ok "Kennung im Token: mit unveränderlichen Kennungen für neue Repositories, mit Namen für ältere oder ohne GitHub CLI (mit Hinweis), fest mit SD_GITHUB_SUBJECT"

rm -rf "$MOCK_AZ_STATE/gh-vars"
MOCK_GH_LOGGED_OUT=1 SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup ohne angemeldete GitHub CLI schlägt fehl"
{ said "Settings → Secrets and variables → Actions → Variables" && said "AZURE_CLIENT_ID = $DEPLOY_APP" && [[ ! -e "$MOCK_AZ_STATE/gh-vars/AZURE_CLIENT_ID" ]]; } ||
  fail "ohne angemeldete GitHub CLI fehlt die Anleitung mit den Werten"
MOCK_GH_FORBIDDEN=1 SD_GITHUB_REPO=xperteer/servicedesk run github-setup || fail "github-setup ohne Recht am Repository schlägt fehl"
{ said "Nicht alle Variablen" && said "AZURE_SUBSCRIPTION_ID = 11111111-2222-3333-4444-555555555555"; } || fail "fehlendes Recht am Repository wird nicht erklärt"
ok "ohne angemeldete GitHub CLI oder ohne Recht am Repository: Anleitung mit den Werten statt Abbruch"

reset_log
run update || fail "update nach github-setup schlägt fehl"
[[ "$(calls '"role"')" == "0" && "$(calls '"ad", ')" == "0" ]] || fail "update fasst Rollen oder Entra ID an"
ok "update braucht weder Entra ID noch Rollen – nur die Rechte der Rolle für das Ausrollen"

echo "Entfernen"
reset_log
SD_ASSUME_YES=0 run destroy </dev/null && fail "destroy ohne Bestätigung darf nichts löschen"
[[ "$(calls '"group", "delete"')" == "0" && "$(calls '"role"')" == "0" ]] || fail "destroy hat ohne Bestätigung gelöscht"
run destroy || fail "destroy schlägt fehl"
[[ "$(calls '"group", "delete"')" == "1" && "$(calls "\"ad\", \"app\", \"delete\", \"--id\", \"$APP_1\"")" == "1" && ! -e "$MOCK_AZ_STATE/vm" ]] || fail "destroy entfernt nicht alles"
[[ "$(calls "\"ad\", \"app\", \"delete\", \"--id\", \"$DEPLOY_APP\"")" == "1" && "$(rbac rbac-def 'len(items)')" == "0" ]] || fail "destroy lässt Rolle oder App-Registrierung für das Ausrollen zurück"
[[ "$(line_of '"role", "definition", "delete"')" -lt "$(line_of '"group", "delete"')" ]] || fail "die Rolle muss vor der Ressourcengruppe entfernt werden"
ok "destroy: nur mit Bestätigung; entfernt Ressourcengruppe und App-Registrierungen, die Rolle für das Ausrollen vorher"
SD_ROLLOUT_ATTEMPTS=3 SD_ROLLOUT_INTERVAL=0 "$OTHER" deploy >"$MOCK_AZ_STATE/last.out" 2>&1 || fail "Container-Apps-Variante schlägt in einer frischen Gruppe fehl"
run deploy && fail "Host-Variante darf nicht in die Gruppe der Container-Apps-Variante ausrollen"
said "Variante „container-apps“" || fail "Hinweis auf die vorhandene Variante fehlt"
ok "die Host-Variante rollt nicht in die Ressourcengruppe der Container-Apps-Variante aus"

printf '\n%s Prüfungen bestanden.\n' "$PASSED"
