# Handoff do TalkByte

**Retomada atual · PR #54.** Comece pelo [Próximo Passo Exato](#5-próximo-passo-exato). A tabela antiga de próximas partes é histórica. A ordem atual está no [plano mestre](docs/MASTER_PLAN.md).

**Decisão do fundador · 14/12/2026.** Manter a identidade do PR #49 com preto como cor principal, detalhes amarelos e vermelhos e texto branco. Esta orientação substitui a paleta da etapa 48 do V3. Consulte o [resumo do protocolo](AGENTS.md#protocolo-de-engenharia-v3) e o [tema padrão](docs/MASTER_PLAN.md#71-tema-padrão-talkbyte).

## 1. Resumo do App

O TalkByte integra comunicação empresarial, Feed privado e controle autorizado de agentes. O backend Node.js 24 e TypeScript entrega HTML e eventos SSE. Usa PGlite com um processo por banco e Bridge local com conexões de saída. A correção de cursor está em `critical-10/channel-sse` sobre o PR #21 (`70923be`). A base da CRITICAL-10 está em `critical-10/postgres-concurrency`, criada a partir de `f256c23` com PR em rascunho sobre `integration/v70-checkpoints`. A branch `integration/v70-checkpoints` parte de `f39c201` em `v70-core`, PR #19 em rascunho sobre `release-platforms-v66` (#18, `a60fe77`), com a main `08e21cf` reconciliada. Confira o HEAD antes de editar. Leia [CLAUDE.md](CLAUDE.md) e consulte somente os documentos do incremento.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login passaram anteriormente no Chromium 156 em Linux.

A migração 1005 e o Bridge v2 em `4341845` introduziram uma concessão curta de uso único. A revisão `b02d1fe` corrigiu o envio indevido quando o cancelamento chega durante a resposta de `POST /api/bridge/v1/agent/dispatch`. O Bridge consulta `state` outra vez antes de enviar. A auditoria e o SSE diferenciam envio evitado, aborto do transporte e interrupção desconhecida. O [relatório](docs/CRITICAL_ENGINEERING_REPORT.md) documenta a reprodução. O teste HTTP observou o fechamento da conexão em loopback.

**CRITICAL-13, `ed2b086`.** O adaptador Ollama revalida o modelo depois da aprovação. O teste registrou zero envios para aliases remotos, inventários ambíguos e consultas com falha. O modelo local autorizado gerou uma chamada a `/api/chat` em transporte controlado. Cancelamento, revogação e vencimento durante a descoberta impediram o envio. Linux x64 com Node.js 24.22.3, lint, tipos, build e 41 testes aprovados.

**CRITICAL-01, `d314113`.** Composição dos seis checkpoints sobre o PR #19, sem merge. O registro comum de migrações inclui 1003 (threads), 1004 (Projects) e 1005 (concessão). Uma trava transacional antes da criação da tabela de versões evita a corrida na instalação inicial. Passaram 47 testes Node, 6 de política de arquivos, o ensaio de PWA no Chromium e a prévia Linux. Os três ZIPs foram inspecionados. [Evidências](docs/PROJECT_STATE.md).

**CRITICAL-10, `9db2898`.** Em PostgreSQL 16.15 descartável com conexões reais, respostas em threads e Projects já serializavam com a revogação: revogação primeiro rejeita a escrita, escrita primeiro faz a revogação esperar o commit. As mensagens de canal gravavam depois da remoção do membro. `apps/web/src/messages.ts` passou a travar `membership` como as threads. `tests/postgres-concurrency.test.ts` cobre remoção, rebaixamento, logout e isolamento quando `TALKBYTE_PG_PSQL` está definido. Lint, tipos, build e 50 testes passaram com PostgreSQL; sem ele, 47 passam e 3 ficam pulados. [Evidências](docs/CRITICAL_ENGINEERING_REPORT.md).

