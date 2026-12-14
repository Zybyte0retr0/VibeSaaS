# TalkByte — Relatório de mudanças dos PRs #19 a #27

**Recorte histórico** · 26 commits desde a base `a60fe77` (exclusiva) até `edd917a` (inclusive), antes da inclusão deste relatório. Os nove PRs estavam em rascunho. A sequência de prévias do [changelog](../CHANGELOG.md) cobre #19 a #24.

As duas cronologias usam UTC. A primeira usa a abertura do PR e o hash da ponta consultada. A segunda usa a data de gravação do commit no Git e a branch do PR que o introduziu na pilha. Um PR pode receber commits depois de aberto. As listas por PR mostram a diferença líquida contra a base. As listas por commit comparam com o primeiro pai, inclusive na mesclagem histórica. A indica adição, M modificação, D exclusão e R renomeação.

Os testes vêm das descrições dos PRs, do changelog e do [handoff](../HANDOFF.md). As contagens representam execuções independentes e não devem ser somadas. O GitHub indicava sucesso na CI dos nove PRs no recorte. Não houve nova execução local das suítes para redigir o relatório.

## Entregas por abertura

### PR #19 — Validar o despacho do Bridge e recuperar autenticação no navegador

2026-12-11 17:09:55 UTC · `f39c201` · `v70-core` → `release-platforms-v66` · 14 commits

**CRITICAL-09 e CRITICAL-13.** Protegeu a autorização e a origem do modelo antes de despachar texto e recuperou a autenticação pelo navegador.

- A primeira composição passou em 33 testes. Cadastro, saída e login foram verificados no Chromium 156 em Linux. Codex App Server iniciou por stdio. O pacote foi reproduzido byte a byte.
- A etapa da concessão passou em 36 testes. PGlite temporário cobriu concorrência, expiração, revogação e reinício. PostgreSQL 17.6 passou de oito migrações com restauração testada para nove aplicadas e reaplicadas.
- A validação de origem passou em 41 testes. Houve zero chamadas de chat nos bloqueios e uma chamada local controlada. O ensaio HTTP demonstrou fechamento do transporte. Lint, tipos e build passaram. Gitleaks, Semgrep local e npm audit sem achados no escopo informado.

**Arquivos (35)** · M `AGENTS.md` · M `CHANGELOG.md` · M `CLAUDE.md` · A `HANDOFF.md` · M `apps/bridge/adapters/local-session.mjs` · A `apps/bridge/adapters/ollama-validation.mjs` · M `apps/bridge/adapters/ollama.mjs` · M `apps/bridge/adapters/remote-agent.mjs` · M `apps/bridge/desktop.mjs` · M `apps/web/public/agent.js` · M `apps/web/src/agent-migration.ts` · M `apps/web/src/agent-sessions.ts` · M `apps/web/src/database.ts` · M `apps/web/src/server.ts` · M `docs/AI_INTEGRATIONS.md` · M `docs/BRIDGE_LOCAL_TESTING.md` · A `docs/CLAUDE_ROADMAP.md` · A `docs/CRITICAL_ENGINEERING_REPORT.md` · A `docs/MODEL_ROUTING.md` · M `docs/PROJECT_STATE.md` · A `docs/PROTOCOL_V7.md` · A `docs/PROTOCOL_V80.md` · M `docs/PROVIDER_CAPABILITIES.md` · M `docs/PR_INTEGRATION_PLAN.md` · M `docs/REMOTE_PROTOCOL.md` · M `docs/THREAT_MODEL.md` · A `scripts/measure-local.mjs` · A `scripts/release/source-kit.py` · A `scripts/verify-codex-stdio.mjs` · M `scripts/verify-postgres-schema.mjs` · M `tests/agent-adapter.test.ts` · A `tests/browser/auth_forms.py` · A `tests/ollama-fixture.ts` · A `tests/ollama-validation.test.ts` · M `tests/workspace.test.ts`

### PR #20 — CRITICAL-01 · Consolidar checkpoints e serializar a instalação do esquema

2026-12-12 01:21:33 UTC · `f256c23` · `integration/v70-checkpoints` → `v70-core` · 2 commits

