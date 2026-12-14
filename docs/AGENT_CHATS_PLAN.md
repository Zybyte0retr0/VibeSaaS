# A3 · Chat individual por IA

Plano da [Etapa 4 e seção 4.1](MASTER_PLAN.md), sobre o [gateway A1](GATEWAY_PLAN.md) e o [vínculo A2](DEVICE_LINK_PLAN.md). Cada conexão v3 tem um chat privado do dono. A mesma IA em dois computadores aparece em dois chats. A sala de avisos de limites nunca recebe mensagens dessas conversas.

## 1. Dados e privacidade

A **migração 1014** já foi implementada na parte 1 para PGlite e PostgreSQL. A pilha usa 1009–1011 para temas, 1012 para conexões e 1013 para vínculos. Preservar tentativas antigas e o fluxo v2.

- `agent_chat` guarda ID, dono, conexão, criação, `keep_history` desligado por padrão e `retention_days` de 7, 30 ou 90 dias quando ativo. Unicidade por dono e conexão. Em `agent-chats.ts`, obter o workspace e o computador da conexão autorizada. Vincular cada nova tentativa v3 ao chat correspondente.
- `agent_chat_message` guarda ID, chat, tentativa, papel, texto, criação e vencimento. Uma mensagem por chat, tentativa e papel (dono ou IA). Gravar o envio e a resposta final uma vez, sem persistir fragmentos. A limpeza de `agent_job` após sete dias não deve apagar mensagens de 30 ou 90 dias.
- Com o **histórico desligado**, manter o texto apenas em memória. Nunca enviar conteúdo à auditoria, aos logs ou ao cache da PWA. Ativar vale só para novas tentativas. Revalidar a mesma autorização de histórico na gravação. Ao desligar, confirmar a exclusão do histórico daquele chat e bloquear gravações tardias, mesmo se religado. Ocultar mensagens vencidas na leitura e removê-las diariamente por índice de vencimento.

## 2. Streaming e reconexão

**Migrações.** As partes 2 e 3 reutilizam o fluxo de eventos e as aprovações da A2. A parte 4 usa a mensagem original da 1014 para verificar o consentimento por tentativa. Nenhuma das três requer nova migração. A próxima versão livre, 1015, fica prevista para a A4.

**Arquivos.** Em `apps/web/src/`, revisar as rotas em `server.ts`, a autorização em `agent-chats.ts` e `device-link.ts` e os eventos em `agent-sessions.ts`. Aplicar o cursor no cliente em `apps/web/public/agent.js`.

**2a · Autorização (implementada).** Primeiro, reproduzir em `tests/workspace.test.ts` a troca do ID da tentativa entre dois chats do mesmo dono. Exigir recusa sem entregar nenhum evento da outra tentativa. Conferir a associação inteira no servidor, derivando dono e workspace da sessão e computador da conexão. Reutilizar essa verificação nas operações v3 de leitura, envio, parada e aprovação, dentro da transação nas escritas. No celular exigir também o vínculo ativo da família da sessão. Revalidar antes de cada lote SSE e reconexão. Revogar deve fechar o fluxo inclusive quando ocioso. Preservar v2 e não atribuir tentativas antigas sem chat por aproximação.

**2b · Retomada no servidor.** Manter o fluxo atual até o cliente optar pela retomada. Vincular o cursor à tentativa e a `agent_job_event.sequence`, incluindo eventos de estado. Manter `provider_seq` separado. Validar `Last-Event-ID` ou o cursor explícito após autorizar. Recusar valores conflitantes, malformados, futuros ou de outra tentativa. Entregar em ordem somente os eventos posteriores ao cursor. Evitar lacuna entre recuperação e eventos ao vivo consultando sempre a partir da última sequência enviada, inclusive após assinar o fluxo.