**CRITICAL-10, cursor SSE, `6b185c2`.** Após `membership FOR SHARE`, a escrita autorizada trava o canal com `FOR UPDATE` antes de reservar o ID. Dois ensaios isolados em PostgreSQL 17.6 passaram nos cinco testes, incluindo o controle negativo e a retomada sem perda nem duplicação. Lint, tipos, build e 47 testes locais passaram.

CRITICAL-10 em `critical-10/channel-rollback` confirmou que o rollback libera o escritor seguinte sem evento SSE revertido e que outro canal confirma independentemente. PostgreSQL 17.6 descartável passou duas vezes nos sete testes. Nenhuma mudança no runtime. [Reprodução](docs/POSTGRES_COMPATIBILITY.md).

O [histórico de alterações](CHANGELOG.md) reúne as prévias v0.1.0-preview.2 a .7 dos PRs #19 a #24.

CRITICAL-14 verificada em `69c4624`. O único workflow (`quality.yml`) já limita `verify` a `contents: read`, fixa ambas as actions por SHA completo e usa o lockfile via `npm ci`. CI do PR #24 aprovada (execução 48917801201). Nenhuma alteração no workflow.

**Sessão na escrita de canal** em `critical-10/channel-session`. Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

**Autorização em conversas diretas** em `critical-02/direct-session`. Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem a validade na escrita. O envio trava também a conversa.

**Criação de canais sob revogação** em `critical-02/channel-admin`. A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

**Convites e remoções com sessão válida** em `critical-02/invite-session`. Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida.

**A · Conversas de IA e avisos** · `product/agent-connections`. Registro local de adaptadores e conversas privadas por dispositivo e modelo. A sala de limites recebe sinais do Bridge e notifica por consentimento na página. Sem cota real integrada, execução v2 apenas Ollama. O texto continua volátil.