**CRITICAL-01.** Consolidou seis frentes sem reaplicar patches. Preservou 1005 ao preencher 1003 e 1004, eliminou duplicação na política de origem e limitou o cache offline à tela e ao CSS.

Passaram lint, tipos, build, 47 testes Node e seis Python. Três esquemas PGlite e PostgreSQL 17.6 descartável cobriram instalação concorrente, atualização de nove para onze versões, reaplicação e restauração. ZIPs Linux, Windows e Bridge verificados. Setup, diagnóstico e PWA testados em Linux. Gitleaks, Semgrep com quatro regras e npm audit sem achados no escopo verificado.

**Arquivos (43)** · M `.github/workflows/quality.yml` · M `CLAUDE.md` · M `HANDOFF.md` · M `apps/web/public/live.js` · A `apps/web/public/manifest.webmanifest` · A `apps/web/public/pwa-client.js` · A `apps/web/public/pwa-offline.js` · A `apps/web/public/pwa/icon-180.png` · A `apps/web/public/pwa/icon-192.png` · A `apps/web/public/pwa/icon-512.png` · A `apps/web/public/pwa/offline.css` · A `apps/web/public/pwa/offline.html` · M `apps/web/public/style.css` · M `apps/web/src/database.ts` · M `apps/web/src/main.ts` · A `apps/web/src/migration-plan.ts` · A `apps/web/src/project-migration.ts` · A `apps/web/src/projects.ts` · M `apps/web/src/server.ts` · A `apps/web/src/thread-migration.ts` · A `apps/web/src/threads.ts` · M `apps/web/src/views.ts` · M `docs/CLAUDE_ROADMAP.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md` · M `docs/PR_INTEGRATION_PLAN.md` · A `docs/PWA.md` · M `docs/RELEASE_INSTALLATION.md` · M `docs/SCANNERS.md` · A `docs/V7_REQUIREMENTS_INVENTORY.md` · M `scripts/release/Start-TalkByte.cmd` · A `scripts/release/launch.mjs` · M `scripts/release/package.py` · M `scripts/release/source-kit.py` · M `scripts/release/start-talkbyte.sh` · A `scripts/security/private_file_guard.py` · M `scripts/verify-postgres-schema.mjs` · A `tests/browser/pwa-smoke.py` · A `tests/checkpoint-migrations.test.ts` · A `tests/release-launch.test.ts` · A `tests/security/test_private_file_guard.py` · M `tests/workspace.test.ts`

### PR #21 — CRITICAL-10: serializar mensagens de canal com a revogação e testar as duas ordens no PostgreSQL

2026-12-12 01:44:33 UTC · `70923be` · `critical-10/postgres-concurrency` → `integration/v70-checkpoints` · 2 commits

**CRITICAL-10.** Corrigiu a escrita de canal após remoção do membro. Threads e Projects já protegiam a associação. Em PostgreSQL 16.15, as duas ordens foram observadas com conexões independentes. A escrita perdeu quando a revogação confirmou primeiro. Na ordem inversa, a revogação aguardou e a escrita seguinte foi negada.

Instalação, lint, tipos e build passaram. Com PostgreSQL, 50/50 passaram. Sem ele, 47 passaram e três foram pulados. Houve isolamento entre workspaces e recusa para convidados e removidos. Onze versões de esquema verificadas duas vezes. Auditoria npm e política de arquivos sem achados.

**Arquivos (10)** · M `CLAUDE.md` · M `HANDOFF.md` · A `apps/web/src/messages.ts` · M `apps/web/src/server.ts` · M `docs/CLAUDE_ROADMAP.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md` · A `tests/postgres-concurrency.test.ts` · A `tests/postgres-psql.ts`

### PR #22 — CRITICAL-10 · Preservar a ordem de commit e o cursor SSE por canal

2026-12-12 01:49:37 UTC · `f3ba0b6` · `critical-10/channel-sse` → `critical-10/postgres-concurrency` · 2 commits

**CRITICAL-10.** O controle entregou o ID 4 antes da confirmação do 3. Retomar do 4 omitia o 3. A trava por canal preservou o leitor e a sequência de entrega.

