# Builds the CalendaWin widget provider and packages it as a signed MSIX in ..\dist
#   .\build.ps1 [-Version 1.0.0.0]
param([string]$Version = '1.0.0.0')
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
$dist = Join-Path (Split-Path $here) 'dist'
$publish = Join-Path $here 'bin\publish'
$layout = Join-Path $here 'bin\layout'
$msix = Join-Path $dist 'CalendaWin-Widget.msix'
New-Item -ItemType Directory -Force $dist | Out-Null

# 1. Compile (self-contained .NET, Windows App SDK resolved from the framework package at runtime)
dotnet publish (Join-Path $here 'CalendaWin.Widget.csproj') -c Release -o $publish
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

# 2. Package layout = binaries + manifest + assets
if (Test-Path $layout) { Remove-Item -Recurse -Force $layout }
Copy-Item $publish $layout -Recurse
Copy-Item (Join-Path $here 'Package\*') $layout -Recurse -Force
$manifestPath = Join-Path $layout 'AppxManifest.xml'
[xml]$manifest = Get-Content $manifestPath
$manifest.Package.Identity.Version = $Version
$manifest.Save($manifestPath)

# 3. Tools from the Microsoft.Windows.SDK.BuildTools NuGet package (restored by step 1)
$nuget = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.windows.sdk.buildtools'
$makeappx = Get-ChildItem $nuget -Recurse -Filter makeappx.exe |
    Where-Object { $_.DirectoryName -like '*\x64' } | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw "makeappx.exe not found under $nuget" }
$signtool = Join-Path $makeappx.DirectoryName 'signtool.exe'

& $makeappx.FullName pack /o /d $layout /p $msix
if ($LASTEXITCODE -ne 0) { throw 'makeappx failed' }

# 4. Self-signed certificate (created once, kept in the current user's store)
$cert = Get-ChildItem Cert:\CurrentUser\My |
    Where-Object { $_.Subject -eq 'CN=CalendaWin' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
    Select-Object -First 1
if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=CalendaWin' -FriendlyName 'CalendaWin' `
        -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(5) `
        -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
}
Export-Certificate -Cert $cert -FilePath (Join-Path $dist 'CalendaWin.cer') | Out-Null

& $signtool sign /fd SHA256 /sha1 $cert.Thumbprint /s My $msix
if ($LASTEXITCODE -ne 0) { throw 'signtool failed' }

Copy-Item (Join-Path $here 'install-widget.ps1'), (Join-Path $here 'Installa widget.cmd') $dist -Force
Write-Host "OK: $msix"
