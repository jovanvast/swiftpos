<#
.SYNOPSIS
    Swift POS — Full build pipeline (quality gate + icons + packaging).

.DESCRIPTION
    1. Clean previous artifacts
    2. Lint
    3. Test
    4. Generate platform icons from build/icon-source.png (if present)
    5. Package with electron-builder

.PARAMETER Platform
    Target platform: win, mac, linux, or all.
    Default: win

.PARAMETER SkipTests
    Skip lint and test steps (for quick rebuilds).

.PARAMETER SkipClean
    Don't delete the dist/ folder before building.

.EXAMPLE
    .\build.ps1                    # Windows build with full QA
    .\build.ps1 -Platform linux    # Linux AppImage
    .\build.ps1 -SkipTests         # Quick rebuild (no lint/test)
    .\build.ps1 -Platform all      # All platforms
#>
param(
    [ValidateSet("win","mac","linux","all")]
    [string]$Platform = "win",
    [switch]$SkipTests,
    [switch]$SkipClean
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

function Write-Step { param([string]$msg) Write-Host "`n>> $msg" -ForegroundColor Cyan }
function Write-Ok   { param([string]$msg) Write-Host "   OK: $msg" -ForegroundColor Green }
function Write-Fail { param([string]$msg) Write-Host "   FAIL: $msg" -ForegroundColor Red }

# ── 1. Clean ──────────────────────────────────────────────────
if (-not $SkipClean) {
    Write-Step "Cleaning dist/"
    if (Test-Path "dist") { Remove-Item -Recurse -Force "dist" }
    Write-Ok "dist/ removed"
}

# ── 2. Lint ───────────────────────────────────────────────────
if (-not $SkipTests) {
    Write-Step "Linting..."
    npm run lint
    if ($LASTEXITCODE -ne 0) { Write-Fail "Lint failed"; exit 1 }
    Write-Ok "Lint passed"

    # ── 3. Tests ──────────────────────────────────────────────
    Write-Step "Running tests..."
    npm test
    if ($LASTEXITCODE -ne 0) { Write-Fail "Tests failed"; exit 1 }
    Write-Ok "All tests passed"
}

# ── 4. Generate icons from source ─────────────────────────────
$srcPng = Join-Path "build" "icon-source.png"
$iconsScript = Join-Path "build" "generate-icons.cjs"

if (Test-Path $srcPng) {
    Write-Step "Generating icons from build/icon-source.png"

    $genScript = @"
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

(async () => {
  const src = path.join(__dirname, 'icon-source.png');

  // --- ICO (Windows: 16,32,48,64,128,256) ---
  const sizes = [16, 32, 48, 64, 128, 256];
  const buffers = await Promise.all(sizes.map(s => sharp(src).resize(s, s).png().toBuffer()));
  const icoHeader = Buffer.alloc(6);
  icoHeader.writeUInt16LE(0, 0);
  icoHeader.writeUInt16LE(1, 2);
  icoHeader.writeUInt16LE(sizes.length, 4);
  let offset = 6 + sizes.length * 16;
  const entries = [];
  for (let i = 0; i < sizes.length; i++) {
    const e = Buffer.alloc(16);
    const w = sizes[i] >= 256 ? 0 : sizes[i];
    e.writeUInt8(w, 0); e.writeUInt8(w, 1); e.writeUInt8(0, 2); e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(buffers[i].length, 8); e.writeUInt32LE(offset, 12);
    entries.push(e); offset += buffers[i].length;
  }
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([icoHeader, ...entries, ...buffers]));
  console.log('  icon.ico');

  // --- PNG 512x512 (Linux) ---
  await sharp(src).resize(512, 512).png().toFile(path.join(__dirname, 'icon.png'));
  console.log('  icon.png (512x512)');

  // --- Sidebar 164x314 (NSIS installer) ---
  const logoBuf = await sharp(src).resize(120, 120, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer();
  await sharp({ create: { width: 164, height: 314, channels: 4, background: { r: 26, g: 26, b: 46, alpha: 255 } } })
    .composite([{ input: logoBuf, gravity: 'center', top: 80, left: 22 }])
    .png().toFile(path.join(__dirname, 'installer-sidebar.png'));
  console.log('  installer-sidebar.png (164x314)');

  console.log('Icons generated.');
})();
"@

    Set-Content -Path $iconsScript -Value $genScript -Encoding UTF8
    node $iconsScript
    if ($LASTEXITCODE -ne 0) { Write-Fail "Icon generation failed"; exit 1 }
    Remove-Item $iconsScript -Force
    Write-Ok "Icons generated"
} else {
    Write-Step "No build/icon-source.png found, skipping icon generation"
}

# ── 5. Package ────────────────────────────────────────────────
function Build-Platform {
    param([string]$plat)
    Write-Step "Packaging for $plat..."
    switch ($plat) {
        "win"   { npm run dist:win }
        "mac"   { npm run dist:mac }
        "linux" { npm run dist:linux }
    }
    if ($LASTEXITCODE -ne 0) { Write-Fail "Build for $plat failed"; exit 1 }
    Write-Ok "Build for $plat succeeded"
}

if ($Platform -eq "all") {
    Build-Platform "win"
    Build-Platform "mac"
    Build-Platform "linux"
} else {
    Build-Platform $Platform
}

# ── 6. Report ─────────────────────────────────────────────────
Write-Step "Build artifacts:"
Get-ChildItem "dist" -Filter "*.exe"  -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length/1MB,1)) MB)" }
Get-ChildItem "dist" -Filter "*.dmg"  -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length/1MB,1)) MB)" }
Get-ChildItem "dist" -Filter "*.AppImage" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length/1MB,1)) MB)" }

Write-Host "`nDone." -ForegroundColor Green
