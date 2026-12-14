# CRITICAL-09 · Cancelamento da execução remota de texto

**C3, validado em condições controladas.** Na base `4341845` o backend já consumia uma concessão curta de uso único. O teste reteve a resposta HTTP 204, registrou o cancelamento do proprietário e só então entregou a resposta ao Bridge. O adaptador recebeu uma chamada indevida. Também era possível registrar aborto do transporte quando a resposta já havia terminado.

## Correção em b02d1fe

- `apps/bridge/adapters/remote-agent.mjs` consulta novamente o estado após consumir a concessão. Só chama o adaptador com confirmação vigente. Falha de comunicação, estado inválido ou prazo vencido interrompem o início. A aprovação local continua obrigatória.
- `apps/web/src/agent-sessions.ts` valida a transição sob bloqueio do dispositivo. O relato de parada entre consumo e envio requer cancelamento pendente, despacho registrado e zero bytes de saída. A ação não pode ser repetida.
- `apps/web/public/agent.js` traduz o motivo recebido via SSE. O Bridge só relata aborto do transporte quando o monitor detecta cancelamento e o fluxo lança AbortError. Uma disputa com conclusão pode encerrar a sessão com interrupção desconhecida. [Contrato e motivos](REMOTE_PROTOCOL.md).

## Reprodução

Em Linux x64 com Node.js 24 e dependências instaladas, execute na raiz do projeto.

```sh
node --experimental-transform-types --test tests/agent-adapter.test.ts tests/workspace.test.ts
```

O teste de concessão usa PGlite temporário, HTTP, dois consumidores e contagem de chamadas. Um único consumo válido venceu a disputa. Houve zero chamadas com cancelamento ou revogação durante a resposta do despacho. A tentativa repetida de confirmar o cancelamento recebeu 409. O teste de conclusão tardia registrou `transport_abort_unconfirmed`. O teste de streaming em loopback manteve a resposta HTTP aberta e observou o fechamento da conexão pelo cliente após o primeiro fragmento. Nenhum serviço externo ou modelo foi usado.

## Risco residual e alcance

A leitura adicional custa uma ida e volta ao backend dentro dos cinco segundos. Perder a resposta pode consumir a tentativa sem executar. Não há repetição automática. A última leitura e a abertura do transporte são operações distintas. Uma revogação posterior ainda pode chegar tarde para impedir o envio. O monitor espera 250 ms entre consultas e a consulta tem timeout de um segundo. Esses valores não definem um prazo máximo de parada. O backend aceita relatos do dispositivo autenticado e não observa o processo de inferência.

Ensaio pendente em dispositivo autorizado com Ollama já instalado. Após confirmar a origem local do modelo, usar [teste local](BRIDGE_LOCAL_TESTING.md), cancelar e revogar separadamente após o primeiro fragmento. Comparar eventos do Bridge com evidência independente do provedor, se disponível. Registrar apenas tempos e estados sanitizados. Sem evidência, a parada permanece desconhecida. Ferramentas e projetos seguem desabilitados.

# CRITICAL-13 · Origem local antes do envio

**C3, ed2b086.** Na base `09ffde3`, o teste aceitou um modelo removido após a descoberta e o catálogo permitiu `:cloud`. A execução remota podia usar uma seleção desatualizada. O endereço de loopback sozinho permite que o próprio servidor encaminhe o texto.

A validação passou a ocorrer em `apps/bridge/adapters/ollama.mjs`, no caminho comum de envio. `ollama-validation.mjs` usa a mesma verificação. `local-session.mjs` e `remote-agent.mjs` preservam a aprovação, propagam o cancelamento e conferem a autorização depois da consulta. O custo é uma leitura local e, no fluxo remoto, uma consulta adicional de estado dentro da concessão existente. [Contrato e limites](REMOTE_PROTOCOL.md).

Reproduza com `node --experimental-transform-types --test tests/agent-adapter.test.ts tests/ollama-validation.test.ts tests/workspace.test.ts`. As respostas sintéticas de `tests/ollama-fixture.ts` permitem contar as requisições. Modelo removido, alias remoto, conflito de identidade, campos ausentes ou duplicados, catálogo inválido, falha de rede e expiração impediram o envio. A consulta HTTP travada em loopback atingiu o timeout sem chamar chat. O caso autorizado chamou chat uma vez. A interrupção durante streaming continuou fechando a conexão. Falta o [ensaio com provedor real](BRIDGE_LOCAL_TESTING.md).

# CRITICAL-01 · Integração estrutural dos seis checkpoints

