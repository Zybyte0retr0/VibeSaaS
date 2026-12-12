# Handoff do TalkByte

## 1. Resumo do App

O TalkByte integra comunicação empresarial, Feed privado e controle autorizado de agentes. O backend Node.js 24 e TypeScript entrega HTML e eventos SSE. Usa PGlite com um processo por banco e Bridge local com conexões de saída. A branch de trabalho `integration/v70-checkpoints` parte de `f39c201` em `v70-core`, PR #19 em rascunho sobre `release-platforms-v66` (#18, `a60fe77`), com a main `08e21cf` reconciliada. Confira o HEAD antes de editar. Leia [CLAUDE.md](CLAUDE.md) e consulte somente os documentos do incremento.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login passaram anteriormente no Chromium 156 em Linux.

A migração 1005 e o Bridge v2 em `4341845` introduziram concessão curta de uso único. A revisão `b02d1fe` corrigiu o envio indevido quando o cancelamento chega durante a resposta de `POST /api/bridge/v1/agent/dispatch`. O Bridge consulta `state` outra vez antes de enviar. A auditoria e o SSE diferenciam envio evitado, aborto do transporte e interrupção desconhecida. O [relatório](docs/CRITICAL_ENGINEERING_REPORT.md) documenta a reprodução. O teste HTTP observou o fechamento da conexão em loopback.

**CRITICAL-13, `ed2b086`.** O adaptador Ollama revalida o modelo depois da aprovação. O teste registrou zero envios para aliases remotos, inventários ambíguos e consultas com falha. O modelo local autorizado gerou uma chamada a `/api/chat` em transporte controlado. Cancelamento, revogação e vencimento durante a descoberta impediram o envio. Linux x64 com Node.js 24.22.3, lint, tipos, build e 41 testes aprovados.

**CRITICAL-01, `d314113`.** Composição dos seis checkpoints sobre o PR #19, sem merge. O registro comum de migrações inclui 1003 (threads), 1004 (Projects) e 1005 (concessão). Uma trava transacional antes da criação da tabela de versões evita a corrida na instalação inicial. Passaram 47 testes Node, 6 de política de arquivos, o ensaio de PWA no Chromium e a prévia Linux. Os três ZIPs foram inspecionados. [Evidências](docs/PROJECT_STATE.md).

## 3. Decisões de Arquitetura

Atualize backend e Bridge juntos. Preserve aprovação local explícita e escopo por proprietário, workspace, sessão, dispositivo autenticado, operação e modelo. A concessão vale até cinco segundos e somente seu hash é persistido. Não repita despacho após perda de resposta. Reinício interrompe sessões ativas. Metadados de sessões finalizadas têm retenção de sete dias. Prompts e respostas são voláteis. O Bridge continua sem ferramentas nem acesso aos projetos. Preserve controles nativos dos provedores e configurações privadas. Consulte o [contrato](docs/REMOTE_PROTOCOL.md).

A listagem inicial não autoriza o envio. Preserve a nova leitura de `/api/tags` sem texto, a verificação final de estado e prazo e o seletor obrigatório `:local`. Mantenha a recusa de respostas ambíguas. A proteção contra troca de alias entre consulta e envio depende de um servidor local confiável que respeite esse seletor.

## 4. Pendências e Bugs

Revogar depois da última leitura ainda pode coincidir com o envio. O monitor espera 250 ms entre consultas, com timeout de um segundo por consulta. Falta medir a parada real da inferência. Ollama indisponível nesta máquina. Codex local validou inicialização, Claude permanece experimental e Windows 10/11 ainda requer teste. PostgreSQL 17.6 passou na instalação concorrente, atualização de nove para onze migrações, reaplicação e restauração de teste. Falta validar o runtime. OSV recebeu HTTP 403.

As alterações de instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152` já estão na composição. Não reaplique os patches. Projects tem apenas persistência e consultas. O inventário v7 cobre 00–29. Os PRs históricos #1 e #17 conflitam em `docs/PRIVATE_SETUP.md`. A composição já preserva a configuração da main e as orientações de rotação. [Plano de integração](docs/PR_INTEGRATION_PLAN.md).

## 5. Próximo Passo Exato

**CRITICAL-10, C3.** Avaliar a compatibilidade das transações de acesso com PostgreSQL convencional. Origem `integration/v70-checkpoints`, implementação `d314113`. Confira o HEAD documental posterior. Modelo recomendado GPT-6.3 Astra com raciocínio High pela concorrência entre revogação e gravação.

Em PostgreSQL descartável sem rede, consulte `apps/web/src/threads.ts`, `projects.ts`, `migration-plan.ts` e [o roteiro](docs/POSTGRES_COMPATIBILITY.md). Verifique com duas conexões se escritas posteriores à revogação são rejeitadas, preservando as restrições entre workspaces. Exija evidências das duas ordens de transação e mantenha PGlite passando em `npm test`.

**Prompt de retomada**

> Parta da composição integration/v70-checkpoints e execute somente a CRITICAL-10 para concorrência entre revogação de associação e escrita de threads e Projects em PostgreSQL descartável. Preserve o PR #19 e a CRITICAL-13. Não crie rotas nem execute inferência. Registre evidências e atualize HANDOFF.md.
