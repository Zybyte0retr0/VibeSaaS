# A4 · Avisos de limite e notificações

[Etapa 5, seções 4.2 e 4.3](MASTER_PLAN.md). **Avisos das IAs** é uma sala privada por conta, somente leitura, compartilhada pelas IAs do dono. Fica fixa acima dos [chats individuais](AGENT_CHATS_PLAN.md). Medidores e avisos são persistentes. As rotas e estruturas abaixo são propostas para depois da A3.

## 1. Dados e origem dos avisos

**Migração aditiva 1015** implementada para PGlite e PostgreSQL. O primeiro commit prepara somente o esquema. Desde a etapa 2, o Bridge v3 envia apenas conexão, ciclo, sequência, estado e horários. A lista de fontes confiáveis começa vazia e os testes injetam uma fonte sintética. Nenhuma cota real foi validada. Não alterar a 1014 nem reconstruir eventos passados a partir de conversas. Começar com estado desconhecido.

| Estrutura | Campos e garantias |
| --- | --- |
| `limit_meter` | Um medidor por conexão e modelo. Guardar ciclo, último estado confirmado, ordem e instante da observação oficial, horário de reset e pedido opcional de lembrete para aquele ciclo. |
| `limit_notice` | ID, dono, conexão, modelo, ciclo, tipo, criação e leitura opcional. Garantir o par conexão/dono por chave estrangeira e unicidade por conexão, modelo, ciclo e tipo. Indexar a ordem de leitura por dono, data e ID e os não lidos. |
| `notification_pref` | Uma linha por conta. Limites, resposta concluída e menções ligados por padrão, feeds desligados. A preferência não concede permissão no aparelho. A4 produz somente avisos de limite. |
| `push_subscription` | ID, conta, instalação e família da sessão, hash único do destino ativo, endereço e material da assinatura cifrados, criação e revogação. Nunca transferir uma inscrição entre contas. |
| `notification_delivery` | Fila persistente de push. Uma linha por aviso e inscrição da mesma conta, com estado, tentativas, próxima tentativa e prazo de reserva do envio. Sem cópia do texto. |

**Confirmação.** Usar o canal autenticado do Bridge. Derivar dono e modelo da conexão autorizada. Aceitar só sinais estruturados de fonte oficial suportada, com ordem verificável. Serializar por medidor. Só a transição de limite atingido para disponibilidade confirmada encerra o ciclo de bloqueio e cria um aviso. Um primeiro sinal disponível, estado desconhecido, evento atrasado, ciclo antigo, relógio ou texto gerado pela IA nunca confirmam retorno. Sem fonte confiável, mostrar “Desconhecido”.

Ao confirmar, atualizar o medidor e inserir o aviso na mesma transação. Quando o envio por push estiver habilitado, incluir as entregas elegíveis nessa transação, inclusive na criação de um lembrete vencido. Notificar após o commit. A unicidade no banco protege contra repetições e concorrência. A entrega externa pode se repetir após falha de rede. Usar o mesmo identificador opaco para agrupar repetições no aparelho.

**Estimativa.** Apenas por solicitação do dono e com horário de reset informado pela ferramenta. Revalidar o ciclo ao vencer, inclusive após reinício. Cancelar se houver confirmação, revogação ou ciclo novo. Um lembrete “Estimado” nunca altera o medidor nem substitui o aviso “Confirmado” posterior.

## 2. Rotas e telas

Em `apps/web/src/server.ts`, conferir as rotas existentes antes de criar outras. Exigir sessão válida, escopo da conta e proteção contra CSRF nas escritas. Derivar a conta da sessão. Recusar IDs alheios sem revelar sua existência. O navegador não pode publicar confirmações.

| Rota proposta | Comportamento |
| --- | --- |
| `GET /api/limit-notices` | Paginar por data e ID, informar não lidos e atualizar a sala ao reabrir. Exibir “Limite do Codex voltou · PC de casa · 14:05” apenas dentro do app e com confirmação. |
| `POST /api/limit-notices/read` | Marcar só os IDs exibidos, de forma idempotente. Um aviso concorrente continua não lido. |
| `PUT /api/limit-reminders` | Ativar ou cancelar um lembrete para conexão, modelo e ciclo próprios. Usar o horário da fonte. |
| `GET /api/notification-preferences` e `PUT` na mesma rota | Ler e salvar os quatro interruptores em **Configurações → Notificações**. |
| `POST /api/push-subscriptions` e `DELETE /api/push-subscriptions/{id}` | Inscrever ou remover este aparelho. Do par VAPID, expor ao cliente somente a chave pública. |

## 3. Privacidade e entrega

