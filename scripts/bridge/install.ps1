param([ValidateSet('install', 'update', 'uninstall')][string]$Action = 'install')
$ErrorActionPreference = 'Stop'
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
if (-not $node) {
    throw 'Instale Node.js 24 ou posterior.'
}
& $node.Source (Join-Path $PSScriptRoot 'install.mjs') $Action
exit $LASTEXITCODE
