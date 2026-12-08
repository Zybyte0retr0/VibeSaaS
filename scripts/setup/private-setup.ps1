$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "../..")
try {
  node scripts/setup/private-setup.mjs @args
  if ($LASTEXITCODE -ne 0) { throw "Falha ao preparar a configuração privada." }
} finally {
  Pop-Location
}
