# A1 · Gateway de IAs pelo Bridge

Plano da [Etapa 2 e do contrato da seção 3.1](MASTER_PLAN.md). Manter o v2 exclusivo do Ollama e negociar o v3 por conexão. Hoje o Claude só decodifica eventos e o Codex só negocia a inicialização. Ambos ficam indisponíveis para texto até validar a execução local.

## 1. Contrato e autorização

- Em `apps/bridge/adapters/contract.mjs`, definir identidade, tipo e versão do contrato. Registrar apenas fábricas confiáveis em `registry.mjs`. Cada adaptador implementa `detect`, `capabilities` e `start`. Opcionais incluem `authStatus`, `models`, `cancel` e `readLimit`.
- O Bridge anuncia por conexão e modelo apenas capacidades verificadas naquela máquina. O servidor cruza o anúncio vigente com a lista permitida da versão. Exigir `chat.text` para `agent.text.generate`. Tratar `auth.status`, `models.list`, `session.resume`, `approval.relay`, `cancel`, `cancel.confirm` e `limit.read` separadamente. Manter `bridge.probe` isolado em `remote-sessions.ts`, sem concessão de texto.
- Em `agent-sessions.ts`, indexar anúncios por conexão em vez de só por dispositivo. Na criação, retirada, emissão e consumo, conferir dono, workspace, dispositivo autenticado, conexão ativa, adaptador, operação, modelo e login quando exigido. Anúncio vencido (10 s), versão incompatível ou capacidade ausente impedem o despacho mesmo com requisição manual.
- Eventos v3 têm `seq` consecutivo por sessão, inclusive `text`, `approval` (id, escopo e resumo), `status` e `error` (código sanitizado). Recusar duplicatas, lacunas e eventos após estado terminal. Limitar texto a 4 KiB por evento, 512 quadros e 64 KiB por sessão. Manter conteúdo privado só em memória.

## 2. Migração 1010 do plano · PGlite e PostgreSQL

**Conflito de numeração.** O PR #49 já usa 1010 e 1011 para temas. Antes de implementar, reservar a próxima versão livre na pilha integrada e alinhar o plano mestre. Nunca reaproveitar uma versão aplicada.

1. Em transação, criar `agent_connection` com UUID, `owner_id`, `device_id`, `adapter_id`, `instance_label`, `contract_version`, `capabilities` JSONB, `auth_state`, `last_seen_at` e `revoked_at`. Validar vínculos com dono e dispositivo. Exigir unicidade de (dispositivo, adaptador, instância).
2. A tentativa chamada `agent_attempt` no plano corresponde ao fluxo de `agent_job` no servidor. Confirmar o esquema antes da alteração. Adicionar à tentativa existente a FK `connection_id`, opcional para legado e obrigatória no v3. Permitir adaptadores registrados e limitar concorrência por conexão, preservando a regra v2. Manter eventos, IDs e concessões da 1005. Não inventar anúncios para o histórico.
3. Conferir contagens e vínculos antes do commit. Em divergência, reverter a transação. Validar instalação, atualização e reabertura nos dois bancos.

## 3. Execução e interrupção

1. Em `remote-agent.mjs`, exibir destino, modelo e operação ao operador local. Só após aprovação explícita emitir a concessão vinculada à sessão e ao escopo acima, válida por até 5 s. Consumir uma vez, atomicamente. Revalidar após o despacho e imediatamente antes do envio, preservando a checagem de origem do Ollama.
2. Em `claude-code.mjs`, usar o SDK oficial e validar sessão e UUID dos eventos. Em `codex.mjs`, usar App Server via stdio, negociar `initialize`/`initialized` e correlacionar sessão e turno pelo esquema compatível. Preservar sandbox e permissões nativas. Em A1 permitir só texto, sem comandos, ferramentas ou acesso a projetos.
3. Cancelar antes do envio impede a chamada. Durante o fluxo, registrar solicitação, abortar o transporte e pedir interrupção se suportada. Só confirmar com evidência do provedor. Revogar invalida concessões, bloqueia novos eventos, limpa texto e encerra SSE. Monitorar a cada 250 ms e interromper localmente se perder contato. Uma chamada já iniciada pode continuar no provedor. Nunca repetir após falha ou reinício.

## 4. Integrações

Para o dono, agrupar por computador e mostrar instância, versão, login (ok, ausente ou desconhecido), modelos e capacidades. Desabilitar opções sem verificação e explicar o motivo. **Conectar** registra a instância, **Diagnosticar** usa a sonda isolada, **Desconectar** suspende a disponibilidade e **Revogar** exige confirmação e bloqueia o retorno automático.

## 5. Verificação prevista

- Usar somente adaptadores sintéticos na automação. Simular anúncio falso ou vencido, troca de conta, modelo ou conexão, recusa local, expiração e consumo concorrente. Esperar zero chamadas inválidas e uma única chamada válida. Exercitar dois adaptadores simultâneos no mesmo computador sem cruzar saídas.
- Cobrir limites e ordem de eventos, revogação em streaming, cancelamento sem confirmação, perda de rede e reinício sem repetição. Verificar que adicionar um adaptador sintético não exige editar os demais.
- **Somente no computador do dono**, seguir o roteiro a incorporar em `docs/BRIDGE_LOCAL_TESTING.md`. Para cada CLI (`claude` e `codex`), conferir versão e login local, negar um pedido, aprovar um texto fictício e cancelar outro durante a resposta. Registrar só versão e resultado sanitizado. A aceitação real depende da resposta de ambos e do estado correto do cancelamento.

## 6. Quatro commits incrementais

1. Contrato e registro com adaptador sintético e Ollama compatível com v2.
2. Migração aditiva, anúncios e autorização v3 em `agent-connections.ts`, com v2 ainda funcional.
3. Bridge v3 e adaptadores Claude e Codex, habilitados individualmente conforme a verificação local.
4. Integrações, estados de erro e roteiros de validação. Cada commit inclui a cobertura sintética da entrega e funciona sem os seguintes.