**C3, d314113.** As versões isoladas de `database.ts` registravam subconjuntos incompatíveis. A expectativa do teste legado de threads excluía 1005. `apps/web/src/migration-plan.ts` agora fornece a sequência comum para PGlite e `scripts/verify-postgres-schema.mjs`. A preparação mantém a correção do marcador legado 6 e verifica identificadores repetidos. Cada banco recebe apenas as versões ausentes. As definições SQL de 1003, 1004 e 1005 foram mantidas.

A primeira tentativa concorrente no PostgreSQL 17.6 falhou com violação de unicidade em `pg_type_typname_nsp_index` durante a criação de `talkbyte_migration`. O bloqueio da tabela ocorria tarde demais. Uma trava consultiva transacional compartilhada pelos dois caminhos agora precede a criação. A repetição simultânea passou nas duas conexões, inclusive as verificações de cascata de respostas e tarefas. Isso exige que os inicializadores usem o mesmo protocolo de trava. Continue operando um processo por banco PGlite.

O conflito em `server.ts` tratava da política de origem de formulários. Não havia outra implementação de origem dos modelos nos seis checkpoints. O servidor preserva a comparação exata de Origin e a política `same-origin`. O Bridge, os adaptadores e a implementação da concessão permaneceram idênticos aos do PR #19. O worker da PWA armazena apenas `/pwa/offline.html` e `/pwa/offline.css`. O teste Chromium verificou as duas entradas e a ausência da mensagem privada no fallback.

A prévia e a CI passam pela mesma política de arquivos. O empacotador inspeciona o índice e os ZIPs antes de disponibilizá-los. O kit de fontes remete à branch do HANDOFF para evitar retomar na base anterior à composição. A verificação de nomes e estrutura dos ZIPs é complementada por Gitleaks nos arquivos extraídos.

[Resultados](PROJECT_STATE.md) · [Proveniência e conflitos documentais](PR_INTEGRATION_PLAN.md). O esquema PostgreSQL foi exercitado sem adaptador de produção. A concorrência de autorização em duas conexões reais permanece pendente. A integração de Projects limita-se à camada de dados.

# CRITICAL-10 · Revogação e escrita no PostgreSQL convencional

**C3, 9db2898.** Ensaio em PostgreSQL 16.15 descartável, sem rede (socket Unix local), com dados sintéticos e quatro conexões reais independentes: preparação, escrita, revogação e observação. As funções reais de `threads.ts`, `projects.ts` e `messages.ts` foram executadas por `tests/postgres-psql.ts`, que abre um processo `psql` por conexão. Nenhuma dependência nova.

## Resultado

- **Respostas em threads e Projects estavam corretos.** `sendChannelReply`, `createProject`, `createProjectTask` e `updateProjectTask` travam `membership` com `FOR SHARE` antes de checar o acesso. Com a revogação primeiro, a escrita esperou o bloqueio da conexão revogadora (confirmado em `pg_stat_activity` e `pg_blocking_pids`) e foi rejeitada sem gravar. Com a escrita primeiro, a revogação esperou o commit da escrita, a escrita foi aceita e a escrita seguinte foi rejeitada. Valeu para remoção do membro (mesmo `DELETE` de `/access/revoke-member`), rebaixamento para convidado e, nas respostas, logout.
- **Mensagens de canal tinham a corrida.** `POST /messages` usava um único `INSERT ... SELECT` sem trava. Com uma transação segurando a linha do canal para alargar a janela, a remoção do membro concluiu em 3 ms e o `INSERT` antigo gravou depois dela uma mensagem do membro já removido. Sem o alargamento, a janela é a duração do próprio `INSERT`.
- **Correção mínima.** `apps/web/src/messages.ts` faz a mesma escrita dentro de uma transação, depois de `SELECT ... FROM membership ... FOR SHARE`. `server.ts` só chama a função. As duas ordens passaram nos mesmos testes.
- **Isolamento.** Respostas, mensagens, Projects e tarefas recusaram outro workspace, workspace trocado, Project e tarefa alheios, convidado, conta externa e membro removido. Nenhuma linha foi gravada.

## Regressão

`tests/postgres-concurrency.test.ts` roda somente com `TALKBYTE_PG_PSQL` apontando para base descartável e recusa base com contas fora de `@concurrency.test`. Remover o `FOR SHARE` de `projects.ts`, `threads.ts` ou `messages.ts` fez os testes das duas ordens falharem. [Reprodução](POSTGRES_COMPATIBILITY.md).

## Risco residual