Manter texto somente em memória, com prazo e limites de bytes por tentativa e no total. Uma queda breve permite retomada. Ao fechar o chat, descartar o texto volátil da visualização e invalidar sua retomada. Se o fechamento não chegar ao servidor, expirar a janela. Se faltar um trecho por expiração, reinício ou troca de processo, encerrar com indicação de texto indisponível. Nunca pular o trecho nem executar de novo para recuperá-lo.

**2c · Retomada no cliente.** Por tentativa, avançar o cursor só depois de aplicar o evento em ordem. Ignorar repetições. Em lacuna ou queda, fechar o fluxo e reabrir com o último cursor aplicado, pois o navegador pode ter recebido um evento ainda não exibido. Limitar as tentativas e parar diante de recusa, expiração ou estado final. Atualizar a mesma resposta ao concluir. Testar também queda entre o último fragmento e o encerramento.

**Testes.** Em `tests/workspace.test.ts` e `tests/device-link.test.ts`, intercalar duas IAs e repetir com a mesma IA em dois computadores. Cortar o SSE no meio, injetar duplicata e lacuna e reconectar com cursor válido, inválido e adiantado. Tentar listar, ler, assinar, parar e aprovar com outra conta do mesmo workspace, em outro workspace e após revogar o vínculo com o fluxo aberto. Simular expiração e reinício.

**Pronto quando** cada resposta aparecer completa uma única vez no chat certo após uma queda breve, com uma só execução por tentativa. Nenhum texto deve chegar aos avisos ou a outro usuário. A revogação interrompe a entrega e impede reconexão. Sem texto em memória, o cliente informa indisponibilidade e não reenvia o pedido.

## 3. Interface no desktop e no celular

**3a · Troca de chat.** Em `apps/web/src/views.ts` e `apps/web/public/style.css`, criar a lateral **IAs** com computador, modelo e estado verificado. Em `apps/web/public/agent.js`, invalidar a seleção anterior antes de fechar o SSE, cancelar requisições e temporizadores e limpar texto, rascunho e cartões. Descartar respostas tardias pela seleção, chat e tentativa, inclusive ao voltar de A para B e de B para A. Fazer o mesmo no logout e na troca de workspace. Trocar de tela não deve disparar **Parar**. Renderizar as respostas como texto.

**3b · Ações.** Vincular **Parar** à tentativa exibida. Preservar a aprovação local e só oferecer **Permitir / Recusar** com `approval.relay` verificado. Reutilizar em `apps/web/src/agent-approvals.ts` a transição atômica da A2 para o pedido pendente, autorizado e vigente. Só a decisão vencedora segue ao Bridge. Nos demais clientes, retirar o cartão e mostrar o estado já decidido. Uma resposta atrasada não pode decidir o pedido seguinte.

**Testes.** Criar `tests/browser/agent_chats.py` e repetir `tests/browser/device_link.py`. Usar desktop e Chromium emulado a 390 px. Alternar entre dois chats enquanto ambos respondem, navegar por teclado, parar apenas um deles e disputar a mesma aprovação nas duas telas. Injetar clique repetido, expiração e revogação. Conferir uma só entrega ao Bridge no caso válido e nenhuma após expirar ou revogar. Repetir sem capacidade de aprovação remota.

**Pronto quando** a troca de chat não exibir fragmentos da conversa anterior, a parada afetar só a tentativa escolhida e cada aprovação aceitar uma única decisão. Distinguir na tela pedido de parada, transporte interrompido e confirmação do provedor. Os controles devem ficar acessíveis sem rolagem horizontal.

## 4. Histórico opcional e retenção

**4a · Política e exclusão.** Em `apps/web/src/agent-chats.ts`, serializar alterações de preferência e gravações pela mesma linha de chat, respeitando a ordem de travas existente. Desligar e excluir as mensagens em uma só transação. Filtrar vencidas em toda leitura autorizada e limpar diariamente em lotes pelo índice de vencimento. Manter a opção desligada e sem controles visíveis.

