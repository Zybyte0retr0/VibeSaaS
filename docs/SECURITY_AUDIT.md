# Auditoria de segurança · Etapa 12 (parte da `main`)

Data: 14/12/2026 · base: `main` em `88cd2d0` (#17–#50, Comunidades 1016, Feed 1018, skills 1019, aparência 1020).

## Adendo · LGPD lacunas (21/12/2026)

Nova superfície: `/agent/start` passou a rejeitar credenciais (redireciona ao chat com aviso) e a mascarar dados pessoais; `/settings/export` aceita `mode` e `section` (valores validados contra lista fixa, sem interpolação em SQL, nomes de coluna ou tabela); o Bridge avisa processo elevado. Sondas: segredos sintéticos em dez formatos, entrada de 400 mil caracteres processada em menos de 2 s (padrões lineares), seção inválida ignorada, portabilidade sem registros de segurança. SBOM CycloneDX (`scripts/security/sbom.mjs`) e Dependabot adicionados. Política de correção por gravidade proposta em `compliance/security/POLITICA_SI.md` (pendente de aprovação). Limitação: a detecção é por padrões e não substitui revisão humana; segredos em formato desconhecido passam.

## Escopo

`apps/web/src` (server, auth, views, communities, posts, skills, feed e leitor RSS, workspaces, collaboration, DM, threads, identity, themes, desktop) e `apps/web/public/*.js`. **Fora do escopo desta seção** (ver "Bridge · 14/12/2026" ao final): Bridge, pastas e aprovações (`/api/bridge/*`, `/agent`, `/remote`, `/devices`). Gitleaks, `npm audit` e Semgrep local também ficam abaixo em "Limitações".

## Método

Leitura de cada rota de `server.ts` e do módulo que ela chama; busca de `${` em templates HTML e em SQL; busca de sinks de DOM em `public/*.js`; sondas HTTP com contas sintéticas (troca de ids entre contas, workspaces, comunidades e skills; caminhos de ativos; origens; métodos). Cada achado abaixo foi **reproduzido por um teste que falhava antes da correção** (`tests/security-audit.test.ts`; o de concorrência em `tests/security-audit-postgres.test.ts`).

## Rotas (resumo)

Legenda: S = exige sessão · O = checa Origin (todo POST, exceto `/api/bridge/*`, que usa credencial própria) · A = associação, papel ou propriedade checados no backend · P = SQL parametrizado · E = saída escapada.

| Grupo | Métodos | S | O | A | P | E |
| --- | --- | --- | --- | --- | --- | --- |
| `/login/code` | GET, POST | não (cookie de desafio) | sim | n/a (limite 15/min por IP, 5 códigos por desafio, 5 por conta em 15 min) | sim | sim |
| `/settings/trusted/remove`, `/settings/trusted/remove-all` | POST | sim | sim | n/a | n/a | sim |
| `/login`, `/register` | GET, POST | não | sim | n/a (limite 15/min por IP, hash dummy no login) | sim | sim |
| `/logout`, `/settings`, `/profile` | GET, POST | sim | sim | sessão travada na escrita | sim | sim |
| Ativos, `/brand/cezbyte.png`, `/health`, `/health/live`, `/health/ready` | GET | não | n/a | mapa fixo, sem caminho do usuário | n/a | n/a |
| `/feed*` (Leitor RSS, importação manual) | GET, POST | sim | sim | dono da conta em toda consulta | sim | sim |
| `/posts*` | GET, POST | sim | sim | autor, moderação por env, bloqueio e suspensão na consulta (inclui prints e o fluxo ao vivo; 1071) | sim | sim |
| `/skills*` | GET, POST | sim | sim | dono, visibilidade e remoção na consulta; 404 para outra conta | sim | sim |
| `/communities*`, `/community-blocks` | GET, POST | sim | sim | membro ativo, papel, hierarquia e `community_id` em cada consulta | sim | sim |
| `/workspaces/*`, `/invites/accept`, `/access*` | GET, POST | sim | sim | papel e versão de acesso, travas sessão → associação | sim | sim |
| `/`, `/channels`, `/messages`, `/threads*`, `/direct*`, `/events` | GET, POST | sim | sim | `workspace_access` + canal/conversa na própria consulta; SSE revalidado | sim | sim |

Isolamento comunidade × workspace: nenhuma consulta de `communities.ts` lê tabela de workspace, e vice-versa (confirmado por leitura e por sondas: ids de sala e mensagem de outra comunidade dão 404 com a base errada).

## Achados corrigidos

| # | Severidade | Onde | Problema | Correção | Teste |
| --- | --- | --- | --- | --- | --- |
| 1 | Média | `communities.ts` `getCommunity` | A busca era `id::text=$1 OR slug=$1`. Um endereço (slug) em formato de UUID, criado por outra conta, empatava com o UUID de uma comunidade alheia. Com a ordem física da tabela alterada (um UPDATE basta), `/communities/<uuid>` abria a comunidade da isca; o dono, ao salvar a visibilidade, agia sobre a comunidade errada (403) e visitantes podiam entrar na isca por um link legítimo | Texto em formato de UUID só vale como `id`; os demais, como slug | `security-audit.test.ts` "um endereço (slug) em formato de UUID…" |
| 2 | Média | `communities.ts` `joinCommunity` | O limite de 10 pedidos por hora contava só linhas `pending`: sair e pedir de novo em laço (30 em 30 tentativas) o burlava e inundava a auditoria; sem trava de taxa por conta, pedidos paralelos a comunidades diferentes também passavam; entradas públicas não tinham limite algum | Trava advisory por conta (ordem sessão → taxa → associação) e contagem no registro de ações: 10 pedidos e 30 entradas+pedidos por hora, 429 com Retry-After | `security-audit.test.ts` (2 testes) e `security-audit-postgres.test.ts` (14 comunidades em paralelo) |
| 3 | Média | `workspaces.ts` `selectWorkspace` | Qualquer conta criava workspaces sem limite (60 em 60 tentativas na sonda): cresce o banco e toda requisição da conta, pois `getViewer` junta todos os acessos | Teto de 20 workspaces por conta, sob trava advisory da conta; 429 na rota | `security-audit.test.ts` e `security-audit-postgres.test.ts` (14 sessões da mesma conta em paralelo) |
| 4 | Baixa | `skills.ts` `diffVersions` | A tabela do diff tinha teto de 4 M células por arquivo, mas 20 arquivos somavam ~80 M: uma requisição de uma conta autenticada bloqueava o laço de eventos por ~850 ms (visto na sonda) | Orçamento de 8 M células por comparação inteira; o excedente vira "grande demais para comparar" | `security-audit.test.ts` "a comparação de versões…" |
| 5 | Baixa | `skill-views.ts` | Prompt injection por skill: o texto de outra pessoa é instrução para a IA depois de copiado, e a tela não avisava | Aviso fixo nas páginas da skill (de outra pessoa) e da versão: ler tudo antes de copiar | `security-audit.test.ts` "páginas de skill…" |
| 6 | Baixa | `server.ts` | Sem `Strict-Transport-Security` quando a origem pública é https | Cabeçalho `max-age=31536000` só com `TALKBYTE_PUBLIC_ORIGIN` https (sem `includeSubDomains`) | `security-audit.test.ts` "com origem pública https…" |

Nenhum achado crítico ou alto nesta parte. Os testes da Etapa 12 (abaixo) acrescentaram o achado 7 (Baixa).

## Verificado sem achado

- **XSS**: toda interpolação de dado de usuário nos views passa por `escapeHtml` (nomes, textos, atributos `data-*`, `data-confirm`, títulos). `href` de feed só aceita http/https sem credenciais. Os `public/*.js` não usam `innerHTML`, `outerHTML`, `insertAdjacentHTML` nem `document.write`; renderizam com `textContent`. A regra do Semgrep `talkbyte-no-html-sink` cobre isso na CI.
- **CSRF**: todo POST confere `Origin` exato (testados `null`, vazio, com barra final e outro host: 403); `Content-Type` só `application/x-www-form-urlencoded`. Nenhuma rota muda estado em GET; PUT/DELETE/PATCH caem em 404/405. Cookie `HttpOnly; SameSite=Lax; Path=/` e `Secure` com origem https. Preferências de aparência ficam no `localStorage`, sem rota de servidor.
- **Redirecionamentos**: `Location` só recebe ids do banco ou caminhos de lista fechada (`back` de `/posts`, `/community-blocks` validado por regex; `Referer` só se for do mesmo origin e de `/posts`).
- **Caminhos**: ativos vêm de um mapa fixo; `/brand/` só o PNG fixo; nomes de arquivo de skill passam por `checkPath` (segmentos `[A-Za-z0-9._-]`, sem `..`, oculto, `\` ou absoluto), logo o `filename=` do `Content-Disposition` não tem aspas nem CRLF. Sondas de `..`, `%2e%2e`, `//` não saíram do mapa.
- **SQL**: parâmetros vinculados em todas as consultas com dado de usuário. As interpolações restantes são constantes do código (`${table}` com união `'post' | 'post_comment'`, fragmentos fixos como `visibleMessages`, `pageSize`). `ILIKE` escapa `\`, `%` e `_` (catálogo de comunidades e de skills); a busca do Feed e dos contatos usa `strpos`.
- **IDOR** (sondas e leitura): canal, mensagem, thread e DM de outro workspace dão 404 (consulta junta `workspace_access` com o workspace da sessão; `?workspace=` diferente da sessão dá 404); sala, mensagem, denúncia e moderação de outra comunidade dão 404 ou 403; skill privada de outra conta dá 404 em página, versão, raw, manifest, diff, visibilidade, nova versão, remoção e denúncia; post de conta bloqueada ou suspensa some das listas.
- **SSRF**: o leitor RSS (`feed-network.ts`) não é chamado por nenhuma rota (importação manual, sem rede); o módulo operador exige lista de origens HTTPS exatas, porta padrão, nome DNS (sem IP), só IPv4 público, conexão fixada no IP validado (anti-rebinding), redirecionamento revalidado (3 saltos), 256 KiB, sem compressão. `parseRss`/`parseAtom` recusam DOCTYPE (sem entidades) e limitam a 32 níveis e 100 itens.
- **Corrida**: escritas de comunidades, Feed e skills seguem sessão → taxa (advisory) → associação/recurso e conferem a sessão na escrita; limites de mensagens, publicações, denúncias e skills usam advisory por conta.
- **Cabeçalhos**: CSP com `default-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'self'`; `nosniff`; `Referrer-Policy: same-origin`; `Cache-Control: no-store`. Erros devolvem texto fixo (sem pilha nem SQL). O service worker só guarda a página offline pública.
- **Prompt injection**: conteúdo de usuário não chega a nenhuma IA além do que a própria pessoa digita no chat do Bridge (parte de outra auditoria) e das skills copiadas à mão (achado 5).

## Não confirmado ou aceito (sem correção nesta rodada)

- **Enumeração de contas**: o cadastro responde 409 para e-mail ou usuário já usado (mensagem genérica, mas o status difere do sucesso). Sem verificação de e-mail no produto, não há como fechar sem mudar o fluxo; limite de 15 tentativas por minuto por IP.
- **Limite de login por IP** (`remoteAddress`): atrás de proxy reverso sem repasse do IP real, todos dividem o mesmo balde e 15 tentativas por minuto bloqueiam o login de todos. Operacional; documentar ao publicar o servidor.
- **Recursos sem teto** para contas autenticadas: convites por workspace, canais por workspace, importações do Feed RSS (100 itens por importação, sem limite de importações) e linhas de auditoria de comunidades. Só consomem banco da própria conta ou do workspace dela; não afetam outras contas. Sugestão pós-1.0.
- **Bloqueio de pessoa em `setBlock`** aceita quem já foi membro de uma comunidade em comum (qualquer estado). Revela, a quem já conhece o UUID, que a pessoa passou por alguma comunidade em comum. Baixíssimo.
- **Contagem de entradas** (`community_action`) é uma varredura por `actor_id` (sem índice). Correto, mas pode custar em bases grandes: um índice `(actor_id, created_at)` numa próxima migração resolve (não criado aqui para não colidir com 1012–1015 e 1017 das outras branches).
- **Semgrep** não pôde rodar aqui (não instalado). Revisão manual: `${...}` em `db.query` de `posts.ts` e `communities.ts` são constantes do código; se a regra `talkbyte-no-interpolated-sql` os apontar na CI, convém extrair o fragmento para uma `const` fora da chamada (a `listPosts` e o catálogo reescritos na Etapa 12 já montam o SQL fora da chamada).
- **Bidi e caracteres de controle** em mensagens de canal e de comunidade (o Feed e os apelidos já removem `\p{Cf}`): possível falsificação visual de texto. Sem impacto de execução.

## Testes da Etapa 12

**Matriz de rotas** (`tests/route-matrix.test.ts`, padrão, banco em memória, contas sintéticas). Um teste varre `server.ts` atrás de literais de rota (caminhos, prefixos, sufixos, `rest ===` e regexes) e exige que cada um esteja classificado na tabela `ROUTES` (`public`, `session`, `bridge`, `mobile`, `desktop`); rota nova sem classe falha o teste, e rota removida também. A matriz gerada da tabela cobre 136 entradas (18 ativos e `/health`, `/login`, `/register`, 12 rotas do Bridge, e todas as de conta, workspace, canais, threads, DM, acesso e convites, `/agent`, `/remote`, `/devices`, Feed RSS, `/posts`, `/skills`, `/communities`, `/community-blocks`) e confere, por entrada: sem sessão (401, ou 303 para `/login` em `/`); POST com Origin errado (`https://evil.test`, `null`) ou ausente, com e sem sessão (403); DELETE (401/404/405) e troca GET/POST/PUT (404/405); outra conta sobre recurso alheio (403/404, sem vazar o conteúdo do dono); `?workspace=` de outra conta (404); convidado (guest) nas rotas que exigem papel (403/404). Nenhuma resposta 5xx em mais de 900 requisições (o teste exige 800). Há também um controle positivo (a dona vê o próprio conteúdo) para a matriz não passar por vazio. As classes `mobile` e `desktop` ainda não têm rota própria (o desktop só exige o cabeçalho efêmero em todas as rotas).

**Escritas com permissão em PostgreSQL** (`tests/permission-writes-postgres.test.ts`, opt-in: `TALKBYTE_TEST_SOCKET=<socket do cluster descartável>`; cria o banco `perm_*` e o apaga no fim; `TALKBYTE_PERM_ROUNDS` muda as 30 rodadas). Usa o pool de produção (`openPostgres`). 27 escritas e 76 pares escrita × revogação: mensagem de canal, resposta de thread, criar canal, abrir conversa e mensagem direta (nos dois sentidos), criar, aceitar e revogar convite, remover membro e mudar papel; mensagem, denúncia, silêncio, remoção de mensagem e decisão de denúncia em comunidades; publicação, curtida, salvar, comentário, denúncia e seguir no Feed e a decisão de denúncia da moderação; publicar skill, nova versão, denúncia e decisão de denúncia. Revogações: remoção, rebaixamento, logout, expulsão, saída, silêncio, suspensão do Feed, publicação ou skill removida ou tornada privada, convite revogado. Em cada rodada (30 por par, três modos: revogação segurando as travas antes da escrita; ordem sorteada; revogação de produção em paralelo) afirma: nenhum erro fora do contrato (SQL, deadlock, indisponibilidade); escrita negada não deixa efeito; escrita aceita confirmou **antes** de a revogação tomar efeito (`clock_timestamp()` do banco logo antes do COMMIT < instante em que a revogação executou o comando); e, confirmada a revogação, a mesma escrita é sempre negada.

### Achado 7 (Baixa) · suspensão do Feed não travava escritas em curso

`posts.ts`: `notSuspended` lia `account_feed_suspension` com `FOR SHARE`, mas a suspensão é um `INSERT` (linha que ainda não existe), então não havia o que travar. Uma publicação, curtida, comentário (da conta suspensa) ou salvar e denunciar (post de autor suspenso) que começasse antes do commit da suspensão podia confirmar **depois** dela (visto pelo teste nas 5 escritas, modo A). Janela de milissegundos e só para contas já denunciadas, daí Baixa. Correção mínima: trava advisory compartilhada por conta (`talkbyte.post.suspension`) tomada por quem escreve antes de ler a suspensão (e, em `lockVisible`, a do autor do post), e exclusiva em `decideReport` com `suspend`, logo depois de travar a denúncia e antes de qualquer UPDATE (evita deadlock com `takeDown`). Ordem: sessão → taxa → suspensão → recurso. O teste falhava nas cinco escritas antes da correção e passa depois.

Observação aceita: `POST /communities/:id/reports/:id/decision` com denúncia inexistente ou já decidida responde 409 antes de checar o papel (a matriz aceita 403, 404 e 409 aí); o id é um UUID aleatório e só revela que ele já existiu para quem o conhece. Denunciar alguém já expulso da comunidade continua permitido de propósito (a linha de membro existe).

## Limpeza de sessões vencidas

Sessões vencidas permaneciam na tabela `session`. A limpeza (`session-cleanup.ts`) só apaga `expires_at < agora - 1 h`, em lotes de 500 com `FOR UPDATE SKIP LOCKED`, cada lote em transação curta sob `pg_try_advisory_xact_lock` (exclusão entre processos, sem trava longa), e adia sob pressão do pool. Nada depende da linha de uma sessão vencida: toda checagem de acesso já exige `expires_at > now()`, e as conexões ao vivo se fecham pela revalidação. Índice `session_by_expiry` (migração 1024, aditiva). Testes: `tests/session-cleanup.test.ts`.

## Desempenho · Etapa 12

**Método.** `tests/perf-budget.test.ts` sobe o servidor real em banco temporário e gera dados fictícios no próprio teste (1 workspace, 50 contas, 20 canais, 10 conversas diretas, Feed, comunidades com salas e skills). Mede p50 e p95 de 20 rotas (abrir workspace, histórico do canal, enviar mensagem, retomar SSE com `Last-Event-ID`, DM em lista, conversa, histórico com cursor e envio, Feed recentes, seguindo, tópico, página 2 por cursor e salvos, catálogo e busca de comunidades com filtros, página 3 e sala, Skills em catálogo e busca, estático em 304) e falha se o p95 passar de 150 ms (`TALKBYTE_PERF_BUDGET_MS` muda o limite). Padrão: carga pequena em PGlite, cerca de 5 s (4 000 mensagens, 500 posts, 60 comunidades). `TALKBYTE_PERF=1`: carga cheia (20 000 mensagens, 2 000 posts do Feed, 200 comunidades, 300 skills, 4 000 diretas). `TALKBYTE_PERF_SOCKET` e `TALKBYTE_PERF_DATABASE=perf_<número>` rodam o mesmo ensaio em PostgreSQL, num banco próprio e vazio (nunca nos bancos fixos de teste). Os números ficam só na saída do teste. Resultado em PGlite com carga cheia e em PostgreSQL 16.15: toda rota com p95 abaixo de 20 ms (a maior, conversa direta, 16,7 ms em PGlite); o orçamento serve de trava contra regressão, não de meta apertada.

**Análise do SQL** em PostgreSQL 16.15 descartável (`EXPLAIN (ANALYZE, BUFFERS)`), num banco só para isso com carga bem maior que o ensaio: 1 milhão de mensagens em 20 canais (dois quase dormentes), 360 000 posts e 600 000 curtidas, 200 000 mensagens diretas, 20 000 comunidades, 50 000 skills (486 MB). As consultas de mensagens de canal, histórico, tick do SSE, lista de canais (última mensagem por canal), DM, sala de comunidade, Skills e abertura do workspace já usavam `message_channel_order`, `direct_message_history`, `community_message_room` e `skill_catalog` e custam menos de 1 ms mesmo com um canal dormente (o planejador troca sozinho de `message_pkey` para `message_channel_order` quando a seletividade pede). Sem N+1 nas rotas medidas (as subconsultas por linha rodam em 21 linhas ou menos) e sem `COUNT(*)` sobre tabela grande (contagens são por `post_id` ou `community_id`, indexadas).

| Achado | Antes | Depois | Correção |
| --- | --- | --- | --- |
| Feed recentes, tópico e página 2: `post_like` varrida inteira (subconsulta "curtido por mim" em hash, 600 000 linhas) a cada página | 13 a 16 ms, 3 900 blocos lidos | 0,3 a 0,7 ms | `listPosts` escolhe a página (filtros, ordem, LIMIT) primeiro e só então calcula contagens e curtidas das 21 linhas |
| Feed "seguindo": percorria o índice do Feed inteiro até achar 21 posts de quem a pessoa segue | 129 ms (segue só quem posta pouco), 16 a 19 ms (5 a 500 seguidos); custo cresce com o Feed todo | 0,4 ms (raro), 1,6 ms (49), 8,8 ms (500, o teto) | parte das pessoas seguidas (no máximo 500) e usa `post_by_author` com `LIMIT 21` por pessoa; bloqueio e suspensão aplicados às pessoas seguidas antes |
| Catálogo de comunidades: `ORDER BY lower(name)` sem índice (varredura e ordenação das 20 000, mais o `LEFT JOIN` de membros em todas) | 21 ms (página 1), 21 ms (página 50), 95 ms (página 1000, ordenação em disco) | 0,4 ms, 1,0 ms, 9,4 ms | migração 1021, índice `community_by_name (lower(name), id)`, e a página escolhida só por id antes de juntar membros |
| Estáticos: `no-store`, sem ETag, sem compressão, arquivo relido do disco a cada requisição | `style.css` 43 623 bytes por requisição | 304 sem corpo (0,5 ms) ou gzip de 9 309 bytes | `static-files.ts`: ETag por hash do conteúdo, `Cache-Control: no-cache` (revalida; os endereços não têm versão), `Vary: Accept-Encoding`, gzip calculado uma vez, recalculado se o arquivo mudar |

Páginas HTML (inclusive as de sessão), manifesto (depende do tema), `/health` e SSE continuam `no-store`. A logo continua `public, max-age=3600`. O cache dos estáticos é só de revalidação, então uma versão nova chega na próxima abertura, sem expirar nada no navegador. O service worker já busca o CSS com `cache: 'reload'`.

Testes: `tests/perf-equivalence.test.ts` compara, página a página e para duas contas, a nova `listPosts` (abas recentes, seguindo, tópicos, salvos, com horários empatados, posts apagados, bloqueio, suspensão ativa e vencida, seguidos, curtidas) e o novo catálogo (ordem, acentos, filtros, `%`, páginas 1 a 7) com a consulta original copiada como referência. `tests/static-cache.test.ts` cobre ETag, 304 (inclusive `W/`), gzip só quando pedido (`q=0` recusa), imagem sem gzip e `no-store` em HTML, manifesto e `/health`. Os três arquivos rodam em PostgreSQL com banco próprio (`TALKBYTE_PERF_SOCKET` e `TALKBYTE_PERF_DATABASE`).

**Migração 1021** (a próxima livre: nenhuma branch aberta usa 1021, `claude/themes-device` tem 1020). Só `CREATE INDEX`; instalação e reabertura em PGlite pelos testes de checkpoint; o ensaio de esquema de `docs/POSTGRES_COMPATIBILITY.md` passou duas vezes em PostgreSQL 16.15 (22 versões, `community_by_name` presente) e a migração foi aplicada pelo `openPostgres` sobre um banco de 20 000 comunidades. O ensaio de esquema estava quebrado na `main` desde a 1009: `scripts/verify-postgres-schema.mjs` não fechava com `;` as migrações escritas em linha (1009, 1010, 1011, 1020). Corrigido (um `;` após cada migração).

**Observações sem correção** (decididas por não mudar comportamento):

- **SSE (corrigido na branch `claude/sse-scale`)**: antes, cada conexão fazia duas consultas por segundo (mensagens e `currentStream`, a revalidação de segurança) e, com 200 conexões abertas de uma vez (50 contas × 4), 43 receberam 503 pelo limite do pool (4 conexões, fila de 16). Agora o agendador `live-hub.ts` agrupa as conexões por alvo: por tick, uma consulta de novidades por tipo de alvo (canal, thread, conversa direta, sala), a partir do menor cursor de cada alvo, e uma consulta de revalidação por tipo para todas as conexões (sessão válida, `active_workspace`, versão do escopo e da associação, par da conversa direta, alvo ainda existente; sala: sessão e `access_version` do membro). A revalidação continua em todo tick para toda conexão, e as novidades só são entregues a quem passou nela; revogação, troca de papel, saída e remoção fecham só a conexão afetada. O NOTIFY após commit continua fechando na hora. Pool cheio (`busy >= capacidade - 1` ou fila) pula o tick e conta `skipped`; conexão sem revalidação por 15 s é encerrada (falha fechada). Aberturas de stream passam por uma porta de 2 por vez (fila de até 2 000, espera de 15 s, depois 503 com `Retry-After`), para uma rajada de reconexões não estourar a fila do pool. O limite de 4 conexões de mensagens por conta (429 `Limite de conexões atingido.`) foi mantido, mais estrito que os 8 propostos. Medido em PostgreSQL 16.15 (`tests/sse-scale.test.ts`, 20 canais, 4 conexões por conta):

| Carga | Recusadas (antes) | Recusadas (depois) | Consultas por segundo (antes) | Consultas por segundo (depois) | Entrega p95 (depois) | Pool (depois) |
| --- | --- | --- | --- | --- | --- | --- |
| 200 conexões | 43 | 0 | cerca de 2 por conexão aberta (cerca de 314 nas 157 que abriram) | 4,0 (20 alvos; 0,02 por conexão) | 241 ms | pico 2, espera máxima 7 ms |
| 500 conexões | não medido (recusaria ainda mais) | 0 | cerca de 1 000 | 4,0 (0,01 por conexão) | 580 ms | pico 3, espera máxima 7 ms |

- **Despertador NOTIFY do LiveHub**: o NOTIFY `talkbyte_live` (após commit; nada em rollback) leva só `tipo:id do alvo`, sem corpo nem dados pessoais, e apenas antecipa o próximo tick (máx. 1 a cada 100 ms; rajada de 100 NOTIFYs gera no máximo 10 ticks/s). O payload nunca é entregue: a entrega continua pela consulta em lote com revalidação de sessão, associação e alvo, então um NOTIFY forjado por quem tem acesso ao banco no máximo causa um tick extra. A conexão LISTEN é dedicada (fora do pool) e, se cair, volta ao tick de 1 s com reconexão em backoff. Medido (ensaio `sse-scale`, PostgreSQL 16): p95 com 200/500 conexões 247/395 ms só com tick e 108/118 ms com NOTIFY; consultas/s inalteradas (4,0). Testes: `tests/live-notify.test.ts`.

Em PGlite (mesmo ensaio): 0 recusas, 4,0 consultas/s, p95 330 ms (200) e 633 ms (500). A medida "antes" repetiu o mesmo ensaio sobre a `main` e reproduziu as 43 recusas com 200 conexões. Testes: `tests/live-hub.test.ts` (agrupamento, cursores diferentes, lote cheio, sem acesso, revogação individual, tick pulado, falha fechada, porta de aberturas) e os testes existentes de SSE e do CRITICAL-10. `/agent/events` e `/remote/events` também passaram para o agendador (branch `claude/live-hub-agents`): uma consulta por tipo por tick valida sessão válida, conta dona, papel `manage` e sessão de agente ou remota do dono, e traz os eventos novos; sem linha, a conexão fecha com `closed`; falha do banco fecha após 15 s sem revalidação; limite de 4 conexões por conta (429) mantido. O remoto expira em lote (uma escrita por tick) as sessões vencidas ou de dispositivos revogados. Testes: `tests/live-hub-agents.test.ts`.
- **Busca por texto** (`ILIKE '%x%'` no catálogo de comunidades e nas skills): **resolvido** pela migração 1026 (`pg_trgm` + índices GIN em `community.name/description` e `skill.slug/description`, sem dependência nova; consultas inalteradas). Números antes/depois em HANDOFF.md.
- **Páginas profundas** do catálogo ainda usam `OFFSET` (a URL `?page=` é contrato da tela); com o índice e a escolha por id, a página 1000 custa 9 ms e o teto (página 9999) é limitado pelo tamanho do catálogo.
- **Sessões vencidas** só saem no logout (nenhuma rotina as apaga): a tabela `session` cresce sem limite, embora as buscas usem a chave primária. Sugestão pós-1.0: varrer `expires_at < now()` no ciclo de 1 s dos agentes ou na abertura.
- **PGlite** nos ensaios é rápido demais para mostrar as diferenças acima (todas as rotas ficam abaixo de 20 ms antes e depois). Os ganhos aparecem em PostgreSQL com dezenas de milhares de linhas; reproduza o ensaio em `perf_<número>` e rode `EXPLAIN` nas consultas de `posts.ts` e `communities/queries.ts` (a função envolvida num `Queryable` que antecede o SQL com `EXPLAIN (ANALYZE, BUFFERS)` serve).
- **Computador modesto** (i5 antigo, 8 GB, HDD) não foi medido aqui; os números acima são de um ambiente de nuvem com SSD. Em HDD, a leitura de 3 900 blocos por página de Feed (antes) pesaria mais; o depois lê 200 a 230 blocos, quase todos em cache.

## Limitações

Auditoria feita só sobre a `main` e só na parte web. Bridge, pastas, aprovações, concessões e vínculo do celular são de outra auditoria. Desempenho medido na seção acima (sem teste de carga HTTP concorrente além das 200 conexões SSE). Sem ZAP, Trivy ou OSV (não instalados). Testes nativos em Windows e Linux e o celular real dependem do dono.

## Situação conferida em 14/12/2026

Conferido contra a `main` (`39b2f15`). **Corrigidos** (código e teste): achados 1 a 6 (`214ade4`, `tests/security-audit.test.ts` passa), achado 7 (`e4b5c86`), três gargalos de SQL (`b17df06`, migração 1021), escala do SSE (`897dd0b`, `live-hub.ts`), sessões vencidas (`e4eec61`, migração 1024) e o `;` do ensaio de esquema (`scripts/verify-postgres-schema.mjs:13`). **Ainda abertos** (agora em [HANDOFF](../HANDOFF.md#próximas-correções-auditoria-14122026)): login por IP atrás de proxy, tetos de convites, canais, importações RSS e auditoria, bidi em mensagens de canal e comunidade, índice `community_action(actor_id, created_at)`, `setBlock` com ex-membro, `ILIKE` sem índice, `OFFSET`, medição em HDD, enumeração por 409, Semgrep/Trivy/OSV/ZAP e auditoria do Bridge.

## Bridge · 14/12/2026

Base: `main` em `1cbba05` (inclui o lease 1028). Branch `claude/bridge-audit`. Nenhuma migração nova (a 1029 ficou livre).

### Escopo

`apps/bridge/` (`bridge.mjs`, `desktop.mjs`, `private-device.mjs`, `providers.mjs`, `adapters/*`) e, no servidor, `/api/bridge/v1/*` (pair, heartbeat, requests, sessions, agent/limit|next|state|event|grant|dispatch), `/agent*`, `/remote*`, `/devices*`, `bridge.ts`, `bridge-requests.ts`, `remote-sessions.ts`, `agent-sessions.ts`, `agent-notices.ts`. **Fora do escopo**: acesso a pastas (só existe nos rascunhos #59/#61/#63), pareamento do celular e adaptadores de Claude Code e Codex (só sondam `--version`; sem execução). Sem Ollama real, sem rede externa, sem Semgrep (não instalado).

### Método

Leitura de cada rota e de cada módulo do Bridge; sondas HTTP com duas contas e dois dispositivos sintéticos (troca de ids de sessão, concessão, dispositivo e conta; repetição; token adulterado; revogação no meio do fluxo); testes unitários do cliente com jobs hostis. Cada achado foi **reproduzido por um teste que falhava antes da correção** (`tests/bridge-audit.test.ts`; seis falharam, dois de regressão passaram desde o início).

### Matriz de rotas do Bridge

Legenda: C = credencial (Bearer de 43 caracteres, hash no banco, `revoked_at IS NULL` na consulta) · D = ligado ao dispositivo na própria consulta (`device_id`) · L = limite de taxa ou tamanho · O = Origin dispensado (não usa cookie; CORS ausente).

| Rota | Auth | Vínculo | Limites | Notas |
| --- | --- | --- | --- | --- |
| `POST /api/bridge/v1/pair` | código de 256 bits, uso único, 10 min | consome o código no workspace dono | 15 falhas/min por IP (código válido sempre passa); 10 dispositivos ativos por workspace (achado 2); formulário 32 KiB | `limit` não gasta o código |
| `POST …/heartbeat`, `requests/next`, `requests/decide`, `sessions/next`, `sessions/transition` | C | D (por `token_hash`; `FOR UPDATE` na transição) | transição só com `sequence` e estado esperados | decisão por id de outro dispositivo dá 404/409 |
| `POST …/agent/limit` | C | D | 5 campos exatos; 32 por dispositivo, 1024 no total | não registra worker nem autoriza execução |
| `POST …/agent/next` | C | D | modelo `[\w./:-]{1,100}` sem `-cloud`; 64 dispositivos anunciados | prompt só para o dispositivo do job |
| `POST …/agent/state`, `event`, `grant`, `dispatch` | C | D (`j.device_id = d.id` com `FOR UPDATE` do dispositivo) | texto ≤ 4096 B por evento, ≤ 512 eventos, ≤ 64 KiB; concessão 5 s | outro dispositivo ou conta: 404 |
| `POST /agent/start`, `/agent/cancel`, `GET /agent/events` | sessão + `manage` | dono do workspace, dispositivo do workspace, `owner_id`/`workspace_id` na consulta | prompt ≤ 4096 B; 1 job ativo por conta e por dispositivo; 4 SSE por conta | SSE revalida por lote (LiveHub) |
| `POST /remote/start`, `/remote/cancel`, `GET /remote/events` | sessão + `manage` | idem; um diagnóstico ativo por dispositivo | 4 SSE por conta | operação fixa `bridge.probe` |
| `POST /devices/pair`, `pair-state`, `status`, `cancel-request`, `revoke` | sessão + `manage`, Origin | dono do workspace | 5 códigos em aberto (achado 1); 5 solicitações pendentes por dispositivo (achado 3) | revogar interrompe jobs ativos na mesma transação |

### Achados

| # | Gravidade | Onde | Problema | Status | Teste |
| --- | --- | --- | --- | --- | --- |
| 1 | Baixa | `bridge.ts` `newPairing` | Códigos de pareamento sem teto e vencidos nunca apagados: a tabela crescia por clique | Corrigido: 5 em aberto por workspace sob trava advisory, vencidos descartados, 429 | `bridge-audit.test.ts` achado 1 |
| 2 | Média | `bridge.ts` `pairDevice`, `agent-sessions.ts` `advertise` | Sem teto de dispositivos: uma conta pareava dezenas e ocupava os 64 anunciantes globais do processo (e os 1024 medidores de limite), negando serviço às demais | Corrigido: 10 dispositivos ativos por workspace, 429 sem gastar o código, vaga volta ao revogar. Residual no achado N3 | achado 2 |
| 3 | Baixa | `bridge-requests.ts` `requestBridgeStatus` | Solicitações de status sem teto nem expurgo | Corrigido: 5 pendentes por dispositivo (trava na linha do dispositivo) e expurgo com mais de 7 dias | achado 3 |
| 4 | Média | `bridge.mjs` `remoteAgent` (aprovação) | O texto remoto ia ao terminal com `JSON.stringify`, que não escapa controles C1 (CSI `U+009B`), bidi (`U+202E`, `U+2066`), largura zero nem separadores: o solicitante podia reescrever ou disfarçar o que o dono lê ao aprovar | Corrigido: `describeJob`/`terminalSafe` (`remote-agent.mjs`) escapam esses caracteres como `\uXXXX`; o `device` do job só aceita `[\w-]{1,64}` | achado 4 |
| 5 | Baixa | `remote-agent.mjs` `executeRemoteAgent` | O Bridge aceitava `expiresAt` arbitrário: valor enorme estourava `AbortSignal.timeout` (queda do processo) e prolongava a janela de aprovação | Corrigido: recusa job com validade acima de 10 min antes de pedir aprovação (o servidor emite ~6,5 min) | achado 5 |
| 6 | Média | `private-device.mjs` `trustedOrigin` | Com `NODE_TLS_REJECT_UNAUTHORIZED=0` o Bridge enviava a credencial do dispositivo por HTTPS sem validar o certificado | Corrigido: recusa HTTPS nesse caso (loopback HTTP segue permitido) | achado 6 |
| N1 | Média | `device.token_hash` | Credencial do dispositivo sem validade nem rotação; só a revogação manual a invalida | **Aberto**: rotacionar exige novo ponto do protocolo (troca atômica do arquivo local) e validade por inatividade muda a experiência; decisão do dono. Mitigação: revogar em `/devices` |  |
| N2 | Baixa | rotas Bearer | Credenciais inválidas não têm limite por IP (só `pair` tem); cada tentativa custa uma consulta indexada | **Corrigido** (`claude/proxy-ip-bidi`): rotas Bearer do Bridge e do agente contam só as credenciais inválidas por IP resolvido (com `TALKBYTE_TRUSTED_PROXIES`) e dão 429 após 15 em um minuto; teste em `tests/client-ip.test.ts` | |
| N3 | Baixa | `AgentSessions.workers`, `AgentNotices.meters` | Tetos globais em memória continuam compartilhados: 7 workspaces cheios de uma só conta ainda enchem os 64 anunciantes | **Parcial, corrigido para os anunciantes** (`claude/caps-batch`): `advertise` limita 16 dos 64 por dono (`owner_id` vem de `getBridgeIdentity`); teste `resource-caps.test.ts` "N3". Os medidores de limite (`AgentNotices.meters`, 1024 globais, 32 por dispositivo) continuam sem cota por conta | `resource-caps.test.ts` |
| N4 | Baixa | modelo de confiança | O servidor não prova a aprovação local: quem tem o token do dispositivo emite concessão, despacha e escreve saída sem terminal. O alcance é forjar texto exibido ao dono do workspace; nada executa no computador | **Aceito, documentado**: a aprovação é do Bridge e a confiança termina no dispositivo (`REMOTE_PROTOCOL.md`); mitigação é a revogação | |
| N5 | Baixa | `/agent/start`, `/remote/start`, `/devices/status` | Sem teto por hora de sessões criadas em série (linhas expurgadas em 7 dias) | **Corrigido** (`claude/caps-batch`): 120 sessões do agente, 120 diagnósticos remotos e 120 pedidos de status por conta e hora (429 com `Retry-After`), contados sob trava advisory da conta antes da trava do dispositivo. Uso legítimo fica abaixo: 1 job ativo por conta e 5 pedidos pendentes por dispositivo | `resource-caps.test.ts` "N5" |

### Verificado sem achado

- **Autenticação e revogação**: toda rota do Bridge exige Bearer `[\w-]{43}`; consultas juntam `device.revoked_at IS NULL`; escritas travam a linha do dispositivo (`FOR UPDATE`), de modo que a revogação concorrente ou vence ou impede a escrita. Revogar interrompe os jobs ativos na mesma transação e esquece worker, medidores e textos em memória. Teste: `bridge-audit.test.ts` "concessão…" (após revogar, `state`, `event`, `next` e `heartbeat` dão 401; outra conta não revoga).
- **Aprovação local**: só o terminal aprova (`reply === 's'` com TTY, `approve(job) === true` exato, EOF e tempo esgotado negam). Nenhum campo, rota ou mensagem remota aprova; o servidor nunca emite a autorização local. O texto aprovado é o que o Bridge guardou de `job`, não o que o servidor reenviar.
- **Concessão de uso único**: token de 256 bits, só o hash no banco, validade de 5 s limitada pelo job, emissão apenas em `pending`, consumo atômico (`dispatch_hash = NULL`) com operação, modelo, dispositivo e job; repetição, token adulterado, modelo trocado, outro dispositivo e outra conta dão 409/404. Corrida entre dois clientes testada em `workspace.test.ts` (e no lease, em `agent-lease.test.ts`).
- **Consulta após despacho e falha de autorização**: `executeRemoteAgent` consulta o estado antes do despacho, depois dele e antes do envio ao modelo, e monitora a cada 250 ms; qualquer resposta diferente de `running` revoga a sessão local e nada é enviado (`agent-adapter.test.ts`).
- **Injeção em adaptadores**: Ollama usa `fetch` a `127.0.0.1:11434` com caminhos fixos, JSON e `redirect: 'error'`; o nome do modelo passa por `selectable` (sem `:local`, `-cloud`, barras além de dois níveis). `providers.mjs` usa `execFile` com argv constante (`--version`), sem shell e com ambiente mínimo; `desktop.mjs` só inicia `process.execPath` com `bridge.mjs`. Nenhum `exec`, `shell: true` ou `eval` em `apps/bridge`.
- **Arquivos locais**: `device.json` exige diretório 0700 e arquivo 0600 do próprio usuário, sem links (`lstat`, `O_NOFOLLOW`, `fstat` após abrir), ≤ 8 KiB, criação `O_EXCL`; DPAPI no Windows. O Bridge não lê nem grava outro caminho.
- **Logs**: o Bridge e o servidor só imprimem mensagens fixas; prompts, respostas e tokens não vão a log nem à auditoria persistente (o texto fica em memória por até 390 s e é apagado no despacho).
- **SSRF e rede**: o Bridge só fala com a origem pareada (HTTPS, ou HTTP em loopback; sem credenciais na URL) e com o Ollama em loopback; sem redirecionamento, com tempo limite (1 a 10 s). Resposta do Ollama limitada a 64 KiB e a 60 s.
- **Limites**: formulário 32 KiB, prompt 4096 B, saída 64 KiB / 512 eventos, 256 tokens, contexto 2048, 60 s, 1 job ativo por conta e por dispositivo.
- **Pareamento do computador**: código de 256 bits, hash, 10 min, uso único atômico (`DELETE … RETURNING`), 15 tentativas por minuto por IP; força bruta inviável.

### A verificar quando as pastas e o celular entrarem (#59, #61, #63)

- Pastas: caminho canônico (`realpath`) dentro da raiz autorizada, sem `..`, links, nomes de dispositivo e ADS do Windows; leitura/escrita só na pasta aprovada localmente, com aprovação por pasta e por operação; limite de tamanho e de arquivos; nada de segredos (`.env`, chaves) no que sobe ao servidor; cancelar e revogar interrompem a escrita em andamento; teste de `symlink` trocado entre a aprovação e o uso (TOCTOU).
- Celular: código de vínculo com ≥ 128 bits ou tentativa limitada por código e por conta, validade curta e uso único, vínculo ao workspace e à conta que o gerou, revogação do celular sem derrubar o computador, credencial separada da do Bridge, nenhum caminho do celular que aprove no lugar do terminal local, e o servidor nunca expõe o prompt de uma sessão a outra conta.

## Dados da conta · 15/12/2026

Item 7 da auditoria (LGPD), parcial. `POST /settings/export` e a exclusão (agendada; ver a seção seguinte) exigem sessão, origem same-origin e senha atual (scrypt, mesma verificação do login com hash fictício); erros de senha limitados a 5 por 15 min por conta, exportação a 3 por hora. A exportação lista só colunas explícitas (sem `SELECT *`), pagina por cursor e nunca inclui hash de senha, token de sessão ou de dispositivo, prompts/respostas de IA nem dados de terceiros além do nome público; `tests/account-data.test.ts` procura hashes, tokens, e-mail e textos de outra conta no arquivo. A exclusão trava sessões, trava consultiva por conta, organização e comunidade (ordem do projeto) e roda em `READ COMMITTED`; `tests/account-delete-postgres.test.ts` corre a exclusão contra envio de canal, thread, conversa direta e comunidade (60 rodadas cada): nenhuma escrita aceita depois da exclusão, nenhum erro fora do contrato. Conversas diretas: a leitura do participante restante usa `direct_read_access` (migração 1030) e a escrita continua em `direct_access`; envio para conta removida é recusado (409). Riscos aceitos e pendentes de decisão: nome de usuário reutilizável na hora (sem quarentena), mensagens mantidas como "Conta removida" (anonimização, não apagamento), relatórios de moderação sobre a conta mantidos, sem transferência de dono, sem prazos de retenção e sem criptografia em repouso.

## Exclusão de conta com 2FA e carência · `claude/secure-delete`

Origem: a exclusão exigia só usuário e senha, então quem soubesse a senha apagava a conta na hora. Agora: (1) pedir a exclusão só **agenda** (7 dias); todas as sessões mostram o aviso vermelho e a senha cancela; (2) 2FA TOTP opcional protege o pedido, e a desativação da própria 2FA depois de 7 dias; (3) a varredura executa as vencidas com as mesmas regras de anonimização (item 7).

| Controle | Detalhe | Teste |
| --- | --- | --- |
| Rota imediata removida | `POST /settings/delete` responde 404; `route-matrix` lista `/settings/deletion/request`, `/settings/deletion/cancel`, `/settings/2fa/*`, `/settings/sessions/revoke-others` | `account-security`, `route-matrix` |
| Pedido | sessão (FOR SHARE) → trava `talkbyte.account.delete` → linha da conta; senha digitada na mesma requisição (5 erros / 15 min, limite em memória do #89), usuário, código se 2FA ativa | `account-security`, `account-data` |
| Código | TOTP RFC 6238 (SHA-1, 6 dígitos, 30 s, ±1), `last_step` anti-replay, 8 recuperações de uso único (SHA-256 com sal), 5 erros / 15 min por conta sob `talkbyte.account.2fa` (tabela `account_code_miss`) | `account-security`, `account-delete-postgres` (12 tentativas simultâneas: exatamente 5 erros e 7 bloqueios) |
| Anti-tomada | 2FA recém-ativada: banner por 7 dias e encerramento das outras sessões; desativar exige sempre o segundo fator (a janela só com senha foi removida em `claude/seg-conta-comprometida`) | `account-security` |
| Corrida | pedido x cancelar x varredura: sessões `FOR UPDATE` (varredura) contra `FOR SHARE` (pedido/cancelar), depois trava por conta e linha da conta; vencimento reconferido sob trava | `account-delete-postgres`: 25 rodadas de cancelar x varredura (16 canceladas, 9 excluídas na execução registrada) e 25 de pedir x cancelar x varredura |
| Varredura | `pg_try_advisory_xact_lock('talkbyte.account.sweep')`, lotes de 10, pula sob pressão, bloqueadas voltam após 1 h | `account-security` |

Riscos aceitos e pendentes:

- **Segredo TOTP cifrado em repouso (risco resolvido em `claude/secret-box`, migração 1032).** `secret-box.ts`: AES-256-GCM, nonce aleatório de 12 bytes, formato `v1:<keyId>:<nonce>:<ct>:<tag>` e AAD `totp:<conta>` (trocar o valor entre contas falha). Chave mestra de 32 bytes em `server-secret.key` (0600, criada com O_EXCL e `link()`, nunca sobrescrita) ao lado do banco, ou em `TALKBYTE_SECRET_KEY` (base64) para vários processos sobre o mesmo PostgreSQL. Na abertura, `sealStoredSecrets` cifra o legado em claro e recifra o que usa chave antiga (lotes de 100, trava consultiva, `SKIP LOCKED`, idempotente). Chave ausente (arquivo apagado, sem `TALKBYTE_SECRET_KEY`) com segredos `v1:` no banco: NÃO se cria chave nova. Chave presente que não decifra algum `keyId` gravado: idem. Nos dois casos o app abre em **modo degradado** (um aviso ao administrador no log, só com keyIds; nenhuma linha reescrita): pedir exclusão, trocar senha fora da carência, exportar dados e ativar/desativar 2FA em contas com 2FA falham fechado (HTTP 503 com a mensagem "A verificação em duas etapas está indisponível neste servidor..."); cancelar exclusão segue só com senha e contas sem 2FA não são afetadas. Restaurar a chave e reiniciar volta ao normal. Residual: quem lê o banco E a chave continua obtendo os segredos (a chave fica na mesma máquina; um HSM/KMS fica fora do escopo); backup do banco sem a chave não restaura a 2FA; Windows depende da ACL herdada do perfil do usuário.
- ~~A 2FA não protege o login.~~ Resolvido pela 1038 (seção "2FA no login" abaixo).
- **Quem sabe a senha pode ativar a própria 2FA** e depois agendar a exclusão. Contramedidas: banner de 7 dias em todas as sessões, desativação só com senha nesse período e cancelamento sempre só com senha. O dono precisa abrir o app dentro da carência para ver o aviso. **Atualização (`claude/seg-conta-comprometida`):** a desativação só com senha foi removida; ver a seção própria no fim.
- Troca de senha (`POST /settings/password`): senha atual (com o limite de 5 erros em 15 min, agora no banco em `account_code_miss`, `kind='password'`, valendo entre processos), força mínima do cadastro, código se houver 2FA (sempre); trava todas as sessões (ordem `token_hash`, como a exclusão) e derruba as outras. Não cancela exclusão agendada. Testes em `account-security` e, no PostgreSQL, 12 tentativas simultâneas (5 erros, 7 bloqueios) e troca x exclusão vencida.
- A exportação de dados passa a exigir também o código quando há 2FA ativa. A verificação de senha segura a trava da conta durante o scrypt (uma tentativa por vez por conta); um dono de sessão pode ocupar conexões do pool com tentativas simultâneas, limitado pelo bloqueio após 5 erros.

- **Quem sabe a senha pode ativar a própria 2FA** e depois agendar a exclusão. Contramedidas: banner de 7 dias em todas as sessões, desativação só com senha nesse período e cancelamento sempre só com senha. O dono precisa abrir o app dentro da carência para ver o aviso.
- Troca de senha (`POST /settings/password`): senha atual (com o limite de 5 erros em 15 min, agora no banco em `account_code_miss`, `kind='password'`, valendo entre processos), força mínima do cadastro, código se houver 2FA fora dos 7 dias iniciais; trava todas as sessões (ordem `token_hash`, como a exclusão) e derruba as outras. Não cancela exclusão agendada. Testes em `account-security` e, no PostgreSQL, 12 tentativas simultâneas (5 erros, 7 bloqueios) e troca x exclusão vencida.
- A exportação de dados passa a exigir também o código quando há 2FA ativa. Desde a migração 1077 a verificação de senha registra a tentativa numa transação curta e calcula o scrypt fora dela, sem segurar conexão; o limite de 5 erros continua valendo para tentativas simultâneas.

### Cabeçalhos HTTP e cookies · `claude/chips-headers`

Auditoria de todas as respostas (páginas, estáticos, erros, export, SSE, 403 do desktop). Já existiam CSP com `default-src 'none'`, `nosniff`, `Referrer-Policy: same-origin`, `no-store` e HSTS em https. Faltavam `Permissions-Policy`, COOP, CORP, `X-Frame-Options`, as diretivas `font-src`, `media-src`, `object-src` e `frame-src` explícitas, e o prefixo `__Host-` no cookie.

| Item | Estado |
| --- | --- |
| CSP | `default-src 'none'` (mais estrita que `'self'`) com `script-src`, `style-src`, `img-src`, `connect-src`, `worker-src`, `manifest-src` e `form-action` em `'self'`, `frame-ancestors`, `base-uri`, `object-src`, `frame-src`, `media-src` e `font-src` em `'none'`. Sem `unsafe-inline`: o teste varre o HTML de todas as páginas e não acha script, `<style>`, `style=`, `on*=` nem `javascript:` inline. `img-src` sem `data:` (nenhuma página usa) |
| Referrer-Policy | `same-origin`, não `no-referrer`: formulários nativos precisam manter o `Origin` para a validação de CSRF |
| Permissions-Policy, COOP, CORP, X-Frame-Options | `camera`, `microphone`, `geolocation`, `payment`, `usb` e demais bloqueados (só `clipboard-write=(self)`); `same-origin` nos dois `Cross-Origin-*`; `DENY` |
| HSTS | Só com origem pública https (não em loopback) |
| Cache-Control | `no-store` em páginas, manifesto, export e SSE; estáticos públicos `no-cache` com ETag |
| Cookie | `HttpOnly; SameSite=Lax; Path=/`, sem Domain, `Secure` em https. Em https o nome é `__Host-tb_session` e o `tb_session` sem prefixo é ignorado (injeção por subdomínio). Em loopback http (desktop) o prefixo é impossível, pois exige Secure: o nome fica `tb_session` |
| Desktop | O Electron carrega a página por loopback com credencial efêmera: CSP, COOP e CORP não o afetam; o splash `data:` tem CSP própria. Os roteiros Chromium rodam sem violação de CSP no console |

Testes: `tests/security-headers.test.ts` e `tests/browser/csp_guard.py`. Limitação: o `style-src 'self'` impede `style=` inline em qualquer HTML novo (o teste falha antes de chegar ao navegador).

### Tetos de recursos por conta · `claude/caps-batch`

| Recurso | Teto | Resposta | Trava (sessão → taxa → associação → recurso) | Teste |
| --- | --- | --- | --- | --- |
| Convites ativos (não usados, não revogados, não vencidos) | 25 por workspace | 429 | advisory `talkbyte.invite.create` por workspace, antes de `membership FOR SHARE` | `resource-caps.test.ts`; corrida em `security-audit-postgres.test.ts` |
| Canais | 100 por workspace (inclui `geral`) | 429, mensagem na própria tela | advisory `talkbyte.channel.create` por workspace | idem |
| Importações RSS/Atom | 30 por conta e hora | 429 + `Retry-After` | advisory `talkbyte.feed.import` por conta | idem |
| Fontes do Feed | 50 por conta | 429 | advisory `talkbyte.feed.source` por conta | `resource-caps.test.ts` |
| Ações de moderação em `community_action` (fora entrar, pedir, cancelar, sair, criar) | 300 por ator e hora | 429 + `Retry-After` | advisory `talkbyte.community.audit` por ator, logo depois da sessão e antes de qualquer trava de comunidade; usa o índice 1029 | `communities.test.ts` (PGlite e PostgreSQL, 8 ações paralelas, 5 passam) |
| Sessões do agente, diagnósticos remotos e pedidos de status | 120 por conta e hora, cada | 429 + `Retry-After` | advisory por conta antes da trava `FOR UPDATE` do dispositivo | `resource-caps.test.ts` |

Limitação: sem exclusão de publicações do Feed não há teto de linhas em `feed_entry` (um teto permanente travaria a conta); o limite de importações por hora (30 x 100 entradas) é o freio. A contagem de `agent_job` por dono não tem índice próprio: a tabela é expurgada em 7 dias e limitada a 120 linhas por conta e hora.

## Central de privacidade · `claude/lgpd-fase1` (migração 1039)

Rotas novas: `GET /privacidade`, `POST /privacidade/solicitar` (público, 5 por hora por IP, 200 por dia no total, código de acompanhamento só em hash), `GET /privacidade/acompanhar` (limitado por IP), `GET /privacidade/documentos/:id` (só versões aprovadas) e `/settings/privacy*` (sessão; fila só para `TALKBYTE_PRIVACY_OFFICERS` ou dono do workspace do pedido; os demais recebem 404). Testes negativos: outra conta não vê pedidos, preferências, sessões nem aceites alheios (`tests/privacy.test.ts`, matriz de rotas). A trilha `privacy_request_event` não guarda texto. Limitação: limites de taxa em memória (processo único).
## Passkey como fator forte dos acessos privilegiados · `claude/officer-passkey` (migração 1053)

Nenhuma rota pública nova; a revogação emergencial passa a aceitar a concessão de passkey da finalidade `emergency` (`POST /settings/stepup/{options,verify}`). Decisão do dono: a troca do token a cada 6 h de uso (`TALKBYTE_SESSION_ROTATE_SECONDS`, padrão 21600) continua; passkey vale no lugar do aplicativo autenticador para responsáveis de privacidade e moderadores, sem serviço pago.

| Risco | Controle | Teste |
| --- | --- | --- |
| Responsável ou moderador com sessão aberta só com a senha (conta sem 2FA) | `requireActiveFactor` exige fator forte na CONTA (2FA confirmada ou passkey) e na SESSÃO (`session.auth_method` 'totp' ou 'passkey'); senha, dispositivo lembrado e sessão anterior à 1053 (nulo) são barrados com 403 | `tests/officer-passkey.test.ts` |
| Rotação do token enfraquecer ou fortalecer a sessão | O sucessor copia `auth_method` na mesma transação da rotação | `tests/officer-passkey.test.ts` |
| Passkey sem verificação do usuário contar como fator | Toda passkey é registrada e verificada com UV obrigatória (`webauthn.ts`), então "passkey" já significa passkey com UV | `tests/webauthn.test.ts`, `tests/passkeys.test.ts` |
| Revogação emergencial sem segundo fator por conta sem 2FA | `requireStrongFactor`: sem 2FA o código nunca é dispensado, só a concessão de passkey da finalidade `emergency` (uso único, 5 minutos, mesma família de sessão); a conta e a sessão são conferidas antes de gastar a senha ou a concessão | `tests/officer-passkey.test.ts`, `tests/emergency.test.ts` |
| Valor inválido em `auth_method` | `CHECK` no banco; o valor só vem do servidor | `tests/officer-passkey.test.ts` |

Limite: ligar a 2FA ou cadastrar a passkey na sessão em uso não a fortalece; é preciso entrar de novo com o segundo fator. Não há recuperação por e-mail.

## LGPD fase 8 · integração revisada dos rascunhos #112–#115 (`claude/codex-integracao`, sem migrações)

Revisão de todo o diff contra a `main` (44 arquivos). Nenhuma rota pública nova; `GET /settings/remote-status` exige sessão, devolve só os workspaces do próprio dono e está na matriz de rotas.

| Risco | Controle | Teste |
|---|---|---|
| RLS aplicada fora da transação ou antes das travas | `restrictRows` só roda dentro de `db.transaction`, depois de sessão, taxa e associações (`FOR SHARE`/`FOR UPDATE`); falha fechada se o papel, `row_security_active` ou a tabela não conferem | `tests/holder-rls.test.ts` (5 testes, PostgreSQL descartável com dono sem superusuário) |
| SQL dinâmico no módulo de RLS | Papel e tabelas vão como parâmetros; nenhum nome interpolado. Semgrep 1.188.0 com `security/scanners/semgrep.yml`: 0 achados | CI e execução local |
| Vazamento entre contas e workspaces no SSE | Sem conta e com RLS o stream recusa; lotes do LiveHub por conta e workspace só após validar a sessão; convidado vencido recusado; edições revalidadas antes de escrever | `tests/holder-rls.test.ts`, `tests/workspace.test.ts` |
| Revogação em lote por não dono | Filtro por `owner_id` no SQL, trava do workspace, pareamentos pendentes apagados, auditoria por dispositivo, 404 para quem não é dono | `tests/workspace.test.ts` (individual e todos) |
| XSS na faixa e na lista de dispositivos | `esc`/`escapeHtml` no servidor e `textContent` em `panels.js`; sem script em linha, CSP intacta | Chromium 1280 e 390 px com `csp_guard.py` |
| Dado pessoal no inventário versionado | `fields.json` guarda só nomes de tabela e coluna, finalidade, classificação e prazo | `tests/data-dictionary.test.ts` contra o banco migrado |
| Automação indevida | Removidos o teste do instalador no Windows da CI, o job que criava rascunho de prévia e a troca de versão do desktop | `desktop.yml` idêntico ao da `main` |

Limites aceitos: a RLS é opcional e depende de o dono do banco ser distinto dos papéis restritos (sem `FORCE`, porque o dono assume o papel por transação); `getViewer` faz uma consulta a mais por requisição de dono (medir); o custo do LiveHub cresce com os pares conta/workspace quando a RLS está ligada. LGPD-060 permanece parcial.

## LGPD fase 7 · `claude/lgpd-fase7` (migrações 1050 a 1052)

Rotas novas (matriz de rotas): sessão `POST /settings/stepup/{options,verify}` (JSON, 20 por minuto por conta), `GET /settings/alerts`, `POST /settings/alerts/{seen,not-me}`. Nenhuma rota pública nova.

| Risco | Controle | Teste |
| --- | --- | --- |
| Cookie de sessão roubado e usado depois | Token trocado a cada 6 h e após senha ou 2FA; o antigo vale 30 s; reutilização depois da janela, com a família viva, encerra a família, grava `session.reuse_detected` e alerta a conta | `tests/fase7.test.ts` |
| Corrida entre rotações, troca de senha, sair e encerrar sessão | A rotação trava só a linha da sessão (`FOR UPDATE`, sem esperar outra trava); a reutilização toma a trava consultiva da família e depois as linhas em ordem de `token_hash`; quem perde a corrida não rotaciona; a troca de senha e a revogação apagam todas as linhas da conta | `tests/fase7.test.ts` (12 requisições simultâneas, 3 rotações diretas, rotação contra troca de senha) |
| Alerta falso de reutilização depois do fim natural da sessão | Só alerta se a família ainda tem sessão viva | `tests/fase7.test.ts` |
| Prazo da sessão ampliado pela rotação | O sucessor herda `expires_at` | `tests/fase7.test.ts` |
| Alerta lido ou marcado por outra conta | Toda consulta filtra pela conta da sessão, com a sessão travada antes; id inválido é ignorado | `tests/fase7.test.ts` |
| Dado novo desnecessário nos alertas | Só tipo, hora e, no novo acesso, rótulo resumido e prefixo de rede; impressão digital em SHA-256; retenção pelo agendador | `tests/fase7.test.ts`, `tests/retention.test.ts` |
| Passkey de step-up reutilizada, de outra conta, sem UV, de outra finalidade ou de outra sessão | Desafio de uso único e de 5 minutos ligado à conta e à família da sessão; a concessão é consumida na transação da ação, depois de travar a sessão | `tests/fase7.test.ts` |
| Final da trilha cortado ou banco refeito | `TALKBYTE_AUDIT_HEAD_FILE` conferido linha a linha; cortado, alterado e ilegível não sobrescrevem o arquivo; guarde-o fora do alcance do banco | `tests/fase7.test.ts` |
| Rastreador ou cookie opcional entrando sem consentimento | Inventário único de cookies; teste varre respostas (http e https) e estáticos atrás de host externo, `document.cookie` e rastreadores conhecidos | `tests/cookies.test.ts` |

## LGPD fase 6 · `claude/lgpd-fase6` (migrações 1047 a 1049)

Rotas novas (matriz de rotas): públicas `POST /login/passkey/{options,verify}` e `POST /login/code/passkey/{options,verify}` (esta exige o cookie de login pendente; taxa por IP como o login), `GET /passkey.js`; sessão `POST /settings/passkeys/{options,register,remove}`, `GET|POST /settings/privacy/audit/verify` e `GET|POST /settings/privacy/emergency` (responsável com 2FA; os demais recebem 404, sem 2FA 403).

| Risco | Controle | Teste |
| --- | --- | --- |
| Resposta de passkey reutilizada (replay) ou desafio vencido | Desafio de 32 bytes aleatórios, 5 minutos, `DELETE ... RETURNING` antes de verificar (queima mesmo com falha); duas verificações simultâneas, só uma vale | `tests/passkeys.test.ts` |
| Passkey de outro site, outra origem ou outro rpId | Origem exata no `clientDataJSON`, hash do rpId, `crossOrigin` recusado | `tests/webauthn.test.ts`, `tests/passkeys.test.ts` |
| Assinatura forjada ou de outra chave | Verificação com `node:crypto` sobre `authenticatorData` e SHA-256 do `clientDataJSON`; ES256 em DER e RS256 de 2048 bits ou mais; vetor fixo da RFC 6979 | `tests/webauthn.test.ts` |
| Autenticador clonado | Contador precisa subir (0 e 0 aceito); regressão recusa o login e grava `passkey.clone_suspected` | `tests/passkeys.test.ts` |
| Passkey sem verificação do usuário | Flags UP e UV obrigatórias no registro e em todo login | `tests/webauthn.test.ts` |
| CBOR malicioso | Subconjunto fechado: sem tags, sem tamanho indefinido, sem ponto flutuante, chave duplicada recusada, profundidade 8, 256 itens | `tests/webauthn.test.ts` |
| Criar ou remover passkey com sessão roubada | Senha digitada agora (limite de 5 erros) e código da 2FA quando ativa; desafio ligado à sessão e à conta | `tests/passkeys.test.ts` |
| Segundo passo com passkey de outra conta | Desafio ligado ao login pendente e à conta; 5 erros apagam o login pendente | `tests/passkeys.test.ts` |
| Trilha adulterada por quem edita o banco | Cadeia de hash: conteúdo, elo, lacuna e linha sem hash são apontados no primeiro elo; limite: quem refaz a cadeia toda ou corta o final só é visto com o hash da ponta guardado fora | `tests/audit-chain.test.ts` |
| Revogação em massa por quem não deve | Responsável com 2FA, sessão travada, frase, senha e código; tudo ou nada na mesma transação da trilha e do incidente; incidente inexistente ou encerrado desfaz tudo | `tests/emergency.test.ts` |
| Log de processo com dado de titular | Todo `console.*` com texto fixo (varredura) e falhas forçadas sem e-mail, senha, token nem IP | `tests/log-masking.test.ts` |

Decisões: a passkey com verificação do usuário dispensa o código TOTP no login (é senha mais segundo fator), mas NÃO vale como 2FA de responsável de privacidade ou moderador (`privileged.ts` continua exigindo TOTP, porque o login por senha segue possível sem ele). O WebAuthn fica desativado no app desktop e por IP (rpId não pode ser IP). A origem esperada vem de `TALKBYTE_PUBLIC_ORIGIN` ou, sem ela, do cabeçalho Host: em produção defina a origem pública. Limitações: passkeys não protegem ações sensíveis (exportar, excluir), sem recuperação por e-mail quem perder todos os fatores perde a conta, e a atestação é ignorada de propósito. Nenhuma consulta nova interpola dados.

## LGPD fase 5 · `claude/lgpd-fase5` (migrações 1044 a 1046)

Rotas novas (todas na matriz de rotas, classe sessão): `/workspace-privacy/incidents[/INC-.../{classify,impact,risk,containment,decide,communicated,note,close,export}]`, `POST /workspace-privacy/notices/INC-.../ack`, `GET /workspace-privacy/report` (só o dono; demais 404), `POST /access/guest-expiry` (dono ou administrador), `GET/POST /age` (própria conta) e o verbo `workspaces` em `/settings/privacy/incidents/INC-.../`.

| Risco | Controle | Teste |
| --- | --- | --- |
| Dono lê ou altera incidente de outro workspace ou da plataforma | Toda consulta filtra `workspace_id IS NOT DISTINCT FROM` o escopo; dono conferido no SQL (`workspace.owner_id`); `workspace_id` imutável por gatilho | `tests/incident-scope.test.ts` (outro dono, administrador, estranho, responsável) |
| Responsável da plataforma lê incidente do cliente | Lista, detalhe, exportação e trilha da plataforma só trazem `workspace_id IS NULL` | `tests/incident-scope.test.ts` |
| Aviso chega ao workspace errado ou vaza a linha do tempo interna | `incident_workspace` por `(incidente, workspace)`; a tela do dono projeta só tipo, gravidade, categorias, situação e a mensagem | `tests/incident-scope.test.ts` |
| Ciência forjada ou repetida | Só o dono do workspace avisado; segunda vez 409; gatilho recusa DELETE e mudança de qualquer outra coluna | `tests/incident-scope.test.ts` (HTTP e banco) |
| Convidado vencido continua com acesso | Agendador remove a associação, invalida o acesso e grava `member.expire`; só papel convidado | `tests/fase5.test.ts` |
| Relatório expõe pessoas | Só contagens; dono conferido no SQL; teste varre e-mails, nomes e ids | `tests/fase5.test.ts` |
| Declaração de idade burlada pelo servidor ou gravada com PII | Checada no servidor no cadastro; sem data de nascimento; registro imutável | `tests/fase5.test.ts` |
| Expurgo apaga o que não deve | Simulação por padrão; só nomes com prefixo e extensão de backup; não segue links; preserva os mais recentes; recusa raiz do disco e pasta com o registro de exclusões | `tests/backup-prune.test.ts` |

Limitações: o prazo de ciência e a validade do aviso não substituem o contrato com o cliente; o atraso de remoção de convidados é de até o intervalo do agendador; limites de taxa em memória (processo único); a declaração de idade não verifica nada. Nenhuma consulta nova interpola dados (valores e listas vão por parâmetro; nomes de coluna fixos).

## LGPD fase 4 · `claude/lgpd-fase4` (migração 1043)

- Painel `/workspace-privacy`: só o dono (`permits(role, 'manage')`); administrador, membro, convidado e estranho recebem 404 (matriz de rotas e `tests/workspace-policy.test.ts`). Escritas travam sessão, taxa, workspace `FOR SHARE` e conferem `owner_id` no SQL; decisões e exportação pedem senha e código da 2FA (limite de erros no banco).
- 2FA obrigatória: `getViewer` marca o acesso como `blocked`; o gate do servidor devolve 403 antes de qualquer rota do workspace (exceto sair) e o painel inicial não carrega dados do workspace bloqueado. Conexões abertas caem pelo `access_version`. O dono é isento. Risco residual: quem desativa a 2FA mantém conexões já abertas até a revalidação periódica.
- Retenção: só texto de canal e thread; mensagens diretas fora; aviso de 7 dias; registro no `deletion_ledger`; tarefas idempotentes. Não substitui guarda legal ou contratual (PENDENTE_DE_VALIDACAO).
- Exportação: consulta própria por workspace, sem DMs e sem dados pessoais além de apelido e usuário.
- Trilha: sem conteúdo (CHECK de formato fechado); o dono lê sem correlação nem IP.
- Semgrep 1.188.0 não estava instalado no ambiente desta execução; nenhuma consulta nova interpola dados (limites e cursores vão por parâmetro). O CI roda a regra.

## LGPD fase 3 · `claude/lgpd-fase3` (migrações 1041 e 1042)

Rotas novas, todas na classe de sessão e na matriz de rotas: `GET /settings/privacy/audit` e `/settings/privacy/incidents[/INC-.../{classify,impact,risk,containment,decide,communicated,note,close,export}]` (responsável com 2FA; demais 404). Revisão:

| Risco | Controle | Teste |
| --- | --- | --- |
| Registro de incidente lido ou alterado por quem não deve | `TALKBYTE_PRIVACY_OFFICERS` + 2FA confirmada, checados no servidor em cada operação, dentro da transação (sessão, depois linha do incidente); 404 para os demais, 403 com a página de ativação para responsável sem 2FA | `tests/incidents.test.ts` (acesso), matriz de rotas |
| Dados pessoais dentro do registro | Só categorias e contagens; o servidor recusa e-mail, CPF e telefone no texto; a exportação não os contém | `tests/incidents.test.ts` (simulação) |
| Apagar ou reescrever a história do incidente | Gatilhos recusam UPDATE e DELETE na linha do tempo e DELETE do incidente; incidente encerrado e prazos são imutáveis; a retenção não tem tarefa para essas tabelas | `tests/incidents.test.ts` (banco, guarda de 5 anos) |
| Prazo perdido sem ninguém ver | Prazo de referência fixado na abertura, alerta na central e na lista; decisão só muda antes da comunicação | simulação |
| Conteúdo sensível na trilha | A tabela não tem texto livre; ações são um conjunto fechado e o alvo é tipo mais identificador (regex nas restrições); a view não projeta `detail` | `tests/audit.test.ts` (varredura por senha, mensagem, prompt-like, e-mail, cookie, hash e IP completo) |
| IP identificável | Só prefixo (IPv4 /24, IPv6 /48) do endereço já resolvido por `clientAddress`; cabeçalho `X-Forwarded-For` só vale com proxy confiável | `tests/audit.test.ts` |
| Adulteração ou apagamento da trilha | Gatilho recusa UPDATE e DELETE; a única exceção é o job de retenção, desligado por padrão e com piso de 180 dias | `tests/audit.test.ts` (retenção) |
| Leitura administrativa de conversas | Não existe rota nem função; módulos de operação não referenciam tabelas de conversa; responsável com 2FA que não é membro recebe negativa em todas as rotas de conversa | `tests/no-admin-conversation-access.test.ts` |

Aceito e documentado: o registro da auditoria é feito pela rota depois do resultado e falha em silêncio para o usuário (a operação não cai por causa do log), então uma falha de banco no meio pode deixar um evento sem registro; a trilha não tem encadeamento criptográfico, portanto não protege contra quem administra o banco; eventos de convites, papéis e criação de canais ainda não entram na trilha unificada; acesso direto ao banco pela infraestrutura é um controle operacional fora do produto (PENDENTE_DE_VALIDACAO com o dono); feriados não entram na contagem de dias úteis.

## LGPD fase 2 · `claude/lgpd-fase2` (migração 1040)

Rotas novas: `POST /settings/privacy/queue/:protocolo/block` e `/release` (responsável com 2FA; demais 404). Revisão:

| Risco | Controle | Teste |
| --- | --- | --- |
| Conta privilegiada sem 2FA | `privileged.ts`: 2FA confirmada (`account_totp.enabled_at`) exigida na fila e nas decisões de privacidade, no bloqueio e em toda fila ou decisão de moderação, e ao remover conteúdo alheio; segredo apenas gerado não conta; sem desligar por variável | `tests/data-block.test.ts`, `tests/posts.test.ts`, `tests/skills.test.ts`, `tests/profile-report.test.ts`, `tests/profile-appeal.test.ts` |
| Remote Control | Avaliado: aprovar dispositivo já exige a senha (e o código da 2FA quando ativa) e a aprovação local no computador. Exigir 2FA ativa de todo dono bloquearia quem ainda não a configurou e os dispositivos já pareados; fica como recomendação e item de reavaliação quando a adoção da 2FA crescer | decisão documentada |
| Apagado voltar por restauração | Gatilhos gravam só tipo e id; `syncLedgerFile` valida o formato linha a linha (um erro rejeita o arquivo inteiro), ids só entram como parâmetros, reaplicação idempotente sob trava consultiva; arquivo com 0600 e troca atômica | `tests/lifecycle.test.ts`, `tests/lifecycle-postgres.test.ts` |
| Registro vazar dados | Só `kind` e `ref` (id numérico ou uuid, regex na restrição); nunca texto, nome, e-mail nem hash | `tests/lifecycle.test.ts` |
| Reaplicar apagar o que não devia | Cada UPDATE só toca linha ainda viva e do id registrado; conta já removida não é refeita | idem |
| Retenção apagar o que pode ser obrigatório | Auditoria, texto de solicitações e itens do Feed ficam DESLIGADOS por padrão; pisos (180, 365, 90 dias) impedem prazo menor; tarefas de segurança não se desligam; favoritos nunca saem | `tests/retention.test.ts` |
| Duas instâncias na mesma tarefa | Trava consultiva de transação por tarefa e `SKIP LOCKED` | `tests/lifecycle-postgres.test.ts` |
| Bloqueio abusado ou contornado | Só responsável com 2FA, só de pedido de conta aberto de eliminação, oposição ou revogação; trava exclusiva da conta contra quem publica ao mesmo tempo; reversível, com ator e hora na linha do tempo e em `data_block` | `tests/data-block.test.ts` |

Aceito e documentado: o bloqueio cobre busca de perfis, perfil público de dev, Feed (leitura por outras pessoas e publicação) e seguir por busca; mensagens privadas, workspaces e comunidades não são afetados (são essenciais ao serviço ou a terceiros). A reaplicação reabre a linha de alteração em tempo real (`changed_at`) de mensagens apagadas; rode-a com o servidor parado ou na abertura.

## Busca de mensagens · `claude/message-search` (migração 1037)

Rota nova: `GET /search` (classe de sessão, workspace atual, sem papel mínimo: convidado busca canais; entrada na matriz `tests/route-matrix.test.ts`). Revisão:

| Risco | Controle | Teste |
| --- | --- | --- |
| Ler canal ou conversa sem acesso (IDOR) | Uma instrução SQL junta `workspace_access` (workspace e conta da sessão) a cada ramo; conversas diretas só por `direct_read_access`; outro workspace dá 404 como as demais rotas | `message-search.test.ts` (de fora, ex-membro, terceiros, convidado) |
| Vazar contagem ou existência | Não há total; "há mais" só diz que a página seguinte existe; salas sem acesso nunca entram na consulta | idem |
| Mensagem apagada ou texto antigo | `deleted_at IS NULL` em todo ramo e nos índices parciais; edição troca o corpo, então o texto antigo não é encontrável | idem |
| Injeção no padrão | SQL parametrizado; `\`, `%` e `_` escapados (frase literal) | idem (`100%`, `snake_case`) |
| XSS no trecho | O servidor escapa cada pedaço e só ele cria `<mark>`; nenhum script inline | idem, `tests/browser/message_search.py` (CSP) |
| Negação de serviço | Mínimo de 3 e máximo de 80 caracteres, 20 por página, 30 buscas por minuto e conta (429), `statement_timeout` de 5 s (503), índices trigram | idem, EXPLAIN em 235 000 linhas |
| Cursor forjado | Formato fixo validado (data, tipo 1 a 3, id de 19 dígitos); valores só entram como parâmetros e como comparação de linha | idem |

Aceito e documentado: o limite de taxa é em memória (processo único), como os demais; a busca não ignora acentos; comunidades têm busca própria futura.

## Editar e apagar mensagens · `claude/message-edit` (migração 1036)

Rotas novas: `POST /messages/edit` e `POST /messages/delete` (classe de sessão, papel de escrita, Origin obrigatória; entradas na matriz `tests/route-matrix.test.ts`). Revisão:

| Risco | Controle | Teste |
| --- | --- | --- |
| Editar ou apagar mensagem alheia (IDOR) | A linha só é lida e atualizada com `author_id` da sessão; "não existe", "não é sua" e "sem acesso" dão o mesmo 404 | `message-edit.test.ts` (membro, convidado, de fora, id inexistente) |
| Escrita depois de perder o acesso | Sessão, associação (`FOR SHARE`) e papel de escrita conferidos na mesma transação; o `UPDATE` repete a validade da sessão | `message-edit-hub.test.ts` (revogação em corrida, PGlite e PostgreSQL) |
| Deadlock e ordem de travas | Sessão, taxa (advisory `message.change` por conta), associações (por ordem de conta), sala (canal, mensagem raiz ou conversa) e linha; as mesmas salas do INSERT | `message-edit-hub.test.ts` (edições, exclusões e envios concorrentes, sem erro) |
| Perda de alteração no tempo real | Cursor `(changed_at, id)` por conexão, avançado só depois da entrega; `changed_at` vem de `clock_timestamp()` sob a trava da sala, então a ordem de commit é a ordem do cursor | idem (todas as alterações chegam com o estado final) |
| Texto apagado que continua visível | O corpo vira um marcador de 1 caractere, `deleted_at` manda e toda leitura devolve vazio; sai das menções, da exportação da conta e das não lidas. O texto antigo de uma edição não é guardado | `message-edit.test.ts` |
| Excesso de alterações | 120 por hora e conta (três tabelas somadas), 429 com `Retry-After` | `message-edit.test.ts`, `message-edit-hub.test.ts` (corrida no teto) |
| XSS e inversão de texto | O mesmo `cleanMessage` do envio, HTML escapado no servidor, nós de texto no cliente (`renderText`), nenhum script inline (CSP validada nos roteiros Chromium) | `message-edit.test.ts`, `tests/browser/message_edit.py` |
| Vazamento por `since` forjado | `since` só define de onde repetir alterações das mensagens que o cliente já recebeu e que ele pode ler; formato fixo, limite de 7 dias, valor inválido cai no padrão | `message-edit.test.ts` |

Aceito e documentado: moderador ou administrador não apaga mensagem alheia (decisão do dono); não há janela de tempo nem histórico de versões; a mensagem própria que chega por outra aba ganha "Opções" ao vivo (campo `mine`, por conexão, sem expor ids).

## 2FA no login, QR e dispositivos lembrados · `claude/twofa-login` (migração 1038)

Rotas novas: `GET/POST /login/code` (públicas, exigem o cookie do desafio), `POST /settings/trusted/remove` e `/remove-all` (sessão); entradas na matriz `tests/route-matrix.test.ts`. Revisão:

| Risco | Controle | Teste |
| --- | --- | --- |
| Sessão criada só com a senha em conta com 2FA | O `/login` não chama `createSession` quando há 2FA ativa e não há dispositivo lembrado válido; só `completeChallenge` cria a sessão, dentro da transação que confere o código | `login-two-factor.test.ts` (nenhuma sessão nova antes do código) |
| Roubo ou adivinhação do desafio | Token de 32 bytes, só o hash no banco, 5 min, uso único, cookie `HttpOnly; SameSite=Strict` (`__Host-` e `Secure` em https; sem prefixo é ignorado), um desafio por conta (novo login substitui o anterior) | idem, teste https |
| Força bruta do código | 5 erros destroem o desafio; as 5 por 15 min por conta de `account_code_miss` valem entre desafios; 15 requisições por minuto por IP | idem (`limited`, 429) |
| Replay do TOTP | `last_step` só avança; o mesmo passo (ou anterior) não vale em outro login | idem |
| Código de recuperação reaproveitado | Marcado `used_at` na mesma transação; modo recuperação e modo aplicativo não se misturam | idem |
| Corrida de dois envios do mesmo desafio | `SELECT ... FOR UPDATE` do desafio; o segundo encontra o desafio apagado | ordem de travas: desafio, taxa advisory da 2FA, TOTP, taxa de dispositivos |
| Cookie de dispositivo lembrado de outra conta ou forjado | Um cookie por conta (nome derivado do id), busca por `account_id` E hash do token; token inválido ou vencido apaga o cookie | idem |
| Dispositivo lembrado sobrevive a incidente | Trocar a senha, desativar a 2FA e excluir a conta apagam todos e os desafios; Configurações remove um ou todos; máximo de 20 | idem |
| Vazamento do QR | SVG inline só na resposta da sessão dona (`no-store`), sem script ou estilo inline; não vai para log, banco ou cache | `login-two-factor.test.ts` (decodifica o SVG servido) |
| Rótulo com dado pessoal | "Navegador em Sistema" derivado do User-Agent, sem versão, IP ou identificador | `deviceLabel` |

Aceito e documentado: (1) quem sabe a senha consegue gastar as 5 tentativas de código da conta e bloquear códigos por 15 minutos (negação de serviço limitada; dispositivos lembrados do dono não passam pelo código). (2) Sem e-mail ou SMS, perder o aplicativo e os 8 códigos de recuperação perde a conta. (3) Quem tem uma sessão E a senha pode ativar a 2FA e trancar o dono; por isso ativar exige a senha digitada na hora, o aviso vermelho aparece em todas as sessões e nos 7 primeiros dias só a senha desativa. (4) O token do dispositivo lembrado não é rotacionado a cada uso. (5) Bridge e pareamento usam credencial de dispositivo, não login de conta, e não mudaram; o app desktop usa o mesmo `/login`.

## Feed social · uploads e texto público (migração 1071)

- **Prints**: formato decidido pela assinatura; SVG, HTML, GIF e animações recusados; PNG com CRC conferido, só blocos de desenho; JPEG sem APPn (exceto o marcador Adobe) e comentários; WebP sem EXIF, XMP e ICC; tudo após o fim da imagem é descartado. Resposta com tipo fixo, `nosniff` e `Content-Security-Policy: default-src 'none'; sandbox`. Nome do arquivo é um uuid do servidor.
- **Autorização**: a imagem passa pela mesma regra de visibilidade da publicação a cada pedido.
- **Máscara**: só padrões óbvios no texto; não é garantia e não lê o print.
- **Residual**: sem decodificação completa de JPEG e WebP (um arquivo malformado chega ao decodificador do navegador de quem vê); limite de envio em memória por processo.

## Convidado vencido e prazo ao rebaixar · `claude/seg-convidado-vencido` (migração 1073)

| Ameaça | Controle | Teste |
|---|---|---|
| Leitura depois do prazo, antes da varredura | A view `workspace_access` filtra convidado vencido pelo relógio do banco; o dono vem de `workspace` e não vence | `tests/guest-expired.test.ts`, `tests/route-matrix.test.ts` (todas as rotas de workspace) |
| Selecionar o workspace vencido | `selectWorkspace` confere a view depois da trava da associação | `tests/route-matrix.test.ts` |
| Rebaixamento criar acesso sem prazo | `changeMember` para convidado exige 1 a 365 dias, no servidor | `tests/guest-expired.test.ts` |
| Convidado sem prazo esquecido | Aviso na tela de acesso; nada muda sozinho | idem |

Consultas que leem `membership` direto foram revistas: travas de associação são seguidas de checagem pela view; a varredura, a exclusão de conta e a lista do painel de acesso precisam enxergar a linha vencida; o canal de privacidade já filtrava o prazo. Residual: a linha vencida permanece até a varredura (convite novo falha nesse intervalo).

## Host, origem e exposição sem HTTPS · `claude/seg-origem`

| Ameaça | Controle | Teste |
|---|---|---|
| Nome arbitrário em `Host` alimentando Origin, link, rpId e cookie | Lista de nomes aceitos; 421 antes da autenticação, sem refletir | `tests/host-guard.test.ts` |
| `Host` ausente ou repetido | 421 (ou 400 do Node) | idem |
| Origem pública em `http` fora da rede local | Partida recusada | idem |
| Servir na internet sem HTTPS sem perceber | Partida recusada com endereço público; aviso no console e em Aparelhos ligados na rede local | idem |

Residual: na rede local o HTTP segue sem cifra (escolha para o celular); a detecção de endereço público é só na partida; com origem `https` e `HOST` de rede, a porta HTTP continua aberta para quem souber o nome (restrinja no firewall ou escute em 127.0.0.1).

## Proteções para conta comprometida · `claude/seg-conta-comprometida` (migração 1074)

| Controle | Regra | Teste |
| --- | --- | --- |
| Reautenticação | Parear Bridge, convite de administrador e promoção a administrador exigem a senha e, com 2FA, código, recuperação ou passkey de finalidade própria, conferidos no servidor; limites de 5 erros em 15 min | `reauth`, `reauth-postgres` |
| Troca de senha | Na mesma transação revoga outras sessões, dispositivos lembrados, desafios de login, Bridge e jobs, pareamentos, aparelhos ligados e códigos, assinaturas push e convites de administrador pendentes; passkeys só se marcado | `reauth`, `reauth-postgres` |
| Celular ligado | A sessão restrita não troca senha, não muda 2FA nem passkeys, não pareia, não concede administrador e não faz revogação emergencial; recusa na transação que trava a sessão | `reauth-phone` |
| Restrição preservada | A revogação trava as sessões antes de apagá-las (rotação em curso não sobrevive); sessão e desafio de login só nascem se a senha conferida continuar a mesma; um segundo código não troca o aparelho de uma sessão já restrita | `reauth-phone` |
| Pedido vencido | Sem Permitir no prazo, a sessão continua restrita (também em `talkbyte_phone_sees`) e é encerrada no acesso seguinte; a retenção não apaga aparelho com sessão viva | `reauth-phone` |
| 2FA ativa | Desativar e trocar a senha sempre pedem o segundo fator | `account-security`, `reauth` |
| Sessões | Ligar ou desligar 2FA e criar ou remover passkey encerram as outras sessões e os fluxos ao vivo delas | `reauth`, `reauth-postgres` |

Ordem de travas: sessão (todas as da conta, `FOR UPDATE` por `token_hash`, quando a ação encerra as outras) → segundo fator da conta → taxa → associação → recurso.

Riscos residuais: quem tomou a conta e ativou a própria 2FA não é mais desfeito só com a senha, e hoje não há caminho na interface para o dono recuperar (depende do responsável pelo servidor). A troca de senha não desfaz papéis já concedidos nem convites de membro ou convidado; revise a página de acesso. Um login só com senha em curso no mesmo instante da ativação da 2FA pode não ser encerrado. A sessão atual continua aberta.
- Celular ligado: um navegador sem o cookie do aparelho entra como sessão comum (o vínculo restringe, não autentica). Trocar a senha continua sendo a resposta a um celular perdido com a senha exposta.

## Credenciais: armazenamento e validade (migração 1077)

| Item | Controle | Teste |
|---|---|---|
| Senha | scrypt N=2^17, r=8, p=1 (OWASP), parâmetros no hash; formato antigo regravado no login com `UPDATE` condicional; um cálculo de cada formato em toda conferência (tempo uniforme) | `password` |
| Carga do scrypt | No máximo 2 cálculos simultâneos (1 com menos de 6 GB), fila de 16 com 10 s; excedente recebe 503 com `Retry-After` | `password` |
| Recuperação da 2FA | 16 caracteres (80 bits), SHA-256 com sal; antigos de 10 valem com aviso; gerar novos exige senha e segundo fator | `credentials` |
| Token do Bridge | Rotação de 7 dias, janela de 5 min, reuso revoga e alerta, 90 dias de inatividade | `bridge-rotation`, `credentials-postgres` |

Medido em 4 núcleos: um cálculo leva cerca de 450 ms e 128 MiB (cerca de 100 ms no formato antigo); cada conferência faz os dois. Limites: muitas tentativas de várias origens podem encher a fila e fazer logins legítimos receberem 503 (os limites de taxa por IP e conta continuam valendo); senhas de contas que nunca mais entram ficam no formato antigo; quem copiar o token do Bridge e usá-lo antes de qualquer troca só é detectado quando o computador legítimo voltar a usar o seu.

## Recuperação de conta sem e-mail · `claude/recuperacao-conta` (migração 1079)

Rotas novas: pública `GET|POST /recover` (Origin, taxa por endereço e por conta+endereço, sem teto só por conta); sessão `POST /settings/recovery{,/confirm,/download,/cancel}`.

| Risco | Controle | Teste |
|---|---|---|
| Senha esquecida ou 2FA ligada por terceiro tranca o dono | chave de 140 bits; o uso remove 2FA e passkeys e encerra tudo na mesma transação | `tests/recovery.test.ts` |
| Quem tem só a senha cria a chave antes do dono | na hora só com a chave atual; senão 7 dias, aviso em todas as sessões e cancelamento | idem |
| Sondagem de contas | mesma resposta, mesmas consultas e um scrypt para inexistente, sem chave e errada | idem |
| Bloqueio da recuperação por terceiro | limites por endereço e por conta+endereço | idem |
| Engenharia social no responsável | linha de comando, espera mínima de 24 h (padrão 72), validade curta, aviso, trilha com motivo | idem |
| Chave usada volta com backup antigo | identificador no registro de exclusões e reaplicação | idem |
| Privilégio recuperado sem segundo fator | 2FA e passkeys removidas e sessão `password`: `requireActiveFactor` recusa | idem |

Riscos restantes: quem está na conta pode cancelar o código do responsável; sem o registro externo de exclusões um backup antigo revive a chave; a chave vale a conta inteira (guarda é da pessoa); quem divide o endereço do dono pode gastar o limite dele por 15 min.

## Ligação de voz · `claude/ligacao-voz` (sem migração)

- Sinalização só entre participantes da mesma ligação; o destino é sempre um participante conferido no servidor. Identificador de participante aleatório (128 bits), preso à conta.
- Cada operação confere sessão, papel que escreve, política de 2FA, canal ou conversa e bloqueio; varredura de 1 s remove quem perdeu o acesso (sessão pela família, porque o token gira) e encerra se ficar 15 s sem revalidar.
- `Permissions-Policy: microphone=(self)` só em `/call/room`; câmera e tela negadas em tudo. Electron: uma única janela extra, sem preload, com microfone apenas.
- SDP limitado e só com áudio (vídeo e canal de dados recusados); limites por conta; nada de SDP ou IP em log.
- Aceito: os participantes veem o IP uns dos outros; áudio já conectado depende do navegador honesto do outro lado para cair após a remoção; credencial TURN é visível a quem entra; estado em um processo.
