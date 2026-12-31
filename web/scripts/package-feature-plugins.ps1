$ErrorActionPreference = 'Stop'
# Packs the feature plugins (airplay / desktop capsule / remote / wallpaper) into dist\plugins\<id>-<version>.zplug.
# - Each feature entry (web/src/featureEntries/<name>.ts) is built by Vite; its entry chunk (+ reachable CSS) becomes
#   plugins\<dir>\entry.js, exactly like the lyric effect pipeline.
# - The wallpaper plugin additionally carries its desktop scene bundle (desktop-wallpaper.html + assets from
#   dist-plugin, built with vite.wallpaper.config.ts) so the host can load the desktop layer from the package directory.
$webRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $webRoot
$manifestPath = Join-Path $webRoot 'dist\.vite\manifest.json'
if (-not (Test-Path $manifestPath)) {
    throw 'Build the web app first to generate dist/.vite/manifest.json.'
}
$builtManifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

$featureMap = [ordered]@{
    'airplay'   = 'zilux2.airplay'
    'capsule'   = 'zilux2.desktop.capsule'
    'remote'    = 'zilux2.remote'
    'wallpaper' = 'zilux2.wallpaper'
}

function Get-ReachableCss([string]$key) {
    $assets = New-Object System.Collections.Generic.List[string]
    $seen = New-Object System.Collections.Generic.HashSet[string]
    $stack = New-Object System.Collections.Generic.Stack[string]
    $stack.Push($key)
    while ($stack.Count -gt 0) {
        $current = $stack.Pop()
        if (-not $seen.Add($current)) { continue }
        $property = $builtManifest.PSObject.Properties[$current]
        if ($null -eq $property) { continue }
        $node = $property.Value
        foreach ($css in @($node.css)) {
            if ($css -and -not $assets.Contains([string]$css)) { $assets.Add([string]$css) }
        }
        foreach ($next in @($node.imports)) { if ($next) { $stack.Push([string]$next) } }
        foreach ($next in @($node.dynamicImports)) { if ($next) { $stack.Push([string]$next) } }
    }
    return $assets
}

$outDir = Join-Path $repoRoot 'dist\plugins'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
$packaged = 0

foreach ($name in $featureMap.Keys) {
    $pluginDirName = $featureMap[$name]
    $pluginDir = Join-Path $repoRoot ('plugins\' + $pluginDirName)
    $sourceManifest = Join-Path $pluginDir 'plugin.json'
    if (-not (Test-Path -LiteralPath $sourceManifest)) { throw ('Missing plugin manifest: ' + $sourceManifest) }
    $meta = Get-Content -LiteralPath $sourceManifest -Raw -Encoding UTF8 | ConvertFrom-Json

    $manifestKey = 'src/featureEntries/' + $name + '.ts'
    $nodeProperty = $builtManifest.PSObject.Properties[$manifestKey]
    if ($null -eq $nodeProperty) { throw ('Missing built feature entry chunk for ' + $name) }
    $builtEntry = Join-Path $webRoot ('dist\' + $nodeProperty.Value.file.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $builtEntry)) { throw ('Missing built entry: ' + $builtEntry) }

    # 入口的样式（Vite 拆出的 CSS）内联进 entry.js，装载时注入 <style>（按功能名唯一）。
    $cssTexts = @()
    foreach ($cssAsset in (Get-ReachableCss $manifestKey)) {
        $cssPath = Join-Path $webRoot ('dist\' + ([string]$cssAsset).Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $cssPath)) { throw ('Missing built css: ' + $cssPath) }
        $cssTexts += [System.IO.File]::ReadAllText($cssPath, [System.Text.Encoding]::UTF8)
    }
    $cssJson = ConvertTo-Json -InputObject ($cssTexts -join "`n") -Compress
    $entryText = [System.IO.File]::ReadAllText($builtEntry, [System.Text.Encoding]::UTF8)
    $styleInjector = "`n;(function(){try{var css=$cssJson;if(!css)return;var id='zilux2-feature-style-$name';var old=document.getElementById(id);if(old&&old.parentNode)old.parentNode.removeChild(old);var style=document.createElement('style');style.id=id;style.textContent=css;document.head.appendChild(style);}catch(error){console.warn('[feature-plugin] style injection failed',error);}})();`n"
    [System.IO.File]::WriteAllText((Join-Path $pluginDir 'entry.js'), $entryText + $styleInjector, $utf8NoBom)

    if ($name -eq 'wallpaper') {
        $builtScene = Join-Path $webRoot 'dist-plugin'
        if (-not (Test-Path (Join-Path $builtScene 'desktop-wallpaper.html'))) {
            throw 'Build dist-plugin first with vite.wallpaper.config.ts.'
        }
        # 桌面场景页与资源整体进插件目录（保留刚写好的 entry.js 与 plugin.json）。
        $targetAssets = Join-Path $pluginDir 'assets'
        if (Test-Path -LiteralPath $targetAssets) { Remove-Item -LiteralPath $targetAssets -Recurse -Force }
        Get-ChildItem -LiteralPath $builtScene -Force | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $pluginDir -Recurse -Force
        }
    }

    $staging = Join-Path ([System.IO.Path]::GetTempPath()) ('zilux2-feature-pack-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    try {
        Get-ChildItem -LiteralPath $pluginDir -Force | Copy-Item -Destination $staging -Recurse
        $zip = Join-Path $outDir ($meta.id + '-' + $meta.version + '.zplug')
        $tempZip = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.zip')
        Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $tempZip -CompressionLevel Optimal -Force
        Move-Item -LiteralPath $tempZip -Destination $zip -Force
        # 同一插件只保留当前版本的成品包。
        Get-ChildItem -LiteralPath $outDir -Filter ($meta.id + '-*.zplug') |
            Where-Object { $_.Name -ne ($meta.id + '-' + $meta.version + '.zplug') } |
            Remove-Item -Force
        if ($name -eq 'wallpaper') {
            # 旧版独立桌面壁纸插件已并入「动态壁纸」：不再随发布分发。
            Get-ChildItem -LiteralPath $outDir -Filter 'zilux2.wallpaper.desktop-*.zplug' -ErrorAction SilentlyContinue |
                Remove-Item -Force
        }
        Write-Output $zip
        $packaged++
    }
    finally {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}
Write-Output ('packaged ' + $packaged + ' feature plugins')
