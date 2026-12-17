$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# 1. Build optimized Rust WASM binary
$env:RUSTFLAGS = '--cfg getrandom_backend="wasm_js"'
cargo build -p folio-wasm --target wasm32-unknown-unknown --release

# 2. Ensure matching wasm-bindgen CLI binary exists
$ver = (Select-String -Path "$root\Cargo.lock" -Pattern 'name = "wasm-bindgen"' -Context 0,1 |
    ForEach-Object { $_.Context.PostContext[0] }) -replace '.*"(.*)".*', '$1'
$toolsDir = "$root\.tools\wasm-bindgen-$ver"
$wbExe = "$toolsDir\wasm-bindgen.exe"

if (!(Test-Path $wbExe)) {
    New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
    $url = "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$ver/wasm-bindgen-$ver-x86_64-pc-windows-msvc.tar.gz"
    $tgz = "$toolsDir\wb.tar.gz"
    Write-Host "Downloading wasm-bindgen $ver..."
    Invoke-WebRequest -Uri $url -OutFile $tgz
    tar -xzf $tgz -C $toolsDir --strip-components=1
    Remove-Item $tgz
}

# 3. Generate JS + TypeScript bindings into web/src/wasm-pkg
$outDir = "$root\web\src\wasm-pkg"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
& $wbExe --target web --out-dir $outDir "$root\target\wasm32-unknown-unknown\release\folio_wasm.wasm"

Write-Host "WASM build complete -> $outDir"
