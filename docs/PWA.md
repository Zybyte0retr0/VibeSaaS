# TalkByte no navegador e como PWA

Abra o TalkByte em HTTPS ou no endereço de loopback durante o desenvolvimento. O aplicativo fornece um manifesto, ícones e modo de exibição independente. Use o comando de instalação do navegador Android ou a opção **Adicionar à Tela de Início** do Safari no iPhone, quando disponível. Os fluxos web têm os mesmos controles de autorização no navegador e no modo instalado.

## Conexão e privacidade

O service worker mantém somente a tela pública de desconexão e seu CSS em um cache versionado. A preparação usa credenciais omitidas. Navegações fazem a solicitação online normalmente, e uma falha de rede em GET mostra a tela genérica de desconexão. Conteúdo autenticado, tokens, mensagens, feeds privados, sessões e respostas de agentes ficam fora do cache. Os formulários POST, eventos SSE e APIs continuam seguindo o fluxo de rede. O cliente não enfileira nem reenvia operações durante a desconexão.

O aviso de conexão da página usa os eventos online e offline do navegador. Indisponibilidade do servidor sem queda de rede ainda pode aparecer nos estados próprios de cada recurso. Para uma nova versão da tela offline, incremente a versão do cache em `pwa-offline.js`. O navegador deixa o worker anterior concluir seu ciclo, então o novo worker remove apenas caches anteriores desta PWA.

## Validação local

Inicie a aplicação com um banco descartável em loopback. Execute o teste com Playwright para Python e Chromium instalados.

```sh
smoke_dir=$(mktemp -d)
HOST=127.0.0.1 PORT=34666 TALKBYTE_DATA="$smoke_dir/postgres" npm run dev
```

Em outro terminal:

```sh
python tests/browser/pwa-smoke.py http://127.0.0.1:34666 --executable /usr/bin/chromium
```

O teste exercita cadastro, mensagens, manifesto, cache isolado, desconexão, reconexão, foco por teclado, viewport mobile e preferência de movimento reduzido. Para gerar capturas com os dados sintéticos do teste, adicione `--screenshots DIRETÓRIO`. Use uma base nova para cada execução. A validação atual usa Chromium headless com viewport de celular e desktop. A instalação física no Android e no iPhone, notificações push e a avaliação por leitor de tela permanecem pendentes.
