#!/usr/bin/env bash
#
# xperteer ServiceDesk – Bereitstellung in Azure auf einem kleinen Host ohne Docker (Azure CLI)
#
#   Eine virtuelle Maschine (Ubuntu 24.04) mit Web-Anwendung, Worker, PostgreSQL, Redis und Caddy (TLS) ·
#   Speicherkonto für die nächtliche Sicherung · App-Registrierung in Microsoft Entra ID
#
# Aufruf (aus dem Repository, z. B. in der Azure Cloud Shell):
#
#   infra/azure/servicedesk-vm.sh deploy          Host anlegen bzw. vervollständigen, Anwendung einrichten, Einstellungen anwenden
#   infra/azure/servicedesk-vm.sh update          Neue Version einspielen (Einstellungen des Hosts bleiben unverändert)
#   infra/azure/servicedesk-vm.sh status          Adresse und Zustand anzeigen
#   infra/azure/servicedesk-vm.sh logs web        Letzte Protokollzeilen (web | worker | caddy | backup | install)
#   infra/azure/servicedesk-vm.sh backup          Sicherung jetzt ausführen
#   infra/azure/servicedesk-vm.sh backups         Vorhandene Sicherungen auflisten
#   infra/azure/servicedesk-vm.sh restore [zeit]  Sicherung zurückspielen (ohne Angabe: die jüngste)
#   infra/azure/servicedesk-vm.sh run '<befehl>'  Befehl als root auf dem Host ausführen (Wartung ohne SSH)
#   infra/azure/servicedesk-vm.sh github-setup    Automatisches Ausrollen aus GitHub einrichten (einmalig)
#   infra/azure/servicedesk-vm.sh destroy         Alles wieder entfernen
#
# Einstellungen: Umgebungsvariablen SD_… oder dauerhaft in infra/azure/settings.env – siehe docs/AZURE-VM.md.
#
# Das Skript ist wiederholbar: Vorhandene Ressourcen werden erkannt und nicht neu angelegt. Auf dem Host
# arbeitet infra/host/install.sh; SSH wird nicht gebraucht und ist von außen nicht erreichbar.

# Typografische Anführungszeichen in Meldungen sind Absicht.
# shellcheck disable=SC1111

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VARIANT="vm"
# Gemeinsame Funktionen (Meldungen, Einstellungen, Ressourcengruppe, App-Registrierung).
# shellcheck source=infra/azure/lib/common.sh
. "$REPO_ROOT/infra/azure/lib/common.sh"

# ───────────────────────────── Einstellungen ─────────────────────────────

init_settings() {
  init_common_settings
  init_portal_settings

  VM_SIZE="${SD_VM_SIZE:-Standard_B2ls_v2}" # 2 vCPU, 4 GB RAM
  VM_DISK_GB="${SD_VM_DISK_GB:-64}"
  VM_DISK_SKU="${SD_VM_DISK_SKU:-StandardSSD_LRS}"
  # Größen mit ARM-Prozessor erkennt man in Azure am „p“ hinter der Kernzahl (Standard_D2pls_v6);
  # sie starten nur mit dem ARM-Abbild von Ubuntu.
  local default_image="Canonical:ubuntu-24_04-lts:server:latest"
  if [[ "$VM_SIZE" =~ ^Standard_[A-Z]+[0-9]+[a-z]*p[a-z]*(_v[0-9]+)?$ ]]; then
    default_image="Canonical:ubuntu-24_04-lts:server-arm64:latest"
  fi
  VM_IMAGE="${SD_VM_IMAGE:-$default_image}"
  VM_ADMIN_USER="azureuser"
  SSH_SOURCE="${SD_SSH_SOURCE:-}"           # leer: SSH ist von außen gesperrt
  ALLOWED_SOURCES="${SD_ALLOWED_SOURCES:-}" # leer: die Anwendung ist aus dem ganzen Internet erreichbar (mit Anmeldung)
  BACKUP_RETENTION_DAYS="${SD_BACKUP_RETENTION_DAYS:-30}"
  BACKUP_SKU="${SD_BACKUP_REDUNDANCY:-Standard_LRS}"
  BACKUP_POLICY="servicedesk-host"
  # „internal“ (Zertifikat einer eigenen Zertifizierungsstelle des Hosts) ist nur für Tests ohne öffentliches DNS gedacht.
  TLS_MODE="${SD_TLS_MODE:-auto}"

  # Interne Zustände (siehe init_common_settings).
  VM_CREATED=0
  STORAGE_KEY=""
  BLOB_ENDPOINT=""
  AZURE_FQDN=""
  PUBLIC_IP=""
  RUN_ID=""
  UPLOADED=0
  HOST_OUTPUT=""
  HOST_RC=0
  HOST_EXIT=""
  INSTALL_RESULT=""

  if ! [[ "$VM_DISK_GB" =~ ^[1-9][0-9]{1,3}$ ]] || ((VM_DISK_GB < 30 || VM_DISK_GB > 1024)); then
    die "SD_VM_DISK_GB muss eine Zahl von 30 bis 1024 sein."
  fi
  [[ "$BACKUP_RETENTION_DAYS" =~ ^[1-9][0-9]{0,3}$ ]] || die "SD_BACKUP_RETENTION_DAYS muss eine Zahl von 1 bis 9999 sein."
  [[ "$TLS_MODE" == "auto" || "$TLS_MODE" == "internal" ]] || die "SD_TLS_MODE muss „auto“ oder „internal“ sein."
  # Der Host hat nur eine IPv4-Adresse – entsprechend sind hier IPv4-Adressen und -Netze anzugeben.
  local ipv4='([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?'
  [[ -z "$SSH_SOURCE" || "$SSH_SOURCE" =~ ^${ipv4}$ ]] || die "SD_SSH_SOURCE muss eine IPv4-Adresse oder ein IPv4-Netz sein (z. B. 203.0.113.7 oder 203.0.113.0/24)."
  [[ -z "$ALLOWED_SOURCES" || "$ALLOWED_SOURCES" =~ ^${ipv4}(,${ipv4})*$ ]] || die "SD_ALLOWED_SOURCES muss eine kommagetrennte Liste von IPv4-Adressen oder -Netzen sein (z. B. 203.0.113.7,198.51.100.0/24)."
  # Einstellungen der Anwendung vorab prüfen – mit denselben Grenzen wie infra/host/install.sh.
  check_setting SD_MAX_UPLOAD_MB 1 200
  check_setting SD_SESSION_TTL_HOURS 1 720
  check_setting SD_SESSION_MAX_HOURS 1 2160
  check_setting SD_AUTO_CLOSE_SOLVED_AFTER_DAYS 0 365
  [[ -z "${SD_LOG_LEVEL:-}" || "$SD_LOG_LEVEL" =~ ^(fatal|error|warn|info|debug|trace|silent)$ ]] || die "SD_LOG_LEVEL muss einer dieser Werte sein: fatal, error, warn, info, debug, trace, silent."
}

on_exit() {
  local code=$?
  trap - EXIT
  # Hochgeladene Dateien (Anwendung, Einstellungen) sofort wieder entfernen; eine Lebenszyklusregel
  # des Speicherkontos räumt zusätzlich nach einem Tag auf.
  if [[ "$UPLOADED" == "1" ]]; then
    storage_az blob delete-batch --source deploy --pattern "${RUN_ID}/*" -o none >/dev/null 2>&1 || true
  fi
  [[ -n "$WORKDIR" ]] && rm -rf "$WORKDIR"
  exit "$code"
}

# ───────────────────────────── Konto und Namen ─────────────────────────────

