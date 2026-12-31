$ErrorActionPreference = 'Stop'
$webRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $webRoot
$built = Join-Path $webRoot 'dist-plugin'
$manifest = Join-Path $repoRoot 'plugins\wallpaper.desktop\plugin.json'
if (-not (Test-Path (Join-Path $built 'desktop-wallpaper.html'))) {
    throw 'Build dist-plugin first with vite.wallpaper.config.ts.'
}
$meta = Get-Content $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$outDir = Join-Path $repoRoot 'dist\plugins'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$staging = Join-Path ([System.IO.Path]::GetTempPath()) ('zilux2-wallpaper-pack-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null
try {
    Copy-Item -Path (Join-Path $built '*') -Destination $staging -Recurse
    Copy-Item -LiteralPath $manifest -Destination (Join-Path $staging 'plugin.json')
    $zip = Join-Path $outDir ($meta.id + '-' + $meta.version + '.zplug')
    $tempZip = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.zip')
    Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $tempZip -CompressionLevel Optimal -Force
    Move-Item -LiteralPath $tempZip -Destination $zip -Force
    Write-Output $zip
}
finally {
    Remove-Item -LiteralPath $staging -Recurse -Force
}
