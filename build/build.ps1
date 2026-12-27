[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')] [string] $Configuration = 'Release',
    [string] $ReleaseRepo = 'momopanda123/pomp-vscode-win',
    [switch] $SkipPackage,
    [string] $UpstreamRoot = $env:POMP_UPSTREAM_ROOT
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$extension = Join-Path $root 'extension'
$bundle = Join-Path $extension 'bundled'
$artifacts = Join-Path $root 'artifacts'
function Invoke-Checked([string] $Program, [string[]] $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program $($Arguments -join ' ') failed ($LASTEXITCODE)" }
}
function Build-NodeProject([string] $Directory, [string] $Script) {
    Push-Location -LiteralPath $Directory
    try {
        Invoke-Checked npm.cmd @('ci', '--ignore-scripts')
        Invoke-Checked npm.cmd @('run', $Script)
    } finally { Pop-Location }
}

# Match the imported POMP release without depending on an upstream checkout.
$web = Join-Path $root 'src/Pomp.WebUI'
[xml] $props = Get-Content -LiteralPath (Join-Path $root 'Directory.Build.props') -Raw
$productVersion = $props.Project.PropertyGroup.Version
$release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upstream.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($productVersion -ne $release.version) { throw "Expected imported POMP $($release.version); got $productVersion" }
if ($UpstreamRoot) {
    Invoke-Checked node @((Join-Path $PSScriptRoot 'menu-languages.mjs'), '--check')
    Invoke-Checked node @((Join-Path $PSScriptRoot 'check-upstream.mjs'), $UpstreamRoot)
}
foreach ($dir in $extension, $web) {
    $manifest = Join-Path $dir 'package.json'
    $actual = (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($actual -ne $productVersion) { throw "POMP version mismatch: $manifest (expected $productVersion; got $actual)" }
}

$plugin = Join-Path $root 'src/Pomp.OmpExtension'
Build-NodeProject $web 'build'
Invoke-Checked node @((Join-Path $web 'scripts/bundle-integrity.mjs'), '--verify')
Build-NodeProject $plugin 'build:vendor'

if (Test-Path -LiteralPath $bundle) {
    if ((Get-Item -LiteralPath $bundle).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to stage into a linked directory.' }
    Remove-Item -LiteralPath $bundle -Recurse -Force
}
$null = New-Item -Path $bundle -ItemType Directory
Invoke-Checked dotnet @('publish', (Join-Path $root 'src/Pomp.VSCode.Host'), '-c', $Configuration, '-r', 'win-x64', '--self-contained', 'true', '-o', (Join-Path $bundle 'host'))
if (!(Test-Path -LiteralPath (Join-Path $bundle 'host/Pomp.VSCode.Host.exe') -PathType Leaf)) { throw 'Missing published host.' }
Invoke-Checked dotnet @('build', (Join-Path $root 'src/Pomp.VSCode.Prompt'), '-c', $Configuration, '-o', (Join-Path $bundle 'prompt'))
$hostVersion = [Reflection.AssemblyName]::GetAssemblyName((Join-Path $bundle 'host/Pomp.VSCode.Host.dll')).Version.ToString(3)
if ($hostVersion -ne $productVersion) { throw "POMP version mismatch: published host (expected $productVersion; got $hostVersion)" }
Copy-Item -LiteralPath (Join-Path $web 'dist') -Destination (Join-Path $bundle 'WebUI') -Recurse
Invoke-Checked node @((Join-Path $PSScriptRoot 'generate-notices.mjs'), '--host', (Join-Path $bundle 'host'), (Join-Path $bundle 'host/THIRD-PARTY-NOTICES.txt'), (Join-Path $root 'src/Pomp.Core/YamlDotNet.LICENSE.txt'))
$dest = New-Item -ItemType Directory -Path (Join-Path $bundle 'omp-extension')
foreach ($part in 'package.json','extensions','lib','skills','catalog','teams','schemas','examples','builtin-roles') {
    Copy-Item -LiteralPath (Join-Path $plugin $part) -Destination $dest.FullName -Recurse
}
$vendor = New-Item -ItemType Directory -Path (Join-Path $dest.FullName 'vendor')
foreach ($part in 'rule-deps.mjs', 'LICENSES.md') {
    Copy-Item -LiteralPath (Join-Path $plugin "vendor/$part") -Destination $vendor.FullName
}
Copy-Item -LiteralPath (Join-Path $root 'LICENSE.txt') -Destination $extension -Force
Copy-Item -LiteralPath (Join-Path $root 'README.en.md') -Destination (Join-Path $extension 'README.md') -Force
Copy-Item -LiteralPath (Join-Path $root 'LICENSE.txt') -Destination $bundle
Copy-Item -LiteralPath (Join-Path $root 'src/Pomp.Core/YamlDotNet.LICENSE.txt') -Destination $bundle
Push-Location -LiteralPath $extension
try {
    Invoke-Checked npm.cmd @('ci')
    Invoke-Checked npm.cmd @('run', 'build')
    if (!$SkipPackage) {
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $null = New-Item -ItemType Directory -Path $artifacts -Force

        $baseContentUrl = "https://github.com/$ReleaseRepo/blob/v$productVersion"
        $baseImagesUrl = "https://raw.githubusercontent.com/$ReleaseRepo/v$productVersion"

        $vsix = "../artifacts/pomp-vscode-$productVersion-win32-x64.vsix"
        Invoke-Checked npx.cmd @('--yes', '@vscode/vsce', 'package', '--target', 'win32-x64', '--out', $vsix,
            '--baseContentUrl', $baseContentUrl, '--baseImagesUrl', $baseImagesUrl)
        $package = Get-Item -LiteralPath $vsix
        Write-Host "$($package.FullName): $($package.Length) bytes"
        $zip = [IO.Compression.ZipFile]::OpenRead($package.FullName)
        try {
            foreach ($required in @(
                'extension/LICENSE.txt',
                'extension/readme.md',
                'extension/THIRD-PARTY-NOTICES.txt',
                'extension/bundled/WebUI/THIRD-PARTY-NOTICES.txt',
                'extension/bundled/host/THIRD-PARTY-NOTICES.txt',
                'extension/bundled/host/Pomp.VSCode.Host.exe',
                'extension/bundled/omp-extension/builtin-roles/pomp.md',
                'extension/bundled/prompt/Pomp.VSCode.Prompt.exe'
            )) {
                $entry = $zip.GetEntry($required)
                if (!$entry -or $entry.Length -le 0) { throw "Missing or empty entry in VSIX: $required" }
            }
            foreach ($entry in $zip.Entries) {
                if ($entry.FullName -like 'extension/bundled/omp/*') { throw "VSIX must not bundle omp: $($entry.FullName)" }
            }
            $zip.Entries | Group-Object -Property {
                if ($_.FullName -match '^extension/bundled/([^/]+)/') { $Matches[1] } else { 'extension and metadata' }
            } | ForEach-Object {
                $original = ($_.Group | Measure-Object -Property Length -Sum).Sum
                $compressed = ($_.Group | Measure-Object -Property CompressedLength -Sum).Sum
                Write-Host "  $($_.Name): $original bytes ($compressed compressed)"
            }
        } finally { $zip.Dispose() }
    }
} finally { Pop-Location }
