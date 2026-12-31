$ErrorActionPreference = 'Stop'
$webRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $webRoot
$manifestPath = Join-Path $webRoot 'dist\.vite\manifest.json'
if (-not (Test-Path $manifestPath)) {
    throw 'Build the web app first to generate dist/.vite/manifest.json.'
}
$builtManifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$entries = @($builtManifest.PSObject.Properties | Where-Object { $_.Name -like 'src/pluginEntries/*.ts' })
if ($entries.Count -eq 0) {
    throw 'No lyric effect entry chunks were found in the Vite manifest.'
}

$outDir = Join-Path $repoRoot 'dist\plugins'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# 插件入口从插件包里的 entry.js 以 Blob 加载，Vite 给入口 chunk 拆出来的 CSS 不会自动生效；
# 这里沿 manifest 的 imports / dynamicImports 收集入口能到达的全部 CSS（入口自己的 + 共享 chunk 的）。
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

$packaged = 0
foreach ($entry in $entries) {
    $id = [System.IO.Path]::GetFileNameWithoutExtension($entry.Name)
    $sourceManifest = Join-Path $repoRoot ('plugins\lyric.effect.' + $id + '\plugin.json')
    if (-not (Test-Path -LiteralPath $sourceManifest)) { throw ('Missing plugin manifest: ' + $sourceManifest) }
    $builtEntry = Join-Path $webRoot ('dist\' + $entry.Value.file.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $builtEntry)) { throw ('Missing built entry: ' + $builtEntry) }
    $meta = Get-Content -LiteralPath $sourceManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($meta.entry -ne 'entry.js') { throw ('Unexpected plugin entry name for ' + $id) }

    # 效果自己的样式（舞台 / 设置面板）随插件包一起安装：CSS 文本内联进 entry.js，装载时注入 <style>（按效果 id 唯一）。
    $cssTexts = @()
    foreach ($cssAsset in (Get-ReachableCss $entry.Name)) {
        $cssPath = Join-Path $webRoot ('dist\' + ([string]$cssAsset).Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $cssPath)) { throw ('Missing built css: ' + $cssPath) }
        $cssTexts += [System.IO.File]::ReadAllText($cssPath, [System.Text.Encoding]::UTF8)
    }
    $cssJson = ConvertTo-Json -InputObject ($cssTexts -join "`n") -Compress
    $entryText = [System.IO.File]::ReadAllText($builtEntry, [System.Text.Encoding]::UTF8)
    $styleInjector = "`n;(function(){try{var css=$cssJson;if(!css)return;var id='zilux2-lyric-effect-style-$id';var old=document.getElementById(id);if(old&&old.parentNode)old.parentNode.removeChild(old);var style=document.createElement('style');style.id=id;style.textContent=css;document.head.appendChild(style);}catch(error){console.warn('[lyric-effect] style injection failed',error);}})();`n"

    $staging = Join-Path ([System.IO.Path]::GetTempPath()) ('zilux2-lyric-pack-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    try {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText((Join-Path $staging 'entry.js'), $entryText + $styleInjector, $utf8NoBom)
        Copy-Item -LiteralPath $sourceManifest -Destination (Join-Path $staging 'plugin.json')
        $fontLicense = Join-Path (Split-Path -Parent $sourceManifest) 'ARPHICPL.TXT'
        if (Test-Path -LiteralPath $fontLicense) { Copy-Item -LiteralPath $fontLicense -Destination $staging }
        $zip = Join-Path $outDir ($meta.id + '-' + $meta.version + '.zplug')
        $tempZip = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.zip')
        Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $tempZip -CompressionLevel Optimal -Force
        Move-Item -LiteralPath $tempZip -Destination $zip -Force
        # 同一效果只保留当前版本的成品包，旧版本（薄壳包或历史版本）不再随发布分发。
        Get-ChildItem -LiteralPath $outDir -Filter ($meta.id + '-*.zplug') |
            Where-Object { $_.Name -ne ($meta.id + '-' + $meta.version + '.zplug') } |
            Remove-Item -Force
        Write-Output $zip
        $packaged++
    }
    finally {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}
Write-Output ('packaged ' + $packaged + ' lyric effect plugins')

# 已下线/移除的效果不再随构建分发：清掉 dist\plugins 里生成器已不再产出的官方歌词效果包。
$currentEffectIds = @($entries | ForEach-Object { 'zilux2.lyric.effect.' + [System.IO.Path]::GetFileNameWithoutExtension($_.Name) })
Get-ChildItem -LiteralPath $outDir -Filter 'zilux2.lyric.effect.*.zplug' | Where-Object {
    $stem = $_.Name -replace '-\d+(\.\d+)*\.zplug$', ''
    $currentEffectIds -notcontains $stem
} | Remove-Item -Force

