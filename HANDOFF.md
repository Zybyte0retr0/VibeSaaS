# Handoff do TalkByte

## 1. Resumo do App

O TalkByte integra comunicação empresarial, Feed privado e controle autorizado de agentes. O backend Node.js 24 e TypeScript entrega HTML e eventos SSE. Usa PGlite com um processo por banco e Bridge local com conexões de saída. A branch de continuidade é `v70-core`, PR #19 em rascunho sobre `release-platforms-v66` (#18, `a60fe77`), com a main `08e21cf` reconciliada. Confira o HEAD antes de editar. Leia [CLAUDE.md](CLAUDE.md) e consulte somente os documentos do incremento.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login passaram anteriormente no Chromium 156 em Linux.

A migração 1005 e o Bridge v2 em `4341845` introduziram concessão curta de uso único. A revisão `b02d1fe` corrigiu o envio indevido quando o cancelamento chega durante a resposta de `POST /api/bridge/v1/agent/dispatch`. O Bridge consulta `state` outra vez antes de enviar. A auditoria e o SSE diferenciam envio evitado, aborto do transporte e interrupção desconhecida. O [relatório](docs/CRITICAL_ENGINEERING_REPORT.md) documenta a reprodução. O teste HTTP observou o fechamento da conexão em loopback.

**CRITICAL-13, `ed2b086`.** O adaptador Ollama revalida o modelo depois da aprovação. O teste registrou zero envios para aliases remotos, inventários ambíguos e consultas com falha. O modelo local autorizado gerou uma chamada a `/api/chat` em transporte controlado. Cancelamento, revogação e vencimento durante a descoberta impediram o envio. Linux x64 com Node.js 24.22.3, lint, tipos, build e 41 testes aprovados.

## 3. Decisões de Arquitetura

Atualize backend e Bridge juntos. Preserve aprovação local explícita e escopo por proprietário, workspace, sessão, dispositivo autenticado, operação e modelo. A concessão vale até cinco segundos e somente seu hash é persistido. Não repita despacho após perda de resposta. Reinício interrompe sessões ativas. Metadados de sessões finalizadas têm retenção de sete dias. Prompts e respostas são voláteis. Ferramentas e acesso a projetos permanecem desabilitados. Preserve controles nativos dos provedores e configurações privadas. Consulte o [contrato](docs/REMOTE_PROTOCOL.md).

A listagem inicial não autoriza o envio. Preserve a nova leitura de `/api/tags` sem texto, a verificação final de estado e prazo e o seletor obrigatório `:local`. Mantenha a recusa de respostas ambíguas. A proteção contra troca de alias entre consulta e envio depende de um servidor local confiável que respeite esse seletor.

## 4. Pendências e Bugs

Revogar depois da última leitura ainda pode coincidir com o envio. O monitor espera 250 ms entre consultas, com timeout de um segundo por consulta. Falta medir a parada real da inferência. Ollama indisponível nesta máquina. Codex local validou inicialização, Claude permanece experimental e Windows 10/11 ainda requer teste. PostgreSQL 17.6 passou no ensaio de esquema das nove migrações. Falta validar o runtime. OSV recebeu HTTP 403.

Preserve os checkpoints locais de instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152`. Confira `git worktree list` ou use os patches separados sobre `a60fe77`. Revise 1003/1004, a correção duplicada de origem e os conflitos históricos de documentação #1/#17 antes de integrar. Veja a [fila](docs/CLAUDE_ROADMAP.md).

## 5. Próximo Passo Exato

**CRITICAL-09, ensaio real pendente.** Branch `v70-core`, referência de implementação `ed2b086`. Confira também o commit documental posterior. Modelo recomendado GPT-6.3 Astra com raciocínio High para distinguir sinais do cliente de evidência independente do provedor.

Depende de dispositivo autorizado, Ollama compatível com `:local` e modelo já instalado. Consulte [teste local](docs/BRIDGE_LOCAL_TESTING.md), `apps/bridge/adapters/ollama.mjs` e `remote-agent.mjs`. Execute `npm test` e `node apps/bridge/desktop.mjs validate-ollama`. Para completar o ensaio, registre tempos e estados sanitizados de conclusão, cancelamento e revogação após o primeiro trecho. Marque a parada da inferência como desconhecida se faltar evidência.

**Prompt de retomada**

> Na v70-core, execute somente o ensaio real pendente da CRITICAL-09 em dispositivo autorizado com Ollama compatível e modelo local já instalado. Verifique conclusão, cancelamento e revogação. Diferencie encerramento HTTP de parada da inferência. Sem os pré-requisitos, registre o bloqueio. Não baixe modelos nem registre conteúdo privado. Atualize HANDOFF.md.
