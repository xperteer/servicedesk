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
VARIANT="container-apps"
# Gemeinsame Funktionen (Meldungen, Einstellungen, Ressourcengruppe, App-Registrierung).
# shellcheck source=infra/azure/lib/common.sh
. "$REPO_ROOT/infra/azure/lib/common.sh"

# Wert als YAML-Zeichenkette in einfachen Anführungszeichen (Hochkommas werden verdoppelt).
ystr() {
  local q="'"
  printf "'%s'" "${1//$q/$q$q}"
}

# ───────────────────────────── Einstellungen ─────────────────────────────

init_settings() {
  init_common_settings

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

  # Interne Zustände – bewusst hier belegt, damit gleichnamige Variablen aus der aufrufenden Shell
  # (etwa DATABASE_URL aus einer .env) niemals übernommen werden.
  DB_URL=""
  PG_PASSWORD=""
  PG_PASSWORD_PENDING=0
  ROTATION_PENDING=0
  IMAGE=""
  IMAGE_TAG=""
  ENV_ID=""
  ACR_PASSWORD=""
  REDIS_PASSWORD=""
  REDIS_URL=""

  [[ "$PG_SSLMODE" == "require" || "$PG_SSLMODE" == "no-verify" ]] || die "SD_PG_SSLMODE muss „require“ oder „no-verify“ sein."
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
  load_account
  local suffix="$NAME_SUFFIX"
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

# ───────────────────────────── Einzelschritte ─────────────────────────────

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
  # pgvector (KI-Suchindex, Phase 3): Azure lässt nur ausdrücklich zugelassene Erweiterungen zu. Danach legt die
  # Migration sie mit dem Administrator der Datenbank an (CREATE EXTENSION IF NOT EXISTS vector). Wiederholbar.
  az postgres flexible-server parameter set -g "$RG" -s "$PG_NAME" --name azure.extensions --value VECTOR -o none
}

set_pending_database_password() {
  [[ "$PG_PASSWORD_PENDING" == "1" ]] || return 0
  step "Datenbankkennwort erneuern"
  PG_PASSWORD="$(random_secret)"
  ROTATION_PENDING=1
  az postgres flexible-server update -g "$RG" -n "$PG_NAME" --admin-password "$PG_PASSWORD" -o none
  DB_URL="$(database_url "$PG_PASSWORD")"
}

# Anmeldung: App-Registrierung sicherstellen (gemeinsame Funktion) und den Clientschlüssel klären.
ensure_entra_app() {
  ensure_entra_registration
  [[ "$ENTRA_EXTERNAL" == "1" ]] && return 0

  # Vorhandenen Schlüssel nur weiterverwenden, wenn die laufende App zu genau dieser Registrierung gehört.
  if [[ "$ROTATE_SECRETS" != "1" && "$ENTRA_APP_CREATED" == "0" ]]; then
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
  new_entra_client_secret
}

# E-Mail-Anbindung mit eigener App-Registrierung für das Postfach (SD_MAIL_GRAPH_CLIENT_ID): Clientschlüssel klären,
# bevor irgendetwas angelegt wird. Ohne Angabe gilt der bereits ausgerollte Schlüssel weiter – sofern die laufende
# App zu genau dieser Registrierung gehört. Erzeugen lässt er sich hier nicht: Diese Registrierung verwaltet das
# Skript nicht (deshalb erneuert auch SD_ROTATE_SECRETS ihn nicht).
resolve_mail_client_secret() {
  [[ -n "$MAIL_GRAPH_CLIENT_ID" && -z "$MAIL_GRAPH_CLIENT_SECRET" ]] || return 0
  local deployed_client
  deployed_client="$(az containerapp show -g "$RG" -n "$APP_NAME" \
    --query "properties.template.containers[0].env[?name=='MAIL_GRAPH_CLIENT_ID'].value | [0]" -o tsv 2>/dev/null || true)"
  if [[ "$deployed_client" == "$MAIL_GRAPH_CLIENT_ID" ]]; then
    MAIL_GRAPH_CLIENT_SECRET="$(existing_secret "$APP_NAME" mail-graph-client-secret)"
  fi
  [[ -n "$MAIL_GRAPH_CLIENT_SECRET" ]] ||
    die "Für die App-Registrierung des Postfachs (SD_MAIL_GRAPH_CLIENT_ID) fehlt der Clientschlüssel: Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen. Ohne die Angabe bleibt nur ein Schlüssel erhalten, der für dieselbe Registrierung bereits ausgerollt ist."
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
YAML
  # Nur bei eigener App-Registrierung für das Postfach; sonst gilt der Clientschlüssel der Anmeldung.
  if [[ -n "$MAIL_GRAPH_CLIENT_SECRET" ]]; then
    cat <<YAML
      - name: mail-graph-client-secret
        value: $(ystr "$MAIL_GRAPH_CLIENT_SECRET")
YAML
  fi
  cat <<YAML
    registries:
      - server: $(ystr "$ACR_SERVER")
        username: $(ystr "$ACR_NAME")
        passwordSecretRef: registry-password
YAML
}

