# Handoff do TalkByte

O histórico detalhado das rodadas anteriores está no git (`git log -- HANDOFF.md`) e no [CHANGELOG](CHANGELOG.md).

## 1. Resumo

O TalkByte integra comunicação empresarial, comunidades de devs, Feed privado e controle autorizado de agentes. Backend Node.js 24 e TypeScript com HTML e SSE, PGlite local ou PostgreSQL, Bridge com conexões de saída. A `main` tem a pilha #17–#50 e Comunidades (1016). A branch `claude/folders-approvals-1017` traz a Parte 1 (pastas e aprovações, migração 1017) e `claude/resume-stop` a Parte 2 (retomar sessão nativa e parada confirmada, sem migração).

## 2. Pronto

- **Avisos de limite (A4)** · 8/8 partes feitas. #57 e #58 estão em rascunho esperando o teste real do dono.
- **Pastas autorizadas e aprovações (1017), nesta branch** · Pastas escolhidas no desktop (botão no Electron, `folders add` no Bridge) com só id e rótulo no servidor. Sincronização pelo Bridge, listagem e revogação em Integrações (revogar encerra as tentativas da pasta e invalida pedidos). Select "Pasta autorizada" em `/agent` e `/mobile` quando a conexão tem `approval.relay`. Leitura e edição só dentro da pasta, cada permissão decidida no celular ou no desktop, decisão única presa à tentativa.
- **Retomar e parar de verdade (Parte 2), sem migração** · Capacidades `session.resume` e `cancel.confirm`, só aceitas pelo servidor para `adapter@versão` em `TALKBYTE_VERIFIED_NATIVE` (padrão vazio; fora da lista são descartadas sem derrubar o texto, e `approval.relay` não verificada agora também é descartada em vez de recusar o anúncio). O id nativo (Claude: `--resume`; Codex: `thread/resume`) fica só em `native-sessions.json` do Bridge (0600, máx. 256, LRU) por `conexão:chat`; `sessions forget-all` apaga. Parada: Codex `turn/interrupt` e espera de `turn/completed` `interrupted` do mesmo turno (5 s); Claude SIGINT ao grupo de processos e espera da saída (5 s); sem prova, SIGKILL e o comportamento antigo. Nova transição `cancelled_confirmed` (motivo `provider_confirmed`, rótulo "A ferramenta confirmou que parou."). `tests/native-session.test.ts` com CLIs falsos.
- **Segurança do controle remoto (3.4), sem migração, branch `claude/remote-guard`** · `apps/web/src/remote-guard.ts`. Decisão do dono: o vínculo do celular não expira por inatividade; termina só quando o usuário desvincula (revogação manual, que corta na hora, parando tentativas e invalidando aprovações). `device_link.last_used_at` (1013) é só registro informativo de uso e nunca revoga. Limite de taxa no banco com trava advisory por conta (sessão, taxa, associações): `TALKBYTE_REMOTE_STARTS_PER_HOUR` (padrão 20 por celular, 30 por conta) e `TALKBYTE_REMOTE_DECISIONS_PER_MINUTE` (padrão 20 por celular, 30 por conta; decisões e cancelamentos do celular), 429 com `Retry-After`. Histórico em `/agent/approvals/history` (só dono, sem caminhos). Modo entre redes desligado: sem `TALKBYTE_REMOTE_CROSS_NETWORK=1`, o celular só age se o endereço do socket for loopback, privado ou link-local (qualquer cabeçalho de encaminhamento, como Forwarded, X-Forwarded-For/Host, X-Real-IP, CF-Connecting-IP, True-Client-IP ou Via, torna a origem não local, só pela presença; o valor nunca é confiado). `tests/remote-guard.test.ts` (PGlite e PostgreSQL) e `tests/browser/remote_guard.py`.
- **Auditoria de segurança dos agentes (Etapa 12, parte agentes), branch `claude/remote-guard`** · [SECURITY_AUDIT_AGENTS](docs/SECURITY_AUDIT_AGENTS.md). Corrigidos: `/agent/history` fora do bloqueio entre redes; `..` embutido em padrões de Glob; `~` em `inside`; pastas do perfil desktop e credenciais agora sempre protegidas; IPv6 com IPv4 embutido no Web Push; SQL sem interpolação; `desktopKey` em tempo constante; `setPermissionCheckHandler`. Testes: `tests/agent-audit.test.ts`, `tests/agent-audit-bridge.test.ts`.
- **Testes** · `tests/folders-ui.test.ts` (contrato do botão e do celular) e `tests/browser/folders_approvals.py` em 1280x800 e 390x844, sem pedidos externos, mais os roteiros anteriores.