load_context() {
  load_account
  VM_NAME="${PREFIX}-vm"
  NSG_NAME="${PREFIX}-vm-nsg"
  IP_NAME="${PREFIX}-vm-ip"
  VNET_NAME="${PREFIX}-vm-vnet"
  STORAGE_ACCOUNT="${PREFIX}vm${NAME_SUFFIX}"
  DNS_LABEL="${SD_DNS_LABEL:-servicedesk-${NAME_SUFFIX}}"
  [[ "$DNS_LABEL" =~ ^[a-z][a-z0-9-]{1,61}[a-z0-9]$ ]] || die "SD_DNS_LABEL darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (3–63 Zeichen, Buchstabe am Anfang)."
  if [[ -n "${SD_APP_HOSTNAME:-}" ]]; then
    [[ "$SD_APP_HOSTNAME" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "SD_APP_HOSTNAME ist kein gültiger Hostname (ohne https:// und ohne Pfad)."
  fi
  umask 077
  WORKDIR="$(mktemp -d)"
  RUN_ID="$(date -u +%Y%m%d-%H%M%S)-$$"
}

# Zeitpunkt in der Zukunft im Format für Azure (UTC): utc_plus <angabe für GNU date> <angabe für BSD date>
utc_plus() {
  date -u -d "$1" '+%Y-%m-%dT%H:%MZ' 2>/dev/null || date -u -v"$2" '+%Y-%m-%dT%H:%MZ'
}

# Werte, die auf den Host gehen, stehen dort unverändert in einfachen KEY=Wert-Dateien.
require_plain() { # <bezeichnung> <wert>
  [[ "$2" =~ ^[A-Za-z0-9._~+/=:@%,\&?-]*$ ]] || die "$1 enthält Zeichen, die auf dem Host nicht unterstützt werden (erlaubt: Buchstaben, Ziffern und . _ ~ + / = : @ % , & ? -)."
}

require_vm() {
  exists az vm show -g "$RG" -n "$VM_NAME" || die "In der Ressourcengruppe $RG gibt es noch keinen Host. Bitte zuerst „deploy“ ausführen."
}

# Zugriff auf das Speicherkonto mit dem Kontoschlüssel – über Umgebungsvariablen, nicht über die Befehlszeile.
storage_az() {
  AZURE_STORAGE_ACCOUNT="$STORAGE_ACCOUNT" AZURE_STORAGE_KEY="$STORAGE_KEY" az storage "$@"
}

load_storage_access() {
  STORAGE_KEY="$(az storage account keys list -g "$RG" -n "$STORAGE_ACCOUNT" --query "[0].value" -o tsv)"
  [[ -n "$STORAGE_KEY" ]] || die "Der Schlüssel des Speicherkontos $STORAGE_ACCOUNT konnte nicht gelesen werden."
  BLOB_ENDPOINT="$(az storage account show -g "$RG" -n "$STORAGE_ACCOUNT" --query primaryEndpoints.blob -o tsv)"
  BLOB_ENDPOINT="${BLOB_ENDPOINT%/}"
  [[ "$BLOB_ENDPOINT" == https://* ]] || die "Die Adresse des Speicherkontos $STORAGE_ACCOUNT konnte nicht ermittelt werden."
}

load_address() {
  AZURE_FQDN="$(az network public-ip show -g "$RG" -n "$IP_NAME" --query dnsSettings.fqdn -o tsv)"
  PUBLIC_IP="$(az network public-ip show -g "$RG" -n "$IP_NAME" --query ipAddress -o tsv)"
  [[ -n "$AZURE_FQDN" ]] || die "Der DNS-Name der öffentlichen Adresse $IP_NAME konnte nicht ermittelt werden."
  APP_FQDN="${SD_APP_HOSTNAME:-$AZURE_FQDN}"
}

# ───────────────────────────── Einzelschritte ─────────────────────────────

# Anwendung als Archiv packen – der eingecheckte Stand, ohne lokale Einstellungen oder Geheimnisse.
package_source() {
  step "Anwendung packen"
  local stage="$WORKDIR/quelle" revision="lokal"
  mkdir -p "$stage"
  if git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    revision="$(git -C "$REPO_ROOT" rev-parse --short HEAD)"
    if [[ -n "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null)" ]]; then
      warn "Es gibt Änderungen, die nicht eingecheckt sind. Ausgerollt wird der eingecheckte Stand ($revision)."
    fi
    git -C "$REPO_ROOT" archive HEAD | tar -x -C "$stage"
  else
    tar -C "$REPO_ROOT" --exclude=./node_modules --exclude=./.next --exclude=./.git --exclude='./.env' --exclude='./.env.*' \
      --exclude=./storage --exclude=./test-results --exclude=./infra/azure/settings.env -cf - . | tar -x -C "$stage"
  fi
  [[ -f "$stage/infra/host/install.sh" && -f "$stage/package.json" ]] || die "Im Verzeichnis $REPO_ROOT fehlen erwartete Dateien (infra/host/install.sh, package.json). Bitte das Skript aus dem Repository heraus starten."
  printf '%s\n' "$revision" >"$stage/.release"
  # Monitoring-Agent: Die Programmdateien entstehen hier (auf dem Rechner, der ausrollt) und reisen im Paket mit –
  # der Host braucht dafür kein Go. Der ServiceDesk liefert sie aus „agent-dist“ aus (docs/MONITORING.md).
  if [[ -f "$stage/agent/build.sh" ]]; then
    if command -v go >/dev/null 2>&1; then
      GOTOOLCHAIN="${GOTOOLCHAIN:-auto}" bash "$stage/agent/build.sh" "$stage/agent-dist" >/dev/null \
        || die "Die Dateien des Monitoring-Agenten ließen sich nicht bauen (agent/build.sh)."
      info "Monitoring-Agent $(tr -d '[:space:]' <"$stage/agent/VERSION") gebaut"
    else
      warn "Go ist nicht installiert: Der ServiceDesk liefert dann keine Agent-Dateien aus (kein Download-Link, keine automatische Aktualisierung)."
    fi
  fi
  tar -C "$stage" -czf "$WORKDIR/source.tar.gz" .
  rm -rf "$stage"
  info "Stand $revision ($(du -h "$WORKDIR/source.tar.gz" | cut -f1))"
}

nsg_rule() { # <name> <priorität> <port> [quellen, kommagetrennt]
  local -a sources=(Internet)
  [[ -z "${4:-}" ]] || IFS=',' read -r -a sources <<<"$4"
  az network nsg rule create -g "$RG" --nsg-name "$NSG_NAME" -n "$1" --priority "$2" --direction Inbound --access Allow --protocol Tcp \
    --source-address-prefixes "${sources[@]}" --source-port-ranges '*' --destination-address-prefixes '*' --destination-port-ranges "$3" -o none
}

# Netz: Von außen sind nur 80 (Zertifikatsausstellung, Umleitung auf HTTPS) und 443 erreichbar.
ensure_network() {
  step "Netz und Adresse"
  if ! exists az network nsg show -g "$RG" -n "$NSG_NAME"; then
    az network nsg create -g "$RG" -n "$NSG_NAME" -l "$LOCATION" -o none
  fi
  # Port 80 bleibt für alle offen: Darüber bestätigt der Host der Zertifizierungsstelle seine Adresse;
  # die Anwendung selbst ist nur über 443 erreichbar – auf Wunsch nur von bestimmten Adressen.
  nsg_rule web-http 100 80
  nsg_rule web-https 110 443 "$ALLOWED_SOURCES"
  [[ -z "$ALLOWED_SOURCES" ]] || info "Die Anwendung (443) ist nur erreichbar von: ${ALLOWED_SOURCES//,/, }"
  if [[ -n "$SSH_SOURCE" ]]; then
    nsg_rule ssh 200 22 "$SSH_SOURCE"
    info "SSH (22) ist nur für $SSH_SOURCE geöffnet"
  elif exists az network nsg rule show -g "$RG" --nsg-name "$NSG_NAME" -n ssh; then
    az network nsg rule delete -g "$RG" --nsg-name "$NSG_NAME" -n ssh -o none
    info "SSH (22) ist wieder gesperrt"
  fi
  if ! exists az network public-ip show -g "$RG" -n "$IP_NAME"; then
    az network public-ip create -g "$RG" -n "$IP_NAME" -l "$LOCATION" --sku Standard --allocation-method Static --version IPv4 \
      --dns-name "$DNS_LABEL" --only-show-errors -o none ||
      die "Die öffentliche Adresse konnte nicht angelegt werden. Ist der DNS-Name „$DNS_LABEL“ in $LOCATION schon vergeben? Dann SD_DNS_LABEL anders wählen."
  fi
  load_address
  info "offen: 80 und 443 · Adresse: $AZURE_FQDN ($PUBLIC_IP)"
}

# Speicherkonto: Ziel der nächtlichen Sicherung und kurzzeitige Ablage für das Ausrollen.
ensure_storage() {
  step "Speicherkonto für Sicherungen ($STORAGE_ACCOUNT)"
  if ! exists az storage account show -g "$RG" -n "$STORAGE_ACCOUNT"; then
    az storage account create -g "$RG" -n "$STORAGE_ACCOUNT" -l "$LOCATION" --sku "$BACKUP_SKU" --kind StorageV2 \
      --min-tls-version TLS1_2 --https-only true --allow-blob-public-access false -o none
  fi
  load_storage_access
  storage_az container create --name deploy -o none
  storage_az container create --name backup -o none
  # Der Host darf Sicherungen nur neu anlegen (c): nicht lesen, nicht überschreiben, nicht löschen.
  # Die Berechtigung hängt an einer Zugriffsrichtlinie und lässt sich dort jederzeit entziehen.
  # „policy create“ legt die Richtlinie an oder ersetzt sie – bei jedem Lauf wird so auch ihr Ablauf verlängert.
  storage_az container policy create --container-name backup --name "$BACKUP_POLICY" --permissions c \
    --expiry "$(utc_plus '+5 years' '+5y')" -o none
  # Aufbewahrung: Sicherungen nach der eingestellten Zahl von Tagen löschen, Ausroll-Dateien nach einem Tag.
  cat >"$WORKDIR/lifecycle.json" <<JSON
{
  "rules": [
    {
      "enabled": true,
      "name": "SicherungenLoeschen",
      "type": "Lifecycle",
      "definition": {
        "actions": { "baseBlob": { "delete": { "daysAfterModificationGreaterThan": ${BACKUP_RETENTION_DAYS} } } },
        "filters": { "blobTypes": ["blockBlob"], "prefixMatch": ["backup/"] }
      }
    },
    {
      "enabled": true,
      "name": "AusrollDateienLoeschen",
      "type": "Lifecycle",
      "definition": {
        "actions": { "baseBlob": { "delete": { "daysAfterModificationGreaterThan": 1 } } },
        "filters": { "blobTypes": ["blockBlob"], "prefixMatch": ["deploy/"] }
      }
    }
  ]
}
JSON
  az storage account management-policy create -g "$RG" --account-name "$STORAGE_ACCOUNT" --policy "@$WORKDIR/lifecycle.json" -o none
  info "Sicherungen werden ${BACKUP_RETENTION_DAYS} Tage aufbewahrt"
}

vm_power_state() {
  az vm get-instance-view -g "$RG" -n "$VM_NAME" --query "instanceView.statuses[?starts_with(code, 'PowerState/')].displayStatus | [0]" -o tsv 2>/dev/null || true
}

ensure_vm() {
  step "Virtuelle Maschine $VM_NAME ($VM_SIZE, ${VM_DISK_GB} GB)"
  if exists az vm show -g "$RG" -n "$VM_NAME"; then
    if [[ "$(az vm show -g "$RG" -n "$VM_NAME" --query provisioningState -o tsv 2>/dev/null || true)" == "Failed" ]]; then
      die "Die virtuelle Maschine $VM_NAME hat den Zustand „Failed“ (ein früherer Vorgang in Azure ist gescheitert). Oft hilft: az vm reapply -g $RG -n $VM_NAME – danach erneut starten."
    fi
    wait_for_state "Die virtuelle Maschine" Succeeded az vm show -g "$RG" -n "$VM_NAME" --query provisioningState -o tsv
    ensure_vm_running
  else
    info "wird angelegt (wenige Minuten) …"
    # Anmeldung nur mit SSH-Schlüssel (liegt unter ~/.ssh); Port 22 bleibt von außen gesperrt.
    az vm create -g "$RG" -n "$VM_NAME" -l "$LOCATION" --image "$VM_IMAGE" --size "$VM_SIZE" \
      --admin-username "$VM_ADMIN_USER" --authentication-type ssh --generate-ssh-keys \
      --os-disk-size-gb "$VM_DISK_GB" --storage-sku "$VM_DISK_SKU" --os-disk-delete-option Delete --nic-delete-option Delete \
      --public-ip-address "$IP_NAME" --nsg "$NSG_NAME" --nsg-rule NONE --vnet-name "$VNET_NAME" --subnet default \
      --only-show-errors -o none ||
      die "Die virtuelle Maschine konnte nicht angelegt werden. Ist die Größe $VM_SIZE in $LOCATION für dieses Abonnement verfügbar (Kontingent)? Alternativen: SD_VM_SIZE=Standard_D2pls_v6 (ARM), SD_VM_SIZE=Standard_D2ls_v7 oder eine andere Region (SD_LOCATION). Verfügbare Größen zeigt: az vm list-skus -l $LOCATION --resource-type virtualMachines -o table"
    VM_CREATED=1
  fi
  wait_for_state "Der Agent der virtuellen Maschine" Ready \
    az vm get-instance-view -g "$RG" -n "$VM_NAME" --query "instanceView.vmAgent.statuses[0].displayStatus" -o tsv
}

ensure_vm_running() {
  local power
  power="$(vm_power_state)"
  if [[ -n "$power" && "$power" != "VM running" ]]; then
    info "ist angehalten ($power) – wird gestartet"
    az vm start -g "$RG" -n "$VM_NAME" -o none
  else
    info "vorhanden und in Betrieb"
  fi
}

# Befehle, die nur etwas abfragen oder ausführen, starten eine angehaltene Maschine nicht von selbst.
require_vm_running() {
  local power
  power="$(vm_power_state)"
  [[ -z "$power" || "$power" == "VM running" ]] ||
    die "Der Host $VM_NAME ist angehalten ($power). Starten: az vm start -g $RG -n $VM_NAME – oder „deploy“ bzw. „update“ ausführen."
}

# ───────────────────────────── Arbeiten auf dem Host ─────────────────────────────

# Führt ein Skript als root auf dem Host aus (Azure „Run Command“, ohne SSH). Danach stehen in HOST_OUTPUT die
# Ausgabe (Azure liefert höchstens die letzten 4096 Zeichen je Ausgabekanal), in HOST_RC der Status des
# az-Aufrufs und in HOST_EXIT der Status des Skripts auf dem Host (leer, wenn es nicht bis zum Ende kam).
run_on_host() { # <skriptdatei>
  HOST_RC=0
  HOST_EXIT=""
  HOST_OUTPUT="$(az vm run-command invoke -g "$RG" -n "$VM_NAME" --command-id RunShellScript \
    --scripts "@$1" --query "value[0].message" -o tsv 2>&1)" || HOST_RC=$?
  # Maßgeblich ist die letzte Zeile dieser Form in der Standardausgabe (zwischen „[stdout]“ und „[stderr]“).
  HOST_EXIT="$(printf '%s\n' "$HOST_OUTPUT" | sed '/^\[stderr\]$/,$d' | sed -n 's/^SERVICEDESK_EXIT=\([0-9]\{1,3\}\)$/\1/p' | tail -n 1)"
}

print_host_output() {
  printf '%s\n' "$HOST_OUTPUT" | sed -e '/^Enable succeeded:/d' -e '/^Enable failed:/d' -e '/^\[stdout\]$/d' -e '/^\[stderr\]$/d' \
    -e '/^SERVICEDESK_EXIT=[0-9]*$/d' -e '/^[[:space:]]*$/d' -e 's/^/  │ /'
}

# Konnte Azure das Skript gar nicht erst starten, zeigt HOST_OUTPUT die Fehlermeldung von Azure.
die_if_not_started() {
  [[ "$HOST_RC" == "0" ]] && return 0
  print_host_output >&2
  if grep -qiE 'execution is in progress|Conflict' <<<"$HOST_OUTPUT"; then
    die "Auf dem Host läuft noch ein anderer Befehl (z. B. eine frühere Installation). Bitte in einigen Minuten erneut versuchen."
  fi
  die "Azure konnte den Befehl auf dem Host nicht ausführen (siehe Meldung oben). Läuft die Maschine? Prüfen: $0 status"
}

# Führt einen einzelnen Befehl auf dem Host aus und zeigt die Ausgabe: host_command <befehl>
# Rückgabewert: Status des Befehls auf dem Host.
host_command() {
  host_script "$WORKDIR/command.sh" <<<"$1"
  run_on_host "$WORKDIR/command.sh"
  die_if_not_started
  print_host_output
  [[ -n "$HOST_EXIT" ]] || die "Der Befehl wurde auf dem Host nicht bis zum Ende ausgeführt."
  return "$HOST_EXIT"
}

# Erzeugt ein Skript für den Host: zuerst die Werte dieses Laufs (sicher in Anführungszeichen gesetzt),
# dann der feste Teil von der Standardeingabe. host_script <datei> <NAME=wert …>
# Die Adressen mit Zugriffssignatur stehen nur in dieser Datei, nicht in einer Prozessliste.
# Der feste Teil läuft in einer eigenen Shell; ihr Status wird als letzte Zeile gemeldet (SERVICEDESK_EXIT=n) –
# Azure selbst meldet nicht zuverlässig, ob ein Skript erfolgreich war.
host_script() {
  local file="$1" pair body delimiter="SERVICEDESK_SCRIPT_ENDE_${RUN_ID//[^A-Za-z0-9]/_}"
  shift
  body="$(cat)"
  [[ "$body" != *"$delimiter"* ]] || die "Der Befehl enthält eine Zeichenfolge, die hier nicht verwendet werden kann."
  {
    cat <<'KOPF'
#!/bin/bash
export HOME="${HOME:-/root}" PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
KOPF
    for pair in "$@"; do
      printf 'export %s=%q\n' "${pair%%=*}" "${pair#*=}"
    done
    # Der feste Teil wird als eigene Datei ausgeführt – mit leerer Standardeingabe, damit kein Programm
    # darin versehentlich den Rest dieses Skripts liest.
    # shellcheck disable=SC2016  # Die Zeile gehört zum erzeugten Skript und wird erst auf dem Host ausgewertet.
    printf 'SERVICEDESK_SCRIPT="$(mktemp)"\ncat >"$SERVICEDESK_SCRIPT" <<%s\n' "'$delimiter'"
    printf '%s\n' "$body"
    printf '%s\n' "$delimiter"
    cat <<'ENDE'
bash "$SERVICEDESK_SCRIPT" </dev/null
SERVICEDESK_STATUS=$?
rm -f "$SERVICEDESK_SCRIPT"
printf '\nSERVICEDESK_EXIT=%s\n' "$SERVICEDESK_STATUS"
ENDE
  } >"$file"
}

# Einstellungen für infra/host/install.sh (Format: KEY=Wert je Zeile).
write_host_config() { # <datei>
  local backup_sas key value
  backup_sas="$(storage_az container generate-sas --name backup --policy-name "$BACKUP_POLICY" --https-only --only-show-errors -o tsv)" ||
    die "Die Zugriffssignatur für die Sicherung konnte nicht erzeugt werden."
  [[ -n "$backup_sas" ]] || die "Die Zugriffssignatur für die Sicherung konnte nicht erzeugt werden."
  {
    echo "APP_HOSTNAME=${APP_FQDN}"
    echo "TLS_MODE=${TLS_MODE}"
    echo "ACME_EMAIL=${SD_ACME_EMAIL:-${ADMIN_EMAILS%%,*}}"
    echo "ENTRA_TENANT_ID=${TENANT_ID}"
    echo "ENTRA_CLIENT_ID=${ENTRA_CLIENT_ID}"
    [[ -z "$ENTRA_CLIENT_SECRET" ]] || echo "ENTRA_CLIENT_SECRET=${ENTRA_CLIENT_SECRET}"
    echo "ENTRA_AUTO_PROVISION=${AUTO_PROVISION}"
    echo "INITIAL_ADMIN_EMAILS=${ADMIN_EMAILS}"
    echo "ROTATE_DB_PASSWORD=${ROTATE_SECRETS}"
    echo "BACKUP_URL=${BLOB_ENDPOINT}/backup"
    echo "BACKUP_SAS=${backup_sas}"
    echo "BACKUP_PREFIX=${VM_NAME}"
    for key in LOG_LEVEL MAX_UPLOAD_MB SESSION_TTL_HOURS SESSION_MAX_HOURS AUTO_CLOSE_SOLVED_AFTER_DAYS; do
      value="SD_${key}"
      [[ -z "${!value:-}" ]] || echo "${key}=${!value}"
    done
    # Kundenportal: nur mit eigenem Hostnamen (ohne diese Zeilen schaltet der Host es aus). Den Clientschlüssel
    # behält der Host, solange hier keiner mitkommt.
    if [[ -n "$PORTAL_HOSTNAME" ]]; then
      echo "PORTAL_HOSTNAME=${PORTAL_HOSTNAME}"
      echo "PORTAL_ENTRA_CLIENT_ID=${PORTAL_CLIENT_ID}"
      [[ -z "$PORTAL_CLIENT_SECRET" ]] || echo "PORTAL_ENTRA_CLIENT_SECRET=${PORTAL_CLIENT_SECRET}"
    fi
    # E-Mail-Anbindung: nur mit Postfach (ohne diese Zeilen schaltet der Host sie aus). Den Clientschlüssel einer
    # eigenen App-Registrierung für das Postfach behält der Host, solange hier keiner mitkommt.
    if [[ -n "$MAIL_MAILBOX" ]]; then
      echo "MAIL_MAILBOX=${MAIL_MAILBOX}"
      echo "MAIL_TICKET_TAG=${MAIL_TICKET_TAG}"
      echo "MAIL_SYNC_INTERVAL_SECONDS=${MAIL_SYNC_INTERVAL_SECONDS}"
      echo "MAIL_MAX_ATTACHMENTS_MB=${MAIL_MAX_ATTACHMENTS_MB}"
      [[ -z "$MAIL_GRAPH_TENANT_ID" ]] || echo "MAIL_GRAPH_TENANT_ID=${MAIL_GRAPH_TENANT_ID}"
      [[ -z "$MAIL_GRAPH_CLIENT_ID" ]] || echo "MAIL_GRAPH_CLIENT_ID=${MAIL_GRAPH_CLIENT_ID}"
      [[ -z "$MAIL_GRAPH_CLIENT_SECRET" ]] || echo "MAIL_GRAPH_CLIENT_SECRET=${MAIL_GRAPH_CLIENT_SECRET}"
    fi
  } >"$1"
  # Früh und verständlich abbrechen, statt erst auf dem Host.
  local line
  while IFS= read -r line; do
    require_plain "Die Einstellung ${line%%=*}" "${line#*=}"
  done <"$1"
}

upload_for_host() { # <lokale datei> <name>
  storage_az blob upload --container-name deploy --name "${RUN_ID}/$2" --file "$1" --overwrite --no-progress --only-show-errors -o none ||
    die "Die Datei $2 konnte nicht in das Speicherkonto $STORAGE_ACCOUNT hochgeladen werden."
  UPLOADED=1
}

# Lädt Anwendung (und Einstellungen) hoch und startet die Installation auf dem Host: install_on_host <config|keep>
# Ergebnis in INSTALL_RESULT: „ok“, „need-client-secret“ oder „need-portal-client-secret“. Jeder andere Ausgang bricht ab.
install_on_host() {
  local mode="$1" sas base
  INSTALL_RESULT=""
  # Reste früherer, hart abgebrochener Läufe entfernen (sonst blieben sie bis zur Lebenszyklusregel liegen).
  storage_az blob delete-batch --source deploy --only-show-errors -o none >/dev/null 2>&1 || true
  upload_for_host "$WORKDIR/source.tar.gz" source.tar.gz
  if [[ "$mode" == "config" ]]; then
    write_host_config "$WORKDIR/install.conf"
    upload_for_host "$WORKDIR/install.conf" install.conf
  fi
  # Der Host liest die beiden Dateien mit einer Signatur, die nur lesen darf und nach drei Stunden verfällt.
  sas="$(storage_az container generate-sas --name deploy --permissions r --expiry "$(utc_plus '+3 hours' '+3H')" --https-only --only-show-errors -o tsv)" ||
    die "Die Zugriffssignatur für das Ausrollen konnte nicht erzeugt werden."
  [[ -n "$sas" ]] || die "Die Zugriffssignatur für das Ausrollen konnte nicht erzeugt werden."
  base="${BLOB_ENDPOINT}/deploy/${RUN_ID}"
  host_script "$WORKDIR/bootstrap.sh" "BASE=$base" "SAS=$sas" "MODE=$mode" <<'SH' || die "Das Skript für den Host konnte nicht erzeugt werden."
# Von servicedesk-vm.sh erzeugt: lädt die Anwendung und startet infra/host/install.sh.
set -euo pipefail
umask 077
# Adresse und Zugriffssignatur bleiben in dieser Shell – Programme, die sie startet, erben sie nicht.
export -n BASE SAS MODE
D=/var/lib/servicedesk-deploy
rm -rf "$D"
mkdir -p "$D/src"
trap 'rm -rf "$D"' EXIT
fetch() { printf 'url = "%s"\n' "$BASE/$1?$SAS" | curl --config - --fail --silent --show-error --retry 3 --retry-delay 5 --max-time 900 -o "$D/$1"; }
fetch source.tar.gz
tar -xzf "$D/source.tar.gz" -C "$D/src"
if [[ "$MODE" == "config" ]]; then
  fetch install.conf
  bash "$D/src/infra/host/install.sh" --config "$D/install.conf" --source "$D/source.tar.gz"
else
  bash "$D/src/infra/host/install.sh" --keep-config --source "$D/source.tar.gz"
fi
SH

  run_on_host "$WORKDIR/bootstrap.sh"
  die_if_not_started
  if [[ "$HOST_OUTPUT" == *"SERVICEDESK_INSTALL_OK"* && "$HOST_EXIT" == "0" ]]; then
    print_host_output
    INSTALL_RESULT="ok"
    return 0
  fi
  # Der Schlüssel einer eigenen App-Registrierung für das Postfach lässt sich – anders als der der Anmeldung –
  # nicht von hier aus erzeugen: Diese Registrierung verwaltet das Skript nicht.
  if [[ "$HOST_OUTPUT" == *"SERVICEDESK_NEED_MAIL_CLIENT_SECRET"* ]]; then
    die "Auf dem Host liegt kein Clientschlüssel für die App-Registrierung des Postfachs ($MAIL_GRAPH_CLIENT_ID). Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen und „deploy“ erneut ausführen. Eine bereits laufende Version arbeitet unverändert weiter."
  fi
  if [[ "$HOST_OUTPUT" == *"SERVICEDESK_NEED_PORTAL_CLIENT_SECRET"* ]]; then
    INSTALL_RESULT="need-portal-client-secret"
    return 0
  fi
  if [[ "$HOST_OUTPUT" == *"SERVICEDESK_NEED_CLIENT_SECRET"* ]]; then
    INSTALL_RESULT="need-client-secret"
    return 0
  fi
  print_host_output >&2
  die "Die Installation auf dem Host ist fehlgeschlagen (siehe Ausgabe oben). Eine bereits laufende Version arbeitet unverändert weiter. Vollständiges Protokoll: $0 logs install"
}

# Health-Abfrage von außen: report_public_health <versuche>. Beim ersten Start fordert der Host das
# TLS-Zertifikat an – das kann einen Moment dauern.
report_public_health() {
  command -v curl >/dev/null 2>&1 || return 0
  local code="" attempt
  for attempt in $(seq 1 "$1"); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://${APP_FQDN}/api/health" 2>/dev/null || true)"
    if [[ "$code" == "200" ]]; then
      info "https://${APP_FQDN} antwortet (Zertifikat gültig, Datenbank erreichbar)."
      return 0
    fi
    [[ "$attempt" == "$1" ]] || sleep "${SD_HEALTH_INTERVAL:-10}"
  done
  warn "https://${APP_FQDN} antwortet von hier aus noch nicht (Status: ${code:-keiner})."
  if [[ -n "$ALLOWED_SOURCES" ]]; then
    warn "Der Zugriff ist auf bestimmte Adressen beschränkt (SD_ALLOWED_SOURCES) – von hier aus ist die Anwendung dann nicht erreichbar. Zustand auf dem Host: $0 status"
  elif [[ -n "${SD_APP_HOSTNAME:-}" ]]; then
    warn "Für die eigene Domain muss ein DNS-Eintrag auf den Host zeigen: ${SD_APP_HOSTNAME} CNAME ${AZURE_FQDN} (oder A ${PUBLIC_IP}). Erst dann erhält der Host ein Zertifikat."
  else
    warn "Das Zertifikat wird beim ersten Start angefordert; das kann einige Minuten dauern. Prüfen: $0 status"
  fi
}

# Abschluss von „deploy“ mit Kundenportal: Adresse, DNS-Eintrag, App-Registrierung und – von außen geprüft – ob der
# Name schon auf den Host zeigt (erst dann erhält der Host ein Zertifikat für ihn).
report_portal_setup() {
  [[ -n "$PORTAL_HOSTNAME" ]] || return 0
  info ""
  info "Kundenportal:          https://${PORTAL_HOSTNAME} (App-Registrierung ${PORTAL_CLIENT_ID})"
  info "DNS-Eintrag nötig:     ${PORTAL_HOSTNAME} CNAME ${AZURE_FQDN}   (oder A ${PUBLIC_IP})"
  info "Zugang:                Ansprechpartner im ServiceDesk freischalten („Zugang zum Kundenportal“)."
  info "                       Manche Kunden müssen der App einmalig zustimmen – siehe docs/PORTAL.md, Abschnitt „Zustimmung“."
  command -v curl >/dev/null 2>&1 || return 0
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://${PORTAL_HOSTNAME}/api/health" 2>/dev/null || true)"
  if [[ "$code" == "200" ]]; then
    info "https://${PORTAL_HOSTNAME} antwortet (Zertifikat gültig)."
  else
    warn "https://${PORTAL_HOSTNAME} antwortet von hier aus noch nicht (Status: ${code:-keiner}). Steht der DNS-Eintrag? Das Zertifikat holt der Host, sobald der Name auf ihn zeigt."
  fi
}

# ───────────────────────────── Befehle ─────────────────────────────

cmd_deploy() {
  load_context
  resolve_admins
  step "Bereitstellung des xperteer ServiceDesk in Azure (ein Host, ohne Docker)"
  info "Abonnement:           $SUBSCRIPTION_NAME ($SUBSCRIPTION_ID)"
  info "Mandant:              $TENANT_ID"
  info "Region:               $LOCATION"
  info "Ressourcengruppe:     $RG"
  info "Erster Administrator: $ADMIN_EMAILS"
  info "E-Mail-Postfach:      $(mail_summary)"
  info "Kundenportal:         $(portal_summary)"
  info ""
  info "Kostenpflichtig angelegt werden: eine virtuelle Maschine ($VM_SIZE, ${VM_DISK_GB} GB Datenträger),"
  info "eine öffentliche IP-Adresse und ein Speicherkonto für Sicherungen. Preise: Azure-Preisrechner."
  # Eigene App-Registrierung für das Postfach ohne Schlüssel: Das geht nur, wenn ein vorhandener Host ihn schon kennt.
  if [[ -n "$MAIL_GRAPH_CLIENT_ID" && -z "$MAIL_GRAPH_CLIENT_SECRET" ]] && ! exists az vm show -g "$RG" -n "$VM_NAME"; then
    die "Für die App-Registrierung des Postfachs (SD_MAIL_GRAPH_CLIENT_ID) fehlt der Clientschlüssel: Bitte SD_MAIL_GRAPH_CLIENT_SECRET setzen. Nur ein bereits eingerichteter Host behält den Schlüssel von sich aus."
  fi
  confirm "Jetzt bereitstellen?" || die "Abgebrochen – es wurde nichts verändert."

  package_source # früh: Fehlt etwas im Repository, ist in Azure noch nichts angelegt
  register_providers Microsoft.Compute Microsoft.Network Microsoft.Storage
  ensure_group
  ensure_network
  ensure_storage
  ensure_vm
  ensure_entra_registration
  if [[ "$ENTRA_EXTERNAL" != "1" ]]; then
    # Ein neuer Host kennt noch keinen Clientschlüssel; ein vorhandener behält seinen, solange nichts erneuert wird.
    if [[ "$VM_CREATED" == "1" || "$ENTRA_APP_CREATED" == "1" || "$ROTATE_SECRETS" == "1" ]]; then
      new_entra_client_secret
    else
      info "Der Clientschlüssel auf dem Host bleibt unverändert"
    fi
  fi
  if [[ -n "$PORTAL_HOSTNAME" ]]; then
    [[ "$PORTAL_HOSTNAME" != "$APP_FQDN" ]] || die "SD_PORTAL_HOSTNAME muss sich von der Adresse der Anwendung ($APP_FQDN) unterscheiden."
    ensure_portal_registration
    if [[ "$PORTAL_EXTERNAL" != "1" ]] && [[ "$VM_CREATED" == "1" || "$PORTAL_APP_CREATED" == "1" || "$ROTATE_SECRETS" == "1" ]]; then
      new_portal_client_secret
    fi
  fi

  step "Anwendung auf dem Host einrichten"
  info "Pakete, Build und Start dauern beim ersten Mal etwa 10 Minuten, später 2–3 Minuten …"
  # Fehlt dem Host ein Clientschlüssel (Anmeldung oder Kundenportal), wird er erzeugt und die Installation wiederholt.
  local attempt
  for attempt in 1 2 3; do
    install_on_host config
    case "$INSTALL_RESULT" in
      ok) break ;;
      need-client-secret)
        [[ "$ENTRA_EXTERNAL" != "1" && "$ENTRA_SECRET_RENEWED" != "1" ]] || die "Der Host hat den Clientschlüssel der Anmeldung nicht angenommen."
        info "Auf dem Host liegt kein Clientschlüssel für diese App-Registrierung – es wird ein neuer erzeugt."
        new_entra_client_secret
        ;;
      need-portal-client-secret)
        [[ "$PORTAL_EXTERNAL" != "1" && "$PORTAL_SECRET_RENEWED" != "1" ]] || die "Der Host hat den Clientschlüssel des Kundenportals nicht angenommen."
        info "Auf dem Host liegt kein Clientschlüssel für die App-Registrierung des Kundenportals – es wird ein neuer erzeugt."
        new_portal_client_secret
        ;;
    esac
  done
  [[ "$INSTALL_RESULT" == "ok" ]] || die "Die Installation auf dem Host ist fehlgeschlagen: Ein Clientschlüssel wurde nicht angenommen."
  remove_old_entra_keys
  remove_old_portal_keys

  step "Erreichbarkeit"
  report_public_health "${SD_HEALTH_ATTEMPTS:-18}"

  step "Fertig"
  info "Adresse:               https://${APP_FQDN}"
  info "Erster Administrator:  ${ADMIN_EMAILS}"
  info "Anmeldung:             mit dem Microsoft-Konto dieses Mandanten"
  info "Sicherung:             jede Nacht in das Speicherkonto ${STORAGE_ACCOUNT} (${BACKUP_RETENTION_DAYS} Tage)"
  report_mail_setup
  report_portal_setup
  info ""
  info "Neue Version einspielen: infra/azure/servicedesk-vm.sh update"
  info "Zustand prüfen:          infra/azure/servicedesk-vm.sh status"
}

cmd_update() {
  load_context
  require_vm
  package_source
  step "Host"
  ensure_vm_running
  load_storage_access
  load_address

  step "Neue Version auf dem Host einspielen"
  info "Build und Neustart dauern 2–3 Minuten. Scheitert etwas, läuft die bisherige Version weiter …"
  install_on_host keep
  [[ "$INSTALL_RESULT" == "ok" ]] || die "Die Installation auf dem Host ist fehlgeschlagen."

  step "Erreichbarkeit"
  report_public_health "${SD_HEALTH_ATTEMPTS:-6}"
}

cmd_status() {
  load_context
  require_vm
  load_address
  local power
  power="$(vm_power_state)"
  step "xperteer ServiceDesk in $RG"
  info "Adresse: https://${APP_FQDN}"
  info "Host:    $VM_NAME – ${power:-Zustand unbekannt}"
  if [[ -n "$power" && "$power" != "VM running" ]]; then
    info "Der Host ist angehalten. Starten: az vm start -g $RG -n $VM_NAME"
    return 0
  fi
  report_public_health 1
  step "Auf dem Host"
  host_command "/usr/local/sbin/servicedesk-status" || warn "Der Zustand konnte auf dem Host nicht vollständig abgefragt werden."
}

cmd_logs() {
  load_context
  require_vm
  require_vm_running
  local lines="${SD_LOG_TAIL:-40}" command
  [[ "$lines" =~ ^[0-9]{1,4}$ ]] || die "SD_LOG_TAIL muss eine Zahl sein."
  case "${1:-web}" in
    web) command="journalctl -u servicedesk-web -n $lines --no-pager -o short-iso" ;;
    worker) command="journalctl -u servicedesk-worker -n $lines --no-pager -o short-iso" ;;
    caddy) command="journalctl -u caddy -n $lines --no-pager -o short-iso" ;;
    backup) command="journalctl -u servicedesk-backup -n $lines --no-pager -o short-iso" ;;
    install) command="tail -n $lines /var/log/servicedesk-install.log" ;;
    *) die "Unbekanntes Ziel „$1“. Möglich: web, worker, caddy, backup, install." ;;
  esac
  # Azure liefert höchstens die letzten 4096 Zeichen – lange Zeilen kürzen, damit mehr Zeilen ankommen.
  host_command "$command | cut -c1-300 | tail -c 3800" || warn "Das Protokoll konnte nicht gelesen werden."
}

