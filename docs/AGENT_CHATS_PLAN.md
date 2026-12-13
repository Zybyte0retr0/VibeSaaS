# A3 · Chat individual por IA

Plano da [Etapa 4 e seção 4.1](MASTER_PLAN.md), sobre o [gateway A1](GATEWAY_PLAN.md) e o [vínculo A2](DEVICE_LINK_PLAN.md). Cada conexão v3 tem um chat privado do dono. A mesma IA em dois computadores aparece em dois chats. A sala de avisos de limites nunca recebe mensagens dessas conversas.

## 1. Dados e privacidade

Reservar a **migração 1014** em PGlite e PostgreSQL. A pilha usa 1009–1011 para temas, 1012 para conexões e 1013 para vínculos. Preservar tentativas antigas e o fluxo v2.

- `agent_chat` guarda ID, dono, conexão, criação, `keep_history` desligado por padrão e `retention_days` de 7, 30 ou 90 dias quando ativo. Exigir unicidade por dono e conexão. Em `agent-chats.ts`, obter o workspace e o computador da conexão autorizada. Vincular cada nova tentativa v3 ao chat correspondente.
- `agent_chat_message` guarda ID, chat, tentativa, papel, texto, criação e vencimento. Uma mensagem por chat, tentativa e papel (dono ou IA). Gravar o envio e a resposta final uma vez, sem persistir fragmentos. A limpeza de `agent_job` após sete dias não deve apagar mensagens de 30 ou 90 dias.
- Com o **histórico desligado**, manter o texto apenas em memória. Nunca enviar conteúdo à auditoria, aos logs ou ao cache da PWA. Ativar vale só para novas tentativas. Revalidar a mesma autorização de histórico na gravação. Ao desligar, confirmar a exclusão do histórico daquele chat e bloquear gravações tardias, mesmo se religado. Ocultar mensagens vencidas na leitura e removê-las diariamente por índice de vencimento.

## 2. Streaming e reconexão

1. Em `agent-sessions.ts`, conferir sessão, dono, workspace, conexão, chat e tentativa antes de ler, enviar, parar ou aprovar. No celular, exigir também o vínculo ativo da família da sessão. Revalidar a cada lote SSE e reconexão.
2. Usar `agent_job_event.sequence` como ID do SSE por tentativa. Manter `provider_seq` separado. Em `agent.js`, fechar o fluxo anterior ao trocar de chat e descartar callbacks antigos. Ignorar duplicatas, aplicar só a próxima sequência e retomar lacunas desde o último evento aplicado. Ao reconectar, validar `Last-Event-ID` e enviar apenas eventos posteriores da mesma tentativa. Atualizar a resposta existente ao concluir.
3. Numa queda breve, manter uma janela limitada de retomada em memória. Ao fechar o chat, limpar a tela e descartar o texto volátil. Se faltar o aviso de fechamento, expirar a janela. Revogação corta o fluxo imediatamente. Se o texto expirou ou o servidor reiniciou, informar indisponibilidade sem repetir a geração.

## 3. Tela

Em `views.ts` e `style.css`, criar a seção **IAs** na lateral com ícone, computador, modelo e estado verificado (online, ocupado, offline ou limite atingido). Exibir mensagens, resposta em andamento, estado da tentativa e **Parar**. Distinguir pedido de parada, transporte interrompido e confirmação do provedor. Preservar aprovação local e cartões **Permitir / Recusar** da A2 somente com `approval.relay` verificado. Oferecer **Guardar histórico deste chat** com prazo e explicação da exclusão.

## 4. Testes de aceite previstos

- Intercalar respostas de duas IAs e repetir com a mesma IA em dois computadores. Trocar de chat durante a resposta. Exigir texto completo uma única vez na sala correta e nenhum conteúdo nos avisos.
- Cortar o SSE no meio, reconectar com cursor, injetar duplicata e lacuna. Verificar fechamento, expiração, reinício e revogação com fluxo aberto.
- Tentar listar, ler, assinar SSE, parar e aprovar com outra conta do mesmo workspace, outro workspace ou vínculo revogado. Exigir recusa sem revelar conteúdo.
- Usar texto sintético identificável e comprovar sua ausência no banco por padrão. Testar ativação sem retroatividade, desligamento durante geração e vencimento em 7, 30 e 90 dias, inclusive após limpar a auditoria.

## 5. Quatro commits incrementais

- [x] **1. Dados** (`fdb4a48`). A migração 1014 criou um chat por conexão v3 existente. Novos anúncios criam ou reutilizam o chat do dono. Novas tentativas v3 recebem o ID do chat na transação autorizada. Tentativas antigas e v2 continuam sem vínculo obrigatório. A tela permanece igual e o histórico está desligado. A tabela de mensagens existe, sem gravação de texto pelo aplicativo.
- [ ] **2. Próximo passo — streaming.** Isolar o SSE por chat e tentativa, retomar pelo último evento aplicado e testar duplicatas, lacunas e revogação durante a transmissão. Manter o texto em memória.
- [ ] **3. Interface.** Lateral e conversa no desktop e no celular, com aprovações e parada.
- [ ] **4. Histórico opcional.** Consentimento por chat, gravação, exclusão e retenção de 7, 30 ou 90 dias.

Na etapa 1 passaram 14 testes direcionados, incluindo a atualização de 1013 para 1014 no PGlite com a mesma IA em dois computadores. O cenário de gateway com duas conexões e reabertura do banco passou também no PostgreSQL 17.6 descartável. Cada etapa seguinte exige testes próprios e deve funcionar isoladamente.
