# Builds the Microsoft Store package (desktop app + Widgets board provider) in ..\dist
#   .\build-store.ps1 [-Version 1.0.0.0] [-Sign] [-SkipBuild]
#   -Sign      also signs it with a local self-signed certificate, to install it on this PC for testing
#              (the Store signs the uploaded package itself)
#   -SkipBuild reuses ..\dist\win-unpacked and the last widget build
param([string]$Version = '1.0.0.0', [switch]$Sign, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = $PSScriptRoot
$root = Split-Path $here
$dist = Join-Path $root 'dist'
$bin = Join-Path $here 'bin'
$layout = Join-Path $bin 'layout'
$priRoot = Join-Path $bin 'pri'
$widgetOut = Join-Path $bin 'widget'
$identity = Get-Content (Join-Path $here 'identity.json') -Raw | ConvertFrom-Json

# 1. Desktop app (unpacked Electron build) and widget provider
if (-not $SkipBuild) {
    Push-Location (Join-Path $root 'desktop')
    try {
        npx electron-builder --win dir
        if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
    } finally { Pop-Location }
    dotnet publish (Join-Path $root 'widget\CalendaWin.Widget.csproj') -c Release -o $widgetOut
    if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }
}

# 2. Layout
if (Test-Path $layout) { Remove-Item -Recurse -Force $layout }
if (Test-Path $priRoot) { Remove-Item -Recurse -Force $priRoot }
New-Item -ItemType Directory -Force $layout, $priRoot, (Join-Path $priRoot 'Assets') | Out-Null
Copy-Item (Join-Path $dist 'win-unpacked') (Join-Path $layout 'app') -Recurse
Copy-Item $widgetOut (Join-Path $layout 'widget') -Recurse
Copy-Item (Join-Path $root 'widget\Package\Public') (Join-Path $layout 'Public') -Recurse

# Manifest with the Store identity
[xml]$manifest = Get-Content (Join-Path $here 'AppxManifest.xml')
$manifest.Package.Identity.Name = $identity.name
$manifest.Package.Identity.Publisher = $identity.publisher
$manifest.Package.Identity.Version = $Version
$manifest.Package.Properties.PublisherDisplayName = $identity.publisherDisplayName
$manifest.Save((Join-Path $layout 'AppxManifest.xml'))
$manifest.Save((Join-Path $priRoot 'AppxManifest.xml'))

# 3. Logos in every size Windows asks for, drawn from the app icon
$icon = [System.Drawing.Image]::FromFile((Join-Path $root 'desktop\build\icon.png'))
function New-Logo([string]$name, [int]$w, [int]$h, [double]$fill) {
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'HighQuality'; $g.PixelOffsetMode = 'HighQuality'
    $g.Clear([System.Drawing.Color]::Transparent)
    $s = [int][Math]::Round([Math]::Min($w, $h) * $fill)
    $g.DrawImage($icon, [int](($w - $s) / 2), [int](($h - $s) / 2), $s, $s)
    $bmp.Save((Join-Path $priRoot "Assets\$name"), [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
}
foreach ($scale in 100, 125, 150, 200, 400) {
    $k = $scale / 100
    New-Logo "Square44x44Logo.scale-$scale.png" ([int](44 * $k)) ([int](44 * $k)) 1.0
    New-Logo "Square150x150Logo.scale-$scale.png" ([int](150 * $k)) ([int](150 * $k)) 0.6
    New-Logo "Wide310x150Logo.scale-$scale.png" ([int](310 * $k)) ([int](150 * $k)) 0.6
    New-Logo "StoreLogo.scale-$scale.png" ([int](50 * $k)) ([int](50 * $k)) 1.0
}
foreach ($size in 16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256) {
    New-Logo "Square44x44Logo.targetsize-$size.png" $size $size 1.0
    New-Logo "Square44x44Logo.targetsize-$size`_altform-unplated.png" $size $size 1.0
    New-Logo "Square44x44Logo.targetsize-$size`_altform-lightunplated.png" $size $size 1.0
}
New-Logo "WidgetIcon.png" 96 96 1.0 # read directly by the Widgets board, not through the resource index
$icon.Dispose()
Copy-Item (Join-Path $root 'widget\Package\Assets\Screenshot.png') (Join-Path $priRoot 'Assets')
Copy-Item (Join-Path $here 'Strings') (Join-Path $priRoot 'Strings') -Recurse
Copy-Item (Join-Path $priRoot 'Assets') (Join-Path $layout 'Assets') -Recurse

# 4. Tools from the Microsoft.Windows.SDK.BuildTools NuGet package (restored by the widget build)
$nuget = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.windows.sdk.buildtools'
$makeappx = Get-ChildItem $nuget -Recurse -Filter makeappx.exe |
    Where-Object { $_.DirectoryName -like '*\x64' } | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw "makeappx.exe not found under $nuget" }
$tools = $makeappx.DirectoryName
$makepri = Join-Path $tools 'makepri.exe'
$signtool = Join-Path $tools 'signtool.exe'

# 5. Resource index: scaled logos and the Italian/English texts used by the manifest
$priConfig = Join-Path $bin 'priconfig.xml'
& $makepri createconfig /cf $priConfig /dq en-US_it-IT /pv 10.0.0 /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'makepri createconfig failed' }
& $makepri new /pr $priRoot /cf $priConfig /mn (Join-Path $priRoot 'AppxManifest.xml') /of (Join-Path $layout 'resources.pri') /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'makepri new failed' }

# 6. Package
$msix = Join-Path $dist "CalendaWin-Store-$Version.msix"
& $makeappx.FullName pack /o /d $layout /p $msix | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'makeappx failed' }

if ($Sign) {
    $subject = $identity.publisher
    $cert = Get-ChildItem Cert:\CurrentUser\My |
        Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
        Select-Object -First 1
    if (-not $cert) {
        $cert = New-SelfSignedCertificate -Type Custom -Subject $subject -FriendlyName 'CalendaWin (test)' `
            -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(5) `
            -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
        Write-Warning "New test certificate for $subject : trust it in LocalMachine\TrustedPeople before installing"
    }
    & $signtool sign /fd SHA256 /sha1 $cert.Thumbprint /s My $msix | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'signtool failed' }
}
Write-Host "OK: $msix ($([Math]::Round((Get-Item $msix).Length / 1MB)) MB)"