Cinco testes passaram em cada uma de duas instâncias PostgreSQL 17.6 sem rede. Lint, tipos, build e 47 testes locais passaram. Gitleaks, Semgrep e npm audit sem achados no escopo verificado.

**Arquivos (5)** · M `HANDOFF.md` · M `apps/web/src/messages.ts` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/PROJECT_STATE.md` · M `tests/postgres-concurrency.test.ts`

### PR #23 — CRITICAL-10 · Validar rollback e independência entre canais

2026-12-12 02:04:10 UTC · `b806d29` · `critical-10/channel-rollback` → `critical-10/channel-sse` · 1 commit

**CRITICAL-10.** Ampliou a cobertura de rollback e independência por canal para verificar a granularidade das travas.

Sete testes passaram duas vezes no PostgreSQL 17.6 isolado. Lint, tipos e build passaram. Na suíte padrão, 47 passaram e sete ficaram condicionais. Gitleaks, controle de arquivos, Semgrep direcionado e npm audit sem achados.

**Arquivos (5)** · M `HANDOFF.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md` · M `tests/postgres-concurrency.test.ts`

### PR #24 — CRITICAL-10 · Recusar escrita após conflito de autorização em REPEATABLE READ

2026-12-12 02:13:07 UTC · `69c4624` · `critical-10/serialization-denial` → `critical-10/channel-rollback` · 1 commit

**CRITICAL-10.** Reproduziu o erro de serialização em REPEATABLE READ e passou a devolver a recusa de acesso habitual. Oito testes PostgreSQL 17.6 passaram após a correção, incluindo READ COMMITTED e REPEATABLE READ. Lint, tipos, npm test e verificações locais de segurança passaram.

**Arquivos (7)** · M `HANDOFF.md` · A `apps/web/src/access-lock.ts` · M `apps/web/src/messages.ts` · M `apps/web/src/projects.ts` · M `apps/web/src/threads.ts` · M `tests/postgres-concurrency.test.ts` · M `tests/postgres-psql.ts`

### PR #25 — Documentar prévias v0.1.0-preview.2 a .7 do TalkByte

2026-12-12 02:21:54 UTC · `9402b25` · `docs/preview-2-7` → `critical-10/serialization-denial` · 1 commit

**CRITICAL-14, verificação de CI.** Reuniu o histórico das entregas para revisão. O handoff registra permissões limitadas a leitura de conteúdo, actions por SHA e instalação pelo lockfile. A execução 48917801201 do #24 passou. Nenhuma mudança no workflow.

**Arquivos (2)** · M `CHANGELOG.md` · M `HANDOFF.md`

### PR #26 — Continuidade do TalkByte no Claude Code Desktop

2026-12-12 02:53:29 UTC · `9b3b5eb` · `docs/claude-desktop-handoff` → `docs/preview-2-7` · 1 commit

**Continuidade.** Documentou como retomar o trabalho sem sobrescrever alterações locais. Windows nativo, Ollama real e PostgreSQL aparecem como instruções. Nenhum ensaio no computador do proprietário foi relatado nesta entrega.

**Arquivos (1)** · A `prompt para continuar projeto no Claude.txt`

### PR #27 — Documentar integração segura da pilha #19 a #26

2026-12-12 02:58:28 UTC · `edd917a` · `docs/pr-stack-19-26` → `docs/claude-desktop-handoff` · 2 commits

**Integração e planejamento.** Documentou a sequência de revisão e os riscos ao trocar bases. Registrou o próximo ensaio da CRITICAL-10. Sem integração dos PRs nem execução do teste de carga nesta entrega.

**Arquivos (2)** · M `docs/CLAUDE_ROADMAP.md` · M `docs/PR_INTEGRATION_PLAN.md`

## Commits por data de gravação

### 2026-12-11 12:01:19 UTC · `08e21cf` · PR #19

**Retire the tracked environment template** · `main → v70-core`

Retirou do controle de versão o modelo de configuração e ajustou as exclusões, o guia e a preparação privada para reduzir o risco de publicar parâmetros locais. Alteração herdada da main.

**Arquivos (5)** · D [nome de configuração omitido] · M `.gitignore` · M `README.md` · M `docs/PRIVATE_SETUP.md` · M `scripts/setup/private-setup.mjs`

### 2026-12-11 12:15:41 UTC · `d053350` · PR #19

**Record v7 protocol and shared recovery checkpoint** · `v70-core`

Registrou o protocolo v7 e as instruções de retomada compartilhadas pelos assistentes para preservar decisões entre sessões.

**Arquivos (4)** · M `AGENTS.md` · M `CLAUDE.md` · A `docs/roadmap/PROTOCOL_V7.md` · A `handoff.md`

### 2026-12-11 12:16:06 UTC · `fcd1d4a` · PR #19

**Reconcile shared private setup documentation with the current main baseline** · `v70-core`

Reconciliou a documentação de configuração privada com a main para manter a orientação de rotação sem restaurar o modelo removido. Merge histórico com dois pais.

**Arquivos (0)** · A árvore resultante é idêntica à do primeiro pai. O commit registra a integração do histórico.

### 2026-12-11 12:17:54 UTC · `fa5930f` · PR #19

**Measure local PGlite startup and exercise the real Codex stdio handshake** · `v70-core`

Separou a medição da inicialização do PGlite da negociação inicial do Codex por stdio para distinguir desempenho local de disponibilidade do agente.

**Arquivos (3)** · M `docs/AI_INTEGRATIONS.md` · A `scripts/measure-local.mjs` · A `scripts/verify-codex-stdio.mjs`

### 2026-12-11 12:18:06 UTC · `17c2ec8` · PR #19

**Validate installed Ollama models with sanitized local measurements** · `v70-core`

Adicionou ao Bridge a validação de modelos instalados e medições sanitizadas para avaliar geração, cancelamento e revogação sem baixar modelos.

**Arquivos (5)** · A `apps/bridge/adapters/ollama-validation.mjs` · M `apps/bridge/adapters/ollama.mjs` · M `apps/bridge/desktop.mjs` · M `docs/BRIDGE_LOCAL_TESTING.md` · A `tests/ollama-validation.test.ts`

### 2026-12-11 17:05:43 UTC · `7730fca` · PR #19

**Restore same-origin browser form submissions under strict CSRF checks** · `v70-core`

Ajustou a política de referência para que formulários nativos da mesma origem funcionem com a validação estrita de Origin. Acrescentou regressão de autenticação no navegador.

**Arquivos (3)** · M `apps/web/src/server.ts` · A `tests/browser/auth_forms.py` · M `tests/workspace.test.ts`

### 2026-12-11 17:06:25 UTC · `594e5a9` · PR #19

**Require explicit consent and revalidate the remote grant before dispatch** · `v70-core`

Passou a exigir consentimento local booleano e nova consulta da autorização antes do despacho para impedir que uma aprovação antiga permita um envio já cancelado.

**Arquivos (2)** · M `apps/bridge/adapters/remote-agent.mjs` · M `tests/agent-adapter.test.ts`

### 2026-12-11 17:07:27 UTC · `dcfbe74` · PR #19

**Distinguish pre-dispatch cancellation from transport abort in audit** · `v70-core`

Distinguiu na auditoria o cancelamento anterior ao envio do aborto da conexão, evitando atribuir ao provedor uma interrupção sem evidência.

**Arquivos (4)** · M `apps/bridge/adapters/remote-agent.mjs` · M `apps/web/src/agent-sessions.ts` · M `tests/agent-adapter.test.ts` · M `tests/workspace.test.ts`

### 2026-12-11 17:09:15 UTC · `4f32da2` · PR #19

**Checkpoint the v7.2 review and package the source with continuation prompts** · `v70-core`

Consolidou o ponto de retomada v7.2 e o empacotamento das fontes com instruções de continuidade para reproduzir a entrega e recuperar checkpoints.

**Arquivos (12)** · M `AGENTS.md` · M `CHANGELOG.md` · M `CLAUDE.md` · A `HANDOFF.md` · A `docs/MODEL_ROUTING.md` · M `docs/PROJECT_STATE.md` · R `docs/roadmap/PROTOCOL_V7.md` → `docs/PROTOCOL_V7.md` · M `docs/PROVIDER_CAPABILITIES.md` · M `docs/PR_INTEGRATION_PLAN.md` · M `docs/THREAT_MODEL.md` · D `handoff.md` · A `scripts/release/source-kit.py`

### 2026-12-11 17:18:06 UTC · `4341845` · PR #19

**Consume a short-lived device-bound grant before remote text dispatch** · `v70-core`

Introduziu a migração 1005 e a concessão curta de uso único, vinculada a sessão, dispositivo, operação e modelo. O consumo impede despachos repetidos da mesma tentativa.

**Arquivos (10)** · M `HANDOFF.md` · M `apps/bridge/adapters/remote-agent.mjs` · M `apps/web/src/agent-migration.ts` · M `apps/web/src/agent-sessions.ts` · M `apps/web/src/database.ts` · M `apps/web/src/server.ts` · M `docs/REMOTE_PROTOCOL.md` · M `scripts/verify-postgres-schema.mjs` · M `tests/agent-adapter.test.ts` · M `tests/workspace.test.ts`

### 2026-12-12 00:57:39 UTC · `b02d1fe` · PR #19

**Recheck authorization after dispatch and distinguish unconfirmed cancellation** · `v70-core`

Acrescentou uma consulta após o consumo para detectar revogação durante o trânsito da resposta. O painel passou a distinguir cancelamento sem confirmação do provedor.

**Arquivos (6)** · M `apps/bridge/adapters/remote-agent.mjs` · M `apps/web/public/agent.js` · M `apps/web/src/agent-sessions.ts` · M `docs/REMOTE_PROTOCOL.md` · M `tests/agent-adapter.test.ts` · M `tests/workspace.test.ts`

### 2026-12-12 00:59:50 UTC · `09ffde3` · PR #19

**Document cancellation outcomes, retain expired-session labels and prepare the v8 handoff** · `v70-core`

Preservou os rótulos de sessões expiradas e documentou resultados de cancelamento e a transição ao protocolo v8 para evitar perda de contexto.

**Arquivos (9)** · M `AGENTS.md` · M `CLAUDE.md` · M `HANDOFF.md` · M `apps/web/public/agent.js` · A `docs/CLAUDE_ROADMAP.md` · A `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/PROJECT_STATE.md` · A `docs/PROTOCOL_V80.md` · M `scripts/release/source-kit.py`

### 2026-12-12 01:09:02 UTC · `ed2b086` · PR #19

**Revalidate Ollama model origin and enforce local routing before sending text** · `v70-core`

Reconsultou a origem do modelo depois da aprovação e exigiu roteamento local. Aliases remotos, respostas ambíguas e falhas de consulta impedem o envio de texto privado.

**Arquivos (8)** · M `apps/bridge/adapters/local-session.mjs` · M `apps/bridge/adapters/ollama-validation.mjs` · M `apps/bridge/adapters/ollama.mjs` · M `apps/bridge/adapters/remote-agent.mjs` · M `tests/agent-adapter.test.ts` · A `tests/ollama-fixture.ts` · M `tests/ollama-validation.test.ts` · M `tests/workspace.test.ts`

### 2026-12-12 01:10:06 UTC · `f39c201` · PR #19

**Record CRITICAL-13 verification, Ollama routing contract and remaining device test** · `v70-core`

Registrou o contrato de roteamento e os resultados controlados da CRITICAL-13 para delimitar o que ainda exige um dispositivo com Ollama.

**Arquivos (5)** · M `HANDOFF.md` · M `docs/CLAUDE_ROADMAP.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/PROJECT_STATE.md` · M `docs/REMOTE_PROTOCOL.md`

### 2026-12-12 01:18:50 UTC · `d314113` · PR #20

**Compose six isolated v7 checkpoints and serialize initial schema creation** · `integration/v70-checkpoints`

Combinou instalação, threads, PWA, Projects, privacidade/CI e inventário parcial. Unificou o plano de migrações e antecipou a trava de inicialização para evitar colisões em instalações simultâneas.

**Arquivos (35)** · M `.github/workflows/quality.yml` · M `apps/web/public/live.js` · A `apps/web/public/manifest.webmanifest` · A `apps/web/public/pwa-client.js` · A `apps/web/public/pwa-offline.js` · A `apps/web/public/pwa/icon-180.png` · A `apps/web/public/pwa/icon-192.png` · A `apps/web/public/pwa/icon-512.png` · A `apps/web/public/pwa/offline.css` · A `apps/web/public/pwa/offline.html` · M `apps/web/public/style.css` · M `apps/web/src/database.ts` · M `apps/web/src/main.ts` · A `apps/web/src/migration-plan.ts` · A `apps/web/src/project-migration.ts` · A `apps/web/src/projects.ts` · M `apps/web/src/server.ts` · A `apps/web/src/thread-migration.ts` · A `apps/web/src/threads.ts` · M `apps/web/src/views.ts` · A `docs/PWA.md` · M `docs/RELEASE_INSTALLATION.md` · M `docs/SCANNERS.md` · A `docs/V7_REQUIREMENTS_INVENTORY.md` · M `scripts/release/Start-TalkByte.cmd` · A `scripts/release/launch.mjs` · M `scripts/release/package.py` · M `scripts/release/start-talkbyte.sh` · A `scripts/security/private_file_guard.py` · M `scripts/verify-postgres-schema.mjs` · A `tests/browser/pwa-smoke.py` · A `tests/checkpoint-migrations.test.ts` · A `tests/release-launch.test.ts` · A `tests/security/test_private_file_guard.py` · M `tests/workspace.test.ts`

### 2026-12-12 01:20:29 UTC · `f256c23` · PR #20

**Document checkpoint provenance, migration evidence and remaining integration risks** · `integration/v70-checkpoints`

Documentou a origem dos seis checkpoints e as provas de atualização e restauração para evitar reaplicações e identificar riscos históricos.

**Arquivos (8)** · M `CLAUDE.md` · M `HANDOFF.md` · M `docs/CLAUDE_ROADMAP.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md` · M `docs/PR_INTEGRATION_PLAN.md` · M `scripts/release/source-kit.py`

### 2026-12-12 01:43:27 UTC · `9db2898` · PR #21

**Serialize channel messages with membership revocation and test both orders in PostgreSQL** · `critical-10/postgres-concurrency`

Moveu o envio de canal para uma transação com trava compartilhada na associação. A revogação confirmada primeiro impede que a permissão antiga autorize a inserção.

**Arquivos (4)** · A `apps/web/src/messages.ts` · M `apps/web/src/server.ts` · A `tests/postgres-concurrency.test.ts` · A `tests/postgres-psql.ts`

### 2026-12-12 01:44:20 UTC · `70923be` · PR #21

**Record CRITICAL-10 concurrency evidence, residual risks and the next PostgreSQL step** · `critical-10/postgres-concurrency`

Registrou a reprodução com conexões independentes e separou o risco de autorização dos problemas ainda abertos de ordenação SSE e serialização.

**Arquivos (6)** · M `CLAUDE.md` · M `HANDOFF.md` · M `docs/CLAUDE_ROADMAP.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md`

### 2026-12-12 01:48:42 UTC · `6b185c2` · PR #22

**Lock the authorized channel before allocating message IDs to preserve SSE order** · `critical-10/channel-sse`

Travou o canal autorizado depois da associação e antes de gerar o ID. Escritores do mesmo canal agora esperam o commit anterior, evitando lacunas na retomada SSE.

**Arquivos (2)** · M `apps/web/src/messages.ts` · M `tests/postgres-concurrency.test.ts`

### 2026-12-12 01:49:21 UTC · `f3ba0b6` · PR #22

**Record PostgreSQL commit ordering and SSE resume evidence** · `critical-10/channel-sse`

Documentou o controle negativo e a retomada protegida para demonstrar por que o cursor baseado em ID depende da ordem dos commits.

**Arquivos (3)** · M `HANDOFF.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/PROJECT_STATE.md`

### 2026-12-12 02:04:06 UTC · `b806d29` · PR #23

**Verify channel rollback, SSE gaps and concurrent writes across channels in PostgreSQL** · `critical-10/channel-rollback`

Adicionou testes para provar que rollback libera o próximo escritor sem emitir o evento descartado e que a trava não serializa canais distintos do mesmo membro. Sem mudança no runtime.

**Arquivos (5)** · M `HANDOFF.md` · M `docs/CRITICAL_ENGINEERING_REPORT.md` · M `docs/POSTGRES_COMPATIBILITY.md` · M `docs/PROJECT_STATE.md` · M `tests/postgres-concurrency.test.ts`

### 2026-12-12 02:12:50 UTC · `69c4624` · PR #24

**Deny writes after serialization conflicts on access locks** · `critical-10/serialization-denial`

Converteu SQLSTATE 40001 nas travas de sessão e associação em recusa após rollback. Preservou demais erros e a ordem das travas para evitar erro 500 na disputa com revogação.

**Arquivos (7)** · M `HANDOFF.md` · A `apps/web/src/access-lock.ts` · M `apps/web/src/messages.ts` · M `apps/web/src/projects.ts` · M `apps/web/src/threads.ts` · M `tests/postgres-concurrency.test.ts` · M `tests/postgres-psql.ts`

### 2026-12-12 02:21:51 UTC · `9402b25` · PR #25

**Document TalkByte previews 2 through 7 and CI verification** · `docs/preview-2-7`

Organizou as prévias .2 a .7 e registrou a conferência da CI para ligar resultados aos respectivos PRs sem alterar o workflow.

**Arquivos (2)** · M `CHANGELOG.md` · M `HANDOFF.md`

### 2026-12-12 02:53:25 UTC · `9b3b5eb` · PR #26

**Document Claude Code Desktop handoff and local validation on Windows** · `docs/claude-desktop-handoff`

Preparou a transferência ao Claude Code Desktop com verificações de clone, atualização e testes locais para preservar o trabalho no Windows.

**Arquivos (1)** · A `prompt para continuar projeto no Claude.txt`

### 2026-12-12 02:58:25 UTC · `30a2d17` · PR #27

**Document review order and safe integration of draft PRs 19 through 26** · `docs/pr-stack-19-26`

Mapeou as bases e condições de revisão dos PRs empilhados para evitar integrar mudanças apenas em branches intermediárias ou repetir checkpoints.

**Arquivos (1)** · M `docs/PR_INTEGRATION_PLAN.md`

### 2026-12-12 02:59:59 UTC · `edd917a` · PR #27

**Outline PostgreSQL pool recovery and load validation for CRITICAL-10** · `docs/pr-stack-19-26`

Definiu o futuro ensaio de perda de conexão e carga com limites e critérios de aceitação. A suíte de processos psql sozinha não demonstra recuperação de um pool.

**Arquivos (1)** · M `docs/CLAUDE_ROADMAP.md`

## Balanço das frentes críticas

- **CRITICAL-01** · Composição e validação estrutural concluídas na branch de revisão. Os seis checkpoints já estão incorporados.
- **CRITICAL-09 e CRITICAL-13** · Concessão de uso único e restrição de origem local implementadas e verificadas com transporte controlado.
- **CRITICAL-10** · Concluídos os ensaios de autorização concorrente, ordenação SSE, rollback, canais independentes e recusa após conflito de serialização.
- **CRITICAL-14** · Verificação de permissões, fixação por commit e lockfile concluída para a CI existente.

## Pendências ao final do recorte

1. Validar o adaptador PostgreSQL e o pool real sob carga e perda de conexão. Medir recuperação, espera e latência. Preservar PGlite e verificar separadamente índices e recuperação de backups em condições operacionais.
2. Validar Ollama real com suporte a `:local` e medir a parada da inferência. Uma revogação após a última consulta ainda pode coincidir com o envio. Atualizar Bridge e backend juntos.
3. Testar Windows 10 e 11 nativos. A inicialização do Codex não valida inferência e o adaptador Claude segue experimental. A consulta OSV ficou limitada por HTTP 403.
4. Verificar revalidação de sessão na escrita de canal. Para cursores que já ultrapassaram mensagens, reler o histórico. Manter a ordem de travas em novos fluxos.
5. Revisar a pilha conforme o [plano de integração](PR_INTEGRATION_PLAN.md). Os conflitos históricos de #1 e #17 na documentação privada permanecem nas branches de origem. Projects cobre persistência e consultas. O inventário histórico cobre as etapas 00–29.
