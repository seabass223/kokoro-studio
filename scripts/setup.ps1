# Windows setup. The shared devstore configuration owns all cache locations.
[CmdletBinding()]
param(
    [switch]$AllVoices,
    [switch]$Dev,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot

function Assert-KokoroSuccess([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed with exit code $LASTEXITCODE." }
}

function Test-KokoroLayout {
    foreach ($name in 'HF_HOME', 'UV_CACHE_DIR', 'npm_config_cache') {
        $folder = [Environment]::GetEnvironmentVariable($name)
        if (-not $folder -or [IO.Path]::GetPathRoot($folder) -ne 'A:\') {
            throw "Check $name with devstore status, then start a new shell. No cache locations were changed."
        }
    }
    if (Test-Path -LiteralPath '.venv') {
        $link = Get-Item -Force -LiteralPath '.venv'
        if ($link.LinkType -ne 'Junction' -or [IO.Path]::GetPathRoot($link.Target) -ne 'A:\') {
            throw 'Expected .venv to be a devstore junction. Inspect devstore status before installing.'
        }
    }
}

Push-Location -LiteralPath $root
try {
    Get-Command devstore, node, npm.cmd -ErrorAction Stop | Out-Null
    Test-KokoroLayout
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        # uv installed with Python may be outside PATH in a freshly opened shell.
        $binary = python -c 'import uv; print(uv.find_uv_bin())'
        Assert-KokoroSuccess 'Finding uv'
        $env:Path = "$(Split-Path -Parent $binary);$env:Path"
    }
    uv --version
    Assert-KokoroSuccess 'uv'
    node --version
    Assert-KokoroSuccess 'Node'
    if ($CheckOnly) {
        Write-Host 'Preflight passed. No packages or models were installed.'
        return
    }
    if (-not (Test-Path -LiteralPath '.venv')) {
        devstore venv -Python 3.12
    }
    Test-KokoroLayout
    $python = Join-Path $root '.venv\Scripts\python.exe'
    & $python -c 'import struct,sys; assert sys.version_info[:2]==(3,12) and struct.calcsize("P")==8,"Expected 64-bit Python 3.12"'
    Assert-KokoroSuccess 'Checking Python'
    $requirements = if ($Dev) { 'requirements-dev.txt' } else { 'requirements.txt' }
    uv pip install --python $python --requirements $requirements
    Assert-KokoroSuccess 'Installing the engine'
    Push-Location -LiteralPath 'frontend'
    try {
        npm.cmd ci --no-audit --no-fund
        Assert-KokoroSuccess 'Installing frontend dependencies'
        npm.cmd run build
        Assert-KokoroSuccess 'Building the desktop and MCP Apps views'
    } finally {
        Pop-Location
    }
    $fetchArgs = @('fetch')
    if ($AllVoices) { $fetchArgs += '--all-voices' }
    & $python -X utf8 studio.py @fetchArgs
    Assert-KokoroSuccess 'Preparing the shared Kokoro cache'
    & (Join-Path $PSScriptRoot 'build-launcher.ps1')
    & $python -X utf8 studio.py check
    Assert-KokoroSuccess 'Checking the Studio installation'
    devstore status
    Write-Host 'Kokoro Studio is installed.'
} finally {
    Pop-Location
}