## 3. Decisões

- 1012–1015 ficam reservadas para #51–#54, Comunidades usam 1016 e pastas e aprovações 1017. Feed usa 1018 e skills 1019.
- O servidor nunca recebe caminho. O gateway só entra em modo pasta na partida, então adicionar pasta exige reiniciar o gateway.
- `approval.relay` só é anunciada para versões listadas em `TALKBYTE_VERIFIED_RELAYS` (ex.: `claude-code@X,codex@Y`).
- `.gitleaksignore` registra um falso positivo revisado (senha sintética de teste).

## 4. Pendências

- **Dependem do teste real do dono** · formato do `--permission-prompt-tool` do Claude Code; decisão `accept`/`decline` e `changes[].path` do Codex; versão real em `TALKBYTE_VERIFIED_RELAYS`; modo pasta só na partida do gateway. Roteiro em [TESTES_DESKTOP](docs/TESTES_DESKTOP.md#pastas-autorizadas-e-aprovações-teste-real).
- **Dependem do teste real (Parte 2)** · nomes e formato de `thread/resume` e `turn/interrupt` (Codex); `--resume` mantém o mesmo `session_id` e SIGINT encerra o `claude -p` (Claude); versões reais em `TALKBYTE_VERIFIED_NATIVE`. Roteiro em [TESTES_DESKTOP](docs/TESTES_DESKTOP.md#retomar-conversa-e-parada-confirmada-teste-real). O grupo de processos (`detached`) não vale no Windows; lá a parada mantém `child.kill`. Apagar o histórico do chat ou revogar a conexão no servidor não avisa o Bridge: o id local só some com `sessions forget-all` (o servidor deixa de pedir retomada).
- **Decisão D2 (dono)** · liberar ou não o controle fora da rede local. Hoje desligado. Com proxy reverso ou túnel, a requisição traz cabeçalho de encaminhamento e é recusada enquanto o modo estiver desligado; a D2 decide como identificar a origem atrás de proxy (túnel, cabeçalho de proxy confiável, ou manter só rede local) e se o tempo de inatividade e os limites padrão servem para uso fora de casa. O desktop, que não envia o celular, não é limitado.
- **Limitações 3.4** · sem expiração por inatividade, um celular perdido só deixa de valer quando o dono desvincula; Cancelamento do celular entra no limite de decisões. Cancelar pelo desktop uma tentativa iniciada no celular também conta para o celular.
- **Dono** · #51, #52, #53, #54, #57 e #58; Previews 5–7 em rascunho até o sim explícito.
- **Conciliação** · #51–#54 partiram do #49 antes dos temas; ao integrar, juntar a `main` e manter 1012–1017.
- **PRs antigos** · #1–#16 e #18–#50 abertos com bases antigas; fechar como substituídos depende do dono.
- Semgrep e Trivy não estão instalados neste ambiente.

## 5. Próximo Passo Exato

Parte 3: ler `docs/MASTER_PLAN.md` (Feed, migração 1018, e skills, 1019) e seguir a ordem do dono. Antes, o dono testa a Parte 2 com Claude Code e Codex reais. Em branch a partir de `claude/resume-stop`, rodar a suíte com PostgreSQL descartável e os roteiros Chromium.
