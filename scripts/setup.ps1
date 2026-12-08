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
if ($LASTEXITCODE -ne 0) { Warn "Installing the Python libraries failed; see the messages above."; exit 1 }
Ok "Python libraries installed"

Step "Checking that Windows lets the libraries load"
$results = & $venvPy scripts\check_libs.py
$blocked = @($results | Where-Object { $_ -like "blocked *" } | ForEach-Object { ($_ -split " ")[1] })
if ($blocked -contains "sqlalchemy") {
    # SQLAlchemy works without its compiled speed-ups: reinstall the plain-Python version
    Ok "Windows blocked SQLAlchemy's compiled part; switching to its plain-Python version"
    $env:DISABLE_SQLALCHEMY_CEXT = "1"
    $ver = & $venvPy -c "from importlib.metadata import version; print(version('sqlalchemy'))"
    & $venvPy -m pip install --force-reinstall --no-deps --no-binary sqlalchemy --no-cache-dir "sqlalchemy==$ver"
    Remove-Item Env:DISABLE_SQLALCHEMY_CEXT
    $results = & $venvPy scripts\check_libs.py
    $blocked = @($results | Where-Object { $_ -like "blocked *" } | ForEach-Object { ($_ -split " ")[1] })
}
if ($blocked -contains "kernels") {
    # optional speed-ups for transformers that these small models don't need
    Ok "Windows blocked the optional 'kernels' package; removing it (the models don't need it)"
    & $venvPy -m pip uninstall -y --quiet kernels
    $results = & $venvPy scripts\check_libs.py
    $blocked = @($results | Where-Object { $_ -like "blocked *" } | ForEach-Object { ($_ -split " ")[1] })
}
# Smart App Control mostly blocks brand-new files; older, widely used releases are usually allowed
$fallbacks = @{ "pandas" = @("2.3.3", "2.2.3") }
foreach ($lib in @($fallbacks.Keys)) {
    if ($blocked -notcontains $lib) { continue }
    foreach ($v in $fallbacks[$lib]) {
        Ok "Windows blocked $lib; trying the widely used version $v"
        & $venvPy -m pip install --quiet "$lib==$v"
        $one = & $venvPy scripts\check_libs.py $lib
        if ($one -like "ok *") { Ok "$lib $v loads"; break }
    }
}
$results = & $venvPy scripts\check_libs.py
$blocked = @($results | Where-Object { $_ -like "blocked *" } | ForEach-Object { ($_ -split " ")[1] })
$missing = @($results | Where-Object { $_ -like "missing *" } | ForEach-Object { ($_ -split " ")[1] })
if ($missing.Count -gt 0) {
    # a library that can't import for another reason, usually a dependency that didn't install
    & $venvPy -m pip install --quiet -r backend\requirements.txt -r ml\requirements.txt pytz
    $results = & $venvPy scripts\check_libs.py
    $blocked = @($results | Where-Object { $_ -like "blocked *" } | ForEach-Object { ($_ -split " ")[1] })
    $missing = @($results | Where-Object { $_ -like "missing *" } | ForEach-Object { ($_ -split " ")[1] })
}
$results | ForEach-Object { if ($_ -like "ok *") { Ok $_ } else { Warn $_ } }
if ($missing.Count -gt 0) { Warn ("These libraries can't load: " + ($missing -join ", ") + ". See the lines above."); exit 1 }
if ($blocked.Count -gt 0) {
    Warn ""
    Warn ("Windows is blocking: " + ($blocked -join ", ") + ".")
    Warn "This is usually Smart App Control (Windows Security > App & browser control > Smart App Control)."
    Warn "Send these lines to whoever is helping you; nothing else in setup will work until they load."
    exit 1
}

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
$dbOk = $true
if (-not (Test-Path "academia360.db")) {
    & $venvPy seed_demo.py
    if ($LASTEXITCODE -ne 0) { $dbOk = $false; Remove-Item academia360.db -ErrorAction SilentlyContinue }
} else { Ok "Keeping your existing database" }
Pop-Location
if (-not $dbOk) { Warn "Creating the demo data failed; see the messages above."; exit 1 }
Ok "Database ready"

Write-Host ""
Write-Host "All set. Next, in VS Code: Terminal > Run Task > '2. Train marking model', then '3. Run the app'." -ForegroundColor Green
