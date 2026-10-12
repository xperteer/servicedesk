#!/usr/bin/env bash
#
# xperteer ServiceDesk – Bereitstellung in Azure mit der Azure CLI
#
#   Container Apps (Web, Worker, Redis) · PostgreSQL Flexible Server im privaten Netz ·
#   Azure Files für Anhänge · Container Registry · App-Registrierung in Microsoft Entra ID
#
# Aufruf (aus dem Repository, z. B. in der Azure Cloud Shell):
#
#   infra/azure/servicedesk-azure.sh deploy     Umgebung anlegen bzw. vervollständigen und Anwendung ausrollen
#   infra/azure/servicedesk-azure.sh update     Neue Version bauen und ausrollen (Konfiguration bleibt unverändert)
#   infra/azure/servicedesk-azure.sh status     Adresse, Zustand und Revisionen anzeigen
#   infra/azure/servicedesk-azure.sh logs app   Logs anzeigen (app | worker | redis)
#   infra/azure/servicedesk-azure.sh destroy    Alles wieder entfernen
#
# Einstellungen: Umgebungsvariablen SD_… oder dauerhaft in infra/azure/settings.env – siehe docs/AZURE.md.
#
# Das Skript ist wiederholbar: Vorhandene Ressourcen werden erkannt und nicht neu angelegt. Bricht ein
# Lauf ab (auch durch das Zeitlimit der Cloud Shell), setzt ein erneuter Aufruf dort fort.

# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Erweiterungen der Azure CLI bei Bedarf ohne Rückfrage nachladen (gilt nur für diesen Lauf).
export AZURE_EXTENSION_USE_DYNAMIC_INSTALL=yes_without_prompt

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