cmd_backup() {
  load_context
  require_vm
  require_vm_running
  step "Sicherung jetzt ausführen"
  local script
  script="$(
    cat <<'SH'
if systemctl start servicedesk-backup.service; then
  echo "Sicherung abgeschlossen: $(cat /var/backups/servicedesk/letzte-sicherung)"
else
  journalctl -u servicedesk-backup -n 15 --no-pager -o cat
  exit 1
fi
SH
  )"
  host_command "$script" || die "Die Sicherung ist fehlgeschlagen (siehe Ausgabe oben)."
}

# Zeitstempel aller vollständigen Sicherungen dieses Hosts (vollständig = MANIFEST vorhanden), älteste zuerst.
list_backups() {
  local names
  names="$(storage_az blob list --container-name backup --prefix "${VM_NAME}/" --num-results '*' \
    --query "[?ends_with(name, '/MANIFEST')].name" --only-show-errors -o tsv)" ||
    die "Die Sicherungen im Speicherkonto $STORAGE_ACCOUNT konnten nicht aufgelistet werden."
  printf '%s\n' "$names" | sed -n -E 's#^.*/([^/]+)/MANIFEST$#\1#p' | sort
}

cmd_backups() {
  load_context
  exists az storage account show -g "$RG" -n "$STORAGE_ACCOUNT" || die "In der Ressourcengruppe $RG gibt es kein Speicherkonto für Sicherungen."
  load_storage_access
  step "Sicherungen im Speicherkonto $STORAGE_ACCOUNT (Zeit in UTC)"
  local stamps
  stamps="$(list_backups)"
  if [[ -z "$stamps" ]]; then
    info "noch keine"
  else
    printf '%s\n' "$stamps" | sed 's/^/  /'
    info ""
    info "Zurückspielen: infra/azure/servicedesk-vm.sh restore <zeit>"
  fi
}

