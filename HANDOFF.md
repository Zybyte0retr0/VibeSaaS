# Handoff do TalkByte

## 1. Resumo do App

O TalkByte integra comunicação empresarial, Feed privado e controle autorizado de agentes. O backend Node.js 24 e TypeScript entrega HTML e eventos SSE. Usa PGlite com um processo por banco e Bridge local com conexões de saída. A correção de cursor está em `critical-10/channel-sse` sobre o PR #21 (`70923be`). A base da CRITICAL-10 está em `critical-10/postgres-concurrency`, criada a partir de `f256c23` com PR em rascunho sobre `integration/v70-checkpoints`. A branch `integration/v70-checkpoints` parte de `f39c201` em `v70-core`, PR #19 em rascunho sobre `release-platforms-v66` (#18, `a60fe77`), com a main `08e21cf` reconciliada. Confira o HEAD antes de editar. Leia [CLAUDE.md](CLAUDE.md) e consulte somente os documentos do incremento.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login passaram anteriormente no Chromium 156 em Linux.

A migração 1005 e o Bridge v2 em `4341845` introduziram concessão curta de uso único. A revisão `b02d1fe` corrigiu o envio indevido quando o cancelamento chega durante a resposta de `POST /api/bridge/v1/agent/dispatch`. O Bridge consulta `state` outra vez antes de enviar. A auditoria e o SSE diferenciam envio evitado, aborto do transporte e interrupção desconhecida. O [relatório](docs/CRITICAL_ENGINEERING_REPORT.md) documenta a reprodução. O teste HTTP observou o fechamento da conexão em loopback.

**CRITICAL-13, `ed2b086`.** O adaptador Ollama revalida o modelo depois da aprovação. O teste registrou zero envios para aliases remotos, inventários ambíguos e consultas com falha. O modelo local autorizado gerou uma chamada a `/api/chat` em transporte controlado. Cancelamento, revogação e vencimento durante a descoberta impediram o envio. Linux x64 com Node.js 24.22.3, lint, tipos, build e 41 testes aprovados.

**CRITICAL-01, `d314113`.** Composição dos seis checkpoints sobre o PR #19, sem merge. O registro comum de migrações inclui 1003 (threads), 1004 (Projects) e 1005 (concessão). Uma trava transacional antes da criação da tabela de versões evita a corrida na instalação inicial. Passaram 47 testes Node, 6 de política de arquivos, o ensaio de PWA no Chromium e a prévia Linux. Os três ZIPs foram inspecionados. [Evidências](docs/PROJECT_STATE.md).

**CRITICAL-10, `9db2898`.** Em PostgreSQL 16.15 descartável com conexões reais, respostas em threads e Projects já serializavam com a revogação: revogação primeiro rejeita a escrita, escrita primeiro faz a revogação esperar o commit. As mensagens de canal gravavam depois da remoção do membro. `apps/web/src/messages.ts` passou a travar `membership` como as threads. `tests/postgres-concurrency.test.ts` cobre remoção, rebaixamento, logout e isolamento quando `TALKBYTE_PG_PSQL` está definido. Lint, tipos, build e 50 testes passaram com PostgreSQL; sem ele, 47 passam e 3 ficam pulados. [Evidências](docs/CRITICAL_ENGINEERING_REPORT.md).

**CRITICAL-10, cursor SSE, `6b185c2`.** Após `membership FOR SHARE`, a escrita autorizada trava o canal com `FOR UPDATE` antes de reservar o ID. Dois ensaios isolados em PostgreSQL 17.6 passaram nos cinco testes, incluindo o controle negativo e a retomada sem perda nem duplicação. Lint, tipos, build e 47 testes locais passaram.

CRITICAL-10 em `critical-10/channel-rollback` confirmou que rollback libera o escritor seguinte sem evento SSE revertido e que outro canal confirma independentemente. PostgreSQL 17.6 descartável passou duas vezes nos sete testes. Nenhuma mudança no runtime. [Reprodução](docs/POSTGRES_COMPATIBILITY.md).

O [histórico de alterações](CHANGELOG.md) reúne as prévias v0.1.0-preview.2 a .7 dos PRs #19 a #24.

CRITICAL-14 verificada em `69c4624`. O único workflow (`quality.yml`) já limita `verify` a `contents: read`, fixa ambas as actions por SHA completo e usa o lockfile via `npm ci`. CI do PR #24 aprovada (execução 48917801201). Nenhuma alteração no workflow.

**Sessão na escrita de canal** em `critical-10/channel-session`. Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

**Autorização em conversas diretas** em `critical-02/direct-session`. Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem validade na escrita. O envio trava também a conversa.

**Criação de canais sob revogação** em `critical-02/channel-admin`. A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

## 3. Decisões de Arquitetura

Atualize backend e Bridge juntos. Preserve aprovação local explícita e escopo por proprietário, workspace, sessão, dispositivo autenticado, operação e modelo. A concessão vale até cinco segundos e somente seu hash é persistido. Não repita despacho após perda de resposta. Reinício interrompe sessões ativas. Metadados de sessões finalizadas têm retenção de sete dias. Prompts e respostas são voláteis. O Bridge continua sem ferramentas nem acesso aos projetos. Preserve controles nativos dos provedores e configurações privadas. Consulte o [contrato](docs/REMOTE_PROTOCOL.md).

A listagem inicial não autoriza o envio. Preserve a nova leitura de `/api/tags` sem texto, a verificação final de estado e prazo e o seletor obrigatório `:local`. Mantenha a recusa de respostas ambíguas. A proteção contra troca de alias entre consulta e envio depende de um servidor local confiável que respeite esse seletor.

## 4. Pendências e Bugs

Revogar depois da última leitura ainda pode coincidir com o envio. O monitor espera 250 ms entre consultas, com timeout de um segundo por consulta. Falta medir a parada real da inferência. Ollama indisponível nesta máquina. Codex local validou inicialização, Claude permanece experimental e Windows 10/11 ainda requer teste. PostgreSQL 17.6 passou na instalação concorrente, atualização de nove para onze migrações, reaplicação e restauração de teste. Pool opcional por socket local em `critical-10/pool-recovery`. Falta qualificar a operação em produção. As escritas que dependem de associação travam `membership` com `FOR SHARE` e mantêm a ordem das travas. Em `REPEATABLE READ`, o SQLSTATE `40001` nas travas de sessão ou associação resulta na recusa habitual após rollback. Cursores antigos que já ultrapassaram mensagens exigem releitura do histórico. Toda escrita de canal deve usar a mesma ordem de travas. OSV recebeu HTTP 403.

As alterações de instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152` já estão na composição. Não reaplique os patches. Projects tem apenas persistência e consultas. O inventário v7 cobre 00–29. Os PRs históricos #1 e #17 conflitam em `docs/PRIVATE_SETUP.md`. A composição já preserva a configuração da main e as orientações de rotação. [Plano de integração](docs/PR_INTEGRATION_PLAN.md).

## 5. Próximo Passo Exato

**Prompt de retomada**

> Parta de critical-02/channel-admin. Proteja emissão, aceitação e revogação de convites e a remoção de membros contra sessão inválida e expiração durante esperas. Execute os testes em PostgreSQL descartável e preserve PGlite. Ollama real e Windows nativo ficam para Claude Code Desktop.
