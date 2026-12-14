# Auditoria de segurança · Etapa 12 (parte da `main`)

Data: 14/12/2026 · base: `main` em `88cd2d0` (#17–#50, Comunidades 1016, Feed 1018, skills 1019, aparência 1020).

## Escopo

`apps/web/src` (server, auth, views, communities, posts, skills, feed e leitor RSS, workspaces, collaboration, DM, threads, identity, themes, desktop) e `apps/web/public/*.js`. **Fora do escopo** (outra auditoria, outra branch): Bridge, pastas e aprovações (`/api/bridge/*`, `/agent`, `/remote`, `/devices`). Gitleaks, `npm audit` e Semgrep local também ficam abaixo em "Limitações".

## Método

Leitura de cada rota de `server.ts` e do módulo que ela chama; busca de `${` em templates HTML e em SQL; busca de sinks de DOM em `public/*.js`; sondas HTTP com contas sintéticas (troca de ids entre contas, workspaces, comunidades e skills; caminhos de ativos; origens; métodos). Cada achado abaixo foi **reproduzido por um teste que falhava antes da correção** (`tests/security-audit.test.ts`; o de concorrência em `tests/security-audit-postgres.test.ts`).

## Rotas (resumo)

Legenda: S = exige sessão · O = checa Origin (todo POST, exceto `/api/bridge/*`, que usa credencial própria) · A = associação, papel ou propriedade checados no backend · P = SQL parametrizado · E = saída escapada.

| Grupo | Métodos | S | O | A | P | E |
| --- | --- | --- | --- | --- | --- | --- |
| `/login`, `/register` | GET, POST | não | sim | n/a (limite 15/min por IP, hash dummy no login) | sim | sim |
| `/logout`, `/settings`, `/profile` | GET, POST | sim | sim | sessão travada na escrita | sim | sim |
| Ativos, `/brand/cezbyte.png`, `/health` | GET | não | n/a | mapa fixo, sem caminho do usuário | n/a | n/a |
| `/feed*` (Leitor RSS, importação manual) | GET, POST | sim | sim | dono da conta em toda consulta | sim | sim |
| `/posts*` | GET, POST | sim | sim | autor, moderação por env, bloqueio e suspensão na consulta | sim | sim |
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
- **Semgrep** não pôde rodar aqui (não instalado). Revisão manual: `${...}` em `db.query` de `posts.ts` e `communities.ts` são constantes do código; se a regra `talkbyte-no-interpolated-sql` os apontar na CI, convém extrair o fragmento para uma `const` fora da chamada.
- **Bidi e caracteres de controle** em mensagens de canal e de comunidade (o Feed e os apelidos já removem `\p{Cf}`): possível falsificação visual de texto. Sem impacto de execução.

## Testes da Etapa 12

**Matriz de rotas** (`tests/route-matrix.test.ts`, padrão, banco em memória, contas sintéticas). Um teste varre `server.ts` atrás de literais de rota (caminhos, prefixos, sufixos, `rest ===` e regexes) e exige que cada um esteja classificado na tabela `ROUTES` (`public`, `session`, `bridge`, `mobile`, `desktop`); rota nova sem classe falha o teste, e rota removida também. A matriz gerada da tabela cobre 136 entradas (18 ativos e `/health`, `/login`, `/register`, 12 rotas do Bridge, e todas as de conta, workspace, canais, threads, DM, acesso e convites, `/agent`, `/remote`, `/devices`, Feed RSS, `/posts`, `/skills`, `/communities`, `/community-blocks`) e confere, por entrada: sem sessão (401, ou 303 para `/login` em `/`); POST com Origin errado (`https://evil.test`, `null`) ou ausente, com e sem sessão (403); DELETE (401/404/405) e troca GET/POST/PUT (404/405); outra conta sobre recurso alheio (403/404, sem vazar o conteúdo do dono); `?workspace=` de outra conta (404); convidado (guest) nas rotas que exigem papel (403/404). Nenhuma resposta 5xx em mais de 900 requisições (o teste exige 800). Há também um controle positivo (a dona vê o próprio conteúdo) para a matriz não passar por vazio. As classes `mobile` e `desktop` ainda não têm rota própria (o desktop só exige o cabeçalho efêmero em todas as rotas).

**Escritas com permissão em PostgreSQL** (`tests/permission-writes-postgres.test.ts`, opt-in: `TALKBYTE_TEST_SOCKET=<socket do cluster descartável>`; cria o banco `perm_*` e o apaga no fim; `TALKBYTE_PERM_ROUNDS` muda as 30 rodadas). Usa o pool de produção (`openPostgres`). 27 escritas e 76 pares escrita × revogação: mensagem de canal, resposta de thread, criar canal, abrir conversa e mensagem direta (nos dois sentidos), criar, aceitar e revogar convite, remover membro e mudar papel; mensagem, denúncia, silêncio, remoção de mensagem e decisão de denúncia em comunidades; publicação, curtida, salvar, comentário, denúncia e seguir no Feed e a decisão de denúncia da moderação; publicar skill, nova versão, denúncia e decisão de denúncia. Revogações: remoção, rebaixamento, logout, expulsão, saída, silêncio, suspensão do Feed, publicação ou skill removida ou tornada privada, convite revogado. Em cada rodada (30 por par, três modos: revogação segurando as travas antes da escrita; ordem sorteada; revogação de produção em paralelo) afirma: nenhum erro fora do contrato (SQL, deadlock, indisponibilidade); escrita negada não deixa efeito; escrita aceita confirmou **antes** de a revogação tomar efeito (`clock_timestamp()` do banco logo antes do COMMIT < instante em que a revogação executou o comando); e, confirmada a revogação, a mesma escrita é sempre negada.

### Achado 7 (Baixa) · suspensão do Feed não travava escritas em curso

`posts.ts`: `notSuspended` lia `account_feed_suspension` com `FOR SHARE`, mas a suspensão é um `INSERT` (linha que ainda não existe), então não havia o que travar. Uma publicação, curtida, comentário (da conta suspensa) ou salvar e denunciar (post de autor suspenso) que começasse antes do commit da suspensão podia confirmar **depois** dela (visto pelo teste nas 5 escritas, modo A). Janela de milissegundos e só para contas já denunciadas, daí Baixa. Correção mínima: trava advisory compartilhada por conta (`talkbyte.post.suspension`) tomada por quem escreve antes de ler a suspensão (e, em `lockVisible`, a do autor do post), e exclusiva em `decideReport` com `suspend`, logo depois de travar a denúncia e antes de qualquer UPDATE (evita deadlock com `takeDown`). Ordem: sessão → taxa → suspensão → recurso. O teste falhava nas cinco escritas antes da correção e passa depois.

Observação aceita: `POST /communities/:id/reports/:id/decision` com denúncia inexistente ou já decidida responde 409 antes de checar o papel (a matriz aceita 403, 404 e 409 aí); o id é um UUID aleatório e só revela que ele já existiu para quem o conhece. Denunciar alguém já expulso da comunidade continua permitido de propósito (a linha de membro existe).

## Limitações

Auditoria feita só sobre a `main` e só na parte web. Bridge, pastas, aprovações, concessões e vínculo do celular são de outra auditoria. Sem teste de carga, sem ZAP, Trivy ou OSV (não instalados). Testes nativos em Windows e Linux e o celular real dependem do dono.
