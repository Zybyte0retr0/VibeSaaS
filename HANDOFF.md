# Handoff do TalkByte

O histórico detalhado das rodadas anteriores está no git (`git log -- HANDOFF.md`) e no [CHANGELOG](CHANGELOG.md).

## 1. Resumo

O TalkByte integra comunicação empresarial, comunidades de devs, Feed privado e controle autorizado de agentes. Backend Node.js 24 e TypeScript com HTML e SSE, PGlite local ou PostgreSQL, Bridge com conexões de saída. Em 14/12/2026 a pilha #17–#50 entrou na `main` (PR #55) e Comunidades foram implementadas (migração 1016).

## 2. Pronto

- Design system (branch `claude/design-system`): escalas de fonte, espaçamento, raio e altura de controle em `:root` do `style.css`, botões unificados (`.secondary`, `.ghost`, `.danger`), cabeçalho em abas com `aria-current`, formulários e cartões padronizados, temas de Configurações em grade. Nenhuma cor mudou. Use os tokens em vez de valores soltos.

- **Main integrada** · #17 por `integration/pr17-main`, #18–#49 pela ponta do #49 (sete temas, criar/alternar workspaces, 1009–1011) e #50. Upgrade validado a partir da main antiga, Preview 4 e Preview 7, em PGlite e PostgreSQL 16, com reinício reaplicando sem erro.
- **Comunidades** · `communities.ts`, `community-live.ts`, `community-views.ts`, `public/community.js`. Catálogo com filtros, criação pela tela (Dev com SI), entrada pública ou com aprovação por versão, salas até 20, papéis, denúncia sigilosa e decisão única, silêncio, remoção, expulsão, revogação de expulsão pelo dono, histórico de moderação, bloqueio pessoal, limite por minuto (`TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE`, padrão 12) e links recusados na primeira hora da conta.
- **Feed próprio (1018, este PR)** · `posts.ts`, `post-views.ts`, `post-migration.ts`, rotas `/posts`. Publicação até 2000 caracteres, no máximo 4 links (contagem com a normalização de Comunidades) com tópico fixo e bloco de código opcional (linguagem de lista fechada, até 8000), abas Seguindo, Tópicos e Recentes com cursor `(created_at, id)`, curtir, comentar com um nível de resposta, salvar (privado), seguir por conta, usuário ou código, denunciar com decisão única e sigilo, bloqueio (reaproveita `account_block`), limites por hora (`TALKBYTE_FEED_POSTS_PER_HOUR` padrão 10, `TALKBYTE_FEED_COMMENTS_PER_HOUR` padrão 60, contando removidos) e suspensão do Feed. Moderação só para ids em `TALKBYTE_FEED_MODERATORS` (padrão vazio: então só o autor apaga). O leitor RSS continua em `/feed` com o nome "Leitor RSS" no menu; nenhuma tabela ou consulta é compartilhada. Testes: `tests/posts.test.ts` (PGlite e PostgreSQL), `tests/posts-http.test.ts`, `tests/browser/posts.py`.
- **Skills (1019, este PR)** · `skills.ts`, `skill-views.ts`, `skill-migration.ts`, rotas `/skills`, link "Skills" no menu. Uma skill é pasta com `SKILL.md` (frontmatter com `name` `[a-z0-9-]{1,64}`, `description` 1..1024, `license` opcional igual à licença do formulário e `compatibility` opcional até 500 caracteres, parser próprio sem YAML; `allowed-tools` (pré-aprova ferramentas na máquina de quem baixa), `metadata` (mapa aninhado) e qualquer outra chave são recusadas) mais arquivos `.md .txt .json .yaml .yml .toml` (até 20 arquivos, 64 KiB cada, 256 KiB no total, caminhos `[A-Za-z0-9._-]` sem `..`, barra invertida, absoluto ou componente oculto, até 4 níveis, sem duplicata ignorando maiúsculas). Binário (NUL, controles, UTF-8 inválido) e extensão fora da lista são recusados. Licença obrigatória da lista MIT, Apache-2.0, BSD-2/3-Clause, ISC, MPL-2.0, CC-BY-4.0, CC0-1.0, Unlicense, GPL/LGPL/AGPL-3.0-only. Versões e arquivos são imutáveis (gatilho no banco recusa UPDATE), com sha256 por arquivo e do pacote (sha256 das linhas `<sha256> <bytes> <caminho>` em ordem de caminho). Visibilidade privada, por link (contas autenticadas com o endereço, fora do catálogo) ou pública; outra conta recebe 404. Denúncia sigilosa e remoção por moderação (`TALKBYTE_FEED_MODERATORS`); limite por hora de publicações e versões (`TALKBYTE_SKILLS_PER_HOUR`, padrão 10, advisory + contagem, 429 com Retry-After). Exportação sem ZIP: cada arquivo em `/skills/<id>/v/<n>/raw/<caminho>` como `text/plain; charset=utf-8`, `attachment` e `nosniff`, mais `manifest.json`, com instruções para `.claude/skills/<nome>/SKILL.md` ou `~/.claude/skills/<nome>/SKILL.md` (Claude Code, confirmado na documentação oficial) e `.agents/skills/<nome>/` ou `~/.agents/skills/<nome>/` (Codex, segundo a documentação da OpenAI vista por busca). **O caminho do Codex precisa de confirmação no teste do dono.** O formulário usa um textarea por arquivo (SKILL.md mais 5 de apoio) e corpo de até 800 KB só nas rotas de publicação. Nada é executado, instalado ou gravado em disco. Testes: `tests/skills.test.ts` (PGlite e PostgreSQL), `tests/skills-http.test.ts`, `tests/browser/skills.py`.
- **Acessibilidade por teclado (Etapa 12)** · `tests/browser/keyboard.py` (variáveis `KEYBOARD_THEMES` e `KEYBOARD_VIEWS` restringem a matriz; sobe um servidor por combinação por causa do limite de 15 tentativas de login por minuto) e `tests/a11y-static.test.ts`. Corrigidos `nav` ausente em seis telas, regiões focáveis sem nome e a região de opções encoberta em 390 px nas salas de comunidade. Pendente: leitor de tela real (NVDA, VoiceOver) e Escape para fechar `<details>` não é implementado (comportamento nativo mantido).
- **Testes (Comunidades)** · 97 na suíte padrão com PostgreSQL descartável (`tests/communities.test.ts` roda nos dois bancos; `tests/communities-http.test.ts` cobre SSE com expulsão, bloqueio e remoção). Chromium: `tests/browser/communities.py` em 1280 e 390 px, sem pedidos externos, mais os cinco roteiros anteriores. `npm audit` sem vulnerabilidades; gitleaks limpo.
- **Temas 2** · "Só neste aparelho" (tema, fonte, densidade e animações em `localStorage` via `/appearance.js`, sem tocar na conta), tema Terminal (migração 1020, só a restrição do tema) e rodapé "Feito por Cezbyte" (logo em `apps/web/public/brand/cezbyte.png`, mostrada só se existir). Contraste: `tests/theme-contrast.test.ts`; Chromium: `tests/browser/appearance.py` (inclui zoom de 200% e 390 px). A 1020 pode colidir com outra branch em rascunho: renumerar se necessário.