cmd_restore() {
  load_context
  require_vm
  require_vm_running
  load_storage_access
  local stamp="${1:-}" stamps sas base
  stamps="$(list_backups)"
  [[ -n "$stamps" ]] || die "Im Speicherkonto $STORAGE_ACCOUNT liegt keine vollständige Sicherung."
  if [[ -z "$stamp" ]]; then
    stamp="$(printf '%s\n' "$stamps" | tail -n 1)"
  fi
  grep -qxF -- "$stamp" <<<"$stamps" || die "Die Sicherung „$stamp“ gibt es nicht. Vorhandene anzeigen: $0 backups"

  step "Sicherung $stamp zurückspielen"
  info "Datenbank und Anhänge auf dem Host $VM_NAME werden durch den Stand der Sicherung ERSETZT."
  info "Die bisherigen Anhänge bleiben auf dem Host in einem Nachbarordner liegen."
  confirm "Jetzt zurückspielen?" || die "Abgebrochen – es wurde nichts verändert."

  # Der Host liest die Sicherung mit einer Signatur, die nur lesen darf und nach einer Stunde verfällt.
  sas="$(storage_az container generate-sas --name backup --permissions r --expiry "$(utc_plus '+1 hour' '+1H')" --https-only --only-show-errors -o tsv)" ||
    die "Die Zugriffssignatur für die Sicherung konnte nicht erzeugt werden."
  [[ -n "$sas" ]] || die "Die Zugriffssignatur für die Sicherung konnte nicht erzeugt werden."
  base="${BLOB_ENDPOINT}/backup/${VM_NAME}/${stamp}"
  host_script "$WORKDIR/restore.sh" "BASE=$base" "SAS=$sas" <<'SH'
# Von servicedesk-vm.sh erzeugt: lädt eine Sicherung und spielt sie mit servicedesk-restore zurück.
set -euo pipefail
umask 077
# Adresse und Zugriffssignatur bleiben in dieser Shell – Programme, die sie startet, erben sie nicht.
export -n BASE SAS
D=/var/backups/servicedesk/wiederherstellung
rm -rf "$D"
mkdir -p "$D"
trap 'rm -rf "$D"' EXIT
fetch() { printf 'url = "%s"\n' "$BASE/$1?$SAS" | curl --config - --fail --silent --show-error --retry 3 --retry-delay 5 --max-time 3000 -o "$D/$1"; }
fetch MANIFEST
while read -r _ _ name; do
  [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "Unerwarteter Eintrag im MANIFEST" >&2; exit 1; }
  fetch "$name"
done <"$D/MANIFEST"
/usr/local/sbin/servicedesk-restore "$D" --yes
echo SERVICEDESK_RESTORE_OK
SH
  info "Die Sicherung wird auf den Host geladen und eingespielt …"
  run_on_host "$WORKDIR/restore.sh"
  die_if_not_started
  if [[ "$HOST_OUTPUT" != *"SERVICEDESK_RESTORE_OK"* || "$HOST_EXIT" != "0" ]]; then
    print_host_output >&2
    die "Das Zurückspielen ist fehlgeschlagen (siehe Ausgabe oben)."
  fi
  print_host_output
  load_address
  report_public_health 3
}

