# Preview 7 · Reinício offline e rolagem

## Ambiente isolado no Linux

Em um checkout limpo com Node 24, use `npm ci --ignore-scripts`, `npm run build` e `node --test tests/desktop.test.ts`. Use dados fictícios. O teste exercita um perfil vazio, rotação da chave local, encerramento enquanto o worker inicia, bloqueio de uma segunda abertura pelo caminho alternativo e liberação da reserva após fechar. O bloqueio só protege processos que o respeitam. Evite abrir o perfil com versões antigas em paralelo.

Para validar a janela do Electron, use um DEB x64 do mesmo commit, já conferido contra o manifesto. O roteiro abaixo extrai o pacote sem instalar. Requer Linux com namespaces de usuário e rede habilitados, iproute2, util-linux e as bibliotecas do Electron. Não execute com sudo. Não desative o sandbox.

```bash
destino="$(mktemp -d)"
dpkg-deb -x TalkByte-0.1.0-preview.7-linux-amd64.deb "$destino"
unshare -Urn bash -ec 'ip link set lo up; exec unshare --user --map-user="$1" --map-group="$2" node tests/desktop-offline.mjs "$3"' \
  teste "$(id -u)" "$(id -g)" "$destino/opt/talkbyte-preview/TalkByte"
```

O teste atrasa a primeira folha de estilo e aciona o cadastro enquanto o login ainda está carregando. Ele exige apenas loopback, ocupa a porta 3000 no namespace e usa pipes privados para controlar o Electron sem janela visível. Cria uma conta em um perfil descartável, envia uma mensagem, confirma a conexão SSE, fecha a janela normalmente e aguarda a saída. Reabre o mesmo perfil, entra na conta e exige uma única cópia da mensagem. A execução sobre o pacote local preparado com o runtime Linux passou. Não comprova instalação gráfica ou comportamento no Windows.

### Falha reproduzida no pacote anterior

Com a Preview 6 extraída, a navegação para o cadastro iniciava antes de a promessa de abertura resolver. O Electron emitia `ERR_ABORTED` antes de `will-navigate` e o aplicativo acionava a recuperação de tela sem necessidade. O teste com CSS atrasado falhou na Preview 6. Na Preview 7, o processo principal observa o início da navegação do quadro principal e aguarda a conclusão da página substituta apenas se a origem é local. O prazo original de 15 segundos e os bloqueios de requisições externas continuam ativos. Outros erros de carregamento seguem para recuperação.

## Roteiro de fumaça (entra na conta e abre as telas)

`tests/desktop-smoke.mjs` cobre o que o teste offline não cobre: cadastro, saída, login e a abertura de Dashboard, Mensagens diretas, Feed, Comunidades, Skills e Configurações. Falha com qualquer `console.error`, exceção da página ou resposta HTTP 4xx/5xx, e exige o fechamento limpo da janela. Imprime `PASSOU` ou `FALHOU`. Dados fictícios (`fumaca-xxxx@example.test`), nenhuma rede externa.

Linux ( o Electron vem de `scripts/desktop/electron.json`, com o SHA-256 conferido, extraído em `bundle/` e preparado por `node scripts/desktop/stage.mjs`; renomeie `bundle/electron` para `bundle/talkbyte`):

```bash
xvfb-run -a node tests/desktop-smoke.mjs bundle/talkbyte
```

