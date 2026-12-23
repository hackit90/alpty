# Run with pwsh on a fresh, disposable GitHub Windows-2025 x64 runner.
param(
    [Parameter(Mandatory)][string]$Installer,
    [ValidateNotNullOrEmpty()][string]$ExpectedPublisher
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# Check Windows itself. The image label changes with the Visual Studio release.
if (-not $IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64' -or
    (Get-CimInstance Win32_OperatingSystem).Caption -notmatch 'Windows Server 2025') {
    throw 'The MSI test requires a fresh GitHub-hosted Windows-2025 x64 runner.'
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'The per-machine MSI test requires an elevated runner.'
}

function Assert-TrustedSignature([string]$Path, [string]$Label) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        $null -eq $signature.SignerCertificate -or
        $null -eq $signature.TimeStamperCertificate) {
        throw "$Label must have a valid, timestamped Authenticode signature."
    }
    $name = $signature.SignerCertificate.GetNameInfo(
        [Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if (-not [string]::Equals($name, $ExpectedPublisher, [StringComparison]::Ordinal)) {
        throw "$Label signer does not match the expected publisher."
    }
    # Use Windows trust roots and online revocation checks. No certificate or
    # subject details are printed. This release gate requires currently valid chains.
    foreach ($entry in @(
        @{ Certificate = $signature.SignerCertificate; Usage = '1.3.6.1.5.5.7.3.3' },
        @{ Certificate = $signature.TimeStamperCertificate; Usage = '1.3.6.1.5.5.7.3.8' }
    )) {
        $chain = [Security.Cryptography.X509Certificates.X509Chain]::new()
        try {
            $chain.ChainPolicy.RevocationMode = 'Online'
            $chain.ChainPolicy.RevocationFlag = 'ExcludeRoot'
            $chain.ChainPolicy.VerificationFlags = 'NoFlag'
            $chain.ChainPolicy.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(30)
            [void]$chain.ChainPolicy.ApplicationPolicy.Add([Security.Cryptography.Oid]::new($entry.Usage))
            if (-not $chain.Build($entry.Certificate)) {
                throw "$Label certificate chain is not trusted by Windows."
            }
        } finally {
            $chain.Dispose()
        }
    }
    Write-Host "$Label signature, timestamp, publisher and Windows trust chains verified."
}

$setup = (Get-Item -LiteralPath $Installer).FullName
if ([IO.Path]::GetExtension($setup) -ne '.msi') { throw 'Expected one MSI installer.' }
if ($PSBoundParameters.ContainsKey('ExpectedPublisher')) {
    Assert-TrustedSignature $setup 'Installer'
}
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../apps/desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = [version]$config.version
$engine = New-Object -ComObject WindowsInstaller.Installer
$database = $engine.OpenDatabase($setup, 0) # MSIDBOPEN_READONLY
$properties = @{}
$view = $null
try {
    $view = $database.OpenView('SELECT `Property`, `Value` FROM `Property`')
    try {
        $view.Execute()
        while ($null -ne ($record = $view.Fetch())) {
            $properties[$record.StringData(1)] = $record.StringData(2)
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($record)
        }
    } finally {
        if ($null -ne $view) {
            $view.Close()
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)
        }
    }
} finally {
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($database)
}
$productCode = $properties['ProductCode']
if ($productCode -notmatch '^\{[0-9A-Fa-f-]{36}\}$' -or
    $properties['ProductName'] -ne $config.productName -or
    [version]$properties['ProductVersion'] -ne $version -or
    $properties['Manufacturer'] -ne $config.bundle.publisher -or
    $properties['UpgradeCode'].Trim('{}') -ne $config.bundle.windows.wix.upgradeCode) {
    throw 'MSI product metadata does not match the checked-out release.'
}

