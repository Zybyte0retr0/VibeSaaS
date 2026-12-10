# Verificação de esquema PostgreSQL

A aplicação continua usando PGlite. Este teste executa o SQL das migrações em PostgreSQL convencional e verifica a visão de acesso ao workspace, a unicidade de sessão ativa e a rejeição de sequência repetida. A base precisa ser descartável. O cenário usa registros sintéticos em uma transação revertida, mas mantém o esquema para testar reaplicação.

Em um contêiner local isolado, sem porta publicada, verifique a instalação duas vezes e use um segundo banco descartável para testar o restore.

```sh
node --experimental-transform-types scripts/verify-postgres-schema.mjs |
  docker exec -i NOME_DO_CONTAINER psql -X -v ON_ERROR_STOP=1 -U postgres -d talkbyte_test
```

A checagem é de esquema e restrições. O pool da aplicação, o adaptador convencional, a concorrência em múltiplas instâncias, a restauração com dados reais e o desempenho sob carga ainda precisam de testes próprios.

A execução de referência usou PostgreSQL 17.6 Debian em contêiner sem rede e sem porta publicada. As seis migrações da branch de auditoria foram aplicadas, reaplicadas e verificadas após restaurar um dump em um segundo banco descartável. Nenhum dado de usuário foi usado.
