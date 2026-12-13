# A3 · Chat individual por IA

Plano da [Etapa 4 e seção 4.1](MASTER_PLAN.md), sobre o [gateway A1](GATEWAY_PLAN.md) e o [vínculo A2](DEVICE_LINK_PLAN.md). Cada conexão v3 tem um chat privado do dono. A mesma IA em dois computadores aparece em dois chats. A sala de avisos de limites nunca recebe mensagens dessas conversas.

## 1. Dados e privacidade

A **migração 1014** já foi implementada na parte 1 para PGlite e PostgreSQL. A pilha usa 1009–1011 para temas, 1012 para conexões e 1013 para vínculos. Preservar tentativas antigas e o fluxo v2.

- `agent_chat` guarda ID, dono, conexão, criação, `keep_history` desligado por padrão e `retention_days` de 7, 30 ou 90 dias quando ativo. Exigir unicidade por dono e conexão. Em `agent-chats.ts`, obter o workspace e o computador da conexão autorizada. Vincular cada nova tentativa v3 ao chat correspondente.
- `agent_chat_message` guarda ID, chat, tentativa, papel, texto, criação e vencimento. Uma mensagem por chat, tentativa e papel (dono ou IA). Gravar o envio e a resposta final uma vez, sem persistir fragmentos. A limpeza de `agent_job` após sete dias não deve apagar mensagens de 30 ou 90 dias.
- Com o **histórico desligado**, manter o texto apenas em memória. Nunca enviar conteúdo à auditoria, aos logs ou ao cache da PWA. Ativar vale só para novas tentativas. Revalidar a mesma autorização de histórico na gravação. Ao desligar, confirmar a exclusão do histórico daquele chat e bloquear gravações tardias, mesmo se religado. Ocultar mensagens vencidas na leitura e removê-las diariamente por índice de vencimento.

## 2. Streaming e reconexão

**Arquivos.** Em `apps/web/src/`, revisar as rotas em `server.ts`, a autorização em `agent-chats.ts` e `device-link.ts` e os eventos em `agent-sessions.ts`. Aplicar o cursor no cliente em `apps/web/public/agent.js`.

1. Em `agent-sessions.ts`, conferir sessão, dono, workspace, conexão, chat e tentativa antes de ler, enviar, parar ou aprovar. No celular, exigir também o vínculo ativo da família da sessão. Revalidar a cada lote SSE e reconexão.
2. Usar `agent_job_event.sequence` como ID do SSE por tentativa. Manter `provider_seq` separado. Em `agent.js`, fechar o fluxo anterior ao trocar de chat e descartar callbacks antigos. Ignorar duplicatas, aplicar só a próxima sequência e retomar lacunas desde o último evento aplicado. Ao reconectar, validar `Last-Event-ID` e enviar apenas eventos posteriores da mesma tentativa. Atualizar a resposta existente ao concluir.
3. Numa queda breve, manter uma janela limitada de retomada em memória. Ao fechar o chat, limpar a tela e descartar o texto volátil. Se faltar o aviso de fechamento, expirar a janela. Revogação corta o fluxo imediatamente. Se o texto expirou ou o servidor reiniciou, informar indisponibilidade sem repetir a geração.

**Testes.** Em `tests/workspace.test.ts` e `tests/device-link.test.ts`, intercalar duas IAs e repetir com a mesma IA em dois computadores. Cortar o SSE no meio, injetar duplicata e lacuna e reconectar com cursor válido, inválido e adiantado. Tentar listar, ler, assinar, parar e aprovar com outra conta do mesmo workspace, em outro workspace e após revogar o vínculo com o fluxo aberto. Simular expiração e reinício.

**Pronto quando** cada resposta aparecer completa uma única vez no chat certo após uma queda breve, com uma só execução por tentativa. Nenhum texto deve chegar aos avisos ou a outro usuário. A revogação interrompe a entrega e impede reconexão. Sem texto em memória, o cliente informa indisponibilidade e não reenvia o pedido.

