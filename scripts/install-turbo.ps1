# Optional multilingual whisper.cpp model. Keep the installed Base model.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path (Split-Path -Parent $PSScriptRoot) 'release'
$dir = Join-Path $root 'media-tools'
foreach ($folder in @($root, $dir)) {
    $item = Get-Item -LiteralPath $folder -Force
    if (-not $item.PSIsContainer -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Expected a regular release/media-tools directory.'
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $dir 'whisper-cli.exe') -PathType Leaf)) {
    throw 'Install whisper.cpp first with scripts/install-media.ps1.'
}
$name = 'ggml-large-v3-turbo-q5_0.bin'
$url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + $name
$hash = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2'
$dest = Join-Path $dir $name
function Test-FishShowTurboModel([string]$Path) {
    $file = Get-Item -LiteralPath $Path -Force
    return (-not $file.PSIsContainer -and -not ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        $file.Length -eq 574041195 -and (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $hash)
}
if (Test-Path -LiteralPath $dest) {
    if (-not (Test-FishShowTurboModel $dest)) { throw 'Existing Turbo model differs, file preserved.' }
    Write-Output 'Verified existing Turbo model.'
    return
}
$pending = Join-Path $dir ('turbo-' + [guid]::NewGuid().ToString('N') + '.part')
try {
    Write-Output 'Downloading multilingual Whisper large-v3-turbo Q5 (574 MB)...'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $pending -TimeoutSec 1200 -MaximumRedirection 8
    if (-not (Test-FishShowTurboModel $pending)) { throw 'Invalid Turbo model size or SHA256.' }
    [IO.File]::Move($pending, $dest)
    Write-Output 'Verified and installed Turbo. Base remains available.'
} finally {
    if (Test-Path -LiteralPath $pending -PathType Leaf) {
        [IO.File]::Delete($pending)
    }
}