cmd_run() {
  [[ -n "${1:-}" ]] || die "Bitte den Befehl angeben, z. B.: $0 run 'servicedesk-status'"
  load_context
  require_vm
  require_vm_running
  local status=0
  host_command "$*" || status=$?
  if [[ "$status" != "0" ]]; then
    warn "Der Befehl endete auf dem Host mit Status $status."
    exit "$status"
  fi
}

# ───────────────────────────── Automatisch ausrollen aus GitHub ─────────────────────────────
#
# GitHub Actions (.github/workflows/deploy-azure.yml) führt bei jeder Änderung am Zweig „production“ dasselbe
# „update“ aus wie ein Aufruf von Hand. Angemeldet wird über OpenID Connect: Die App-Registrierung für das
# Ausrollen hat weder Kennwort noch Schlüssel, Entra ID stellt ihr Token nur für Läufe aus genau diesem
# Repository und Zweig aus. Ihre Rolle gilt nur für die Ressourcengruppe und erlaubt nur, was „update“ braucht.

# Rechte der Rolle – genau die Aufrufe von cmd_update: Gruppe, Maschine und öffentliche Adresse lesen, eine
# angehaltene Maschine starten, die Installation über „Run Command“ starten und den Schlüssel des
# Speicherkontos lesen (Hochladen der Anwendung in den Container „deploy“). Nicht enthalten: Ressourcen
# anlegen, ändern oder löschen, Netzregeln, Rollen und Berechtigungen.
DEPLOY_ROLE_ACTIONS=(
  Microsoft.Resources/subscriptions/resourceGroups/read
  Microsoft.Compute/virtualMachines/read
  Microsoft.Compute/virtualMachines/instanceView/read
  Microsoft.Compute/virtualMachines/start/action
  Microsoft.Compute/virtualMachines/runCommand/action
  Microsoft.Network/publicIPAddresses/read
  Microsoft.Storage/storageAccounts/read
  Microsoft.Storage/storageAccounts/listKeys/action
)
GITHUB_OIDC_ISSUER="https://token.actions.githubusercontent.com"
GITHUB_CREDENTIAL_NAME="github-actions"
# Repositories, die nach diesem Tag angelegt (oder umbenannt) wurden, tragen im Token unveränderliche Kennungen.
GITHUB_IMMUTABLE_SUBJECT_SINCE="2026-07-15"

