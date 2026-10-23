# shellcheck shell=bash
# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111
#
# Web Push (docs/BENACHRICHTIGUNGEN.md): VAPID-Schlüsselpaar des Hosts – eingebunden von infra/host/install.sh und
# geprüft von infra/host/test/web-push-keys.sh.
#
# Das Schlüsselpaar wird beim ersten Einrichten erzeugt und danach immer behalten – auch bei --keep-config und bei
# jeder Aktualisierung: Ein neues Paar machte alle registrierten Geräte ungültig (sie müssten Push neu aktivieren).
#
# Erwartet vom einbindenden Skript: file_value, step, info, die sowie ENV_FILE und ETC_DIR.

# Neues Schlüsselpaar (P-256): gibt „<öffentlich> <privat>“ aus – Base64url ohne Auffüllung, 65 bzw. 32 Byte.
# Mit Node.js (ohne Zusatzpakete); Node.js installiert die Installation vorher.
web_push_new_keypair() {
  node -e '
    const { generateKeyPairSync } = require("node:crypto");
    const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
    process.stdout.write(pub.toString("base64url") + " " + Buffer.from(jwk.d, "base64url").toString("base64url"));
  '
}

# Prüft ein Paar auf die erwarteten Längen: web_push_valid <öffentlich> <privat>
web_push_valid() {
  [[ "$1" =~ ^[A-Za-z0-9_-]{87}$ && "$2" =~ ^[A-Za-z0-9_-]{43}$ ]]
}

# Vorhandenes Paar aus den Einstellungen des Hosts – oder ein neues. Setzt WEB_PUSH_PUBLIC und WEB_PUSH_PRIVATE.
web_push_keys() {
  WEB_PUSH_PUBLIC="$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PUBLIC_KEY)"
  WEB_PUSH_PRIVATE="$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PRIVATE_KEY)"
  if [[ -n "$WEB_PUSH_PUBLIC" && -n "$WEB_PUSH_PRIVATE" ]]; then
    return 0
  fi
  local pair
  pair="$(web_push_new_keypair)" || die "Das Schlüsselpaar für Web Push konnte nicht erzeugt werden (Node.js)."
  WEB_PUSH_PUBLIC="${pair%% *}"
  WEB_PUSH_PRIVATE="${pair##* }"
  web_push_valid "$WEB_PUSH_PUBLIC" "$WEB_PUSH_PRIVATE" || die "Das erzeugte Schlüsselpaar für Web Push ist ungültig."
}

# Zeilen für die Einstellungen der Anwendung: web_push_env_lines <subject aus der Konfiguration (leer: bisheriger Wert)>
# Ohne WEB_PUSH_SUBJECT verwendet die Anwendung mailto:<Support-Postfach> bzw. mailto:servicedesk@<Host>.
web_push_env_lines() {
  local subject="$1"
  [[ -n "$subject" ]] || subject="$(file_value "$ENV_FILE" WEB_PUSH_SUBJECT)"
  web_push_keys
  echo "WEB_PUSH_VAPID_PUBLIC_KEY=${WEB_PUSH_PUBLIC}"
  echo "WEB_PUSH_VAPID_PRIVATE_KEY=${WEB_PUSH_PRIVATE}"
  [[ -z "$subject" ]] || echo "WEB_PUSH_SUBJECT=${subject}"
}

# Prüft WEB_PUSH_SUBJECT aus der Konfiguration (leer erlaubt).
web_push_check_subject() {
  [[ -z "$1" || "$1" =~ ^(mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|https://[A-Za-z0-9./_~%-]+)$ ]] || die "WEB_PUSH_SUBJECT muss „mailto:adresse“ oder eine https-Adresse sein (angegeben: „$1“)."
}

# --keep-config auf Hosts, die vor Web Push eingerichtet wurden: Schlüsselpaar ergänzen, ohne die übrigen Einstellungen
# anzufassen (Besitzer und Rechte der Datei bleiben). Ein vorhandenes Paar bleibt unverändert.
ensure_web_push_keys_in_env() {
  if [[ -n "$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PUBLIC_KEY)" && -n "$(file_value "$ENV_FILE" WEB_PUSH_VAPID_PRIVATE_KEY)" ]]; then
    return 0
  fi
  step "Schlüssel für Web Push"
  web_push_keys
  local tmp
  tmp="$(mktemp "$ETC_DIR/.env.XXXXXX")"
  # Unvollständige Reste (nur eine der beiden Zeilen) entfernen, dann das Paar anhängen.
  grep -v -E '^WEB_PUSH_VAPID_(PUBLIC|PRIVATE)_KEY=' "$ENV_FILE" >"$tmp" || true
  chown --reference="$ENV_FILE" "$tmp" 2>/dev/null || true
  chmod --reference="$ENV_FILE" "$tmp" 2>/dev/null || true
  [[ ! -s "$tmp" || -z "$(tail -c 1 "$tmp")" ]] || echo >>"$tmp"
  {
    echo "WEB_PUSH_VAPID_PUBLIC_KEY=${WEB_PUSH_PUBLIC}"
    echo "WEB_PUSH_VAPID_PRIVATE_KEY=${WEB_PUSH_PRIVATE}"
  } >>"$tmp" || {
    rm -f "$tmp"
    die "Die Einstellungen konnten nicht ergänzt werden (Datenträger voll?)."
  }
  mv "$tmp" "$ENV_FILE"
  info "WEB_PUSH_VAPID_PUBLIC_KEY und WEB_PUSH_VAPID_PRIVATE_KEY ergänzt"
}
