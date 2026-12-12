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
