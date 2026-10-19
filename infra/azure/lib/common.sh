# shellcheck shell=bash
#
# xperteer ServiceDesk – gemeinsame Funktionen der Azure-Skripte (servicedesk-vm.sh, servicedesk-azure.sh).
# Diese Datei wird eingebunden, nicht ausgeführt. Sie erwartet REPO_ROOT und VARIANT vom Aufrufer.

# Typografische Anführungszeichen in Meldungen sind Absicht (SC1111). Viele Variablen werden hier belegt
# und erst im einbindenden Skript verwendet – oder umgekehrt (SC2034, SC2153).
# shellcheck disable=SC1111,SC2034,SC2153

# Erweiterungen der Azure CLI bei Bedarf ohne Rückfrage nachladen (gilt nur für diesen Lauf).
export AZURE_EXTENSION_USE_DYNAMIC_INSTALL=yes_without_prompt
# Keine Empfehlung einer „günstigeren Region“ einblenden – die Region ist hier bewusst gewählt.
export AZURE_CORE_DISPLAY_REGION_IDENTIFIED=false

# ───────────────────────────── Hilfsfunktionen ─────────────────────────────

step() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
warn() { printf '  \033[33mHinweis:\033[0m %s\n' "$*" >&2; }
die() { printf '\n\033[31mAbbruch:\033[0m %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "Das Programm „$1“ wird benötigt, wurde aber nicht gefunden."; }

# SHA-256 als Hex-Zeichenkette (sha256sum unter Linux, shasum unter macOS).
hash_hex() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  else
    shasum -a 256 | cut -d' ' -f1
  fi
}

