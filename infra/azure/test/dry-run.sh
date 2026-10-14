#!/usr/bin/env bash
#
# Trockenlauf von servicedesk-azure.sh gegen eine Attrappe der Azure CLI (test/mock/az).
#
# Geprüft werden Ablauf, Reihenfolge, Wiederholbarkeit, Verhalten nach Abbrüchen, Quoting und die
# erzeugten YAML-Dateien – nicht Azure selbst. Voraussetzungen: bash, python3 mit PyYAML, git.
#
#   infra/azure/test/dry-run.sh        (oder: npm run test:infra)
#
# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../servicedesk-azure.sh"
export MOCK_AZ_STATE
MOCK_AZ_STATE="$(mktemp -d)"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$MOCK_AZ_STATE" "$SCRATCH"' EXIT
export PATH="$HERE/mock:$PATH"
export SD_ASSUME_YES=1 SD_ROLLOUT_ATTEMPTS=5 SD_ROLLOUT_INTERVAL=0 SD_RETRY_INTERVAL=0 SD_STATE_ATTEMPTS=3 SD_STATE_INTERVAL=0
# Der Trockenlauf darf weder eine lokale Einstellungsdatei noch Variablen der aufrufenden Shell übernehmen.
: >"$SCRATCH/leer.env"
export SD_SETTINGS_FILE="$SCRATCH/leer.env"
unset DATABASE_URL REDIS_URL SD_IMAGE SD_APP_HOSTNAME SD_ADMIN_EMAILS SD_ENTRA_CLIENT_ID SD_ENTRA_CLIENT_SECRET SD_ROTATE_SECRETS SD_RESOURCE_GROUP SD_PREFIX SD_LOCATION \
  SD_MAIL_MAILBOX SD_MAIL_TICKET_TAG SD_MAIL_SYNC_INTERVAL_SECONDS SD_MAIL_MAX_ATTACHMENTS_MB SD_MAIL_GRAPH_TENANT_ID SD_MAIL_GRAPH_CLIENT_ID SD_MAIL_GRAPH_CLIENT_SECRET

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
# Liest einen Wert aus der YAML-Datei, die die Attrappe für eine App gespeichert hat.
yaml() { python3 "$HERE/yaml-get.py" "$MOCK_AZ_STATE/yaml/$1.yaml" "$2"; }
# Zustand einer App in der Attrappe: Revision bzw. Geheimnis, mit dem die laufenden Container arbeiten.
app_state() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); v=d
for k in sys.argv[2].split("."): v=v[k]
print(v)' "$MOCK_AZ_STATE/app/$1" "$2"; }
password_of() { sed -E 's#^[a-z]+://[^:]*:([^@]+)@.*#\1#' <<<"$1"; }
said() { grep -q -- "$1" "$MOCK_AZ_STATE/last.out"; }
# Wert einer Umgebungsvariablen in der LAUFENDEN Definition einer App (leer, wenn sie fehlt).
running_env() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); env=json.loads(d["template"])["containers"][0]["env"]
print(next((e.get("value", "secretRef:" + e.get("secretRef", "")) for e in env if e["name"] == sys.argv[2]), ""))' "$MOCK_AZ_STATE/app/$1" "$2"; }
SECRET_1="Q~8'x.Y_z-a\"b\$c\\d#1: e"

echo "Erstbereitstellung"
run deploy || fail "deploy schlägt fehl"
ok "deploy läuft vollständig durch"
[[ "$(calls '"provider", "register"')" == "1" ]] || fail "nur der fehlende Ressourcenanbieter wird registriert"
[[ "$(calls '"provider", "show", "--namespace", "Microsoft.ContainerService"')" == "1" ]] || fail "Microsoft.ContainerService wird nicht geprüft"
ok "prüft alle Ressourcenanbieter, registriert nur fehlende"
[[ "$(line_of '"acr", "build"')" -lt "$(line_of '"flexible-server", "create"')" ]] || fail "Image muss vor der Datenbank gebaut werden"
[[ "$(line_of '"signed-in-user"')" -lt "$(line_of '"group", "create"')" ]] || fail "Administrator muss vor dem ersten Anlegen feststehen"
ok "baut das Image und klärt den Administrator, bevor teure Ressourcen entstehen"

APP_URL="$(yaml sd-app env.APP_URL)"
[[ "$APP_URL" == "https://sd-app.happyriver-0a1b2c3d.germanywestcentral.azurecontainerapps.io" ]] || fail "APP_URL falsch: $APP_URL"
grep -q "\"--web-redirect-uris\", \"${APP_URL}/api/auth/callback\"" "$MOCK_AZ_STATE/calls.log" || fail "Umleitungs-URI passt nicht zu APP_URL"
ok "APP_URL und Umleitungs-URI der App-Registrierung stimmen überein"
[[ "$(yaml sd-app env.APP_ENV)" == "production" && "$(yaml sd-app env.AUTH_DEV_LOGIN)" == "false" ]] || fail "Produktionsmodus nicht gesetzt"
ok "Produktionsmodus, Entwicklungs-Anmeldung abgeschaltet"
[[ "$(yaml sd-app env.INITIAL_ADMIN_EMAILS)" == "stefan.test@xperteer.example" ]] || fail "Administrator nicht übernommen/kleingeschrieben"
ok "erster Administrator = angemeldetes Konto (kleingeschrieben)"
ENTRA_APP="$(yaml sd-app env.ENTRA_CLIENT_ID)"
[[ "$(yaml sd-app env.ENTRA_TENANT_ID)" == "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" && "$ENTRA_APP" == "99999999-8888-7777-6666-000000000001" ]] || fail "Entra-Angaben falsch"
grep -q "\"servicedeskEntraAppId=${ENTRA_APP}\"" "$MOCK_AZ_STATE/calls.log" || fail "App-Registrierung wird nicht an der Ressourcengruppe vermerkt"
ok "Mandant und Client-ID gesetzt; Registrierung an der Ressourcengruppe vermerkt"

