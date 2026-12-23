# Verificação de esquema PostgreSQL

O SQL das migrações publicadas é conferido por hash (`tests/migration-hashes.json`, `tests/migration-frozen.test.ts`): correção de esquema é sempre uma versão nova. Depois do merge de uma migração, registre-a na `main` com `node scripts/freeze-migrations.mjs` (só acrescenta) e versione o arquivo.

PGlite continua padrão. Este teste executa o SQL das migrações em PostgreSQL convencional e verifica a visão de acesso ao workspace, a unicidade de sessão ativa e a rejeição de sequência repetida. A base precisa ser descartável. O cenário usa registros sintéticos em uma transação revertida, mas mantém o esquema para testar reaplicação.

Em um contêiner local isolado, sem porta publicada, verifique a instalação duas vezes e use um segundo banco descartável para testar o restore.

```sh
node scripts/verify-postgres-schema.mjs |
  docker exec -i NOME_DO_CONTAINER psql -X -v ON_ERROR_STOP=1 -U postgres -d talkbyte_test
```

A checagem é de esquema e restrições. O ensaio do pool abaixo é separado. Múltiplas instâncias e restauração operacional ainda não foram qualificadas.

A execução de referência usou PostgreSQL 17.6 Debian em contêiner sem rede e sem porta publicada. As seis migrações da branch de auditoria foram aplicadas, reaplicadas e verificadas após restaurar um dump em um segundo banco descartável. Nenhum dado de usuário foi usado.

A composição v6.6 confirmou os identificadores 1 a 6, 1001 e 1002 em PostgreSQL 17.6. O dump de esquema foi restaurado em um banco distinto, e a verificação detectou as migrações aplicadas e passou novamente.

