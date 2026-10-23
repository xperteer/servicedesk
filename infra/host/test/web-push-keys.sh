#!/usr/bin/env bash
#
# Trockenlauf für das VAPID-Schlüsselpaar von Web Push in infra/host/install.sh (infra/host/lib/web-push-keys.sh):
# Erzeugen beim Einrichten, Behalten bei jedem weiteren Lauf, Ergänzen bei --keep-config auf älteren Hosts.
# Voraussetzungen: bash, Node.js.
#
#   infra/host/test/web-push-keys.sh        (oder: npm run test:infra)
#
# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL="$HERE/../install.sh"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT

PASSED=0
ok() {
  PASSED=$((PASSED + 1))
  printf '  ✓ %s\n' "$1"
}
fail() {
  printf '\n  ✗ %s\n' "$1" >&2
  exit 1
}

# Umgebung, die install.sh der Bibliothek bereitstellt – file_value genau so, wie es im Skript steht.
ETC_DIR="$SCRATCH/etc"
ENV_FILE="$ETC_DIR/servicedesk.env"
mkdir -p "$ETC_DIR"
step() { :; }
info() { :; }
die() {
  printf 'DIE: %s\n' "$*" >&2
  exit 1
}
eval "$(sed -n '/^file_value() {$/,/^}$/p' "$INSTALL")"
declare -F file_value >/dev/null || fail "file_value nicht in install.sh gefunden"
# shellcheck source=infra/host/lib/web-push-keys.sh
source "$HERE/../lib/web-push-keys.sh"

printf 'Web Push: VAPID-Schlüsselpaar des Hosts\n'

# Ein Paar gehört zusammen: Der öffentliche Schlüssel ergibt sich aus dem privaten.
matches() {
  node -e '
    const { createECDH } = require("node:crypto");
    const e = createECDH("prime256v1");
    e.setPrivateKey(Buffer.from(process.argv[2], "base64url"));
    process.exit(e.getPublicKey().toString("base64url") === process.argv[1] ? 0 : 1);
  ' "$1" "$2"
}

pair="$(web_push_new_keypair)"
pub="${pair%% *}"
priv="${pair##* }"
web_push_valid "$pub" "$priv" || fail "Neues Paar hat nicht die erwarteten Längen ($pub / $priv)"
matches "$pub" "$priv" || fail "Öffentlicher und privater Schlüssel passen nicht zusammen"
[[ "$(node -e 'process.stdout.write(String(Buffer.from(process.argv[1], "base64url")[0]))' "$pub")" == "4" ]] || fail "Öffentlicher Schlüssel ist kein unkomprimierter Punkt"
ok "erzeugt ein gültiges P-256-Paar (65 bzw. 32 Byte, Base64url) mit Node.js"
[[ "$(web_push_new_keypair)" != "$pair" ]] || fail "Zwei Läufe ergaben dasselbe Paar"
ok "jedes neue Paar ist zufällig"

# Einrichten (--config): ohne vorhandene Einstellungen neu, mit vorhandenen unverändert.
: >"$ENV_FILE"
lines="$(web_push_env_lines "")"
first_pub="$(sed -n 's/^WEB_PUSH_VAPID_PUBLIC_KEY=//p' <<<"$lines")"
first_priv="$(sed -n 's/^WEB_PUSH_VAPID_PRIVATE_KEY=//p' <<<"$lines")"
web_push_valid "$first_pub" "$first_priv" || fail "Einstellungen ohne gültiges Paar: $lines"
grep -q '^WEB_PUSH_SUBJECT=' <<<"$lines" && fail "WEB_PUSH_SUBJECT ohne Angabe gesetzt"
ok "erstes Einrichten: Paar erzeugt, ohne WEB_PUSH_SUBJECT (Vorgabe der Anwendung)"

