# Installs the CalendaWin widget for the current user.
# The package is self-signed: the first time its certificate must be trusted,
# which asks for administrator rights once (UAC prompt).
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$cer = Join-Path $here 'CalendaWin.cer'
$msix = Join-Path $here 'CalendaWin-Widget.msix'

$thumb = (New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $cer).Thumbprint
if (-not (Test-Path "Cert:\LocalMachine\TrustedPeople\$thumb")) {
    Write-Host 'Autorizzo il certificato di CalendaWin (serve conferma amministratore)...'
    $cmd = "Import-Certificate -FilePath '$cer' -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null"
    Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $cmd
    if (-not (Test-Path "Cert:\LocalMachine\TrustedPeople\$thumb")) { throw 'Certificato non installato.' }
}

Write-Host 'Installo il widget...'
Add-AppxPackage -Path $msix -ForceApplicationShutdown -ForceUpdateFromAnyVersion

# Restart the Widgets board so it discovers the new provider
Get-Process Widgets, WidgetBoard -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

Write-Host ''
Write-Host 'Fatto. Apri il pannello Widget (Win+W) -> "+" -> CalendaWin.'