Cada migração escrita em linha precisa terminar em instrução completa: o verificador acrescenta um `;` após o SQL de cada versão. Na Etapa 12 a base de referência passou a ter 23 versões (1021 cria `community_by_name`; 1022 é o Dashboard); a 1024 (`session_by_expiry`, limpeza de sessões) leva a 24 e a 1027 (`dev_profile`, perfil público de dev) a 25, verificadas duas vezes em PostgreSQL 16.15; a 1026 (`pg_trgm` e quatro índices GIN para a busca por trecho de comunidades e skills; a 1025 está reservada) leva a 26 e a 1028 (lease dos jobs de agente: `owner_instance`, `lease_until`, `epoch`) a 27 e a 1029 (`community_action_actor`, índice `(actor_id, created_at)` do teto de ações de moderação) a 28, verificada duas vezes em PostgreSQL 16 (28 versões, máxima 1029); a 1030 (`account.removed_at` e a view `direct_read_access`, leitura de DM após exclusão de conta) leva a 29, máxima 1030; a 1031 (`account_security`: colunas `deletion_*` em `account`, tabelas `account_totp`, `account_recovery_code` e `account_code_miss`, exclusão agendada e 2FA) leva a 30, máxima 1031, verificada duas vezes em PostgreSQL 16.15; a 1032 (`totp_sealed`, a restrição de `account_totp.secret` passa a aceitar o formato cifrado `v1:`) leva a 31, máxima 1032; a 1033 (`account.presence_hidden`, presença opcional) leva a 32, máxima 1033, verificada duas vezes em PostgreSQL 16.15; a 1034 (`profile_report`, denúncia de perfil de dev) leva a 33, máxima 1034, verificada duas vezes em PostgreSQL 16.15; a 1035 (`profile_notice`, aviso e recurso) leva a 34, máxima 1035, verificada duas vezes em PostgreSQL 16.15; a 1036 (`message_edit`: `edited_at`, `deleted_at` e `changed_at` em `message`, `channel_reply` e `direct_message`, mais seis índices parciais `WHERE changed_at IS NOT NULL`) leva a 35, máxima 1036, verificada duas vezes em PostgreSQL 16.15. `EXPLAIN (ANALYZE)` da 1036 com 60 000 mensagens e 300 alteradas: a consulta do hub (`(changed_at, id) > cursor` por sala) usa `Index Only Scan using message_changed` (17 linhas, 20 blocos, 0,05 ms) e a contagem do teto por hora usa `message_changed_by` (305 blocos, 0,4 ms). `EXPLAIN (ANALYZE)` com 20 000 linhas de outro ator e 200 do ator consultado: `Bitmap Index Scan on community_action_actor`, 3 blocos, 0,07 ms (sem o índice, `Seq Scan`; `clock_timestamp()` é volátil e vira filtro, a busca usa `actor_id`). a 1037 (`message_search`: três índices GIN `gin_trgm_ops` parciais `WHERE deleted_at IS NULL` em `message.body`, `channel_reply.body` e `direct_message.body`, mesma regra de `pg_trgm` da 1026) leva a 36 (37 com a 1038 do #103, máxima 1038), verificada duas vezes em PostgreSQL 16.15. `EXPLAIN (ANALYZE, BUFFERS)` da busca (`GET /search`) com 160 000 mensagens, 40 000 respostas e 35 000 diretas sintéticas em 6 workspaces: termo raro no workspace usa `Bitmap Index Scan` em `message_body_trgm`, `channel_reply_body_trgm` e `direct_message_body_trgm` (1,5 e 3,0 ms de execução, 5 ms de planejamento); sem os índices o mesmo termo faz `Parallel Seq Scan on message` e leva 144 ms; termo em 44% das linhas leva 188 ms (`Seq Scan`, ordenação top-N). Cada índice GIN ocupa cerca do tamanho da tabela (35 MB para 32 MB em 160 000 mensagens). A 1026 tenta `CREATE EXTENSION pg_trgm` e, sem permissão ou sem a extensão no servidor, segue sem os índices e emite um aviso (as consultas continuam corretas, só varrem a tabela). O ensaio de desempenho (`tests/perf-budget.test.ts`) e o de equivalência (`tests/perf-equivalence.test.ts`) também rodam em PostgreSQL: crie um banco próprio vazio `perf_<número>` e defina `TALKBYTE_PERF_SOCKET` (diretório do socket) e `TALKBYTE_PERF_DATABASE`. Não use os bancos fixos dos outros ensaios.

A 1038 (`login`: tabelas `account_login_challenge` e `account_trusted_device`, 2FA no login e dispositivos lembrados; a 1037 está reservada à busca de mensagens) é aditiva, sem linhas alteradas, e deve ser verificada duas vezes em um banco novo como as anteriores.

## Composição de checkpoints

`apps/web/src/migration-plan.ts` define a preparação transacional e o registro comum. Para reproduzir a primeira instalação concorrente, use um banco novo chamado `pristine` em PostgreSQL 17 descartável. Defina `PG_CONTAINER` para o contêiner local sem portas publicadas e execute em Bash.

```sh
set -euo pipefail
schema=$(mktemp)
node scripts/verify-postgres-schema.mjs > "$schema"
check_schema() {
  docker exec -i "$PG_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$1" < "$schema"
}
check_schema pristine &
first=$!
check_schema pristine
wait "$first"
```

Ambos os processos devem concluir com 17 versões. Para verificar atualização, gere o SQL de `f39c201` em checkout separado, aplique em outra base vazia e confirme nove versões. Execute `check_schema` duas vezes nessa base. Restaure `pg_dump` dela em uma terceira base vazia e repita a checagem. Confira 1–6 e 1001–1011. Use apenas dados sintéticos. O verificador também testa as relações de exclusão em cascata de respostas e tarefas.

## Identidade

A suíte abaixo também cria um esquema temporário com contas anteriores à 1006. Valida a preservação dos vínculos, os nomes e códigos únicos e a descoberta desligada. Em conexões independentes, o segundo cadastro aguarda o primeiro e recebe `23505` para nomes equivalentes por NFKC ou pela reserva visual da 1007. O teste HTTP no PGlite exige uma única conta, um único workspace e respostas 303 e 409.

## Concorrência de autorização (CRITICAL-10)

`tests/postgres-concurrency.test.ts` executa as funções reais de escrita em PostgreSQL convencional com conexões independentes. Cada conexão é um processo `psql` 16 ou superior (usa `\bind`). Defina `TALKBYTE_PG_PSQL` com o comando que abre o `psql` na base descartável. Sem a variável, os testes de concorrência ficam pulados.

```sh
createdb talkbyte_test
TALKBYTE_PG_PSQL="psql -h /tmp/talkbyte-pg -U postgres -d talkbyte_test" \
  node --test tests/postgres-concurrency.test.ts
# ou, com contêiner sem porta publicada:
TALKBYTE_PG_PSQL="docker exec -i NOME_DO_CONTAINER psql -U postgres -d talkbyte_test" \
  node --test tests/postgres-concurrency.test.ts
```

O teste aplica as migrações, recusa a base se houver conta fora do domínio `@concurrency.test`, cria workspaces sintéticos e remove tudo ao final. Para cada escrita (resposta em thread, mensagem de canal, Project, criação e atualização de tarefa) e cada revogação (remoção, rebaixamento a convidado e, nas respostas e nas mensagens de canal, logout), verifica as duas ordens e confirma em `pg_stat_activity` qual conexão esperou a outra. Valores retornados não podem conter quebras de linha. A execução de referência usou PostgreSQL 16.15 local, sem TCP. [Resultado](CRITICAL_ENGINEERING_REPORT.md).

Para repetir apenas os dois cenários de canais, com `TALKBYTE_PG_PSQL` exportada para a base descartável, execute

```sh
node --test --test-name-pattern='rollback|canais distintos' tests/postgres-concurrency.test.ts
```

Confirme que ambos executaram sem skips. O primeiro exige espera real até o rollback. O segundo limita a espera de trava a três segundos e exige commit em B antes do commit em A. Cada canal retoma pelo próprio cursor.

## Pool local opcional e carga sintética

Com Node 24, Bash, Docker em Linux sem root e imagem local `postgres:17.6-bookworm`, rode `npm ci` e depois `bash scripts/test-postgres-pool.sh` duas vezes. Cada execução usa um contêiner sem rede, dados temporários e um socket Unix em diretório privado. A autenticação local sem senha vale exclusivamente nesse contêiner descartável. O script primeiro roda a bateria de concorrência via psql e depois testa o adaptador em outra base vazia.

A prova ocupa quatro conexões, verifica HTTP 503 e recuperação de /health, limita uma consulta longa e encerra sessões sintéticas ociosas e em transação pelo PID. Exige quatro conexões utilizáveis após a falha, rollback sem repetição, correspondência exata das escritas confirmadas, fila drenada e zero sessões do pool ao fechar. Compara quatro e oito clientes por 60 s cada, alternando consulta e envio em dois canais com pausa de 5 ms por cliente. p95 mede a operação sem a pausa. A espera máxima considera aquisições bem-sucedidas desde a abertura. O tempo de recuperação vai da solicitação de interrupção à confirmação de uma nova escrita de prova.

Para desenvolvimento local, defina no processo `TALKBYTE_PG_SOCKET` com o diretório absoluto de um socket Unix PostgreSQL privado na porta 5432, `PGDATABASE` com o banco dedicado e `PGUSER` com o papel local de privilégio mínimo. Use autenticação local segura e um único backend TalkByte por base. A inicialização aplica migrações e interrompe jobs ativos. Não aponte para dados de usuários. Sem o seletor de socket, o servidor continua abrindo PGlite.

Pool de quatro conexões, até 16 esperas, aquisição em 1,5 s, trava em 2 s, limite de SQL de 5 s, leitura do cliente em 6,5 s e transação ociosa em 10 s. Uma operação com falha descarta a conexão. Em caso de perda de resposta ao commit, confira o estado persistido antes de nova tentativa. Não há repetição automática. A prova não simula indisponibilidade regional, failover ou capacidade comercial.

## Backup e restauração

**A chave dos segredos não está no dump.** O segredo TOTP (`account_totp.secret`) é cifrado pelo servidor (`secret-box.ts`); `pg_dump`/`pg_restore` o levam cifrado, mas a chave (`server-secret.key` ou `TALKBYTE_SECRET_KEY`) fica fora do banco. Guarde-a à parte; sem ela o servidor restaurado abre em modo degradado (sem criar chave nova) e a 2FA não volta. Todos os processos sobre o mesmo PostgreSQL precisam da mesma `TALKBYTE_SECRET_KEY`. Veja o procedimento de rotação em `docs/PRIVATE_SETUP.md`.

`scripts/postgres-restore-drill.mjs` prova que um backup restaura um banco utilizável e mede a carga no pool. Roda num cluster local existente, com socket Unix (o mesmo de `TALKBYTE_TEST_SOCKET`), usuário `postgres` por autenticação local e `pg_dump`/`pg_restore` no PATH, em `TALKBYTE_PG_BIN` ou em `/usr/lib/postgresql/*/bin`. Nunca aponte para dados de usuários. Rode a suíte PostgreSQL e o ensaio sob o mesmo `flock`, pois usam o mesmo cluster:

```sh
flock /var/tmp/pg-suite.lock env TALKBYTE_TEST_SOCKET="$S" \
  node scripts/postgres-restore-drill.mjs
```

Passos: cria dois bancos `drill_src_*` e `drill_rst_*` (nomes por regex estrita), aplica as migrações 1..1028 pelo `openPostgres`, gera dados sintéticos com SQL em lote (contas, workspaces, canais, mensagens, respostas, DMs, comunidades, salas, posts, curtidas, comentários, skills com versões e arquivos, perfis, entradas do Feed), faz `pg_dump -Fc` em diretório 0700 sob `/var/tmp`, restaura com `pg_restore --exit-on-error --no-owner` no segundo banco e compara: contagem e soma de hashes de cada tabela, valor de cada sequência, índices, restrições, gatilhos, funções, views, extensões e índices inválidos. Depois abre o app sobre o banco restaurado e exige que as 27 migrações sejam reconhecidas sem reaplicar (linhas de `talkbyte_migration` idênticas), que a sessão restaurada autentique uma leitura HTTP, que `max(id)` de cada coluna identity não passe da sequência e que uma mensagem, uma DM e um post novos recebam ids maiores. Em seguida mede p50/p95 sob concorrência: envio em canal, leitura de histórico, abrir DM, postar no Feed, ler o Feed e buscar comunidades. No fim apaga os bancos e o dump, mesmo em falha. A saída vai só ao terminal e nada é versionado.

Configuração: `TALKBYTE_DRILL_PROFILE` (`min`, `small`, `medium` padrão, `large`), `TALKBYTE_DRILL_SECONDS`, `TALKBYTE_DRILL_CONCURRENCY`, `TALKBYTE_DRILL_LOAD=0` e `TALKBYTE_DRILL_{ACCOUNTS,MESSAGES,DIRECT_MESSAGES,COMMUNITIES,COMMUNITY_MESSAGES,POSTS,SKILLS}`. Testes: `tests/postgres-restore-drill.test.ts` roda o perfil mínimo quando há `pg_dump`, `pg_restore` e `TALKBYTE_TEST_SOCKET`; `TALKBYTE_RESTORE_DRILL=1` usa o perfil pequeno com carga e `TALKBYTE_PERF=1` acrescenta 10 s de carga com 8 trabalhadores.

Resultado de 14/12/2026 (PostgreSQL 16 local, socket, perfil `medium`): 49 tabelas e 462.775 linhas (200 mil mensagens, 60 mil DMs, 60 mil mensagens de comunidade, 20 mil posts, 40 mil curtidas). Dump de 18,3 MiB em 1,3 s e restauração em 1,6 s. Tabelas, sequências (9), índices (118), restrições (242) e gatilhos (4) idênticos. Carga de 15 s com 8 trabalhadores no pool de 4 conexões, 38.975 operações (2.598 ops/s), zero erros, p50/p95 em ms: envio 3,2/5,0; histórico 2,8/4,0; abrir DM 3,7/5,5; postar 3,2/5,0; ler Feed 2,5/3,6; buscar comunidades 2,4/3,6; espera máxima por conexão 38 ms. Limitações: um só host e disco, dados sintéticos uniformes, sem rede nem réplicas, o que não é capacidade comercial. O PostgreSQL reimprime CHECK com AND aninhado sem parênteses redundantes depois do restore (`skill_targets_check`); a comparação ignora só parênteses. O `pg_restore` não traz estatísticas do planejador, então rode `ANALYZE` depois de restaurar.

## Migração 1053 · como a sessão foi aberta e passkey como fator forte

1053: `ALTER TABLE session ADD COLUMN auth_method text CHECK (auth_method IS NULL OR auth_method IN ('password','trusted','totp','passkey'))` (aditiva, nula nas linhas antigas) e, em `account_stepup_grant`, `DROP CONSTRAINT account_stepup_grant_purpose_check` seguido de `ADD CONSTRAINT` com a finalidade `emergency`. O nome da restrição é o padrão do PostgreSQL para a verificação de coluna da 1052; a ordem das duas instruções é a mesma no PGlite e no PostgreSQL. A rotação do token copia `auth_method` no `INSERT` da linha sucessora (mesma transação, mesma trava `FOR UPDATE` da linha). `createSession` grava o valor por parâmetro; nenhuma consulta nova interpola dados.

## LGPD lacunas (sem migração)

Esta etapa não cria migração nem altera SQL de esquema: a última migração, na época, era a 1052 (a 1053 vem da branch `claude/officer-passkey`). As consultas novas da exportação reaproveitam as seções existentes com filtro por nome validado contra lista fixa. O ensaio de esquema (`verify-postgres-schema`) e a suíte PostgreSQL seguem inalterados.

## Migrações 1050, 1051 e 1052 · rotação do token, alertas de segurança e passkey nas ações sensíveis

1050: quatro colunas novas em `session` (`family uuid NOT NULL DEFAULT gen_random_uuid()`, `issued_at`, `rotated_to` com `CHECK` de hash e `rotated_at`) e dois índices (`session_by_family`, parcial `session_rotated_at`). 1051: `security_alert` (identidade, `CHECK` de tipo em lista fechada, `CHECK ((seen_at IS NULL) = (seen_how IS NULL))`, índices parciais dos não vistos) e `account_seen_device` (chave composta, `CHECK` de SHA-256). 1052: troca a restrição `account_passkey_challenge_purpose_check` para incluir `stepup` e cria `account_stepup_grant` (chave `(family, purpose)`). Aditivas, sem linha alterada. A rotação usa `SELECT ... FOR UPDATE` de uma linha, `UPDATE` e `INSERT` na mesma transação sob `READ COMMITTED`; a reutilização usa `pg_advisory_xact_lock(hashtext, hashtext)` da família e depois as linhas em ordem. Consultas novas usam `unnest($1::bigint[])`, `make_interval(secs => $n::int)` e `ANY`, sem interpolação.

## Migrações 1047, 1048 e 1049 · passkeys, cadeia da trilha e revogação emergencial

1047: tabelas `account_passkey` (credencial única, chave pública SPKI em base64url, `alg` -7 ou -257, contador `bigint`; as verificações de formato usam `char_length` mais regex, porque o PostgreSQL limita repetições de regex a 255) e `account_passkey_challenge` (hash do desafio, finalidade, conta ou sessão, validade), com `ON DELETE CASCADE` para `account`. 1048: colunas nulas `audit_event.chain_seq`, `prev_hash`, `row_hash`, índice único parcial `audit_event_chain`, função `talkbyte_audit_digest` (SQL, `sha256` embutido do PostgreSQL 11 ou mais) e gatilho `BEFORE INSERT` `audit_event_chain` que toma `pg_advisory_xact_lock` e lê a ponta sob `READ COMMITTED`; o gatilho de imutabilidade continua igual. 1049: troca a restrição `incident_event_action_check` para incluir `revocation`. Aditivas, sem linha alterada. Ensaio de esquema duas vezes em banco próprio: 48 versões, máxima 1049, sem erro nas duas passagens. `tests/fase6-postgres.test.ts` (opt-in) prova a cadeia com 8 escritores concorrentes em 4 conexões, passkeys de ponta a ponta e a revogação (casts `uuid`, `ANY(uuid[])`).

## Migrações 1044, 1045 e 1046 · escopo de incidentes, convidados com validade e idade mínima

1044: coluna nula `incident.workspace_id` (sem chave estrangeira), índices parciais `incident_by_workspace` e `incident_platform_recent`, `CREATE OR REPLACE FUNCTION talkbyte_incident_guard` (agora também recusa mudar `workspace_id`), tabela `incident_workspace` (chave `(incident_id, workspace_id)`, chave estrangeira só para `incident`, `CHECK` de que ciência e autor andam juntos), função e gatilho `talkbyte_incident_workspace_guard` (DELETE recusado; UPDATE só para registrar a ciência uma vez) e `CREATE OR REPLACE VIEW audit_trail` (o ramo de `incident_event` passa a enviar `incident.workspace_id`). 1045: colunas nulas `membership.expires_at` e `invitation.guest_days` (`CHECK` de 1 a 365) e índice parcial `membership_guest_expiry`. 1046: troca as restrições `consent_record_purpose_check` e `consent_record_source_check` (acrescenta `age_declaration` e `login`). Todas aditivas; rodam duas vezes no ensaio de esquema. Travas: operações do dono tomam sessão (`FOR SHARE`), taxa consultiva `incident.workspace`, `workspace FOR SHARE` e a linha do incidente (`FOR UPDATE`); o aviso aos workspaces toma os workspaces (`FOR SHARE`, em ordem de id) antes do incidente; a ciência toma sessão, workspace e a linha de `incident_workspace` (`FOR UPDATE`). A expiração de convidados usa `pg_try_advisory_xact_lock(hashtext('talkbyte.retention'), 23)` e `FOR UPDATE SKIP LOCKED` em `membership`. Atenção: `consent_record` ainda aceita DELETE só com `talkbyte.erasing = on`.

## Migração 1043 · política do workspace e trilha por workspace

Tabela `workspace_policy` (chave e `ON DELETE CASCADE` em `workspace`; `CHECK` de 30 a 3650 dias; `CHECK` de que prazo e vigência andam juntos), coluna nula `audit_event.workspace_id` (sem chave estrangeira), índice parcial `audit_event_by_workspace` e `CREATE OR REPLACE VIEW audit_trail` com `workspace_id` no fim (as demais ramas enviam `NULL`, a das solicitações envia `privacy_request.workspace_id`). Aditiva; roda duas vezes no ensaio de esquema. As tarefas de retenção usam CTE com `FOR UPDATE OF ... SKIP LOCKED` e trava consultiva 21 e 22; `tests/workspace-policy-postgres.test.ts` confere lotes, execuções simultâneas e isolamento por workspace.

## Migrações 1041 e 1042 · incidentes e trilha de auditoria

1041: tabelas `incident` (único em `code`; restrições de coerência entre decisão, justificativa e comunicação, e para encerrar) e `incident_event` (chave estrangeira sem cascata), funções e gatilhos `talkbyte_incident_guard` (DELETE sempre recusado; incidente encerrado e campos de identificação e prazo imutáveis) e `talkbyte_incident_event_immutable` (UPDATE e DELETE recusados). Sem chave estrangeira para `account`, de propósito. 1042: tabela `audit_event` (sem texto livre; restrições por regex em ação, alvo e prefixo de IP), gatilho `talkbyte_audit_immutable` (DELETE só com `talkbyte.audit_retention = on`, definido por `set_config(..., true)` dentro da instrução do job de retenção) e a view `audit_trail` (UNION ALL de seis fontes, sem colunas de texto livre). Travas: operações de incidente tomam sessão (`FOR SHARE`) e depois a linha do incidente (`FOR UPDATE`); a retenção da trilha usa `pg_try_advisory_xact_lock(hashtext('talkbyte.retention'), 20)` e `SKIP LOCKED`. As escritas de auditoria são `INSERT` simples, sem trava. A consulta da trilha ordena por `(at, source, source_id)` com cursor por comparação de linha. O verificador de esquema precisa passar duas vezes em banco descartável e a suíte completa rodar com `TALKBYTE_PG_PSQL` (ver resultado no PR). Atenção ao escrever consultas: `SELECT id::text ... ORDER BY id` ordena pelo TEXTO; qualifique a coluna (`ORDER BY e.id`).

## Migração 1040 · ciclo de vida dos dados

Tabelas `deletion_ledger` (único em `(kind, ref)`; sem chave estrangeira, de propósito), `data_block` (índice único parcial: um bloqueio ativo por conta) e `retention_run`; colunas `account.processing_blocked_at` (nula, sem reescrever a tabela) e `privacy_request.tracking_expired_at`; função `talkbyte_ledger_record` e gatilhos `AFTER UPDATE ... WHEN (...)` em `message`, `channel_reply`, `direct_message`, `community_message`, `post`, `post_comment`, `account` e `privacy_request` (só disparam na transição de vivo para apagado); troca da restrição `privacy_request_event_action_check`; sete índices pequenos para as tarefas de retenção (os de `feed_entry` e `privacy_request` são parciais). Travas: cada tarefa de retenção usa `pg_try_advisory_xact_lock(hashtext('talkbyte.retention'), n)` (n de 10 a 19, mais as das sessões e exclusões que já existiam); a reaplicação usa `talkbyte.lifecycle.reapply`; o bloqueio de dados toma a trava exclusiva `talkbyte.post.suspension` da conta alvo, a mesma que quem publica toma compartilhada. `tests/lifecycle-postgres.test.ts` faz `pg_dump -Fc`, apaga, `pg_restore`, reaplica e confere que nada volta, e prova a trava de tarefa com duas conexões (use o `flock` da suíte).

Registro de exclusões fora do banco: aponte `TALKBYTE_DELETION_LEDGER_FILE` para um caminho absoluto FORA do diretório de backup do banco (o servidor o grava com permissão 0600, por troca atômica, e o importa ao abrir). Sem isso, o registro vive só no banco e um backup antigo restaurado perde as exclusões posteriores a ele.

## Migração 1039 · central de privacidade

`ALTER TABLE session` com `public_id uuid NOT NULL DEFAULT gen_random_uuid()` (reescreve a tabela, que é pequena), função e gatilho `talkbyte_consent_immutable` em `consent_record` (UPDATE e DELETE recusados, exceto com `talkbyte.erasing = on` na transação de exclusão ou quando a conta já não existe), e as tabelas `privacy_request`, `privacy_request_event`, `legal_document`, `legal_acceptance`. O verificador de esquema precisa passar duas vezes em banco descartável (ver resultado no PR).

## Migração 1054 · reações

Três tabelas (`channel_reaction`, `thread_reaction`, `direct_reaction`) com chave `(mensagem, conta, código)`, `CHECK` de código em lista fechada, chaves estrangeiras em cascata e um gatilho `AFTER UPDATE OF deleted_at` por mensagem que apaga as reações. Aditiva. `toggleReaction` segue sessão, taxa (advisory), associações `FOR SHARE`, sala `FOR UPDATE`, linha `FOR UPDATE`, sob `READ COMMITTED`; consultas sem interpolação (`ANY($1::bigint[])`). Ensaio: `tests/reactions-hub.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1066 · provedor Codex

Pode chegar depois da 1067–1070, com ou sem a 1065 já instalada: o runner aplica toda versão ausente, na ordem do plano (ensaio `tests/adapter-migrations.test.ts`).

Aditiva, sem tabela nem coluna nova: recria `agent_job_adapter_check` e `workspace_ai_policy_providers_check` com a lista `('ollama','claude-code','codex')` (o limite de 5 itens da política não muda) e substitui `talkbyte_device_allows(uuid, text, text, text)` por `CREATE OR REPLACE` com a mesma assinatura e a nova lista. A forma de três argumentos (1065) continua delegando com `'ollama'`. Linhas existentes seguem válidas. Idempotência: rodar o ensaio de esquema duas vezes não reaplica a versão. Sem mudança de RLS nem de `compliance/lgpd/fields.json` (nenhum campo novo).

## Migração 1065 · provedor Claude Code

Pode chegar depois da 1067–1070: o runner aplica toda versão ausente, e nenhuma delas depende da outra (ensaio `tests/adapter-migrations.test.ts`).

Aditiva, sem tabela nem coluna nova: recria `agent_job_adapter_check` (`adapter IN ('ollama','claude-code')`) e `workspace_ai_policy_providers_check` com a mesma lista, e cria `talkbyte_device_allows(uuid, text, text, text)` (o 4º argumento é o provedor; fora da lista fechada, a geração é negada). A forma de três argumentos passa a delegar com `'ollama'` (`CREATE OR REPLACE`, mesma assinatura e retorno). Linhas existentes seguem válidas e o padrão de `adapter` continua `ollama`. Idempotência: rodar o ensaio de esquema duas vezes não reaplica a versão. Nenhuma mudança de RLS: a função é `SECURITY INVOKER` e lê as mesmas tabelas da 1061.

## Migrações 1063 e 1064 · reações e denúncia de resposta em comunidades

1063: `community_reaction` e `community_reply_reaction` (chave `(alvo, conta, código)`, `CHECK` de código em lista fechada, chaves em cascata para a mensagem ou resposta e para o vínculo de membro), colunas `reaction_changed_at` (nulas) em `community_message` e `community_reply`, dois índices parciais por `(sala, reaction_changed_at, id)` e o índice único `(community_id, id)` em `community_reply`. 1064: `community_report.reply_id` (chave em cascata), `CHECK` de alvo único e recriação do índice único parcial `community_report_open` incluindo `coalesce(reply_id, 0)`; nenhuma linha muda. `toggleCommunityReaction`: sessão, taxa advisory (`community.react`), associação `FOR SHARE`, sala `FOR UPDATE`, linha `FOR UPDATE`, sob `READ COMMITTED`; SQL sem interpolação. Ensaio: `tests/community-reactions.test.ts` com `TALKBYTE_TEST_SOCKET` e o ensaio de esquema duas vezes.

## Migrações 1060, 1061 e 1062 · limite de login, integrações e RLS de escrita

1060: `login_miss` (chave SHA-256 do e-mail, hora; índices por chave e por idade) e recriação de `security_alert_kind_check` com `login_limit`. `recordMiss` toma `pg_advisory_xact_lock(hashtext('talkbyte.login.rate'), hashtext(chave))`; o login não tem sessão. A retenção usa a trava 27. 1061: `device_permission`, `workspace_ai_policy` e a função `talkbyte_device_allows` (SQL, STABLE). Escritas: sessão (`FOR SHARE`), taxa advisory (`integration.edit` por conta, `workspace.ai` por workspace), dispositivo ou workspace `FOR SHARE`, depois a linha; `READ COMMITTED`. 1062: `ALTER FUNCTION ... SECURITY DEFINER SET search_path` nos gatilhos `talkbyte_ledger_record` e `*_reaction_purge`. Todas aditivas. Ensaio: `tests/login-limit.test.ts` (dois servidores no mesmo banco), `tests/holder-rls.test.ts` e o ensaio de esquema duas vezes.

## Migrações 1055 e 1056 · threads em comunidades e fixadas

1055: `community_reply` (chaves compostas para a mensagem, a sala e o vínculo do autor, `CHECK` de texto e remoção, `changed_at` do cursor) e o índice único `community_message(room_id, id)`. 1056: colunas anuláveis `pinned_at`, `pinned_by` (e `pin_changed_at` nas salas) em `message` e `community_message`, com índices parciais. Ambas aditivas. Respostas: sessão, taxa (advisory por conta, junto da cota de mensagens), associação, sala `FOR UPDATE`, mensagem-mãe `FOR SHARE`. Fixar: sessão, taxa, associação, canal ou sala `FOR UPDATE`, mensagem `FOR UPDATE`, sob `READ COMMITTED`; o papel `talkbyte_chat` só lê (a coluna nova entra no `SELECT` já concedido). Ensaio: `tests/community-threads.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1076 · nome de usuário antigo

Aditiva: tabela `username_quarantine` (chave visual, conta, prazo), função e gatilho `account_quarantine_username` (depois de `account_guard_username`, que já serializa quem disputa o mesmo nome). Sem GRANT novo: só a conexão normal escreve em `account`. `READ COMMITTED`. Retenção: trava 39. Ensaio: `tests/input-validation.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1077 · validade das credenciais

Aditiva: `account_recovery_code.bits` (padrão 50; novos 80); em `device`, `token_issued_at`, `active_at`, `rotation_seen_at` e `revoke_reason`; tabela `device_retired_token`; a função SQL `talkbyte_device_id` (STABLE); e o tipo `bridge_reuse` acrescentado a `security_alert_kind_check` por um bloco `DO` que preserva a lista vigente. Sem GRANT novo. As colunas com `clock_timestamp()` reescrevem `device` (tabela pequena). Travas: a troca do token trava só a linha do dispositivo; o reuso usa a revogação normal. A autenticação é uma leitura sem trava. `checkPassword` passou a registrar a tentativa numa transação curta e calcular o scrypt fora dela. Voltar à versão anterior do servidor não lê o formato novo de senha: restaure o backup anterior junto. Ensaio: `tests/credentials-postgres.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1072 · avisos do Feed

`account.feed_people` (boolean, `false`, `CHECK (NOT feed_people OR discoverable)`) e `consent_record` passa a aceitar a finalidade `feed_people`; os índices trigram de usuário e nome são parciais nela. Menção trava a linha da conta citada com `FOR SHARE` e a retirada usa `FOR UPDATE`: retirada confirmada não gera aviso novo.

Aditiva: cria `feed_notification` (índices de caixa de entrada, não lidos e unicidade parcial), as colunas `notification_pref.feed_comments`, `feed_reactions`, `feed_follows` e `feed_mentions` (padrão `true`) e índices de busca e de listas; os índices trigram só são criados onde a `pg_trgm` da 1026 já existe. Sem GRANT novo. Travas: sessão → taxa advisory por conta (curtir e descurtir passam a usar `talkbyte.post.react`) → suspensão → publicação → par de contas (`talkbyte.post.pair`, compartilhada para aviso e seguir, exclusiva para bloquear; destinatários em ordem de conta) → aviso. `READ COMMITTED`. Retenção: trava 36. A criação dos índices bloqueia escritas em `post`, `account` e `account_follow` enquanto roda. Ensaio: `tests/feed-notices.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1078 · envio sem duplicar

Aditiva: coluna anulável `send_key` em `message`, `channel_reply` e `direct_message`, com índice único parcial (destino, autor, chave). A criação do índice trava cada tabela contra escrita pelo tempo da construção. Com o isolamento opcional já instalado, a migração concede ao papel `talkbyte_chat` o `INSERT` só da coluna nova (`scripts/setup/scoped-rls.sql` também). O valor é a chave do formulário mais o resumo do texto; um gatilho `BEFORE UPDATE OF body, deleted_at` em cada tabela deixa só a chave na mesma escrita que mexe no corpo (edição, exclusão, retenção, reaplicação de exclusões), sem permissão de `UPDATE` na coluna para o papel de chat, e a exclusão de conta anula a coluna. A chave pura continua bloqueando a repetição do formulário original. Sem trava nova: a consulta da chave roda depois da trava do destino (canal, mensagem-mãe ou conversa) que já serializa o INSERT. `READ COMMITTED`. Ensaio: `tests/desempenho-envio.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1074 · reautenticação

Aditiva: recria as restrições `CHECK` de `account_stepup_grant.purpose` e `security_alert.kind` com os novos valores e substitui a função `talkbyte_phone_sees` (pedido vencido não libera a sessão). Sem tabela, coluna ou dado alterado. Um banco que já tinha aplicado uma versão anterior deste PR não recebe a função nova: recrie o banco de teste. Ensaio de corrida em `tests/reauth-postgres.test.ts`.

## Migração 1071 · Feed social

Aditiva: colunas `post.kind`, `post.edited_at`, `post_comment.edited_at`, `post_report.comment_id` e `excerpt_seen`; tabelas `post_reaction`, `post_image` e `post_image_purge`; três gatilhos (imagem apagada entra na fila; publicação removida perde o print e o trecho da denúncia; comentário removido perde o trecho). Troca o índice único `post_report_open` por `post_report_open_target` (inclui o comentário). Sem GRANT novo: os papéis de `row-security.ts` não leem o Feed. Travas: sessão → taxa advisory por conta (publicação, edição, reação, denúncia) → suspensão → publicação → comentário. `READ COMMITTED`. A criação do índice trava `post_report` por instantes.

## Migração 1070 · vários adaptadores

Só índices: cria o índice único parcial `agent_job_active_adapter` (`device_id`, `adapter`) e remove `agent_job_active_device`. Sem coluna, CHECK, função ou GRANT novo. Os dados existentes já satisfazem o índice novo, mais amplo. A criação trava `agent_job` contra escrita pelo tempo da construção (tabela com retenção de 7 dias). Voltar à versão anterior do servidor funciona, mas sem o limite antigo de uma execução por computador no banco. Ensaio: `tests/multi-adapter.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1069 · celular ligado

Aditiva: cria `device_phone`, `device_phone_session`, `device_link`, `device_link_code`, a coluna `agent_job.phone_id` e a função SQL `talkbyte_phone_sees` (STABLE). Sem GRANT novo: as tabelas e a função só são lidas pela conexão normal, nunca pelos papéis de `row-security.ts`. Travas: sessão(ões), em ordem de `token_hash` → taxa advisory `talkbyte.device_link` da conta → workspace `FOR SHARE` → vínculo → computador `FOR SHARE`; a revogação do computador encerra antes os vínculos. `READ COMMITTED`. Retenção: travas 32 a 35. Ensaio: `tests/device-link.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1068 · avisos de limite

Aditiva: cria `limit_meter`, `limit_notice` (`seq` de identidade, cursor do SSE), `notification_pref` e `push_subscription`. Sem GRANT novo: nenhuma leitura passa pelos papéis de `row-security.ts`. Travas: sinal do Bridge → taxa advisory `talkbyte.limit.notice` da conta → computador `FOR SHARE` (espera a revogação) → medidor `FOR UPDATE`; preferências e leitura → sessão; inscrição push → sessão → taxa advisory → inscrição. `READ COMMITTED`. Ensaio: `tests/agent-notices.test.ts` com `TALKBYTE_TEST_SOCKET` (bancos temporários, reabertura incluída).

## Migração 1067 · chats de IA

Cria `agent_chat` e `agent_chat_message`, acrescenta `agent_job.chat_id`, preenche os chats das tentativas existentes, troca o índice único `agent_job_active_owner` por um índice comum (o teto de 4 execuções por conta é contado sob a trava de taxa) e mantém `agent_job_active_device`. Sem GRANT novo: nenhuma leitura destas tabelas passa pelos papéis de `row-security.ts`. Travas: sessão → taxa advisory → dispositivo → chat (envio); dispositivo → tentativa → chat (conclusão); sessão → workspace `FOR SHARE` → chat (preferência). Ensaio: `tests/agent-chats.test.ts` com `TALKBYTE_TEST_SOCKET`.

## Migração 1073 · acesso de convidado vencido

`CREATE OR REPLACE VIEW workspace_access` com o filtro de prazo por fora do `UNION ALL` (para os índices continuarem valendo nas junções). Mesmas colunas: permissões, `direct_access`, `direct_read_access`, `talkbyte_scope` e as políticas de RLS continuam sem reexecutar os scripts. Sem mudança de dados.

