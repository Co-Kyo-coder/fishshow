#Requires -Version 5.1
# Optional local media tools for the Windows x64 release. Run with -WhatIf to preview.
# FFmpeg links to Gyan's Windows builds at https://ffmpeg.org/download.html
# Digests are pinned from GitHub release assets and Hugging Face LFS metadata.
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$ReleaseDirectory,
    [switch]$SkipFFmpeg,
    [switch]$SkipWhisper,
    [switch]$SkipModel
)

$ErrorActionPreference = 'Stop'
if (!$ReleaseDirectory) { $ReleaseDirectory = Join-Path $PSScriptRoot '..\release' }
$release = [IO.Path]::GetFullPath($ReleaseDirectory)
$target = Join-Path $release 'media-tools'
if (-not $PSCmdlet.ShouldProcess($target, 'Download and verify local transcription components (up to 277 MB)')) {
    return
}
if (-not [Environment]::Is64BitOperatingSystem) {
    throw 'This package requires Windows x64.'
}
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Test-FishShowAsset([string]$Path, [long]$Size, [string]$Sha256) {
    $item = Get-Item -LiteralPath $Path -Force
    return (-not $item.PSIsContainer -and
            -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
            $item.Length -eq $Size -and
            (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash -eq $Sha256)
}

function Save-FishShowAsset([string]$Url, [string]$OutputPath, [long]$Size, [string]$Sha256) {
    $name = [IO.Path]::GetFileName($OutputPath)
    if (Test-Path -LiteralPath $OutputPath) {
        if (-not (Test-FishShowAsset $OutputPath $Size $Sha256)) {
            throw "Invalid cache file. Existing file preserved. $OutputPath"
        }
        Write-Host "Reusing verified $name"
        return
    }
    Write-Host "Downloading $name"
    $pending = Join-Path $stage $name
    $ProgressPreference = 'SilentlyContinue'
    try {
        # Use the system proxy configuration, including Windows desktop proxy settings.
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $pending -TimeoutSec 900 -MaximumRedirection 8
    } catch {
        if (-not (Test-Path -LiteralPath $curl -PathType Leaf)) { throw }
        Write-Host "Retrying with Windows curl. $name"
        & $curl --disable --fail --location --proto '=https' --proto-redir '=https' --max-redirs 8 --connect-timeout 15 --max-time 1200 --max-filesize $Size --output $pending $Url
        if ($LASTEXITCODE -ne 0) {
            throw "Download failed. curl exit code $LASTEXITCODE. Rerun to reuse previous verified downloads."
        }
    }
    if (-not (Test-FishShowAsset $pending $Size $Sha256)) {
        throw "File verification failed. $name"
    }
    [IO.File]::Move($pending, $OutputPath)
}

function Expand-FishShowTools([string]$ArchivePath, [string]$Destination, [string[]]$Names) {
    $archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        foreach ($name in $Names) {
            $entries = @($archive.Entries | Where-Object { $_.Name -eq $name })
            if ($entries.Count -ne 1) {
                throw "Unexpected archive layout for $name"
            }
            # Use only fixed, locally specified output names. Never unpack arbitrary paths.
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], (Join-Path $Destination $name), $false)
        }
    } finally {
        $archive.Dispose()
    }
}

function Publish-FishShowTools([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Destination)) {
        [IO.Directory]::Move($Source, $Destination)
        return
    }
    $dir = Get-Item -LiteralPath $Destination -Force
    if (-not $dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular media-tools directory.'
    }
    # Repair a partial installation without replacing existing tools or models.
    foreach ($item in (Get-ChildItem -LiteralPath $Source -File)) {
        $dest = Join-Path $Destination $item.Name
        if (-not (Test-Path -LiteralPath $dest)) { [IO.File]::Move($item.FullName, $dest) }
    }
}

$releaseDir = [IO.Directory]::CreateDirectory($release)
if ($releaseDir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The release folder cannot be a symbolic link or junction.'
}
$cache = Join-Path $release '.media-downloads-9.1-b5907'
if ([IO.Directory]::CreateDirectory($cache).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The download cache cannot be a symbolic link or junction.'
}
$tempName = '.media-install-' + [Guid]::NewGuid().ToString('N')
$stage = Join-Path $release $tempName
$tools = Join-Path $stage 'media-tools'
$null = New-Item -ItemType Directory -Path $stage
try {
    $null = New-Item -ItemType Directory -Path $tools
    $ffmpeg = Join-Path $cache 'ffmpeg.zip'
    $whisper = Join-Path $cache 'whisper.zip'
    $model = Join-Path $cache 'ggml-base.bin'
    $downloads = @()
    if (-not $SkipFFmpeg) {
        Save-FishShowAsset 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' $ffmpeg 119467219 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
        Expand-FishShowTools $ffmpeg $tools @('ffmpeg.exe','ffprobe.exe')
        $downloads += $ffmpeg
    }
    if (-not $SkipWhisper) {
        Save-FishShowAsset 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip' $whisper 9168428 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
        Expand-FishShowTools $whisper $tools @(
            'whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll',
            'ggml-cpu-x64.dll','ggml-cpu-sse42.dll','ggml-cpu-sandybridge.dll',
            'ggml-cpu-haswell.dll','ggml-cpu-skylakex.dll','ggml-cpu-cannonlake.dll',
            'ggml-cpu-cascadelake.dll','ggml-cpu-icelake.dll','ggml-cpu-alderlake.dll'
        )
        $downloads += $whisper
    }
    if (-not $SkipModel) {
        Save-FishShowAsset 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin' $model 147951465 '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
        [IO.File]::Copy($model, (Join-Path $tools 'ggml-base.bin'), $false)
        $downloads += $model
    }
    Publish-FishShowTools $tools $target
    Write-Host "Installed FishShow media tools in $target"
    # Clean up only the three known downloads after successful installation.
    foreach ($file in $downloads) { Remove-Item -LiteralPath $file }
    if (-not (Get-ChildItem -LiteralPath $cache -Force)) {
        [IO.Directory]::Delete($cache, $false)
    }
} finally {
    $temporary = Get-Item -LiteralPath $stage -Force
    if ($temporary.FullName -eq (Join-Path $release $tempName) -and
        -not ($temporary.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $temporary.FullName -Recurse -Force
    }
}
