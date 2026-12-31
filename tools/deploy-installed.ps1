#requires -Version 5.1
<#
    把 dist\Zilux2 的最新构建装到 %LOCALAPPDATA%\Programs\Zilux2（装机版）。
    - exe 用「先改名再拷贝」的方式替换：Windows 允许重命名正在运行的 exe，
      所以不需要先杀进程，旧进程继续活着直到用户重启。
    - web 先补新 assets（文件名带哈希，不会覆盖旧文件），再换 index.html，
      所以正在运行的窗口即使在部署中途重新加载也不会 404。
    - web\remote 与 web\fonts 是装机版自己的东西，一律不碰。
#>
param(
    [string]$Source = 'E:\Zilux2开发\dist\Zilux2',
    [string]$Target = "$env:LOCALAPPDATA\Programs\Zilux2",
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

if (-not (Test-Path (Join-Path $Source 'Zilux2.exe'))) { throw "source exe missing: $Source" }
if (-not (Test-Path (Join-Path $Target 'Zilux2.exe'))) { throw "target exe missing: $Target" }
if (-not (Test-Path (Join-Path $Source 'web\index.html'))) { throw 'source web\index.html missing' }

function Step([string]$Text) { Write-Host "· $Text" }

$running = Get-Process Zilux2 -ErrorAction SilentlyContinue
if ($running) {
    Write-Host ("note: Zilux2 正在运行（PID {0}），exe 用改名方式替换，重启后生效" -f ($running.Id -join ','))
}

# ---- 1) web：备份 → 补 assets → 换 index.html ----
$webTarget = Join-Path $Target 'web'
$webSource = Join-Path $Source 'web'
$webBak = Join-Path $Target "web.bak-$stamp"
Step "backup web -> web.bak-$stamp"
if (-not $DryRun) { Copy-Item $webTarget $webBak -Recurse -Force }
# 备份轮转：只留最近 3 份，否则每部署一次就多一份整站拷贝（曾累积到 2028 份）。
$oldBaks = Get-ChildItem $Target -Filter 'web.bak-*' -Directory | Sort-Object LastWriteTime -Descending
if (-not $DryRun -and $oldBaks.Count -gt 3) { $oldBaks | Select-Object -Skip 3 | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }

$newAssets = Get-ChildItem (Join-Path $webSource 'assets') -File
Step ("copy {0} asset file(s)" -f $newAssets.Count)
if (-not $DryRun) {
    Copy-Item (Join-Path $webSource 'assets\*') (Join-Path $webTarget 'assets') -Force
    Copy-Item (Join-Path $webSource 'index.html') (Join-Path $webTarget 'index.html') -Force
}

# 根目录的独立演示页（public\*.html，如 glass-lab.html）一并同步，不动 index.html 与既有页面。
$extraPages = Get-ChildItem $webSource -File -Filter '*.html' | Where-Object { $_.Name -ne 'index.html' }
if ($extraPages) {
    Step ("sync {0} standalone page(s): {1}" -f $extraPages.Count, ($extraPages.Name -join ', '))
    if (-not $DryRun) { $extraPages | Copy-Item -Destination $webTarget -Force }
}

# 旧 bundle 已无引用：只删装机版 assets 里不在新集合中的文件。
$keep = $newAssets.Name
$stale = Get-ChildItem (Join-Path $webTarget 'assets') -File | Where-Object { $keep -notcontains $_.Name }
Step ("prune {0} stale asset(s): {1}" -f $stale.Count, ($stale.Name -join ', '))
if (-not $DryRun -and $stale) { $stale | Remove-Item -Force }

# fonts 只在源里存在时补（不删目标多出来的）。
$fontSource = Join-Path $webSource 'fonts'
if (Test-Path $fontSource) {
    Step 'sync fonts (additive)'
    if (-not $DryRun) { Copy-Item (Join-Path $fontSource '*') (Join-Path $webTarget 'fonts') -Force -ErrorAction SilentlyContinue }
}

# ---- 2) exe：改名保留旧的可执行文件，再拷新的 ----
$exeTarget = Join-Path $Target 'Zilux2.exe'
$exeBak = Join-Path $Target "Zilux2.exe.bak-$stamp"
Step "rename old exe -> Zilux2.exe.bak-$stamp"
$exeSwapped = $false
if (-not $DryRun) {
    try {
        Move-Item $exeTarget $exeBak -Force -ErrorAction Stop
        Copy-Item (Join-Path $Source 'Zilux2.exe') $exeTarget -Force -ErrorAction Stop
        $exeSwapped = $true
    } catch {
        # exe 被某个进程持有句柄时不要整条部署失败：web 已经换好，纯前端改动仍然生效。
        Write-Host ("warn: exe 被占用，跳过 exe 替换（web 已更新）：" + $_.Exception.Message)
        if ((Test-Path $exeBak) -and -not (Test-Path $exeTarget)) { Move-Item $exeBak $exeTarget -Force }
    }
}
if ($exeSwapped) { Step 'copy new exe' }

# exe 备份同样轮转：只留最近 2 份（单份 700MB+，曾累积 1925 份 / 289GB）。
$exeBaks = Get-ChildItem $Target -Filter 'Zilux2.exe.bak-*' | Sort-Object LastWriteTime -Descending
if (-not $DryRun -and $exeBaks.Count -gt 2) { $exeBaks | Select-Object -Skip 2 | Remove-Item -Force -ErrorAction SilentlyContinue }

# ---- 2b) 官方内置插件包：同步 plugins\*.zplug ----
# 宿主启动时 BundledPlugins.EnsureInstalled 扫 exe 旁的 plugins\*.zplug 安装到用户插件目录；
# 这里把新/变更的包拷过去（同 id 的旧版本官方包删除，避免多版本堆积），下次启动自动装新版。
$pluginSource = Join-Path $Source 'plugins'
$pluginTarget = Join-Path $Target 'plugins'
if (Test-Path $pluginSource) {
    $shippedPlugins = @(Get-ChildItem $pluginSource -File -Filter '*.zplug')
    if ($shippedPlugins.Count -gt 0) {
        $pluginCopied = 0
        $shippedIds = @{}
        $shippedNames = @{}
        foreach ($file in $shippedPlugins) {
            $shippedNames[$file.Name.ToLowerInvariant()] = $true
            if ($file.BaseName -match '^(.*)-(\d+(?:\.\d+){1,3})$') { $shippedIds[$Matches[1].ToLowerInvariant()] = $true }
            $dest = Join-Path $pluginTarget $file.Name
            $same = (Test-Path $dest) -and ((Get-FileHash $dest).Hash -eq (Get-FileHash $file.FullName).Hash)
            if ($same) { continue }
            $pluginCopied++
            if (-not $DryRun) {
                New-Item -ItemType Directory -Force -Path $pluginTarget | Out-Null
                Copy-Item $file.FullName $dest -Force
            }
        }
        $pluginPruned = 0
        if (Test-Path $pluginTarget) {
            foreach ($existing in @(Get-ChildItem $pluginTarget -File -Filter '*.zplug' -ErrorAction SilentlyContinue)) {
                if ($shippedNames.ContainsKey($existing.Name.ToLowerInvariant())) { continue }
                if ($existing.BaseName -match '^(.*)-(\d+(?:\.\d+){1,3})$' -and $shippedIds.ContainsKey($Matches[1].ToLowerInvariant())) {
                    $pluginPruned++
                    if (-not $DryRun) { Remove-Item -LiteralPath $existing.FullName -Force -ErrorAction SilentlyContinue }
                }
            }
        }
        Step ("sync plugins\ ({0} copied, {1} stale pruned)" -f $pluginCopied, $pluginPruned)
    }
}

# ---- 3) 其它根目录文件（native lib 之类）按需补齐 ----
$rootFiles = Get-ChildItem $Source -File | Where-Object { $_.Name -notin @('Zilux2.exe') -and $_.Extension -ne '.cmd' }
foreach ($file in $rootFiles) {
    $dest = Join-Path $Target $file.Name
    $same = (Test-Path $dest) -and ((Get-FileHash $dest).Hash -eq (Get-FileHash $file.FullName).Hash)
    if (-not $same) {
        Step ("sync root file {0}" -f $file.Name)
        if (-not $DryRun) { Copy-Item $file.FullName $dest -Force }
    }
}

# ---- 3b) cuda\ 与 models\ 子目录：按大小 + 修改时间跳过，不做全量哈希（cuda 约 1.6 GB）----
function Sync-Subdirectory {
    param([string]$Name, [switch]$AdditiveOnly)
    $srcDir = Join-Path $Source $Name
    if (-not (Test-Path $srcDir)) { return }
    $dstDir = Join-Path $Target $Name
    if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
    $copied = 0
    $bytes = 0L
    foreach ($file in Get-ChildItem $srcDir -File) {
        $dest = Join-Path $dstDir $file.Name
        $same = (Test-Path $dest) -and
                ((Get-Item $dest).Length -eq $file.Length) -and
                ((Get-Item $dest).LastWriteTimeUtc -eq $file.LastWriteTimeUtc)
        if ($same) { continue }
        Step ("sync {0}\{1}" -f $Name, $file.Name)
        if (-not $DryRun) { Copy-Item $file.FullName $dest -Force }
        $copied++
        $bytes += $file.Length
    }
    if ($copied -gt 0) {
        Write-Host ("  {0}: {1} 个文件（{2:N0} bytes）" -f $Name, $copied, $bytes)
    } elseif (-not $AdditiveOnly) {
        Write-Host ("  {0}: 已是最新" -f $Name)
    }
}

Step 'sync cuda\ (size + mtime)'
Sync-Subdirectory -Name 'cuda'
Step 'sync models\ (additive, size + mtime)'
Sync-Subdirectory -Name 'models' -AdditiveOnly
Step 'sync lyric-align\ (size + mtime)'
Sync-Subdirectory -Name 'lyric-align' -AdditiveOnly

# ---- 4) 校验 ----
if (-not $DryRun) {
    $srcHash = (Get-FileHash (Join-Path $Source 'Zilux2.exe')).Hash
    $dstHash = (Get-FileHash $exeTarget).Hash
    if ($srcHash -ne $dstHash) { throw "exe hash mismatch after copy: $srcHash vs $dstHash" }
    $srcIndex = (Get-FileHash (Join-Path $webSource 'index.html')).Hash
    $dstIndex = (Get-FileHash (Join-Path $webTarget 'index.html')).Hash
    if ($srcIndex -ne $dstIndex) { throw 'index.html hash mismatch after copy' }
    $missing = $newAssets | Where-Object { -not (Test-Path (Join-Path $webTarget ('assets\' + $_.Name))) }
    if ($missing) { throw ("assets missing after copy: " + ($missing.Name -join ', ')) }
    Write-Host ''
    Write-Host ("deployed: {0}" -f $Target)
    Write-Host ("exe      {0}  {1}" -f $srcHash.Substring(0, 16), (Get-Item $exeTarget).VersionInfo.ProductVersion)
    Write-Host ("index    {0}" -f $srcIndex.Substring(0, 16))
    Write-Host ("assets   {0} 个：{1}" -f $newAssets.Count, ($newAssets.Name -join ', '))
    Write-Host ("backup   web.bak-{0} / Zilux2.exe.bak-{0}" -f $stamp)
}
