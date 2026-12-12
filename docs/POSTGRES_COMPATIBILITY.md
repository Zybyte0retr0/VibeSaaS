# Verificação de esquema PostgreSQL

A aplicação continua usando PGlite. Este teste executa o SQL das migrações em PostgreSQL convencional e verifica a visão de acesso ao workspace, a unicidade de sessão ativa e a rejeição de sequência repetida. A base precisa ser descartável. O cenário usa registros sintéticos em uma transação revertida, mas mantém o esquema para testar reaplicação.

Em um contêiner local isolado, sem porta publicada, verifique a instalação duas vezes e use um segundo banco descartável para testar o restore.

```sh
node --experimental-transform-types scripts/verify-postgres-schema.mjs |
  docker exec -i NOME_DO_CONTAINER psql -X -v ON_ERROR_STOP=1 -U postgres -d talkbyte_test
```

A checagem é de esquema e restrições. O pool da aplicação, o adaptador convencional, a concorrência em múltiplas instâncias, a restauração com dados reais e o desempenho sob carga ainda precisam de testes próprios.

A execução de referência usou PostgreSQL 17.6 Debian em contêiner sem rede e sem porta publicada. As seis migrações da branch de auditoria foram aplicadas, reaplicadas e verificadas após restaurar um dump em um segundo banco descartável. Nenhum dado de usuário foi usado.

A composição v6.6 confirmou os identificadores 1 a 6, 1001 e 1002 em PostgreSQL 17.6. O dump de esquema foi restaurado em um banco distinto, e a verificação detectou as migrações aplicadas e passou novamente.

## Composição de checkpoints

`apps/web/src/migration-plan.ts` define a preparação transacional e o registro comum. Para reproduzir a primeira instalação concorrente, use um banco novo chamado `pristine` em PostgreSQL 17 descartável. Defina `PG_CONTAINER` para o contêiner local sem portas publicadas e execute em Bash.

```sh
set -euo pipefail
schema=$(mktemp)
node --experimental-transform-types scripts/verify-postgres-schema.mjs > "$schema"
check_schema() {
  docker exec -i "$PG_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$1" < "$schema"
}
check_schema pristine &
first=$!
check_schema pristine
wait "$first"
```

Ambos os processos devem concluir com 11 versões. Para verificar atualização, gere o SQL de `f39c201` em checkout separado, aplique em outra base vazia e confirme nove versões. Execute `check_schema` duas vezes nessa base. Restaure `pg_dump` dela em uma terceira base vazia e repita a checagem. Confira 1–6 e 1001–1005. Use apenas dados sintéticos. O verificador também testa as relações de exclusão em cascata de respostas e tarefas.

## Concorrência de autorização (CRITICAL-10)

`tests/postgres-concurrency.test.ts` executa as funções reais de escrita em PostgreSQL convencional com conexões independentes. Cada conexão é um processo `psql` 16 ou superior (usa `\bind`). Defina `TALKBYTE_PG_PSQL` com o comando que abre o `psql` na base descartável. Sem a variável, os sete testes ficam pulados.

```sh
createdb talkbyte_test
TALKBYTE_PG_PSQL="psql -h /tmp/talkbyte-pg -U postgres -d talkbyte_test" \
  node --experimental-transform-types --test tests/postgres-concurrency.test.ts
# ou, com contêiner sem porta publicada:
TALKBYTE_PG_PSQL="docker exec -i NOME_DO_CONTAINER psql -U postgres -d talkbyte_test" \
  node --experimental-transform-types --test tests/postgres-concurrency.test.ts
```

O teste aplica as migrações, recusa a base se houver conta fora do domínio `@concurrency.test`, cria workspaces sintéticos e remove tudo ao final. Para cada escrita (resposta em thread, mensagem de canal, Project, criação e atualização de tarefa) e cada revogação (remoção, rebaixamento a convidado e, nas respostas, logout), verifica as duas ordens e confirma em `pg_stat_activity` qual conexão esperou a outra. Valores retornados não podem conter quebras de linha. A execução de referência usou PostgreSQL 16.15 local, sem TCP. [Resultado](CRITICAL_ENGINEERING_REPORT.md).

Para repetir apenas os dois cenários de canais, com `TALKBYTE_PG_PSQL` exportada para a base descartável, execute

```sh
node --experimental-transform-types --test --test-name-pattern='rollback|canais distintos' tests/postgres-concurrency.test.ts
```

Confirme que ambos executaram sem skips. O primeiro exige espera real até o rollback. O segundo limita a espera de trava a três segundos e exige commit em B antes do commit em A. Cada canal retoma pelo próprio cursor.
