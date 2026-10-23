#!/usr/bin/env bash
#
# xperteer ServiceDesk – Installation und Aktualisierung auf einem Host ohne Docker (Ubuntu 24.04).
#
# Richtet auf einem frischen Host alles ein und aktualisiert später auf dieselbe Weise:
#   Node.js 22 · PostgreSQL · Redis · Caddy (TLS) · Systemdienste für Web und Worker ·
#   Firewall · automatische Sicherheitsupdates · nächtliche Sicherung
#
# Aufruf (als root):
#   infra/host/install.sh --config <datei> [--source <verzeichnis|archiv.tar.gz>]
#       Einrichten oder Einstellungen ändern. Die Konfigurationsdatei enthält KEY=Wert-Zeilen
#       (siehe docs/HOST.md). Sie wird gelesen, nicht ausgeführt.
#   infra/host/install.sh --keep-config [--source <verzeichnis|archiv.tar.gz>]
#       Nur eine neue Version einspielen; die Einstellungen des Hosts bleiben unverändert.
#
# Ohne --source wird das Repository verwendet, in dem dieses Skript liegt.
#
# Das Skript ist wiederholbar. Vorhandene Zugangsdaten (Datenbankkennwort, Clientschlüssel) bleiben
# erhalten, solange die Konfiguration nichts anderes verlangt. Scheitert ein Lauf, läuft die bisherige
# Version mit ihren Einstellungen weiter.

# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111
set -Eeuo pipefail
umask 022

APP_USER="servicedesk"
APP_HOME="/opt/servicedesk"
RELEASES="$APP_HOME/releases"
CURRENT="$APP_HOME/current"
ETC_DIR="/etc/servicedesk"
ENV_FILE="$ETC_DIR/servicedesk.env"
BACKUP_ENV="$ETC_DIR/backup.env"
# Kennzeichnet einen vollständig eingerichteten Host (Voraussetzung für --keep-config).
READY_MARKER="$ETC_DIR/eingerichtet"
DATA_DIR="/var/lib/servicedesk"
CACHE_DIR="/var/cache/servicedesk"
BACKUP_DIR="/var/backups/servicedesk"
# Dienstdefinitionen und Hilfsprogramme je Version – im Besitz von root, außerhalb der Reichweite des Builds.
HOSTFILES="/usr/local/lib/servicedesk/host"
CADDYFILE="/etc/caddy/Caddyfile"
LOG_FILE="${SD_INSTALL_LOG:-/var/log/servicedesk-install.log}"
DB_NAME="servicedesk"
DB_ROLE="servicedesk"
KEEP_RELEASES=3

step() { printf '\n▸ %s\n' "$*"; }
info() { printf '  %s\n' "$*"; }
DIED=0
die() {
  DIED=1
  printf '\nSERVICEDESK_INSTALL_FAILED: %s\n' "$*" >&2
  exit 1
}

show_log_tail() { # <zeilen>
  printf '\n  Letzte Zeilen aus %s:\n' "$LOG_FILE" >&2
  tail -n "$1" "$LOG_FILE" | cut -c1-300 | sed 's/^/    /' >&2
}

# Lange Ausgaben (Paketinstallation, Build) gehen in die Protokolldatei; bei einem Fehler erscheint ihr Ende.
quiet() {
  if ! "$@" >>"$LOG_FILE" 2>&1; then
    show_log_tail 25
    [[ "$1" == "run_app" ]] && shift 3
    die "Befehl fehlgeschlagen: $*"
  fi
}