- Pedir permissão só ao clicar em **Ativar notificações neste aparelho**. Se negada, manter a sala e o contador. Escolher um canal por instalação para evitar alertas simultâneos do navegador, Electron e PWA.
- Em todos os canais externos usar texto fixo, como “Há um novo aviso das IAs”. Nunca incluir conversa, prompt, resposta, modelo, nome do computador, conta ou credenciais. Ao clicar, abrir apenas a sala após validar a sessão. Não guardar conteúdo privado no service worker.
- Gerar o par VAPID localmente na instalação do servidor e reutilizá-lo após reiniciar. Manter as chaves fora do Git, dos pacotes, da CI e dos logs. Guardar a chave privada no cofre local ou arquivo de acesso restrito. Usar proteção separada para as inscrições. Sem configuração segura, desativar só o push.
- Aceitar apenas destinos HTTPS de serviços de push autorizados. Rejeitar redirecionamentos e endereços internos, inclusive após resolução DNS. Limitar tamanho, frequência e tempo de envio. Revalidar consentimento, conta, sessão e inscrição antes de cada tentativa. Cancelar pendências ao sair, revogar ou trocar de conta.
- Desativar inscrições com resposta 404 ou 410. Para falhas transitórias, respeitar o prazo do serviço e limitar as tentativas. Recuperar reservas vencidas após queda. Remover material revogado e descartar entregas expiradas.

## 4. Oito commits pequenos

Cada commit deve funcionar sem o seguinte. Preservar o caminho atual até o substituto passar nos testes. Usar só sinais e transportes sintéticos, PGlite e PostgreSQL descartável. Incluir os testes da linha, lint, tipos, build, Semgrep e Gitleaks antes de avançar.

| Commit | Arquivos e escopo | Teste e critério de pronto |
| --- | --- | --- |
| 1 · Esquema concluído | `apps/web/src/limit-notices-migration.ts` registrada em `migration-plan.ts`. Reproduzir nos dois bancos com `node --experimental-transform-types --test --test-name-pattern=1015 tests/checkpoint-migrations.test.ts` e `bash scripts/test-postgres-pool.sh`. | Em `tests/checkpoint-migrations.test.ts`, migrar da 1014, reabrir e conferir chats, tentativas e preferências preservados. Recusar associação entre donos distintos. |
| 2 · Confirmações concluídas | Em `agent-notices.ts`, substituir o medidor volátil e validar a origem no ingresso do Bridge. | Em `tests/agent-notices.test.ts`, repetir sinais em duas conexões ao banco, atrasar e reiniciar. Exigir um confirmado por retorno e zero para desconhecido, sinal sem autorização ou ciclo velho. |
| 3 · Sala concluída | Em `server.ts`, `views.ts`, `apps/web/public/limits.js` e `style.css`, ligar lista, contador e leitura. | Em `tests/workspace.test.ts` e navegador a 390 px, conferir paginação, duas abas, leitura concorrente e outra conta no mesmo workspace. Nenhuma mensagem da A3 ou caixa de envio na sala. |
| 4 · Lembretes concluídos | Em `agent-notices.ts`, `server.ts` e `limits.js`, agendar, cancelar e recuperar lembretes. | Em `tests/agent-notices.test.ts`, disputar vencimento e confirmação com relógio controlado. Conferir os dois rótulos em `tests/browser/limit_notices.py`. No máximo um estimado por ciclo, sempre rotulado, sem suprimir o confirmado. |
| 5 · Preferências e navegador | Em `notifications.ts`, `server.ts`, `views.ts` e `limits.js`, salvar preferências e adaptar a permissão existente. | Em `tests/notifications.test.ts` e navegador, negar, conceder, desativar e trocar de conta. Nenhum pedido automático ou alerta com texto privado. |
| 6 · Desktop | Em `scripts/desktop/main.mjs`, aceitar apenas eventos da janela confiável e montar localmente o alerta nativo com app aberto ou na bandeja. | Simular duas janelas, origem indevida e app fechado. Um alerta por aviso no app ativo, nenhum em origem inválida ou processo encerrado. |
| 7 · Inscrição Web Push | Em `scripts/setup/private-setup.mjs`, `web-push.ts`, `server.ts` e `apps/web/public/pwa-client.js`, configurar e revogar inscrições. | Em `tests/web-push.test.ts`, simular configuração ausente, reinscrição, destino interno, logout e outro dono. Bloquear envio indevido e manter a sala funcional. |
| 8 · Entrega Web Push | Em `notifications.ts`, `web-push.ts` e no service worker da PWA, consumir a fila e abrir a sala com autenticação. | Simular queda após envio, reentrega, 410, 429 e revogação durante a espera. Procurar um marcador fictício da A3 na notificação e no cache. Exigir ausência do marcador, descarte de inscrição inválida e ausência de envio após revogação. |

## 5. Aceite do dono

- [ ] Conforme a [lista do dono](OWNER_CHECKLIST.md), decidir D2 antes do teste entre redes. Validar HTTPS e autorizar o serviço de push sem custo adicional. Gerar as chaves no servidor privado.
- [ ] Confirmar se as ferramentas reais oferecem um sinal oficial de retorno. Login ou geração bem-sucedida não provam acesso ao estado da cota.
- [ ] Conferir o alerta nativo no desktop e, com a página fechada, na PWA instalada em celular físico. No iPhone, adicionar a PWA à tela inicial. Testar também permissão negada, logout e abertura da conta correta.

**Pronto quando** o aviso confirmado sobreviver ao reinício sem duplicação, só o dono puder lê-lo e os alertas consentidos chegarem sem texto privado. Registrar separadamente os testes sintéticos e os ensaios reais pendentes. D1 continua sendo decisão do dono para integração na `main`.
