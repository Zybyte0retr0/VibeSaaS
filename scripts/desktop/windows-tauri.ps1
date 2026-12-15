<#
.SYNOPSIS
  Compila e roda a versão Tauri (TalkByte Ultra Leve) no Windows x64, a partir de um clone limpo. Nada é publicado.
.DESCRIPTION
  Requer: Node 24, Rust (rustup, toolchain stable-x86_64-pc-windows-msvc) com as Build Tools do Visual Studio
  (carga "Desenvolvimento para desktop com C++") e WebView2 (já vem no Windows 10/11).
  Passos: npm ci --ignore-scripts, npm run build, node.exe oficial conferido contra SHASUMS256.txt do nodejs.org,
  stage-tauri.mjs, cargo build --release e execução sem instalar. Com -Instalador gera também o NSIS do Tauri.
  Saídas em bundle-tauri\ e packages-tauri\ (ambas ignoradas pelo Git). Não use privilégios elevados.
.PARAMETER Instalador
  Gera o instalador NSIS por usuário com o CLI do Tauri (baixado por npx, fora das dependências do projeto).
.PARAMETER SemExecutar
  Não abre o aplicativo ao final.
#>
[CmdletBinding()]
param([switch]$Instalador, [switch]$SemExecutar)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Step([string]$Name, [scriptblock]$Block) {
  Write-Host "==> $Name"
  & $Block
  if ($LASTEXITCODE -ne 0) { throw "Falhou: $Name (código $LASTEXITCODE)" }
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root
if (([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Não execute como administrador.'
}
foreach ($tool in 'node', 'npm', 'cargo') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Ferramenta ausente: $tool" }
}
$nodeVersion = (& node --version).Trim()
if ($nodeVersion -notmatch '^v24\.\d+\.\d+$') { throw "Node 24 requerido, encontrado $nodeVersion" }

Invoke-Step 'npm ci --ignore-scripts' { npm ci --ignore-scripts }
Invoke-Step 'npm run build' { npm run build }

# node.exe oficial do sidecar, na mesma versão do Node instalado, conferido contra o SHASUMS256.txt do nodejs.org.
$work = Join-Path $root 'bundle-tauri'
$win = Join-Path $work 'win'
New-Item -ItemType Directory -Force -Path $win | Out-Null
$base = "https://nodejs.org/dist/$nodeVersion"
$sums = Invoke-RestMethod -Uri "$base/SHASUMS256.txt" -UseBasicParsing
$line = ($sums -split "`n" | Where-Object { $_ -match '\swin-x64/node\.exe$' } | Select-Object -First 1)
if (-not $line) { throw 'node.exe não consta em SHASUMS256.txt' }
$expected = ($line -split '\s+')[0].ToLowerInvariant()
$nodeExe = Join-Path $win 'node.exe'
Invoke-WebRequest -Uri "$base/win-x64/node.exe" -OutFile $nodeExe -UseBasicParsing
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $nodeExe).Hash.ToLowerInvariant()
if ($actual -ne $expected) { Remove-Item -Force $nodeExe; throw "SHA-256 do node.exe não confere ($actual)" }
Write-Host "node.exe $nodeVersion confere: $actual"

if (Test-Path (Join-Path $work 'app')) { Remove-Item -Recurse -Force (Join-Path $work 'app') }
Invoke-Step 'stage-tauri' { node scripts/desktop/stage-tauri.mjs }

$crate = Join-Path $root 'apps\desktop-tauri'
if (-not (Test-Path (Join-Path $crate 'icons\icon.ico'))) {
  # O Windows exige icon.ico no build; o conjunto é gerado a partir do PNG versionado e fica ignorado pelo Git.
  Invoke-Step 'gerar ícones' { npx --yes "@tauri-apps/cli@2" icon (Join-Path $crate 'icons\icon.png') -o (Join-Path $crate 'icons') }
}
Invoke-Step 'cargo build --release' { cargo build --release --manifest-path (Join-Path $crate 'Cargo.toml') }

Copy-Item -Force (Join-Path $crate 'target\release\talkbyte-ultra.exe') $win
Copy-Item -Recurse -Force (Join-Path $work 'app') (Join-Path $win 'app')
Write-Host "Pasta pronta para rodar sem instalar: $win"

if ($Instalador) {
  $out = Join-Path $root 'packages-tauri'
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  $override = @{ bundle = @{ active = $true; targets = @('nsis'); icon = @('icons/icon.ico');
    resources = @{ '../../bundle-tauri/win/node.exe' = 'node.exe'; '../../bundle-tauri/win/app' = 'app' };
    windows = @{ nsis = @{ installMode = 'currentUser' } } } } | ConvertTo-Json -Depth 8 -Compress
  $config = Join-Path $work 'installer.json'
  Set-Content -LiteralPath $config -Value $override -Encoding utf8
  Push-Location $crate
  try {
    Invoke-Step 'instalador NSIS (Tauri)' { npx --yes "@tauri-apps/cli@2" build --config $config --bundles nsis }
  } finally { Pop-Location }
  Get-ChildItem -Recurse -Filter '*.exe' (Join-Path $crate 'target\release\bundle\nsis') | ForEach-Object {
    Copy-Item -Force $_.FullName $out
    Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out $_.Name)
  }
}

if (-not $SemExecutar) {
  Write-Host 'Abrindo o aplicativo (dados em %APPDATA%\TalkByte, o mesmo perfil da versão Electron; feche uma antes de abrir a outra).'
  Start-Process -FilePath (Join-Path $win 'talkbyte-ultra.exe') -WorkingDirectory $win
}
