#Requires -Version 5.1

<#

.SYNOPSIS

    Publishes Zilux2 as a ready-to-run portable app under dist\Zilux2.

.DESCRIPTION

    - Builds the web front end (web\dist) unless -SkipWebBuild.

    - Runs dotnet publish (single file, framework-dependent by default).

    - Copies the front end next to the exe as web\ (the host loads <exe>\web).

    - Writes a tiny launcher cmd into the output folder.

    Framework-dependent needs the .NET 10 Desktop Runtime (the SDK machine already has it).

    Use -SelfContained for a fully standalone folder (bigger).

#>

[CmdletBinding()]

param(

    [ValidateSet('Release', 'Debug')]

    [string]$Configuration = 'Release',



    [string]$OutputDirectory,



    [switch]$SelfContained,

    [switch]$SkipWebBuild,



    # 安装包默认不带人声分离模型（6s fp32 约 258 MB）：首次使用时由宿主按需下载。

    # 需要离线包时加 -WithModel，模型会复制到 <out>\models\。

    [switch]$WithModel,

    [switch]$SkipRestore,

    # CUDA/cuDNN 运行库（约 1.9 GB）默认不随包：安装包要小。需要 GPU 六轨分离时加 -WithCuda。
    [switch]$WithCuda,



    # 版本号与更新仓库来源：默认取根目录 Directory.Build.props，CI 用 -Version/-UpdateRepo 覆盖。

    [string]$Version,

    [string]$UpdateRepo

)



$ErrorActionPreference = 'Stop'



$repoRoot = Split-Path -Parent $PSScriptRoot

$project = Join-Path $repoRoot 'src\Zilux2\Zilux2.csproj'

$webDir = Join-Path $repoRoot 'web'

$webDist = Join-Path $webDir 'dist'

if (-not $OutputDirectory) { $OutputDirectory = Join-Path $repoRoot 'dist\Zilux2' }

$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)

$offlineSource = 'E:\aurora-toolchain\nuget'

if ($offlineSource -and -not (Test-Path $offlineSource)) { $offlineSource = $null }



function Resolve-Dotnet {

    $candidates = @('E:\dotnet\dotnet.exe')

    $onPath = Get-Command dotnet -ErrorAction SilentlyContinue

    if ($onPath) { $candidates += $onPath.Source }

    foreach ($candidate in $candidates) {

        if ($candidate -and (Test-Path $candidate)) { return $candidate }

    }

    throw 'dotnet executable not found: expected E:\dotnet\dotnet.exe or dotnet on PATH.'

}



function Resolve-Node {

    $candidates = @(

        'C:\Users\13329\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'

    )

    $onPath = Get-Command node -ErrorAction SilentlyContinue

    if ($onPath) { $candidates += $onPath.Source }

    foreach ($candidate in $candidates) {

        if ($candidate -and (Test-Path $candidate)) { return $candidate }

    }

    return $null

}



# ---- 1) front end ----

if (-not $SkipWebBuild) {

    if (-not (Test-Path (Join-Path $webDir 'package.json'))) {

        throw "web front end not found: $webDir"

    }

    $node = Resolve-Node

    if (-not $node) {

        throw 'node not found; build the front end manually (cd web; pnpm build) or pass -SkipWebBuild.'

    }

    $pnpmMjs = 'C:\Users\13329\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'

    # pnpm on Windows resolves the script shims (tsc.cmd / vite.cmd) through cmd.exe,

    # so node.exe must be on PATH as well, not just given as an absolute path.

    $nodeDir = Split-Path $node -Parent

    $env:PATH = "$nodeDir;$env:PATH"

    Write-Host "web build: $webDir"

    Push-Location $webDir

    try {

        if (Test-Path $pnpmMjs) {

            & $node $pnpmMjs run build

        } else {

            & $node (Join-Path (Split-Path $node) '..\node_modules\npm\bin\npm-cli.js') run build

        }

        if ($LASTEXITCODE -ne 0) { throw "web build failed with exit code $LASTEXITCODE." }

    } finally {

        Pop-Location

    }

}

if (-not (Test-Path (Join-Path $webDist 'index.html'))) {

    throw "web/dist/index.html missing; run the web build first or omit -SkipWebBuild."

}