# 40 Zeichen aus Buchstaben und Ziffern (URL-sicher), mit Groß-/Kleinbuchstabe und Ziffer am Anfang –
# erfüllt die Kennwortregeln von PostgreSQL Flexible Server.
random_secret() {
  local raw=""
  while [[ ${#raw} -lt 37 ]]; do
    raw="$(LC_ALL=C tr -dc 'A-Za-z0-9' < <(head -c 512 /dev/urandom))"
  done
  printf 'Sd7%s' "${raw:0:37}"
}

# Prüft, ob eine Ressource existiert. Nur „nicht gefunden“ gilt als nein – jeder andere Fehler
# (Netz, Berechtigung) bricht ab, damit nichts Vorhandenes versehentlich neu angelegt wird.
exists() {
  local err
  if err="$("$@" 2>&1 >/dev/null)"; then
    return 0
  fi
  if grep -qiE 'not ?found|could not be found|does not exist|doesn.t exist' <<<"$err"; then
    return 1
  fi
  die "Abfrage fehlgeschlagen ($*): ${err:-unbekannter Fehler}"
}

# Wiederholt einen Befehl bei Fehlern: retry <versuche> <pause-sekunden> <befehl …>
retry() {
  local attempts="$1" delay="$2" i
  shift 2
  for ((i = 1; i <= attempts; i++)); do
    if "$@"; then
      return 0
    fi
    if ((i < attempts)); then
      sleep "$delay"
    fi
  done
  return 1
}

# Wartet, bis eine Abfrage den erwarteten Zustand liefert: wait_for_state <bezeichnung> <erwartet> <az-abfrage …>
# Nach einem abgebrochenen Lauf kann eine Ressource schon existieren, aber noch nicht fertig sein.
# Liefert die Abfrage nichts (unbekanntes Feld), wird nicht gewartet.
wait_for_state() {
  local label="$1" expected="$2" state attempt
  shift 2
  for attempt in $(seq 1 "${SD_STATE_ATTEMPTS:-80}"); do
    state="$("$@" 2>/dev/null || true)"
    if [[ -z "$state" || "$state" == "$expected" ]]; then
      return 0
    fi
    case "$state" in
      Failed | Canceled | Dropping | Disabled | Stopped) die "$label hat den Zustand „$state“. Bitte im Azure-Portal prüfen." ;;
    esac
    [[ "$attempt" == "1" ]] && info "$label wird noch bereitgestellt (Zustand: $state) – warte …"
    sleep "${SD_STATE_INTERVAL:-15}"
  done
  die "$label ist nach längerem Warten nicht bereit (Zustand: ${state})."
}

confirm() {
  [[ "$ASSUME_YES" == "1" ]] && return 0
  local answer
  read -r -p "  $1 [j/N] " answer
  [[ "$answer" =~ ^[jJyY]$ ]]
}

# ───────────────────────────── Einstellungen ─────────────────────────────

# Liest SD_…=Wert-Zeilen aus der Einstellungsdatei. Die Datei wird nicht als Shell-Code ausgeführt;
# beim Aufruf gesetzte Umgebungsvariablen haben Vorrang.
# Format: eine Angabe je Zeile, ohne „export“ und ohne Kommentar hinter dem Wert. Fehlermeldungen
# nennen nur die Zeilennummer – die Datei kann einen Clientschlüssel enthalten.
load_settings_file() {
  local file="${SD_SETTINGS_FILE:-}" line key value number=0 from_file=" "
  if [[ -n "$file" ]]; then
    [[ -f "$file" ]] || die "Die Einstellungsdatei $file (SD_SETTINGS_FILE) wurde nicht gefunden."
  else
    file="$REPO_ROOT/infra/azure/settings.env"
    [[ -f "$file" ]] || return 0
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*(SD_[A-Z0-9_]+)=(.*)$ ]] || die "Ungültige Zeile $number in $file. Erwartet: SD_NAME=Wert (ohne „export“)."
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    value="${value%"${value##*[![:space:]]}"}" # Leerzeichen am Zeilenende entfernen
    if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then
      value="${BASH_REMATCH[1]}"
    fi
    # Umgebungsvariablen des Aufrufs haben Vorrang; innerhalb der Datei gilt die letzte Angabe.
    if [[ -z "${!key+gesetzt}" || "$from_file" == *" $key "* ]]; then
      export "$key=$value"
      from_file="${from_file}${key} "
    fi
  done <"$file"
}

# Einstellungen, die für jede Variante gelten.
init_common_settings() {
  load_settings_file

  LOCATION="${SD_LOCATION:-germanywestcentral}" # EU-Region (Frankfurt)
  RG="${SD_RESOURCE_GROUP:-rg-servicedesk}"
  PREFIX="${SD_PREFIX:-sd}"
  # Der Anzeigename muss im Mandanten eindeutig sein (siehe ensure_entra_registration); weitere Umgebungen
  # bekommen deshalb den Namen ihrer Ressourcengruppe angehängt.
  if [[ "$RG" == "rg-servicedesk" ]]; then
    ENTRA_APP_NAME="${SD_ENTRA_APP_NAME:-xperteer ServiceDesk}"
  else
    ENTRA_APP_NAME="${SD_ENTRA_APP_NAME:-xperteer ServiceDesk ($RG)}"
  fi
  ADMIN_EMAILS="${SD_ADMIN_EMAILS:-}" # Standard: das angemeldete Azure-Konto
  AUTO_PROVISION="${SD_ENTRA_AUTO_PROVISION:-false}"
  ROTATE_SECRETS="${SD_ROTATE_SECRETS:-0}"
  ASSUME_YES="${SD_ASSUME_YES:-0}"

  # Kennzeichnungen an der Ressourcengruppe: von diesem Skript angelegt, Variante, zugehörige App-Registrierung;
  # dazu App-Registrierung und Rolle für das automatische Ausrollen aus GitHub (servicedesk-vm.sh github-setup).
  TAG_MANAGED="servicedeskManaged"
  TAG_VARIANT="servicedeskVariant"
  TAG_ENTRA_APP="servicedeskEntraAppId"
  TAG_DEPLOY_APP="servicedeskDeployAppId"
  TAG_DEPLOY_ROLE="servicedeskDeployRoleId"
  # App-Registrierung des Kundenportals (servicedesk-vm.sh mit SD_PORTAL_HOSTNAME, docs/PORTAL.md).
  TAG_PORTAL_APP="servicedeskPortalAppId"

  # Interne Zustände – bewusst hier belegt, damit gleichnamige Variablen aus der aufrufenden Shell
  # niemals übernommen werden.
  APP_FQDN=""
  ENTRA_CLIENT_ID=""
  ENTRA_CLIENT_SECRET=""
  ENTRA_OLD_KEYS=""
  ENTRA_SECRET_RENEWED=0
  ENTRA_APP_CREATED=0
  ENTRA_EXTERNAL=0
  PORTAL_CLIENT_ID=""
  PORTAL_CLIENT_SECRET=""
  PORTAL_OLD_KEYS=""
  PORTAL_SECRET_RENEWED=0
  PORTAL_APP_CREATED=0
  PORTAL_EXTERNAL=0
  WORKDIR=""

  [[ "$PREFIX" =~ ^[a-z][a-z0-9]{1,7}$ ]] || die "SD_PREFIX muss aus 2–8 Kleinbuchstaben/Ziffern bestehen und mit einem Buchstaben beginnen."
  [[ "$ENTRA_APP_NAME" != *"'"* ]] || die "SD_ENTRA_APP_NAME darf kein Hochkomma enthalten."
  case "$AUTO_PROVISION" in
    true | 1) AUTO_PROVISION="true" ;;
    false | 0) AUTO_PROVISION="false" ;;
    *) die "SD_ENTRA_AUTO_PROVISION muss „true“ oder „false“ sein." ;;
  esac
  [[ "$ROTATE_SECRETS" == "0" || "$ROTATE_SECRETS" == "1" ]] || die "SD_ROTATE_SECRETS muss 0 oder 1 sein."
  init_mail_settings
}

