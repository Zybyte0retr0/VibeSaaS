<#
Compila e abre o TalkByte desktop no Windows x64 a partir do clone da main.
Uso: veja a seção "Windows: puxar e rodar" em docs\TESTES_DESKTOP.md.
Parâmetros: [-Instalador] [-Limpar] [-Fumaca]
Não eleva privilégios, não mexe em firewall nem na sandbox do Electron.
#>
[CmdletBinding()]
param(
  [switch]$Instalador,
  [switch]$Limpar,
  [switch]$Fumaca
)
$ErrorActionPreference = 'Stop'

function Falhar([string]$mensagem) {
  Write-Host "ERRO: $mensagem" -ForegroundColor Red
  exit 1
}
function Executar([string]$descricao, [scriptblock]$comando) {
  Write-Host "==> $descricao"
  & $comando
  if ($LASTEXITCODE -ne 0) { Falhar "$descricao falhou (código $LASTEXITCODE)." }
}

$raiz = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $raiz
if (-not (Test-Path 'package.json') -or -not (Test-Path 'scripts\desktop\electron.json')) {
  Falhar 'Execute a partir de um clone do TalkByte (package.json não encontrado).'
}

# 1. Node 24
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Falhar 'Node.js não encontrado. Instale o Node 24 (https://nodejs.org) e abra um novo terminal.' }
$versaoNode = (& node --version).Trim()
if ($versaoNode -notmatch '^v24\.') { Falhar "Node $versaoNode encontrado, mas o TalkByte exige Node 24.x." }

if ($Limpar) {
  Write-Host '==> Limpando bundle\ e packages\'
  foreach ($pasta in 'bundle', 'packages') {
    $caminho = Join-Path $raiz $pasta
    if (Test-Path $caminho) { Remove-Item -LiteralPath $caminho -Recurse -Force }
  }
}

# 2. Dependências e build
Executar 'npm ci --ignore-scripts' { npm ci --ignore-scripts }
Executar 'npm run build' { npm run build }

# 3. Electron (versão e SHA-256 fixados em scripts\desktop\electron.json, o mesmo do CI)
$config = Get-Content -Raw -LiteralPath 'scripts\desktop\electron.json' | ConvertFrom-Json
$versao = $config.version
$esperado = $config.sha256.win32
if (-not $versao -or -not $esperado) { Falhar 'electron.json sem versão ou SHA-256 do win32.' }
$nome = "electron-v$versao-win32-x64.zip"
$url = "$($config.baseUrl)/v$versao/$nome"
$cache = Join-Path $raiz '.desktop-cache'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
$zip = Join-Path $cache $nome

function HashDe([string]$arquivo) { (Get-FileHash -LiteralPath $arquivo -Algorithm SHA256).Hash.ToLowerInvariant() }

if ((Test-Path $zip) -and (HashDe $zip) -ne $esperado) {
  Write-Host 'Cache com SHA-256 divergente; baixando de novo.'
  Remove-Item -LiteralPath $zip -Force
}
if (-not (Test-Path $zip)) {
  Write-Host "==> Baixando $nome"
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
}
$obtido = HashDe $zip
if ($obtido -ne $esperado) {
  Remove-Item -LiteralPath $zip -Force
  Falhar "SHA-256 do Electron diverge. Esperado $esperado, obtido $obtido. Arquivo removido."
}
Write-Host "SHA-256 do Electron conferido: $obtido"

# 4. Extração, preparo e renome
$bundle = Join-Path $raiz 'bundle'
if (Test-Path $bundle) { Remove-Item -LiteralPath $bundle -Recurse -Force }
Write-Host '==> Extraindo Electron em bundle\'
Expand-Archive -LiteralPath $zip -DestinationPath $bundle
Executar 'node scripts/desktop/stage.mjs' { node scripts/desktop/stage.mjs }
Rename-Item -LiteralPath (Join-Path $bundle 'electron.exe') -NewName 'TalkByte.exe'

# 5. Instalador, fumaça ou execução direta
if ($Fumaca) {
  Write-Host '==> Roteiro de fumaça (cadastro, saída, login, Dashboard, Mensagens diretas, Feed, Comunidades, Skills, Configurações)'
  Write-Host 'AVISO: roda no perfil real (%APPDATA%\TalkByte) com uma conta fictícia nova (fumaca-xxxx@example.test). Feche o TalkByte antes.' -ForegroundColor Yellow
  & node tests\desktop-smoke.mjs (Join-Path $bundle 'TalkByte.exe') --perfil-real
  if ($LASTEXITCODE -ne 0) { Write-Host 'FALHOU' -ForegroundColor Red; exit 1 }
  Write-Host 'PASSOU' -ForegroundColor Green
  exit 0
}
if ($Instalador) {
  Executar 'node scripts/desktop/uninstall-list.mjs' { node scripts/desktop/uninstall-list.mjs }
  $makensis = Get-Command makensis -ErrorAction SilentlyContinue
  if (-not $makensis) {
    Write-Host 'makensis não está no PATH. Instale o NSIS (https://nsis.sourceforge.io), por exemplo' -ForegroundColor Yellow
    Write-Host '  winget install NSIS.NSIS' -ForegroundColor Yellow
    Write-Host 'e adicione a pasta do NSIS ao PATH (ou abra um novo terminal); depois repita com -Instalador.' -ForegroundColor Yellow
    exit 2
  }
  Executar 'makensis scripts\desktop\windows.nsi' { makensis scripts\desktop\windows.nsi }
  $instaladores = Get-ChildItem -LiteralPath (Join-Path $raiz 'packages') -Filter '*.exe'
  if (-not $instaladores) { Falhar 'makensis terminou sem gerar instalador em packages\.' }
  foreach ($arquivo in $instaladores) {
    Write-Host "Instalador: $($arquivo.FullName)"
    Write-Host "SHA-256:    $((Get-FileHash -LiteralPath $arquivo.FullName -Algorithm SHA256).Hash.ToLowerInvariant())"
  }
  Write-Host 'Sem assinatura: o SmartScreen vai alertar. Não execute como administrador.'
} else {
  Write-Host '==> Abrindo bundle\TalkByte.exe (sem instalar)'
  Write-Host 'AVISO: o app não aceita perfil separado; usa o perfil normal em %APPDATA%\TalkByte.' -ForegroundColor Yellow
  Start-Process -FilePath (Join-Path $bundle 'TalkByte.exe')
}
