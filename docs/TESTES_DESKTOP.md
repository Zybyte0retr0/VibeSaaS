# Testes do desktop: reinício offline e rolagem

Nos comandos, troque `VERSAO` pelo conteúdo de `scripts/desktop/release.json`.

## Ambiente isolado no Linux

Em um checkout limpo com Node 24, use `npm ci --ignore-scripts`, `npm run build` e `node --test tests/desktop.test.ts`. Use dados fictícios. O teste exercita um perfil vazio, rotação da chave local, encerramento enquanto o worker inicia, bloqueio de uma segunda abertura pelo caminho alternativo e liberação da reserva após fechar. O bloqueio só protege processos que o respeitam. Evite abrir o perfil com versões antigas em paralelo.

Para validar a janela do Electron, use um DEB x64 do mesmo commit, já conferido contra o manifesto. O roteiro abaixo extrai o pacote sem instalar. Requer Linux com namespaces de usuário e rede habilitados, iproute2, util-linux e as bibliotecas do Electron. Não execute com sudo. Não desative o sandbox.

```bash
destino="$(mktemp -d)"
dpkg-deb -x "TalkByte-VERSAO-linux-amd64.deb" "$destino"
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

## App com o Bridge (Ollama falso)

Linux, com o `bundle/` preparado como acima e a porta 11434 livre:

```bash
xvfb-run -a node tests/desktop-bridge-smoke.mjs "$PWD/bundle/talkbyte" /tmp/prints
```

Cobre: recusar e aceitar o pareamento, recusar e aprovar mensagem, aviso de limite com notificação de texto fixo, fechar e matar o processo principal sem órfão, reabrir ainda ligado, revogar com aviso na tela, nenhuma credencial ou senha na saída do app nem nos arquivos do perfil (fora `device.json`), e nenhum pedido fora do loopback em toda a execução (um proxy de vigia anota e recusa). No Windows o roteiro para antes da reabertura e não foi executado ainda.

Conferir à mão no Windows (perfil de teste, dados fictícios, Ollama já instalado com um modelo):

1. **Dispositivos**, senha atual, **Ligar este computador**, confirmar na janela. Com 2FA ligada, a tela pede também o código.
2. No chat da IA, **Recusar** uma mensagem e **Enviar ao modelo** outra. Cada mensagem abre uma janela nova.
3. Fechar o app e conferir no Gerenciador de Tarefas que nenhum processo do TalkByte ficou. Reabrir: continua ligado.
4. **Revogar dispositivo** na lista: a tela avisa que o acesso foi revogado. Ligar de novo e, ao fim, **Desligar este computador**.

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