# Prüft eine optionale Zahl: check_setting <name> <min> <max>
check_setting() {
  local value="${!1:-}"
  [[ -z "$value" ]] && return 0
  if ! [[ "$value" =~ ^[0-9]{1,6}$ ]] || ((10#$value < $2 || 10#$value > $3)); then
    die "$1 muss eine ganze Zahl von $2 bis $3 sein."
  fi
}

# E-Mail-Anbindung über Microsoft Graph (docs/MAIL.md): Einstellungen lesen und prüfen – mit denselben Grenzen wie
# die Anwendung (src/lib/env.ts) und infra/host/install.sh. Ohne SD_MAIL_MAILBOX ist die Anbindung ausgeschaltet;
# dann gelangt keine der übrigen Angaben in die Bereitstellung.
init_mail_settings() {
  MAIL_MAILBOX="$(printf '%s' "${SD_MAIL_MAILBOX:-}" | tr '[:upper:]' '[:lower:]')"
  MAIL_TICKET_TAG="${SD_MAIL_TICKET_TAG:-}"
  MAIL_SYNC_INTERVAL_SECONDS="${SD_MAIL_SYNC_INTERVAL_SECONDS:-}"
  MAIL_MAX_ATTACHMENTS_MB="${SD_MAIL_MAX_ATTACHMENTS_MB:-}"
  MAIL_GRAPH_TENANT_ID="${SD_MAIL_GRAPH_TENANT_ID:-}"
  MAIL_GRAPH_CLIENT_ID="${SD_MAIL_GRAPH_CLIENT_ID:-}"
  MAIL_GRAPH_CLIENT_SECRET="${SD_MAIL_GRAPH_CLIENT_SECRET:-}"

  local guid='[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}'
  if [[ -n "$MAIL_MAILBOX" ]] && ! [[ "$MAIL_MAILBOX" =~ ^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
    die "SD_MAIL_MAILBOX ist keine gültige E-Mail-Adresse (erwartet: die Adresse des Support-Postfachs, z. B. support@firma.de)."
  fi
  [[ -z "$MAIL_TICKET_TAG" || "$MAIL_TICKET_TAG" =~ ^[A-Z0-9]{2,8}$ ]] || die "SD_MAIL_TICKET_TAG muss aus 2 bis 8 Großbuchstaben oder Ziffern bestehen (A–Z, 0–9)."
  check_setting SD_MAIL_SYNC_INTERVAL_SECONDS 30 3600
  check_setting SD_MAIL_MAX_ATTACHMENTS_MB 1 100
  [[ -z "$MAIL_GRAPH_CLIENT_ID" || "$MAIL_GRAPH_CLIENT_ID" =~ ^${guid}$ ]] || die "SD_MAIL_GRAPH_CLIENT_ID muss die Anwendungs-ID (Client-ID) der App-Registrierung sein – eine GUID wie 00000000-0000-0000-0000-000000000000."
  [[ -z "$MAIL_GRAPH_TENANT_ID" || "$MAIL_GRAPH_TENANT_ID" =~ ^${guid}$ || "$MAIL_GRAPH_TENANT_ID" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] ||
    die "SD_MAIL_GRAPH_TENANT_ID muss die Verzeichnis-ID (GUID) oder der Domainname des Mandanten sein."
  # Ein Schlüssel ohne zugehörige Anwendungs-ID würde stillschweigend mit der App-Registrierung der Anmeldung kombiniert.
  [[ -z "$MAIL_GRAPH_CLIENT_SECRET" || -n "$MAIL_GRAPH_CLIENT_ID" ]] ||
    die "SD_MAIL_GRAPH_CLIENT_SECRET ist nur zusammen mit SD_MAIL_GRAPH_CLIENT_ID zulässig. Ohne beide Angaben verwendet die E-Mail-Anbindung die App-Registrierung der Anmeldung."

  MAIL_SETTINGS_UNUSED=0
  if [[ -z "$MAIL_MAILBOX" ]]; then
    # Gemeldet wird das in der Übersicht von „deploy“ (mail_summary) – nicht bei jedem Befehl.
    [[ -z "$MAIL_TICKET_TAG$MAIL_SYNC_INTERVAL_SECONDS$MAIL_MAX_ATTACHMENTS_MB$MAIL_GRAPH_TENANT_ID$MAIL_GRAPH_CLIENT_ID$MAIL_GRAPH_CLIENT_SECRET" ]] || MAIL_SETTINGS_UNUSED=1
    MAIL_TICKET_TAG="" MAIL_SYNC_INTERVAL_SECONDS="" MAIL_MAX_ATTACHMENTS_MB=""
    MAIL_GRAPH_TENANT_ID="" MAIL_GRAPH_CLIENT_ID="" MAIL_GRAPH_CLIENT_SECRET=""
    return 0
  fi
  MAIL_TICKET_TAG="${MAIL_TICKET_TAG:-SD}"
  MAIL_SYNC_INTERVAL_SECONDS="$((10#${MAIL_SYNC_INTERVAL_SECONDS:-60}))"
  MAIL_MAX_ATTACHMENTS_MB="$((10#${MAIL_MAX_ATTACHMENTS_MB:-20}))"
}

# Kundenportal (docs/PORTAL.md): eigener Hostname, eigene App-Registrierung für Geschäftskonten beliebiger Mandanten.
# Ohne SD_PORTAL_HOSTNAME ist das Portal aus; dann gelangt keine Angabe dazu in die Bereitstellung.
init_portal_settings() {
  PORTAL_HOSTNAME="$(printf '%s' "${SD_PORTAL_HOSTNAME:-}" | tr '[:upper:]' '[:lower:]')"
  if [[ "$RG" == "rg-servicedesk" ]]; then
    PORTAL_APP_NAME="${SD_PORTAL_APP_NAME:-xperteer Support-Portal}"
  else
    PORTAL_APP_NAME="${SD_PORTAL_APP_NAME:-xperteer Support-Portal ($RG)}"
  fi
  [[ "$PORTAL_APP_NAME" != *"'"* ]] || die "SD_PORTAL_APP_NAME darf kein Hochkomma enthalten."
  [[ -z "$PORTAL_HOSTNAME" || "$PORTAL_HOSTNAME" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ ]] ||
    die "SD_PORTAL_HOSTNAME ist kein gültiger Hostname (z. B. support.xperteer.com – ohne https:// und ohne Pfad)."
  if [[ -n "${SD_PORTAL_ENTRA_CLIENT_ID:-}${SD_PORTAL_ENTRA_CLIENT_SECRET:-}" ]]; then
    [[ -n "${SD_PORTAL_ENTRA_CLIENT_ID:-}" && -n "${SD_PORTAL_ENTRA_CLIENT_SECRET:-}" ]] || die "SD_PORTAL_ENTRA_CLIENT_ID und SD_PORTAL_ENTRA_CLIENT_SECRET müssen gemeinsam gesetzt sein."
    [[ -n "$PORTAL_HOSTNAME" ]] || die "SD_PORTAL_ENTRA_CLIENT_ID ist nur zusammen mit SD_PORTAL_HOSTNAME sinnvoll."
  fi
}

portal_summary() {
  if [[ -n "$PORTAL_HOSTNAME" ]]; then
    printf 'https://%s (App-Registrierung „%s“, Geschäftskonten beliebiger Mandanten)' "$PORTAL_HOSTNAME" "$PORTAL_APP_NAME"
  else
    printf 'ausgeschaltet (SD_PORTAL_HOSTNAME nicht gesetzt)'
  fi
}

# Zeile für die Übersicht vor dem Bereitstellen.
mail_summary() {
  if [[ -n "$MAIL_MAILBOX" ]]; then
    printf '%s' "$MAIL_MAILBOX"
  elif [[ "$MAIL_SETTINGS_UNUSED" == "1" ]]; then
    printf 'ausgeschaltet – SD_MAIL_MAILBOX ist nicht gesetzt, die übrigen SD_MAIL_-Angaben bleiben ohne Wirkung'
  else
    printf 'ausgeschaltet (SD_MAIL_MAILBOX nicht gesetzt)'
  fi
}

# Abschluss von „deploy“: Was für die E-Mail-Anbindung noch von Hand zu tun ist. Die Skripte erteilen der
# App-Registrierung bewusst keine Berechtigung für Microsoft Graph – der Zugriff wird in Exchange Online auf
# genau ein Postfach beschränkt vergeben (docs/MAIL.md).
report_mail_setup() {
  [[ -n "$MAIL_MAILBOX" ]] || return 0
  local app="${MAIL_GRAPH_CLIENT_ID:-$ENTRA_CLIENT_ID}"
  info ""
  info "E-Mail-Anbindung:      Postfach ${MAIL_MAILBOX}, App-Registrierung ${app}"
  info "Einmalig von Hand:     dieser App-Registrierung in Exchange Online den Zugriff auf genau dieses Postfach"
  info "                       erteilen und die Verbindung prüfen – Anleitung: docs/MAIL.md (Abschnitte 3 und 5)."
  info "                       Solange der Zugriff fehlt, meldet die Anwendung den Fehler im Zustand des Postfachs."
}

# ───────────────────────────── Konto ─────────────────────────────

# Angemeldetes Konto und ein stabiler Namensanhang für global eindeutige Namen – ohne lokale Zustandsdatei.
load_account() {
  need az
  SUBSCRIPTION_ID="$(az account show --query id -o tsv 2>/dev/null)" || die "Nicht bei Azure angemeldet. Bitte zuerst „az login“ ausführen."
  SUBSCRIPTION_NAME="$(az account show --query name -o tsv)"
  TENANT_ID="$(az account show --query tenantId -o tsv)"
  # Namen von Ressourcengruppen unterscheiden keine Groß-/Kleinschreibung.
  NAME_SUFFIX="$(printf '%s/%s' "$SUBSCRIPTION_ID" "$RG" | tr '[:upper:]' '[:lower:]' | hash_hex | cut -c1-8)"
}

group_tag() {
  local value
  value="$(az group show -n "$RG" --query "tags.$1" -o tsv 2>/dev/null || true)"
  [[ "$value" == "None" || "$value" == "null" ]] && value=""
  printf '%s' "$value"
}

resolve_admins() {
  if [[ -z "$ADMIN_EMAILS" ]]; then
    ADMIN_EMAILS="$(az ad signed-in-user show --query userPrincipalName -o tsv 2>/dev/null || true)"
  fi
  [[ -n "$ADMIN_EMAILS" ]] || die "Der erste Administrator ist unbekannt. Bitte SD_ADMIN_EMAILS=vorname.nachname@firma.de setzen (Anmeldename in Entra ID)."
  ADMIN_EMAILS="$(printf '%s' "$ADMIN_EMAILS" | tr '[:upper:]' '[:lower:]')"
  # Gastkonten haben einen technischen Anmeldenamen (…#EXT#@…), mit dem die Anmeldung nicht übereinstimmt.
  [[ "$ADMIN_EMAILS" != *"#ext#"* ]] || die "Das angemeldete Azure-Konto ist ein Gastkonto. Bitte SD_ADMIN_EMAILS mit dem Anmeldenamen des künftigen Administrators setzen."
}

# ───────────────────────────── Gemeinsame Schritte ─────────────────────────────

# register_providers <namensraum …>
register_providers() {
  step "Ressourcenanbieter registrieren"
  local ns state
  for ns in "$@"; do
    state="$(az provider show --namespace "$ns" --query registrationState -o tsv 2>/dev/null || true)"
    if [[ "$state" == "Registered" ]]; then
      info "$ns: registriert"
    else
      info "$ns: wird registriert (kann einige Minuten dauern) …"
      az provider register --namespace "$ns" --wait -o none
    fi
  done
}

# Variante, die in der Ressourcengruppe liegt (leer: keine). Anders als group_tag bricht die Abfrage bei einem
# Fehler ab – ein nicht lesbarer Vermerk darf nicht als „Gruppe ist frei“ gelten.
group_variant() {
  local variant entra_app managed
  variant="$(az group show -n "$RG" --query "tags.$TAG_VARIANT" -o tsv)" || die "Die Kennzeichnungen der Ressourcengruppe $RG konnten nicht gelesen werden."
  [[ "$variant" == "None" || "$variant" == "null" ]] && variant=""
  if [[ -z "$variant" ]]; then
    # Frühere Fassungen des Container-Apps-Skripts vermerkten die Variante noch nicht – wohl aber, dass sie die
    # Gruppe angelegt haben, und die App-Registrierung. Nur sie haben je Gruppen ohne Variantenvermerk gekennzeichnet.
    entra_app="$(az group show -n "$RG" --query "tags.$TAG_ENTRA_APP" -o tsv)" || die "Die Kennzeichnungen der Ressourcengruppe $RG konnten nicht gelesen werden."
    managed="$(az group show -n "$RG" --query "tags.$TAG_MANAGED" -o tsv)" || die "Die Kennzeichnungen der Ressourcengruppe $RG konnten nicht gelesen werden."
    if [[ "$managed" == "true" ]] || [[ -n "$entra_app" && "$entra_app" != "None" && "$entra_app" != "null" ]]; then
      variant="container-apps"
    fi
  fi
  printf '%s' "$variant"
}

# Ressourcengruppe anlegen oder verwenden. Eine Gruppe nimmt nur eine Variante auf: Zwei Bereitstellungen
# in derselben Gruppe würden sich die App-Registrierung (und damit die Anmeldung) gegenseitig umstellen.
ensure_group() {
  step "Ressourcengruppe $RG"
  if exists az group show -n "$RG"; then
    local variant
    variant="$(group_variant)"
    if [[ -n "$variant" && "$variant" != "$VARIANT" ]]; then
      die "In der Ressourcengruppe $RG liegt bereits eine Bereitstellung der Variante „$variant“. Bitte mit SD_RESOURCE_GROUP eine andere Gruppe wählen."
    fi
    if [[ -z "$(group_tag "$TAG_VARIANT")" ]]; then
      az tag update --resource-id "/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}" --operation Merge \
        --tags "${TAG_VARIANT}=${VARIANT}" -o none
    fi
    info "vorhanden"
  else
    az group create -n "$RG" -l "$LOCATION" --tags "${TAG_MANAGED}=true" "${TAG_VARIANT}=${VARIANT}" -o none
    info "angelegt in $LOCATION"
  fi
}

# Anmeldung: eigene App-Registrierung je Bereitstellung, nur Konten des eigenen Mandanten. Die Zuordnung
# steht als Kennzeichnung an der Ressourcengruppe – nie wird eine Registrierung nur am Namen erkannt.
# Erwartet APP_FQDN. Ergebnis: ENTRA_CLIENT_ID; ENTRA_APP_CREATED=1, wenn sie in diesem Lauf entstand;
# ENTRA_EXTERNAL=1 und ENTRA_CLIENT_SECRET, wenn eine Registrierung vorgegeben wurde.
ensure_entra_registration() {
  step "Anmeldung über Microsoft Entra ID"
  local redirect="https://${APP_FQDN}/api/auth/callback"

  if [[ -n "${SD_ENTRA_CLIENT_ID:-}" || -n "${SD_ENTRA_CLIENT_SECRET:-}" ]]; then
    [[ -n "${SD_ENTRA_CLIENT_ID:-}" && -n "${SD_ENTRA_CLIENT_SECRET:-}" ]] || die "SD_ENTRA_CLIENT_ID und SD_ENTRA_CLIENT_SECRET müssen gemeinsam gesetzt sein."
    ENTRA_CLIENT_ID="$SD_ENTRA_CLIENT_ID"
    ENTRA_CLIENT_SECRET="$SD_ENTRA_CLIENT_SECRET"
    ENTRA_EXTERNAL=1
    info "Vorgegebene App-Registrierung $ENTRA_CLIENT_ID wird verwendet."
    warn "Dort muss diese Umleitungs-URI (Plattform „Web“) eingetragen sein: $redirect"
    return
  fi

  ENTRA_CLIENT_ID="$(group_tag "$TAG_ENTRA_APP")"
  if [[ -n "$ENTRA_CLIENT_ID" ]] && ! exists az ad app show --id "$ENTRA_CLIENT_ID"; then
    warn "Die vermerkte App-Registrierung $ENTRA_CLIENT_ID existiert nicht mehr – es wird eine neue angelegt."
    ENTRA_CLIENT_ID=""
  fi
  if [[ -z "$ENTRA_CLIENT_ID" ]]; then
    # „az ad app create“ würde eine vorhandene Registrierung gleichen Namens übernehmen und ändern.
    # Deshalb vorher prüfen: Ein bereits vergebener Name gehört nicht zu dieser Bereitstellung.
    local same_name
    same_name="$(az ad app list --filter "displayName eq '${ENTRA_APP_NAME}'" --query "[].appId" -o tsv)" ||
      die "Die App-Registrierungen des Mandanten konnten nicht gelesen werden."
    [[ -z "$same_name" ]] || die "Im Mandanten gibt es bereits eine App-Registrierung „$ENTRA_APP_NAME“ (${same_name//$'\n'/, }), die nicht zu dieser Bereitstellung gehört. Bitte SD_ENTRA_APP_NAME anders wählen – oder diese Registrierung bewusst verwenden: SD_ENTRA_CLIENT_ID und SD_ENTRA_CLIENT_SECRET setzen."
    info "App-Registrierung „$ENTRA_APP_NAME“ wird angelegt"
    ENTRA_CLIENT_ID="$(az ad app create --display-name "$ENTRA_APP_NAME" --sign-in-audience AzureADMyOrg \
      --web-redirect-uris "$redirect" --query appId -o tsv)" ||
      die "Die App-Registrierung konnte nicht angelegt werden (fehlt das Recht, Anwendungen zu registrieren?). Alternative: Registrierung von Hand anlegen und SD_ENTRA_CLIENT_ID sowie SD_ENTRA_CLIENT_SECRET setzen – siehe docs/AZURE.md."
    [[ -n "$ENTRA_CLIENT_ID" ]] || die "Die App-Registrierung lieferte keine Anwendungs-ID."
    # Zuordnung sofort vermerken (Merge: andere Kennzeichnungen der Gruppe bleiben erhalten).
    az tag update --resource-id "/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}" --operation Merge \
      --tags "${TAG_ENTRA_APP}=${ENTRA_CLIENT_ID}" -o none
    ENTRA_APP_CREATED=1
  else
    info "App-Registrierung vorhanden ($ENTRA_CLIENT_ID) – Umleitungs-URI wird abgeglichen"
    az ad app update --id "$ENTRA_CLIENT_ID" --web-redirect-uris "$redirect" -o none
  fi
  # Unternehmensanwendung (Dienstprinzipal) im Mandanten, damit sich Benutzer anmelden können.
  # Direkt nach dem Anlegen ist die Registrierung nicht sofort überall bekannt – daher mit Wiederholung.
  if ! exists az ad sp show --id "$ENTRA_CLIENT_ID"; then
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad sp create --id "$ENTRA_CLIENT_ID" -o none || die "Die Unternehmensanwendung zur App-Registrierung konnte nicht angelegt werden."
  fi
}

# Kundenportal: eigene App-Registrierung „xperteer Support-Portal“ – Kontotyp „Konten in einem beliebigen
# Organisationsverzeichnis“ (AzureADMultipleOrgs, keine privaten Microsoft-Konten), Umleitungs-URI des Portals,
# als Berechtigungen nur openid, profile und email (Microsoft Graph, delegiert) – keine Graph-API-Rechte, damit die
# Zustimmung in den Mandanten der Kunden so klein wie möglich bleibt (docs/PORTAL.md). Zuordnung über die
# Kennzeichnung an der Ressourcengruppe, wie bei der Anmeldung der Mitarbeiter.
# Erwartet PORTAL_HOSTNAME. Ergebnis: PORTAL_CLIENT_ID; PORTAL_APP_CREATED=1, wenn sie in diesem Lauf entstand;
# PORTAL_EXTERNAL=1 und PORTAL_CLIENT_SECRET, wenn eine Registrierung vorgegeben wurde.
ensure_portal_registration() {
  step "Anmeldung im Kundenportal (Microsoft-Geschäftskonten)"
  local redirect="https://${PORTAL_HOSTNAME}/api/portal/auth/callback"
  local graph="00000003-0000-0000-c000-000000000000"
  # Delegierte Berechtigungen von Microsoft Graph: openid, profile, email (Kennungen sind in allen Mandanten gleich).
  printf '[{"resourceAppId":"%s","resourceAccess":[{"id":"37f7f235-527c-4136-accd-4a02d197296e","type":"Scope"},{"id":"14dad69e-099b-42c9-810b-d002981feec1","type":"Scope"},{"id":"64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0","type":"Scope"}]}]\n' "$graph" >"$WORKDIR/portal-permissions.json"

  if [[ -n "${SD_PORTAL_ENTRA_CLIENT_ID:-}" ]]; then
    PORTAL_CLIENT_ID="$SD_PORTAL_ENTRA_CLIENT_ID"
    PORTAL_CLIENT_SECRET="$SD_PORTAL_ENTRA_CLIENT_SECRET"
    PORTAL_EXTERNAL=1
    info "Vorgegebene App-Registrierung $PORTAL_CLIENT_ID wird verwendet."
    warn "Dort müssen eingestellt sein: Kontotyp „Konten in einem beliebigen Organisationsverzeichnis“ und die Umleitungs-URI (Plattform „Web“) $redirect"
    return
  fi

  PORTAL_CLIENT_ID="$(group_tag "$TAG_PORTAL_APP")"
  if [[ -n "$PORTAL_CLIENT_ID" ]] && ! exists az ad app show --id "$PORTAL_CLIENT_ID"; then
    warn "Die vermerkte App-Registrierung des Kundenportals $PORTAL_CLIENT_ID existiert nicht mehr – es wird eine neue angelegt."
    PORTAL_CLIENT_ID=""
  fi
  if [[ -z "$PORTAL_CLIENT_ID" ]]; then
    local same_name
    same_name="$(az ad app list --filter "displayName eq '${PORTAL_APP_NAME}'" --query "[].appId" -o tsv)" ||
      die "Die App-Registrierungen des Mandanten konnten nicht gelesen werden."
    [[ -z "$same_name" ]] || die "Im Mandanten gibt es bereits eine App-Registrierung „$PORTAL_APP_NAME“ (${same_name//$'\n'/, }), die nicht zu dieser Bereitstellung gehört. Bitte SD_PORTAL_APP_NAME anders wählen – oder diese Registrierung bewusst verwenden: SD_PORTAL_ENTRA_CLIENT_ID und SD_PORTAL_ENTRA_CLIENT_SECRET setzen."
    info "App-Registrierung „$PORTAL_APP_NAME“ wird angelegt (mehrere Mandanten, nur Geschäftskonten)"
    PORTAL_CLIENT_ID="$(az ad app create --display-name "$PORTAL_APP_NAME" --sign-in-audience AzureADMultipleOrgs \
      --web-redirect-uris "$redirect" --required-resource-accesses "@$WORKDIR/portal-permissions.json" --query appId -o tsv)" ||
      die "Die App-Registrierung des Kundenportals konnte nicht angelegt werden (fehlt das Recht, Anwendungen zu registrieren?). Alternative: von Hand anlegen und SD_PORTAL_ENTRA_CLIENT_ID sowie SD_PORTAL_ENTRA_CLIENT_SECRET setzen – siehe docs/PORTAL.md."
    [[ -n "$PORTAL_CLIENT_ID" ]] || die "Die App-Registrierung des Kundenportals lieferte keine Anwendungs-ID."
    az tag update --resource-id "/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}" --operation Merge \
      --tags "${TAG_PORTAL_APP}=${PORTAL_CLIENT_ID}" -o none
    PORTAL_APP_CREATED=1
  else
    info "App-Registrierung vorhanden ($PORTAL_CLIENT_ID) – Kontotyp, Umleitungs-URI und Berechtigungen werden abgeglichen"
    az ad app update --id "$PORTAL_CLIENT_ID" --sign-in-audience AzureADMultipleOrgs --web-redirect-uris "$redirect" \
      --required-resource-accesses "@$WORKDIR/portal-permissions.json" -o none
  fi
  # Unternehmensanwendung im eigenen Mandanten (in den Mandanten der Kunden entsteht sie bei der ersten Zustimmung).
  if ! exists az ad sp show --id "$PORTAL_CLIENT_ID"; then
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad sp create --id "$PORTAL_CLIENT_ID" -o none || die "Die Unternehmensanwendung des Kundenportals konnte nicht angelegt werden."
  fi
}

# Neuer geheimer Clientschlüssel (PORTAL_CLIENT_SECRET) für die Registrierung des Portals – wie new_entra_client_secret.
new_portal_client_secret() {
  info "Neuer geheimer Clientschlüssel für das Kundenportal (gültig 1 Jahr)"
  if [[ "$PORTAL_SECRET_RENEWED" != "1" ]]; then
    PORTAL_OLD_KEYS="$(az ad app credential list --id "$PORTAL_CLIENT_ID" --query "[].keyId" -o tsv 2>/dev/null || true)"
  fi
  local attempt
  for attempt in 1 2 3 4 5 6; do
    if PORTAL_CLIENT_SECRET="$(az ad app credential reset --id "$PORTAL_CLIENT_ID" --append \
      --display-name "servicedesk-portal-$(date -u +%Y-%m-%d)" --years 1 --query password -o tsv)" && [[ -n "$PORTAL_CLIENT_SECRET" ]]; then
      PORTAL_SECRET_RENEWED=1
      return
    fi
    PORTAL_CLIENT_SECRET=""
    [[ "$attempt" == "6" ]] || sleep "${SD_RETRY_INTERVAL:-10}"
  done
  die "Der Clientschlüssel des Kundenportals konnte nicht erzeugt werden."
}

# Nach erfolgreichem Ausrollen: frühere Clientschlüssel der Registrierung des Portals entfernen.
remove_old_portal_keys() {
  [[ "$PORTAL_SECRET_RENEWED" == "1" && -n "$PORTAL_OLD_KEYS" ]] || return 0
  step "Frühere Clientschlüssel des Kundenportals entfernen"
  local key
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    if az ad app credential delete --id "$PORTAL_CLIENT_ID" --key-id "$key" -o none 2>/dev/null; then
      info "entfernt: $key"
    else
      warn "Der frühere Clientschlüssel $key des Kundenportals konnte nicht entfernt werden – bitte im Entra Admin Center löschen."
    fi
  done <<<"$PORTAL_OLD_KEYS"
}

# Erzeugt einen neuen geheimen Clientschlüssel (ENTRA_CLIENT_SECRET) für die eigene Registrierung.
new_entra_client_secret() {
  info "Neuer geheimer Clientschlüssel (gültig 1 Jahr)"
  # Bisherige Schlüssel merken: Sie bleiben gültig, bis die neue Version läuft (--append), und werden
  # danach entfernt (remove_old_entra_keys) – erst das macht eine Erneuerung nach einem Verdacht wirksam.
  # Mehrfacher Aufruf in einem Lauf: Die zuerst gemerkte Liste bleibt maßgeblich.
  if [[ "$ENTRA_SECRET_RENEWED" != "1" ]]; then
    ENTRA_OLD_KEYS="$(az ad app credential list --id "$ENTRA_CLIENT_ID" --query "[].keyId" -o tsv 2>/dev/null || true)"
  fi
  local attempt
  for attempt in 1 2 3 4 5 6; do
    if ENTRA_CLIENT_SECRET="$(az ad app credential reset --id "$ENTRA_CLIENT_ID" --append \
      --display-name "servicedesk-$(date -u +%Y-%m-%d)" --years 1 --query password -o tsv)" && [[ -n "$ENTRA_CLIENT_SECRET" ]]; then
      ENTRA_SECRET_RENEWED=1
      return
    fi
    ENTRA_CLIENT_SECRET=""
    [[ "$attempt" == "6" ]] || sleep "${SD_RETRY_INTERVAL:-10}"
  done
  die "Der Clientschlüssel konnte nicht erzeugt werden."
}

# Nach erfolgreichem Ausrollen: frühere Clientschlüssel der eigenen Registrierung entfernen.
remove_old_entra_keys() {
  [[ "$ENTRA_SECRET_RENEWED" == "1" && -n "$ENTRA_OLD_KEYS" ]] || return 0
  step "Frühere Clientschlüssel entfernen"
  local key
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    if az ad app credential delete --id "$ENTRA_CLIENT_ID" --key-id "$key" -o none 2>/dev/null; then
      info "entfernt: $key"
    else
      warn "Der frühere Clientschlüssel $key konnte nicht entfernt werden – bitte im Entra Admin Center löschen."
    fi
  done <<<"$ENTRA_OLD_KEYS"
}

# Entfernt die Ressourcengruppe und die zugehörige App-Registrierung: destroy_deployment <was verloren geht>
destroy_deployment() {
  step "Bereitstellung entfernen"
  info "Abonnement:       $SUBSCRIPTION_NAME"
  info "Ressourcengruppe: $RG – wird mit ALLEN Daten gelöscht ($1)."
  if ! exists az group show -n "$RG"; then
    info "Die Ressourcengruppe ist nicht vorhanden – nichts zu tun."
    return 0
  fi
  # Jede Variante entfernt nur ihre eigene Bereitstellung.
  local variant
  variant="$(group_variant)"
  if [[ -n "$variant" && "$variant" != "$VARIANT" && "${SD_FORCE_DESTROY:-0}" != "1" ]]; then
    die "In der Ressourcengruppe $RG liegt eine Bereitstellung der Variante „$variant“. Bitte mit dem dazugehörigen Skript entfernen (oder bewusst: SD_FORCE_DESTROY=1)."
  fi
  # Nur Gruppen löschen, die dieses Skript angelegt hat – eine bereits vorhandene Gruppe kann Fremdes enthalten.
  if [[ "$(group_tag "$TAG_MANAGED")" != "true" && "${SD_FORCE_DESTROY:-0}" != "1" ]]; then
    die "Die Ressourcengruppe $RG wurde nicht von diesem Skript angelegt und könnte weitere Ressourcen enthalten. Zum Löschen trotzdem: SD_FORCE_DESTROY=1 setzen."
  fi
  if [[ "$ASSUME_YES" != "1" ]]; then
    local typed
    read -r -p "  Zum Bestätigen den Namen der Ressourcengruppe eingeben: " typed
    [[ "$typed" == "$RG" ]] || die "Abgebrochen – es wurde nichts gelöscht."
  fi
  local entra_app deploy_app deploy_role portal_app app
  entra_app="$(group_tag "$TAG_ENTRA_APP")"
  portal_app="$(group_tag "$TAG_PORTAL_APP")"
  [[ -z "$portal_app" ]] || info "App-Registrierung des Kundenportals: $portal_app"
  deploy_app="$(group_tag "$TAG_DEPLOY_APP")"
  deploy_role="$(group_tag "$TAG_DEPLOY_ROLE")"
  [[ -z "$entra_app" ]] || info "Zugehörige App-Registrierung: $entra_app"
  [[ -z "$deploy_app" ]] || info "App-Registrierung für das automatische Ausrollen: $deploy_app"
  # Die Rolle für das Ausrollen ist nur in dieser Gruppe zuweisbar – nach dem Löschen der Gruppe ließe sie sich
  # nicht mehr entfernen. Deshalb vorher.
  [[ -z "$deploy_role" ]] || remove_deploy_role "$deploy_role" "$deploy_app"
  az group delete -n "$RG" --yes
  info "Ressourcengruppe gelöscht."
  if [[ "${SD_KEEP_ENTRA_APP:-0}" != "1" ]]; then
    for app in "$entra_app" "$deploy_app" "$portal_app"; do
      [[ -n "$app" ]] || continue
      if exists az ad app show --id "$app"; then
        az ad app delete --id "$app"
        info "App-Registrierung $app gelöscht."
      fi
    done
  fi
}

# Zuweisung und Rolle für das automatische Ausrollen entfernen: remove_deploy_role <rollen-id> [<app-id>]
remove_deploy_role() {
  local scope="/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}" sp_id=""
  if [[ -n "${2:-}" ]]; then
    sp_id="$(az ad sp show --id "$2" --query id -o tsv 2>/dev/null || true)"
  fi
  if [[ -n "$sp_id" ]]; then
    az role assignment delete --assignee "$sp_id" --role "$1" --scope "$scope" -o none 2>/dev/null || true
  fi
  if az role definition delete --name "$1" --scope "$scope" -o none 2>/dev/null; then
    info "Rolle für das automatische Ausrollen gelöscht."
  else
    warn "Die Rolle für das automatische Ausrollen ($1) konnte nicht gelöscht werden. Bitte im Portal entfernen: Abonnement → Zugriffssteuerung (IAM) → Rollen."
  fi
}
