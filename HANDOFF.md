# Handoff do TalkByte

O histórico detalhado das rodadas anteriores está no git (`git log -- HANDOFF.md`) e no [CHANGELOG](CHANGELOG.md).

## 1. Resumo

O TalkByte integra comunicação empresarial, comunidades de devs, Feed privado e controle autorizado de agentes. Backend Node.js 24 e TypeScript com HTML e SSE, PGlite local ou PostgreSQL, Bridge com conexões de saída. A `main` tem a pilha #17–#50 e Comunidades (1016). Esta branch (`claude/folders-approvals-1017`) acrescenta a Parte 1, pastas autorizadas e aprovações (migração 1017).

## 2. Pronto

- **Avisos de limite (A4)** · 8/8 partes feitas. #57 e #58 estão em rascunho esperando o teste real do dono.
- **Pastas autorizadas e aprovações (1017), nesta branch** · Pastas escolhidas no desktop (botão no Electron, `folders add` no Bridge) com só id e rótulo no servidor. Sincronização pelo Bridge, listagem e revogação em Integrações (revogar encerra as tentativas da pasta e invalida pedidos). Select "Pasta autorizada" em `/agent` e `/mobile` quando a conexão tem `approval.relay`. Leitura e edição só dentro da pasta, cada permissão decidida no celular ou no desktop, decisão única presa à tentativa.
- **Testes** · `tests/folders-ui.test.ts` (contrato do botão e do celular) e `tests/browser/folders_approvals.py` em 1280x800 e 390x844, sem pedidos externos, mais os roteiros anteriores.

## 3. Decisões

- 1012–1015 ficam reservadas para #51–#54, Comunidades usam 1016 e pastas e aprovações 1017. Feed usa 1018 e skills 1019.
- O servidor nunca recebe caminho. O gateway só entra em modo pasta na partida, então adicionar pasta exige reiniciar o gateway.
- `approval.relay` só é anunciada para versões listadas em `TALKBYTE_VERIFIED_RELAYS` (ex.: `claude-code@X,codex@Y`).
- `.gitleaksignore` registra um falso positivo revisado (senha sintética de teste).

## 4. Pendências

- **Dependem do teste real do dono** · formato do `--permission-prompt-tool` do Claude Code; decisão `accept`/`decline` e `changes[].path` do Codex; versão real em `TALKBYTE_VERIFIED_RELAYS`; modo pasta só na partida do gateway. Roteiro em [TESTES_DESKTOP](docs/TESTES_DESKTOP.md#pastas-autorizadas-e-aprovações-teste-real).
- **Dono** · #51, #52, #53, #54, #57 e #58; Previews 5–7 em rascunho até o sim explícito.
- **Conciliação** · #51–#54 partiram do #49 antes dos temas; ao integrar, juntar a `main` e manter 1012–1017.
- **PRs antigos** · #1–#16 e #18–#50 abertos com bases antigas; fechar como substituídos depende do dono.
- Semgrep e Trivy não estão instalados neste ambiente.

## 5. Próximo Passo Exato

Parte 2: retomar a sessão nativa (`session.resume`) e confirmar a parada pela própria ferramenta. Em branch a partir desta, ler `docs/MASTER_PLAN.md` seção 3.3 e a Etapa 3, usar a próxima migração livre (1018 ou mais, conferindo `migration-plan.ts`) e rodar a suíte com PostgreSQL descartável e os roteiros Chromium.
