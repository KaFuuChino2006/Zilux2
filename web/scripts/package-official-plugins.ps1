$ErrorActionPreference = 'Stop'
# Packs plugins\zilux2.platform.*, plugins\zilux2.home.* and plugins\zilux2.desktop.* into dist\plugins\<id>-<version>.zplug (zip).
# The host's BundledPlugins.EnsureInstalled installs these into the user's plugin directory on startup.
$webRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $webRoot
$outDir = Join-Path $repoRoot 'dist\plugins'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$pluginsRoot = Join-Path $repoRoot 'plugins'
$dirs = Get-ChildItem -LiteralPath $pluginsRoot -Directory | Where-Object {
    $_.Name -like 'zilux2.platform.*' -or $_.Name -like 'zilux2.home.*' -or $_.Name -like 'zilux2.desktop.*'
}
if ($dirs.Count -eq 0) {
    throw 'No official plugins found under plugins\zilux2.platform.* / plugins\zilux2.home.*; run node scripts/build-official-plugins.mjs first.'
}

# Official plugins are always repacked in full: drop stale official archives from dist\plugins first
# so an old version (for example 1.0.0 with the pre-dependency contract) is never shipped alongside the new one.
$stale = @(Get-ChildItem -LiteralPath $outDir -File -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -like 'zilux2.platform.*.zplug' -or $_.Name -like 'zilux2.home.*.zplug' -or $_.Name -like 'zilux2.desktop.*.zplug'
})
foreach ($staleFile in $stale) {
    Remove-Item -LiteralPath $staleFile.FullName -Force
}

$packaged = 0
foreach ($dir in $dirs) {
    $sourceManifest = Join-Path $dir.FullName 'plugin.json'
    $sourceEntry = Join-Path $dir.FullName 'entry.js'
    if (-not (Test-Path -LiteralPath $sourceManifest)) { throw ('Missing plugin manifest: ' + $sourceManifest) }
    if (-not (Test-Path -LiteralPath $sourceEntry)) { throw ('Missing plugin entry: ' + $sourceEntry) }
    $meta = Get-Content -LiteralPath $sourceManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($meta.entry -ne 'entry.js') { throw ('Unexpected plugin entry name for ' + $dir.Name) }

    $staging = Join-Path ([System.IO.Path]::GetTempPath()) ('zilux2-official-pack-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    try {
        Copy-Item -LiteralPath $sourceEntry -Destination (Join-Path $staging 'entry.js')
        Copy-Item -LiteralPath $sourceManifest -Destination (Join-Path $staging 'plugin.json')
        $zip = Join-Path $outDir ($meta.id + '-' + $meta.version + '.zplug')
        $tempZip = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.zip')
        Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $tempZip -CompressionLevel Optimal -Force
        Move-Item -LiteralPath $tempZip -Destination $zip -Force
        Write-Output $zip
        $packaged++
    }
    finally {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}
Write-Output ('packaged ' + $packaged + ' official plugins')