## 3. Interface no desktop e no celular

**Arquivos.** Em `apps/web/src/views.ts` e `apps/web/public/style.css`, criar a lateral **IAs** com computador, modelo e estado verificado. Em `apps/web/public/agent.js`, mostrar mensagens, resposta em curso e **Parar**. Preservar a aprovação local e só oferecer **Permitir / Recusar** com `approval.relay` verificado, conforme `apps/web/src/agent-approvals.ts`. Deixar o controle de histórico para a parte 4.

**Testes.** Criar `tests/browser/agent_chats.py` e repetir `tests/browser/device_link.py`. Usar desktop e Chromium emulado a 390 px. Alternar entre dois chats enquanto ambos respondem, navegar por teclado, parar apenas um deles e disputar a mesma aprovação nas duas telas. Repetir sem capacidade de aprovação remota.

**Pronto quando** a troca de chat não exibir fragmentos da conversa anterior, a parada afetar só a tentativa escolhida e cada aprovação aceitar uma única decisão. Distinguir na tela pedido de parada, transporte interrompido e confirmação do provedor. Os controles devem ficar acessíveis sem rolagem horizontal.

## 4. Histórico opcional e retenção

**Arquivos.** Em `apps/web/src/agent-chats.ts`, implementar leitura autorizada, exclusão e limpeza por vencimento. Em `agent-sessions.ts`, vincular a tentativa à versão do consentimento e revalidá-la na transação de gravação. Em `server.ts`, ligar as rotas e a limpeza diária. Em `views.ts` e `apps/web/public/agent.js`, oferecer **Guardar histórico deste chat**, prazo de 7, 30 ou 90 dias e confirmação da exclusão ao desligar.

**Testes.** Criar `tests/agent-chats.test.ts` para PGlite e PostgreSQL descartável. Rastrear texto sintético no banco, auditoria e logs. Conferir o cache da PWA no teste de navegador. Ativar durante uma tentativa, desligar e religar durante outra, repetir o evento final e tentar ler com outra conta. Simular os três vencimentos, a limpeza da auditoria aos sete dias e duas execuções da limpeza diária.

**Pronto quando** o modo padrão não persistir texto e a ativação só valer para novas tentativas. Com consentimento válido, guardar uma mensagem por papel e tentativa, sem fragmentos. Desligar apaga apenas aquele histórico e impede gravações tardias mesmo após reativação. Mensagens ainda válidas sobrevivem à limpeza da auditoria. As vencidas somem da leitura imediatamente e do banco na limpeza diária.

## 5. Quatro commits incrementais

Usar somente adaptadores sintéticos e dados fictícios. Em cada parte, rodar os testes indicados, lint, tipos, build e Semgrep. Registrar os resultados antes de avançar.

- [x] **1. Dados** (`fdb4a48`). A migração 1014 criou um chat por conexão v3 existente. Novos anúncios criam ou reutilizam o chat do dono. Novas tentativas v3 recebem o ID do chat na transação autorizada. Tentativas antigas e v2 continuam sem vínculo obrigatório. A tela permanece igual e o histórico está desligado. A tabela de mensagens existe, sem gravação de texto pelo aplicativo.
- [ ] **2. Próximo passo — streaming.** Isolar o SSE por chat e tentativa, retomar pelo último evento aplicado e testar duplicatas, lacunas e revogação durante a transmissão. Manter o texto em memória.
- [ ] **3. Interface.** Lateral e conversa no desktop e no celular, com aprovações e parada.
- [ ] **4. Histórico opcional.** Consentimento por chat, gravação, exclusão e retenção de 7, 30 ou 90 dias.

Na etapa 1 passaram 14 testes direcionados, incluindo a atualização de 1013 para 1014 no PGlite com a mesma IA em dois computadores. O cenário de gateway com duas conexões e reabertura do banco passou também no PostgreSQL 17.6 descartável. Cada etapa seguinte exige testes próprios e deve funcionar isoladamente.