- **Auditoria de segurança da `main` (Etapa 12, parte web)** · [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md). Seis achados corrigidos (nenhum crítico ou alto): slug em formato de UUID sequestrava link de comunidade, limite de pedidos de entrada burlável, workspaces sem teto (20 por conta), orçamento do diff de skills, aviso de skill de terceiros e HSTS com origem https. Testes: `tests/security-audit.test.ts` e `tests/security-audit-postgres.test.ts` (opt-in: `TALKBYTE_TEST_SOCKET` e `TALKBYTE_AUDIT_DB` de um banco descartável). Bridge, pastas e aprovações ficaram para outra auditoria.

## 3. Decisões

- 1012–1015 ficam reservadas para #51–#54; Comunidades usam 1016. Versões instaladas são um conjunto, então a lacuna é segura.
- `account.registered_at` (nulo para contas antigas) evita ambiguidade com colunas `created_at` em consultas existentes.
- A fila de moderação nunca mostra quem denunciou. Casos contra moderadores vão só ao dono; casos contra o dono ficam abertos até a decisão do dono do servidor.
- Qualquer conta cria até 5 comunidades. Texto nunca vira link nem gera prévia.
- `.gitleaksignore` registra um falso positivo revisado (senha sintética de teste já substituída).

## 4. Pendências

- **Feed próprio** · Links não são clicáveis e não há SSE nas listas (decisão: só o que funciona). Imagens ficam para depois do 1.0. Falta definir se o dono do servidor deve ser identificado por outro meio além de `TALKBYTE_FEED_MODERATORS`. A 1017 continua reservada.
- **Dependem do dono** · #51 (gateway Claude Code/Codex real), #52 (celular real), #53 e #54 (empilhados no #51). Previews 5–7 continuam em rascunho; publicação só com o sim do dono. Quem revisa denúncias contra o dono de uma comunidade.
- **Conciliação** · #51–#54 partiram do #49 antes dos temas e não contêm a tela de configurações; ao integrar, juntar a `main` e manter 1012–1015.
- **PRs antigos** · #1–#16 e #18–#50 continuam abertos com bases antigas, mas o conteúdo já está na `main`. Fechar como substituídos depende do dono.
- Semgrep e Trivy não estão instalados neste ambiente; rodar no PC do dono ou na CI.

- **Auditoria** · Falta Semgrep, Trivy e OSV no PC do dono ou na CI, a auditoria do Bridge e o índice `(actor_id, created_at)` em `community_action` numa próxima migração.

## 5. Próximo Passo Exato

1. Avisos de limite: em uma branch nova a partir do #54 (`product/limit-notices-a4`), trazer `wip/limit-notices-a4-5` (`d320fa0`), criar `tests/notifications.test.ts` com duas contas e implementar `GET/PUT /api/notification-preferences` reutilizando `notification_pref` da 1015.
2. Juntar a `main` nessa branch, resolvendo `migration-plan.ts` (1009–1011, 1012–1015 e 1016 juntas) e conferir os 7 temas.
3. Rodar a suíte com PostgreSQL descartável (`TALKBYTE_PG_PSQL` e `TALKBYTE_TEST_SOCKET` em `/tmp/talkbyte-pg.XXXXXXXX`) e os roteiros Chromium.
