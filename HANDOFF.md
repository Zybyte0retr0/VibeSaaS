# Handoff do TalkByte

## 1. Resumo do App

O TalkByte integra comunicação empresarial, Feed privado e controle autorizado de agentes. O backend Node.js 24 e TypeScript entrega HTML e eventos SSE. Usa PGlite com um processo por banco e Bridge local com conexões de saída. A branch de continuidade é `v70-core`, PR #19 em rascunho sobre `release-platforms-v66` (#18, `a60fe77`), com a main `08e21cf` reconciliada. Confira o HEAD antes de editar. Leia [CLAUDE.md](CLAUDE.md) e consulte somente os documentos do incremento.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login passaram anteriormente no Chromium 156 em Linux.

A migração 1005 e o Bridge v2 em `4341845` introduziram concessão curta de uso único. A revisão `b02d1fe` corrigiu o envio indevido quando o cancelamento chega durante a resposta de `POST /api/bridge/v1/agent/dispatch`. O Bridge consulta `state` outra vez antes de enviar. A auditoria e o SSE diferenciam envio evitado, aborto do transporte e interrupção desconhecida. O [relatório](docs/CRITICAL_ENGINEERING_REPORT.md) documenta a reprodução. Linux x64, Node.js 24.22.3, lint, tipos, build e 36 testes aprovados. O teste HTTP observou o fechamento da conexão em loopback.

## 3. Decisões de Arquitetura

Atualize backend e Bridge juntos. Preserve aprovação local explícita e escopo por proprietário, workspace, sessão, dispositivo autenticado, operação e modelo. A concessão vale até cinco segundos e somente seu hash é persistido. Não repita despacho após perda de resposta. Reinício interrompe sessões ativas. Metadados de sessões finalizadas têm retenção de sete dias. Prompts e respostas são voláteis. Ferramentas e acesso a projetos permanecem desabilitados. Preserve controles nativos dos provedores e configurações privadas. Consulte o [contrato](docs/REMOTE_PROTOCOL.md).

## 4. Pendências e Bugs

Revogar depois da última leitura ainda pode coincidir com o envio. O monitor espera 250 ms entre consultas, com timeout de um segundo por consulta. Falta medir a parada real da inferência. Ollama indisponível nesta máquina. Codex local validou inicialização, Claude permanece experimental e Windows 10/11 ainda requer teste. PostgreSQL 17.6 passou no ensaio de esquema das nove migrações. Falta validar o runtime. OSV recebeu HTTP 403.

Preserve os checkpoints locais de instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152`. Confira `git worktree list` ou use os patches separados sobre `a60fe77`. Revise 1003/1004, a correção duplicada de origem e os conflitos históricos de documentação #1/#17 antes de integrar. Veja a [fila](docs/CLAUDE_ROADMAP.md).

## 5. Próximo Passo Exato

**CRITICAL-13, C3.** Verificar a origem local do modelo imediatamente antes de transmitir texto. Branch `v70-core`, referência de código `b02d1fe`. Confira o commit documental posterior. Modelo recomendado GPT-6.3 Astra com raciocínio High. A decisão envolve privacidade e mudanças de metadados entre descoberta e uso.

Consulte `apps/bridge/adapters/ollama.mjs`, `remote-agent.mjs` e `tests/agent-adapter.test.ts`. Use respostas controladas da interface oficial. Aceite quando casos remotos, ambíguos ou indisponíveis gerarem zero chamadas a `/api/chat`, o modelo local autorizado gerar uma e o cancelamento continuar funcionando. Execute `npm ci`, lint, typecheck, build e `npm test`. A validação real depende de Ollama e de modelo autorizado já instalado.

**Prompt de retomada**

> Na v70-core, execute somente CRITICAL-13. Revalide a origem local do modelo Ollama antes do envio. Bloqueie aliases remotos, metadados ambíguos e falhas de consulta. Teste zero envios indevidos e um envio local válido, preserve aprovação e cancelamento e atualize HANDOFF.md. Não baixe modelos.