# Repository (inhaber/name) und Zweig, aus denen ausgerollt wird.
resolve_github_target() {
  GITHUB_SUBJECT_HINT=""
  GITHUB_REPO="${SD_GITHUB_REPO:-}"
  if [[ -z "$GITHUB_REPO" ]]; then
    local url
    url="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || true)"
    if [[ "$url" =~ github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$ ]]; then
      GITHUB_REPO="${BASH_REMATCH[1]%.git}"
    fi
  fi
  [[ -n "$GITHUB_REPO" ]] || die "Das GitHub-Repository ist unbekannt. Bitte SD_GITHUB_REPO=inhaber/name setzen (z. B. xperteer/servicedesk)."
  [[ "$GITHUB_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "SD_GITHUB_REPO muss die Form inhaber/name haben (z. B. xperteer/servicedesk)."
  GITHUB_BRANCH="${SD_GITHUB_BRANCH:-production}"
  [[ "$GITHUB_BRANCH" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$ && "$GITHUB_BRANCH" != *..* && "$GITHUB_BRANCH" != */ ]] ||
    die "SD_GITHUB_BRANCH ist kein gültiger Name eines Zweigs."
  resolve_github_subject
  DEPLOY_SCOPE="/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}"
  DEPLOY_APP_NAME="${SD_DEPLOY_APP_NAME:-${ENTRA_APP_NAME} - Ausrollen (GitHub)}"
  [[ "$DEPLOY_APP_NAME" != *"'"* && "$DEPLOY_APP_NAME" != *'"'* ]] || die "SD_DEPLOY_APP_NAME darf keine Anführungszeichen enthalten."
  # Rollennamen sind im ganzen Mandanten eindeutig – die Kennung unterscheidet Abonnements mit gleichnamiger Gruppe.
  DEPLOY_ROLE_NAME="xperteer ServiceDesk - Ausrollen (${RG}, ${NAME_SUFFIX})"
}

# Antragsteller (sub) im Token von GitHub, dem Entra ID vertrauen soll. Repositories, die seit dem 15.07.2026
# angelegt wurden – ältere, wenn es in ihren OIDC-Einstellungen eingeschaltet ist –, nennen darin neben den
# Namen die unveränderlichen Kennungen von Inhaber und Repository: repo:inhaber@123/name@456:ref:refs/heads/zweig.
# Ein später unter demselben Namen angelegtes Repository erhielte so kein Token. Die Kennungen und das
# Anlegedatum liefert die GitHub CLI; ohne sie gilt die Form mit Namen. SD_GITHUB_SUBJECT gibt den Wert fest vor.
resolve_github_subject() {
  if [[ -n "${SD_GITHUB_SUBJECT:-}" ]]; then
    GITHUB_SUBJECT="$SD_GITHUB_SUBJECT"
    [[ "$GITHUB_SUBJECT" =~ ^repo:[A-Za-z0-9_.-]+(@[0-9]+)?/[A-Za-z0-9_.-]+(@[0-9]+)?:ref:refs/heads/[A-Za-z0-9._/-]+$ ]] ||
      die "SD_GITHUB_SUBJECT muss die Form repo:inhaber/name:ref:refs/heads/zweig haben (oder mit Kennungen: repo:inhaber@123/name@456:ref:refs/heads/zweig)."
    return 0
  fi
  local details="" owner_id="" repo_id="" created=""
  if command -v gh >/dev/null 2>&1; then
    details="$(gh api "repos/${GITHUB_REPO}" --jq '[.owner.id, .id, .created_at] | @tsv' 2>/dev/null || true)"
  fi
  IFS=$'\t' read -r owner_id repo_id created <<<"$details" || true
  if [[ "$owner_id" =~ ^[0-9]+$ && "$repo_id" =~ ^[0-9]+$ && -n "$created" ]]; then
    if [[ "$created" > "$GITHUB_IMMUTABLE_SUBJECT_SINCE" ]]; then
      GITHUB_SUBJECT="repo:${GITHUB_REPO%%/*}@${owner_id}/${GITHUB_REPO#*/}@${repo_id}:ref:refs/heads/${GITHUB_BRANCH}"
    else
      GITHUB_SUBJECT="repo:${GITHUB_REPO}:ref:refs/heads/${GITHUB_BRANCH}"
      GITHUB_SUBJECT_HINT="Ist im Repository die Einstellung für unveränderliche Kennungen im Token eingeschaltet, stattdessen setzen: SD_GITHUB_SUBJECT=repo:${GITHUB_REPO%%/*}@${owner_id}/${GITHUB_REPO#*/}@${repo_id}:ref:refs/heads/${GITHUB_BRANCH}"
    fi
  else
    GITHUB_SUBJECT="repo:${GITHUB_REPO}:ref:refs/heads/${GITHUB_BRANCH}"
    GITHUB_SUBJECT_HINT="Die GitHub CLI konnte das Repository nicht abfragen. Seit dem 15.07.2026 angelegte Repositories verwenden im Token Kennungen (repo:inhaber@123/name@456:…) – dann SD_GITHUB_SUBJECT setzen. Den genauen Wert nennt die Fehlermeldung des ersten Laufs (AADSTS700213 … presented assertion subject)."
  fi
}

# Eigene Rolle mit den Rechten aus DEPLOY_ROLE_ACTIONS, zuweisbar nur in der Ressourcengruppe. Bei jedem Lauf
# werden die Rechte auf den Stand dieses Skripts gebracht.
ensure_deploy_role() {
  local file="$WORKDIR/rolle-ausrollen.json" actions="" action
  for action in "${DEPLOY_ROLE_ACTIONS[@]}"; do
    actions+="${actions:+, }\"$action\""
  done
  cat >"$file" <<JSON
{
  "Name": "$DEPLOY_ROLE_NAME",
  "IsCustom": true,
  "Description": "Neue Versionen des xperteer ServiceDesk auf den Host in $RG einspielen (GitHub Actions, infra/azure/servicedesk-vm.sh update). Ressourcen anlegen, ändern oder löschen ist damit nicht möglich.",
  "Actions": [$actions],
  "NotActions": [],
  "DataActions": [],
  "NotDataActions": [],
  "AssignableScopes": ["$DEPLOY_SCOPE"]
}
JSON
  DEPLOY_ROLE_ID="$(az role definition list --name "$DEPLOY_ROLE_NAME" --scope "$DEPLOY_SCOPE" --custom-role-only true --query "[0].name" -o tsv)" ||
    die "Die Rollen des Abonnements konnten nicht gelesen werden."
  [[ "$DEPLOY_ROLE_ID" != "None" && "$DEPLOY_ROLE_ID" != "null" ]] || DEPLOY_ROLE_ID=""
  if [[ -n "$DEPLOY_ROLE_ID" ]]; then
    info "Rolle „$DEPLOY_ROLE_NAME“ vorhanden – Rechte werden abgeglichen"
    az role definition update --role-definition "@$file" -o none || die "Die Rechte der Rolle „$DEPLOY_ROLE_NAME“ konnten nicht abgeglichen werden."
  else
    info "Rolle „$DEPLOY_ROLE_NAME“ wird angelegt"
    DEPLOY_ROLE_ID="$(az role definition create --role-definition "@$file" --query name -o tsv)" ||
      die "Die Rolle konnte nicht angelegt werden. Dafür braucht das angemeldete Konto die Rolle „Besitzer“ oder „Benutzerzugriffsadministrator“ für das Abonnement oder die Ressourcengruppe $RG."
  fi
  [[ "$DEPLOY_ROLE_ID" =~ ^[0-9a-fA-F-]{36}$ ]] || die "Die Rolle lieferte keine gültige Kennung ($DEPLOY_ROLE_ID)."
  # Vermerk für „destroy“: Die Rolle gehört zu dieser Gruppe und wird mit ihr entfernt.
  az tag update --resource-id "$DEPLOY_SCOPE" --operation Merge --tags "${TAG_DEPLOY_ROLE}=${DEPLOY_ROLE_ID}" -o none
  info "Rechte: ${DEPLOY_ROLE_ACTIONS[*]}"
}

# App-Registrierung ohne Kennwort und Schlüssel samt Unternehmensanwendung (Dienstprinzipal).
ensure_deploy_app() {
  DEPLOY_APP_ID="$(group_tag "$TAG_DEPLOY_APP")"
  if [[ -n "$DEPLOY_APP_ID" ]] && ! exists az ad app show --id "$DEPLOY_APP_ID"; then
    warn "Die vermerkte App-Registrierung $DEPLOY_APP_ID für das Ausrollen existiert nicht mehr – es wird eine neue angelegt."
    DEPLOY_APP_ID=""
  fi
  if [[ -z "$DEPLOY_APP_ID" ]]; then
    local same_name
    same_name="$(az ad app list --filter "displayName eq '${DEPLOY_APP_NAME}'" --query "[].appId" -o tsv)" ||
      die "Die App-Registrierungen des Mandanten konnten nicht gelesen werden."
    [[ -z "$same_name" ]] || die "Im Mandanten gibt es bereits eine App-Registrierung „$DEPLOY_APP_NAME“ (${same_name//$'\n'/, }), die nicht zu dieser Bereitstellung gehört. Bitte SD_DEPLOY_APP_NAME anders wählen."
    info "App-Registrierung „$DEPLOY_APP_NAME“ wird angelegt (ohne Kennwort und ohne Schlüssel)"
    DEPLOY_APP_ID="$(az ad app create --display-name "$DEPLOY_APP_NAME" --sign-in-audience AzureADMyOrg --query appId -o tsv)" ||
      die "Die App-Registrierung konnte nicht angelegt werden (fehlt das Recht, Anwendungen zu registrieren?)."
    [[ -n "$DEPLOY_APP_ID" ]] || die "Die App-Registrierung lieferte keine Anwendungs-ID."
    az tag update --resource-id "$DEPLOY_SCOPE" --operation Merge --tags "${TAG_DEPLOY_APP}=${DEPLOY_APP_ID}" -o none
  else
    info "App-Registrierung „$DEPLOY_APP_NAME“ vorhanden ($DEPLOY_APP_ID)"
  fi
  # Direkt nach dem Anlegen ist die Registrierung nicht sofort überall bekannt – daher mit Wiederholung.
  if ! exists az ad sp show --id "$DEPLOY_APP_ID"; then
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad sp create --id "$DEPLOY_APP_ID" -o none || die "Die Unternehmensanwendung zur App-Registrierung konnte nicht angelegt werden."
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad sp show --id "$DEPLOY_APP_ID" -o none || die "Die neue Unternehmensanwendung ist in Entra ID noch nicht sichtbar. Bitte in einigen Minuten erneut starten."
  fi
  DEPLOY_SP_ID="$(az ad sp show --id "$DEPLOY_APP_ID" --query id -o tsv)" || die "Die Objekt-ID der Unternehmensanwendung konnte nicht gelesen werden."
  [[ "$DEPLOY_SP_ID" =~ ^[0-9a-fA-F-]{36}$ ]] || die "Die Objekt-ID der Unternehmensanwendung ist ungültig ($DEPLOY_SP_ID)."
}

# Vertrauensstellung zu GitHub: Token nur für Läufe aus GITHUB_REPO auf GITHUB_BRANCH. Ein früher eingetragener
# Zweig wird ersetzt, nicht ergänzt.
ensure_deploy_credential() {
  local subject="$GITHUB_SUBJECT" file="$WORKDIR/github-anmeldung.json" current
  cat >"$file" <<JSON
{
  "name": "$GITHUB_CREDENTIAL_NAME",
  "issuer": "$GITHUB_OIDC_ISSUER",
  "subject": "$subject",
  "description": "GitHub Actions: $GITHUB_REPO, Zweig $GITHUB_BRANCH (xperteer ServiceDesk, automatisch ausrollen)",
  "audiences": ["api://AzureADTokenExchange"]
}
JSON
  current="$(az ad app federated-credential list --id "$DEPLOY_APP_ID" --query "[?name=='${GITHUB_CREDENTIAL_NAME}'].subject | [0]" -o tsv)" ||
    die "Die Anmeldeinformationen der App-Registrierung konnten nicht gelesen werden."
  [[ "$current" != "None" && "$current" != "null" ]] || current=""
  if [[ -z "$current" ]]; then
    info "Anmeldung für GitHub Actions wird eingetragen: $subject"
    retry 6 "${SD_RETRY_INTERVAL:-10}" az ad app federated-credential create --id "$DEPLOY_APP_ID" --parameters "@$file" -o none ||
      die "Die Anmeldung für GitHub Actions konnte nicht eingetragen werden."
  elif [[ "$current" != "$subject" ]]; then
    info "Anmeldung für GitHub Actions wird umgestellt: $current → $subject"
    az ad app federated-credential update --id "$DEPLOY_APP_ID" --federated-credential-id "$GITHUB_CREDENTIAL_NAME" --parameters "@$file" -o none ||
      die "Die Anmeldung für GitHub Actions konnte nicht umgestellt werden."
  else
    info "Anmeldung für GitHub Actions vorhanden: $subject"
  fi
}

ensure_deploy_assignment() {
  local count
  count="$(az role assignment list --scope "$DEPLOY_SCOPE" \
    --query "[?principalId=='${DEPLOY_SP_ID}' && ends_with(roleDefinitionId, '/${DEPLOY_ROLE_ID}')] | length(@)" -o tsv)" ||
    die "Die Rollenzuweisungen der Ressourcengruppe $RG konnten nicht gelesen werden."
  if [[ "${count:-0}" != "0" ]]; then
    info "Die Rolle ist der App-Registrierung für $RG zugewiesen"
    return 0
  fi
  info "Rolle wird der App-Registrierung für $RG zugewiesen"
  # Neue Rollen und Dienstprinzipale kennt Azure erst nach einigen Sekunden bis Minuten überall – daher mit Wiederholung.
  retry 12 "${SD_RETRY_INTERVAL:-10}" az role assignment create --assignee-object-id "$DEPLOY_SP_ID" --assignee-principal-type ServicePrincipal \
    --role "$DEPLOY_ROLE_ID" --scope "$DEPLOY_SCOPE" -o none || die "Die Rolle konnte der App-Registrierung nicht zugewiesen werden."
}

# Kennungen für den Ablauf in GitHub (keine Geheimnisse): mit der GitHub CLI, falls angemeldet, sonst als Anleitung.
github_variables() {
  step "Variablen im GitHub-Repository $GITHUB_REPO"
  local -a pairs=("AZURE_CLIENT_ID=$DEPLOY_APP_ID" "AZURE_TENANT_ID=$TENANT_ID" "AZURE_SUBSCRIPTION_ID=$SUBSCRIPTION_ID"
    "SD_RESOURCE_GROUP=$RG" "SD_PREFIX=$PREFIX")
  [[ -z "${SD_APP_HOSTNAME:-}" ]] || pairs+=("SD_APP_HOSTNAME=$SD_APP_HOSTNAME")
  local pair failed=0
  if [[ "${SD_GITHUB_VARIABLES:-1}" == "1" ]] && command -v gh >/dev/null 2>&1 && gh auth status --hostname github.com >/dev/null 2>&1; then
    for pair in "${pairs[@]}"; do
      if gh variable set "${pair%%=*}" --repo "$GITHUB_REPO" --body "${pair#*=}" >/dev/null; then
        info "${pair%%=*} = ${pair#*=}"
      else
        failed=1
      fi
    done
    if [[ -z "${SD_APP_HOSTNAME:-}" ]]; then
      gh variable delete SD_APP_HOSTNAME --repo "$GITHUB_REPO" >/dev/null 2>&1 || true
    fi
    [[ "$failed" == "1" ]] || return 0
    warn "Nicht alle Variablen ließen sich mit der GitHub CLI setzen (fehlt das Recht, das Repository zu verwalten?)."
  else
    info "Die GitHub CLI ist hier nicht angemeldet."
  fi
  info "Bitte in GitHub anlegen: Repository $GITHUB_REPO → Settings → Secrets and variables → Actions → Variables:"
  for pair in "${pairs[@]}"; do
    info "  ${pair%%=*} = ${pair#*=}"
  done
}

cmd_github_setup() {
  load_context
  require_vm
  resolve_github_target
  step "Automatisch ausrollen aus GitHub einrichten"
  info "Repository:        $GITHUB_REPO, Zweig „$GITHUB_BRANCH“"
  info "Kennung im Token:  $GITHUB_SUBJECT"
  [[ -z "$GITHUB_SUBJECT_HINT" ]] || warn "$GITHUB_SUBJECT_HINT"
  info "Abonnement:        $SUBSCRIPTION_NAME ($SUBSCRIPTION_ID)"
  info "Ressourcengruppe:  $RG"
  info ""
  info "Angelegt bzw. abgeglichen werden:"
  info "  • App-Registrierung „$DEPLOY_APP_NAME“ ohne Kennwort und ohne Schlüssel. Anmelden können"
  info "    sich damit nur Läufe von GitHub Actions aus $GITHUB_REPO auf dem Zweig „$GITHUB_BRANCH“."
  info "  • Rolle „$DEPLOY_ROLE_NAME“, gültig nur für $RG: Maschine starten, neue Version"
  info "    einspielen (Run Command), Schlüssel des Speicherkontos lesen (zum Hochladen), Angaben lesen."
  info "    Ressourcen anlegen, ändern oder löschen kann sie nicht."
  info "  • Variablen mit diesen Kennungen im Repository (mit der GitHub CLI, sofern angemeldet)."
  info ""
  info "Wer auf den Zweig „$GITHUB_BRANCH“ schreiben darf, kann damit Programme auf dem Host ausführen."
  confirm "Einrichten?" || die "Abgebrochen – es wurde nichts verändert."

  step "Rolle für das Ausrollen"
  ensure_deploy_role
  step "App-Registrierung für das Ausrollen"
  ensure_deploy_app
  ensure_deploy_credential
  ensure_deploy_assignment
  github_variables

  step "Fertig"
  info "Jeder neue Stand des Zweigs „$GITHUB_BRANCH“ wird ab jetzt automatisch ausgerollt (.github/workflows/deploy-azure.yml)."
  info "Ausrollen:  git push origin <commit>:$GITHUB_BRANCH"
  info "Verlauf:    https://github.com/$GITHUB_REPO/actions"
  info "Neue Rollen und Anmeldungen kennt Azure manchmal erst nach einigen Minuten – scheitert der erste Lauf an der"
  info "Anmeldung, ihn in GitHub einfach erneut starten („Re-run jobs“)."
}

cmd_destroy() {
  load_context
  destroy_deployment "Host mit Datenbank und Anhängen sowie alle Sicherungen im Speicherkonto"
}

usage() {
  cat <<'TEXT'
xperteer ServiceDesk – Bereitstellung in Azure auf einem kleinen Host (ohne Docker)

  servicedesk-vm.sh deploy            Host anlegen bzw. vervollständigen, Anwendung einrichten, Einstellungen anwenden
  servicedesk-vm.sh update            Neue Version einspielen (Einstellungen bleiben unverändert)
  servicedesk-vm.sh status            Adresse und Zustand anzeigen
  servicedesk-vm.sh logs [web|worker|caddy|backup|install]
  servicedesk-vm.sh backup            Sicherung jetzt ausführen
  servicedesk-vm.sh backups           Vorhandene Sicherungen auflisten
  servicedesk-vm.sh restore [zeit]    Sicherung zurückspielen (ohne Angabe: die jüngste)
  servicedesk-vm.sh run '<befehl>'    Befehl als root auf dem Host ausführen
  servicedesk-vm.sh github-setup      Automatisches Ausrollen aus GitHub einrichten (Zweig „production“)
  servicedesk-vm.sh destroy           Alles wieder entfernen

Einstellungen und Hintergründe: docs/AZURE-VM.md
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
    deploy | update | status | logs | backup | backups | restore | run | github-setup | destroy) ;;
    *) die "Unbekannter Befehl „$command“. Hilfe: $0 --help" ;;
  esac
  init_settings
  trap on_exit EXIT
  "cmd_${command//-/_}" "$@"
}

main "$@"