# 失真频道的 stage.bin 与贴图是运行时 fetch 的静态资源，不经过 Vite 模块图；
# 若 web/public/signal-v5 未纳入版本控制，CI 构建会在不报错的情况下漏掉它们。
$signalAssets = @(
    @{ Name = 'stage.bin'; MinBytes = 10MB },
    @{ Name = 'AvatarPlatform-D.png'; MinBytes = 100KB },
    @{ Name = 'AvatarPlatform-M.png'; MinBytes = 100KB },
    @{ Name = 'AvatarPlatform-N.png'; MinBytes = 100KB },
    @{ Name = 'TV-D.png'; MinBytes = 100KB },
    @{ Name = 'TV-M.png'; MinBytes = 100KB },
    @{ Name = 'TV-N.png'; MinBytes = 100KB }
)
foreach ($asset in $signalAssets) {
    $file = Join-Path $webDist ('signal-v5\' + $asset.Name)
    if (-not (Test-Path $file) -or (Get-Item $file).Length -lt $asset.MinBytes) {
        throw "web/dist/signal-v5/$($asset.Name) missing or too small; 失真频道资源没有进入构建产物。"
    }
}



# ---- 2) dotnet publish ----

if (-not $env:DOTNET_CLI_HOME) {

    $cliHome = 'E:\aurora-toolchain\clihome'

    if (Test-Path $cliHome) { $env:DOTNET_CLI_HOME = $cliHome }

}

if (-not $env:NUGET_PACKAGES) {

    $nugetCache = 'E:\aurora-toolchain\nuget'

    if (Test-Path $nugetCache) { $env:NUGET_PACKAGES = $nugetCache }

}

$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'

$env:DOTNET_NOLOGO = '1'



$dotnet = Resolve-Dotnet

$selfContainedValue = if ($SelfContained) { 'true' } else { 'false' }

# Framework-dependent single-file builds cannot bundle compressed assemblies (NETSDK1176),

# so compression is only added for the self-contained flavor.

$singleFileArgs = @(

    '-p:PublishSingleFile=true',

    '-p:IncludeNativeLibrariesForSelfExtract=true'

)

if ($SelfContained) { $singleFileArgs += '-p:EnableCompressionInSingleFile=true' }

$publishArgs = @(

    'publish', $project,

    '-c', $Configuration,

    '-r', 'win-x64',

    '--self-contained', $selfContainedValue

) + $singleFileArgs + @(

    '-p:DebugType=None',

    '-p:DebugSymbols=false',

    '-o', $OutputDirectory,

    '--nologo', '-v:minimal'

)

if ($SkipRestore) { $publishArgs += '--no-restore' }

if ($Version) {

    $publishArgs += "-p:Version=$Version"

    Write-Host "publish version override: $Version"

}

if ($UpdateRepo) {

    $publishArgs += "-p:ZiluxUpdateRepo=$UpdateRepo"

    Write-Host "publish update repo override: $UpdateRepo"

}



Write-Host "publish: $project -> $OutputDirectory (self-contained=$selfContainedValue)"

& $dotnet @publishArgs

$exitCode = $LASTEXITCODE

if ($exitCode -ne 0 -and -not $SkipRestore -and $offlineSource) {

    Write-Host 'retrying with the offline package source...'

    & $dotnet @publishArgs --source $offlineSource --ignore-failed-sources

    $exitCode = $LASTEXITCODE

}

if ($exitCode -ne 0) { throw "dotnet publish failed with exit code $exitCode." }



# ---- 3) verify + launcher ----

$exe = Join-Path $OutputDirectory 'Zilux2.exe'

if (-not (Test-Path $exe)) { throw "published exe missing: $exe" }

if (-not (Test-Path (Join-Path $OutputDirectory 'web\index.html'))) {

    throw "published web payload missing: $OutputDirectory\web\index.html"

}

# ---- 3a) license payload (AGPL-3.0 requires the license and notices with each distribution) ----

foreach ($doc in @('LICENSE', 'THIRD-PARTY-NOTICES.md')) {

    $docSource = Join-Path $repoRoot $doc

    if (-not (Test-Path $docSource)) { throw "license payload missing: $docSource" }

    Copy-Item $docSource (Join-Path $OutputDirectory $doc) -Force

}



# Trim documentation XML that the WebView2 package dumps next to the exe (not needed at runtime).

Get-ChildItem $OutputDirectory -Filter 'Microsoft.Web.WebView2.*.xml' -File |

    Remove-Item -Force -ErrorAction SilentlyContinue



# ---- 3b) 人声分离模型（可选，6s fp32 约 258 MB）----

# 默认不随包：安装包只留 exe + web，首次用分离时宿主按需下载到 %LOCALAPPDATA%\Zilux2\models\。

# 需要离线包时用 -WithModel 把模型复制进 models\。

$modelName = 'htdemucs_6s_fp32.onnx'

$modelOut = Join-Path $OutputDirectory 'models'

$modelBytes = 0

if ($WithModel) {

    $modelCandidates = @(

        (Join-Path $repoRoot "models\$modelName"),

        (Join-Path $env:LOCALAPPDATA "Zilux2\models\$modelName")

    )

    $modelSource = $modelCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

    if (-not $modelSource) {

        throw "人声分离模型缺失：$modelName。请放到仓库 models\ 或 %LOCALAPPDATA%\Zilux2\models\ 后重新发布。"

    }

    New-Item -ItemType Directory -Force -Path $modelOut | Out-Null

    Copy-Item $modelSource (Join-Path $modelOut $modelName) -Force

    $modelBytes = (Get-Item (Join-Path $modelOut $modelName)).Length

    Write-Host "model: $modelSource (bundled)"

} else {

    if (Test-Path $modelOut) {

        Remove-Item $modelOut -Recurse -Force -ErrorAction SilentlyContinue

    }

    Write-Host "model: skipped (按需下载)"

}



# ---- 3c) CUDA / cuDNN 运行库（放 cuda\ 子目录，别塞根目录：deploy 会逐个哈希根文件）----

# ORT 1.31 的 CUDA EP 需要 cudart 13 + cuBLAS/cuFFT + cuDNN 9。这些 DLL 不能进 exe 根目录，

# 宿主启动时从 <exe>\cuda\ 预载（CudaExecutionProvider），缺一个就自动回落 CPU。

$cudaOut = Join-Path $OutputDirectory 'cuda'

if (-not $WithCuda) {

    if (Test-Path $cudaOut) { Remove-Item $cudaOut -Recurse -Force }

    Write-Host 'cuda: skipped (默认小包；需要 GPU 六轨分离时加 -WithCuda)'

}
else {

$cudaGroups = @(
    @{
        Dir   = Join-Path $repoRoot 'stem-app\venv\Lib\site-packages\torch\lib'
        Files = @('cublas64_12.dll', 'cublasLt64_12.dll', 'cudart64_12.dll',
                  'cufft64_11.dll', 'cufftw64_11.dll',
                  'cudnn64_9.dll', 'cudnn_adv64_9.dll', 'cudnn_cnn64_9.dll',
                  'cudnn_engines_precompiled64_9.dll', 'cudnn_engines_runtime_compiled64_9.dll',
                  'cudnn_graph64_9.dll', 'cudnn_heuristic64_9.dll', 'cudnn_ops64_9.dll')
    }
)
if (Test-Path $cudaOut) { Get-ChildItem $cudaOut -Filter '*.dll' | Remove-Item -Force }

$cudaMissing = @()

$cudaCopied = 0

$cudaBytes = 0L

foreach ($group in $cudaGroups) {

    foreach ($name in $group.Files) {

        $src = Join-Path $group.Dir $name

        if (-not (Test-Path $src)) { $cudaMissing += $src; continue }

        New-Item -ItemType Directory -Force -Path $cudaOut | Out-Null

        Copy-Item $src (Join-Path $cudaOut $name) -Force

        $cudaCopied++

        $cudaBytes += (Get-Item $src).Length

    }

}

if ($cudaMissing.Count -gt 0) {

    throw ("CUDA 运行库缺失（{0} 个）：{1}`n请先准备 torch\lib（CUDA12 + cuDNN9）后重新发布。" -f $cudaMissing.Count, ($cudaMissing -join '; '))

}

Write-Host ("cuda: {0} 个 DLL（{1:N0} bytes）-> {2}" -f $cudaCopied, $cudaBytes, $cudaOut)



}

$launcher = Join-Path $OutputDirectory '启动 Zilux2.cmd'

$launcherBody = "@echo off`r`nstart `"`" `"%~dp0Zilux2.exe`"`r`n"

[IO.File]::WriteAllText($launcher, $launcherBody, (New-Object Text.UTF8Encoding $false))



$exeSize = (Get-Item $exe).Length

$webSize = (Get-ChildItem (Join-Path $OutputDirectory 'web') -Recurse -File | Measure-Object Length -Sum).Sum

Write-Host ("publish ok: {0} ({1:N0} bytes) + web payload {2:N0} bytes + model {3:N0} bytes + cuda {4:N0} bytes" -f $exe, $exeSize, $webSize, $modelBytes, $cudaBytes)

Write-Host "folder: $OutputDirectory"