**4b · Gravação por tentativa.** Em `agent-sessions.ts`, salvar o envio somente na transação que cria a tentativa se o dono já tiver ativado o histórico. Nunca recriar esse envio no encerramento ou na repetição de eventos. Na conclusão, sob a mesma trava, revalidar acesso, histórico ativo e existência do envio ainda válido daquele chat e tentativa. Gravar só a resposta final completa, uma vez, com o mesmo vencimento do envio. Uma falha pode deixar apenas o envio. Se o dono desligar e religar, a linha apagada continua ausente e a resposta tardia é descartada.

**4c · Controles.** Em `server.ts`, expor leitura e alteração autenticadas com proteção contra CSRF nas escritas. Em `views.ts` e `apps/web/public/agent.js`, oferecer **Guardar histórico deste chat**, prazo de 7, 30 ou 90 dias para novos envios e confirmação antes de excluir. Limpar a tela após a exclusão e ignorar leituras antigas ainda em trânsito.

**Testes.** Criar `tests/agent-chats.test.ts` para PGlite e PostgreSQL descartável. Com duas conexões PostgreSQL, confirmar nas duas ordens de commit que desligar e concluir simultaneamente deixam zero mensagens no chat desligado. Ativar durante uma tentativa, desligar e religar durante outra, repetir o evento final e tentar ler com outra conta. Simular os três vencimentos, a limpeza da auditoria aos sete dias e duas limpezas diárias. Usar texto sintético identificável para verificar sua ausência no banco por padrão e sempre na auditoria, nos logs e no cache da PWA.

**Pronto quando** o modo padrão não persistir texto e a ativação só valer para novas tentativas. Com consentimento válido, guardar uma mensagem por papel e tentativa, sem fragmentos. Desligar apaga apenas aquele histórico e impede gravações tardias mesmo após reativação. Mensagens ainda válidas sobrevivem à limpeza da auditoria. As vencidas somem da leitura imediatamente e do banco na limpeza diária.

## 5. Ordem de entrega

- [x] 2a · Autorização por tentativa e chat.
- [x] 2b · Retomada no servidor.
- [x] 2c · Retomada no cliente.
- [x] 3a · Lateral, navegação isolada e descarte do texto ao sair.
- [x] 3b · Aprovação única e parada da tentativa exibida.
- [x] 4a · Política, leitura autorizada e expurgo de mensagens vencidas.
- [x] 4b · Consentimento na criação e revalidação na conclusão.
- [x] 4c · Controles de prazo, leitura privada e exclusão confirmada.

Cada subparte é um commit funcional, com os testes correspondentes. Seguir 2a → 2b → 2c → 3a → 3b → 4a → 4b → 4c. Usar somente adaptadores sintéticos e dados fictícios. Rodar lint, tipos, build, Semgrep e Gitleaks. Registrar os resultados antes de avançar.

- [x] **1. Dados** (`fdb4a48`). A migração 1014 criou um chat por conexão v3 existente. Novos anúncios criam ou reutilizam o chat do dono. Novas tentativas v3 recebem o ID do chat na transação autorizada. Tentativas antigas e v2 continuam sem vínculo obrigatório. Na entrega 1 ainda não havia gravação de conteúdo. A parte 4 adicionou a opção por chat, desligada por padrão.
- [x] **2. Streaming.** Isolar o SSE por chat e tentativa, retomar pelo último evento aplicado e testar duplicatas, lacunas e revogação durante a transmissão. Manter o texto em memória.
- [x] **3. Interface.** Lateral e conversa no desktop e no celular, com aprovações e parada.
- [x] **4. Histórico opcional.** Consentimento por chat, gravação, exclusão e retenção de 7, 30 ou 90 dias.

Na etapa 1 passaram 14 testes direcionados, incluindo a atualização de 1013 para 1014 no PGlite com a mesma IA em dois computadores. O cenário de gateway com duas conexões e reabertura do banco passou também no PostgreSQL 17.6 descartável. Cada etapa seguinte exige testes próprios e deve funcionar isoladamente.
