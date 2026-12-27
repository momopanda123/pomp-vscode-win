# CLI only. No running editor, development extension, shared profile, or marketplace install.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $CodeCli,
    [Parameter(Mandatory)] [string] $PreviousVersion
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$CodeCli = (Resolve-Path -LiteralPath $CodeCli).Path
$codeRoot = Split-Path -Parent (Split-Path -Parent $CodeCli)
if ($env:VSCODE_PORTABLE -or $env:VSCODE_EXTENSIONS -or $env:VSCODE_IPC_HOOK_CLI -or
    (Test-Path -LiteralPath (Join-Path $codeRoot 'data'))) {
    throw 'Refusing portable or redirected VS Code: it can override the isolated profile.'
}
$package = Get-Content -LiteralPath (Join-Path $root 'extension/package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$id = "$($package.publisher).$($package.name)"
$version = $package.version
if ([version]$PreviousVersion -ge [version]$version) { throw 'Supply a previous release for the upgrade test.' }
$area = Join-Path ([IO.Path]::GetTempPath()) ('pomp-install-' + [guid]::NewGuid().ToString('N'))
$extensions = Join-Path $area 'extensions'
$userData = Join-Path $area 'user'
function Invoke-Cli {
    $output = & $CodeCli --user-data-dir $userData --extensions-dir $extensions --disable-telemetry @args
    if ($LASTEXITCODE -ne 0) { throw "VS Code CLI failed ($LASTEXITCODE): $output" }
    return $output
}
function Assert-Installed([string] $Expected) {
    $actual = @(Invoke-Cli --list-extensions --show-versions | Where-Object { $_ -like "$id@*" })
    if (!$Expected) {
        if ($actual.Count) { throw "Expected an empty POMP profile, got $actual" }
        return
    }
    if ($actual.Count -ne 1 -or $actual[0] -ne "$id@$Expected") { throw "Expected $id@$Expected, got $actual" }
    if ($Expected -ne $version) { return }
    $index = Get-Content -LiteralPath (Join-Path $extensions 'extensions.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $entry = @($index | Where-Object { $_.identifier.id -eq $id })
    if ($entry.Count -ne 1 -or $entry[0].version -ne $Expected) { throw 'Wrong active extension in profile' }
    $dir = Join-Path $extensions $entry[0].relativeLocation
    foreach ($path in 'dist/extension.js', 'bundled/host/Pomp.VSCode.Host.exe', 'bundled/prompt/Pomp.VSCode.Prompt.exe', 'bundled/WebUI/index.html', 'bundled/omp-extension/package.json',
        'bundled/omp-extension/builtin-roles/pomp.md', 'bundled/host/THIRD-PARTY-NOTICES.txt', 'bundled/WebUI/THIRD-PARTY-NOTICES.txt', 'THIRD-PARTY-NOTICES.txt',
        'media/PompCommand.png', 'media/PompIcon.png') {
        if (!(Test-Path -LiteralPath (Join-Path $dir $path) -PathType Leaf)) { throw "Missing installed $path" }
    }
    # The user brings their own omp; a bundled copy must not come back.
    if (Test-Path -LiteralPath (Join-Path $dir 'bundled/omp')) { throw 'The VSIX must not install bundled/omp' }
}
function Install-Pomp([string] $Release) {
    $vsix = Get-Item -LiteralPath (Join-Path $root "artifacts/pomp-vscode-$Release-win32-x64.vsix")
    Invoke-Cli --install-extension $vsix.FullName --force
    Assert-Installed $Release
}
try {
    $null = New-Item -ItemType Directory -Path $userData, $extensions
    Invoke-Cli --version
    Assert-Installed ''
    Install-Pomp $PreviousVersion
    Install-Pomp $version
    Invoke-Cli --uninstall-extension $id
    Assert-Installed ''
    $extensions = Join-Path $area 'clean-extensions'
    $userData = Join-Path $area 'clean-user'
    $null = New-Item -ItemType Directory -Path $userData, $extensions
    Install-Pomp $version
    Invoke-Cli --uninstall-extension $id
    Assert-Installed ''
    Write-Host "PASS: isolated upgrade $PreviousVersion -> $version, clean install, package integrity and both removals."
} finally {
    if (Test-Path -LiteralPath $area) { Remove-Item -LiteralPath $area -Recurse -Force }
}
