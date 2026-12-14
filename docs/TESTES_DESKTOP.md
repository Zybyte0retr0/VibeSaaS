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

## Pastas autorizadas e aprovações (teste real)

Com Claude Code ou Codex logado no computador do dono. Use uma pasta de teste vazia.

1. No desktop, abra Integrações e use "Escolher pasta neste computador" numa pasta nova e vazia. Deve aparecer "Pasta adicionada. Reinicie o gateway do Bridge para usá-la." (ou `talkbyte-bridge folders add CAMINHO`).
2. Descubra a versão (`claude --version` ou `codex --version`) e inicie o servidor com `TALKBYTE_VERIFIED_RELAYS=claude-code@VERSÃO` ou `codex@VERSÃO`.
3. Reinicie o gateway (`gateway claude-code MODELO` ou `gateway codex MODELO`). Confirme em Integrações que a pasta aparece como Ativa e a conexão tem aprovação remota.
4. Em `/agent` (ou `/mobile` no celular vinculado) escolha a pasta e peça: "crie o arquivo teste.txt com uma linha".
5. Aprove ou recuse o cartão no celular. Confira que o arquivo só nasce se aprovado, só dentro da pasta, e que a segunda decisão do mesmo pedido é recusada.
6. Peça outra edição e revogue a pasta em Integrações durante a execução. A tentativa deve terminar como revogada e o cartão sumir.
7. Registre só o resultado sanitizado e a versão: formato do pedido de permissão (Claude), `accept`/`decline` e `changes[].path` (Codex).

## Retomar conversa e parada confirmada (teste real)

Com Claude Code ou Codex logado. Use um chat novo e frases fictícias.

1. Descubra a versão (`claude --version` ou `codex --version`) e inicie o servidor com `TALKBYTE_VERIFIED_NATIVE=claude-code@VERSÃO` ou `codex@VERSÃO`. Reinicie o gateway (`gateway claude-code MODELO` ou `gateway codex MODELO`).
2. Em Integrações, a conexão deve listar "Retomar conversa" e "Parada confirmada", e a conversa mostra o mesmo aviso. Sem a variável, nenhum dos dois aparece e o texto continua funcionando.
3. Em `/agent`, peça "memorize a palavra AZUL". Em nova mensagem do mesmo chat, pergunte qual palavra. A ferramenta deve lembrar. Em outro chat, não deve. Confira que `~/.talkbyte-bridge/native-sessions.json` existe com modo 0600 e que o id não aparece em nada do servidor.
4. Peça um texto longo e use Parar. Esperado: "A ferramenta confirmou que parou." e o processo da ferramenta encerrado (`ps`). Se a ferramenta não confirmar, o texto antigo ("sem confirmação") deve aparecer.
5. Rode `talkbyte-bridge sessions forget-all` e repita a pergunta da etapa 3: a ferramenta não deve lembrar.
6. Registre só o resultado sanitizado e a versão: nomes e formato de `thread/resume` e `turn/interrupt` (Codex), `--resume` e SIGINT (Claude).

## Segurança do controle remoto (rede local)

Teste só na rede local; não abra portas nem mexa no firewall.

1. Inicie o servidor e vincule o celular pelo fluxo de Meus computadores.
2. No celular, inicie uma tentativa com pasta e deixe um pedido de aprovação pendente. Deixe o celular parado por bastante tempo: o vínculo não expira e a ação seguinte funciona. Em Meus computadores, desvincule o celular: a tentativa deve parar na hora, a aprovação pendente deve ser invalidada e o celular deve exigir novo vínculo.
3. Com `TALKBYTE_REMOTE_STARTS_PER_HOUR=2` e `TALKBYTE_REMOTE_DECISIONS_PER_MINUTE=2`, faça três inícios e três decisões pelo celular. O terceiro deve voltar 429 com `Retry-After`. O limite da conta soma os celulares (1,5 vez o do celular).
4. Em Integrações, abra Histórico de aprovações. Confira tipo, pasta (rótulo), decisão, quem decidiu (celular ou desktop) e "Prazo vencido", sem caminhos nem comandos. Outra conta não vê nada.
5. Sem `TALKBYTE_REMOTE_CROSS_NETWORK=1`, o celular na rede local (IP privado) funciona. Acesso por IP público ou por proxy não deve ser testado antes da D2.
