<#
.SYNOPSIS
  Erteilt der App-Registrierung des ServiceDesk in Exchange Online den Zugriff auf genau ein Postfach.

.DESCRIPTION
  Setzt „RBAC for Applications“ um (docs/MAIL.md, Abschnitt 3.2, Weg A): Verweis auf den Dienstprinzipal,
  ein Bereich mit genau diesem einen Postfach und die beiden Rollen „Application Mail.ReadWrite“ und
  „Application Mail.Send“, beschränkt auf diesen Bereich. Vorhandenes wird erkannt und nicht doppelt
  angelegt; vor der ersten Änderung fragt das Skript nach.

  Voraussetzungen: PowerShell 7, Modul ExchangeOnlineManagement, Rolle Exchange-Administrator.
  Ohne -ObjectId wird die Objekt-ID der Unternehmensanwendung mit der Azure CLI (az) ermittelt.
  In der Azure Cloud Shell ist alles Nötige vorhanden.

.EXAMPLE
  pwsh infra/m365/grant-mailbox-access.ps1 -Mailbox support@firma.de -AppId 00000000-0000-0000-0000-000000000000

.EXAMPLE
  # Nur prüfen, nichts ändern:
  pwsh infra/m365/grant-mailbox-access.ps1 -Mailbox support@firma.de -AppId <Anwendungs-ID> -CheckOnly
#>
[CmdletBinding()]
param(
  # Adresse des Support-Postfachs (wie MAIL_MAILBOX bzw. SD_MAIL_MAILBOX)
  [Parameter(Mandatory)] [string] $Mailbox,
  # Anwendungs-ID (Client-ID) der App-Registrierung
  [Parameter(Mandatory)] [string] $AppId,
  # Objekt-ID der Unternehmensanwendung (nicht die der Seite „App-Registrierungen“)
  [string] $ObjectId,
  [string] $ScopeName = 'ServiceDesk-Postfach',
  [string] $DisplayName = 'xperteer ServiceDesk',
  # Anmeldung mit Gerätecode erzwingen (in der Cloud Shell geschieht das von selbst)
  [switch] $Device,
  # Nur den Stand anzeigen und prüfen, nichts anlegen
  [switch] $CheckOnly,
  # Keine Rückfrage
  [switch] $Yes
)

$ErrorActionPreference = 'Stop'
$Roles = @('Mail.ReadWrite', 'Mail.Send')

function Say([string] $Text) { Write-Host $Text }
function Step([string] $Text) { Write-Host "`n▸ $Text" -ForegroundColor Cyan }

if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Dieses Skript braucht PowerShell 7 (pwsh).' }
if ($AppId -notmatch '^[0-9a-fA-F-]{36}$') { throw "Die Anwendungs-ID »$AppId« ist keine gültige Kennung." }

Step 'Kennungen der Anwendung'
if (-not $ObjectId) {
  if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
    throw 'Die Azure CLI (az) fehlt. Geben Sie die Objekt-ID der Unternehmensanwendung mit -ObjectId an (Entra Admin Center → Unternehmensanwendungen → Anwendung → Übersicht).'
  }
  $ObjectId = (& az ad sp show --id $AppId --query id -o tsv 2>$null)
  if (-not $ObjectId) { throw "Zur Anwendungs-ID $AppId wurde keine Unternehmensanwendung gefunden. Ist die Azure CLI im richtigen Mandanten angemeldet (az login)?" }
}
if ($ObjectId -notmatch '^[0-9a-fA-F-]{36}$') { throw "Die Objekt-ID »$ObjectId« ist keine gültige Kennung." }
Say "  Anwendungs-ID:                    $AppId"
Say "  Objekt-ID Unternehmensanwendung:  $ObjectId"

# Hinweis, falls in Entra ID Anwendungsberechtigungen für Microsoft Graph eingetragen sind:
# Sie addieren sich zu den Rechten aus Exchange und würden die Beschränkung auf ein Postfach aufheben.
if (Get-Command az -ErrorAction SilentlyContinue) {
  $graphRoles = (& az ad app permission list --id $AppId --query "[?resourceAppId=='00000003-0000-0000-c000-000000000000'].resourceAccess[] | [?type=='Role'] | length(@)" -o tsv 2>$null)
  if ($graphRoles -and [int]$graphRoles -gt 0) {
    Write-Warning "Für die App-Registrierung sind in Entra ID $graphRoles Anwendungsberechtigung(en) für Microsoft Graph eingetragen. Prüfen Sie unter »API-Berechtigungen«, dass keine davon E-Mail betrifft (Mail.…) – sonst gilt der Zugriff für alle Postfächer."
  }
}