# Wert als YAML-Zeichenkette in einfachen Anführungszeichen (Hochkommas werden verdoppelt).
ystr() {
  local q="'"
  printf "'%s'" "${1//$q/$q$q}"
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

init_settings() {
  load_settings_file

  LOCATION="${SD_LOCATION:-germanywestcentral}" # EU-Region (Frankfurt)
  RG="${SD_RESOURCE_GROUP:-rg-servicedesk}"
  PREFIX="${SD_PREFIX:-sd}"
  # Der Anzeigename muss im Mandanten eindeutig sein (siehe ensure_entra_app); weitere Umgebungen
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

  PG_TIER="${SD_PG_TIER:-Burstable}"
  PG_SKU="${SD_PG_SKU:-Standard_B1ms}"
  PG_STORAGE_GB="${SD_PG_STORAGE_GB:-32}"
  PG_VERSION="${SD_PG_VERSION:-16}"
  PG_BACKUP_DAYS="${SD_PG_BACKUP_DAYS:-14}"
  PG_SSLMODE="${SD_PG_SSLMODE:-require}"
  PG_ADMIN_USER="servicedesk"
  PG_DATABASE="servicedesk"

  VNET_CIDR="10.40.0.0/16"
  SUBNET_APPS_CIDR="10.40.0.0/23" # Container Apps (delegiert)
  SUBNET_DB_CIDR="10.40.2.0/24"   # PostgreSQL (delegiert)

  SHARE_NAME="attachments"
  SHARE_QUOTA_GB="${SD_SHARE_QUOTA_GB:-100}"
  IMAGE_REPOSITORY="servicedesk"
  REDIS_IMAGE="${SD_REDIS_IMAGE:-docker.io/library/redis:7-alpine}"

  ROLLOUT_ATTEMPTS="${SD_ROLLOUT_ATTEMPTS:-60}"
  ROLLOUT_INTERVAL="${SD_ROLLOUT_INTERVAL:-10}"

  # Kennzeichnung an der Ressourcengruppe: von diesem Skript angelegt bzw. zugehörige App-Registrierung.
  TAG_MANAGED="servicedeskManaged"
  TAG_ENTRA_APP="servicedeskEntraAppId"

  # Interne Zustände – bewusst hier belegt, damit gleichnamige Variablen aus der aufrufenden Shell
  # (etwa DATABASE_URL aus einer .env) niemals übernommen werden.
  DB_URL=""
  PG_PASSWORD=""
  PG_PASSWORD_PENDING=0
  ROTATION_PENDING=0
  IMAGE=""
  IMAGE_TAG=""
  APP_FQDN=""
  ENV_ID=""
  ACR_PASSWORD=""
  REDIS_PASSWORD=""
  REDIS_URL=""
  ENTRA_CLIENT_ID=""
  ENTRA_CLIENT_SECRET=""
  ENTRA_OLD_KEYS=""
  ENTRA_SECRET_RENEWED=0
  WORKDIR=""

  [[ "$PREFIX" =~ ^[a-z][a-z0-9]{1,7}$ ]] || die "SD_PREFIX muss aus 2–8 Kleinbuchstaben/Ziffern bestehen und mit einem Buchstaben beginnen."
  [[ "$PG_SSLMODE" == "require" || "$PG_SSLMODE" == "no-verify" ]] || die "SD_PG_SSLMODE muss „require“ oder „no-verify“ sein."
  [[ "$ENTRA_APP_NAME" != *"'"* ]] || die "SD_ENTRA_APP_NAME darf kein Hochkomma enthalten."
}

on_exit() {
  local code=$?
  [[ -n "$WORKDIR" ]] && rm -rf "$WORKDIR"
  if [[ "$code" -ne 0 && "$ROTATION_PENDING" == "1" ]]; then
    warn "Zugangsdaten wurden erneuert, aber noch nicht vollständig ausgerollt."
    warn "Bitte erneut starten mit: SD_ROTATE_SECRETS=1 infra/azure/servicedesk-azure.sh deploy"
  fi
  exit "$code"
}

# ───────────────────────────── Konto und Namen ─────────────────────────────

load_context() {
  need az
  SUBSCRIPTION_ID="$(az account show --query id -o tsv 2>/dev/null)" || die "Nicht bei Azure angemeldet. Bitte zuerst „az login“ ausführen."
  SUBSCRIPTION_NAME="$(az account show --query name -o tsv)"
  TENANT_ID="$(az account show --query tenantId -o tsv)"

  # Global eindeutige Namen: stabiler Anhang aus Abonnement und Ressourcengruppe – ohne lokale Zustandsdatei.
  # Namen von Ressourcengruppen unterscheiden keine Groß-/Kleinschreibung.
  local suffix
  suffix="$(printf '%s/%s' "$SUBSCRIPTION_ID" "$RG" | tr '[:upper:]' '[:lower:]' | hash_hex | cut -c1-8)"
  ACR_NAME="${PREFIX}acr${suffix}"
  PG_NAME="${PREFIX}-pg-${suffix}"
  STORAGE_ACCOUNT="${PREFIX}files${suffix}"
  DNS_ZONE="${PREFIX}-${suffix}.private.postgres.database.azure.com"
  VNET_NAME="${PREFIX}-vnet"
  SUBNET_APPS="snet-apps"
  SUBNET_DB="snet-db"
  ENV_NAME="${PREFIX}-env"
  APP_NAME="${PREFIX}-app"
  WORKER_NAME="${PREFIX}-worker"
  REDIS_NAME="${PREFIX}-redis"
  ACR_SERVER="${ACR_NAME}.azurecr.io"
}

# Adresse der Web-App: eigene Domain (SD_APP_HOSTNAME), sonst die von Azure vergebene.
app_fqdn() {
  if [[ -n "${SD_APP_HOSTNAME:-}" ]]; then
    [[ "$SD_APP_HOSTNAME" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "SD_APP_HOSTNAME ist kein gültiger Hostname (ohne https:// und ohne Pfad)."
    printf '%s' "$SD_APP_HOSTNAME"
    return
  fi
  local domain
  domain="$(az containerapp env show -g "$RG" -n "$ENV_NAME" --query properties.defaultDomain -o tsv)"
  [[ -n "$domain" ]] || die "Die Adresse der Container-Apps-Umgebung konnte nicht ermittelt werden."
  printf '%s.%s' "$APP_NAME" "$domain"
}

# Vorhandenes Geheimnis einer Container App lesen: existing_secret <app> <name>. Leer, wenn App oder
# Geheimnis fehlen oder die CLI den Wert nicht im Klartext liefert – dann wird es neu erzeugt.
existing_secret() {
  local value
  value="$(az containerapp secret show -g "$RG" -n "$1" --secret-name "$2" --query value -o tsv 2>/dev/null || true)"
  if [[ "$value" =~ ^\*+$ || "$value" == "None" || "$value" == "null" ]]; then
    value=""
  fi
  printf '%s' "$value"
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

# ───────────────────────────── Einzelschritte ─────────────────────────────

register_providers() {
  step "Ressourcenanbieter registrieren"
  local ns state
  for ns in Microsoft.App Microsoft.ContainerService Microsoft.OperationalInsights Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.Storage Microsoft.Network; do
    state="$(az provider show --namespace "$ns" --query registrationState -o tsv 2>/dev/null || true)"
    if [[ "$state" == "Registered" ]]; then
      info "$ns: registriert"
    else
      info "$ns: wird registriert (kann einige Minuten dauern) …"
      az provider register --namespace "$ns" --wait -o none
    fi
  done
}

ensure_group() {
  step "Ressourcengruppe $RG"
  if exists az group show -n "$RG"; then
    info "vorhanden"
  else
    az group create -n "$RG" -l "$LOCATION" --tags "${TAG_MANAGED}=true" -o none
    info "angelegt in $LOCATION"
  fi
}

ensure_registry() {
  step "Container Registry $ACR_NAME"
  if exists az acr show -g "$RG" -n "$ACR_NAME"; then
    info "vorhanden"
  else
    az acr create -g "$RG" -n "$ACR_NAME" -l "$LOCATION" --sku Basic --admin-enabled true -o none
  fi
}

# Image: in Azure bauen – oder ein bereits in die Registry geschobenes Image verwenden (SD_IMAGE).
resolve_image() {
  if [[ -n "${SD_IMAGE:-}" ]]; then
    step "Image (vorgegeben)"
    [[ "$SD_IMAGE" == "${ACR_SERVER}/"*":"* ]] || die "SD_IMAGE muss in der Registry dieser Bereitstellung liegen: ${ACR_SERVER}/${IMAGE_REPOSITORY}:<tag>"
    IMAGE="$SD_IMAGE"
    IMAGE_TAG="${IMAGE##*:}"
    info "Image: $IMAGE"
    return
  fi
  step "Image bauen (in Azure, aus $REPO_ROOT)"
  [[ -f "$REPO_ROOT/Dockerfile" ]] || die "Im Verzeichnis $REPO_ROOT liegt kein Dockerfile. Bitte das Skript aus dem Repository heraus starten."
  local revision
  revision="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo lokal)"
  IMAGE_TAG="$(date -u +%Y%m%d-%H%M%S)-${revision}"
  IMAGE="${ACR_SERVER}/${IMAGE_REPOSITORY}:${IMAGE_TAG}"
  az acr build --registry "$ACR_NAME" --image "${IMAGE_REPOSITORY}:${IMAGE_TAG}" "$REPO_ROOT"
  info "Image: $IMAGE"
}

ensure_network() {
  step "Virtuelles Netz"
  if exists az network vnet show -g "$RG" -n "$VNET_NAME"; then
    info "$VNET_NAME: vorhanden"
  else
    az network vnet create -g "$RG" -n "$VNET_NAME" -l "$LOCATION" --address-prefixes "$VNET_CIDR" -o none
  fi
  if ! exists az network vnet subnet show -g "$RG" --vnet-name "$VNET_NAME" -n "$SUBNET_APPS"; then
    az network vnet subnet create -g "$RG" --vnet-name "$VNET_NAME" -n "$SUBNET_APPS" \
      --address-prefixes "$SUBNET_APPS_CIDR" --delegations Microsoft.App/environments -o none
  fi
  if ! exists az network vnet subnet show -g "$RG" --vnet-name "$VNET_NAME" -n "$SUBNET_DB"; then
    az network vnet subnet create -g "$RG" --vnet-name "$VNET_NAME" -n "$SUBNET_DB" \
      --address-prefixes "$SUBNET_DB_CIDR" --delegations Microsoft.DBforPostgreSQL/flexibleServers -o none
  fi
  # Private Namensauflösung für die Datenbank: nur innerhalb des virtuellen Netzes erreichbar.
  if ! exists az network private-dns zone show -g "$RG" -n "$DNS_ZONE"; then
    az network private-dns zone create -g "$RG" -n "$DNS_ZONE" -o none
  fi
  if ! exists az network private-dns link vnet show -g "$RG" -z "$DNS_ZONE" -n "${PREFIX}-dns-link"; then
    az network private-dns link vnet create -g "$RG" -z "$DNS_ZONE" -n "${PREFIX}-dns-link" \
      --virtual-network "$VNET_NAME" --registration-enabled false -o none
  fi
}

ensure_storage() {
  step "Dateiablage für Anhänge ($STORAGE_ACCOUNT)"
  if ! exists az storage account show -g "$RG" -n "$STORAGE_ACCOUNT"; then
    az storage account create -g "$RG" -n "$STORAGE_ACCOUNT" -l "$LOCATION" --sku Standard_LRS --kind StorageV2 \
      --min-tls-version TLS1_2 --https-only true --allow-blob-public-access false -o none
  fi
  if ! exists az storage share-rm show -g "$RG" --storage-account "$STORAGE_ACCOUNT" -n "$SHARE_NAME"; then
    az storage share-rm create -g "$RG" --storage-account "$STORAGE_ACCOUNT" -n "$SHARE_NAME" --quota "$SHARE_QUOTA_GB" -o none
  fi
}

ensure_environment() {
  step "Container-Apps-Umgebung $ENV_NAME"
  if exists az containerapp env show -g "$RG" -n "$ENV_NAME"; then
    info "vorhanden"
    wait_for_state "Die Container-Apps-Umgebung" Succeeded \
      az containerapp env show -g "$RG" -n "$ENV_NAME" --query properties.provisioningState -o tsv
  else
    local subnet_id
    subnet_id="$(az network vnet subnet show -g "$RG" --vnet-name "$VNET_NAME" -n "$SUBNET_APPS" --query id -o tsv)"
    info "wird angelegt (einige Minuten) …"
    az containerapp env create -g "$RG" -n "$ENV_NAME" -l "$LOCATION" \
      --infrastructure-subnet-resource-id "$subnet_id" --enable-workload-profiles true -o none
  fi
  local key
  key="$(az storage account keys list -g "$RG" -n "$STORAGE_ACCOUNT" --query "[0].value" -o tsv)"
  az containerapp env storage set -g "$RG" -n "$ENV_NAME" --storage-name "$SHARE_NAME" \
    --azure-file-account-name "$STORAGE_ACCOUNT" --azure-file-account-key "$key" \
    --azure-file-share-name "$SHARE_NAME" --access-mode ReadWrite -o none
  ENV_ID="$(az containerapp env show -g "$RG" -n "$ENV_NAME" --query id -o tsv)"
}

database_url() { # <kennwort>
  local host
  host="$(az postgres flexible-server show -g "$RG" -n "$PG_NAME" --query fullyQualifiedDomainName -o tsv)"
  [[ -n "$host" ]] || die "Der Name des Datenbankservers konnte nicht ermittelt werden."
  printf 'postgresql://%s:%s@%s:5432/%s?sslmode=%s' "$PG_ADMIN_USER" "$1" "$host" "$PG_DATABASE" "$PG_SSLMODE"
}

# Datenbank: Server im privaten Netz, kein öffentlicher Endpunkt, TLS wird vom Dienst erzwungen.
ensure_database() {
  step "PostgreSQL Flexible Server $PG_NAME"
  local reuse_url=""
  if [[ "$ROTATE_SECRETS" != "1" ]]; then
    reuse_url="$(existing_secret "$APP_NAME" database-url)"
    [[ "$reuse_url" == postgresql://* ]] || reuse_url=""
  fi

  if exists az postgres flexible-server show -g "$RG" -n "$PG_NAME"; then
    wait_for_state "Der Datenbankserver" Ready az postgres flexible-server show -g "$RG" -n "$PG_NAME" --query state -o tsv
    if [[ -n "$reuse_url" ]]; then
      info "vorhanden – Zugangsdaten bleiben unverändert"
      # Kennwort und Server bleiben; der TLS-Modus folgt der aktuellen Einstellung (SD_PG_SSLMODE).
      DB_URL="${reuse_url%%\?*}?sslmode=${PG_SSLMODE}"
    else
      # Das Kennwort wird erst unmittelbar vor dem Ausrollen der Web-App gewechselt
      # (set_pending_database_password), damit ein Abbruch davor die laufende Anwendung nicht aussperrt.
      info "vorhanden – Kennwort wird vor dem Ausrollen neu gesetzt"
      PG_PASSWORD_PENDING=1
    fi
  else
    info "wird angelegt (etwa 5–10 Minuten) …"
    PG_PASSWORD="$(random_secret)"
    az postgres flexible-server create -g "$RG" -n "$PG_NAME" -l "$LOCATION" \
      --tier "$PG_TIER" --sku-name "$PG_SKU" --storage-size "$PG_STORAGE_GB" --version "$PG_VERSION" \
      --admin-user "$PG_ADMIN_USER" --admin-password "$PG_PASSWORD" \
      --vnet "$VNET_NAME" --subnet "$SUBNET_DB" --private-dns-zone "$DNS_ZONE" \
      --backup-retention "$PG_BACKUP_DAYS" --yes -o none
    DB_URL="$(database_url "$PG_PASSWORD")"
  fi

  # Anlegen der Datenbank ist wiederholbar. Der Parameter für den Namen heißt je nach CLI-Version unterschiedlich.
  local err
  if ! err="$(az postgres flexible-server db create -g "$RG" -s "$PG_NAME" --name "$PG_DATABASE" -o none 2>&1)"; then
    if grep -qiE 'unrecognized arguments|--database-name|the following arguments are required' <<<"$err"; then
      az postgres flexible-server db create -g "$RG" -s "$PG_NAME" --database-name "$PG_DATABASE" -o none
    else
      die "Die Datenbank „$PG_DATABASE“ konnte nicht angelegt werden: $err"
    fi
  fi
}

set_pending_database_password() {
  [[ "$PG_PASSWORD_PENDING" == "1" ]] || return 0
  step "Datenbankkennwort erneuern"
  PG_PASSWORD="$(random_secret)"
  ROTATION_PENDING=1
  az postgres flexible-server update -g "$RG" -n "$PG_NAME" --admin-password "$PG_PASSWORD" -o none
  DB_URL="$(database_url "$PG_PASSWORD")"
}

# Anmeldung: eigene App-Registrierung je Bereitstellung, nur Konten des eigenen Mandanten. Die Zuordnung
# steht als Kennzeichnung an der Ressourcengruppe – nie wird eine Registrierung nur am Namen erkannt.
ensure_entra_app() {
  step "Anmeldung über Microsoft Entra ID"
  local redirect="https://${APP_FQDN}/api/auth/callback"

  if [[ -n "${SD_ENTRA_CLIENT_ID:-}" || -n "${SD_ENTRA_CLIENT_SECRET:-}" ]]; then
    [[ -n "${SD_ENTRA_CLIENT_ID:-}" && -n "${SD_ENTRA_CLIENT_SECRET:-}" ]] || die "SD_ENTRA_CLIENT_ID und SD_ENTRA_CLIENT_SECRET müssen gemeinsam gesetzt sein."
    ENTRA_CLIENT_ID="$SD_ENTRA_CLIENT_ID"
    ENTRA_CLIENT_SECRET="$SD_ENTRA_CLIENT_SECRET"
    info "Vorgegebene App-Registrierung $ENTRA_CLIENT_ID wird verwendet."
    warn "Dort muss diese Umleitungs-URI (Plattform „Web“) eingetragen sein: $redirect"
    return
  fi

  ENTRA_CLIENT_ID="$(group_tag "$TAG_ENTRA_APP")"
  if [[ -n "$ENTRA_CLIENT_ID" ]] && ! exists az ad app show --id "$ENTRA_CLIENT_ID"; then
    warn "Die vermerkte App-Registrierung $ENTRA_CLIENT_ID existiert nicht mehr – es wird eine neue angelegt."
    ENTRA_CLIENT_ID=""
  fi
  local created=0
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
    created=1
  else
    info "App-Registrierung vorhanden ($ENTRA_CLIENT_ID) – Umleitungs-URI wird abgeglichen"
    az ad app update --id "$ENTRA_CLIENT_ID" --web-redirect-uris "$redirect" -o none
  fi
  # Unternehmensanwendung (Dienstprinzipal) im Mandanten, damit sich Benutzer anmelden können.
  # Direkt nach dem Anlegen ist die Registrierung nicht sofort überall bekannt – daher mit Wiederholung.
  if ! exists az ad sp show --id "$ENTRA_CLIENT_ID"; then
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad sp create --id "$ENTRA_CLIENT_ID" -o none || die "Die Unternehmensanwendung zur App-Registrierung konnte nicht angelegt werden."
  fi

  # Vorhandenen Schlüssel nur weiterverwenden, wenn die laufende App zu genau dieser Registrierung gehört.
  if [[ "$ROTATE_SECRETS" != "1" && "$created" == "0" ]]; then
    local deployed_client
    deployed_client="$(az containerapp show -g "$RG" -n "$APP_NAME" \
      --query "properties.template.containers[0].env[?name=='ENTRA_CLIENT_ID'].value | [0]" -o tsv 2>/dev/null || true)"
    if [[ "$deployed_client" == "$ENTRA_CLIENT_ID" ]]; then
      ENTRA_CLIENT_SECRET="$(existing_secret "$APP_NAME" entra-client-secret)"
    fi
  fi
  if [[ -n "$ENTRA_CLIENT_SECRET" ]]; then
    info "Vorhandener Clientschlüssel bleibt unverändert"
    return
  fi

  info "Neuer geheimer Clientschlüssel (gültig 1 Jahr)"
  # Bisherige Schlüssel merken: Sie bleiben gültig, bis die neue Version läuft (--append), und werden
  # danach entfernt (remove_old_entra_keys) – erst das macht eine Erneuerung nach einem Verdacht wirksam.
  ENTRA_OLD_KEYS="$(az ad app credential list --id "$ENTRA_CLIENT_ID" --query "[].keyId" -o tsv 2>/dev/null || true)"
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

# Redis: nur Zeitplanung der Hintergrundjobs, keine fachlichen Daten. Innerhalb der Umgebung erreichbar,
# zusätzlich mit Kennwort. Geht der Inhalt verloren, legt der Worker die Zeitpläne selbst neu an.
# Maßgeblich ist das Kennwort, das Redis selbst verwendet.
resolve_redis_password() {
  REDIS_PASSWORD=""
  if [[ "$ROTATE_SECRETS" != "1" ]]; then
    REDIS_PASSWORD="$(existing_secret "$REDIS_NAME" redis-password)"
  fi
  [[ -n "$REDIS_PASSWORD" ]] || REDIS_PASSWORD="$(random_secret)"
  REDIS_URL="redis://:${REDIS_PASSWORD}@${REDIS_NAME}:6379"
}

# ───────────────────────────── Container Apps ─────────────────────────────

latest_revision() {
  az containerapp show -g "$RG" -n "$1" --query properties.latestRevisionName -o tsv 2>/dev/null || true
}

# Wartet, bis die neueste Revision einer App bereit ist: wait_for_rollout <app> <revision-vorher>
# Die alte Revision bedient Anfragen, bis die neue bereit ist – eine Health-Abfrage von außen würde
# deshalb nichts über die neue Version aussagen.
wait_for_rollout() {
  local name="$1" before="$2" latest="" ready attempt unchanged=0
  for attempt in $(seq 1 "$ROLLOUT_ATTEMPTS"); do
    latest="$(latest_revision "$name")"
    ready="$(az containerapp show -g "$RG" -n "$name" --query properties.latestReadyRevisionName -o tsv 2>/dev/null || true)"
    if [[ -n "$latest" && "$latest" == "$ready" ]]; then
      if [[ "$latest" != "$before" ]]; then
        info "Revision $latest ist bereit."
        return 0
      fi
      # Keine neue Revision: Die Definition hat sich nicht geändert. Kurz abwarten, ob doch noch eine entsteht.
      unchanged=$((unchanged + 1))
      if ((unchanged >= 3)); then
        info "Keine Änderung – Revision $latest läuft weiter."
        return 0
      fi
    fi
    sleep "$ROLLOUT_INTERVAL"
  done
  die "$name: Die neue Revision ${latest} wird nicht bereit (nach $attempt Abfragen). Logs ansehen: infra/azure/servicedesk-azure.sh logs ${name#"${PREFIX}"-}"
}

apply_app() { # <name> <yaml-datei>
  local before
  if exists az containerapp show -g "$RG" -n "$1"; then
    before="$(latest_revision "$1")"
    az containerapp update -g "$RG" -n "$1" --yaml "$2" -o none
  else
    before=""
    az containerapp create -g "$RG" -n "$1" --yaml "$2" -o none
  fi
  wait_for_rollout "$1" "$before"
}

# Health-Abfrage von außen – nur zur Information: Bei einer IP-Beschränkung antwortet die App hier mit 403.
report_public_health() {
  command -v curl >/dev/null 2>&1 || return 0
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://${APP_FQDN}/api/health" 2>/dev/null || true)"
  case "$code" in
    200) info "Health-Abfrage von außen: 200" ;;
    403) warn "Health-Abfrage von außen: 403 – vermutlich greift eine IP-Beschränkung. Die Revision selbst ist bereit." ;;
    "" | 000) warn "https://${APP_FQDN} ist von hier aus nicht erreichbar (DNS oder Netz). Die Revision selbst ist bereit." ;;
    *) warn "Health-Abfrage von außen: $code. Die Revision selbst ist bereit." ;;
  esac
}

# Kurze Prüfsumme über Geheimnisse. Sie steht als Umgebungsvariable in der Definition: Ändert sich ein
# Geheimnis, entsteht eine neue Revision – sonst liefen die Container mit den alten Werten weiter.
config_revision() {
  printf '%s' "$*" | hash_hex | cut -c1-16
}

write_redis_yaml() {
  cat >"$1" <<YAML
properties:
  environmentId: $(ystr "$ENV_ID")
  configuration:
    activeRevisionsMode: Single
    secrets:
      - name: redis-password
        value: $(ystr "$REDIS_PASSWORD")
    ingress:
      external: false
      transport: tcp
      targetPort: 6379
      exposedPort: 6379
  template:
    containers:
      - name: redis
        image: $(ystr "$REDIS_IMAGE")
        command: ['sh', '-c']
        args: ['exec redis-server --requirepass "\$REDIS_PASSWORD" --save "" --appendonly no --maxmemory 256mb --maxmemory-policy noeviction']
        env:
          - name: REDIS_PASSWORD
            secretRef: redis-password
          - name: SD_CONFIG_REV
            value: $(ystr "$(config_revision "$REDIS_PASSWORD")")
        resources:
          cpu: 0.25
          memory: 0.5Gi
        probes:
          - type: Readiness
            tcpSocket:
              port: 6379
            periodSeconds: 10
            failureThreshold: 3
          - type: Liveness
            tcpSocket:
              port: 6379
            periodSeconds: 30
            failureThreshold: 3
    scale:
      minReplicas: 1
      maxReplicas: 1
YAML
}

# Gemeinsame Konfiguration von Web-App und Worker (entspricht docker-compose.yml).
shared_config_yaml() {
  cat <<YAML
  configuration:
    activeRevisionsMode: Single
    secrets:
      - name: registry-password
        value: $(ystr "$ACR_PASSWORD")
      - name: database-url
        value: $(ystr "$DB_URL")
      - name: redis-url
        value: $(ystr "$REDIS_URL")
      - name: entra-client-secret
        value: $(ystr "$ENTRA_CLIENT_SECRET")
    registries:
      - server: $(ystr "$ACR_SERVER")
        username: $(ystr "$ACR_NAME")
        passwordSecretRef: registry-password
YAML
}

shared_env_yaml() {
  cat <<YAML
          - name: SD_CONFIG_REV
            value: $(ystr "$(config_revision "$DB_URL" "$REDIS_URL" "$ENTRA_CLIENT_SECRET" "$ACR_PASSWORD")")
          - name: APP_ENV
            value: 'production'
          - name: AUTH_DEV_LOGIN
            value: 'false'
          - name: APP_URL
            value: $(ystr "https://${APP_FQDN}")
          - name: LOG_LEVEL
            value: $(ystr "${SD_LOG_LEVEL:-info}")
          - name: DATABASE_URL
            secretRef: database-url
          - name: REDIS_URL
            secretRef: redis-url
          - name: STORAGE_DIR
            value: '/data/storage'
          - name: MAX_UPLOAD_MB
            value: $(ystr "${SD_MAX_UPLOAD_MB:-25}")
          - name: SESSION_TTL_HOURS
            value: $(ystr "${SD_SESSION_TTL_HOURS:-12}")
          - name: SESSION_MAX_HOURS
            value: $(ystr "${SD_SESSION_MAX_HOURS:-168}")
          - name: AUTO_CLOSE_SOLVED_AFTER_DAYS
            value: $(ystr "${SD_AUTO_CLOSE_SOLVED_AFTER_DAYS:-14}")
          - name: ENTRA_TENANT_ID
            value: $(ystr "$TENANT_ID")
          - name: ENTRA_CLIENT_ID
            value: $(ystr "$ENTRA_CLIENT_ID")
          - name: ENTRA_CLIENT_SECRET
            secretRef: entra-client-secret
          - name: ENTRA_AUTO_PROVISION
            value: $(ystr "$AUTO_PROVISION")
          - name: INITIAL_ADMIN_EMAILS
            value: $(ystr "$ADMIN_EMAILS")
YAML
}

# Web-App: wendet beim Start zuerst die Datenbankmigrationen an (wie der Dienst „migrate“ in docker-compose.yml).
# Startprobe: bis zu 5 Minuten für Migration und Start (Grenzen des Dienstes: höchstens 10 Fehlversuche).
write_app_yaml() {
  {
    cat <<YAML
properties:
  environmentId: $(ystr "$ENV_ID")
YAML
    shared_config_yaml
    cat <<YAML
    ingress:
      external: true
      targetPort: 3000
      transport: auto
      allowInsecure: false
  template:
    containers:
      - name: app
        image: $(ystr "$IMAGE")
        command: ['sh', '-c']
        args: ['npx prisma migrate deploy && node --import tsx prisma/seed.ts && exec npx next start -H 0.0.0.0 -p 3000']
        env:
YAML
    shared_env_yaml
    cat <<YAML
        resources:
          cpu: 0.5
          memory: 1Gi
        probes:
          - type: Startup
            httpGet:
              path: /api/health
              port: 3000
            periodSeconds: 30
            timeoutSeconds: 5
            failureThreshold: 10
          - type: Readiness
            httpGet:
              path: /api/health
              port: 3000
            periodSeconds: 10
            timeoutSeconds: 5
            failureThreshold: 3
          - type: Liveness
            tcpSocket:
              port: 3000
            periodSeconds: 30
            failureThreshold: 3
        volumeMounts:
          - volumeName: attachments
            mountPath: /data/storage
    scale:
      minReplicas: 1
      maxReplicas: 1
    volumes:
      - name: attachments
        storageType: AzureFile
        storageName: $(ystr "$SHARE_NAME")
YAML
  } >"$1"
}

write_worker_yaml() {
  {
    cat <<YAML
properties:
  environmentId: $(ystr "$ENV_ID")
YAML
    shared_config_yaml
    cat <<YAML
  template:
    containers:
      - name: worker
        image: $(ystr "$IMAGE")
        command: ['node', '--import', 'tsx', 'src/worker/main.ts']
        env:
          - name: SD_SERVICE_NAME
            value: 'worker'
YAML
    shared_env_yaml
    cat <<YAML
        resources:
          cpu: 0.25
          memory: 0.5Gi
        volumeMounts:
          - volumeName: attachments
            mountPath: /data/storage
    scale:
      minReplicas: 1
      maxReplicas: 1
    volumes:
      - name: attachments
        storageType: AzureFile
        storageName: $(ystr "$SHARE_NAME")
YAML
  } >"$1"
}

deploy_apps() {
  # Geheimnisse landen nur kurz in Dateien, die niemand sonst lesen kann und am Ende gelöscht werden.
  umask 077
  WORKDIR="$(mktemp -d)"
  if [[ "$ROTATE_SECRETS" == "1" ]]; then
    ROTATION_PENDING=1
  fi

  ACR_PASSWORD="$(az acr credential show -n "$ACR_NAME" --query "passwords[0].value" -o tsv)"
  [[ -n "$ACR_PASSWORD" ]] || die "Die Zugangsdaten der Container Registry konnten nicht gelesen werden."

  step "Redis ($REDIS_NAME)"
  write_redis_yaml "$WORKDIR/redis.yaml"
  apply_app "$REDIS_NAME" "$WORKDIR/redis.yaml"

  # Erst jetzt, unmittelbar vor der Web-App: So ist die Spanne, in der Server und Anwendung
  # verschiedene Kennwörter kennen, so kurz wie möglich.
  set_pending_database_password

  step "Web-Anwendung ($APP_NAME)"
  info "Beim Start laufen zuerst die Datenbankmigrationen …"
  write_app_yaml "$WORKDIR/app.yaml"
  apply_app "$APP_NAME" "$WORKDIR/app.yaml"
  report_public_health

  step "Worker ($WORKER_NAME)"
  write_worker_yaml "$WORKDIR/worker.yaml"
  apply_app "$WORKER_NAME" "$WORKDIR/worker.yaml"

  ROTATION_PENDING=0
}

# ───────────────────────────── Befehle ─────────────────────────────

cmd_deploy() {
  load_context
  resolve_admins
  step "Bereitstellung des xperteer ServiceDesk in Azure"
  info "Abonnement:           $SUBSCRIPTION_NAME ($SUBSCRIPTION_ID)"
  info "Mandant:              $TENANT_ID"
  info "Region:               $LOCATION"
  info "Ressourcengruppe:     $RG"
  info "Erster Administrator: $ADMIN_EMAILS"
  info ""
  info "Kostenpflichtig angelegt werden: PostgreSQL Flexible Server ($PG_SKU, ${PG_STORAGE_GB} GB),"
  info "drei Container Apps (Web, Worker, Redis), Container Registry (Basic), Speicherkonto,"
  info "Log-Analytics-Arbeitsbereich. Preise: Azure-Preisrechner."
  confirm "Jetzt bereitstellen?" || die "Abgebrochen – es wurde nichts verändert."

  register_providers
  ensure_group
  ensure_registry
  resolve_image # früh: Schlägt der Build fehl, sind Datenbank und Umgebung noch nicht angelegt
  ensure_network
  ensure_storage
  ensure_environment
  APP_FQDN="$(app_fqdn)"
  ensure_database
  ensure_entra_app
  resolve_redis_password
  deploy_apps
  remove_old_entra_keys

  step "Fertig"
  info "Adresse:               https://${APP_FQDN}"
  info "Erster Administrator:  ${ADMIN_EMAILS}"
  info "Anmeldung:             mit dem Microsoft-Konto dieses Mandanten"
  info ""
  info "Neue Version ausrollen: infra/azure/servicedesk-azure.sh update"
  info "Zustand prüfen:         infra/azure/servicedesk-azure.sh status"
}

cmd_update() {
  load_context
  exists az containerapp show -g "$RG" -n "$APP_NAME" || die "Die Anwendung ist in $RG noch nicht bereitgestellt. Bitte zuerst „deploy“ ausführen."
  exists az containerapp show -g "$RG" -n "$WORKER_NAME" || die "Der Worker fehlt in $RG – die Bereitstellung ist unvollständig. Bitte „deploy“ ausführen."
  resolve_image
  APP_FQDN="$(app_fqdn)"
  local before

  step "Web-Anwendung aktualisieren"
  info "Beim Start laufen zuerst die Datenbankmigrationen …"
  before="$(latest_revision "$APP_NAME")"
  az containerapp update -g "$RG" -n "$APP_NAME" --image "$IMAGE" -o none
  wait_for_rollout "$APP_NAME" "$before"
  report_public_health

  step "Worker aktualisieren"
  before="$(latest_revision "$WORKER_NAME")"
  az containerapp update -g "$RG" -n "$WORKER_NAME" --image "$IMAGE" -o none
  wait_for_rollout "$WORKER_NAME" "$before"

  step "Fertig"
  info "https://${APP_FQDN} läuft mit $IMAGE_TAG"
}

cmd_status() {
  load_context
  exists az containerapp show -g "$RG" -n "$APP_NAME" || die "In der Ressourcengruppe $RG ist keine Bereitstellung vorhanden."
  APP_FQDN="$(app_fqdn)"
  step "xperteer ServiceDesk in $RG"
  info "Adresse: https://${APP_FQDN}"
  report_public_health
  local name
  for name in "$APP_NAME" "$WORKER_NAME" "$REDIS_NAME"; do
    step "$name"
    az containerapp revision list -g "$RG" -n "$name" \
      --query "[].{Revision:name, Aktiv:properties.active, Zustand:properties.healthState, Replikate:properties.replicas, Erstellt:properties.createdTime}" -o table || true
  done
}

cmd_logs() {
  load_context
  local target
  case "${1:-app}" in
    app) target="$APP_NAME" ;;
    worker) target="$WORKER_NAME" ;;
    redis) target="$REDIS_NAME" ;;
    *) die "Unbekanntes Ziel „$1“. Möglich: app, worker, redis." ;;
  esac
  az containerapp logs show -g "$RG" -n "$target" --tail "${SD_LOG_TAIL:-200}" --follow
}