# Tauri CLI 2.13.1 uses perMachine + ProgramFiles64Folder for x64, and
# ARPINSTALLLOCATION=[INSTALLDIR]. Test that default, without a path override:
# https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-bundler/src/bundle/windows/msi/main.wxs
$destination = Join-Path $env:ProgramW6432 $config.productName
$binary = Join-Path $destination 'alpty.exe'
$registryKeys = @(
    "HKLM:\Software\$($config.bundle.publisher)\$($config.productName)",
    "HKLM:\Software\WOW6432Node\$($config.bundle.publisher)\$($config.productName)",
    "HKCU:\Software\$($config.bundle.publisher)\$($config.productName)",
    "HKCU:\Software\WOW6432Node\$($config.bundle.publisher)\$($config.productName)"
)
$shortcuts = @(
    (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) "$($config.productName).lnk"),
    (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) $config.productName)
)
$protectedPaths = @($destination) + $registryKeys + $shortcuts + @(
    (Join-Path $env:APPDATA $config.identifier),
    (Join-Path $env:LOCALAPPDATA $config.identifier)
)
if ($engine.RelatedProducts($properties['UpgradeCode']).Count -gt 0 -or
    $engine.ProductState($productCode) -ne -1 -or
    @($protectedPaths | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0 -or
    @(Get-Process -Name alpty -ErrorAction SilentlyContinue).Count -gt 0) {
    throw 'Existing Alpine Ty installation, process or app data found; use a fresh runner.'
}

$expected = $null
if (-not $PSBoundParameters.ContainsKey('ExpectedPublisher')) {
    $release = Join-Path $PSScriptRoot '../apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/alpty.exe'
    # Tauri patches the FIRST marker, then restores the release build output:
    # https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.1/crates/tauri-bundler/src/bundle.rs
    $expected = @'
from hashlib import sha256
from pathlib import Path
import sys

data = Path(sys.argv[1]).read_bytes()
marker = b'__TAURI_BUNDLE_TYPE_VAR_UNK'
if marker not in data:
    raise SystemExit('Tauri bundle marker missing from release executable')
print(sha256(data.replace(marker, b'__TAURI_BUNDLE_TYPE_VAR_MSI', 1)).hexdigest())
'@ | python - $release
    if ($LASTEXITCODE -ne 0 -or $expected -notmatch '^[a-f0-9]{64}$') {
        throw 'Could not verify the expected MSI payload.'
    }
}

$app = $null
$installAttempted = $false
$failure = $null
$cleanupFailures = [Collections.Generic.List[string]]::new()
try {
    $installAttempted = $true
    $install = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList "/i `"$setup`" /qn /norestart REBOOT=ReallySuppress" -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "MSI install exited with code $($install.ExitCode); a reboot is not accepted by this smoke test." }
    if ($engine.ProductState($productCode) -ne 5) { throw 'MSI product is not installed locally.' }
    $registeredPath = $engine.ProductInfo($productCode, 'InstallLocation')
    if ([string]::IsNullOrWhiteSpace($registeredPath) -or
        [IO.Path]::GetFullPath($registeredPath).TrimEnd('\') -ne $destination.TrimEnd('\')) {
        throw 'MSI registered an unexpected installation directory.'
    }
    $file = Get-Item -LiteralPath $binary
    if ($file.Length -eq 0 -or $file.VersionInfo.ProductName -ne $config.productName -or
        [version]$file.VersionInfo.ProductVersion -ne $version) {
        throw 'Installed executable is empty or has an unexpected product name or version.'
    }
    if ($PSBoundParameters.ContainsKey('ExpectedPublisher')) {
        Assert-TrustedSignature $binary 'Installed app'
    } elseif ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $expected) {
        throw 'Installed executable differs from the once-MSI-patched release build.'
    }
    foreach ($name in 'LICENSE.txt', 'THIRD-PARTY-RUST.txt', 'THIRD-PARTY-UI.txt') {
        if ((Get-Item -LiteralPath (Join-Path $destination $name)).Length -eq 0) {
            throw "Empty resource: $name"
        }
    }
    $app = Start-Process -FilePath $binary -WorkingDirectory $destination -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $filter = "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
    $ready = $false
    do {
        if ($app.WaitForExit(1000)) { throw "App exited during startup with code $($app.ExitCode)" }
        $app.Refresh()
        if ($app.MainWindowHandle -ne [IntPtr]::Zero -and $app.Responding -and
            (Get-CimInstance Win32_Process -Filter $filter)) {
            if ($app.WaitForExit(5000)) { throw "App exited with code $($app.ExitCode)" }
            $app.Refresh()
            if ($app.Responding -and $app.MainWindowHandle -ne [IntPtr]::Zero -and
                (Get-CimInstance Win32_Process -Filter $filter)) {
                $ready = $true
                break
            }
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $ready) { throw 'Timed out waiting for a responsive main window and WebView2.' }
    Write-Host 'MSI payload, resources, version, responsive main window and live WebView2 child verified.'
} catch {
    $failure = $_
} finally {
    if ($null -ne $app) {
        try {
            if (-not $app.HasExited) {
                [void]$app.CloseMainWindow()
                if (-not $app.WaitForExit(15000)) { throw 'App did not close gracefully.' }
            }
        } catch {
            $cleanupFailures.Add('App did not close gracefully; no process was forcibly terminated.')
        } finally {
            $app.Dispose()
        }
    }
    if ($installAttempted) {
        try {
            # Also runs after partial install/startup failure. Never delete files,
            # registry entries or app data manually. Do not let Restart Manager kill apps.
            $uninstall = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList "/x $productCode /qn /norestart REBOOT=ReallySuppress MSIRESTARTMANAGERCONTROL=Disable" -Wait -PassThru
            if ($uninstall.ExitCode -ne 0 -and -not ($uninstall.ExitCode -eq 1605 -and $null -ne $failure)) {
                throw "MSI uninstall exited with code $($uninstall.ExitCode)."
            }
            if ($engine.ProductState($productCode) -ne -1 -or
                @((@($destination) + $registryKeys + $shortcuts) | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0) {
                throw 'MSI uninstall left product registration, installed files or shortcuts behind.'
            }
            Write-Host 'Silent MSI uninstall verified; app data remains for runner disposal.'
        } catch {
            $cleanupFailures.Add($_.Exception.Message)
        }
    }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($engine)
}
if ($null -ne $failure) {
    foreach ($message in $cleanupFailures) { Write-Warning $message }
    throw $failure
}
if ($cleanupFailures.Count -gt 0) { throw ($cleanupFailures -join ' ') }
