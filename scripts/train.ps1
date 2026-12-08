# Trains the local marking model. Any arguments are passed on, for example:
#   scripts/train.ps1 --offline --cross off     quick check without downloads
#   scripts/train.ps1 --htr eval                also measure the handwriting reader
#   scripts/train.ps1 --max-minutes 45          cap transformer training time
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Write-Host "Run the task '1. Set up everything (first time)' first." -ForegroundColor Yellow
    exit 1
}
$env:HF_HOME = Join-Path $root ".hf_cache"
$env:PYTHONUTF8 = "1"
$env:USE_HUB_KERNELS = "0"
Set-Location (Join-Path $root "ml")
& $venvPy -m gradesense_ml.train @args
if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "Training finished. Open ml\reports\report.md to see how well it marks. Restart the backend to use the new model." -ForegroundColor Green
}
exit $LASTEXITCODE
