# Sets up Academia 360 on Windows for development and model training.
# Run from VS Code: Terminal > Run Task > "1. Set up everything (first time)"
# or from a terminal in the project folder:  powershell -ExecutionPolicy Bypass -File scripts/setup.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "    $text" -ForegroundColor Green }
function Warn($text) { Write-Host "    $text" -ForegroundColor Yellow }

Step "Checking Python"
$py = $null
foreach ($v in @("3.12", "3.11", "3.13")) {
    try { & py -$v -c "import sys" 2>$null; if ($LASTEXITCODE -eq 0) { $py = @("py", "-$v"); break } } catch {}
}
if (-not $py) {
    try { $ver = & python -c "import sys; print('%d.%d' % sys.version_info[:2])"; if ([version]$ver -ge [version]"3.11") { $py = @("python") } } catch {}
}
if (-not $py) {
    Warn "Python 3.11 or newer was not found. Install it with:  winget install Python.Python.3.12"
    exit 1
}
Ok ("Using " + (& $py[0] $py[1..9] --version))

Step "Creating the virtual environment (.venv)"
if (-not (Test-Path ".venv\Scripts\python.exe")) { & $py[0] $py[1..9] -m venv .venv }
$venvPy = Join-Path $root ".venv\Scripts\python.exe"
& $venvPy -m pip install --upgrade pip wheel --quiet
Ok ".venv ready"

Step "Installing PyTorch"
$hasNvidia = $false
try { nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) { $hasNvidia = $true } } catch {}
if ($hasNvidia) {
    $gpu = (nvidia-smi --query-gpu=name --format=csv,noheader | Select-Object -First 1)
    Ok "NVIDIA GPU found: $gpu. Installing the CUDA build (about 2.5 GB)."
    & $venvPy -m pip install torch --index-url https://download.pytorch.org/whl/cu124
} else {
    Ok "No NVIDIA GPU found. Installing the CPU build (about 200 MB); training will use the smaller model."
    & $venvPy -m pip install torch --index-url https://download.pytorch.org/whl/cpu
}

Step "Installing the app and model libraries"
& $venvPy -m pip install -r backend\requirements.txt -r backend\requirements-dev.txt -r ml\requirements.txt
Ok "Python libraries installed"

Step "Checking Tesseract OCR (reads scanned pages)"
$tess = Get-Command tesseract -ErrorAction SilentlyContinue
if (-not $tess -and -not (Test-Path "C:\Program Files\Tesseract-OCR\tesseract.exe")) {
    $answer = Read-Host "    Tesseract isn't installed. Install it now with winget? (Y/n)"
    if ($answer -eq "" -or $answer -match "^[Yy]") {
        winget install --id UB-Mannheim.TesseractOCR -e --accept-package-agreements --accept-source-agreements
    } else {
        Warn "Skipped. Scanned pages will be read by the handwriting model only."
    }
} else { Ok "Tesseract found" }

Step "Installing the frontend"
if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location frontend; npm install --no-fund --no-audit; Pop-Location
    Ok "Frontend libraries installed"
} else {
    Warn "Node.js was not found. Install it with:  winget install OpenJS.NodeJS.LTS  and run this task again."
}

Step "Preparing the database and demo data"
if (-not (Test-Path "backend\.env")) { Copy-Item backend\.env.example backend\.env; Ok "Created backend\.env (add an AI key there if you have one)" }
Push-Location backend
& $venvPy -m app.services.faces --download
# New tables are created when the backend starts; a fresh copy gets the demo college, classes and students.
if (-not (Test-Path "academia360.db")) { & $venvPy seed_demo.py } else { Ok "Keeping your existing database" }
Pop-Location
Ok "Database ready"

Write-Host ""
Write-Host "All set. Next, in VS Code: Terminal > Run Task > '2. Train marking model', then '3. Run the app'." -ForegroundColor Green