Step 'Anmeldung bei Exchange Online'
if (-not (Get-Module -ListAvailable -Name ExchangeOnlineManagement)) {
  throw 'Das Modul ExchangeOnlineManagement fehlt. Installation: Install-Module -Name ExchangeOnlineManagement -Scope CurrentUser'
}
Import-Module ExchangeOnlineManagement
$connected = $false
try { $connected = [bool](Get-ConnectionInformation | Where-Object { $_.State -eq 'Connected' }) } catch { $connected = $false }
if ($connected) {
  Say '  Bestehende Sitzung wird verwendet.'
} else {
  $inCloudShell = [bool]$env:ACC_CLOUD -or ($env:AZUREPS_HOST_ENVIRONMENT -like 'cloud-shell*')
  if ($Device -or $inCloudShell) {
    Say '  Anmeldung mit Gerätecode: Öffnen Sie die angezeigte Adresse und geben Sie den Code ein.'
    Connect-ExchangeOnline -Device -ShowBanner:$false
  } else {
    Connect-ExchangeOnline -ShowBanner:$false
  }
}

Step "Postfach $Mailbox"
$mb = Get-Mailbox -Identity $Mailbox
Say "  $($mb.DisplayName) <$($mb.PrimarySmtpAddress)> – $($mb.RecipientTypeDetails)"
if ("$($mb.PrimarySmtpAddress)".ToLowerInvariant() -ne $Mailbox.ToLowerInvariant()) {
  Write-Warning "Die angegebene Adresse ist nicht die Hauptadresse des Postfachs. Der ServiceDesk muss mit der Hauptadresse $($mb.PrimarySmtpAddress) eingerichtet sein."
}
$filter = "Guid -eq '$($mb.Guid)'"

Step 'Vorhandener Stand'
$sp = Get-ServicePrincipal | Where-Object { "$($_.AppId)" -eq $AppId }
$scope = Get-ManagementScope | Where-Object { $_.Name -eq $ScopeName }
$assignments = @{}
foreach ($role in $Roles) {
  $assignments[$role] = Get-ManagementRoleAssignment | Where-Object { $_.Name -eq "ServiceDesk $role" }
}
Say ("  Verweis auf den Dienstprinzipal:  " + $(if ($sp) { 'vorhanden' } else { 'fehlt' }))
Say ("  Bereich »$ScopeName«:  " + $(if ($scope) { "vorhanden ($($scope.RecipientFilter))" } else { 'fehlt' }))
foreach ($role in $Roles) {
  Say ("  Rolle Application ${role}:  " + $(if ($assignments[$role]) { 'zugewiesen' } else { 'fehlt' }))
}
if ($scope -and "$($scope.RecipientFilter)" -notmatch [regex]::Escape("$($mb.Guid)")) {
  throw "Der Bereich »$ScopeName« besteht bereits, enthält aber nicht dieses Postfach ($($scope.RecipientFilter)). Wählen Sie mit -ScopeName einen anderen Namen oder berichtigen Sie den Bereich von Hand."
}

$missing = (-not $sp) -or (-not $scope) -or ($Roles | Where-Object { -not $assignments[$_] })
if ($missing -and -not $CheckOnly) {
  Step 'Zugriff erteilen'
  Say "  Die Anwendung »$DisplayName« erhält die Rechte, E-Mails zu lesen, zu bearbeiten und zu senden –"
  Say "  ausschließlich für das Postfach $($mb.PrimarySmtpAddress)."
  if (-not $Yes) {
    $answer = Read-Host '  Jetzt erteilen? [j/N]'
    if ($answer -notmatch '^[jJyY]$') { Say '  Abgebrochen – es wurde nichts verändert.'; return }
  }
  if (-not $sp) {
    New-ServicePrincipal -AppId $AppId -ObjectId $ObjectId -DisplayName $DisplayName | Out-Null
    Say '  Verweis auf den Dienstprinzipal angelegt'
  }
  if (-not $scope) {
    New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $filter | Out-Null
    Say "  Bereich »$ScopeName« angelegt"
  }
  foreach ($role in $Roles) {
    if (-not $assignments[$role]) {
      New-ManagementRoleAssignment -Name "ServiceDesk $role" -App $ObjectId -Role "Application $role" -CustomResourceScope $ScopeName | Out-Null
      Say "  Rolle Application $role zugewiesen"
    }
  }
} elseif ($missing) {
  Say "`n  Es fehlt noch etwas (siehe oben). Ohne -CheckOnly legt das Skript es an."
} else {
  Say "`n  Alles Nötige ist bereits vorhanden."
}

Step 'Prüfung'
$result = Test-ServicePrincipalAuthorization -Identity $ObjectId -Resource "$($mb.PrimarySmtpAddress)"
$result | Format-Table -AutoSize | Out-String | Write-Host
$inScope = @($result | Where-Object { "$($_.InScope)" -eq 'True' -and "$($_.RoleName)" -match 'Mail\.(ReadWrite|Send)$' })
if ($inScope.Count -ge 2) {
  Say '  In Ordnung: Beide Rollen gelten für dieses Postfach.'
  Say '  Bis die Anwendung den Zugriff tatsächlich erhält, können laut Microsoft 30 Minuten bis 2 Stunden vergehen.'
  Say '  Danach im ServiceDesk: Verwaltung → E-Mail → »Verbindung testen«.'
} else {
  Write-Warning 'Die Prüfung zeigt nicht für beide Rollen »InScope: True«. Bitte die Ausgabe oben und docs/MAIL.md, Abschnitt 3.3, vergleichen.'
}
