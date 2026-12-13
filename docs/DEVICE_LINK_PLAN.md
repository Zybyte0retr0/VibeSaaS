# A2 · Vínculo desktop–celular e controle remoto

Escopo da [Etapa 3, seções 2 e 3.3](MASTER_PLAN.md), sobre o [gateway A1](GATEWAY_PLAN.md). Em rede local, a PWA e o Bridge usam o mesmo servidor web de teste por HTTPS confiável. Electron continua em loopback e o Bridge só inicia conexões de saída. **D2 fica com o dono**. O teste entre redes depende dessa escolha.

## 1. Migração 1013 · PGlite e PostgreSQL

O #49 usa 1009–1011 para temas e o #51 usa 1012 para o gateway. Registrar 1013 em `migration-plan.ts` em transação aditiva, preservando o pareamento `device_pairing` e o diagnóstico `remote_session`.

| Registro | Dados e garantias |
| --- | --- |
| `device_link_code` | Hash único de código aleatório, dono, workspace, computador, vencimento em 5 minutos e instante de consumo. |
| `device_link` | UUID, mesmo escopo, família opaca da sessão móvel atribuída pelo servidor, prazo de confirmação, aprovação, último uso e revogação. Um vínculo não revogado por computador e família. |
| `approval_request` | UUID, tentativa (`agent_job.id`), identificador do pedido no provedor, tipo, resumo sanitizado, escopo imutável, criação, prazo, decisão, instante e origem (desktop ou vínculo). Unicidade por tentativa e pedido do provedor. |

Adicionar `agent_job.device_link_id` por chave estrangeira, obrigatório no fluxo móvel e nulo no histórico. Garantir que vínculo, tentativa e conexão pertençam ao mesmo dono, workspace e computador. Manter texto privado em memória.

## 2. Vínculo e corte de acesso

1. **Dispositivos → Vincular celular** solicita o código pelo Bridge autenticado. Exibir uma vez como texto e QR gerado localmente com origem HTTPS e código no fragmento. Sem credenciais. A PWA limpa o fragmento antes de navegar e envia o código por POST, sem logs ou cache.
2. Exigir mesma conta proprietária e workspace. Limitar tentativas. Consumir o código válido e criar o vínculo pendente atomicamente. Só o computador de origem pode responder **Permitir este celular?** pelo Bridge. Recusa ou prazo vencido invalida o pedido. Sem o sim, nenhum controle.
3. Em `device-link.ts` e `agent-sessions.ts`, validar sessão, papel, família, vínculo e conexão na criação, retirada, concessão, despacho e eventos. Impedir que a sessão móvel contorne o vínculo omitindo seu ID nas rotas A1. Preservar aprovação local e concessão de uso único de até 5 s.
4. Revogar por qualquer ponta, ou ao perder o acesso, invalida pedidos, concessões e tentativas daquele vínculo na mesma transação. Revogar o computador abrange todos os seus vínculos. Após o commit, notificar as instâncias via `workspace-events.ts`, chamar `agents.forgetSessions`, fechar imediatamente os SSE indexados pelo vínculo e interromper o Bridge. Revalidar antes de cada lote e reconexão, mesmo com cursor antigo. Uma inferência já enviada pode continuar no provedor.

## 3. Uma decisão por pedido

Somente adaptadores com `approval.relay` verificado podem emitir pedidos de permissão. A1 continua limitado a texto. O cartão nunca substitui o sim local inicial. Em `READ COMMITTED`, travar sessão, associação e recursos na mesma ordem usada na revogação. Conferir tentativa ativa, vínculo, escopo e prazo após a espera. Aceitar a primeira decisão pendente por atualização condicional. A segunda recebe conflito e o resultado vigente. Entregar uma única vez ao Bridge, descartar pedidos expirados e nunca repetir uma ação de resultado incerto.

## 4. Telas

- **Desktop** · Código, QR, contagem regressiva, identificação do celular, confirmação, vínculos ativos e revogação.
- **Celular** · Em **Meus computadores**, escolher computador e IA disponíveis. Projetos só por seleção previamente autorizada no desktop. Mostrar chat por SSE, **Permitir / Recusar** também no desktop e estados de parada solicitada, recebida pelo Bridge, confirmada ou incerta. Offline, bloquear ações sem enfileirar. Manter apenas a tela pública de contingência no cache da PWA.

## 5. Aceite local previsto

Usar dados e adaptadores sintéticos, PGlite e PostgreSQL descartável com duas conexões. Verificar atualização e reabertura, código vencido, repetido, simultâneo ou de outra conta, vínculo pendente e isolamento entre workspaces. Disputar decisões opostas e exigir uma única entrega. Tentar reutilizar em outra tentativa. Revogar durante aprovação e streaming, verificar corte em duas instâncias, recusa de eventos tardios e preservação de outro vínculo.

Em navegador móvel emulado a **390 px**, percorrer código e QR, confirmação no desktop, envio, aprovação, resposta, cancelamento e computador offline. Exigir controles acessíveis sem rolagem horizontal e nenhuma repetição ao reconectar.

## 6. Quatro commits independentes

1. Migração 1013 e testes de preservação, sem alterar o fluxo A1.
2. Vínculo completo nas duas telas, com confirmação e revogação, ainda sem execução móvel.
3. Chat móvel de texto, cancelamento e corte dos streams, mantendo a aprovação local.
4. Cartões de permissão condicionados à capacidade, disputa de decisões e roteiro de 390 px. Sem suporte do adaptador, manter o chat somente texto.
