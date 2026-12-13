# Optional project-local Windows x64 GNU toolchain. Requires Node.js on PATH.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $project '.build'
New-Item -Force -ItemType Directory $cache | Out-Null

function Get-Verified([string]$url, [string]$name, [string]$sha256) {
    $path = Join-Path $cache $name
    if (!(Test-Path -LiteralPath $path) -or (Get-FileHash $path).Hash -ne $sha256) {
        curl.exe --fail --location --retry 2 --silent --show-error $url -o $path
        if ($LASTEXITCODE) {throw "Download failed: $name"}
    }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $sha256) {throw "SHA-256 mismatch: $name"}
    return $path
}

$setup = Get-Verified 'https://static.rust-lang.org/rustup/archive/1.29.3/x86_64-pc-windows-gnu/rustup-init.exe' 'rustup-init.exe' 'F6289656CE42E1099F3CBC6F10EF6321DFDE54773FAF599DD36FD3B1F07D9103'
$env:CARGO_HOME = Join-Path $cache 'cargo'
$env:RUSTUP_HOME = Join-Path $cache 'rustup'
$env:RUSTUP_INIT_SKIP_PATH_CHECK = 'yes'
& $setup -y --no-modify-path --default-host x86_64-pc-windows-gnu --default-toolchain 1.100.1 --profile minimal
if ($LASTEXITCODE) {throw 'Rust setup failed'}
$env:PATH = "$env:CARGO_HOME/bin;$env:PATH"

$llvm = Get-Verified 'https://github.com/mstorsjo/llvm-mingw/releases/download/20261202/llvm-mingw-20261202-ucrt-x86_64.zip' 'llvm.zip' '89853ceeae5863c9e69b13576d0da910b586aff5b250a3a4c2951cd71b497158'
tar.exe -xf $llvm -C $cache
if ($LASTEXITCODE) {throw 'LLVM extraction failed'}
$npm = Get-Verified 'https://registry.npmjs.org/npm/-/npm-10.9.3.tgz' 'npm.tgz' '7DF781FF358E20E79CD9A51907BC4DACC9238F149A936D997BBB34D4DC0AC002'
$npmDir = Join-Path $cache 'npm'
New-Item -ItemType Directory -Force $npmDir | Out-Null
tar.exe -xf $npm -C $npmDir
if ($LASTEXITCODE) {throw 'npm extraction failed'}
cargo fetch --locked --manifest-path (Join-Path $project 'src-tauri/Cargo.toml') --target x86_64-pc-windows-gnu
if ($LASTEXITCODE) {throw 'Downloading locked Rust dependencies failed'}
