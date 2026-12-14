# Handoff do TalkByte

O histórico detalhado das rodadas anteriores está no git (`git log -- HANDOFF.md`) e no [CHANGELOG](CHANGELOG.md).

## 1. Resumo

O TalkByte integra comunicação empresarial, comunidades de devs, Feed privado e controle autorizado de agentes. Backend Node.js 24 e TypeScript com HTML e SSE, PGlite local ou PostgreSQL, Bridge com conexões de saída. A `main` tem a pilha #17–#50 e Comunidades (1016). A branch `claude/folders-approvals-1017` traz a Parte 1 (pastas e aprovações, migração 1017) e `claude/resume-stop` a Parte 2 (retomar sessão nativa e parada confirmada, sem migração).

## 2. Pronto

- **Avisos de limite (A4)** · 8/8 partes feitas. #57 e #58 estão em rascunho esperando o teste real do dono.
- **Pastas autorizadas e aprovações (1017), nesta branch** · Pastas escolhidas no desktop (botão no Electron, `folders add` no Bridge) com só id e rótulo no servidor. Sincronização pelo Bridge, listagem e revogação em Integrações (revogar encerra as tentativas da pasta e invalida pedidos). Select "Pasta autorizada" em `/agent` e `/mobile` quando a conexão tem `approval.relay`. Leitura e edição só dentro da pasta, cada permissão decidida no celular ou no desktop, decisão única presa à tentativa.
- **Retomar e parar de verdade (Parte 2), sem migração** · Capacidades `session.resume` e `cancel.confirm`, só aceitas pelo servidor para `adapter@versão` em `TALKBYTE_VERIFIED_NATIVE` (padrão vazio; fora da lista são descartadas sem derrubar o texto, e `approval.relay` não verificada agora também é descartada em vez de recusar o anúncio). O id nativo (Claude: `--resume`; Codex: `thread/resume`) fica só em `native-sessions.json` do Bridge (0600, máx. 256, LRU) por `conexão:chat`; `sessions forget-all` apaga. Parada: Codex `turn/interrupt` e espera de `turn/completed` `interrupted` do mesmo turno (5 s); Claude SIGINT ao grupo de processos e espera da saída (5 s); sem prova, SIGKILL e o comportamento antigo. Nova transição `cancelled_confirmed` (motivo `provider_confirmed`, rótulo "A ferramenta confirmou que parou."). `tests/native-session.test.ts` com CLIs falsos.
- **Testes** · `tests/folders-ui.test.ts` (contrato do botão e do celular) e `tests/browser/folders_approvals.py` em 1280x800 e 390x844, sem pedidos externos, mais os roteiros anteriores.

## 3. Decisões

- 1012–1015 ficam reservadas para #51–#54, Comunidades usam 1016 e pastas e aprovações 1017. Feed usa 1018 e skills 1019.
- O servidor nunca recebe caminho. O gateway só entra em modo pasta na partida, então adicionar pasta exige reiniciar o gateway.
- `approval.relay` só é anunciada para versões listadas em `TALKBYTE_VERIFIED_RELAYS` (ex.: `claude-code@X,codex@Y`).
- `.gitleaksignore` registra um falso positivo revisado (senha sintética de teste).

## 4. Pendências

- **Dependem do teste real do dono** · formato do `--permission-prompt-tool` do Claude Code; decisão `accept`/`decline` e `changes[].path` do Codex; versão real em `TALKBYTE_VERIFIED_RELAYS`; modo pasta só na partida do gateway. Roteiro em [TESTES_DESKTOP](docs/TESTES_DESKTOP.md#pastas-autorizadas-e-aprovações-teste-real).
- **Dependem do teste real (Parte 2)** · nomes e formato de `thread/resume` e `turn/interrupt` (Codex); `--resume` mantém o mesmo `session_id` e SIGINT encerra o `claude -p` (Claude); versões reais em `TALKBYTE_VERIFIED_NATIVE`. Roteiro em [TESTES_DESKTOP](docs/TESTES_DESKTOP.md#retomar-conversa-e-parada-confirmada-teste-real). O grupo de processos (`detached`) não vale no Windows; lá a parada mantém `child.kill`. Apagar o histórico do chat ou revogar a conexão no servidor não avisa o Bridge: o id local só some com `sessions forget-all` (o servidor deixa de pedir retomada).
- **Dono** · #51, #52, #53, #54, #57 e #58; Previews 5–7 em rascunho até o sim explícito.
- **Conciliação** · #51–#54 partiram do #49 antes dos temas; ao integrar, juntar a `main` e manter 1012–1017.
- **PRs antigos** · #1–#16 e #18–#50 abertos com bases antigas; fechar como substituídos depende do dono.
- Semgrep e Trivy não estão instalados neste ambiente.

## 5. Próximo Passo Exato

Parte 3: ler `docs/MASTER_PLAN.md` (Feed, migração 1018, e skills, 1019) e seguir a ordem do dono. Antes, o dono testa a Parte 2 com Claude Code e Codex reais. Em branch a partir de `claude/resume-stop`, rodar a suíte com PostgreSQL descartável e os roteiros Chromium.