**B · Identidade** · [PR #48](https://github.com/Zybyte0retr0/VibeSaaS/pull/48) em `product/identity-b`. O checkpoint #35 já veio no #46. A 1006 preenche contas antigas e a 1007 protege grafias semelhantes. Perfis ficam ocultos por padrão.

**Desktop · Primeira execução privada** · `desktop/local-runtime`. O servidor desktop usa o diretório TalkByte no perfil de dados do usuário, banco PGlite e porta dinâmica em loopback. Cada execução exige uma credencial efêmera injetada pelo processo da janela.

**Cadastro · Nome de exibição** · `desktop/registration-label`. Rótulo do apelido no cadastro restaurado como Nome de exibição (apelido), mantendo o nome acessível aos leitores de tela e a identificação do campo original.

**Instaladores · Preview 2** · `desktop/preview-installers`. Electron com Node embutido, NSIS por usuário e Linux x64 em Debian e AppImage. Builds em .github/workflows/desktop.yml no PR desktop/preview-installers. Sem assinatura. O SmartScreen vai alertar. Confira a origem e o SHA-256. Dados do Windows em %APPDATA%/TalkByte. Não execute com privilégios elevados.

## 3. Decisões de Arquitetura

Atualize backend e Bridge juntos. Preserve a aprovação local explícita e o escopo por proprietário, workspace, sessão, dispositivo autenticado, operação e modelo. A concessão vale até cinco segundos e somente seu hash é persistido. Não repita despacho após perda de resposta. Reinício interrompe sessões ativas. Metadados de sessões finalizadas têm retenção de sete dias. Prompts e respostas são voláteis. O Bridge continua sem ferramentas nem acesso aos projetos. Preserve controles nativos dos provedores e configurações privadas. Consulte o [contrato](docs/REMOTE_PROTOCOL.md).

A listagem inicial não autoriza o envio. Preserve a nova leitura de `/api/tags` sem texto, a verificação final de estado e prazo e o seletor obrigatório `:local`. Mantenha a recusa de respostas ambíguas. A proteção contra troca de alias entre consulta e envio depende de um servidor local confiável que respeite esse seletor.

## 4. Pendências e Bugs

Revogar depois da última leitura ainda pode coincidir com o envio. O monitor espera 250 ms entre consultas, com timeout de um segundo por consulta. Falta medir a parada real da inferência. Ollama indisponível nesta máquina. Codex local validou inicialização, Claude permanece experimental e Windows 10/11 ainda requer teste. PostgreSQL 17.6 passou na instalação concorrente, atualização de nove para onze migrações, reaplicação e restauração de teste. Pool opcional por socket local em `critical-10/pool-recovery`. Falta qualificar a operação em produção. As escritas que dependem de associação travam `membership` com `FOR SHARE` e mantêm a ordem das travas. Em `REPEATABLE READ`, o SQLSTATE `40001` nas travas de sessão ou associação resulta na recusa habitual após rollback. Cursores antigos que já ultrapassaram mensagens exigem releitura do histórico. Toda escrita de canal deve usar a mesma ordem de travas. OSV recebeu HTTP 403.

As alterações de instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152` já estão na composição. Não reaplique os patches. Projects tem apenas persistência e consultas. O inventário v7 cobre 00–29. Os PRs históricos #1 e #17 conflitam em `docs/PRIVATE_SETUP.md`. A composição já preserva a configuração da main e as orientações de rotação. [Plano de integração](docs/PR_INTEGRATION_PLAN.md).

## Próximas partes do projeto

O TalkByte reúne comunicação e IAs do próprio usuário em um só app para devs, inspirado em Slack e Discord. A [especificação](docs/PRODUCT_SPEC.md) detalha cada passo. A sequência abaixo é de desenvolvimento futuro.

| Parte | 1. Módulos e dados | 2. Fluxo e telas | 3. Teste e aceite |
| --- | --- | --- | --- |
| A1 · Adaptadores | Bridge e registro de conexões por conta, workspace, dispositivo e instância | Conectar Claude, Codex, IA local, Cursor, Vercel v0 e outras ferramentas por interfaces oficiais | Contratos inválidos e revogação bloqueiam operações. Só anunciar capacidades verificadas |
| A2 · Desktop e celular | Bridge Desktop, pareamento de uso único e sessões autorizadas | Windows e Linux primeiro. Depois PWA para controlar de onde estiver a IA no computador por chat | Dois dispositivos, aprovação local, queda de rede e cancelamento sem repetir despacho |
| A3 · Chat privado | Sessões de agente e cursor por conexão, texto volátil | Um chat por IA com dispositivo, estado e resposta em tempo real | Duas IAs simultâneas sem vazamento ou mistura de respostas |
| A4 · Avisos | Eventos por conexão, recurso, ciclo e estado, leitura por conta | Chat separado compartilhado pelas IAs do dono e notificação consentida de retorno de limites | Repetir e atrasar eventos. Um aviso por retorno confirmado e nenhum por simples estimativa |
| B · Identidade | Conta com nome único normalizado, apelido livre repetível com filtro de palavrões e código público aleatório de 11 caracteres alfanuméricos. Índices únicos e nova tentativa limitada em colisão | Cadastro e perfil com os três campos, apelido no chat, busca por nome de usuário ou código | Concorrência, Unicode, colisão e privacidade. Encontrar pessoa sem expor contato |
| C · Workspaces | Auth e colaboração, vários espaços próprios e associações por papel | Criar e alternar empresa própria, outra empresa e clientes | Revogação e troca encerram acessos e streams antigos |
| D · Comunidades | Tema, linguagem, membros e sala moderada | Catálogo e chat incluindo Dev com SI (superinteligência) | Remoção e bloqueio impedem novas leituras e escritas |
| E · Rede de devs | Feed próprio, posts, comentários e visibilidade | Conversas sobre IA, tecnologia, SI, AGI, programação, carreira dev e criação de SaaS | Moderação, paginação e separação do X e RSS/Atom |
| F · Skills | Catálogo de versões personalizadas, hashes e licenças | Revisar e compartilhar para Claude e Codex | Rejeitar adulteração e exportar só versão autorizada, sem executar conteúdo |
| G · X | Adaptador oficial e autorização privada por conta | Aba separada, configuração do usuário documentada e revogação | Testar escopos, limites e expiração. Sem contratação ou acesso indevido |
| Visual transversal | Views, CSS e preferências por conta | Desktop caprichado, depois celular, foco e estados claros | Validar contraste, teclado, zoom, leitura e toque sem perder funcionalidades |

Após G, auditar segurança, testes e qualidade. Plugins do TalkByte para Claude e Codex ficam apenas anotados para depois do produto pronto.

## Regra permanente de publicação

Quando solicitada, prepare a Preview somente em rascunho privado conforme [AGENTS.md](AGENTS.md). Confira CI e empacotamento verdes no mesmo SHA do PR e do rascunho, baixe os anexos e valide o manifesto SHA-256. Registre o resultado no PR. **Publicar como pré-lançamento privado exige o sim explícito do dono neste chat para essa versão e SHA.** Sem o sim, mantenha o rascunho sem criar tag. Nunca publique como latest ou estável.

**A última prévia publicada é a Preview 4** (`77206a3`). A Preview 5 (`b686bb7`) permanece em rascunho aguardando o sim do dono. [Verificação dos anexos no PR #45](https://github.com/Zybyte0retr0/VibeSaaS/pull/45#issuecomment-7660992589).

## Preview 4 · Interface e navegação

`desktop/preview-4` parte de `desktop/preview-3` (#42, `5a1555a`). Em 1024×640 com 21 canais e 24 mensagens sintéticas, a página anterior media 3.076 px de altura. A nova mede 640 px. A lateral, o histórico e o trilho têm rolagem própria. O menu móvel fecha com Escape. Rascunhos, âncoras de leitura e indicadores de novas mensagens valem durante a navegação interna de uma aba. Não persistir texto privado em armazenamento do navegador.

Reproduza com Node 24, Chromium e Playwright Python. Rode `npm ci`, `npm run lint`, `npm run typecheck`, `npm test` (inclui build), `python3 -B tests/browser/auth_forms.py` e `python3 -B tests/browser/workspace_layout.py`. O último teste abre um servidor descartável e cobre rolagem, zoom, SSE, envio, Feed e pareamento. O argumento opcional é um diretório privado fora do Git para capturas sintéticas. Nunca capture um código. Testes no Chromium Linux passaram em 1366×768, 1024×640, 390×844 e zoom 125%. A suíte padrão teve 51 aprovações e 12 casos condicionais pulados.

Feed usa fonte, domínio e horário de importação reais. Não carrega imagens externas nem inventa autoria. O servidor web autenticado permite parear um Bridge. O isolamento do desktop continua bloqueando clientes externos. O teste com a API web não comprova a conexão de um Bridge externo ao aplicativo instalado.

## Preview 5 · Rolagem e leitura

A branch `desktop/preview-5-scroll` parte do [PR #44](https://github.com/Zybyte0retr0/VibeSaaS/pull/44) em `7db4c84`. A entrega usa a interface da Preview 4. As outras alterações locais de inicialização, Feed e desinstalação continuam separadas.

Para repetir no Linux com Node 24, Python 3 e Chromium no PATH, execute na raiz de um checkout limpo. O ensaio usa um banco em memória, 57 canais e 80 mensagens iniciais geradas no teste. Não requer servidor externo.

```bash
npm ci --ignore-scripts
npm run build
venv="$(mktemp -d)/venv"
python3 -m venv "$venv"
"$venv/bin/python" -m pip install playwright==1.62.0
"$venv/bin/python" -B tests/browser/workspace_layout.py
```

O teste em 1024 × 640 começa com o histórico no meio, usa a roda sobre a lateral até o último canal e rola o histórico de volta sem mover a lateral. Em controle negativo temporário, bloquear a roda na lateral fez o teste falhar. O cenário de SSE verifica que o aviso preserva o rascunho e leva à nova mensagem. Em 390 × 844, Escape fecha a gaveta e devolve o foco.

## Preview 6 · Recuperação e correções P0

O [PR #46](https://github.com/Zybyte0retr0/VibeSaaS/pull/46) preserva o trabalho local sobre o #45. O [PR #47](https://github.com/Zybyte0retr0/VibeSaaS/pull/47) lista as referências de recuperação. Não reaplicar os checkpoints antigos sobre a integração. A auditoria encontrou duas aberturas simultâneas possíveis do mesmo PGlite e uma espera sem limite antes de mostrar a janela. A nova reserva de perfil e o worker com prazos cobrem esses riscos. O teste do Electron Linux passou em loopback isolado com a porta 3000 ocupada, incluindo reinício e recuperação da mensagem.

O Feed perdia 40 px ao limpar a confirmação da importação. Agora favoritar preserva a mensagem e a posição. Passou o ensaio ampliado com 100 canais, 98 mensagens iniciais, revogação e zoom. [Comandos de reprodução](docs/TESTES_DESKTOP.md).

## Preview 7 · Correção da abertura no mesmo PR #46

A [Preview 6](https://github.com/Zybyte0retr0/VibeSaaS/pull/46#issuecomment-7661372342) passou nos hashes mas falhou de forma intermitente ao abrir o cadastro antes de terminar o login. Não distribuir. O teste agora segura o CSS inicial para reproduzir a corrida. A aplicação aguarda a navegação local substituta dentro do mesmo prazo. O SHA e os anexos da Preview 6 continuam preservados em rascunho. A Preview 7 usa a mesma branch `desktop/preview-6`, sem reutilizar o número da versão anterior.

## 5. Próximo Passo Exato

**Decisões do fundador · 14/12/2026**

1. **Merge na main (D1).** O fundador autoriza integrar todo PR com alteração boa e útil, 100% concluído, CI verde no commit final, sem regressão conhecida nem segredos e com conflitos resolvidos sem force push. Evitar acumular rascunhos prontos. Deixar de fora e listar, com o motivo, cada PR que ainda depende de teste real exclusivo do fundador. Releases e instalação de skills continuam exigindo o sim explícito dele.
2. **Partes difíceis primeiro.** Quando o limite renovar, priorizar o trabalho mais difícil do plano antes de documentação ou acabamento. Começar pela [integração da pilha](docs/PR_INTEGRATION_PLAN.md) na main em ordem de dependência, aplicando os critérios acima. Resolver o conflito do #17 com a main e conciliar as migrações 1009 a 1011 entre #49 e #54. Depois integrar a A4 5/8 de `wip/limit-notices-a4-5` e seguir para [Comunidades](docs/COMMUNITIES_PLAN.md).

**Checkpoint V3 · T1 validada no [PR #54](https://github.com/Zybyte0retr0/VibeSaaS/pull/54).** A [A3](docs/AGENT_CHATS_PLAN.md) terminou em `5ec8bbe`. A [A4](docs/LIMIT_NOTICES_PLAN.md) chegou a **4/8** em `product/limit-notices-a4` sobre o #53. O avanço rápido preservou `wip/limit-notices-a4` em `a8c7700`. O commit `4a2324c` verifica que “Estimado” e “Confirmado” são distintos. [CI da T1](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/49192975842). Não reaplicar o WIP.

**Evidência.** Lint, tipos, build e 78 testes padrão passaram. Em PostgreSQL 17.6 sem rede passaram os 17 opcionais, a migração 1015 e 11 testes de avisos, vínculo e histórico. Para reproduzir, rode `node --experimental-transform-types --test tests/agent-notices.test.ts` em PGlite e depois com `TALKBYTE_TEST_SOCKET` apontando para o socket descartável de um `pool_test` vazio, conforme `scripts/test-postgres-pool.sh`. Rode o script completo separadamente. Após o build, use `python3 -B tests/browser/limit_notices.py` para validar os rótulos e duas abas. Somente fontes sintéticas.

**Após a pilha · A4 5/8, preferências e navegador.** Retomar a WIP em `d320fa0` e conferir os itens abaixo sem refazer o que já existe. Confira `git status -sb`, `gh pr view 54 --json headRefOid,baseRefName,isDraft` e `gh pr checks 54`. Reutilize `notification_pref` da 1015. A 1016 está proposta para comunidades e deve ser reconferida antes de uso.

1. Criar `tests/notifications.test.ts` com duas contas. Verificar os padrões (limites, respostas e menções ligados, feeds desligados), persistência, isolamento, sessão revogada e origem inválida.
2. Implementar GET e PUT em `/api/notification-preferences` com `notifications.ts` e `server.ts`. Em `views.ts` e `limits.js`, separar preferência da conta e permissão do aparelho. A ponta do #54 ainda não contém a tela de configurações da ponta do #49. Conferir essa diferença antes de definir a navegação. Não alterar temas.
3. Em Chromium, simular permissão negada, concedida, desativação e troca de conta. Exigir clique explícito, um alerta genérico sem texto privado e sala utilizável sem permissão. Validar nos dois bancos e repetir suíte e scanners. Desktop e Web Push ficam nos passos 6–8.

### Pilha de rascunhos #46 a #54

| PR | Branch | Base | Entrega |
| --- | --- | --- | --- |
| #46 | `desktop/preview-6` | #45 | Desktop, inicialização e Feed |
| #47 | `backup/codex-ambiente` | #46 | Backup paralelo, fora da sequência de produto |
| #48 | `product/identity-b` | #46 | B · Identidade |
| #49 | `product/workspaces-c` | #48 | C · Workspaces e temas |
| #50 | `docs/master-plan` | #49 | Plano mestre |
| #51 | `product/ai-gateway-a1` | #50 | A1 · Gateway e adaptadores |
| #52 | `product/device-link-a2` | #51 | A2 · Vínculo local e controle remoto |
| #53 | `product/agent-chats-a3` | #52 | A3 · Chat por IA concluído |
| #54 | `product/limit-notices-a4` | #53 | A4 · Esquema, confirmações, sala privada e lembretes (4/8) |

Reservar ao dono a decisão D2 (servidor), as sondas reais de Claude Code e Codex e o teste com celular físico. O ensaio móvel da A2 usou Chromium emulado a 390 px.

### Referência da Parte B

**Parte B · product/identity-b** — Revise o [PR #48](https://github.com/Zybyte0retr0/VibeSaaS/pull/48) sobre `desktop/preview-6` (`1ae95fa`) com `gh pr checks 48` e `gh pr diff 48`. Dados em `c0ee92b`, telas em `5d50190` e regressões no topo do PR. A versão final da 1007 também impede uma terceira grafia entre homônimos visuais antigos. Para reproduzir, use um banco descartável novo ou da 1006. Um banco de teste que já aplicou a 1007 intermediária não reaplica a função sozinho.

Rode `npm ci`, `npm run lint`, `npm run typecheck` e `npm test`. Depois, com Chromium e Playwright, execute `python3 -B tests/browser/auth_forms.py` e `python3 -B tests/browser/identity.py`. Para PostgreSQL isolado use `bash scripts/test-postgres-pool.sh` com a imagem local `postgres:17.6-bookworm`. Revise a política de nomes e o filtro local antes de integrar. Não gere instaladores nesta etapa.

### Verificações de desktop independentes

Confira `gh pr checks 46`, `gh pr view 46 --json headRefOid` e os hashes no comentário do #46. Repita o [teste offline](docs/TESTES_DESKTOP.md) com o DEB verificado. Em Windows x64 nativo, use o instalador da Preview 7 do rascunho privado se tiver acesso autorizado. Siga o roteiro abaixo, teste reinstalação, desinstalação e preservação do perfil. Verifique o menu com touchpad físico. O teste em Chromium não cobre esses cenários. Não abra o mesmo perfil com outra versão durante o ensaio.

Mantenha as Previews 5, 6 e 7 em rascunho. A última publicada é a 4. A publicação de cada versão exige autorização explícita do dono.

**Referência histórica da Preview 2.** A branch `docs/preview-2-validation` parte do [#40](https://github.com/Zybyte0retr0/VibeSaaS/pull/40) (`39263e0`). Em 12/12/2026, a [pilha #19 a #40](docs/PR_INTEGRATION_PLAN.md) tinha CI verde. Apenas documentos mudaram entre o #38 e o #40. O Cloud disponível é Linux x86_64. A instalação e todos os cenários interativos abaixo continuam pendentes.

O [pré-lançamento privado](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.2) saiu do PR #38, commit `00e7962`, após a [execução 48943922284](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48943922284). O Actions gerou EXE, DEB, AppImage e `SHA256SUMS.txt`. É uma versão de teste sem assinatura. O SmartScreen vai alertar. A instalação nativa ainda precisa de teste.

### Roteiro de aceitação no Windows

1. Prepare um perfil descartável de usuário comum sem Node instalado (`Get-Command node -ErrorAction SilentlyContinue` não deve localizar o comando). Confirme que `Test-Path "$env:APPDATA\TalkByte\postgres"` retorna `False`. Se já existir um banco, use outro perfil sem apagar dados.
2. Pelo navegador, baixe da versão privada apenas `TalkByte-0.1.0-preview.7-win-x64.exe` e `SHA256SUMS.txt` em pasta vazia. No PowerShell dessa pasta, rode `Get-FileHash .\TalkByte-0.1.0-preview.7-win-x64.exe -Algorithm SHA256`. Compare os 64 dígitos com a única linha desse nome no manifesto e com as notas da versão, ignorando maiúsculas. **Pare antes de executar se faltar uma referência ou houver divergência.** Verifique sempre o arquivo local.
3. Instale sem elevar privilégios. Se houver bloqueio de política, registre o impedimento e pare. Mantenha as proteções ativas. Abra TalkByte Preview 7 pelo menu Iniciar. Espere a tela de cadastro sem instalar dependências. Confirme que o mesmo teste de pasta agora retorna `True`.
4. Com dados fictícios, cadastre A, crie um canal, envie uma mensagem e crie um convite de **Membro**. Guarde o código apenas durante o teste. Saia e confirme que voltar não permite acessar conteúdo privado. Cadastre B, aceite o convite e confira a mensagem no workspace de A. Envie uma mensagem direta para A. Saia, entre como A e confirme que a mensagem aparece apenas na conversa direta. Responda e feche todas as janelas do app.
5. Use o isolamento de rede do ambiente de teste, mantendo o loopback. Em outro PowerShell comum, reserve a porta com `$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 3000)` e depois `$listener.Start()`. Se já estiver ocupada, não encerre o processo existente. Confirme com `Get-NetTCPConnection -LocalPort 3000 -State Listen` que há escuta em 127.0.0.1 ou 0.0.0.0. Sem essa confirmação, o cenário fica pendente.
6. Reabra sem internet enquanto a porta continua ocupada. Entre como B e confira o canal, a conversa e a resposta de A, sem duplicação. Envie nova mensagem, saia e confirme a entrega como A após novo reinício. Verifique novamente o diretório e a escuta. Libere apenas a reserva criada por você com `$listener.Stop()` na mesma sessão.

Aprove somente se todos os resultados esperados ocorrerem sem travamento, acesso indevido ou perda de dados. Registre versão e arquitetura do Windows, perfil comum, ausência de Node, versão do pacote, resultado da integridade e, por etapa, esperado, observado e estado (passou, falhou ou bloqueado). Omita dados pessoais, convites, logs e conteúdo de mensagens.

Depois, teste DEB e AppImage no Linux conforme o guia da versão no GitHub Releases. Não recrie a tag nem republique a prévia. C a G continuam pausadas.