Windows, no clone, sem instalar nada além do que o `windows-local.ps1` já usa:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop\windows-local.ps1 -Fumaca
```

O roteiro cria um perfil temporário vazio dentro da pasta temporária do sistema e o entrega ao app por `--talkbyte-test-profile=<dir>` (ou `TALKBYTE_TEST_PROFILE`); o processo principal só o aceita se o diretório existir, estiver vazio e ficar dentro de `os.tmpdir()` (após `realpath`), e então redireciona `appData` e `userData` para ele. O perfil do usuário (`%APPDATA%\TalkByte`) não é tocado, nem o bloqueio de instância única, e o diretório é apagado ao fim. Sem o argumento, nada muda. A janela abre de verdade e fecha sozinha. Limitação: o canal de depuração por pipe do Electron no Windows ainda não foi validado; se o roteiro ficar parado ou falhar logo na abertura, envie a saída.

## Linux e ZyOS

Para rodar bem em um Linux que não conhecemos (o ZyOS do dono: "ZyOS Core 0.4.1", inspirado no Arch, QEMU, 1024×768) o app não assume glibc recente, X11 ou Wayland, systemd, D-Bus, GPU, chaveiro, `xdg-open` nem notificações do sistema. O que ele exige de verdade:

- **Linux x86_64 com glibc** (o Electron 45 pede glibc 2.25 ou mais nova; o diagnóstico lê o número exato do binário). musl (Alpine) não serve para o Electron oficial.
- **Servidor gráfico X11 ou Wayland.** O lançador escolhe sozinho (`TALKBYTE_OZONE=auto|x11|wayland|headless`; Wayland pedido sem compositor cai para X11 com aviso; sem nenhum servidor, mostra o erro e `xvfb-run -a`).
- **Bibliotecas** (o `ldd` as lista; o diagnóstico mostra o pacote de cada uma): nss, gtk3, at-spi/atk, cups, libdrm/gbm (mesa), alsa-lib, libxkbcommon, libX11, libxcb, Xrandr, Xcomposite, Xdamage, Xext, Xfixes, expat, udev, fontconfig, freetype e as carregadas em tempo de execução, **libX11-xcb** (sem ela o Chromium aborta com SIGTRAP e nenhuma mensagem; o `ldd` não a mostra), libXss e libXtst. Uma fonte (ex.: ttf-dejavu).
  - Arch: `sudo pacman -S --needed nss gtk3 alsa-lib libx11 libxss libxtst libxkbcommon at-spi2-core libcups libdrm mesa ttf-dejavu`
  - Debian: `sudo apt install libnss3 libgtk-3-0 libgbm1 libasound2 libx11-xcb1 libxss1 libxtst6 libxkbcommon0 libatspi2.0-0 libcups2 fonts-dejavu-core`
- **Sandbox do Chromium sempre ligada:** user namespaces habilitados **ou** `chrome-sandbox` com SUID root (`sudo chown root:root chrome-sandbox && sudo chmod 4755 chrome-sandbox`). Se faltar os dois, o lançador mostra o erro com as duas soluções e não abre; ele nunca acrescenta `--no-sandbox`. Não abra como root.
- Não precisam: systemd, D-Bus, libsecret/kwallet (`--password-store=basic`), notificações, GPU, `xdg-open`.
- Memória: cerca de 500 MiB livres. Dados em `~/.config/TalkByte` (ou `$XDG_CONFIG_HOME/TalkByte`).

### Diagnóstico

```bash
./talkbyte --diagnostico          # no pacote portátil; no .deb: talkbyte --diagnostico; no AppImage: ./TalkByte...AppImage --diagnostico
./talkbyte --diagnostico --json   # mesma lista em JSON
```

Roda sem janela e sem abrir o banco. Cada item é PASSOU, AVISO ou FALHOU, com "Como resolver": arquitetura, glibc (com a versão exigida), bibliotecas (por família e as de dlopen), servidor gráfico, user namespaces, SUID do `chrome-sandbox`, sandbox (resultado), diretório de dados gravável e espaço livre, `/dev/shm`, porta loopback, GPU, memória, abridor de links, fontes e serviços opcionais. Sai com código 1 se houver FALHOU. Se o Electron nem carrega por falta de biblioteca, o lançador (shell, sem Node) imprime a lista do `ldd` e os comandos de instalação.

### Comportamento do app

- **GPU:** `TALKBYTE_GPU=auto` (padrão), `software` ou `hardware`. Em auto, se o processo de GPU cair, o app grava `gpu-software` no perfil, reabre uma vez com `--talkbyte-software-render` e passa a iniciar em software nas próximas vezes (apague o marcador ou use `TALKBYTE_GPU=hardware` para tentar a GPU de novo).
- **Links externos:** nunca abrem sozinhos. O app mostra a URL, pede confirmação e usa o abridor do sistema; sem `xdg-open` (ou se ele falhar) mostra o endereço para copiar. Só http e https, sem credenciais na URL.
- **Tela pequena:** a janela abre no tamanho da área útil (no máximo 1180×800) e o mínimo é 400×500. Entre 896 e 1216 px os atalhos do topo ficam só com ícones (o nome continua para leitores de tela e na dica), o que impedia o título de caber em 1024 px.

### Gerar e testar os pacotes Linux

Num Linux x86_64 com o Electron já extraído em `bundle/` (veja "Medir peso e memória") e `node scripts/desktop/stage.mjs` feito:

```bash
mv bundle/electron bundle/TalkByte
bash scripts/desktop/tarball.sh bundle packages 0.1.0-preview.7    # packages/TalkByte-...-linux-x64.tar.gz + SHA-256
bash scripts/desktop/arch/empacotar.sh packages/TalkByte-0.1.0-preview.7-linux-x64.tar.gz   # Arch, como usuário comum, com makepkg
```

`scripts/desktop/linux.sh` (CI) gera DEB, AppImage e o `.tar.gz`, todos com o mesmo lançador. O PKGBUILD usa só o arquivo local e grava o SHA-256 calculado (ou confere o que você passar como segundo argumento); `SKIP` é proibido e o teste `tests/desktop-linux.test.ts` confere isso. Nenhum pacote entra no Git.

Testes: `node --test tests/desktop-linux.test.ts` (lançador com um executável de mentira, diagnóstico, GPU, links, PKGBUILD e `tarball.sh`; como root os testes do lançador rodam como `nobody` via `setpriv`), `python3 -B tests/browser/small_screen.py [pasta]` (rolagem horizontal e palavras partidas em 390, 768, 1024, 1280 e 1440 px; falhava em 1024 com "Dashboard" e "geral"), `tests/desktop-gpu-fallback.mjs <executável>` (mata a GPU e confere marcador e reabertura) e o roteiro de fumaça com a janela real:

```bash
TALKBYTE_SMOKE_DISPLAY=1 TALKBYTE_SMOKE_SHOTS=/tmp/capturas xvfb-run -a -s "-screen 0 1024x768x24" node tests/desktop-smoke.mjs ./TalkByte-.../talkbyte
```

`TALKBYTE_SMOKE_DISPLAY=1` usa o servidor gráfico real em vez do ozone headless; `TALKBYTE_SMOKE_SHOTS` grava um PNG por tela; `TALKBYTE_OZONE` e `TALKBYTE_GPU` passam ao app.

### Resultado dos contêineres (21/12/2026)

Docker 29 com `archlinux:latest` (glibc 2.44) e `debian:stable-slim` (Debian 13, glibc 2.41), usuário comum, Xvfb 1024×768, sem GPU, `--network none`, `seccomp=unconfined` (o perfil padrão do Docker bloqueia user namespaces e, de propósito, o app recusa abrir: testado). Os repositórios das distribuições não eram acessíveis pelo ambiente de teste, então as bibliotecas, o Xvfb, os dados xkb e a fonte vieram de uma cópia do host (Ubuntu 24.04) montada nos contêineres; isso comprova o app e o diagnóstico, não a instalação por apt ou pacman. Veja os números no CHANGELOG.

## Feed e navegação

Com Chromium no PATH e Playwright Python, execute `python3 -B tests/browser/workspace_layout.py` após o build. O cenário amplia a [regressão da Preview 5](../HANDOFF.md#preview-5--rolagem-e-leitura) para 100 canais e 98 mensagens iniciais. Inclui Escape, rascunho, SSE, pareamento no servidor web, revogação e zoom de 125% e 150%.

Em 390 × 844, limpar o retorno da importação ao favoritar removia 25 px de texto e alterava o espaçamento. A página encolhia 40 px e a posição vertical passava de 1084 para 1044. A atualização do favorito agora preserva o retorno de importação. A medição repetida permaneceu em 1084 px e a página em 2162 px. O teste verifica o texto e a posição ao adicionar e retirar o favorito.

## Validação manual pendente

No Windows, seguir o [roteiro de aceitação](../HANDOFF.md#roteiro-de-aceitação-no-windows). Conferir fechamento durante a abertura, segunda instância, mouse e touchpad. Remover a versão pelo painel de aplicativos, reinstalar e confirmar que o perfil e os arquivos alheios ao pacote permanecem intactos. Registrar só o resultado sanitizado.

## Medir peso e memória

Em diretório fora do repo: `npm ci --ignore-scripts && npm run build`; baixe o Electron da matriz de `.github/workflows/desktop.yml`, confira o SHA-256, extraia em `bundle/` e rode `node scripts/desktop/stage.mjs`. Meça com `du -sb bundle bundle/resources/app`. Para o .deb, copie o bundle (`electron` renomeado para `TalkByte`) e use `dpkg-deb -Zxz -z2`. Memória: `xvfb-run -a ./electron --no-sandbox --user-data-dir=<perfil temporário> resources/app`, aguarde 25 s e 1 min e some o RSS de `ps -eo pid,rss,args | grep electron`. Apague o diretório ao fim. O `stage.mjs` já poda o PGlite (`scripts/desktop/prune.mjs`); `node --test tests/desktop-prune.test.ts` confere a poda e abre o banco podado.


## Windows: puxar e rodar

Para testar cada merge na `main` no PC Windows x64 (Node 24), na raiz do clone, um comando por vez.

Atualizar:

```powershell
git pull origin main
```

Compilar e abrir sem instalar (o bypass vale só para esta execução):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop\windows-local.ps1
```

Gerar também o instalador (precisa de `makensis` no PATH; o script explica como instalar o NSIS) e mostrar caminho e SHA-256 em `packages\`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop\windows-local.ps1 -Instalador
```

`-Limpar` apaga `bundle\` e `packages\` antes. O script confere Node 24, roda `npm ci --ignore-scripts` e `npm run build`, baixa o Electron de `scripts/desktop/electron.json` (mesma versão e SHA-256 do CI; cache em `.desktop-cache/`, aborta se divergir), extrai em `bundle\`, roda `stage.mjs` e renomeia para `TalkByte.exe`. Não eleva privilégios nem altera sandbox ou firewall. Limitação: o app não aceita perfil separado (usa `app.getPath('appData')`), então o teste usa o perfil normal em `%APPDATA%\TalkByte`; faça backup antes se houver dados que importem.
