# Run only on a fresh hosted runner. NSIS also writes per-user registry keys.
param([Parameter(Mandatory)][string]$Installer)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'The installer test requires a GitHub-hosted Windows runner.'
}

$setup = (Get-Item -LiteralPath $Installer).FullName
$destination = Join-Path $env:RUNNER_TEMP "Alpine Ty $([guid]::NewGuid())"
$release = Join-Path $PSScriptRoot '../apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/alpty.exe'
# Tauri 2.13 patches the first bundle marker for NSIS, then restores the
# original build output. Only that marker may differ in the installed file.
$expected = @'
from hashlib import sha256
from pathlib import Path
import sys

data = Path(sys.argv[1]).read_bytes()
marker = b'__TAURI_BUNDLE_TYPE_VAR_UNK'
if marker not in data:
    raise SystemExit('Tauri bundle marker missing from release executable')
print(sha256(data.replace(marker, b'__TAURI_BUNDLE_TYPE_VAR_NSS', 1)).hexdigest())
'@ | python - $release
if ($LASTEXITCODE -ne 0 -or $expected -notmatch '^[a-f0-9]{64}$') {
    throw 'Could not verify the expected NSIS payload.'
}
Write-Host "Installer Authenticode status: $((Get-AuthenticodeSignature -FilePath $setup).Status)"

# NSIS requires the unquoted /D= destination to be the last argument.
$install = Start-Process -FilePath $setup -ArgumentList "/S /D=$destination" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "NSIS exited with code $($install.ExitCode)" }
$binary = Join-Path $destination 'alpty.exe'
if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $expected) {
    throw 'Installed executable differs from the release build.'
}
Write-Host "Installed app Authenticode status: $((Get-AuthenticodeSignature -FilePath $binary).Status)"
foreach ($name in 'LICENSE.txt', 'THIRD-PARTY-RUST.txt', 'THIRD-PARTY-UI.txt') {
    if ((Get-Item -LiteralPath (Join-Path $destination $name)).Length -eq 0) {
        throw "Empty resource: $name"
    }
}

$app = Start-Process -FilePath $binary -WorkingDirectory $destination -PassThru
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $filter = "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
    do {
        if ($app.WaitForExit(1000)) { throw "App exited during startup with code $($app.ExitCode)" }
        $app.Refresh()
        $webview = Get-CimInstance Win32_Process -Filter $filter
        if ($app.MainWindowHandle -ne [IntPtr]::Zero -and $webview -and $app.Responding) {
            if ($app.WaitForExit(5000)) { throw "App exited with code $($app.ExitCode)" }
            $app.Refresh()
            if ($app.Responding -and $app.MainWindowHandle -ne [IntPtr]::Zero -and
                (Get-CimInstance Win32_Process -Filter $filter)) {
                Write-Host 'Installed app has a responsive main window and a live WebView2 child.'
                return
            }
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Timed out waiting for a responsive main window and WebView2.'
} finally {
    if (-not $app.HasExited) {
        [void]$app.CloseMainWindow()
        if (-not $app.WaitForExit(5000)) { $app.Kill($true) }
    }
    $app.Dispose()
}
