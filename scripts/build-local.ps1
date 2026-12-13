[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
    $localBuild = (Resolve-Path '.build').Path
    $env:CARGO_HOME = Join-Path $localBuild 'cargo'
    $env:RUSTUP_HOME = Join-Path $localBuild 'rustup'
    $compiler = (Resolve-Path '.build/llvm-mingw*/bin').Path
    $env:PATH = "$compiler;$env:CARGO_HOME/bin;$env:PATH"
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = Join-Path $compiler 'x86_64-w64-mingw32-gcc.exe'
    $env:CC = 'x86_64-w64-mingw32-gcc'
    $env:CXX = 'x86_64-w64-mingw32-g++'
    $env:AR = 'x86_64-w64-mingw32-ar'
    $env:RUSTFLAGS = '-C link-self-contained=yes'
    $env:npm_config_cache = Join-Path $localBuild 'npm-cache'
    if (!(Test-Path 'node_modules/.package-lock.json')) {
        node .build/npm/package/bin/npm-cli.js ci --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'npm ci failed' }
    }
    node .build/npm/package/bin/npm-cli.js run build
    if ($LASTEXITCODE) { throw 'Frontend build failed' }
    cargo test --release --locked --offline --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE) { throw 'Core tests failed' }
    cargo build --release --locked --offline --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE) { throw 'Desktop build failed' }
} finally {
    Pop-Location
}