DB_URL="$(yaml sd-app secret.database-url)"
[[ "$DB_URL" =~ ^postgresql://servicedesk:Sd7[A-Za-z0-9]{37}@sd-pg-[0-9a-f]{8}\.postgres\.database\.azure\.com:5432/servicedesk\?sslmode=require$ ]] || fail "DATABASE_URL unerwartet: $DB_URL"
ok "DATABASE_URL mit TLS und privatem Servernamen"
[[ "$(yaml sd-app secret.entra-client-secret)" == "$SECRET_1" ]] || fail "Clientschlüssel mit Sonderzeichen nicht unverändert: $(yaml sd-app secret.entra-client-secret)"
ok "Clientschlüssel mit Sonderzeichen übersteht Shell und YAML unverändert"
REDIS_URL="$(yaml sd-app secret.redis-url)"
[[ "$REDIS_URL" == "redis://:$(yaml sd-redis secret.redis-password)@sd-redis:6379" ]] || fail "Redis-Kennwort von App und Redis weichen ab"
[[ "$(yaml sd-worker secret.redis-url)" == "$REDIS_URL" && "$(yaml sd-worker secret.database-url)" == "$DB_URL" ]] || fail "Worker hat andere Geheimnisse als die App"
ok "App, Worker und Redis verwenden dieselben Zugangsdaten"

[[ "$(yaml sd-app ingress.external)" == "True" && "$(yaml sd-app ingress.targetPort)" == "3000" && "$(yaml sd-app ingress.allowInsecure)" == "False" ]] || fail "Ingress der App falsch"
[[ "$(yaml sd-redis ingress.external)" == "False" && "$(yaml sd-redis ingress.transport)" == "tcp" && "$(yaml sd-redis ingress.exposedPort)" == "6379" ]] || fail "Ingress von Redis falsch"
[[ "$(yaml sd-worker ingress)" == "None" ]] || fail "Worker darf keinen Ingress haben"
ok "nur die Web-App hat einen Eingang von außen (HTTPS); Redis intern, Worker ohne Eingang"
[[ "$(yaml sd-app args)" == *"prisma migrate deploy"*"prisma/seed.ts"*"exec npx next start -H 0.0.0.0 -p 3000"* ]] || fail "Startbefehl der App falsch"
[[ "$(yaml sd-worker command)" == "node --import tsx src/worker/main.ts" ]] || fail "Startbefehl des Workers falsch"
# shellcheck disable=SC2016  # $REDIS_PASSWORD soll hier wörtlich stehen: Es wird erst im Container aufgelöst.
[[ "$(yaml sd-redis args)" == *'--requirepass "$REDIS_PASSWORD"'*"--maxmemory-policy noeviction"* ]] || fail "Startbefehl von Redis falsch"
ok "Startbefehle: Migration vor dem Start, Worker, Redis mit Kennwort"
[[ "$(yaml sd-app mount)" == "/data/storage" && "$(yaml sd-worker mount)" == "/data/storage" && "$(yaml sd-app env.STORAGE_DIR)" == "/data/storage" ]] || fail "Dateiablage nicht eingebunden"
ok "Anhänge liegen bei App und Worker auf der gemeinsamen Dateiablage"
for app in sd-app sd-worker sd-redis; do
  [[ ! -e "$(cat "$MOCK_AZ_STATE/yamlpath/$app")" ]] || fail "temporäre Datei mit Geheimnissen wurde nicht gelöscht"
done
ok "temporäre Dateien mit Geheimnissen sind gelöscht"
grep -q "Q~8" "$MOCK_AZ_STATE/last.out" && fail "Geheimnis erscheint in der Ausgabe"
grep -q "$(password_of "$DB_URL")" "$MOCK_AZ_STATE/last.out" && fail "Datenbankkennwort erscheint in der Ausgabe"
ok "keine Geheimnisse in der Ausgabe"
[[ "$(line_of '"containerapp", "create", "-g", "rg-servicedesk", "-n", "sd-app"')" -lt "$(line_of '"containerapp", "create", "-g", "rg-servicedesk", "-n", "sd-worker"')" ]] || fail "Worker muss nach der Web-App starten"
[[ "$(app_state sd-app ready)" == "1" && "$(app_state sd-worker ready)" == "1" && "$(app_state sd-redis ready)" == "1" ]] || fail "Revisionen nicht bereit"
ok "Worker startet erst, wenn die Revision der Web-App (und damit die Migration) bereit ist"
[[ "$(calls '"flexible-server", "parameter", "set"')" == "1" && "$(line_of '"azure.extensions"')" -lt "$(line_of '"containerapp", "create", "-g", "rg-servicedesk", "-n", "sd-app"')" ]] || fail "pgvector muss vor dem ersten Start (Migration) zugelassen sein"
ok "lässt die Erweiterung pgvector zu, bevor die Migration läuft"

echo "Wiederholter Lauf"
reset_log
run deploy || fail "zweiter deploy schlägt fehl"
for forbidden in '"flexible-server", "create"' '"--admin-password"' '"credential", "reset"' '"ad", "app", "create"' '"vnet", "create"' '"acr", "create"' '"env", "create"' '"containerapp", "create"' '"group", "create"' '"tag", "update"'; do
  [[ "$(calls "$forbidden")" == "0" ]] || fail "zweiter Lauf legt erneut an oder rotiert: $forbidden"
done
[[ "$(calls '"containerapp", "update"')" == "3" ]] || fail "vorhandene Apps müssen aktualisiert werden"
[[ "$(yaml sd-app secret.database-url)" == "$DB_URL" && "$(yaml sd-app secret.redis-url)" == "$REDIS_URL" && "$(yaml sd-app secret.entra-client-secret)" == "$SECRET_1" ]] || fail "Zugangsdaten haben sich ohne Anlass geändert"
[[ "$(app_state sd-redis revision)" == "1" && "$(app_state sd-app revision)" == "2" && "$(app_state sd-worker revision)" == "2" ]] || fail "unerwartete Revisionen (Redis darf nicht neu starten, App und Worker bekommen das neue Image)"
ok "legt nichts doppelt an, lässt Zugangsdaten unverändert, Redis läuft ungestört weiter"

echo "Geheimnisse erneuern"
reset_log
SD_ROTATE_SECRETS=1 run deploy || fail "deploy mit SD_ROTATE_SECRETS schlägt fehl"
[[ "$(calls '"flexible-server", "update"')" == "1" && "$(calls '"credential", "reset"')" == "1" && "$(calls '"--append"')" == "1" ]] || fail "Rotation ruft Kennwortwechsel nicht (richtig) auf"
NEW_DB_URL="$(yaml sd-app secret.database-url)"
[[ "$NEW_DB_URL" != "$DB_URL" && "$NEW_DB_URL" == *"sslmode=require" ]] || fail "Datenbankkennwort nicht erneuert"
grep -q "\"--admin-password\", \"$(password_of "$NEW_DB_URL")\"" "$MOCK_AZ_STATE/calls.log" || fail "Server und App haben verschiedene Kennwörter"
[[ "$(yaml sd-app secret.entra-client-secret)" == *"#2: e" && "$(yaml sd-app secret.redis-url)" != "$REDIS_URL" ]] || fail "Clientschlüssel oder Redis-Kennwort nicht erneuert"
[[ "$(line_of '"flexible-server", "update"')" -gt "$(line_of '"containerapp", "update", "-g", "rg-servicedesk", "-n", "sd-redis"')" ]] || fail "Datenbankkennwort muss unmittelbar vor der Web-App wechseln (nach Redis)"
[[ "$(line_of '"flexible-server", "update"')" -lt "$(line_of '"containerapp", "update", "-g", "rg-servicedesk", "-n", "sd-app"')" ]] || fail "Datenbankkennwort muss vor der Web-App wechseln"
# Entscheidend: Die LAUFENDEN Container müssen die neuen Werte haben (neue Revisionen), nicht nur die Konfiguration.
[[ "$(app_state sd-redis running_secrets.redis-password)" == "$(password_of "$(app_state sd-worker running_secrets.redis-url)")" ]] || fail "Redis läuft noch mit dem alten Kennwort, der Worker schon mit dem neuen"
[[ "$(app_state sd-app running_secrets.database-url)" == "$NEW_DB_URL" && "$(app_state sd-redis revision)" == "2" ]] || fail "neue Geheimnisse haben die laufenden Container nicht erreicht"
ok "SD_ROTATE_SECRETS=1 erneuert alle Zugangsdaten – auch in den laufenden Containern (neue Revisionen)"
python3 - "$MOCK_AZ_STATE/entra/app-$ENTRA_APP" <<'PY' || fail "der frühere Clientschlüssel ist nach der Erneuerung noch gültig"
import json, sys
app = json.load(open(sys.argv[1]))
assert [s["keyId"] for s in app["secrets"]] == ["key-2"], app["secrets"]
PY
[[ "$(line_of '"credential", "delete"')" -gt "$(line_of '"containerapp", "update", "-g", "rg-servicedesk", "-n", "sd-worker"')" ]] || fail "frühere Schlüssel müssen erst nach dem Ausrollen entfernt werden"
ok "frühere Clientschlüssel werden erst nach erfolgreichem Ausrollen entfernt"
grep -q "Zugangsdaten wurden erneuert, aber" "$MOCK_AZ_STATE/last.out" && fail "Hinweis auf unvollständige Rotation trotz Erfolg"
reset_log
SD_ROTATE_SECRETS=1 MOCK_NOT_READY=sd-app run deploy && fail "deploy muss scheitern, wenn die neue Revision nicht bereit wird"
grep -q "SD_ROTATE_SECRETS=1" "$MOCK_AZ_STATE/last.out" || fail "nach abgebrochener Rotation fehlt der Hinweis auf den Wiederholungslauf"
SD_ROTATE_SECRETS=1 run deploy || fail "Wiederholungslauf nach abgebrochener Rotation schlägt fehl"
[[ "$(app_state sd-app running_secrets.database-url)" == "$(yaml sd-app secret.database-url)" && "$(app_state sd-app ready)" == "$(app_state sd-app revision)" ]] || fail "nach dem Wiederholungslauf passen die Zugangsdaten nicht"
[[ "$(cat "$MOCK_AZ_STATE"/pg/*)" == "$(password_of "$(app_state sd-app running_secrets.database-url)")" ]] || fail "Server und laufende App haben nach dem Wiederholungslauf verschiedene Datenbankkennwörter"
ok "abgebrochene Rotation: klarer Hinweis, Wiederholungslauf stellt den Gleichstand her"

echo "CLI liefert Geheimnisse nicht im Klartext"
reset_log
MOCK_MASKED_SECRETS=1 run deploy || fail "deploy mit maskierten Geheimnissen schlägt fehl"
[[ "$(calls '"flexible-server", "update"')" == "1" && "$(yaml sd-app secret.database-url)" == postgresql://* && "$(yaml sd-app secret.entra-client-secret)" != "********" && "$(yaml sd-redis secret.redis-password)" != "********" ]] || fail "maskierte Werte wurden als Geheimnis übernommen"
ok "maskierte Werte werden nie übernommen, sondern neu erzeugt"

echo "TLS-Modus der Datenbankverbindung"
reset_log
BEFORE_REV="$(app_state sd-app revision)"
KEEP_PASSWORD="$(password_of "$(yaml sd-app secret.database-url)")"
SD_PG_SSLMODE=no-verify SD_IMAGE="$(yaml sd-app image)" run deploy || fail "deploy mit SD_PG_SSLMODE=no-verify schlägt fehl"
[[ "$(yaml sd-app secret.database-url)" == *"?sslmode=no-verify" && "$(password_of "$(yaml sd-app secret.database-url)")" == "$KEEP_PASSWORD" && "$(calls '"--admin-password"')" == "0" ]] || fail "SD_PG_SSLMODE wird bei vorhandener Bereitstellung nicht übernommen"
[[ "$(app_state sd-app revision)" == "$((BEFORE_REV + 1))" && "$(app_state sd-app running_secrets.database-url)" == *"no-verify" ]] || fail "geänderter TLS-Modus erreicht die laufende App nicht"
SD_PG_SSLMODE=disable run deploy && fail "unverschlüsselte Datenbankverbindung muss abgelehnt werden"
run deploy || fail "deploy zurück auf sslmode=require schlägt fehl"
[[ "$(yaml sd-app secret.database-url)" == *"?sslmode=require" ]] || fail "Rückkehr zu sslmode=require klappt nicht"
ok "SD_PG_SSLMODE wirkt auch bei vorhandener Bereitstellung (ohne Kennwortwechsel, mit neuer Revision)"

echo "Eigene Domain und vorgegebenes Image"
reset_log
SD_APP_HOSTNAME=servicedesk.xperteer.example run deploy || fail "deploy mit eigener Domain schlägt fehl"
[[ "$(yaml sd-app env.APP_URL)" == "https://servicedesk.xperteer.example" ]] || fail "APP_URL folgt der eigenen Domain nicht"
grep -q '"--web-redirect-uris", "https://servicedesk.xperteer.example/api/auth/callback"' "$MOCK_AZ_STATE/calls.log" || fail "Umleitungs-URI folgt der eigenen Domain nicht"
SD_APP_HOSTNAME="https://falsch.example/pfad" run deploy && fail "Hostname mit Schema/Pfad muss abgelehnt werden"
ok "SD_APP_HOSTNAME stellt APP_URL und Umleitungs-URI gemeinsam um"
reset_log
REGISTRY="$(yaml sd-app registry)"
SD_IMAGE="$REGISTRY/servicedesk:manuell" run deploy || fail "deploy mit SD_IMAGE schlägt fehl"
[[ "$(calls '"acr", "build"')" == "0" && "$(yaml sd-app image)" == "$REGISTRY/servicedesk:manuell" && "$(yaml sd-worker image)" == "$REGISTRY/servicedesk:manuell" ]] || fail "SD_IMAGE wird nicht ohne Build verwendet"
SD_IMAGE="docker.io/fremd/image:1" run deploy && fail "Image aus fremder Registry muss abgelehnt werden"
ok "SD_IMAGE überspringt den Build (nur Images aus der eigenen Registry)"

echo "E-Mail-Anbindung"
MAIL_APP="abcdef01-2345-6789-abcd-ef0123456789"
MAIL_SECRET="M~9'p.Q_r-s\"t\$u\\v#1: x"
for app in sd-app sd-worker; do
  [[ "$(yaml "$app" env-names)" != *MAIL_* && "$(yaml "$app" secret-names)" != *mail-* ]] || fail "$app: ohne SD_MAIL_MAILBOX sind MAIL_-Variablen oder ein Geheimnis für das Postfach gesetzt"
done
{ said "E-Mail-Postfach:      ausgeschaltet" && ! said "docs/MAIL.md"; } || fail "ausgeschaltete E-Mail-Anbindung wird nicht (richtig) genannt"
ok "ohne SD_MAIL_MAILBOX: keine MAIL_-Variablen und kein Geheimnis in Web-App und Worker"
reset_log
SD_MAIL_MAILBOX="kein-postfach" run deploy && fail "ungültige Postfachadresse muss abgelehnt werden"
said "SD_MAIL_MAILBOX" || fail "Meldung nennt SD_MAIL_MAILBOX nicht"
SD_MAIL_MAILBOX="support@xperteer" run deploy && fail "Postfachadresse ohne Domainendung muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_TICKET_TAG=sd run deploy && fail "Ticketkürzel in Kleinbuchstaben muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_SYNC_INTERVAL_SECONDS=29 run deploy && fail "Abrufintervall unter 30 Sekunden muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_MAX_ATTACHMENTS_MB=0 run deploy && fail "Anhangsgrenze 0 muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID=keine-guid SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy && fail "Anwendungs-ID, die keine GUID ist, muss abgelehnt werden"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy && fail "Clientschlüssel ohne Anwendungs-ID muss abgelehnt werden"
grep -q "M~9" "$MOCK_AZ_STATE/last.out" && fail "Fehlermeldung gibt den Clientschlüssel aus"
[[ ! -s "$MOCK_AZ_STATE/calls.log" ]] || fail "ungültige E-Mail-Einstellungen führen zu Aufrufen in Azure"
ok "ungültige E-Mail-Einstellungen (Adresse, Kürzel, Intervall, Grenze, Registrierung) werden abgelehnt, bevor etwas geschieht"
reset_log
SD_MAIL_MAILBOX=Support@Xperteer.Example run deploy || fail "deploy mit SD_MAIL_MAILBOX schlägt fehl"
for app in sd-app sd-worker; do
  [[ "$(yaml "$app" env.MAIL_MAILBOX)" == "support@xperteer.example" && "$(yaml "$app" env.MAIL_TICKET_TAG)" == "SD" && "$(yaml "$app" env.MAIL_SYNC_INTERVAL_SECONDS)" == "60" && "$(yaml "$app" env.MAIL_MAX_ATTACHMENTS_MB)" == "20" ]] || fail "$app: Postfach oder Vorgaben fehlen"
  [[ "$(yaml "$app" env-names)" != *MAIL_GRAPH_* && "$(yaml "$app" env-names)" != *MAIL_LOGIN_* && "$(yaml "$app" secret-names)" != *mail-* ]] || fail "$app: ohne eigene Registrierung sind MAIL_GRAPH_-Angaben gesetzt"
  [[ "$(running_env "$app" MAIL_MAILBOX)" == "support@xperteer.example" ]] || fail "$app: das Postfach hat die laufenden Container nicht erreicht"
done
ok "SD_MAIL_MAILBOX: Web-App und Worker erhalten Postfach (kleingeschrieben) und Vorgaben; es gilt die App-Registrierung der Anmeldung"
[[ "$(calls '"permission"')" == "0" && "$(calls 'Mail\.')" == "0" && "$(calls '"credential", "reset"')" == "0" ]] || fail "deploy verändert Berechtigungen oder Schlüssel der App-Registrierung"
{ said "E-Mail-Postfach:      support@xperteer.example" && said "Postfach support@xperteer.example, App-Registrierung $(yaml sd-app env.ENTRA_CLIENT_ID)" && said "docs/MAIL.md"; } || fail "Übersicht oder Hinweis auf docs/MAIL.md fehlt"
ok "deploy erteilt der App-Registrierung keine Graph-Berechtigung, nennt das Postfach und verweist auf docs/MAIL.md"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_TICKET_TAG=HELP SD_MAIL_SYNC_INTERVAL_SECONDS=120 SD_MAIL_MAX_ATTACHMENTS_MB=10 \
  SD_MAIL_GRAPH_TENANT_ID=kunde.onmicrosoft.com SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" SD_MAIL_GRAPH_CLIENT_SECRET="$MAIL_SECRET" run deploy || fail "deploy mit eigener Registrierung für das Postfach schlägt fehl"
for app in sd-app sd-worker; do
  [[ "$(yaml "$app" env.MAIL_TICKET_TAG)" == "HELP" && "$(yaml "$app" env.MAIL_SYNC_INTERVAL_SECONDS)" == "120" && "$(yaml "$app" env.MAIL_MAX_ATTACHMENTS_MB)" == "10" && "$(yaml "$app" env.MAIL_GRAPH_TENANT_ID)" == "kunde.onmicrosoft.com" && "$(yaml "$app" env.MAIL_GRAPH_CLIENT_ID)" == "$MAIL_APP" ]] || fail "$app: geänderte E-Mail-Einstellungen fehlen"
  [[ "$(yaml "$app" envref.MAIL_GRAPH_CLIENT_SECRET)" == "mail-graph-client-secret" && "$(yaml "$app" secret.mail-graph-client-secret)" == "$MAIL_SECRET" ]] || fail "$app: Schlüssel des Postfachs ist kein Geheimnis der Container App oder nicht unverändert"
  [[ "$(app_state "$app" running_secrets.mail-graph-client-secret)" == "$MAIL_SECRET" ]] || fail "$app: der Schlüssel des Postfachs hat die laufenden Container nicht erreicht"
done
grep -q "M~9" "$MOCK_AZ_STATE/last.out" && fail "Clientschlüssel des Postfachs erscheint in der Ausgabe"
said "App-Registrierung ${MAIL_APP}" || fail "die Übersicht nennt die eigene Registrierung nicht"
ok "eigene App-Registrierung für das Postfach: Schlüssel als Geheimnis der Container Apps (Web und Worker), nie in der Ausgabe"
reset_log
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" SD_ROTATE_SECRETS=1 run deploy || fail "deploy ohne erneute Angabe des Schlüssels schlägt fehl"
[[ "$(yaml sd-app secret.mail-graph-client-secret)" == "$MAIL_SECRET" && "$(app_state sd-worker running_secrets.mail-graph-client-secret)" == "$MAIL_SECRET" && "$(yaml sd-app env.MAIL_TICKET_TAG)" == "SD" ]] || fail "der ausgerollte Schlüssel des Postfachs bleibt nicht erhalten"
ok "ohne erneute Angabe bleibt der ausgerollte Schlüssel des Postfachs erhalten – auch bei SD_ROTATE_SECRETS=1"
reset_log
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="abcdef01-2345-6789-abcd-000000000000" run deploy && fail "andere Registrierung ohne Schlüssel muss zum Abbruch führen"
said "SD_MAIL_GRAPH_CLIENT_SECRET" || fail "fehlender Schlüssel des Postfachs wird nicht erklärt"
MOCK_MASKED_SECRETS=1 SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" run deploy && fail "ein nicht im Klartext lesbarer Schlüssel darf nicht übernommen werden"
[[ "$(calls '"containerapp", "update"')" == "0" && "$(calls '"acr", "build"')" == "0" && "$(calls '"create"')" == "0" && "$(yaml sd-app secret.mail-graph-client-secret)" == "$MAIL_SECRET" ]] || fail "trotz fehlendem Schlüssel des Postfachs wurde ausgerollt"
ok "fehlt der Schlüssel (andere Registrierung oder nicht lesbar): Abbruch mit Hinweis, bevor etwas verändert wird"
BEFORE_REV="$(app_state sd-worker revision)"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="$MAIL_APP" SD_MAIL_GRAPH_CLIENT_SECRET="neuer~Schluessel.2" SD_IMAGE="$(yaml sd-app image)" run deploy || fail "deploy mit neuem Schlüssel des Postfachs schlägt fehl"
[[ "$(app_state sd-worker revision)" == "$((BEFORE_REV + 1))" && "$(app_state sd-worker running_secrets.mail-graph-client-secret)" == "neuer~Schluessel.2" && "$(app_state sd-app running_secrets.mail-graph-client-secret)" == "neuer~Schluessel.2" ]] || fail "ein neuer Schlüssel des Postfachs erreicht die laufenden Container nicht"
ok "ein geänderter Schlüssel des Postfachs erreicht die laufenden Container (neue Revision)"
sleep 1 # das Image-Tag enthält die Uhrzeit (siehe unten)
run update || fail "update mit eingerichteter E-Mail-Anbindung schlägt fehl"
for app in sd-app sd-worker; do
  [[ "$(running_env "$app" MAIL_MAILBOX)" == "support@xperteer.example" && "$(running_env "$app" MAIL_GRAPH_CLIENT_SECRET)" == "secretRef:mail-graph-client-secret" && "$(app_state "$app" running_secrets.mail-graph-client-secret)" == "neuer~Schluessel.2" ]] || fail "$app: update verändert die E-Mail-Einstellungen"
done
run status || fail "status schlägt fehl"
said "E-Mail:  support@xperteer.example" || fail "status nennt das Postfach nicht"
run deploy || fail "deploy ohne SD_MAIL_MAILBOX schlägt fehl"
for app in sd-app sd-worker; do
  [[ "$(yaml "$app" env-names)" != *MAIL_* && "$(yaml "$app" secret-names)" != *mail-* && -z "$(running_env "$app" MAIL_MAILBOX)" ]] || fail "$app: deploy ohne SD_MAIL_MAILBOX schaltet die E-Mail-Anbindung nicht aus"
done
run status || fail "status schlägt fehl"
said "E-Mail:  ausgeschaltet" || fail "status nennt die ausgeschaltete E-Mail-Anbindung nicht"
ok "update behält die E-Mail-Einstellungen; ein deploy ohne SD_MAIL_MAILBOX schaltet die Anbindung in Web-App und Worker aus"
sleep 1

echo "Neue Version ausrollen"
reset_log
BEFORE_APP="$(app_state sd-app revision)"
run update || fail "update schlägt fehl"
IMAGE="$(cat "$MOCK_AZ_STATE/rolled/sd-app")"
[[ "$IMAGE" =~ ^sdacr[0-9a-f]{8}\.azurecr\.io/servicedesk:[0-9]{8}-[0-9]{6}-[0-9a-z]+$ && "$(cat "$MOCK_AZ_STATE/rolled/sd-worker")" == "$IMAGE" ]] || fail "update rollt nicht dasselbe neue Image aus: $IMAGE"
[[ "$(calls '"--yaml"')" == "0" && "$(calls '"flexible-server"')" == "0" && "$(calls '"ad", ')" == "0" ]] || fail "update darf Konfiguration und Geheimnisse nicht anfassen"
[[ "$(app_state sd-app revision)" == "$((BEFORE_APP + 1))" && "$(app_state sd-app ready)" == "$(app_state sd-app revision)" ]] || fail "update hat keine neue, bereite Revision erzeugt"
ok "update baut und rollt nur das Image aus (erst App, dann Worker)"
reset_log
sleep 1 # das Image-Tag enthält die Uhrzeit: zwei Läufe in derselben Sekunde wären dasselbe Image
MOCK_NOT_READY=sd-app run update && fail "update muss scheitern, wenn die neue Revision der App nicht bereit wird"
[[ "$(calls '"-n", "sd-worker", "--image"')" == "0" ]] || fail "Worker wurde aktualisiert, obwohl die neue App-Revision nicht läuft"
grep -q "logs app" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf die Logs fehlt"
ok "update: Die alte Revision antwortet weiter – ohne bereite neue Revision bleibt der Worker unverändert"
sleep 1
MOCK_HEALTH=403 run update || fail "update darf nicht an einer IP-Beschränkung (403 von außen) scheitern"
grep -q "IP-Beschränkung" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf die IP-Beschränkung fehlt"
ok "eine IP-Beschränkung (403 für die Abfrage von außen) blockiert das Ausrollen nicht"
run status || fail "status schlägt fehl"
grep -q "https://sd-app.happyriver" "$MOCK_AZ_STATE/last.out" || fail "status zeigt die Adresse nicht"
ok "status zeigt Adresse und Zustand"

echo "Abbruch und Wiederaufnahme"
fresh
MOCK_NOT_READY=sd-app run deploy && fail "deploy muss scheitern, wenn die Web-App nicht bereit wird"
[[ ! -e "$MOCK_AZ_STATE/app/sd-worker" ]] || fail "Worker darf ohne bereite Web-App nicht starten"
grep -q "logs app" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf die Logs fehlt"
ok "bricht ab, wenn die Web-App nicht bereit wird – Worker wird nicht gestartet"
REDIS_FIRST="$(app_state sd-redis running_secrets.redis-password)"
reset_log
run deploy || fail "Wiederaufnahme nach Abbruch schlägt fehl"
[[ "$(app_state sd-redis running_secrets.redis-password)" == "$REDIS_FIRST" && "$(password_of "$(app_state sd-worker running_secrets.redis-url)")" == "$REDIS_FIRST" ]] || fail "nach Wiederaufnahme haben Redis und Worker verschiedene Kennwörter"
[[ "$(app_state sd-app running_secrets.database-url)" == "$(yaml sd-app secret.database-url)" && "$(calls '"ad", "app", "create"')" == "0" && "$(calls '"flexible-server", "create"')" == "0" ]] || fail "Wiederaufnahme legt doppelt an oder verwendet veraltete Zugangsdaten"
[[ "$(cat "$MOCK_AZ_STATE"/pg/*)" == "$(password_of "$(yaml sd-app secret.database-url)")" ]] || fail "Datenbankkennwort von Server und App weichen nach Wiederaufnahme ab"
ok "Wiederaufnahme: Redis behält sein Kennwort, Datenbank und App stimmen überein, nichts doppelt"
fresh
MOCK_BUILD_FAILS=1 run deploy && fail "deploy muss bei fehlgeschlagenem Build scheitern"
[[ ! -e "$MOCK_AZ_STATE/pg" && ! -e "$MOCK_AZ_STATE/env" && ! -e "$MOCK_AZ_STATE/entra" ]] || fail "nach fehlgeschlagenem Build wurde weiter angelegt"
ok "fehlgeschlagener Build: weder Datenbank noch Umgebung noch App-Registrierung angelegt"
run deploy || fail "deploy nach behobenem Build schlägt fehl"
reset_log
MOCK_TRANSIENT_ERROR="network vnet show" run deploy && fail "ein vorübergehender Fehler bei der Abfrage muss abbrechen"
[[ "$(calls '"vnet", "create"')" == "0" ]] || fail "nach einem Abfragefehler wurde ein vorhandenes Netz neu angelegt"
grep -q "Abfrage fehlgeschlagen" "$MOCK_AZ_STATE/last.out" || fail "Abfragefehler wird nicht benannt"
ok "Abfragefehler gilt nicht als „nicht vorhanden“ – Vorhandenes wird nie neu angelegt"
MOCK_PG_STATE=Updating run deploy && fail "ein Datenbankserver, der nicht bereit wird, muss zum Abbruch führen"
grep -q "wird noch bereitgestellt" "$MOCK_AZ_STATE/last.out" || fail "Warten auf den Datenbankserver wird nicht gemeldet"
MOCK_PG_STATE=Stopped run deploy && fail "ein gestoppter Datenbankserver muss zum Abbruch führen"
grep -q "Stopped" "$MOCK_AZ_STATE/last.out" || fail "Zustand des Datenbankservers wird nicht genannt"
ok "wartet auf Ressourcen, die nach einem Abbruch noch bereitgestellt werden; meldet gestoppte"

echo "Eingaben und Umgebung"
fresh
DATABASE_URL="postgresql://fremd:geheim@localhost:5432/andere" REDIS_URL="redis://localhost:6379" run deploy || fail "deploy mit DATABASE_URL in der Shell schlägt fehl"
[[ "$(yaml sd-app secret.database-url)" == *"@sd-pg-"*".postgres.database.azure.com:5432/servicedesk?sslmode=require" && "$(yaml sd-app secret.redis-url)" == *"@sd-redis:6379" ]] || fail "Variablen der aufrufenden Shell wurden als Geheimnis übernommen: $(yaml sd-app secret.database-url)"
ok "DATABASE_URL/REDIS_URL aus der aufrufenden Shell werden nie übernommen"
fresh
MOCK_NOT_LOGGED_IN=1 run deploy && fail "deploy muss ohne Anmeldung scheitern"
grep -q "az login" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf az login fehlt"
[[ "$(calls '"create"')" == "0" ]] || fail "ohne Anmeldung wurde etwas angelegt"
ok "ohne Azure-Anmeldung: klare Meldung, nichts angelegt"
fresh
SD_PREFIX="Zu-Lang!" run deploy && fail "ungültiger Präfix muss abgelehnt werden"
ok "ungültiger Präfix wird abgelehnt"
SD_MAIL_MAILBOX=support@xperteer.example SD_MAIL_GRAPH_CLIENT_ID="abcdef01-2345-6789-abcd-ef0123456789" run deploy && fail "eigene Registrierung für das Postfach ohne Schlüssel muss bei der Erstbereitstellung abgelehnt werden"
grep -q "SD_MAIL_GRAPH_CLIENT_SECRET" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf SD_MAIL_GRAPH_CLIENT_SECRET fehlt"
[[ "$(calls '"create"')" == "0" && "$(calls '"provider", "register"')" == "0" ]] || fail "trotz fehlendem Schlüssel des Postfachs wurde etwas angelegt"
ok "Erstbereitstellung mit eigener Registrierung für das Postfach ohne Schlüssel: Abbruch vor dem ersten Anlegen"
MOCK_SIGNED_IN_UPN="gast_firma.de#EXT#@xperteer.onmicrosoft.com" run deploy && fail "Gastkonto als Administrator muss abgelehnt werden"
[[ "$(calls '"create"')" == "0" ]] || fail "mit Gastkonto wurde etwas angelegt"
grep -q "SD_ADMIN_EMAILS" "$MOCK_AZ_STATE/last.out" || fail "Hinweis auf SD_ADMIN_EMAILS fehlt"
ok "Gastkonto: Abbruch vor dem ersten Anlegen, Hinweis auf SD_ADMIN_EMAILS"
fresh
printf '# Einstellungen\nSD_ADMIN_EMAILS="Chefin@Xperteer.Example"\nSD_MAX_UPLOAD_MB=50\n' >"$SCRATCH/einstellungen.env"
SD_SETTINGS_FILE="$SCRATCH/einstellungen.env" SD_MAX_UPLOAD_MB=10 run deploy || fail "deploy mit Einstellungsdatei schlägt fehl"
[[ "$(yaml sd-app env.INITIAL_ADMIN_EMAILS)" == "chefin@xperteer.example" && "$(yaml sd-app env.MAX_UPLOAD_MB)" == "10" ]] || fail "Einstellungsdatei oder Vorrang der Umgebungsvariablen falsch"
[[ "$(calls '"signed-in-user"')" == "0" ]] || fail "trotz SD_ADMIN_EMAILS wurde das angemeldete Konto abgefragt"
printf 'SD_MAX_UPLOAD_MB=5\nSD_MAX_UPLOAD_MB=7   \n' >"$SCRATCH/doppelt.env"
SD_SETTINGS_FILE="$SCRATCH/doppelt.env" run deploy || fail "deploy mit doppelter Angabe schlägt fehl"
[[ "$(yaml sd-app env.MAX_UPLOAD_MB)" == "7" ]] || fail "bei doppelter Angabe gilt nicht die letzte bzw. Leerzeichen am Zeilenende stören"
printf 'rm -rf /\n' >"$SCRATCH/boese.env"
SD_SETTINGS_FILE="$SCRATCH/boese.env" run deploy && fail "Einstellungsdatei mit Shell-Code muss abgelehnt werden"
printf 'export SD_ENTRA_CLIENT_SECRET=streng-geheim\n' >"$SCRATCH/export.env"
SD_SETTINGS_FILE="$SCRATCH/export.env" run deploy && fail "Zeile mit export muss abgelehnt werden"
grep -q "streng-geheim" "$MOCK_AZ_STATE/last.out" && fail "Fehlermeldung zur Einstellungsdatei gibt ein Geheimnis aus"
grep -q "Zeile 1" "$MOCK_AZ_STATE/last.out" || fail "Fehlermeldung nennt die Zeilennummer nicht"
reset_log
SD_SETTINGS_FILE="$SCRATCH/gibt-es-nicht.env" run deploy && fail "eine ausdrücklich genannte, fehlende Einstellungsdatei muss zum Abbruch führen"
[[ "$(calls '"create"')" == "0" && "$(calls '"update"')" == "0" ]] || fail "trotz fehlender Einstellungsdatei wurde mit Standardwerten bereitgestellt"
ok "Einstellungsdatei: gelesen statt ausgeführt, letzte Angabe gilt, Fehler ohne Inhalt, fehlende Datei bricht ab"

echo "App-Registrierung"
fresh
MOCK_AD_FORBIDDEN=1 run deploy && fail "deploy muss scheitern, wenn die App-Registrierung nicht erlaubt ist"
grep -q "SD_ENTRA_CLIENT_ID" "$MOCK_AZ_STATE/last.out" || fail "Ausweg über vorhandene App-Registrierung wird nicht genannt"
[[ ! -e "$MOCK_AZ_STATE/app/sd-app" ]] || fail "App wurde ohne Anmeldung bereitgestellt"
ok "fehlendes Recht für App-Registrierungen: verständlicher Abbruch mit Ausweg"
reset_log
SD_ENTRA_CLIENT_ID="12121212-3434-5656-7878-909090909090" SD_ENTRA_CLIENT_SECRET="vorhandenes~Geheimnis" run deploy || fail "deploy mit vorgegebener App-Registrierung schlägt fehl"
[[ "$(calls '"ad", "app"')" == "0" && "$(yaml sd-app env.ENTRA_CLIENT_ID)" == "12121212-3434-5656-7878-909090909090" && "$(yaml sd-app secret.entra-client-secret)" == "vorhandenes~Geheimnis" ]] || fail "vorgegebene App-Registrierung nicht verwendet"
grep -q "api/auth/callback" "$MOCK_AZ_STATE/last.out" || fail "Umleitungs-URI wird nicht genannt"
ok "vorhandene App-Registrierung lässt sich vorgeben (Umleitungs-URI wird genannt)"
fresh
MOCK_GRAPH_LAG=2 SD_ROLLOUT_INTERVAL=0 run deploy || fail "deploy scheitert an der Verzögerung nach dem Anlegen der Registrierung"
ok "Unternehmensanwendung wird nach kurzer Verzögerung im Verzeichnis erneut versucht"
SD_RESOURCE_GROUP=rg-servicedesk-test run deploy || fail "zweite Bereitstellung im selben Mandanten schlägt fehl"
SECOND_APP="$(yaml sd-app env.ENTRA_CLIENT_ID)"
[[ "$SECOND_APP" == "99999999-8888-7777-6666-000000000002" ]] || fail "zweite Bereitstellung verwendet die App-Registrierung der ersten: $SECOND_APP"
python3 - "$MOCK_AZ_STATE/entra" <<'PY' || fail "Registrierung der ersten Bereitstellung wurde von der zweiten verändert"
import json, sys
first = json.load(open(sys.argv[1] + "/app-99999999-8888-7777-6666-000000000001"))
second = json.load(open(sys.argv[1] + "/app-99999999-8888-7777-6666-000000000002"))
assert len(first["secrets"]) == 1 and not first.get("patched_by_create"), first
assert first["displayName"] == "xperteer ServiceDesk" and second["displayName"] == "xperteer ServiceDesk (rg-servicedesk-test)", (first, second)
PY
ok "zwei Bereitstellungen im selben Mandanten bekommen getrennte, unterscheidbare App-Registrierungen"
# Gleichnamige, fremde Registrierung: „az ad app create“ würde sie übernehmen – das Skript muss vorher abbrechen.
SD_RESOURCE_GROUP=rg-dritte SD_ENTRA_APP_NAME="xperteer ServiceDesk" run deploy && fail "gleichnamige fremde App-Registrierung muss zum Abbruch führen"
grep -q "SD_ENTRA_APP_NAME" "$MOCK_AZ_STATE/last.out" || fail "Ausweg bei Namensgleichheit wird nicht genannt"
python3 - "$MOCK_AZ_STATE/entra/app-99999999-8888-7777-6666-000000000001" <<'PY' || fail "fremde gleichnamige App-Registrierung wurde verändert"
import json, sys
app = json.load(open(sys.argv[1]))
assert not app.get("patched_by_create") and "happyriver" in app["redirect"] and len(app["secrets"]) == 1, app
PY
ok "eine fremde App-Registrierung gleichen Namens wird nie übernommen"
fresh
MOCK_PG_DB_FLAG=--database-name run deploy || fail "deploy mit älterer CLI (db create --database-name) schlägt fehl"
ok "funktioniert mit beiden Schreibweisen von „db create“"

echo "Entfernen"
reset_log
ENTRA_APP="$(yaml sd-app env.ENTRA_CLIENT_ID)"
SD_ASSUME_YES=0 run destroy </dev/null && fail "destroy ohne Bestätigung darf nichts löschen"
[[ "$(calls '"group", "delete"')" == "0" ]] || fail "destroy hat ohne Bestätigung gelöscht"
ok "destroy verlangt ohne SD_ASSUME_YES die Eingabe des Gruppennamens"
run destroy || fail "destroy schlägt fehl"
[[ "$(calls '"group", "delete"')" == "1" && "$(calls "\"ad\", \"app\", \"delete\", \"--id\", \"$ENTRA_APP\"")" == "1" && ! -e "$MOCK_AZ_STATE/app" ]] || fail "destroy entfernt nicht alles"
ok "destroy entfernt Ressourcengruppe und die zugehörige App-Registrierung"
fresh
mkdir -p "$MOCK_AZ_STATE/group" && printf '{"location": "westeurope", "tags": null}' >"$MOCK_AZ_STATE/group/rg-servicedesk"
run deploy || fail "deploy in eine vorhandene, fremde Ressourcengruppe schlägt fehl"
[[ "$(calls '"group", "create"')" == "0" ]] || fail "vorhandene Ressourcengruppe wurde überschrieben"
reset_log
run destroy && fail "destroy darf eine nicht selbst angelegte Ressourcengruppe nicht löschen"
[[ "$(calls '"group", "delete"')" == "0" ]] || fail "fremde Ressourcengruppe wurde gelöscht"
SD_FORCE_DESTROY=1 run destroy || fail "destroy mit SD_FORCE_DESTROY schlägt fehl"
ok "vorhandene Ressourcengruppe: wird genutzt, aber nur mit SD_FORCE_DESTROY gelöscht"

printf '\n%s Prüfungen bestanden.\n' "$PASSED"