printf 'APP_URL=https://sd.example\n%s\nWEB_PUSH_SUBJECT=mailto:it@firma.example\n' "$lines" >"$ENV_FILE"
again="$(web_push_env_lines "")"
[[ "$(sed -n 's/^WEB_PUSH_VAPID_PUBLIC_KEY=//p' <<<"$again")" == "$first_pub" && "$(sed -n 's/^WEB_PUSH_VAPID_PRIVATE_KEY=//p' <<<"$again")" == "$first_priv" ]] || fail "Erneutes Einrichten hat das Paar geändert"
grep -qx 'WEB_PUSH_SUBJECT=mailto:it@firma.example' <<<"$again" || fail "Bisheriges WEB_PUSH_SUBJECT nicht behalten"
grep -qx 'WEB_PUSH_SUBJECT=mailto:neu@firma.example' <<<"$(web_push_env_lines "mailto:neu@firma.example")" || fail "WEB_PUSH_SUBJECT aus der Konfiguration nicht übernommen"
ok "erneutes Einrichten behält das Paar; WEB_PUSH_SUBJECT aus der Konfiguration oder wie bisher"

(web_push_check_subject "mailto:it@firma.example" && web_push_check_subject "https://sd.firma.example/kontakt" && web_push_check_subject "") || fail "Gültiges WEB_PUSH_SUBJECT abgelehnt"
if (web_push_check_subject "http://unsicher.example" 2>/dev/null); then fail "http-Adresse als WEB_PUSH_SUBJECT angenommen"; fi
if (web_push_check_subject "mailto:a@b c" 2>/dev/null); then fail "WEB_PUSH_SUBJECT mit Leerzeichen angenommen"; fi
ok "WEB_PUSH_SUBJECT nur als mailto: oder https://"

# Aktualisieren (--keep-config) eines Hosts von vor Web Push: Paar ergänzen, alles andere unverändert.
printf 'APP_URL=https://sd.example\nSETTINGS_ENCRYPTION_KEY=abc\nWEB_PUSH_VAPID_PUBLIC_KEY=unvollständig' >"$ENV_FILE"
chmod 0640 "$ENV_FILE"
ensure_web_push_keys_in_env
grep -qx 'APP_URL=https://sd.example' "$ENV_FILE" || fail "Übrige Einstellungen verändert"
grep -qx 'SETTINGS_ENCRYPTION_KEY=abc' "$ENV_FILE" || fail "Übrige Einstellungen verändert"
[[ "$(grep -c '^WEB_PUSH_VAPID_PUBLIC_KEY=' "$ENV_FILE")" == "1" ]] || fail "Unvollständiger Rest nicht ersetzt"
kept_pub="$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PUBLIC_KEY)"
kept_priv="$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PRIVATE_KEY)"
web_push_valid "$kept_pub" "$kept_priv" || fail "Ergänztes Paar hat nicht die erwarteten Längen"
matches "$kept_pub" "$kept_priv" || fail "Ergänztes Paar passt nicht zusammen"
[[ "$(stat -c %a "$ENV_FILE")" == "640" ]] || fail "Rechte der Einstellungsdatei geändert ($(stat -c %a "$ENV_FILE"))"
ok "--keep-config ergänzt ein fehlendes Paar, ersetzt Reste, behält Rechte und übrige Zeilen"

before="$(sha256sum "$ENV_FILE")"
ensure_web_push_keys_in_env
[[ "$(sha256sum "$ENV_FILE")" == "$before" ]] || fail "Vorhandenes Paar bei --keep-config verändert"
ok "--keep-config und Aktualisierungen lassen ein vorhandenes Paar unverändert"

# Verdrahtung in install.sh: beim Einrichten (die Muster sind wörtlicher Skripttext, keine Ausdrücke) über write_env_files, bei --keep-config über ensure_web_push_keys_in_env.
# shellcheck disable=SC2016
grep -q 'push_lines="$(web_push_env_lines "$WEB_PUSH_SUBJECT")"' "$INSTALL" || fail "write_env_files erzeugt die Zeilen für Web Push nicht"
grep -q "printf '%s\\\\n' \"\$push_lines\"" "$INSTALL" || fail "write_env_files schreibt die Zeilen für Web Push nicht"
awk '/^else$/{e=1} e&&/ensure_web_push_keys_in_env/{f=1} END{exit f?0:1}' "$INSTALL" || fail "--keep-config ergänzt das Paar nicht"
# shellcheck disable=SC2016
grep -q 'source "$(dirname "${BASH_SOURCE\[0\]}")/lib/web-push-keys.sh"' "$INSTALL" || fail "install.sh bindet lib/web-push-keys.sh nicht ein"
ok "install.sh: Einrichten und --keep-config verwenden die Bibliothek"

printf '\n%s Prüfungen bestanden.\n' "$PASSED"