shared_env_yaml() {
  cat <<YAML
          - name: SD_CONFIG_REV
            value: $(ystr "$(config_revision "$DB_URL" "$REDIS_URL" "$ENTRA_CLIENT_SECRET" "$ACR_PASSWORD" "$MAIL_GRAPH_CLIENT_SECRET")")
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
  # E-Mail-Anbindung: nur mit Postfach. Ohne diese Variablen ist sie in Web-App und Worker ausgeschaltet.
  [[ -n "$MAIL_MAILBOX" ]] || return 0
  cat <<YAML
          - name: MAIL_MAILBOX
            value: $(ystr "$MAIL_MAILBOX")
          - name: MAIL_TICKET_TAG
            value: $(ystr "$MAIL_TICKET_TAG")
          - name: MAIL_SYNC_INTERVAL_SECONDS
            value: $(ystr "$MAIL_SYNC_INTERVAL_SECONDS")
          - name: MAIL_MAX_ATTACHMENTS_MB
            value: $(ystr "$MAIL_MAX_ATTACHMENTS_MB")
YAML
  if [[ -n "$MAIL_GRAPH_TENANT_ID" ]]; then
    cat <<YAML
          - name: MAIL_GRAPH_TENANT_ID
            value: $(ystr "$MAIL_GRAPH_TENANT_ID")
YAML
  fi
  if [[ -n "$MAIL_GRAPH_CLIENT_ID" ]]; then
    cat <<YAML
          - name: MAIL_GRAPH_CLIENT_ID
            value: $(ystr "$MAIL_GRAPH_CLIENT_ID")
          - name: MAIL_GRAPH_CLIENT_SECRET
            secretRef: mail-graph-client-secret
YAML
  fi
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
  info "E-Mail-Postfach:      $(mail_summary)"
  info ""
  info "Kostenpflichtig angelegt werden: PostgreSQL Flexible Server ($PG_SKU, ${PG_STORAGE_GB} GB),"
  info "drei Container Apps (Web, Worker, Redis), Container Registry (Basic), Speicherkonto,"
  info "Log-Analytics-Arbeitsbereich. Preise: Azure-Preisrechner."
  resolve_mail_client_secret # früh: Fehlt der Schlüssel, ist in Azure noch nichts angelegt oder verändert
  confirm "Jetzt bereitstellen?" || die "Abgebrochen – es wurde nichts verändert."

  register_providers Microsoft.App Microsoft.ContainerService Microsoft.OperationalInsights Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.Storage Microsoft.Network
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
  report_mail_setup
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
  # Maßgeblich ist, was ausgerollt ist – nicht die Einstellungen dieses Aufrufs.
  local mailbox
  mailbox="$(az containerapp show -g "$RG" -n "$APP_NAME" \
    --query "properties.template.containers[0].env[?name=='MAIL_MAILBOX'].value | [0]" -o tsv 2>/dev/null || true)"
  [[ "$mailbox" == "None" || "$mailbox" == "null" ]] && mailbox=""
  info "E-Mail:  ${mailbox:-ausgeschaltet (kein Postfach eingerichtet)}"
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
  destroy_deployment "Datenbank, Anhänge, Sicherungen"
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