- Em `REPEATABLE READ` ou `SERIALIZABLE`, a mesma disputa termina com erro `40001` em vez de recusa. Nada é gravado, mas a rota responderia 500. Um adaptador convencional deve usar `READ COMMITTED` nessas transações ou tratar `40001` como recusa.
- Mensagens de canal não conferem a sessão dentro da transação. Logout concorrente segue a validação anterior do servidor.
- Os IDs de `message` podem confirmar fora de ordem entre conexões. Uma transação aberta com o ID 42 e outra confirmada com o 43 fazem o cursor SSE de `live.ts` avançar para 43 e nunca entregar o 42. Threads e mensagens diretas já serializam pela linha raiz; canais não. Não corrigido aqui por estar fora da revogação.
- Pool, adaptador de produção, carga e restauração com dados reais continuam sem teste.

## CRITICAL-10 · Ordem de commit e retomada SSE de canal

Em `70923be`, a sequência de `message` distribuía IDs antes do commit. No ensaio inicial, a conexão A manteve o ID 3 aberto, B confirmou 4 e `openStream` entregou 4. Após A confirmar, retomar de 4 não entregou 3. A releitura do cursor original encontrou ambos. O teste de espera também falhou na base porque B não bloqueou.

Em `6b185c2`, `sendChannelMessage` preserva a ordem de travas dentro de uma transação. Primeiro adquire `FOR SHARE` em `membership`, depois verifica workspace, conta e papel e adquire `FOR UPDATE OF channel` no canal autorizado. Só então o INSERT reserva o ID. A próxima escrita no mesmo canal aguarda o fim da transação anterior. Isso pode aumentar a espera em canais movimentados. IDs podem ter lacunas e não há garantia de ordem global. Escritas diretas que ignorem o protocolo continuam inseguras. A correção não recupera eventos que um cursor antigo já ultrapassou.

### Reprodução

Siga [o procedimento com psql](POSTGRES_COMPATIBILITY.md) em PostgreSQL descartável. Configure `TALKBYTE_PG_PSQL` para o comando psql do contêiner sem rede, com TCP desativado. Execute duas vezes, com base nova em cada rodada.

```sh
node --experimental-transform-types --test tests/postgres-concurrency.test.ts
```

O arquivo agora contém cinco testes. O controle negativo usa SQL direto em duas conexões reais para reproduzir a inversão. O teste protegido chama a função de produção nas duas conexões, suspende a primeira antes do commit e confirma a espera por `pg_blocking_pids`. Uma conexão observadora consulta o leitor real de SSE. Somente a saída HTTP é capturada em memória. Antes da liberação, nenhum ID novo fica visível. Após os commits, o cursor inicial entrega os dois IDs na ordem, o intermediário entrega apenas o segundo e o final não repete nenhum.

### CRITICAL-10 — rollback e independência por canal

Dois ensaios em PostgreSQL 17.6 descartável sem rede, com dados sintéticos, dois escritores e observador independentes. Em ambos, 7/7 em `tests/postgres-concurrency.test.ts`.

- Mesmo canal — o observador confirmou o bloqueio do segundo escritor. Uma exceção antes do commit reverteu o ID 19. A linha ficou ausente, o segundo escritor confirmou 20 e a leitura SSE entregou somente 20, sem repetição ao retomar.
- Canais distintos — para o mesmo membro e workspace, B confirmou 24 enquanto A ainda mantinha aberta a escrita de ID menor. Somente B estava visível. Após o commit de A, seu cursor entregou a mensagem e o de B não repetiu eventos.

Os IDs ilustram estas execuções. Os testes comparam IDs gerados dinamicamente e capturam a saída SSE em memória. Não medem carga, transporte HTTP ou pool de produção. Lint, typecheck e build passaram. A suíte padrão passou com 47 testes e pulou os sete executados separadamente.

## Situação conferida em 14/12/2026

**Corrigidos** na `main`: 40001 tratado como recusa (`apps/web/src/access-lock.ts`, `69c4624`), sessão conferida na gravação de canal (`messages.ts`, `0aaa3df`), ordem de IDs no SSE (`6b185c2`), corrida de revogação (`9db2898`), CRITICAL-09 (`b02d1fe`), CRITICAL-13 (`ed2b086`) e CRITICAL-01 (`d314113`). **Abertos**: restauração de backup e carga representativa no PostgreSQL (parcial) e ensaio real do Ollama (depende do dono). Fila em [HANDOFF](../HANDOFF.md#próximas-correções-auditoria-14122026).