cmd_destroy() {
  load_context
  step "Bereitstellung entfernen"
  info "Abonnement:       $SUBSCRIPTION_NAME"
  info "Ressourcengruppe: $RG – wird mit ALLEN Daten gelöscht (Datenbank, Anhänge, Sicherungen)."
  if ! exists az group show -n "$RG"; then
    info "Die Ressourcengruppe ist nicht vorhanden – nichts zu tun."
    return 0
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
  local entra_app
  entra_app="$(group_tag "$TAG_ENTRA_APP")"
  [[ -z "$entra_app" ]] || info "Zugehörige App-Registrierung: $entra_app"
  az group delete -n "$RG" --yes
  info "Ressourcengruppe gelöscht."
  if [[ -n "$entra_app" && "${SD_KEEP_ENTRA_APP:-0}" != "1" ]]; then
    if exists az ad app show --id "$entra_app"; then
      az ad app delete --id "$entra_app"
      info "App-Registrierung $entra_app gelöscht."
    fi
  fi
}

usage() {
  cat <<'TEXT'
xperteer ServiceDesk – Bereitstellung in Azure

  servicedesk-azure.sh deploy            Umgebung anlegen bzw. vervollständigen und Anwendung ausrollen
  servicedesk-azure.sh update            Neue Version bauen und ausrollen
  servicedesk-azure.sh status            Adresse, Zustand und Revisionen anzeigen
  servicedesk-azure.sh logs [app|worker|redis]
  servicedesk-azure.sh destroy           Alles wieder entfernen

Einstellungen und Hintergründe: docs/AZURE.md
TEXT
}

main() {
  local command="${1:-}"
  shift || true
  case "$command" in
    "" | -h | --help | help)
      usage
      return 0
      ;;
    deploy | update | status | logs | destroy) ;;
    *) die "Unbekannter Befehl „$command“. Hilfe: $0 --help" ;;
  esac
  init_settings
  trap on_exit EXIT
  "cmd_${command}" "$@"
}

main "$@"
