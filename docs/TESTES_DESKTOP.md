# Preview 7 · Reinício offline e rolagem

## Ambiente isolado no Linux

Em um checkout limpo com Node 24, use `npm ci --ignore-scripts`, `npm run build` e `node --experimental-transform-types --test tests/desktop.test.ts`. Use dados fictícios. O teste exercita um perfil vazio, rotação da chave local, encerramento enquanto o worker inicia, bloqueio de uma segunda abertura pelo caminho alternativo e liberação da reserva após fechar. O bloqueio só protege processos que o respeitam. Evite abrir o perfil com versões antigas em paralelo.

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

## Feed e navegação

Com Chromium no PATH e Playwright Python, execute `python3 -B tests/browser/workspace_layout.py` após o build. O cenário amplia a [regressão da Preview 5](../HANDOFF.md#preview-5--rolagem-e-leitura) para 100 canais e 98 mensagens iniciais. Inclui Escape, rascunho, SSE, pareamento no servidor web, revogação e zoom de 125% e 150%.

Em 390 × 844, limpar o retorno da importação ao favoritar removia 25 px de texto e alterava o espaçamento. A página encolhia 40 px e a posição vertical passava de 1084 para 1044. A atualização do favorito agora preserva o retorno de importação. A medição repetida permaneceu em 1084 px e a página em 2162 px. O teste verifica o texto e a posição ao adicionar e retirar o favorito.

## Validação manual pendente

No Windows, seguir o [roteiro de aceitação](../HANDOFF.md#roteiro-de-aceitação-no-windows). Conferir fechamento durante a abertura, segunda instância, mouse e touchpad. Remover a versão pelo painel de aplicativos, reinstalar e confirmar que o perfil e os arquivos alheios ao pacote permanecem intactos. Registrar só o resultado sanitizado.

## Medir peso e memória

Em diretório fora do repo: `npm ci --ignore-scripts && npm run build`; baixe o Electron da matriz de `.github/workflows/desktop.yml`, confira o SHA-256, extraia em `bundle/` e rode `node scripts/desktop/stage.mjs`. Meça com `du -sb bundle bundle/resources/app`. Para o .deb, copie o bundle (`electron` renomeado para `TalkByte`) e use `dpkg-deb -Zxz -z2`. Memória: `xvfb-run -a ./electron --no-sandbox --user-data-dir=<perfil temporário> resources/app`, aguarde 25 s e 1 min e some o RSS de `ps -eo pid,rss,args | grep electron`. Apague o diretório ao fim. O `stage.mjs` já poda o PGlite (`scripts/desktop/prune.mjs`); `node --experimental-transform-types --test tests/desktop-prune.test.ts` confere a poda e abre o banco podado.


## Versão Tauri (ultra leve)

Segunda versão do desktop, em `apps/desktop-tauri`, ao lado do Electron. Mesmo servidor, mesmas telas, mesmo perfil de dados (`TalkByte/postgres` no perfil do usuário). Nome: TalkByte Ultra Leve, pacote `talkbyte-ultra`. A trava do perfil impede abrir as duas versões ao mesmo tempo (a segunda mostra "Este perfil já está aberto"). Nada é publicado; não há job Windows no GitHub Actions.

### Como funciona

O processo Rust gera a chave efêmera (32 bytes do CSPRNG), inicia `node` (o mesmo Node 24 oficial) com `app/dist/apps/web/src/desktop-sidecar.js` e envia `{root, key}` por stdin (nada em argv nem no ambiente; o ambiente do filho é reduzido a uma lista curta). O sidecar abre o banco, escuta em 127.0.0.1 na porta dinâmica e responde `ready` por stdout. A janela abre `/__desktop/enter?k=...`, que grava o cookie `tb_desktop` (HttpOnly, SameSite=Strict) e responde 200; só então a raiz é aberta. O servidor exige Host `127.0.0.1:porta` e chave (cabeçalho no Electron, cabeçalho ou cookie no Tauri). Fechar a janela envia `close` e espera o banco fechar (12 s, depois oferece Aguardar ou Encerrar agora). Se o Rust morrer, o fim de stdin fecha o banco.

### Linux: compilar, empacotar e rodar

Pacotes apt para compilar: `libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev pkg-config build-essential`. Em execução o .deb pede `libwebkit2gtk-4.1-0` e `libgtk-3-0`.

```bash
npm ci --ignore-scripts && npm run build
```

```bash
cargo test --manifest-path apps/desktop-tauri/Cargo.toml
cargo build --release --manifest-path apps/desktop-tauri/Cargo.toml
```

```bash
node scripts/desktop/stage-tauri.mjs
bash scripts/desktop/tauri-linux.sh "$(command -v node)"   # .deb e AppImage em packages-tauri/
```

Teste sem instalar: `dpkg -x packages-tauri/*.deb destino` e execute `destino/opt/talkbyte-ultra/talkbyte-ultra`. Em Xvfb sem GPU use `GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_COMPOSITING_MODE=1`. O AppImage usa o WebKitGTK do sistema (não o embute).

### Windows x64 (PC do dono)

Pré-requisitos: Node 24; Rust via rustup com a toolchain `stable-x86_64-pc-windows-msvc`; Build Tools do Visual Studio com "Desenvolvimento para desktop com C++". O WebView2 já vem no Windows 10 e 11. Não use PowerShell como administrador. Em um clone limpo (por exemplo a pasta de teste do dono, checkout da `main` com esta branch):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop\windows-tauri.ps1
```

Compila, baixa o `node.exe` da mesma versão do Node instalado, confere o SHA-256 contra o `SHASUMS256.txt` do nodejs.org, roda o stage, compila e abre o app sem instalar (pasta `bundle-tauri\win`). Para gerar também o instalador NSIS por usuário (usa o CLI do Tauri via npx, que não é dependência do projeto) e não abrir o app:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\desktop\windows-tauri.ps1 -Instalador -SemExecutar
```

O instalador sai em `packages-tauri\`. O script não foi executado nem teve a sintaxe validada (sem PowerShell no ambiente de desenvolvimento). Registre o resultado sanitizado do primeiro teste.

### Funções do processo principal: Electron e Tauri

| Função | Electron | Tauri |
| --- | --- | --- |
| Servidor local com PGlite, porta dinâmica em 127.0.0.1, perfil `TalkByte` | worker thread | processo Node filho (sidecar) |
| Chave efêmera por execução, Host e chave exigidos | gerada no worker, cabeçalho injetado em cada requisição | gerada no Rust (CSPRNG), por stdin; cookie HttpOnly na primeira navegação |
| Navegar só para a origem local (`origem + '/'`) | `will-navigate` | `on_navigation` (testado em `cargo test`) |
| Janelas novas e links externos | negados (o Feed mostra "Copiar link") | negados, igual |
| Permissões (câmera, notificações, localização) | negadas | negadas (padrão do WebKitGTK; sem IPC do Tauri: não há capabilities) |
| Ferramentas de desenvolvedor | desligadas | desligadas (recurso `devtools` do Tauri não habilitado) |
| Sessão do navegador em memória | partição sem `persist:` | janela `incognito` |
| Tela de abertura, título `<página> · TalkByte · versão` | sim | sim (título "TalkByte Ultra") |
| Falhas: banco ocupado, indisponível, prazo de 45 s, tela sem resposta, servidor parou | caixa de diálogo | página interna com Fechar e Reiniciar; mesmos textos e códigos TB- |
| Tela travada (processo de renderização morreu) | `render-process-gone` | `web-process-terminated` (Linux); Windows não tem equivalente ligado |
| Fechamento do banco, espera de 12 s, Aguardar ou Encerrar agora | sim | sim (página interna) |
| Instância única (segunda abertura foca a primeira) | `requestSingleInstanceLock` | arquivo de trava no perfil; a segunda instância pede foco por arquivo e sai (o foco leva até 1 s) |
| Recarregar com F5 ou Ctrl+R, zoom com Ctrl +/-/roda | menu padrão | script de inicialização e `zoom_hotkeys_enabled` |
| Menu de contexto | nenhum | nenhum (bloqueado por script) |
| Bandeja, atalhos globais, notificações do sistema, música Spotify ou Apple | não existem no processo principal | não existem |

### Diferenças de comportamento

- Motor: WebKitGTK (Linux) e WebView2 (Windows) em vez do Chromium embutido. No Linux a versão do WebKit é a da distribuição; renderização, fontes e CSS futuro dependem dela. Não achei CSS ou JS do app sem suporte; nas cinco telas medidas os pixels diferem só em antialiasing e métricas de fonte (cerca de 2%), mais um tooltip nativo do GTK sobre o item em foco.
- Sem menu da aplicação: F11 (tela cheia), Ctrl+Q e Ctrl+Shift+R do menu do Electron não existem. Alt+F4 e o botão fechar passam pelo fechamento do banco.
- Sem chrome-sandbox SUID: o WebKitGTK usa o próprio sandbox (bubblewrap) quando disponível.
- Atualização: nenhuma automática nas duas versões.
- O cookie da chave vale para qualquer porta de 127.0.0.1, mas só a janela do app o possui e a navegação para outras origens é negada.
- Proxy do sistema: o Tauri não filtra o tráfego local; o WebKit respeita `no_proxy` (inclua 127.0.0.1).

### Medições (Linux x64, Xvfb 1280×900, perfil fictício, mediana de 3 execuções)

Ambiente compartilhado com outras suítes (carga variável); RSS soma a árvore de processos e PSS divide as páginas compartilhadas. WebKit com renderização por software; Electron com `--no-sandbox` (execução como root).

| | Electron (Preview 7) | Tauri (Ultra Leve) |
| --- | --- | --- |
| .deb | 107.636.996 B (102,7 MiB) | 40.100.684 B (38,2 MiB) |
| AppImage | 122.014.200 B (116,4 MiB) | 49.052.152 B (46,8 MiB), WebKitGTK do sistema |
| Instalado (`du -sb`) | 307.820.088 B (293,6 MiB) | 151.704.962 B (144,7 MiB) |
| RSS na tela de login | 814 MB (6 processos) | 754 MB (4 a 5) |
| PSS na tela de login | 511 MB | 603 MB |
| RSS após login e 3 telas | 840 MB | 781 MB |
| PSS após login e 3 telas | 525 MB | 628 MB |
| Tempo até a tela de login (banco existente) | 0,88 s | 0,90 s |

O Node com PGlite fica em torno de 500 MB nas duas versões; o Tauri troca o Chromium (3 a 6 processos) por WebKit (2 a 3), o que reduz o RSS somado mas não a memória realmente usada (PSS maior no Tauri nesta medição). O ganho real é o tamanho do instalador e do disco: o Node de 122 MiB é 84% do pacote Tauri. Prints em 1280 px (login, início, dashboard, mensagens diretas, Feed) foram guardados fora do Git.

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