random_secret() {
  local raw=""
  while [[ ${#raw} -lt 40 ]]; do
    raw="$(LC_ALL=C tr -dc 'A-Za-z0-9' < <(head -c 512 /dev/urandom))"
  done
  printf '%s' "${raw:0:40}"
}

# Schlüssel für Zugangsdaten, die Administratoren in der Oberfläche hinterlegen (API-Schlüssel für Lexware Office):
# 32 zufällige Byte als 64 Hex-Zeichen. Ein vorhandener Schlüssel bleibt immer erhalten – ein neuer machte die damit
# verschlüsselten Werte unlesbar.
settings_key() {
  local key
  key="$(file_value "$ENV_FILE" SETTINGS_ENCRYPTION_KEY)"
  if [[ -z "$key" ]]; then
    key="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
    [[ ${#key} -eq 64 ]] || die "Es konnte kein zufälliger Schlüssel erzeugt werden (/dev/urandom)."
  fi
  printf '%s' "$key"
}

# Für Hosts, die vor Einführung des Schlüssels eingerichtet wurden: bei --keep-config ergänzen, ohne die übrigen
# Einstellungen anzufassen (Besitzer und Rechte der Datei bleiben).
ensure_settings_key_in_env() {
  [[ -n "$(file_value "$ENV_FILE" SETTINGS_ENCRYPTION_KEY)" ]] && return 0
  step "Schlüssel für gespeicherte Zugangsdaten"
  local tmp
  tmp="$(mktemp "$ETC_DIR/.env.XXXXXX")"
  cp -p "$ENV_FILE" "$tmp" || {
    rm -f "$tmp"
    die "Die Einstellungen konnten nicht ergänzt werden (Datenträger voll?)."
  }
  [[ -z "$(tail -c 1 "$tmp")" ]] || echo >>"$tmp"
  echo "SETTINGS_ENCRYPTION_KEY=$(settings_key)" >>"$tmp"
  mv "$tmp" "$ENV_FILE"
  info "SETTINGS_ENCRYPTION_KEY ergänzt"
}

# Web Push: VAPID-Schlüsselpaar erzeugen und behalten (web_push_env_lines, ensure_web_push_keys_in_env).
# shellcheck source=infra/host/lib/web-push-keys.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/web-push-keys.sh"

# ───────────────────────────── Zurückrollen ─────────────────────────────

# Zustand dieses Laufs: Was wurde bereits verändert und muss bei einem Fehlschlag zurückgenommen werden?
ACTIVATED=0           # 1: Die neue Version läuft und antwortet – ab hier wird nichts mehr zurückgenommen.
ROLLED_BACK=0
SWITCHED=0            # 1: Der Verweis „current“ zeigt auf die neue Version.
HOSTFILES_INSTALLED=0 # 1: Dienstdefinitionen/Hilfsprogramme der neuen Version sind installiert.
PREVIOUS_RELEASE=""   # Pfad der bisher aktiven Version (leer bei der ersten Installation)
ENV_SAVED=""          # Kopie der bisherigen Einstellungen
BACKUP_SAVED=""       # Kopie des bisherigen Sicherungsziels
CADDY_SAVED=""        # Kopie der bisherigen Webserver-Konfiguration
CADDY_CHANGED=0
OLD_DB_PASSWORD=""
DB_PASSWORD_CHANGED=0
RELEASE_DIR=""
RELEASE_ID=""
FAILED_LINE=""

rollback() {
  [[ "$ROLLED_BACK" == "1" ]] && return 0
  ROLLED_BACK=1
  # Das Zurückrollen läuft zu Ende – auch wenn die Ausgabe niemand mehr liest oder erneut abgebrochen wird.
  trap '' HUP INT TERM PIPE
  set +e
  if [[ "$SWITCHED" == "1" ]]; then
    if [[ -n "$PREVIOUS_RELEASE" ]]; then
      ln -sfn "$PREVIOUS_RELEASE" "$CURRENT.neu" && mv -T "$CURRENT.neu" "$CURRENT"
    else
      rm -f "$CURRENT"
    fi
  fi
  if [[ -n "$ENV_SAVED" && -f "$ENV_SAVED" ]]; then
    mv -f "$ENV_SAVED" "$ENV_FILE"
    printf '  Die bisherigen Einstellungen wurden wiederhergestellt.\n' >&2
  fi
  if [[ -n "$BACKUP_SAVED" && -f "$BACKUP_SAVED" ]]; then
    mv -f "$BACKUP_SAVED" "$BACKUP_ENV"
  fi
  if [[ "$DB_PASSWORD_CHANGED" == "1" && -n "$OLD_DB_PASSWORD" ]]; then
    printf 'ALTER ROLE "%s" LOGIN PASSWORD %s;\n' "$DB_ROLE" "'$OLD_DB_PASSWORD'" | psql_admin_stdin >>"$LOG_FILE" 2>&1
  fi
  if [[ "$CADDY_CHANGED" == "1" && -n "$CADDY_SAVED" && -f "$CADDY_SAVED" ]]; then
    cp -p "$CADDY_SAVED" "$CADDYFILE"
    systemctl restart caddy >>"$LOG_FILE" 2>&1
  fi
  local previous_id=""
  [[ -n "$PREVIOUS_RELEASE" ]] && previous_id="$(basename "$PREVIOUS_RELEASE")"
  if [[ "$HOSTFILES_INSTALLED" == "1" && -n "$previous_id" && -d "$HOSTFILES/$previous_id" ]]; then
    install_host_files "$previous_id" >>"$LOG_FILE" 2>&1
  fi
  if [[ "$SWITCHED" == "1" ]]; then
    if [[ -n "$PREVIOUS_RELEASE" ]]; then
      systemctl restart servicedesk-web.service servicedesk-worker.service >>"$LOG_FILE" 2>&1
      if wait_for_health; then
        printf '  Die vorherige Version (%s) läuft wieder.\n' "$previous_id" >&2
      else
        printf '  ACHTUNG: Auch die wieder aktivierte vorherige Version (%s) antwortet nicht. Protokoll: journalctl -u servicedesk-web\n' "$previous_id" >&2
      fi
    else
      # Erste Installation: nichts zum Zurückkehren – Dienste anhalten, damit sie nicht in einer Schleife neu starten.
      systemctl disable --now servicedesk-web.service servicedesk-worker.service >>"$LOG_FILE" 2>&1
    fi
  fi
  # Unfertige Version entfernen.
  if [[ -n "$RELEASE_DIR" && -d "$RELEASE_DIR" && "$(readlink "$CURRENT" 2>/dev/null)" != "$RELEASE_DIR" ]]; then
    rm -rf "$RELEASE_DIR"
    [[ -n "$RELEASE_ID" ]] && rm -rf "${HOSTFILES:?}/$RELEASE_ID"
  fi
  return 0
}

on_exit() {
  local code=$?
  trap - EXIT ERR
  trap '' HUP INT TERM PIPE
  if [[ "$code" != "0" && "$ACTIVATED" != "1" ]]; then
    rollback
  fi
  [[ -n "$ENV_SAVED" ]] && rm -f "$ENV_SAVED"
  [[ -n "$BACKUP_SAVED" ]] && rm -f "$BACKUP_SAVED"
  [[ -n "$CADDY_SAVED" ]] && rm -f "$CADDY_SAVED"
  # Jeder Fehlschlag endet mit dem Kennzeichen – auch ein unerwarteter Abbruch oder ein Signal.
  if [[ "$code" != "0" && "$DIED" != "1" ]]; then
    printf '\nSERVICEDESK_INSTALL_FAILED: Unerwarteter Abbruch (Status %s%s). Protokoll: %s\n' "$code" "${FAILED_LINE:+, Zeile $FAILED_LINE}" "$LOG_FILE" >&2
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'FAILED_LINE=$LINENO' ERR
# Ohne diese Zeilen sähe on_exit nach einem Signal den Status 0 und nähme nichts zurück.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# Liest niemand mehr die Ausgabe (getrennte Verbindung, beendetes „| tee“), endet der Lauf ebenfalls geordnet.
trap 'exit 141' PIPE

# ───────────────────────────── Eingaben ─────────────────────────────

CONFIG=""
SOURCE=""
KEEP_CONFIG=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      [[ $# -ge 2 ]] || die "Nach --config fehlt die Datei."
      CONFIG="$2"
      shift 2
      ;;
    --source)
      [[ $# -ge 2 ]] || die "Nach --source fehlt das Verzeichnis oder Archiv."
      SOURCE="$2"
      shift 2
      ;;
    --keep-config)
      KEEP_CONFIG=1
      shift
      ;;
    -h | --help)
      sed -n '3,21p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unbekannte Angabe: $1" ;;
  esac
done

[[ "$(id -u)" == "0" ]] || die "Die Installation muss als root laufen (sudo)."
# Nie zwei Läufe gleichzeitig (etwa ein zweiter Aufruf, während der erste noch baut).
exec 9>/run/servicedesk-install.lock
flock -n 9 || die "Auf diesem Host läuft bereits eine Installation. Bitte deren Ende abwarten."
if [[ "$KEEP_CONFIG" == "1" ]]; then
  [[ -z "$CONFIG" ]] || die "--keep-config und --config schließen sich aus."
  [[ -f "$ENV_FILE" && -f "$READY_MARKER" ]] || die "Dieser Host ist noch nicht vollständig eingerichtet. Bitte zuerst mit --config <datei> einrichten."
else
  [[ -n "$CONFIG" && -f "$CONFIG" ]] || die "Bitte eine Konfigurationsdatei angeben: --config <datei> (oder --keep-config für eine reine Aktualisierung)."
fi
if [[ -z "$SOURCE" ]]; then
  SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fi
[[ -e "$SOURCE" ]] || die "Quelle nicht gefunden: $SOURCE"

mkdir -p "$(dirname "$LOG_FILE")"
: >>"$LOG_FILE"
chmod 600 "$LOG_FILE"
printf '\n===== Installation %s =====\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$LOG_FILE"

# Werte aus einer KEY=Wert-Datei lesen, ohne sie auszuführen: file_value <datei> <schlüssel>
file_value() {
  [[ -f "$1" ]] || return 0
  local line first=1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    # Manche Editoren unter Windows stellen der Datei eine unsichtbare Markierung (BOM) voran.
    [[ "$first" == "1" ]] && line="${line#$'\xef\xbb\xbf'}"
    first=0
    if [[ "$line" == "$2="* ]]; then
      printf '%s' "${line#*=}"
      return 0
    fi
  done <"$1"
}
cfg() { file_value "$CONFIG" "$1"; }

# Liefert den Wert aus der Konfiguration oder die Vorgabe: cfg_or <schlüssel> <vorgabe>
cfg_or() {
  local value
  value="$(cfg "$1")"
  printf '%s' "${value:-$2}"
}

# Werte landen unverändert in Dateien, die systemd zeilenweise liest: keine Leerzeichen, Anführungszeichen o. Ä.
check_plain() { # <name> <wert>
  [[ "$2" =~ ^[A-Za-z0-9._~+/=:@%,\&?-]*$ ]] || die "$1 enthält Zeichen, die nicht unterstützt werden (erlaubt: Buchstaben, Ziffern und . _ ~ + / = : @ % , & ? -)."
}
check_number() { # <name> <wert> <min> <max>
  if ! [[ "$2" =~ ^[0-9]{1,6}$ ]] || ((10#$2 < $3 || 10#$2 > $4)); then
    die "$1 muss eine ganze Zahl von $3 bis $4 sein (angegeben: „$2“)."
  fi
}

# E-Mail-Anbindung: Angaben prüfen – mit denselben Grenzen wie die Anwendung (src/lib/env.ts) – und den
# Clientschlüssel einer eigenen App-Registrierung für das Postfach klären. Ergebnis: MAIL_MAILBOX (leer =
# ausgeschaltet) und MAIL_CLIENT_SECRET.
read_mail_config() {
  check_plain MAIL_MAILBOX "$MAIL_MAILBOX"
  check_plain MAIL_GRAPH_TENANT_ID "$MAIL_GRAPH_TENANT_ID"
  check_plain MAIL_GRAPH_CLIENT_ID "$MAIL_GRAPH_CLIENT_ID"
  check_plain MAIL_GRAPH_CLIENT_SECRET "$NEW_MAIL_CLIENT_SECRET"
  # Die Anwendung vergleicht Adressen in Kleinbuchstaben.
  MAIL_MAILBOX="${MAIL_MAILBOX,,}"
  if [[ -n "$MAIL_MAILBOX" ]] && ! [[ "$MAIL_MAILBOX" =~ ^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
    die "MAIL_MAILBOX ist keine gültige E-Mail-Adresse (erwartet: die Adresse des Support-Postfachs, z. B. support@firma.de; angegeben: „$MAIL_MAILBOX“)."
  fi
  [[ "$MAIL_TICKET_TAG" =~ ^[A-Z0-9]{2,8}$ ]] || die "MAIL_TICKET_TAG muss aus 2 bis 8 Großbuchstaben oder Ziffern bestehen (A–Z, 0–9; angegeben: „$MAIL_TICKET_TAG“)."
  check_number MAIL_SYNC_INTERVAL_SECONDS "$MAIL_SYNC_INTERVAL_SECONDS" 30 3600
  check_number MAIL_MAX_ATTACHMENTS_MB "$MAIL_MAX_ATTACHMENTS_MB" 1 100
  MAIL_SYNC_INTERVAL_SECONDS="$((10#$MAIL_SYNC_INTERVAL_SECONDS))"
  MAIL_MAX_ATTACHMENTS_MB="$((10#$MAIL_MAX_ATTACHMENTS_MB))"
  # Ein Schlüssel ohne zugehörige Anwendungs-ID würde stillschweigend mit der App-Registrierung der Anmeldung kombiniert.
  [[ -z "$NEW_MAIL_CLIENT_SECRET" || -n "$MAIL_GRAPH_CLIENT_ID" ]] ||
    die "MAIL_GRAPH_CLIENT_SECRET ist nur zusammen mit MAIL_GRAPH_CLIENT_ID zulässig. Ohne beide Angaben verwendet die E-Mail-Anbindung die App-Registrierung der Anmeldung (ENTRA_CLIENT_ID)."

  MAIL_CLIENT_SECRET=""
  if [[ -z "$MAIL_MAILBOX" ]]; then
    if [[ -n "$MAIL_GRAPH_TENANT_ID$MAIL_GRAPH_CLIENT_ID$NEW_MAIL_CLIENT_SECRET$(cfg MAIL_TICKET_TAG)$(cfg MAIL_SYNC_INTERVAL_SECONDS)$(cfg MAIL_MAX_ATTACHMENTS_MB)" ]]; then
      info "Hinweis: MAIL_MAILBOX fehlt – die E-Mail-Anbindung bleibt ausgeschaltet; die übrigen MAIL_-Angaben werden nicht übernommen."
    fi
    return 0
  fi
  [[ -n "$MAIL_GRAPH_CLIENT_ID" ]] || return 0
  # Eigene App-Registrierung für das Postfach: neuer Schlüssel aus der Konfiguration – sonst der vorhandene,
  # sofern er zur selben Registrierung gehört (wie beim Clientschlüssel der Anmeldung).
  MAIL_CLIENT_SECRET="$NEW_MAIL_CLIENT_SECRET"
  if [[ -z "$MAIL_CLIENT_SECRET" && "$(file_value "$ENV_FILE" MAIL_GRAPH_CLIENT_ID)" == "$MAIL_GRAPH_CLIENT_ID" ]]; then
    MAIL_CLIENT_SECRET="$(file_value "$ENV_FILE" MAIL_GRAPH_CLIENT_SECRET)"
  fi
  if [[ -z "$MAIL_CLIENT_SECRET" ]]; then
    printf '\nSERVICEDESK_NEED_MAIL_CLIENT_SECRET\n' >&2
    die "Für die App-Registrierung des Postfachs ($MAIL_GRAPH_CLIENT_ID) liegt auf diesem Host kein Clientschlüssel vor. Bitte MAIL_GRAPH_CLIENT_SECRET in der Konfiguration angeben."
  fi
}

# Kundenportal (docs/PORTAL.md): eigener Hostname und eigene App-Registrierung (mehrere Mandanten). Ergebnis:
# PORTAL_HOSTNAME (leer = Portal nur unter /portal erreichbar – ohne eigene Anmeldung praktisch aus) und PORTAL_CLIENT_SECRET.
read_portal_config() {
  check_plain PORTAL_HOSTNAME "$PORTAL_HOSTNAME"
  check_plain PORTAL_ENTRA_CLIENT_ID "$PORTAL_ENTRA_CLIENT_ID"
  check_plain PORTAL_ENTRA_CLIENT_SECRET "$NEW_PORTAL_CLIENT_SECRET"
  PORTAL_HOSTNAME="${PORTAL_HOSTNAME,,}"
  PORTAL_CLIENT_SECRET=""
  if [[ -z "$PORTAL_HOSTNAME" ]]; then
    if [[ -n "$PORTAL_ENTRA_CLIENT_ID$NEW_PORTAL_CLIENT_SECRET" ]]; then
      info "Hinweis: PORTAL_HOSTNAME fehlt – das Kundenportal bleibt ausgeschaltet; die übrigen PORTAL_-Angaben werden nicht übernommen."
    fi
    PORTAL_ENTRA_CLIENT_ID=""
    return 0
  fi
  [[ "$PORTAL_HOSTNAME" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "PORTAL_HOSTNAME ist kein gültiger Hostname (Kleinbuchstaben, ohne https:// und ohne Pfad)."
  [[ "$PORTAL_HOSTNAME" != "$APP_HOSTNAME" ]] || die "PORTAL_HOSTNAME muss sich von APP_HOSTNAME unterscheiden – das Kundenportal braucht einen eigenen Namen."
  [[ -n "$PORTAL_ENTRA_CLIENT_ID" ]] || die "Zu PORTAL_HOSTNAME gehört PORTAL_ENTRA_CLIENT_ID: die App-Registrierung „xperteer Support-Portal“ (siehe docs/PORTAL.md)."
  # Wie beim Clientschlüssel der Anmeldung: neuer aus der Konfiguration – sonst der vorhandene derselben Registrierung.
  PORTAL_CLIENT_SECRET="$NEW_PORTAL_CLIENT_SECRET"
  if [[ -z "$PORTAL_CLIENT_SECRET" && "$(file_value "$ENV_FILE" PORTAL_ENTRA_CLIENT_ID)" == "$PORTAL_ENTRA_CLIENT_ID" ]]; then
    PORTAL_CLIENT_SECRET="$(file_value "$ENV_FILE" PORTAL_ENTRA_CLIENT_SECRET)"
  fi
  if [[ -z "$PORTAL_CLIENT_SECRET" ]]; then
    printf '\nSERVICEDESK_NEED_PORTAL_CLIENT_SECRET\n' >&2
    die "Für die App-Registrierung des Kundenportals ($PORTAL_ENTRA_CLIENT_ID) liegt auf diesem Host kein Clientschlüssel vor. Bitte PORTAL_ENTRA_CLIENT_SECRET in der Konfiguration angeben."
  fi
}

read_config() {
  APP_HOSTNAME="$(cfg APP_HOSTNAME)"
  TLS_MODE="$(cfg_or TLS_MODE auto)"
  ACME_EMAIL="$(cfg ACME_EMAIL)"
  ENTRA_TENANT_ID="$(cfg ENTRA_TENANT_ID)"
  ENTRA_CLIENT_ID="$(cfg ENTRA_CLIENT_ID)"
  NEW_CLIENT_SECRET="$(cfg ENTRA_CLIENT_SECRET)"
  ENTRA_AUTO_PROVISION="$(cfg_or ENTRA_AUTO_PROVISION false)"
  INITIAL_ADMIN_EMAILS="$(cfg INITIAL_ADMIN_EMAILS)"
  ROTATE_DB_PASSWORD="$(cfg_or ROTATE_DB_PASSWORD 0)"
  MAX_UPLOAD_MB="$(cfg_or MAX_UPLOAD_MB 25)"
  SESSION_TTL_HOURS="$(cfg_or SESSION_TTL_HOURS 12)"
  SESSION_MAX_HOURS="$(cfg_or SESSION_MAX_HOURS 168)"
  AUTO_CLOSE_SOLVED_AFTER_DAYS="$(cfg_or AUTO_CLOSE_SOLVED_AFTER_DAYS 14)"
  LOG_LEVEL="$(cfg_or LOG_LEVEL info)"
  BACKUP_URL="$(cfg BACKUP_URL)"
  BACKUP_SAS="$(cfg BACKUP_SAS)"
  BACKUP_PREFIX="$(cfg BACKUP_PREFIX)"
  BACKUP_KEEP_LOCAL_DAYS="$(cfg_or BACKUP_KEEP_LOCAL_DAYS 7)"
  # E-Mail-Anbindung (Microsoft Graph): ohne MAIL_MAILBOX ausgeschaltet – siehe docs/MAIL.md.
  MAIL_MAILBOX="$(cfg MAIL_MAILBOX)"
  MAIL_TICKET_TAG="$(cfg_or MAIL_TICKET_TAG SD)"
  MAIL_SYNC_INTERVAL_SECONDS="$(cfg_or MAIL_SYNC_INTERVAL_SECONDS 60)"
  MAIL_MAX_ATTACHMENTS_MB="$(cfg_or MAIL_MAX_ATTACHMENTS_MB 20)"
  MAIL_GRAPH_TENANT_ID="$(cfg MAIL_GRAPH_TENANT_ID)"
  MAIL_GRAPH_CLIENT_ID="$(cfg MAIL_GRAPH_CLIENT_ID)"
  NEW_MAIL_CLIENT_SECRET="$(cfg MAIL_GRAPH_CLIENT_SECRET)"
  # Kundenportal: ohne PORTAL_HOSTNAME ausgeschaltet – siehe docs/PORTAL.md.
  PORTAL_HOSTNAME="$(cfg PORTAL_HOSTNAME)"
  PORTAL_ENTRA_CLIENT_ID="$(cfg PORTAL_ENTRA_CLIENT_ID)"
  NEW_PORTAL_CLIENT_SECRET="$(cfg PORTAL_ENTRA_CLIENT_SECRET)"
  # Web Push: das Schlüsselpaar erzeugt das Skript selbst; optional der Kontakt für die Push-Dienste.
  WEB_PUSH_SUBJECT="$(cfg WEB_PUSH_SUBJECT)"

  [[ "$APP_HOSTNAME" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "APP_HOSTNAME fehlt oder ist kein gültiger Hostname (Kleinbuchstaben, ohne https:// und ohne Pfad)."
  [[ "$TLS_MODE" == "auto" || "$TLS_MODE" == "internal" ]] || die "TLS_MODE muss „auto“ (öffentliches Zertifikat) oder „internal“ (eigene Zertifizierungsstelle des Hosts) sein."
  [[ -n "$ENTRA_TENANT_ID" && -n "$ENTRA_CLIENT_ID" ]] || die "ENTRA_TENANT_ID und ENTRA_CLIENT_ID müssen in der Konfiguration stehen."
  [[ "$ENTRA_AUTO_PROVISION" == "true" || "$ENTRA_AUTO_PROVISION" == "false" ]] || die "ENTRA_AUTO_PROVISION muss „true“ oder „false“ sein."
  [[ "$ROTATE_DB_PASSWORD" == "0" || "$ROTATE_DB_PASSWORD" == "1" ]] || die "ROTATE_DB_PASSWORD muss 0 oder 1 sein."
  [[ "$LOG_LEVEL" =~ ^(fatal|error|warn|info|debug|trace|silent)$ ]] || die "LOG_LEVEL muss einer dieser Werte sein: fatal, error, warn, info, debug, trace, silent."
  check_number MAX_UPLOAD_MB "$MAX_UPLOAD_MB" 1 200
  check_number SESSION_TTL_HOURS "$SESSION_TTL_HOURS" 1 720
  check_number SESSION_MAX_HOURS "$SESSION_MAX_HOURS" 1 2160
  check_number AUTO_CLOSE_SOLVED_AFTER_DAYS "$AUTO_CLOSE_SOLVED_AFTER_DAYS" 0 365
  check_number BACKUP_KEEP_LOCAL_DAYS "$BACKUP_KEEP_LOCAL_DAYS" 1 365
  # Führende Nullen entfernen („08“ wäre sonst beim Rechnen keine gültige Zahl).
  MAX_UPLOAD_MB="$((10#$MAX_UPLOAD_MB))"
  SESSION_TTL_HOURS="$((10#$SESSION_TTL_HOURS))"
  SESSION_MAX_HOURS="$((10#$SESSION_MAX_HOURS))"
  AUTO_CLOSE_SOLVED_AFTER_DAYS="$((10#$AUTO_CLOSE_SOLVED_AFTER_DAYS))"
  BACKUP_KEEP_LOCAL_DAYS="$((10#$BACKUP_KEEP_LOCAL_DAYS))"
  check_plain ENTRA_TENANT_ID "$ENTRA_TENANT_ID"
  check_plain ENTRA_CLIENT_ID "$ENTRA_CLIENT_ID"
  check_plain ENTRA_CLIENT_SECRET "$NEW_CLIENT_SECRET"
  check_plain INITIAL_ADMIN_EMAILS "$INITIAL_ADMIN_EMAILS"
  check_plain ACME_EMAIL "$ACME_EMAIL"
  check_plain BACKUP_URL "$BACKUP_URL"
  check_plain BACKUP_SAS "$BACKUP_SAS"
  check_plain BACKUP_PREFIX "$BACKUP_PREFIX"
  web_push_check_subject "$WEB_PUSH_SUBJECT"
  if [[ -n "$BACKUP_URL" || -n "$BACKUP_SAS" ]]; then
    [[ "$BACKUP_URL" == https://* && -n "$BACKUP_SAS" ]] || die "BACKUP_URL (https://…) und BACKUP_SAS müssen gemeinsam angegeben werden."
  fi

  read_mail_config
  read_portal_config

  # Ohne Erst-Administrator könnte sich nach der ersten Installation niemand anmelden. Bei späteren Läufen
  # gilt die bisherige Liste weiter, wenn die Konfiguration keine nennt.
  if [[ -z "$INITIAL_ADMIN_EMAILS" ]]; then
    INITIAL_ADMIN_EMAILS="$(file_value "$ENV_FILE" INITIAL_ADMIN_EMAILS)"
    [[ -n "$INITIAL_ADMIN_EMAILS" ]] || die "INITIAL_ADMIN_EMAILS fehlt: mindestens eine E-Mail-Adresse, die bei der ersten Anmeldung Administrator wird."
  fi

  # Clientschlüssel: neuer aus der Konfiguration – sonst der vorhandene, sofern er zur selben Registrierung gehört.
  CLIENT_SECRET="$NEW_CLIENT_SECRET"
  if [[ -z "$CLIENT_SECRET" && "$(file_value "$ENV_FILE" ENTRA_CLIENT_ID)" == "$ENTRA_CLIENT_ID" ]]; then
    CLIENT_SECRET="$(file_value "$ENV_FILE" ENTRA_CLIENT_SECRET)"
  fi
  if [[ -z "$CLIENT_SECRET" ]]; then
    printf '\nSERVICEDESK_NEED_CLIENT_SECRET\n' >&2
    die "Für die App-Registrierung $ENTRA_CLIENT_ID liegt auf diesem Host kein Clientschlüssel vor. Bitte ENTRA_CLIENT_SECRET in der Konfiguration angeben."
  fi
}

if [[ "$KEEP_CONFIG" == "1" ]]; then
  APP_HOSTNAME="$(file_value "$ENV_FILE" APP_URL)"
  APP_HOSTNAME="${APP_HOSTNAME#https://}"
else
  read_config
fi

# ───────────────────────────── System ─────────────────────────────

# apt-get, das auf eine belegte Paketverwaltung wartet (direkt nach dem ersten Start eines Hosts laufen oft
# noch automatische Updates) und geänderte Konfigurationsdateien von Paketen nicht zur Rückfrage macht.
apt_get() {
  apt-get -o DPkg::Lock::Timeout=1200 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"
}
# Die Paketlisten haben eine eigene Sperre ohne Wartezeit – deshalb mit Wiederholung.
apt_update() {
  local attempt
  for attempt in $(seq 1 40); do
    apt_get update && return 0
    sleep 15
  done
  return 1
}

install_packages() {
  if [[ "${SD_SKIP_PACKAGES:-0}" == "1" ]]; then
    step "Pakete (übersprungen: SD_SKIP_PACKAGES=1)"
    return
  fi
  step "Pakete installieren"
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    [[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] || info "Hinweis: geprüft ist Ubuntu 24.04 – gefunden: ${PRETTY_NAME:-unbekannt}"
  fi
  # Ein frisch angelegter Cloud-Host richtet sich beim ersten Start noch selbst ein – das zuerst abwarten.
  if command -v cloud-init >/dev/null 2>&1; then
    timeout 900 cloud-init status --wait >>"$LOG_FILE" 2>&1 || true
  fi
  export DEBIAN_FRONTEND=noninteractive
  quiet apt_update
  quiet apt_get install -y --no-install-recommends ca-certificates curl gnupg git postgresql redis-server caddy ufw unattended-upgrades
  # pgvector (KI-Suchindex, Phase 3) passend zur installierten PostgreSQL-Version – unter Ubuntu 24.04
  # „postgresql-16-pgvector“ aus dem Bereich „universe“.
  local pg_major
  pg_major="$(find /usr/lib/postgresql -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2>/dev/null | sort -V | tail -n 1)"
  [[ -n "$pg_major" ]] || die "PostgreSQL wurde nicht unter /usr/lib/postgresql gefunden."
  quiet apt_get install -y --no-install-recommends "postgresql-${pg_major}-pgvector"
  # Node.js 22 aus dem Paketarchiv von NodeSource (Ubuntu 24.04 liefert Node.js 18).
  local major=""
  if command -v node >/dev/null 2>&1; then
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  fi
  if [[ "$major" != "22" ]]; then
    info "Node.js 22 wird eingerichtet"
    mkdir -p /etc/apt/keyrings
    curl -fsSL --retry 3 https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg ||
      die "Der Schlüssel des Paketarchivs von NodeSource (deb.nodesource.com) konnte nicht geladen werden."
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
    quiet apt_update
  fi
  # Auch bei späteren Läufen: Node.js auf den aktuellen Stand der Version 22 bringen.
  if [[ -f /etc/apt/sources.list.d/nodesource.list ]]; then
    quiet apt_get install -y nodejs
  fi
  [[ -x /usr/bin/node ]] || die "Node.js wurde nicht unter /usr/bin/node gefunden."
  info "Node.js $(/usr/bin/node --version), $(runuser -u postgres -- psql --version | head -1)"
}

ensure_swap() {
  # Der Build braucht kurzzeitig viel Speicher; kleine Hosts ohne Auslagerung brechen dabei sonst ab.
  [[ "${SD_SKIP_SWAP:-0}" == "1" ]] && return
  local mem_mb
  mem_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
  [[ "$mem_mb" -lt 6000 ]] || return 0
  if [[ -z "$(swapon --noheadings --show=NAME 2>/dev/null)" ]]; then
    step "Auslagerungsdatei (2 GB)"
    if [[ ! -e /swapfile ]]; then
      quiet fallocate -l 2G /swapfile
    fi
    chmod 600 /swapfile
    quiet mkswap -f /swapfile
    quiet swapon /swapfile
  fi
  # Nach einem Neustart wieder einbinden – nur für die hier angelegte Datei.
  if [[ -e /swapfile ]] && ! grep -qE '^/swapfile[[:space:]]' /etc/fstab; then
    echo "/swapfile none swap sw 0 0" >>/etc/fstab
  fi
}

ensure_user_and_dirs() {
  step "Benutzer und Verzeichnisse"
  if ! id "$APP_USER" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$APP_HOME" --shell /usr/sbin/nologin "$APP_USER"
  fi
  install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$APP_HOME" "$RELEASES"
  install -d -o root -g "$APP_USER" -m 0750 "$ETC_DIR"
  install -d -o "$APP_USER" -g "$APP_USER" -m 0750 "$DATA_DIR" "$DATA_DIR/storage" "$CACHE_DIR" "$CACHE_DIR/next"
  install -d -o root -g root -m 0700 "$BACKUP_DIR"
  install -d -o root -g root -m 0755 "$(dirname "$HOSTFILES")" "$HOSTFILES"
}

# ───────────────────────────── Anwendung bauen ─────────────────────────────

# Führt einen Befehl als Anwendungsbenutzer aus: run_app <build|runtime> <verzeichnis> <befehl …>
#   build    – ohne Einstellungen der Anwendung (der Build braucht weder Datenbank noch Geheimnisse)
#   runtime  – mit den Einstellungen aus /etc/servicedesk/servicedesk.env. Der Befehl liest die Datei
#              selbst: So stehen Datenbankkennwort und Clientschlüssel in keiner Prozessliste.
run_app() {
  local mode="$1" dir="$2" name
  shift 2
  local -a vars=("HOME=$APP_HOME" "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" "NEXT_TELEMETRY_DISABLED=1" "CHECKPOINT_DISABLE=1")
  # Zusätzliche Variablen des Aufrufers (Proxy, Zertifikate) nur, wenn ausdrücklich freigegeben.
  for name in ${SD_PASS_ENV:-}; do
    [[ -n "${!name:-}" ]] && vars+=("$name=${!name}")
  done
  if [[ "$mode" == "runtime" ]]; then
    # shellcheck disable=SC2016  # Der Text in einfachen Anführungszeichen ist das Programm der inneren Shell.
    (cd "$dir" && runuser -u "$APP_USER" -- env -i "${vars[@]}" bash -c '
      while IFS= read -r line || [[ -n "$line" ]]; do
        [[ "$line" =~ ^[A-Z_][A-Z0-9_]*= ]] && export "$line"
      done <"$0"
      exec "$@"' "$ENV_FILE" "$@")
  else
    (cd "$dir" && runuser -u "$APP_USER" -- env -i "${vars[@]}" "$@")
  fi
}

build_release() {
  step "Anwendung bauen"
  local sha=""
  RELEASE_ID="$(date -u +%Y%m%d-%H%M%S)"
  RELEASE_DIR="$RELEASES/$RELEASE_ID"
  install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$RELEASE_DIR"
  if [[ -d "$SOURCE" ]]; then
    # safe.directory: Das Repository gehört meist nicht root, der dieses Skript ausführt.
    if [[ -d "$SOURCE/.git" ]] && command -v git >/dev/null 2>&1 && git -C "$SOURCE" -c safe.directory='*' rev-parse HEAD >/dev/null 2>&1; then
      # Nur der eingecheckte Stand: keine lokalen .env-Dateien, Builds oder Abhängigkeiten.
      sha="$(git -C "$SOURCE" -c safe.directory='*' rev-parse --short HEAD)"
      if [[ -n "$(git -C "$SOURCE" -c safe.directory='*' status --porcelain 2>/dev/null)" ]]; then
        info "Hinweis: Es gibt Änderungen, die nicht eingecheckt sind. Eingespielt wird der eingecheckte Stand ($sha)."
      fi
      git -C "$SOURCE" -c safe.directory='*' archive HEAD | tar -x -C "$RELEASE_DIR"
    else
      tar -C "$SOURCE" --exclude=./node_modules --exclude=./.next --exclude=./.git --exclude='./.env' --exclude='./.env.*' \
        --exclude=./storage --exclude=./test-results --exclude=./infra/azure/settings.env -cf - . | tar -x -C "$RELEASE_DIR"
    fi
  else
    tar -xzf "$SOURCE" -C "$RELEASE_DIR"
  fi
  [[ -f "$RELEASE_DIR/package.json" && -f "$RELEASE_DIR/prisma/schema.prisma" && -d "$RELEASE_DIR/infra/host/systemd" && -d "$RELEASE_DIR/infra/host/bin" ]] ||
    die "Die Quelle enthält nicht die erwarteten Dateien (package.json, prisma/schema.prisma, infra/host)."
  [[ -z "$sha" && -f "$RELEASE_DIR/.release" ]] && sha="$(head -c 40 "$RELEASE_DIR/.release" | tr -dc 'A-Za-z0-9._-')"
  printf '%s\n' "${sha:-unbekannt}" >"$RELEASE_DIR/.release"

  # Dienstdefinitionen und Hilfsprogramme (laufen später als root) jetzt beiseitelegen – bevor Code aus den
  # Abhängigkeiten als Anwendungsbenutzer läuft und die Dateien der Version verändern könnte.
  rm -rf "${HOSTFILES:?}/$RELEASE_ID"
  install -d -o root -g root -m 0755 "$HOSTFILES/$RELEASE_ID"
  cp -R "$RELEASE_DIR/infra/host/systemd" "$RELEASE_DIR/infra/host/bin" "$HOSTFILES/$RELEASE_ID/"
  chown -R root:root "$HOSTFILES/$RELEASE_ID"
  chmod -R go-w "$HOSTFILES/$RELEASE_ID"

  chown -R "$APP_USER":"$APP_USER" "$RELEASE_DIR"
  info "Abhängigkeiten installieren (npm ci) …"
  # --include=dev: Der Build und die Laufzeit (TypeScript-Lader für Worker und Stammdaten) brauchen auch die
  # Entwicklungsabhängigkeiten.
  quiet run_app build "$RELEASE_DIR" npm ci --include=dev --no-audit --no-fund
  quiet run_app build "$RELEASE_DIR" npx prisma generate
  info "Produktions-Build …"
  quiet run_app build "$RELEASE_DIR" npx next build
  # Laufzeit-Cache außerhalb der (schreibgeschützten) Version halten; der Build-Cache wird nicht mehr gebraucht.
  # Ab hier schreibt root nicht mehr in das Verzeichnis der Version: Was der Build dort hinterlassen hat
  # (etwa Verweise auf andere Orte), soll kein Befehl mit root-Rechten verfolgen.
  quiet run_app build "$RELEASE_DIR" rm -rf .next/cache
  quiet run_app build "$RELEASE_DIR" ln -s "$CACHE_DIR/next" .next/cache
  # Kennzeichnet eine vollständig gebaute Version (siehe cleanup_releases).
  : >"$HOSTFILES/$RELEASE_ID/.gebaut"
  info "Version $RELEASE_ID (${sha:-unbekannt}) gebaut"
}

# ───────────────────────────── Datenbank ─────────────────────────────

psql_admin() { runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qAt -d postgres "$@"; }
# SQL mit Kennwort über die Standardeingabe – so erscheint es in keiner Prozessliste.
psql_admin_stdin() { runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qAt -d postgres -f -; }

# Bisherige Einstellungen aufheben: Scheitert der Lauf vor dem Aktivieren, werden sie zurückgelegt.
save_previous_config() {
  local tmp
  # Reste eines hart abgebrochenen früheren Laufs (Stromausfall, beendeter Prozess) entfernen.
  rm -f "$ETC_DIR"/.env.vorher.* "$ETC_DIR"/.backup.vorher.* "$ETC_DIR"/.caddy.vorher.* "$ETC_DIR"/.env.?????? "$ETC_DIR"/.backup.??????
  if [[ -f "$ENV_FILE" ]]; then
    tmp="$(mktemp "$ETC_DIR/.env.vorher.XXXXXX")"
    if cp -p "$ENV_FILE" "$tmp"; then
      ENV_SAVED="$tmp"
    else
      rm -f "$tmp"
      die "Die bisherigen Einstellungen konnten nicht gesichert werden (Datenträger voll?)."
    fi
  fi
  if [[ -f "$BACKUP_ENV" ]]; then
    tmp="$(mktemp "$ETC_DIR/.backup.vorher.XXXXXX")"
    if cp -p "$BACKUP_ENV" "$tmp"; then
      BACKUP_SAVED="$tmp"
    else
      rm -f "$tmp"
      die "Das bisherige Sicherungsziel konnte nicht gesichert werden (Datenträger voll?)."
    fi
  fi
  if [[ -f "$CADDYFILE" ]]; then
    tmp="$(mktemp "$ETC_DIR/.caddy.vorher.XXXXXX")"
    if cp -p "$CADDYFILE" "$tmp"; then
      CADDY_SAVED="$tmp"
    else
      rm -f "$tmp"
      die "Die bisherige Konfiguration des Webservers konnte nicht gesichert werden (Datenträger voll?)."
    fi
  fi
}

ensure_database() {
  step "Datenbank"
  systemctl enable --now postgresql >>"$LOG_FILE" 2>&1 || true
  local attempt
  for attempt in $(seq 1 30); do
    psql_admin -c "select 1" >/dev/null 2>&1 && break
    if [[ "$attempt" == "30" ]]; then
      { pg_lsclusters; journalctl -u 'postgresql@*' -n 15 --no-pager -o cat; } >>"$LOG_FILE" 2>&1 || true
      show_log_tail 12
      die "PostgreSQL ist nicht erreichbar (Dienst postgresql)."
    fi
    sleep 1
  done

  local port role_exists
  port="$(psql_admin -c "show port")"
  DB_PASSWORD="$(file_value "$ENV_FILE" DATABASE_URL | sed -nE 's#^postgresql://[^:]+:([^@]+)@.*#\1#p')"
  # Für das Zurückrollen: das Kennwort, das in den bisherigen Einstellungen steht.
  OLD_DB_PASSWORD="$DB_PASSWORD"
  role_exists="$(psql_admin -c "select 1 from pg_roles where rolname = '$DB_ROLE'")"
  if [[ -z "$role_exists" ]]; then
    DB_PASSWORD="$(random_secret)"
    OLD_DB_PASSWORD=""
    printf 'CREATE ROLE "%s" LOGIN PASSWORD %s;\n' "$DB_ROLE" "'$DB_PASSWORD'" | psql_admin_stdin
    info "Datenbankbenutzer angelegt"
  else
    # Passt das bekannte Kennwort noch? Sonst (Einstellungen fehlen oder weichen ab) wird ein neues gesetzt.
    if [[ -n "$DB_PASSWORD" ]] && ! PGPASSWORD="$DB_PASSWORD" PGCONNECT_TIMEOUT=10 psql -h 127.0.0.1 -p "$port" -U "$DB_ROLE" -d postgres -qAt -c "select 1" >/dev/null 2>&1; then
      DB_PASSWORD=""
    fi
    if [[ -z "$DB_PASSWORD" || "$ROTATE_DB_PASSWORD" == "1" ]]; then
      DB_PASSWORD="$(random_secret)"
      DB_PASSWORD_CHANGED=1
      printf 'ALTER ROLE "%s" LOGIN PASSWORD %s;\n' "$DB_ROLE" "'$DB_PASSWORD'" | psql_admin_stdin
      info "Datenbankkennwort neu gesetzt"
    fi
  fi
  if [[ -z "$(psql_admin -c "select 1 from pg_database where datname = '$DB_NAME'")" ]]; then
    psql_admin -c "CREATE DATABASE \"$DB_NAME\" OWNER \"$DB_ROLE\""
    info "Datenbank angelegt"
  fi
  DATABASE_URL="postgresql://${DB_ROLE}:${DB_PASSWORD}@127.0.0.1:${port}/${DB_NAME}"
}

ensure_redis() {
  # Redis hält nur die Zeitpläne der Hintergrundjobs. Die Paketvorgabe passt: nur lokal erreichbar,
  # keine Verdrängung von Schlüsseln (noeviction).
  systemctl enable --now redis-server >>"$LOG_FILE" 2>&1 || true
}

# ───────────────────────────── Einstellungen ─────────────────────────────

write_env_files() {
  step "Einstellungen"
  local tmp key push_lines
  key="$(settings_key)"
  # Vorab (nicht in der Gruppe unten): Ein Fehler beim Erzeugen bricht die Installation ab, statt eine halbe Datei zu schreiben.
  push_lines="$(web_push_env_lines "$WEB_PUSH_SUBJECT")"
  tmp="$(mktemp "$ETC_DIR/.env.XXXXXX")"
  {
    echo "# Von infra/host/install.sh erzeugt – Änderungen über die Konfigurationsdatei der Installation."
    echo "NODE_ENV=production"
    echo "APP_ENV=production"
    echo "AUTH_DEV_LOGIN=false"
    echo "APP_URL=https://${APP_HOSTNAME}"
    echo "LOG_LEVEL=${LOG_LEVEL}"
    echo "DATABASE_URL=${DATABASE_URL}"
    echo "REDIS_URL=redis://127.0.0.1:6379"
    echo "STORAGE_DIR=${DATA_DIR}/storage"
    echo "MAX_UPLOAD_MB=${MAX_UPLOAD_MB}"
    echo "SESSION_TTL_HOURS=${SESSION_TTL_HOURS}"
    echo "SESSION_MAX_HOURS=${SESSION_MAX_HOURS}"
    echo "AUTO_CLOSE_SOLVED_AFTER_DAYS=${AUTO_CLOSE_SOLVED_AFTER_DAYS}"
    echo "ENTRA_TENANT_ID=${ENTRA_TENANT_ID}"
    echo "ENTRA_CLIENT_ID=${ENTRA_CLIENT_ID}"
    echo "ENTRA_CLIENT_SECRET=${CLIENT_SECRET}"
    echo "ENTRA_AUTO_PROVISION=${ENTRA_AUTO_PROVISION}"
    echo "INITIAL_ADMIN_EMAILS=${INITIAL_ADMIN_EMAILS}"
    echo "NEXT_TELEMETRY_DISABLED=1"
    # Verschlüsselt in der Oberfläche hinterlegte Zugangsdaten (Lexware Office); auf dem Host erzeugt und behalten.
    echo "SETTINGS_ENCRYPTION_KEY=${key}"
    # Web Push (Benachrichtigungen auf Smartphone und PC): Schlüsselpaar auf dem Host erzeugt und behalten.
    printf '%s\n' "$push_lines"
    # E-Mail-Anbindung: nur mit Postfach. Ohne diese Zeilen ist sie ausgeschaltet – und ein früher hinterlegter
    # Clientschlüssel einer eigenen App-Registrierung für das Postfach verlässt damit den Host.
    if [[ -n "$MAIL_MAILBOX" ]]; then
      echo "MAIL_MAILBOX=${MAIL_MAILBOX}"
      echo "MAIL_TICKET_TAG=${MAIL_TICKET_TAG}"
      echo "MAIL_SYNC_INTERVAL_SECONDS=${MAIL_SYNC_INTERVAL_SECONDS}"
      echo "MAIL_MAX_ATTACHMENTS_MB=${MAIL_MAX_ATTACHMENTS_MB}"
      [[ -z "$MAIL_GRAPH_TENANT_ID" ]] || echo "MAIL_GRAPH_TENANT_ID=${MAIL_GRAPH_TENANT_ID}"
      [[ -z "$MAIL_GRAPH_CLIENT_ID" ]] || echo "MAIL_GRAPH_CLIENT_ID=${MAIL_GRAPH_CLIENT_ID}"
      [[ -z "$MAIL_CLIENT_SECRET" ]] || echo "MAIL_GRAPH_CLIENT_SECRET=${MAIL_CLIENT_SECRET}"
    fi
    # Kundenportal: nur mit eigenem Hostnamen. Ohne diese Zeilen ist es ausgeschaltet, und der Clientschlüssel der
    # App-Registrierung des Portals verlässt den Host.
    if [[ -n "$PORTAL_HOSTNAME" ]]; then
      echo "PORTAL_HOSTNAME=${PORTAL_HOSTNAME}"
      echo "PORTAL_ENTRA_CLIENT_ID=${PORTAL_ENTRA_CLIENT_ID}"
      echo "PORTAL_ENTRA_CLIENT_SECRET=${PORTAL_CLIENT_SECRET}"
    fi
  } >"$tmp"
  chown root:"$APP_USER" "$tmp"
  chmod 0640 "$tmp"
  mv "$tmp" "$ENV_FILE"

  # Ziel der Sicherung: nur für root lesbar. Nennt die Konfiguration kein Ziel, bleibt ein vorhandenes bestehen;
  # die Aufbewahrung auf dem Host folgt immer der Konfiguration.
  local url="$BACKUP_URL" sas="$BACKUP_SAS" prefix="$BACKUP_PREFIX"
  if [[ -z "$url" ]]; then
    url="$(file_value "$BACKUP_ENV" BACKUP_URL)"
    sas="$(file_value "$BACKUP_ENV" BACKUP_SAS)"
    prefix="$(file_value "$BACKUP_ENV" BACKUP_PREFIX)"
  fi
  tmp="$(mktemp "$ETC_DIR/.backup.XXXXXX")"
  {
    echo "BACKUP_URL=${url}"
    echo "BACKUP_SAS=${sas}"
    echo "BACKUP_PREFIX=${prefix}"
    echo "BACKUP_KEEP_LOCAL_DAYS=${BACKUP_KEEP_LOCAL_DAYS}"
  } >"$tmp"
  chmod 0600 "$tmp"
  mv "$tmp" "$BACKUP_ENV"
}

# Adresse der Datenbank für die Prisma-CLI. Die CLI reicht die Adresse an ein Hilfsprogramm weiter – als Teil
# der Befehlszeile, die andere Benutzer des Hosts sehen können. Deshalb ohne Kennwort: über den lokalen
# Socket von PostgreSQL, der den Anwendungsbenutzer am Betriebssystemkonto erkennt.
migration_url() {
  local port
  port="$(file_value "$ENV_FILE" DATABASE_URL | sed -nE 's#^postgresql://[^@]+@[^:/]+:([0-9]+)/.*#\1#p')"
  port="${port:-5432}"
  if runuser -u "$APP_USER" -- psql "host=/var/run/postgresql port=$port dbname=$DB_NAME user=$DB_ROLE" -qAt -c "select 1" >/dev/null 2>&1; then
    printf 'postgresql://%s@localhost:%s/%s?host=/var/run/postgresql' "$DB_ROLE" "$port" "$DB_NAME"
  fi
}

# pgvector: Eine Erweiterung anzulegen erfordert einen Superuser – der Anwendungsbenutzer, mit dem die Migrationen
# laufen, darf das nicht. Deshalb legt sie das Skript als Benutzer „postgres“ an, bevor die Migrationen laufen
# (idempotent; die Migration selbst enthält nur CREATE EXTENSION IF NOT EXISTS und ist dann wirkungslos).
ensure_vector_extension() {
  if ! runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qAt -d "$DB_NAME" -c "CREATE EXTENSION IF NOT EXISTS vector" >>"$LOG_FILE" 2>&1; then
    show_log_tail 8
    die "Die Datenbankerweiterung pgvector konnte nicht angelegt werden. Ist das Paket postgresql-<Version>-pgvector installiert?"
  fi
  info "Datenbankerweiterung pgvector ist vorhanden"
}

migrate_database() {
  step "Datenbankmigrationen"
  ensure_vector_extension
  local url
  url="$(migration_url)"
  if [[ -n "$url" ]]; then
    quiet run_app runtime "$RELEASE_DIR" env "DATABASE_URL=$url" npx prisma migrate deploy
  else
    # Der lokale Socket lässt den Anwendungsbenutzer nicht zu (geänderte pg_hba.conf): Verbindung wie die Anwendung.
    info "Hinweis: Anmeldung über den lokalen Socket nicht möglich – die Migration verwendet die Adresse der Anwendung."
    quiet run_app runtime "$RELEASE_DIR" npx prisma migrate deploy
  fi
  quiet run_app runtime "$RELEASE_DIR" node --import tsx prisma/seed.ts
  info "Schema und Basis-Stammdaten sind aktuell"
}

# ───────────────────────────── Dienste ─────────────────────────────

# Installiert Dienstdefinitionen und Hilfsprogramme einer Version: install_host_files <versionskennung>
install_host_files() {
  local from="$HOSTFILES/$1"
  install -o root -g root -m 0644 "$from"/systemd/servicedesk-*.service "$from"/systemd/servicedesk-*.timer /etc/systemd/system/ &&
    install -o root -g root -m 0755 "$from"/bin/servicedesk-backup "$from"/bin/servicedesk-restore "$from"/bin/servicedesk-status /usr/local/sbin/ &&
    systemctl daemon-reload
}

wait_for_health() {
  local attempt
  for attempt in $(seq 1 "${SD_HEALTH_ATTEMPTS:-45}"); do
    if [[ "$(curl -s -o /dev/null -w '%{http_code}' --noproxy '*' --max-time 5 http://127.0.0.1:3000/api/health 2>/dev/null || true)" == "200" ]]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Startet den Worker neu und wartet, bis er seine Arbeit aufgenommen hat (Meldung „Worker gestartet“ – sie
# erscheint erst, wenn er Redis erreicht hat). Ein Worker, der sich in einer Schleife neu startet, fällt so auf.
restart_worker() {
  local since attempt
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart servicedesk-worker.service >>"$LOG_FILE" 2>&1 || return 1
  for attempt in $(seq 1 "${SD_WORKER_ATTEMPTS:-25}"); do
    if journalctl -u servicedesk-worker.service --since "$since" -o cat --no-pager 2>/dev/null | grep -q "Worker gestartet"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Laufen beide Dienste – und zwar durchgehend (nicht in einer Neustart-Schleife)?
units_stable() {
  local web_before worker_before
  web_before="$(systemctl show -p MainPID --value servicedesk-web.service)"
  worker_before="$(systemctl show -p MainPID --value servicedesk-worker.service)"
  sleep "${SD_STABLE_SECONDS:-4}"
  [[ "$web_before" != "0" && "$web_before" == "$(systemctl show -p MainPID --value servicedesk-web.service)" ]] || return 1
  [[ "$worker_before" != "0" && "$worker_before" == "$(systemctl show -p MainPID --value servicedesk-worker.service)" ]] || return 1
  systemctl is-active --quiet servicedesk-web.service && systemctl is-active --quiet servicedesk-worker.service
}

start_new_release() {
  systemctl enable servicedesk-web.service servicedesk-worker.service >>"$LOG_FILE" 2>&1 || return 1
  systemctl restart servicedesk-web.service >>"$LOG_FILE" 2>&1 || return 1
  wait_for_health || return 1
  restart_worker || return 1
  units_stable
}

activate_release() {
  step "Version aktivieren"
  SWITCHED=1
  ln -sfn "$RELEASE_DIR" "$CURRENT.neu"
  mv -T "$CURRENT.neu" "$CURRENT"
  # Der Laufzeit-Cache gehört zur jeweiligen Version.
  find "$CACHE_DIR/next" -mindepth 1 -delete 2>/dev/null || true
  if ! start_new_release; then
    journalctl -u servicedesk-web.service -u servicedesk-worker.service -n 40 --no-pager >>"$LOG_FILE" 2>&1 || true
    show_log_tail 25
    rollback
    if [[ -n "$PREVIOUS_RELEASE" ]]; then
      die "Die neue Version läuft nicht stabil; es wurde auf die vorherige zurückgeschaltet. Die Datenbankmigrationen der neuen Version sind bereits angewendet."
    fi
    die "Die Anwendung antwortet nicht auf http://127.0.0.1:3000/api/health. Protokoll: journalctl -u servicedesk-web -u servicedesk-worker"
  fi
  ACTIVATED=1
  info "Web-Anwendung antwortet, Worker läuft"
}

# ───────────────────────────── Webserver, Firewall, Updates, Sicherung ─────────────────────────────

# Ein Eintrag des Webservers je Hostname: TLS (öffentliches Zertifikat über ACME bzw. eigene Zertifizierungsstelle),
# Kompression, Größengrenze, Weiterleitung an die Anwendung. Die Anwendung trennt Arbeitsbereich und Portal am Host.
caddy_site() { # <hostname>
  printf '%s {\n' "$1"
  [[ "$TLS_MODE" == "internal" ]] && printf '\ttls internal\n'
  printf '\tencode zstd gzip\n'
  # Etwas Luft über dem Upload-Limit der Anwendung, damit sie selbst die verständliche Fehlermeldung liefert.
  printf '\trequest_body {\n\t\tmax_size %sMiB\n\t}\n' "$((MAX_UPLOAD_MB + 5))"
  printf '\treverse_proxy 127.0.0.1:3000\n'
  printf '}\n'
}

configure_caddy() {
  step "Webserver (Caddy) für https://${APP_HOSTNAME}${PORTAL_HOSTNAME:+ und https://${PORTAL_HOSTNAME}}"
  local tmp check_home
  tmp="$(mktemp /etc/caddy/Caddyfile.XXXXXX)"
  {
    echo "# Von infra/host/install.sh erzeugt."
    printf '{\n'
    # Die Verwaltungsschnittstelle von Caddy (127.0.0.1:2019) bleibt aus: Über sie ließe sich der Webserver
    # von jedem lokalen Prozess umkonfigurieren. Folge: Änderungen brauchen „systemctl restart caddy“.
    printf '\tadmin off\n'
    [[ -z "$ACME_EMAIL" ]] || printf '\temail %s\n' "$ACME_EMAIL"
    printf '}\n\n'
    caddy_site "$APP_HOSTNAME"
    if [[ -n "$PORTAL_HOSTNAME" ]]; then
      printf '\n'
      caddy_site "$PORTAL_HOSTNAME"
    fi
  } >"$tmp"
  chmod 0644 "$tmp"
  # Prüfung mit eigenem Datenverzeichnis: Sonst legte Caddy dabei Dateien im Heimatverzeichnis von root an.
  check_home="$(mktemp -d)"
  if ! HOME="$check_home" XDG_DATA_HOME="$check_home/data" XDG_CONFIG_HOME="$check_home/config" \
    caddy validate --adapter caddyfile --config "$tmp" >>"$LOG_FILE" 2>&1; then
    rm -rf "$tmp" "$check_home"
    show_log_tail 15
    die "Die Konfiguration des Webservers ist ungültig."
  fi
  rm -rf "$check_home"
  if [[ -f "$CADDYFILE" ]] && cmp -s "$tmp" "$CADDYFILE"; then
    rm -f "$tmp"
    quiet systemctl enable --now caddy
    info "unverändert"
    return
  fi
  CADDY_CHANGED=1
  mv "$tmp" "$CADDYFILE"
  quiet systemctl enable caddy
  quiet systemctl restart caddy
}

configure_firewall() {
  [[ "${SD_SKIP_FIREWALL:-0}" == "1" ]] && return
  step "Firewall"
  local status
  status="$(ufw status 2>/dev/null || true)"
  if grep -q '^Status: active' <<<"$status"; then
    # Die Firewall ist schon in Betrieb: nur die Ports des Webservers sicherstellen. Regeln für SSH bleiben,
    # wie sie sind – wer den Zugriff eingeschränkt hat, behält seine Einschränkung.
    quiet ufw allow 80/tcp
    quiet ufw allow 443/tcp
    info "war bereits aktiv – 80 und 443 sind offen, übrige Regeln unverändert"
    return
  fi
  # Vor dem Einschalten den SSH-Zugang offen halten – auf dem Port, auf dem der SSH-Dienst wirklich lauscht.
  local port ports=""
  if command -v sshd >/dev/null 2>&1; then
    ports="$(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' | sort -u | tr '\n' ' ' || true)"
  fi
  [[ -n "${ports// /}" ]] || ports="22"
  for port in $ports; do
    quiet ufw allow "${port}/tcp"
  done
  quiet ufw allow 80/tcp
  quiet ufw allow 443/tcp
  quiet ufw --force enable
  info "offen: ${ports% } (SSH), 80, 443 – alles andere ist von außen gesperrt"
}

configure_updates() {
  step "Automatische Sicherheitsupdates"
  cat >/etc/apt/apt.conf.d/52servicedesk-updates <<'CONF'
// Von infra/host/install.sh erzeugt: Sicherheitsupdates täglich einspielen, nötige Neustarts nachts.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
// Node.js kommt aus dem Paketarchiv von NodeSource – auch dessen Updates automatisch einspielen.
Unattended-Upgrade::Origins-Pattern:: "site=deb.nodesource.com";
// Von dieser Installation geänderte Konfigurationsdateien (z. B. /etc/caddy/Caddyfile) bei Paket-Updates behalten.
Dpkg::Options:: "--force-confdef";
Dpkg::Options:: "--force-confold";
CONF
}

configure_backup() {
  step "Nächtliche Sicherung"
  quiet systemctl enable --now servicedesk-backup.timer
  if [[ -n "$(file_value "$BACKUP_ENV" BACKUP_URL)" ]]; then
    info "täglich gegen 02:15 UTC, Ziel außerhalb des Hosts ist eingerichtet"
  else
    info "ACHTUNG: kein Ziel außerhalb des Hosts – Sicherungen liegen nur lokal unter $BACKUP_DIR"
  fi
}

cleanup_releases() {
  local name active
  active="$(readlink "$CURRENT")"
  # Unvollständig gebaute Versionen früherer, abgebrochener Läufe entfernen …
  while IFS= read -r name; do
    [[ "$RELEASES/$name" == "$active" || -e "$HOSTFILES/$name/.gebaut" ]] && continue
    rm -rf "${RELEASES:?}/$name" "${HOSTFILES:?}/$name"
  done < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n')
  # … und von den übrigen die ältesten; die aktive und die jüngsten bleiben.
  while IFS= read -r name; do
    [[ "$RELEASES/$name" == "$active" ]] && continue
    rm -rf "${RELEASES:?}/$name" "${HOSTFILES:?}/$name"
  done < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | head -n -"$KEEP_RELEASES")
  # Beiseitegelegte Dienstdateien ohne zugehörige Version.
  while IFS= read -r name; do
    [[ -d "$RELEASES/$name" ]] || rm -rf "${HOSTFILES:?}/$name"
  done < <(find "$HOSTFILES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n')
}

# ───────────────────────────── Ablauf ─────────────────────────────

# Der lange, störanfällige Teil (Pakete, Build) läuft zuerst und verändert die laufende Anwendung nicht.
install_packages
ensure_swap
ensure_user_and_dirs
build_release

# Ab hier wird der Host verändert. Alles bis zum Aktivieren nimmt rollback bei einem Fehlschlag zurück.
if [[ -L "$CURRENT" && -d "$(readlink "$CURRENT")" ]]; then
  PREVIOUS_RELEASE="$(readlink "$CURRENT")"
fi
if [[ "$KEEP_CONFIG" != "1" ]]; then
  save_previous_config
  ensure_database
  ensure_redis
  write_env_files
else
  ensure_settings_key_in_env
  ensure_web_push_keys_in_env
fi
migrate_database
step "Systemdienste und Hilfsprogramme"
HOSTFILES_INSTALLED=1
install_host_files "$RELEASE_ID" >>"$LOG_FILE" 2>&1 || {
  show_log_tail 10
  die "Die Systemdienste konnten nicht installiert werden."
}
if [[ "$KEEP_CONFIG" != "1" ]]; then
  # Firewall, Updates, Sicherung und Webserver stehen, bevor die neue Version den Betrieb übernimmt.
  configure_firewall
  configure_updates
  configure_backup
  configure_caddy
fi
activate_release
if [[ "$KEEP_CONFIG" != "1" ]]; then
  date -u +%Y-%m-%dT%H:%M:%SZ >"$READY_MARKER"
fi
cleanup_releases

step "Fertig"
info "Adresse: https://${APP_HOSTNAME}"
info "Version: ${RELEASE_ID}"
# Bei --keep-config gilt, was auf dem Host steht.
ACTIVE_MAILBOX="$(file_value "$ENV_FILE" MAIL_MAILBOX)"
if [[ -n "$ACTIVE_MAILBOX" ]]; then
  info "E-Mail:  Postfach ${ACTIVE_MAILBOX} – Abruf und Versand über Microsoft Graph"
  if [[ "$KEEP_CONFIG" != "1" ]]; then
    info "         Einmalig nötig: der App-Registrierung den Zugriff auf genau dieses Postfach erteilen und die"
    info "         Verbindung prüfen – siehe docs/MAIL.md."
  fi
else
  info "E-Mail:  ausgeschaltet (MAIL_MAILBOX nicht gesetzt)"
fi
ACTIVE_PORTAL="$(file_value "$ENV_FILE" PORTAL_HOSTNAME)"
if [[ -n "$ACTIVE_PORTAL" ]]; then
  info "Portal:  https://${ACTIVE_PORTAL} – Anmeldung mit Microsoft-Geschäftskonten (docs/PORTAL.md)"
else
  info "Portal:  ausgeschaltet (PORTAL_HOSTNAME nicht gesetzt)"
fi
info "Zustand: servicedesk-status · Protokolle: journalctl -u servicedesk-web -u servicedesk-worker"
printf '\nSERVICEDESK_INSTALL_OK release=%s url=https://%s\n' "$RELEASE_ID" "$APP_HOSTNAME"
