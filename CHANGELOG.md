# Alterações

## Ainda sem versão · Ir para…, status, silenciar, salvos e não lida (migração 1082, `claude/ideias-slack-discord`)

- **O que muda para quem usa**: Ctrl+K (ou Cmd+K, ou o botão) pula para canais, pessoas, comunidades, salas e páginas. No Perfil há um status com emoji e prazo, visto na conversa direta, na lista de pessoas e no perfil. Canais e conversas podem ser silenciados por 1 h, até amanhã ou até reativar (menções continuam contando, salvo se você pedir). Em cada mensagem, "Mais" tem "Salvar" (lista em "Salvos") e "Marcar como não lida".
- **Técnico**: `goto.ts`, `status.ts`, `mutes.ts`, `saved.ts`, `markUnread` em `read-state.ts`; rotas `/goto.json`, `/profile/status`, `/mute`, `/saved`, `/messages/save` e `/messages/unread`; evento SSE `personal` para as outras abas. Sem dependência.

## Ainda sem versão · Foto de perfil, inclusive GIF (`claude/foto-perfil`)

- **O que muda para quem usa**: em Perfil dá para enviar, trocar e remover a foto (PNG, JPEG, WebP ou GIF; GIF até 3 MB), com prévia. Foto parada grande, como a de celular, é reduzida no próprio navegador antes do envio (sem JavaScript, até 1 MB). Ela aparece nas conversas, comunidades, Feed, perfis e barra lateral. Um GIF animado fica parado; só a ligação o anima enquanto a pessoa fala. A moderação que limpa um perfil também remove a foto.
- **Técnico**: migração 1080 (`account_photo` no banco), `GET /avatars/:id` e `/avatars/:id/animated` com acesso conferido, GIF reconstruído sem dependência (`gif-images.ts`). A exportação da conta inclui a foto. Restaurar backup não devolve foto removida.

## Ainda sem versão · Ligação de voz (`claude/ligacao-voz`)

- **O que muda para quem usa**: canais e conversas diretas ganham "Ligar". A ligação abre numa janela própria, com até 6 pessoas, mudo, escolha de microfone e saída e volume por pessoa. Quem fala ganha um anel e, se tiver foto animada, ela se mexe só enquanto fala. Em conversa direta aparece "Fulano está ligando". Quem está na ligação pode ver o seu IP; entre redes diferentes é preciso TURN.
- **Técnico**: WebRTC em malha, sinalização em memória por SSE, microfone liberado só na página da ligação, `TALKBYTE_ICE_SERVERS` opcional. Sem migração nem dependência. Contrato em [LIGACAO](docs/LIGACAO.md).

## Ainda sem versão · Ações de segurança ao mesmo tempo (`claude/impasse-sessoes`)

- **O que muda para quem usa**: "Não fui eu" apertado em dois aparelhos, ou recuperar a conta enquanto alguém entra e troca a senha, podia mostrar um erro e exigir nova tentativa. Agora uma ação espera a outra.
- **Técnico**: só no PostgreSQL. Quem trava todas as sessões de uma conta passa por `lockEverySession` (`access-lock.ts`), com trava consultiva por conta. Sem migração.

## Ainda sem versão · Backup automático e restauração (`claude/backup-automatico`)

- **O que muda para quem usa**: o TalkByte guarda uma cópia do banco por dia e outra antes de cada atualização, no próprio computador. No app, Configurações mostra as cópias, faz uma na hora e restaura (com confirmação); se o banco não abrir, o aviso oferece restaurar. A cópia não protege contra perda do disco.
- **Técnico**: `node scripts/backup.mjs list|create|verify|restore`; restauração preparada à parte, exclusões reaplicadas, sequências avançadas, acessos revogados, banco anterior guardado; ação `backup.restore` na trilha. Sem migração nem dependência. Contrato em [BACKUP](docs/BACKUP.md).

## Ainda sem versão · Ações das mensagens nas Comunidades (`claude/botoes-mensagem`)

- **O que muda para quem usa**: na sala e no fio, os botões deixam de ficar empilhados embaixo de cada mensagem. Com mouse ou teclado aparecem numa barra no canto; no toque, o "⋯" abre uma folha. Contagens de reação e "N respostas" continuam à vista. Como nos canais, a linha mostra só a hora e mensagens seguidas da mesma pessoa se agrupam. Esc fecha o painel aberto, também nos canais. Ao reagir, o aviso de limite e o de silenciado agora aparecem; antes saía só a mensagem genérica.
- **Técnico**: a barra é a mesma dos canais (`actionSheet` em `views.ts` e `live.js`), com `aria-live="off"`. Sem rota, migração ou dependência; o servidor confere as permissões como antes. Roteiro: `tests/browser/message_actions.py`.

## Ainda sem versão · Mensagens mais antigas (`claude/mensagens-antigas`)

- **O que muda para quem usa**: canais, threads, conversas diretas, salas e fios de comunidade ganham "Mensagens mais antigas" no topo. As anteriores entram sem tirar você do lugar e a tela avisa "Início da conversa". Busca, menções, fixadas e voltas de reação ou edição abrem na mensagem certa, mesmo antiga. Sem JavaScript o link abre a página anterior. As conversas ganham separadores de dia ("Hoje", "Ontem", "12 de dezembro de 2026").
- **Técnico**: `?before=<id>` validado (400), páginas de 50 sem OFFSET, acesso conferido em cada página; a página antiga não marca como lida nem abre fluxo ao vivo. Até 500 mensagens na tela; depois o link navega. Sem migração, rota ou dependência.

## Ainda sem versão · Recuperação de conta sem e-mail (migração 1079, `claude/recuperacao-conta`)

- **O que muda para quem usa**: o cadastro mostra uma chave de recuperação (uma vez); a tela de entrada ganha "Perdi o acesso"; Configurações ganha a seção da chave. Quem não tem chave pode pedir uma (vale em 7 dias) ou recorrer ao responsável do servidor (código com espera de 72 h).
- **Técnico**: `recovery.ts`, `recovery-views.ts`, `scripts/recovery-code.mjs`; alertas `recovery_*`, ações `recovery.*` e `recovery_operator.*`; registro de exclusões aceita `recovery_key` e `recovery_pending` (um servidor anterior recusa o arquivo externo com esses tipos). Contrato em [RECUPERACAO_DE_CONTA](docs/RECUPERACAO_DE_CONTA.md).

## Ainda sem versão · Ensaio de atualização (`claude/ensaio-atualizacao`)

- **O que muda para quem usa**: os comandos de manutenção (`reapply-deletions`, `emergency-revoke`, `verify-audit-chain`) recusam um caminho sem banco. Antes criavam um banco vazio e respondiam como se tivessem tratado o verdadeiro. No Windows, sem `TALKBYTE_DATA`, eles passam a usar a mesma pasta do servidor.
- **Técnico**: `tests/upgrade.test.ts` cobre a atualização desde a 1072 e a restauração de um backup antigo; o roteiro de teclado recomeça do topo quando o endereço tem âncora. Sem migração.


## Ainda sem versão · Convidado vencido (migração 1073, `claude/seg-convidado-vencido`)

- **O que muda para quem usa**: o convidado perde o acesso no instante do prazo, não até 10 minutos depois. Mudar alguém para Convidado pede a validade em dias. A tela "Gerenciar acesso" avisa quem é convidado sem validade e quem já venceu.
- **Corrigido**: páginas continuavam legíveis entre o vencimento e a varredura; rebaixar para convidado criava acesso sem prazo sem avisar.
- **Técnico**: `guest-access-migration.ts` (view `workspace_access`), `changeMember(..., guestDays)`, seleção de workspace conferida pela view. Contagens de convidados do painel ignoram vencidos.

## Ainda sem versão · Endereços aceitos e HTTPS (`claude/seg-origem`)

- **O que muda para quem usa**: o servidor só responde pelos endereços que reconhece; quem acessa pela rede usando um nome precisa listá-lo em `TALKBYTE_ALLOWED_HOSTS`. Sem HTTPS na rede há aviso no console e em Aparelhos ligados. Exposição em endereço público sem HTTPS não inicia.
- **Técnico**: `host-guard.ts`, resposta 421, regras de partida em `main.ts`. Sem migração nem dependência.

## Ainda sem versão · Validação do que entra no servidor (migração 1076, `claude/seg-entradas`)

- **O que muda para quem usa**: nomes que passariam por oficiais (admin, suporte, talkbyte, moderação) não podem ser escolhidos; o nome de usuário antigo fica reservado por 90 dias depois de uma troca (até 5); nomes de exibição, workspace, comunidade e perfil recusam caracteres invisíveis ou de direção, e passam a aceitar emoji compostos; comentários do Feed têm até 4 links; print até 10.000 pixels por lado e 20 megapixels, sem animação; skill com caractere de direção ganha um aviso.
- **Técnico**: `text-safety.ts`; PNG conferido pelo conteúdo descompactado; envio grande recusado assim que passa do limite; `Object.hasOwn` nos motivos de denúncia. Publicações e comentários deixam de separar emoji compostos. Contas existentes não mudam.

## Ainda sem versão · Limites de taxa e de conexões (`claude/seg-abuso`)

- **O que muda para quem usa**: envios, edições, fixações, curtidas, salvos, seguidores e favoritos têm limite folgado por conta; quem passar recebe o aviso com o tempo de espera e não perde o texto. Senha certa e computador já pareado não são mais bloqueados por erros de outras pessoas na mesma rede. Um convite apresentado por quem já é membro fica consumido.
- **Técnico**: `rate-limit.ts` (janela deslizante com memória limitada, IPv6 por /64), valores em `limits.ts`; fluxos ao vivo conferem a sessão antes da fila e têm teto global (5.000 físicos, 20.000 canais). Sem migração. Limites em memória, por processo.

## Ainda sem versão · Proteções para conta comprometida (migração 1074, `claude/seg-conta-comprometida`)

- **O que muda para quem usa**: parear um Bridge, convidar ou promover um administrador pede a senha (e, com 2FA, código ou passkey). Trocar a senha revoga computadores do Bridge, pareamentos, aparelhos ligados, avisos push, outras sessões, dispositivos lembrados e convites de administrador pendentes: **os computadores precisam ser pareados de novo**; há a opção de remover também as passkeys. Com 2FA ativa, desativar a 2FA e trocar a senha pedem sempre o segundo fator (acabou a janela de 7 dias). Ligar ou desligar a 2FA e criar ou remover passkey encerram as outras sessões. Um celular ligado não faz nada disso: a tela pede "Faça isso no computador" e o servidor recusa. Um pedido de vínculo que vence sem ser permitido encerra a sessão do celular.
- **Técnico**: `reauth.ts`, `revocation.ts` (comum à revogação emergencial), `lockAccountSessions`/`endOtherSessions`; finalidades `twofactor_disable`, `bridge_pair`, `admin_grant` e alertas `bridge_pair`, `admin_invite`, `admin_promotion` (1074). `newPairing`, `createInvite` e `changeMember` conferem a reautenticação no próprio módulo.

## Ainda sem versão · Acabamento das telas (`claude/ux-acabamento`)

- **O que muda para quem usa**: as ações de cada mensagem (reagir, abrir thread, fixar, editar e apagar) aparecem numa barra compacta ao passar o mouse ou pelo teclado, e num botão único no celular; endereços viram links; envio de arquivo em português; Fontes aceita arquivo `.xml`; o ponto vermelho do Dashboard só aparece com novidade; Remote Control explica como ligar o primeiro computador; cadastro agrupado.

## Ainda sem versão · Operação e qualidade (`claude/operacao-qualidade`)

- **O que muda para quem usa**: endereço errado ou sessão encerrada mostram uma página em português, não texto solto; as partes da exportação de dados com reações aparecem com nome em português; tabelas de privacidade no celular deixam de partir protocolos e versões.
- **Técnico**: versão do desktop em um único arquivo e rascunho só por execução manual do dono; `/health/live` e `/health/ready`; prazos e tetos do servidor HTTP; hash das migrações publicadas; `npm test` com paralelismo limitado.

## Ainda sem versão · Credenciais: senhas, códigos de recuperação e token do Bridge (migração 1077, `claude/seg-credenciais`)

- **O que muda para quem usa**: o login demora cerca de meio segundo a mais por proteger melhor a senha; códigos de recuperação novos têm 16 caracteres (os antigos valem, com aviso para gerar novos em Configurações); o Bridge troca a própria credencial sozinho e ela vence após 90 dias sem contato. Atualize o Bridge e reinicie os processos abertos.
- **Técnico**: `password.ts` (scrypt 2^17 versionado, fila), `POST /settings/2fa/recovery`, `POST /api/bridge/v1/rotate`, `device_retired_token`, alerta `bridge_reuse`. Sem variável de ambiente nova.

## Ainda sem versão · Feed, parte 2: avisos, menções, busca e pessoas (migração 1072, `claude/feed-social-2`)

- **O que muda para quem usa**: avisos de comentário, resposta, curtida, reação, novo seguidor e menção, com contador ao vivo; `@usuario` vira link; busca de publicações e pessoas; listas de seguidores e seguindo; bloquear e desbloquear pelo Feed.
- **Muda o que já existia**: bloqueio no Feed vale nos dois sentidos e as contagens ignoram quem está bloqueado. "Ser encontrado" continua como era (usuário ou código exato).
- **Escolha nova, desligada**: "Aparecer na busca por nome, nas listas de seguidores e receber menções no Feed", no cadastro, no perfil e em Privacidade; quem já tinha conta vê um convite dispensável no Feed.
- **Privacidade e segurança**: aviso não copia texto; some com conteúdo removido, suspensão ou bloqueio; quem não escolheu aparecer não recebe menção nem é revelado; avisos e a escolha entram na exportação e na exclusão; avisos saem após 90 dias.
- **Técnico**: `feed_notification`, quatro colunas em `notification_pref`, índices; `feed-notices.ts`, `feed-people.ts`, `feed-visibility.ts`, `mentions.ts`; evento `unread` em `/posts/events` (`inbox=1`); rotas `/posts/notifications`, `/posts/notifications/read`, `/posts/search`, `/posts/u/:usuario/(followers|following)`, `/posts/block`, `/posts/blocked`, `/settings/notifications/feed`.

## Ainda sem versão · Rápido com muito conteúdo e envio sem duplicar (migração 1078, `claude/desempenho-envio`)

- **O que muda para quem usa**: clicar duas vezes, voltar e reenviar ou reenviar depois de uma queda de rede não repete a mensagem (canal, thread e direta); o texto ainda não confirmado continua na aba após erro, sessão encerrada ou recarga, e é apagado quando enviado e ao sair. Painel e listas abrem mais rápido. Contagens de não lidas param em "99+". As páginas de Comunidades e Fontes seguem por cursor; link antigo com `?page=` abre o começo.
- **Privacidade**: ao editar, apagar, vencer o prazo ou excluir a conta, o resumo do texto usado contra a duplicação é removido. Um formulário antigo cuja mensagem foi editada ou apagada não grava de novo.
- **Técnico**: coluna `send_key` e índice único parcial por autor e destino; `page-cursor.ts`; `getViewer` carrega só o workspace ativo (`listAccess` nas telas que mostram todos).

## Ainda sem versão · App de computador com a IA local (`claude/desktop-completo`)

- **O que muda para quem usa**: no app instalado dá para ligar o próprio computador em Dispositivos, conversar com um modelo do Ollama e receber os avisos de limite, sem terminal. Cada mensagem abre uma janela para aprovar.
- **Privacidade**: o app deixa de baixar o dicionário do corretor ortográfico de um servidor do Google (`redirector.gvt1.com`). No Linux o corretor fica desligado; no Windows fica o corretor do sistema.
- **Segurança**: a página não aprova, não vê a credencial e não escolhe programa; ela só pede, e a confirmação é em janela do aplicativo. Nenhuma porta de rede é aberta.
- **Conta**: ligar o computador pede a senha atual e, com 2FA, o código. A credencial do computador troca sozinha; revogado, a tela de Dispositivos avisa.
- **Janela pequena**: o cabeçalho da conversa não corta mais os atalhos; o aviso de alertas fica em até um terço de uma janela baixa, com os botões à vista; no chat de IA a conversa passa a ter uma só rolagem.
- **Técnico**: `apps/bridge/app-agent.mjs` em `utilityProcess`, `desktop-bridge.ts`, `preload.cjs`, `/desktop-link.js`. `/devices/pair` passa a valer também no app. Sem dependência nova.

## Ainda sem versão · Feed como rede social de devs (migração 1071, `claude/feed-social`)

- **O que muda para quem usa**: publicar como Projeto, Erro (com log) ou Pedido de conselho, anexar um print (PNG, JPEG ou WebP até 5 MB), reagir, editar o que escreveu, denunciar comentários e ver aviso de novidades sem recarregar. O leitor RSS/Atom agora é a subaba **Fontes**.
- **Privacidade e segurança**: imagem conferida pelos bytes e reconstruída sem EXIF, GPS ou sobras; servida só a quem vê a publicação, com CSP `sandbox`. Segredos e dados pessoais óbvios são mascarados no texto (não no print). Reações e prints entram na exportação e na exclusão da conta.
- **Técnico**: `post.kind`, `edited_at`, `post_reaction`, `post_image`, fila `post_image_purge`, `post_report.comment_id` e `excerpt_seen`; `feed-images.ts`, `feed-live.ts`, `posts-live.js`; rotas `/posts/events`, `/posts/images/:id`, `react`, `edit` e `comments/:id/(edit|report)`. `TALKBYTE_FEED_EDITS_PER_HOUR` (30). O aviso ao vivo usa o fluxo único `/mux/events` (depende do PR #138).

## Ainda sem versão · Várias abas e Bridge contínuo (`claude/abas-e-bridge-continuo`)

- **O que muda para quem usa**: várias abas do TalkByte no mesmo navegador continuam atualizando ao mesmo tempo, sem travar envios e páginas. O `talkbyte-bridge start MODELO` passa a atender um pedido depois do outro, com aprovação a cada mensagem, reconexão sozinha e saída limpa com Ctrl+C (antes encerrava após o primeiro pedido ou 60 s).
- **Corrigido**: três abas de chat por IA esgotavam as 6 conexões HTTP/1.1 e a quarta nem carregava; o teto de 4 fluxos por conta derrubava a quinta aba; texto digitado antes do pedido de aprovação podia valer como resposta.
- **Técnico**: `GET /mux/events` (`stream-mux.ts`), `public/mux.js` (SharedWorker), `serveRemoteAgent`. Sem migração, sem dependência nova, protocolo v2 igual. Contrato em `docs/REMOTE_PROTOCOL.md`.

## Ainda sem versão · Vários adaptadores no mesmo computador (migração 1070, `claude/varios-adaptadores`)

- **O que muda para quem usa**: o servidor passa a manter cada adaptador de IA de um computador separado, com o próprio estado online e a própria execução. Desligar um não derruba o outro. Com apenas o Ollama instalado, nada muda na tela.
- **Técnico**: índice único `agent_job_active_adapter` (computador, adaptador) no lugar de `agent_job_active_device`; anúncios por adaptador em `agent-sessions.ts`; campo opcional `adapter` no protocolo v2. O servidor aceita só adaptadores da lista `executableAdapters` (hoje `ollama`).
- **Corrigido**: a sala Dispositivos e o painel de Integrações repetiriam o computador com duas execuções ativas; o aviso de credencial no texto voltava ao chat pelo par computador e modelo, que pode ser de outro adaptador.

## Ainda sem versão · Ligar o celular ao computador (A2, migração 1069, `claude/celular-computador`)

- **O que muda para quem usa**: em Configurações → **Aparelhos ligados** o computador gera um código (ou QR) de 5 minutos; o celular, na mesma conta e rede, abre `/link`, e o computador responde **Permitir** ou **Recusar**. O celular ligado vê só os chats de IA e avisos dos computadores permitidos. A lista mostra o último uso e revoga na hora.
- **Privacidade e segurança**: só hashes do código e do cookie do aparelho; tentativas limitadas; entram na exportação, na exclusão da conta, na retenção e no inventário LGPD. O vínculo não dá acesso novo.
- **Limitações**: só rede local ou o servidor atual (D2 pendente); indisponível no app desktop; aprovação de cada pedido continua no terminal.
- **Técnico**: `device_phone`, `device_phone_session`, `device_link`, `device_link_code`, `agent_job.phone_id`, função `talkbyte_phone_sees`; `device-link.ts`, `device-link-views.ts`, `public/link.js`.
- **Corrigido**: o pedido de aprovação criado sem recarregar a página não dizia qual computador e modelo aprovar.

## Ainda sem versão · Avisos de limite persistentes (A4, migração 1068, `claude/avisos-limite`)

- **O que muda para quem usa**: a sala **Avisos de limites** fica no topo da seção IAs com contador de não lidos, guarda o histórico após reiniciar, atualiza ao vivo e permite marcar um aviso ou todos como lidos. Os avisos são da conta, em qualquer workspace. Nova página Configurações → Notificações: ligar ou desligar o alerta de retorno e o lembrete estimado, ativar alerta neste navegador e, se o servidor permitir, Web Push.
- **Privacidade**: só metadados (computador, provedor, modelo, tipo de janela, ciclo e horários). Retenção de 7 dias, exportação, exclusão de conta e inventário LGPD. Push sem corpo e desligado até `TALKBYTE_WEB_PUSH=1`.
- **Técnico**: `limit_meter`, `limit_notice`, `notification_pref`, `push_subscription`; `agent-notices.ts`, `web-push.ts`, `notification-views.ts`; SSE `/agent/limits/events` no LiveHub. O Bridge pode informar `window` e `resetAt`.
- **Corrigido**: avisos sumiam ao reiniciar; o navegador parava de atualizar os avisos para sempre após uma resposta 401/404; o roteiro `pwa-smoke.py` estava desatualizado (declaração de idade).

## Ainda sem versão · Chat individual por IA (migração 1067, `claude/chats-ia`)

- **O que muda para quem usa**: seção **IAs** na lateral com um chat por conexão (computador, provedor e modelo), ícone, computador e estado (online, ocupado, offline, limite atingido, revogado). Conversa com resposta ao vivo, cartão de aprovação no computador, parar e estado da tentativa; dá para enviar várias mensagens sem recarregar. Histórico por chat, desligado por padrão, por 7, 30 ou 90 dias. Computadores diferentes respondem ao mesmo tempo.
- **Privacidade**: sem histórico, nenhum texto é gravado; o texto em memória some 30 s depois que ninguém acompanha a tentativa terminada e no logout. Com histórico, só o envio e a resposta completa, só para o dono; entram na exportação, saem na exclusão da conta e vencem pelo agendador de retenção. Nada vai à auditoria nem aos avisos.
- **Técnico**: 1067 (`agent_chat`, `agent_chat_message`, `agent_job.chat_id`; o índice `agent_job_active_owner` sai e o teto passa a 4 execuções por conta, mantida uma por computador). `agent-chats.ts`, `agent-views.ts`, `GET /agent/chats`, `POST /agent/history`; `/agent/events` recusa cursor além do último evento e chat que não é o da tentativa. Protocolo v2 e Bridge sem mudança. Porta a etapa A3 do rascunho #53 sobre a `main` (sem merge do branch).

## Ainda sem versão · Acabamento das comunidades (21/12/2026, migrações 1063 e 1064, `claude/acabamento-comunidades`)

- **O que muda para quem usa**: Reações nas mensagens das salas e nas respostas de fio das comunidades (as mesmas seis do canal), ao vivo, só com contagens; denúncia de respostas de fio (mesma fila de moderação); título do canal inteiro em 390 px; tabelas de privacidade, auditoria e poderes do administrador empilhadas em tela estreita.
- **Técnico**: Migrações 1063 (`community_reaction`, `community_reply_reaction`, colunas `reaction_changed_at` em `community_message` e `community_reply`, índice único `(community_id, id)` em `community_reply`) e 1064 (`community_report.reply_id`, CHECK de alvo único e índice de denúncias abertas recriado com a resposta). `communities/reactions.ts`: `toggleCommunityReaction` (sessão → taxa advisory `community.react` → associação FOR SHARE → sala FOR UPDATE → linha do alvo FOR UPDATE; silenciado 403, expulso/saiu/fora/removido/autor bloqueado 404), contagens sem as pessoas que o leitor bloqueou, reações apagadas junto com a mensagem ou resposta removida. LiveHub: `reactionDelivery` (evento `reactions`, cursor `(reaction_changed_at, id)`, só contagens). `POST /communities/:id/reactions`, `community-reactions.js`. Exportação (`community_reactions`, `community_reply_reactions`), exclusão de conta e `compliance/lgpd/fields.json`. Denúncia de resposta: `reportCommunity({reply})`, fila com trecho, decisão `delete-message` remove a resposta e a trilha grava `delete-reply`. Visual: `menu` com rótulo recolhível, `.top-nav` encolhe antes do título (`style.css`), `stack-tables.ts` acrescenta `data-label` e papéis ARIA às `.privacy-table` e o CSS empilha as linhas até 45rem. As tabelas de comunidade não estão sob RLS escopado (`row-security.ts` só lista tabelas de workspace): nenhum GRANT novo foi necessário. Teste: `tests/community-reactions.test.ts`, `tests/community-reactions-http.test.ts`, `tests/stack-tables.test.ts`; o teste de tempo real do fio (`tests/community-threads.test.ts`) agora espera a condição com prazo de 30 s em vez de ticks fixos.

## Ainda sem versão · LGPD fase 8: limite de login por conta, painel de integrações, política de IA e RLS de escrita (21/12/2026, migrações 1060–1062)

- **O que muda para quem usa**: depois de 10 senhas erradas em 15 minutos num e-mail, novos acessos por aparelhos desconhecidos esperam 30 s, dobrando a cada erro até 15 min; dispositivo lembrado (cookie `tb_td_`) e passkey continuam entrando. A conta recebe um alerta de segurança. Nova página `/settings/integrations` (Configurações > Agentes e dispositivos) lista os dispositivos do Bridge de todos os seus workspaces, o adaptador de IA, o que está em andamento e permite escolher operações (diagnóstico, geração) e modelos por dispositivo, pausar ou revogar. O dono do workspace define, em `/workspace-privacy#ai`, se a IA vale ali e quais provedores e modelos.
- **Limite de login (1060, `login-limit.ts`)**: tabela `login_miss` (hash do e-mail normalizado, existente ou não, e a hora; sem IP). Resposta e consultas idênticas para conta existente ou não; tentativas durante a espera não prolongam o bloqueio; sucesso fora da espera zera; tipo de alerta `login_limit` (restrição de `security_alert` recriada); expurgo `login_miss` no agendador (`TALKBYTE_RETENTION_LOGIN_MISS_DAYS`, padrão 1); apagado na exclusão da conta. Desvio assumido: quem sabe o e-mail alheio pode fazer o titular esperar até 15 min num aparelho novo.
- **Integrações (1061, `integrations.ts`)**: `device_permission` e `workspace_ai_policy`, função `talkbyte_device_allows` aplicada ao abrir a tarefa, entregar o prompt, emitir e consumir a concessão de despacho de uso único (tarefa pendente termina `denied` com `policy_denied`) e aprovar diagnóstico e pedido de status. Sem linha, tudo permitido. Cada mudança grava a trilha na mesma transação (`integration.permission`, `integration.pause`, `integration.resume`, `workspace.ai_policy`). Não há subagente no Bridge: a granularidade é dispositivo x operação x modelo. Pausar ou revogar não toca a central de privacidade. A política do workspace vale só na página Agente (único contexto de workspace no despacho).
- **RLS de escrita (1062, `scripts/setup/scoped-rls-fase8.sql`)**: com `TALKBYTE_SCOPED_RLS=1`, editar e apagar mensagens de canal, respostas e diretas (e as menções) rodam sob `talkbyte_chat`; permissões e política de IA sob o novo papel `talkbyte_integration`. Os gatilhos do registro de exclusões e das reações passam a `SECURITY DEFINER`. Quem já instalou `scoped-rls.sql` roda só o arquivo novo; sem ele a partida com a opção ligada falha.
- **Testes**: `tests/login-limit.test.ts`, `tests/integrations.test.ts`, caso novo em `tests/passkeys.test.ts` e dois subtestes em `tests/holder-rls.test.ts`.

## Ainda sem versão · Threads em comunidades e mensagens fixadas (migrações 1055 e 1056)

- Threads nas salas de comunidade (migração 1055, `claude/threads-pins`): responder a uma mensagem da sala em fio próprio (`/communities/:id/rooms/:sala/threads/:mensagem`), até 1000 respostas por fio, 2000 caracteres, ao vivo pelo LiveHub (conexão `cthread`, cursor composto `(changed_at, id)` para edição e remoção, respostas novas por id, contagem `replies` na sala), presença e digitando, edição e remoção das próprias respostas (120 por hora), moderação valendo (silêncio e expulsão impedem escrever, dono e moderadores removem por hierarquia com trilha `delete-reply`, bloqueio esconde), cota de envio única com as mensagens da sala (12 por minuto), exportação (`community_replies`), exclusão de conta e inventário de dados. Tabelas próprias: nenhuma consulta lê workspace. Mensagens fixadas (migração 1056): dono e administrador fixam até 5 por canal (`POST /messages/pin`, evento `updated` com `pinned`, trilha `message.pin` e `message.unpin` em `audit_event` sem conteúdo) e dono e moderador até 5 por sala de comunidade (`POST /communities/:id/rooms/:sala/pins`, evento `pins`, trilha em `community_action`); lista no topo, ao vivo; apagar a mensagem desafixa. Reações em comunidades ficam de fora.

## Ainda sem versão · Passkey como segundo fator forte dos acessos privilegiados (21/12/2026, migração 1053)

- **O que muda para quem usa**: responsáveis de privacidade (`TALKBYTE_PRIVACY_OFFICERS`) e moderadores do Feed (`TALKBYTE_FEED_MODERATORS`) podem usar uma passkey no lugar do aplicativo autenticador, sem serviço pago. A conta precisa ter a verificação em duas etapas ativa ou ao menos uma passkey, e a sessão em uso precisa ter sido aberta com um desses fatores (login com passkey, senha mais código ou código de recuperação, ou senha mais passkey no segundo passo). Sessão aberta só com a senha, ou em dispositivo lembrado, não basta: a página 403 pede para entrar de novo. Quem já tinha o papel entra de novo uma vez. A revogação emergencial aceita a passkey no lugar do código.
- **`privileged.ts`**: `factorKinds`, `hasActiveFactor` (2FA ou passkey), `sessionIsStrong` e `requireActiveFactor(db, conta, papel, token)`; `FactorRequired.gap` distingue conta sem fator de sessão fraca. Fila, trilha, verificação da cadeia, incidentes, decisões e moderação passam o token da sessão; as decisões de moderação conferem depois de travar a sessão.
- **Migração 1053 (`session-strength-migration.ts`)**: `session.auth_method` (nulo, 'password', 'trusted', 'totp', 'passkey'), gravado por `createSession` e copiado pela rotação (`session-rotation.ts`); finalidade `emergency` em `account_stepup_grant`.
- **Revogação emergencial**: código do aplicativo OU, com o campo vazio, a concessão de passkey da finalidade `emergency` (`requireStrongFactor` em `two-factor.ts`; conta sem 2FA nunca dispensa o fator). Conta só com passkey vê apenas o botão da passkey.
- **Decisão do dono**: a troca do token de sessão a cada 6 horas de uso (`TALKBYTE_SESSION_ROTATE_SECONDS`, padrão 21600) continua.
- **Testes**: `tests/officer-passkey.test.ts` (responsável só com passkey entra; senha sem 2FA é barrada; senha mais passkey passa; rotação herda; revogação com passkey; moderador; unidades de `privileged.ts`) e ajustes nos testes de privileged, emergency, posts, skills, perfis e incidentes.


## Ainda sem versão · LGPD lacunas: segredos em prompts, portabilidade com escopo, exceções da exclusão, riscos e SBOM (21/12/2026, sem migração)

- **O que muda para quem usa**: no chat de IA, texto com senha, token ou chave é recusado antes de sair do servidor (nada é guardado), e CPF, CNPJ, cartão, e-mail e telefone viram um marcador por padrão (há uma caixa para enviar sem mascarar). Em Configurações, "Seus dados" deixa escolher acesso completo ou portabilidade (só o que você forneceu) e as partes do arquivo. A zona de perigo lista o que a exclusão apaga e o que permanece, com o motivo. A central e o canal público explicam como pedir por outra pessoa, sem enviar documentos.
- **Código**: `secret-scan.ts` (padrões lineares, validação de dígitos de CPF e CNPJ e Luhn), `account-data.ts` (`exportPlan`, `portableSections`, manifesto `mode`, `sections_included` e `sections_omitted`), `deletion-outcomes.ts`, `representatives.ts`, `apps/bridge/privilege.mjs` (o `doctor` mostra `privilege` e `pair` e `start` avisam se o processo é root ou administrador; instalador e pacote incluem o arquivo).
- **Governança**: `compliance/lgpd/RISCOS.md` gerado por `scripts/privacy-risks.mjs`; `scripts/security/sbom.mjs` (CycloneDX via `npm sbom`, passo do CI) e `.github/dependabot.yml`; minutas `compliance/security/POLITICA_SI.md`, `compliance/security/PEDIDOS_JUDICIAIS_ANPD.md` e `compliance/legal/REMOTE_CONTROL_TERMS.md`; seção de divulgação responsável em `SECURITY.md`.
- **Matriz**: IMPLEMENTADO 79 (eram 71): 074, 079, 080, 092, 102, 103, 148, 181. AUSENTE 1 (só a 049, que precisa de e-mail transacional); 060 ficou PARCIAL pela integração #117. 016, 020 e 183 viraram PARCIAL. 037, 039, 041, 152, 179, 186 e 187 seguem PARCIAL com evidência nova.
- **Testes**: `lgpd-lacunas.test.ts` (5), `supply-chain.test.ts` (4), `privacy-risks.test.ts` (1).
## Integração revisada dos rascunhos #112–#115

Revisão de segurança dos rascunhos da fase 8 (2FA e dispositivos, ordem das skills no PostgreSQL, RLS opcional por papel e leitura SSE com RLS) e aproveitamento do que passou. Mantidos: [isolamento opcional por papel](docs/LGPD_FASE8.md), indicador de controle remoto e revogação em lote, dicionário de 543 campos (somente metadados do esquema), ordem das skills, ajuste do teste Chromium. Removidos: teste do instalador no Windows da CI, criação de rascunhos das prévias 8 a 11 e troca de versão do desktop. Sem migrações novas (a última continua 1052). LGPD-060 segue parcial e a RLS segue desligada por padrão.

## Ainda sem versão · Reações em mensagens (migração 1054)

- Reações em mensagens (migração 1054, `claude/reacoes`): seis reações fixas (curtir, amei, engraçado, comemorar, estou vendo, feito) em mensagens de canal, respostas de thread e conversas diretas, com contagem ao vivo pelo evento `updated`, `POST /messages/react` (só quem escreve; 60 por minuto por conta; mesma negativa para inexistente, apagada e sem acesso), exclusão junto com a mensagem (gatilho) e com a conta, exportação e inventário de dados. Comunidades ficam de fora. O teto de 120 edições por hora passou a contar `edited_at` e `deleted_at` (reações movem `changed_at`).

## Ainda sem versão · LGPD fase 7: rotação do token, alertas de segurança, passkey nas ações sensíveis e cópia da ponta da trilha (16/12/2026, migrações 1050 a 1052)

- **O que muda para quem usa**: o cookie de sessão é trocado sozinho a cada 6 horas de uso e depois de trocar a senha ou ligar ou desligar a verificação em duas etapas (sem pedir nada e sem encurtar nem ampliar as 24 horas da sessão). Um aviso vermelho no topo de toda página (e a página Configurações, Alertas de segurança) mostra acesso de navegador ou rede nunca vistos, troca de senha, 2FA ligada ou desligada, passkey criada ou removida, exportação, exclusão agendada, revogação emergencial e reutilização de token, até você marcar como visto; "Não fui eu" encerra as outras sessões, esquece os dispositivos lembrados e leva à troca da senha. Quem tem passkey pode usá-la no lugar do código ao exportar os dados, agendar a exclusão e trocar a senha. A central de privacidade lista os cookies (todos necessários; sem banner de consentimento) e o armazenamento do navegador.
- **Rotação (`session-rotation.ts`, migração 1050)**: a rotação cria uma linha nova na mesma família (mesmo `public_id`, escopo e prazo) e encurta a antiga para 30 s (`TALKBYTE_SESSION_GRACE_SECONDS`), então requisições em voo e SSE seguem valendo sem mexer nas consultas existentes. Intervalo `TALKBYTE_SESSION_ROTATE_SECONDS` (padrão 21600). Só em GET e HEAD, mais a rotação forçada depois de senha e 2FA. Token antigo depois da janela, com a família ainda viva, encerra a família, grava `session.reuse_detected` e alerta. A limpeza guarda as linhas trocadas por 2 dias. "Sair" e encerrar uma sessão da lista levam a família inteira.
- **Alertas (`security-alerts.ts`, `security-alert-views.ts`, migração 1051)**: `security_alert` e `account_seen_device` (só SHA-256 do par rótulo e prefixo de rede, no máximo 50 por conta). O primeiro acesso da conta não alerta. Retenção pelo agendador: alertas 90 dias (`TALKBYTE_RETENTION_SECURITY_ALERT_DAYS`, piso 30), aparelhos 180 dias (`TALKBYTE_RETENTION_SEEN_DEVICE_DAYS`). A exportação de dados inclui os alertas; excluir a conta apaga. Revogação emergencial deixa alerta na conta atingida.
- **Passkey nas ações sensíveis (`stepup.ts`, `passkeys.ts`, `public/passkey.js`, migração 1052)**: `POST /settings/stepup/{options,verify}`; concessão de 5 minutos e uso único por família de sessão e finalidade (export, deletion, password); a senha continua exigida; o campo do código fica vazio.
- **Cópia externa da ponta (`audit-chain.ts`)**: `TALKBYTE_AUDIT_HEAD_FILE` (caminho absoluto, opcional) recebe uma linha por avanço da ponta; o agendador confere o arquivo inteiro contra o banco antes de escrever e a tela de verificação mostra o estado (ok, removido pela retenção, final cortado, hash alterado, ilegível). Em cortado, alterado ou ilegível o arquivo não é sobrescrito.
- **Cookies e rastreadores (`cookies.ts`)**: inventário único (sessão, login pendente, dispositivo lembrado); `tests/cookies.test.ts` varre as respostas em http e https e os estáticos.
- **Ajustes**: "Id da conta (completo; ...)" na revogação emergencial; o link "Pular para o conteúdo" some por recorte (`clip-path`) em vez de ficar deslocado para fora da tela, que aparecia no meio das capturas de página inteira; `tests/browser/__pycache__` fora do Git (`.gitignore`).
- **Testes**: `fase7.test.ts` (16, com corridas), `cookies.test.ts` (6), ajustes em `emergency`, `route-matrix`, `retention` e nas listas de migração, e `tests/browser/lgpd7.py` (Chromium, 1280 e 390 px).

## Ainda sem versão · LGPD fase 6: passkeys, integridade da trilha e revogação emergencial (16/12/2026, migrações 1047 a 1049)

- **O que muda para quem usa**: em Configurações, Segurança, quem quiser cria passkeys (PIN, biometria ou chave de segurança do aparelho) e passa a entrar sem senha e sem código; com a verificação em duas etapas ativa, a passkey também vale como segundo passo do login. Trocar a senha não apaga passkeys (elas não dependem da senha); excluir a conta apaga. Responsáveis de privacidade ganham a verificação da cadeia da trilha e a revogação emergencial.
- **Passkeys (`webauthn.ts`, `passkeys.ts`, `public/passkey.js`, migração 1047)**: sem dependência nova. CBOR e COSE mínimos próprios (sem tags, sem tamanho indefinido, limites de profundidade e de itens), ES256 e RS256 (RSA de 2048 bits ou mais), `clientDataJSON` (type, desafio, origem exata, `crossOrigin`), `authenticatorData` (rpIdHash, UP, UV obrigatória, contador com detecção de clonagem: 0 e 0 passa, senão precisa subir) e atestação ignorada (qualquer `fmt` vale como "none", sem confiança derivada). Desafio de 32 bytes, 5 minutos, uso único (consumido antes de verificar, mesmo se a verificação falhar). Registro e remoção pedem a senha digitada agora e, com 2FA, um código. Limite de 10 por conta. `account_passkey` guarda só o público (id da credencial, chave pública SPKI, contador, rótulo); exportação lista rótulo e datas, sem credencial nem chave.
- **rpId e app desktop**: o rpId é o nome do host da origem (`localhost`, ou o domínio https do servidor). WebAuthn não aceita endereço IP, então no app desktop (127.0.0.1:porta) e em qualquer origem por IP a opção fica desativada com mensagem clara; use o navegador em `http://localhost:3000`.
- **Cadeia da trilha (`audit-chain.ts`, migração 1048)**: `audit_event.chain_seq`, `prev_hash` e `row_hash` (SHA-256 do hash anterior e do conteúdo canônico), calculados por gatilho sob trava consultiva; a função de hash é uma só, no banco. Tela `/settings/privacy/audit/verify` (4 por minuto) e `scripts/verify-audit-chain.mjs [--head HASH]` apontam o primeiro elo quebrado (conteúdo, encadeamento, lacuna ou linha sem hash). Eventos anteriores à migração são contados à parte.
- **Revogação emergencial (`emergency.ts`, migração 1049)**: `/settings/privacy/emergency` e `scripts/emergency-revoke.mjs`: sessões, dispositivos lembrados, logins pendentes, dispositivos do Bridge (com jobs em andamento) e pareamentos em aberto, de uma conta ou de todas; passkeys só de uma conta e por opção. Frase de confirmação, senha e código da 2FA; trilha `emergency.revoke` e evento `revocation` do incidente na mesma transação. Não troca senhas.
- **Logs de processo**: `tests/log-masking.test.ts` varre todo `console.*` e força falhas com e-mail, senha, token e IP completo.
- **Testes**: `webauthn.test.ts` (10), `passkeys.test.ts` (14), `audit-chain.test.ts` (5), `emergency.test.ts` (4), `log-masking.test.ts` (2), `fase6-postgres.test.ts` (2, PostgreSQL), ajustes em route-matrix, audit e nas listas de migração, e `tests/browser/lgpd6.py` (autenticador virtual do Chromium, 1280 e 390 px).

## Ainda sem versão · LGPD fase 5: incidentes do workspace, convidados com validade, idade mínima (16/12/2026, migrações 1044 a 1046)

- **O que muda para quem usa**: o dono do workspace ganha, em "Privacidade do workspace", o registro de incidentes do próprio workspace (ele decide o que comunicar à ANPD e aos titulares), os avisos da CEZBYTE sobre incidentes da plataforma que afetam o workspace (com registro de ciência), o identificador do workspace e um relatório de contagens (baixável em JSON). Convites de convidado aceitam validade de 1 a 365 dias e o dono ou administrador ajusta a validade de cada convidado; o acesso vencido é removido sozinho. O cadastro pede a declaração "Declaro ter pelo menos 18 anos de idade." (sem data de nascimento); quem já tinha conta vê a pergunta no próximo login e pode escolher "Agora não", sem ficar trancado fora. Quem estava bloqueado por 2FA obrigatória agora tem o botão "Sair deste workspace" na própria página.
- **Incidentes por escopo (`incidents.ts`, migração 1044)**: `incident.workspace_id` (nulo = plataforma; imutável por gatilho). Toda consulta e escrita filtra pelo escopo; incidente de workspace não aparece na lista, na exportação nem na trilha dos responsáveis da plataforma, e o contrário também vale. Dono autorizado no SQL (`workspace FOR SHARE`), travas sessão, taxa, workspace, incidente; limite de 100 abertos por workspace.
- **Modelo B (`incident-notices.ts`, tabela `incident_workspace`)**: responsáveis com 2FA marcam até 50 workspaces e escrevem a mensagem ao dono (sem dados pessoais); o aviso guarda prazo de ciência de referência (`TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS`, 1 a 30, padrão 2, PENDENTE_DE_VALIDACAO). O dono vê só o resumo preparado (tipo, gravidade, categorias de dados, situação, mensagem), nunca a linha do tempo interna. A linha só aceita a ciência, uma vez; DELETE é recusado.
- **Convidados com validade (`guest-expiry.ts`, `collaboration.ts`, migração 1045)**: `membership.expires_at` e `invitation.guest_days`; o agendador de retenção (trava consultiva 23) remove convidados vencidos, encerra as conexões e grava `member.expire` na trilha; mudar o papel tira a validade. Há atraso de até o intervalo do agendador.
- **Relatório do painel (`panelReport`)**: papéis, 2FA ativa e inativa, convites abertos, convidados com validade, pedidos LGPD por situação, incidentes e avisos sem ciência; sem nomes nem e-mails.
- **Idade mínima (`age.ts`, migração 1046)**: `TALKBYTE_MIN_AGE` (10 a 21, padrão 18; valor e ECA Digital PENDENTE_DE_VALIDACAO). Declaração gravada em `consent_record` (finalidade `age_declaration`, versão `min-N`, origem `signup` ou `login`); subir a idade pede de novo, baixar não.
- **Backups (`backup-prune.ts`, `scripts/prune-backups.mjs`)**: simulação por padrão, `--apply` apaga; mantém os 3 mais recentes, ignora links e pastas, mínimo de 7 dias, recusa a raiz do disco e diretório que contenha o registro de exclusões. Depois de restaurar: `scripts/reapply-deletions.mjs --all`.
- **Estudo**: `compliance/security/E2EE_ESTUDO.md` (sem alegar E2EE).
- **Testes**: `tests/incident-scope.test.ts` (3), `tests/fase5.test.ts` (3), `tests/backup-prune.test.ts` (3), ajustes em privacy, route-matrix, workspace-policy e nos roteiros Chromium (checkbox de idade), `tests/browser/lgpd5.py`.

## Ainda sem versão · LGPD fase 4: painel do controlador do workspace (16/12/2026, migração 1043)

- **O que muda para quem usa**: o dono de cada workspace ganha "Privacidade do workspace" (`/workspace-privacy`, em Mais ferramentas e em Workspaces): pedidos LGPD do workspace com prazos, retenção opcional de mensagens, 2FA obrigatória para membros, exportação dos dados do workspace e trilha do workspace. Todos os membros veem um aviso quando há retenção definida. Quem não tem 2FA num workspace que a exige vê uma página de aviso e só volta depois de ativar. O quadro "Poderes do administrador e limites de privacidade" aparece no painel e na central de privacidade. Nada muda para quem não usa essas opções.
- **Painel (`workspace-policy.ts`, `workspace-policy-views.ts`, migração 1043)**: só o dono (permissão `manage`; administradores recebem 404). Decisões e exportação pedem senha e, com 2FA ativa, o código; travam sessão, taxa por workspace e workspace (`FOR SHARE`) e conferem o dono no SQL. Tabela `workspace_policy` (retenção de 30 a 3650 dias; apertar a regra só vale 7 dias depois do aviso; 2FA obrigatória). A 2FA obrigatória renova o `access_version` de quem ainda não tem 2FA (conexões abertas caem) e o dono é sempre isento.
- **Retenção (`retention.ts`)**: tarefas `workspace_message_retention` e `workspace_reply_retention` apagam o texto de mensagens de canal e respostas de thread vencidas (marcador de 1 caractere, menções removidas); o gatilho da 1040 grava o `deletion_ledger`. Mensagens diretas e workspaces sem política nunca são tocados.
- **Exportação**: JSON em fluxo (canais, mensagens e respostas existentes, pessoas com apelido, usuário e papel); sem DMs, e-mails, sessões, dispositivos, convites, pedidos de titulares nem outros workspaces; 3 por hora.
- **Trilha**: `audit_event.workspace_id` e a view `audit_trail` com a coluna; novos eventos `invite.create/accept/revoke`, `member.role_*`, `member.remove/leave`, `channel.create`, `workspace.retention/twofactor_policy/export/export_failure/trail_view` (e `device.pair/revoke` agora ligados ao workspace), sem conteúdo. Não existe renomear canal no código; quando existir, deve entrar aqui.
- **Testes**: `tests/workspace-policy.test.ts` (7), `tests/workspace-policy-postgres.test.ts`, matriz de rotas (+4), roteiro Chromium `tests/browser/lgpd4.py`.

## Ainda sem versão · LGPD fase 3: incidentes e trilha de auditoria (16/12/2026, migrações 1041 e 1042)

- **O que muda para quem usa**: nada some nem muda de lugar. Responsáveis de privacidade (com 2FA) ganham `/settings/privacy/incidents` (registro de incidentes) e `/settings/privacy/audit` (trilha de auditoria), ligados na central de privacidade, que também mostra alerta de prazo vencido. Todas as pessoas passam a ver, em Meus dados, o aviso de que a CEZBYTE não lê conversas e de que não há tela, rota nem função para isso.
- **Incidentes (`incidents.ts`, `incident-views.ts`, migração 1041)**: abrir, classificar, categorias de dados e CONTAGEM de titulares (sem pessoas), avaliação de risco com critérios de referência da Res. CD/ANPD nº 15/2024 (sem números; texto normativo PENDENTE_DE_VALIDACAO), contenção, decisões de comunicar ou não à ANPD e aos titulares com justificativa, prazo de referência de 3 dias úteis (`TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS`, 1 a 30; PENDENTE_DE_VALIDACAO) com alerta, encerramento com lições e exportação JSON (`talkbyte.incident.v1`) para envio manual. Só `TALKBYTE_PRIVACY_OFFICERS` com 2FA ativa; texto com e-mail, CPF ou telefone é recusado. Linha do tempo imutável e nenhum DELETE (guarda mínima de 5 anos, PENDENTE_DE_VALIDACAO): a retenção da fase 2 não toca nestas tabelas.
- **Trilha de auditoria (`audit.ts`, `audit-views.ts`, migração 1042)**: `audit_event` (sem coluna de texto livre) para login, falha de login, falha e limite de código 2FA, troca de senha, ativar e desativar 2FA, dispositivos lembrados, encerrar sessões, pedido e cancelamento de exclusão, exportação (e recusa), pareamento, revogação e aprovação de dispositivos do Remote Control e consulta à própria trilha. A view `audit_trail` unifica sem duplicar `privacy_request_event`, `community_action`, `post_action` (moderação), `incident_event` e a baixa de contas do `deletion_ledger`. Id de correlação por requisição (também no cabeçalho `X-Request-Id`) e IP só como prefixo (IPv4 /24, IPv6 /48) já resolvido conforme `TALKBYTE_TRUSTED_PROXIES`. Retenção opcional `TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS` (padrão 0 = desligada, piso 180; PENDENTE_DE_VALIDACAO).
- **Correção na fase 2**: `exportLedger` e `reapplyDeletions` ordenavam `SELECT id::text ... ORDER BY id` pelo texto (a coluna de saída leva o mesmo nome), então com mais de 9 registros saíam fora de ordem e o "último id" ficava errado. Agora `ORDER BY deletion_ledger.id`, com teste.
- **Documentos**: `compliance/security/INCIDENT_RESPONSE.md` (plano) e `INCIDENT_TEMPLATES.md` (modelos A a D), com PENDENTE_DE_VALIDACAO onde o jurídico ou a CEZBYTE precisam decidir.
- **Testes**: `tests/incidents.test.ts` (6, com a simulação de ponta a ponta), `tests/audit.test.ts` (7, com a varredura de conteúdo sensível), `tests/no-admin-conversation-access.test.ts` (3), `tests/lifecycle.test.ts` (+1), matriz de rotas (+14), roteiro Chromium `tests/browser/lgpd3.py`.

## Ainda sem versão · LGPD fase 2: ciclo de vida dos dados (15/12/2026, migração 1040)

- **O que muda para quem usa**: nada some nem muda de lugar. Contas de responsável de privacidade e de moderação passam a precisar da verificação em duas etapas ativa (a página explica e leva a Configurações). Quem pede eliminação, oposição ou revogação pode ter o tratamento dos dados bloqueado pelo responsável: a conta sai da busca de perfis, do perfil público e do Feed e não publica até a liberação; nada é apagado e a central mostra o aviso e a exportação inclui o bloqueio.
- **Registro de exclusões (`lifecycle.ts`)**: tabela `deletion_ledger` com só tipo e identificador, gravada por gatilhos quando mensagem de canal, resposta, DM, mensagem de comunidade, post ou comentário é apagado, quando uma conta é anonimizada e quando o texto de uma solicitação é eliminado. `reapplyDeletions` apaga de novo o que um backup restaurado trouxe de volta (contas pela mesma anonimização da exclusão, sem esperar prazo). Com `TALKBYTE_DELETION_LEDGER_FILE` o servidor importa o registro de um arquivo FORA do backup do banco antes de abrir a porta e o mantém em dia; `node scripts/reapply-deletions.mjs` faz o mesmo a mão.
- **Retenção (`retention.ts`)**: um agendador só (substitui os dois timers de sessões e exclusões), uma trava consultiva por tarefa, lotes curtos, nada sob pressão do pool, contagens em `retention_run`. Padrões conservadores e prazos em variáveis `TALKBYTE_RETENTION_*` (docs/PRIVACY.md). Ligadas por padrão: desafios de login vencidos (24 h), dispositivos lembrados vencidos (7 dias), erros de código (7 dias), códigos de acompanhamento de solicitações públicas encerradas (90 dias), log de importações do Feed (180 dias). Desligadas por padrão, com piso: auditoria de moderação (180 dias), texto de solicitações encerradas (365), itens não favoritos do Feed pessoal (90).
- **Bloqueio de dados (art. 18, IV)**: `POST /settings/privacy/queue/:protocolo/block` e `/release` (só responsável, com 2FA); `data_block` e eventos `blocked` e `released` na linha do tempo.
- **2FA para privilegiados (`privileged.ts`)**: fila e decisões de privacidade, bloqueio, filas e decisões de moderação do Feed, de perfis, de recursos e de skills, e remoção de conteúdo alheio por moderador exigem 2FA confirmada. Remote Control: avaliado e mantido como está (docs/SECURITY_AUDIT.md).
- **Migração 1040 (aditiva)**: `deletion_ledger`, `data_block`, `retention_run`, coluna `account.processing_blocked_at`, coluna `privacy_request.tracking_expired_at`, gatilhos do registro, ação `blocked`/`released` em `privacy_request_event` e índices de apoio à retenção. Nenhum comportamento padrão muda.
- **Testes**: `tests/lifecycle.test.ts` (5), `tests/retention.test.ts` (7), `tests/data-block.test.ts` (4), `tests/lifecycle-postgres.test.ts` (2, com `pg_dump` e `pg_restore` reais), moderadores e responsáveis dos testes antigos ganharam 2FA sintética, matriz de rotas (+2).

## Ainda sem versão · LGPD fase 1: central de privacidade (15/12/2026, migração 1039)

- **O que muda para quem usa**: Configurações ganha "Privacidade e segurança" (`/settings/privacy`): resumo do que o TalkByte guarda, correção de apelido e usuário, preferências opcionais (ser encontrado na busca, presença) com histórico imutável, sessões ativas com última atividade e aparelho resumido (encerrar uma ou todas as outras), solicitações LGPD com protocolo e prazo de 15 dias, e documentos legais ("em validação jurídica" até existir versão aprovada). Canal público sem login em `/privacidade`, com código de acompanhamento mostrado uma vez. Tudo gratuito, em qualquer plano.
- **Responsáveis**: `TALKBYTE_PRIVACY_OFFICERS` (ids de conta, como `TALKBYTE_FEED_MODERATORS`) abre a fila em `/settings/privacy/queue` (prazo, vencimento, escalonamento, resposta fundamentada, trilha sem conteúdo). Dono de workspace responde os pedidos sobre dados do próprio workspace.
- **Migração 1039 (aditiva)**: `session` ganha `public_id`, `created_at`, `last_seen_at`, `device_label`; tabelas `consent_record` (imutável por gatilho), `privacy_request`, `privacy_request_event`, `legal_document`, `legal_acceptance`. Nenhum padrão de comportamento muda.
- **Exportação e exclusão**: a exportação inclui histórico de preferências, solicitações e aceites; a exclusão apaga preferências e aceites e limpa texto, contato e resposta das solicitações (ficam protocolo, tipo e datas).
- **Documentos**: `compliance/TalkByte_LGPD_Claude_Duet.md` (referência, sem alteração de conteúdo, só marcações com evidência), `compliance/LGPD_MATRIZ.md` (202 itens), minutas em `compliance/legal/` (PENDENTE_DE_VALIDACAO) e `compliance/lgpd/DATA_INVENTORY.md`.
- **Testes**: `tests/privacy.test.ts` (9), matriz de rotas (13 entradas novas), `tests/browser/privacy.py` (Chromium 1280 e 390 px, sem violação de CSP).
## Ainda sem versão · Busca de mensagens (15/12/2026, migração 1037)

- **O que muda para quem usa**: um campo "Buscar mensagens" na barra lateral do workspace, da thread e das mensagens diretas (atalho `/` fora de campos de texto; no celular abre o menu e foca o campo). A página de resultados mostra o trecho com o termo destacado, quem escreveu, onde e quando, e leva à mensagem (canal, thread ou conversa direta), que fica em destaque. Procura em canais e threads do workspace atual e nas conversas diretas em que a conta participa; mensagens apagadas nunca aparecem e quem excluiu a conta aparece como "Conta removida". Mínimo de 3 caracteres, sem maiúsculas ou minúsculas, 20 por página, "Resultados mais antigos" para continuar. Comunidades ficam de fora (isoladas dos workspaces).
- **Servidor**: `GET /search?workspace=&q=&scope=all|channels|direct&before=` (`message-search.ts`, `message-search-views.ts`). Uma única consulta com três ramos; o acesso (`workspace_access` e `direct_read_access`) é decidido na mesma instrução que lê o texto, então não há janela entre "pode ver" e "ler" (só leitura, sem trava). Não existe total de resultados: só "há mais". Padrão `ILIKE` com `\`, `%` e `_` escapados (frase literal). Cursor composto `(created_at com microssegundos, tipo, id)`, sem repetir nem pular com datas iguais. Teto de 30 buscas por minuto e conta (429 com `Retry-After`) e `statement_timeout` de 5 s por busca (503). Convidado busca canais, não conversas diretas.
- **Migração 1037 (aditiva)**: três índices GIN `gin_trgm_ops` parciais (`WHERE deleted_at IS NULL`) em `message.body`, `channel_reply.body` e `direct_message.body`. Mesma regra da 1026: sem `pg_trgm` segue sem índice e avisa. Cada índice tem tamanho próximo ao da tabela; em bases grandes a criação bloqueia escritas na tabela enquanto roda.
- **Desempenho** (160 000 mensagens, 40 000 respostas e 35 000 diretas sintéticas, PostgreSQL 16.15): termo raro no workspace 1,5 a 3 ms de execução (três `Bitmap Index Scan` trigram); sem os índices o mesmo termo leva 144 ms (`Seq Scan`). Termo presente em 44% das linhas: 188 ms. PGlite (WASM): 5 a 8 ms e cerca de 370 ms.
- **Pendências do #102 resolvidas**: (a) editar ou apagar a mensagem raiz pela página da thread volta para a thread (campo `from=thread`; o destino sai de dados do servidor). (b) o fluxo SSE diz a cada conexão se a mensagem é dela (`mine`, sem expor ids de conta), e a aba recebe "Opções" sem recarregar. Âncoras `id="m-<tipo>-<id>"` nas mensagens e realce `:target`.
- **Testes**: `tests/message-search.test.ts` (8), `tests/browser/message_search.py` (Chromium 1280 e 390 px, CSP), matriz de rotas (`/search`).
## Ainda sem versão · Verificação em duas etapas no login, QR de ativação e dispositivos lembrados (15/12/2026, migração 1038)

- **O que muda para quem usa**: ao ativar a verificação em Configurações, a página mostra um QR code que o Google Authenticator, o Microsoft Authenticator e apps parecidos leem (a chave em texto continua como alternativa). Com ela ativa, o login pede a senha e depois o "Código do autenticador" (6 dígitos) ou um código de recuperação de uso único. A caixa "Lembrar este dispositivo por 30 dias" faz o login seguinte nesse navegador pedir só a senha. Configurações, Segurança lista os dispositivos lembrados (rótulo, criado, último uso, validade) com "Remover" e "Remover todos". Sem e-mail, SMS ou custo.
- **QR code próprio, sem dependência** (`qr.ts`): modo byte UTF-8, correção de erro M, versões 1 a 10 (até 213 bytes), as oito máscaras com a penalidade da norma, formato (BCH 15,5), versão (BCH 18,6) e Reed-Solomon em GF(256). Servido como SVG inline com atributos estáticos (CSP sem `unsafe-inline`), na resposta `no-store` da própria sessão; nunca vai para log, cache ou banco.
- **Login em duas etapas**: após a senha correta de uma conta com 2FA não há sessão; nasce um desafio de 5 minutos (hash do token, cookie HttpOnly SameSite=Strict, `__Host-` em https), uso único, 5 códigos errados o destroem, e as 5 tentativas por 15 minutos de `account_code_miss` continuam valendo por conta. O passo TOTP já usado não vale de novo (`last_step`).
- **Dispositivos lembrados**: cookie por conta (`tb_td_<16 hex>`), token de 32 bytes, só o hash no banco, 30 dias, no máximo 20 por conta (o mais antigo sai). Trocar a senha, desativar a 2FA e excluir a conta apagam todos; a exportação os inclui sem hash.
- **Migração 1038 (aditiva)**: `account_login_challenge` e `account_trusted_device`.
- **Testes**: `tests/qr.test.ts` (vetores da ISO 18004 e Reed-Solomon, decodificador independente em `tests/qr-decode.ts`), `tests/login-two-factor.test.ts` (14), matriz de rotas (três rotas novas), roteiro Chromium `tests/browser/twofa_login.py`.

## Ainda sem versão · Editar e apagar as próprias mensagens (15/12/2026, migração 1036)

- **O que muda para quem usa**: em canais, respostas de thread e conversas diretas, cada pessoa vê "Opções" nas próprias mensagens e pode editar o texto ou apagar a mensagem. A edição mostra "(editado)". A mensagem apagada vira "Mensagem apagada." para todos, e as respostas da thread continuam. Quem está com a conversa aberta vê a alteração na hora, sem recarregar. Só o autor altera; moderador apagar mensagem alheia ficou de fora (decisão do dono).
- **Privacidade**: apagar remove o texto do banco (a linha fica com um marcador de 1 caractere e `deleted_at`, porque thread e cursores dependem dela). O texto antigo de uma edição não é guardado. Menções saem junto, a exportação da conta e os contadores de não lidas ignoram mensagens apagadas.
- **Servidor**: `POST /messages/edit` e `POST /messages/delete` (campos `kind` = `channel`, `thread` ou `direct`, `id`, `body`), `message-edit.ts`. Ordem de travas sessão, taxa (advisory por conta, teto de 120 alterações por hora, 429), associações (`FOR SHARE`), sala (canal, mensagem raiz ou conversa, a mesma que serializa o INSERT) e linha. Apagar o próprio texto numa conversa direta continua possível depois que a outra conta foi removida (editar, não).
- **Tempo real**: evento SSE `updated` (sem `id:`, não mexe no cursor de mensagens) a partir de um cursor composto `(changed_at, id)` por conexão, como as remoções de comunidade. A tela leva `since` (instante da montagem menos 60 s) na URL do fluxo, então a reconexão do navegador repete as alterações feitas depois da montagem; valor inválido ou com mais de 7 dias cai na janela padrão. Uma consulta por tipo e por tick; só vai a conexões revalidadas.
- **Migração 1036 (aditiva)**: três colunas anuláveis por tabela e índices parciais `(sala, changed_at, id)` e `(author_id, changed_at)`.
- **Testes**: `tests/message-edit.test.ts` (HTTP, 6), `tests/message-edit-hub.test.ts` (hub, corrida de edições, teto e revogação, PGlite e PostgreSQL), matriz de rotas (duas rotas novas).

## Ainda sem versão · Electron sólido no Windows e roteiro de fumaça (15/12/2026)

- **Thread**: os títulos "Mensagem original" e "Respostas (N)" ficavam colados (margem 0 por causa do reset de `.history`). `.history > h2` ganhou margem de 1,5 rem acima e 0,5 rem abaixo e o recuo das mensagens; o primeiro título não tem margem superior. Só afeta a página de thread. Conferido em Chromium 1280 e 390 px nos 8 temas.
- **Bridge**: `trustedOrigin` troca `http://localhost` por `http://127.0.0.1` (o servidor local escuta em 127.0.0.1 e, no Windows, `localhost` pode resolver primeiro para `::1`). O que o usuário digita continua aceito; HTTPS e `[::1]` não mudam.
- **Servidor (`main.ts`) no Windows**: sem `APPDATA`, usa `<perfil>\AppData\Roaming` (`userDataRoot`); sem nenhum dos dois, falha com mensagem que cita `TALKBYTE_DATA`.
- **DPAPI**: `dpapi` e `dpapiFailure` são exportadas e testáveis. Mensagens acionáveis para `powershell.exe` ausente (com o caminho), tempo esgotado (30 s), falha ao iniciar e código de saída diferente de 0. A saída do PowerShell continua descartada.
- **Fumaça do Electron**: `tests/desktop-smoke.mjs` cadastra, sai, entra e abre Dashboard, Mensagens diretas, Feed, Comunidades, Skills e Configurações, falhando com erro de console, exceção ou HTTP 4xx/5xx, e fecha a janela, num perfil temporário (`--talkbyte-test-profile=<dir>` ou `TALKBYTE_TEST_PROFILE`, aceito só para diretório vazio dentro de `os.tmpdir()`; o padrão continua `%APPDATA%\TalkByte`). `windows-local.ps1 -Fumaca` roda o roteiro e imprime PASSOU ou FALHOU.

## Ainda sem versão · Presença e "digitando…" em threads e salas de comunidade (15/12/2026)

- **Threads**: `POST /typing` aceita `kind=thread` (com `target` do canal e `parent` da mensagem-mãe). Quem está na thread conta como online no workspace e vê "Fulano está digitando…" só de quem está na mesma thread. Convidado não avisa.
- **Salas de comunidade**: nova rota `POST /communities/<id>/rooms/<sala>/typing` (204 sempre que autorizada; 404 uniforme). Presença e digitação ficam dentro da comunidade (escopo próprio, nenhuma tabela de workspace). Quem bloqueou ou foi bloqueado não se vê online nem digitando; a conta silenciada, expulsa, banida ou que saiu não avisa e tem o stream encerrado no próximo tick.
- **Privacidade e taxa**: "Ficar oculto" vale também aqui. Um aviso por conta a cada 2 s e 30 pedidos por 10 s (excesso: 429, sem consulta ao banco). Sem migração, sem timer novo por conexão (LiveHub e LISTEN/NOTIFY). Código: `presence.ts`, `live-hub.ts`, `community-live.ts`, `threads.ts`, `server.ts`, `public/live.js`, `public/community.js`. Testes: `tests/presence-rooms-http.test.ts`.

## Ainda sem versão · Compatibilidade com Windows e Node 26 (15/12/2026)

O dono rodou `npm test` no Windows x64 (Node 24.24.0): 382 passaram, 111 foram pulados e 3 falharam.

- **Poda do PGlite (2 testes)**: `tests/desktop-prune.test.ts` comparava caminhos com `/`, mas o Windows devolve `\`. A poda real funcionou. O teste agora normaliza pelo separador e usa `junction` ao ligar `node_modules`.
- **Pareamento do Bridge (1 teste)**: `tests/workspace.test.ts` lia o token direto de `device.json`. No Windows o arquivo guarda o token protegido por DPAPI (`{"dpapi": ...}`), então o teste mandava `Bearer undefined` e o servidor respondia o texto "Dispositivo indisponível." no lugar de JSON. Agora o teste lê pelo `readDevice()` do próprio Bridge. O código do Bridge estava certo.
- **Bridge**: o limite de 5 s do PowerShell/DPAPI (partida a frio é lenta) subiu para 30 s. `bridgeDirectoryFor` e `assertPrivate` viraram funções puras e testáveis (path e plataforma injetados).
- **Outros**: `.gitignore` lido com `\r?\n`; `.gitattributes` com `* text=auto eol=lf` (ps1 continua `-text`); `postgres-restore-drill.mjs` compara com `pathToFileURL` (o `file://${argv[1]}` falha no Windows); `desktopData` aceita `path.win32`; novo teste do instalador Node do Bridge que roda também no Windows. `tests/windows-compat.test.ts` simula `C:\Users\teste\...` com `path.win32`.
- **Node 26**: `--experimental-transform-types` foi removida. As 7 classes com propriedades de parâmetro (`constructor(public ...)`) viraram campos comuns, `tsconfig` ganhou `erasableSyntaxOnly`, e `npm test` roda `scripts/test.mjs` sem flags (avisa que os testes PostgreSQL ficam pulados sem `TALKBYTE_TEST_SOCKET`). Funciona no Node 24 e no 26.15.

## Ainda sem versão · Aviso e recurso da denúncia de perfil (1035, 15/12/2026)

Fecha o que a 1034 deixou de fora: quem teve o perfil limpo (ou foi suspenso do Feed) por uma denúncia não ficava sabendo nem podia contestar.

- **Aviso**: ao decidir "limpar" ou "limpar e suspender", a moderação cria um aviso (`profile_notice`) para a pessoa. Aparece em Meu perfil (`/posts/profile`) como "Avisos da moderação": o que foi feito, quando, o motivo da denúncia mais antiga, até quando vai a suspensão e uma cópia do texto removido (é dela, e só ela e a moderação o veem). Arquivar não avisa. Quem denunciou nunca aparece.
- **Recurso**: um por aviso, em até 14 dias, de 10 a 500 caracteres (controles e bidi removidos, HTML escapado) por `POST /posts/profile/notices/<id>/appeal`. Fila "Recursos de perfis" em `/posts/moderation` com `POST /posts/moderation/appeal/<id>`: manter ou aceitar. Aceitar levanta só a suspensão que aquele aviso criou (uma suspensão mais nova fica) e devolve título, bio e linguagens somente se o perfil ainda está vazio. Recursos do próprio moderador não aparecem para ele. Auditoria em `post_action` (`profile-appeal-uphold|accept`, sem texto).
- **Precisão**: a suspensão do aviso é comparada dentro do banco (o PostgreSQL guarda microssegundos; um `Date` do JavaScript perderia a igualdade e a suspensão não seria levantada; achado pela suíte PostgreSQL).
- **Travas**: sessão, taxa (advisory `talkbyte.profile.appeal`), linha do aviso, suspensão (advisory), perfil. Recursos e decisões simultâneos: só um vence (409).
- A exclusão de conta apaga os avisos e a exportação os inclui (`profile_notices`). Migração aditiva **1035** (`profile_notice`; 1017 e 1023 seguem reservadas, 1025 sem uso). Código: `profile-appeals.ts`, `profile-notice-migration.ts`. Testes: `tests/profile-appeal.test.ts` (PGlite e PostgreSQL), `tests/profile-report-http.test.ts`, `tests/browser/profile_appeal.py`.

## Ainda sem versão · Windows: puxar e rodar

`scripts/desktop/windows-local.ps1` compila e abre o desktop no Windows do dono com um comando (`-Instalador` gera o NSIS, `-Limpar` apaga `bundle\` e `packages\`). Versão e SHA-256 do Electron agora ficam em `scripts/desktop/electron.json`, lido pelo script e pelo `desktop.yml` (mesmos valores; o CI não muda). Cache em `.desktop-cache/` (ignorado). O app não aceita perfil separado, então usa `%APPDATA%\TalkByte`. Teste: `tests/desktop-windows-script.test.ts`. Regra nova (15/12/2026): todo PR mergeado traz no corpo as seções "O que mudou" e "Como testar no Windows".

## Ainda sem versão · Denúncia de perfil de dev (1034, 15/12/2026)

Fecha a lacuna deixada no perfil público de dev: título e bio só tinham o filtro de palavras. Agora qualquer pessoa que veja um perfil pode denunciá-lo (spam, abuso, assédio, conteúdo ilegal ou outro) e a moderação do Feed decide em `/posts/moderation`: arquivar, limpar título, bio e linguagens, ou limpar e suspender do Feed por 1 a 8760 horas. A fila guarda uma cópia do que foi visto na denúncia, nunca mostra quem denunciou e deixa de fora casos contra o próprio moderador. Migração aditiva 1034 (`profile_report`). A exclusão de conta apaga as denúncias feitas e recebidas. Testes novos em PGlite e PostgreSQL, HTTP e Chromium (1280 e 390 px, sem violação de CSP).

## Ainda sem versão · Poda do PGlite no instalador e medição de peso (15/12/2026)

Pedido do dono: usar Rust só onde reduzisse o peso. A medição (Linux x64, Electron 45.7.0, fora do repo) não achou candidato: não há processo auxiliar (o servidor roda em `worker_threads`), o JS do app tem 0,9 MB (saxes 160 KB é menor que qualquer parser Rust/WASM), o PGlite já é Postgres compilado e o Electron é 75% do bundle. **Nada foi para Rust.** Em vez disso, o `stage.mjs` agora poda o PGlite (`scripts/desktop/prune.mjs`): remove os `*.map` e as extensões `*.tar.gz` que o app não carrega, mantendo só `pg_trgm` (única importada, em `database.ts`). Wasm, data, initdb e JS ficam; nenhuma funcionalidade muda.

| Medida | Antes | Depois | Diferença |
|---|---|---|---|
| Bundle | 315.329.498 B | 307.802.080 B | -7,53 MB (-2,4%) |
| `resources/app` | 27.999.022 B | 20.360.769 B | -7,64 MB |
| PGlite no bundle | 26.962.885 B | 19.432.624 B | -7,53 MB |
| .deb (xz -2) | 109.949.352 B | 107.624.572 B | -2,32 MB (-2,1%) |
| RSS do main após abrir | 392 MB | 397 MB | sem mudança (ruído; a poda só tira arquivos não lidos) |

Outros números (antes): Electron 235,3 MB; renderer 118 MB, GPU ~156 MB, rede ~90 MB, 2 zygotes ~63 MB; RSS total ~878 MB. O AppImage não foi medido (o `linux.sh` baixa o appimagetool). Próximo candidato maior, fora de escopo: trocar o Electron (Tauri/webview do sistema) ou reduzir `locales` e swiftshader; decisão do dono.

Testes: `tests/desktop-prune.test.ts` (poda sintética; PGlite podado abre, aplica todas as migrações e busca com índice trgm a partir do mesmo layout do desktop). Verificado também abrindo o Electron com o bundle podado: o banco é criado e migrado.

## Ainda sem versão · Segredo TOTP cifrado em repouso (migração 1032)

Risco registrado no #90: o segredo TOTP ficava em claro em `account_totp`. Agora `secret-box.ts` cifra com AES-256-GCM (nonce de 12 bytes, formato `v1:<keyId>:<nonce>:<ct>:<tag>`, AAD `totp:<conta>`). Chave mestra em `server-secret.key` (0600, criada uma vez com O_EXCL/`link()`, nunca sobrescrita) ao lado do banco ou em `TALKBYTE_SECRET_KEY` (base64) para vários processos sobre o mesmo PostgreSQL. Na abertura o legado em claro é cifrado e valores com chave antiga (`server-secret.old.key` ou `TALKBYTE_SECRET_KEY_OLD`) são recifrados, em lotes, idempotente. Chave ausente ou errada com segredos cifrados no banco: o app abre em modo degradado (aviso só com keyIds, nenhuma chave nova, nada reescrito); 2FA e ações que dependem dela falham fechado (503 com mensagem clara), contas sem 2FA e cancelar exclusão não são afetadas. Migração aditiva 1032 (CHECK de `account_totp.secret`). Backup: o dump não leva a chave. Testes: `tests/secret-box.test.ts`.

## Ainda sem versão · Chips de linguagem sem quebra e cabeçalhos de segurança

- **Bug (dono): "Rust" virava "Ru" / "st" ao editar o perfil de dev.** Causa: `label:has(> input[type=checkbox])` (display:flex de bloco, mais específico que `.dev-language-options label`) fazia cada opção ocupar a largura de uma coluna, e o `overflow-wrap: anywhere` herdado do `body` reduz o tamanho mínimo do texto a uma letra, então o flex encolhia o rótulo e quebrava no meio da palavra. Correção: classe `.chip-options` (flex-wrap, `white-space: nowrap`, `overflow-wrap: normal`, altura mínima de 44 px, foco visível por `:focus-within`, borda de destaque quando marcado). Aplicada às linguagens do perfil e às ferramentas das skills; `.dev-languages li` (perfil público) também em `nowrap`. Varredura de quebra no meio de palavra em 11 páginas (1280 e 390 px): sem outros casos.
- **Teste:** `tests/browser/devprofile.py` confere, em 1280, 1024, 768 e 390 px, uma linha por rótulo, dentro da largura, alvo de 44 px e sem rolagem horizontal, na edição e no perfil público (falha com o CSS antigo).
- **Cabeçalhos** centralizados em `apps/web/src/security-headers.ts` e aplicados antes de qualquer resposta (inclusive o 403 do desktop): CSP estrita sem `unsafe-inline`, `Permissions-Policy` restritiva (só `clipboard-write=(self)`), `Cross-Origin-Opener-Policy` e `Cross-Origin-Resource-Policy` `same-origin`, `X-Frame-Options: DENY`, além de `nosniff`, `Referrer-Policy: same-origin` e `no-store`. HSTS segue só com origem pública https.
- **Cookie de sessão** com origem pública https passa a se chamar `__Host-tb_session` (Secure, Path=/, sem Domain) e o nome sem prefixo deixa de valer em https. Em loopback http (desktop, dev) continua `tb_session`, pois o prefixo exige Secure. Efeito: quem está em https precisa entrar de novo uma vez.
- **Testes:** `tests/security-headers.test.ts` (cabeçalhos em toda rota literal do `server.ts`, estáticos, 404 e método errado; nenhuma página com script, estilo, handler ou `javascript:` inline; cookie) e `tests/browser/csp_guard.py` (roda um roteiro Chromium e falha em qualquer violação de CSP no console). Sem migração.

## Ainda sem versão · Presença opcional e digitação efêmera (migração 1033)

- **Online e digitando** nas telas de canal e de conversa direta. Linha de status sob o cabeçalho (`role="status"`, `aria-live="polite"`): "N pessoas online: Ana, Beto" e "Beto está digitando…". Online = conta com sala de canal ou DM aberta no workspace (derivado das conexões SSE do LiveHub: sem consulta nova, sem polling). A difusão é agrupada em 750 ms por workspace e quem conecta recebe o retrato na hora; até 12 nomes.
- **Digitação**: `POST /typing` (`kind` canal ou direct, `target` UUID; sessão, origem, escrita no workspace e acesso à sala conferidos; só leitura no banco, nada é gravado). Uma digitação aceita por conta a cada 2 s (excesso descartado com 204), só chega a conexões da mesma sala revalidadas há menos de 5 s, nunca a quem digita. O navegador envia no máximo a cada 3 s e apaga o aviso em 6 s ou quando a pessoa envia a mensagem. Conta sem tela aberta não avisa.
- **Privacidade**: Configurações > Presença (`POST /settings/presence`, `account.presence_hidden`, padrão visível). Oculto = não aparece online, não avisa digitação e não vê presença nem digitação dos outros. Vale na hora para telas abertas e persiste. Só o nome de exibição, que os membros já veem nas mensagens, sai nos quadros.
- **Limites**: threads e comunidades ficam de fora. O estado é em memória do processo (instância única, como o LiveHub); com várias instâncias cada uma mostra só as próprias conexões.
- Migração aditiva **1033** (`account.presence_hidden`; a 1032 está reservada a outra entrega). Código: `presence.ts`, `presence-migration.ts`, `live-hub.ts`, `live.ts`, `public/live.js`. Testes: `tests/presence.test.ts`, `tests/presence-http.test.ts`, `tests/browser/presence.py`.

## Ainda sem versão · Excluir conta com 2FA e prazo de carência (migração 1031)

Pedido do dono: "basta o usuário e a senha, então um amigo que saiba a senha consegue excluir a conta". A exclusão imediata (`POST /settings/delete`) deixou de existir.

- **Exclusão agendada, carência de 7 dias.** `POST /settings/deletion/request` (sessão, origem, senha digitada agora, nome de usuário e, com 2FA ativa, código) só grava `deletion_requested_at` e `deletion_due_at`. Nada é apagado e as outras sessões não caem. Todas as páginas de todas as sessões da conta mostram o banner vermelho "Exclusão agendada para <data>. Cancelar". `POST /settings/deletion/cancel` exige só a senha (o dono legítimo sempre consegue). Exportar dados segue disponível. Pedir de novo é idempotente (não estende o prazo).
- **Varredura** (`deletion-sweep.ts`, padrão do `session-cleanup.ts`): timer `unref` a cada 10 min, `pg_try_advisory_xact_lock`, lotes de 10, pula com o pool sob pressão. Executa `eraseDueAccount` (as regras da exclusão por anonimização do #89, inalteradas). Dono de workspace ou comunidade com outras pessoas no vencimento: não exclui, segue agendada, grava o motivo (`deletion_block_*`) que aparece no banner, e só volta à fila após 1 h.
- **Verificação em duas etapas (TOTP)** opcional em Configurações > Segurança: RFC 6238, HMAC-SHA-1, 6 dígitos, 30 s, janela de ±1 passo, com `node:crypto` (sem pacote novo). Ativar exige senha atual, mostra a chave em base32 agrupada (com botão de copiar) e o URI `otpauth://` em texto (sem QR), e confirma com um código; gera 8 códigos de recuperação de uso único mostrados uma só vez (guardados como SHA-256 com sal). Anti-replay (`last_step`) e limite de 5 códigos errados em 15 min por conta, atômico sob trava advisory.
- **Anti-tomada por terceiro.** Nos 7 primeiros dias após ativar, a 2FA se desativa só com a senha e todas as sessões mostram "Verificação em duas etapas ativada em <data>. Não foi você? Desative e troque a senha." Depois disso, desativar exige senha e código (TOTP ou recuperação).
- ~~A 2FA protege ações sensíveis, não o login~~ Substituído pela migração 1038: a 2FA agora também é pedida no login (ver a entrada de 15/12/2026).
- **Sair das outras sessões**: botão separado em Segurança (`POST /settings/sessions/revoke-others`).
- **Troca de senha** em Segurança (`POST /settings/password`): senha atual, nova (12 a 128 caracteres, como no cadastro), confirmação e, com 2FA ativa fora dos 7 dias iniciais, código. Encerra TODAS as outras sessões (mantém a atual), não cancela a exclusão agendada e o resultado avisa se ela existe. O link "troque a senha" do banner aponta para essa seção.
- **Exportar dados com 2FA ativa exige também o código.**
- **Limite de senhas erradas no banco.** O limite de 5 erros em 15 min por conta (antes em memória, por processo) agora é gravado em `account_code_miss` (coluna `kind`: `code` ou `password`, contadores separados) sob trava advisory, e vale entre processos. Como a 1031 ainda não estava na main, a coluna entrou na própria 1031.
- Migração aditiva **1031** (colunas em `account`, tabelas `account_totp`, `account_recovery_code`, `account_code_miss`). Código: `two-factor.ts`, `account-data.ts`, `deletion-sweep.ts`, `account-views.ts`, `security-migration.ts`. Testes: `tests/account-security.test.ts`, `tests/account-data.test.ts`, `tests/account-delete-postgres.test.ts` (pedir x cancelar x varredura e limite atômico no PostgreSQL).

## Ainda sem versão · Dados da conta: exportação e exclusão (LGPD, item 7 parcial)

- **Baixar meus dados.** Em Configurações, `POST /settings/export` (sessão, origem e senha atual) devolve `application/json` anexo, gerado em páginas de 500 linhas sem montar o arquivo na memória. Conteúdo: perfil, identidade, perfil de dev, preferências, workspaces e papéis, dispositivos dos workspaces próprios (sem credenciais), data das sessões (sem token), mensagens de canal, threads, conversas diretas e comunidades escritas pela conta, publicações, comentários, curtidas, salvos, seguidores, seguindo e bloqueados (só nome público), comunidades, skills e fontes/favoritos do Feed. Sem senhas, hashes, tokens, prompts/respostas de IA nem dados de terceiros. Limite de 3 por hora por conta e 5 senhas erradas por 15 min.
- **Excluir minha conta.** Zona de perigo em Configurações: `POST /settings/delete` com senha e nome de usuário. Recusa (409) se a pessoa é dona de workspace ou comunidade com outras pessoas (não há transferência de dono ainda). Uma transação (sessão, trava consultiva por conta, organização/comunidade, associações) apaga sessões, associações, workspaces e comunidades próprios (e Bridge, concessões, jobs), skills, Feed, perfil de dev, follows, bloqueios, curtidas, salvos e leituras; publicações e comentários perdem o texto (mesma forma da moderação); as mensagens de canal, thread e comunidade ficam sob "Conta removida" porque a linha de `account` é anonimizada (e-mail, nome, usuário, código público e senha trocados por valores aleatórios inutilizáveis), não apagada. Streams e sessões caem pela revalidação existente. Nome de usuário e e-mail ficam livres na hora (a identidade não tem quarentena).
- **Conversas diretas ficam.** A outra pessoa continua lendo a conversa (a autora aparece como "Conta removida") e não consegue responder (409 com aviso, sem compositor). Só a leitura foi aberta: a view nova `direct_read_access` (migração aditiva **1030**: `account.removed_at` e a view) vale para lista, leitura, marcação de lida e Dashboard; envio, abertura de conversa e streams seguem em `direct_access`. A conversa é apagada quando as duas pontas excluem a conta.
- Código: `apps/web/src/account-data.ts`, `account-migration.ts`. Testes: `tests/account-data.test.ts` e `tests/account-delete-postgres.test.ts` (corrida exclusão x escrita no PostgreSQL).

## Ainda sem versão · Tetos de recursos por conta (migração 1029)

- **Tetos com 429 em português**, contados sob trava advisory na mesma transação da inserção (sem estourar em corrida): 25 convites ativos e 100 canais por workspace, 30 importações RSS/Atom por hora e 50 fontes por conta no Feed, 300 ações de moderação por ator e hora em `community_action`, e 120 sessões do agente, diagnósticos remotos e pedidos de status por conta e hora (N5). Código: `apps/web/src/limits.ts`. Testes: `tests/resource-caps.test.ts`, `tests/communities.test.ts`, corrida em `tests/security-audit-postgres.test.ts`.
- **Migração 1029** `community_action_actor`: índice `(actor_id, created_at)`, aditivo.
- **`setBlock`** só bloqueia quem ainda é membro ativo de uma comunidade em comum; desbloquear continua livre.
- **N3**: um dono ocupa no máximo 16 dos 64 anunciantes do Bridge em memória.

## Ainda sem versão · Ensaio de restauração e carga no PostgreSQL

Novo `scripts/postgres-restore-drill.mjs`: gera dados sintéticos em dois bancos descartáveis, faz `pg_dump -Fc` e `pg_restore`, compara tabelas (contagem e checksum), sequências, índices, restrições e gatilhos, abre o app sobre a restauração sem reaplicar migrações e mede p50/p95 de envio, histórico, DM, Feed e busca de comunidades no pool. Perfil `medium` (462.775 linhas): restauração idêntica, 2.598 ops/s, zero erros. Testes em `tests/postgres-restore-drill.test.ts`. Nada é versionado: dump e bancos são apagados ao fim.

## Ainda sem versão · IP atrás de proxy, bidi em mensagens e Escape em details

- **Limite de login por IP atrás de proxy.** Nova variável opcional `TALKBYTE_TRUSTED_PROXIES` (IPs/CIDR IPv4 e IPv6). Padrão vazio: só o endereço da conexão, `X-Forwarded-For` ignorado. Com proxy confiável, vale o endereço mais à direita do cabeçalho que não seja proxy confiável; `::ffff:` normalizado; valor inválido impede a inicialização. Código: `apps/web/src/client-ip.ts`. Testes: `tests/client-ip.test.ts`. Documentado em `docs/PRIVATE_SETUP.md`.
- **N2 (Bridge).** Credencial de dispositivo inválida (rotas Bearer do Bridge e do agente) passa a ter limite por IP resolvido: 15 falhas por minuto, depois 429. Só falhas contam.
- **Bidi e controles em mensagens.** Canal, thread, DM e sala de comunidade removem U+061C, U+200E/F, U+202A–202E, U+2066–2069 e C0/C1 (exceto `\n` e `\t`); preservam acentos, emoji e ZWJ. Mensagem que fica vazia é recusada. Código: `apps/web/src/message-text.ts`. Testes: `tests/message-text.test.ts`.
- **Escape fecha `<details>`.** Com o foco dentro de um `<details>` aberto (exceto grupos de canais e arquivos de skill), Escape fecha e devolve o foco ao `summary` (`apps/web/public/panels.js`). Teste: `tests/browser/keyboard.py`.

## Ainda sem versão · Auditoria do Bridge (14/12/2026)

Auditoria de segurança de `apps/bridge` e das rotas `/api/bridge/v1/*`, `/agent`, `/remote` e `/devices` (relatório em `docs/SECURITY_AUDIT.md`, seção "Bridge · 14/12/2026"). Corrigidos, cada um com teste que falhava antes (`tests/bridge-audit.test.ts`): no máximo 5 códigos de pareamento em aberto (vencidos são apagados) e 10 dispositivos ativos por workspace (429; a recusa não gasta o código); no máximo 5 solicitações de status pendentes por dispositivo e expurgo com mais de 7 dias; o texto remoto mostrado na aprovação local sai escapado (controles C1, bidi, largura zero) e o `device` do job é validado; o Bridge recusa job com validade acima de 10 min e HTTPS com `NODE_TLS_REJECT_UNAUTHORIZED=0`. Protocolo v2, aprovação e concessão inalterados; sem migração.

## Ainda sem versão · Lease dos jobs de agente (migração 1028)

`interruptAgentJobs` interrompia todas as gerações ativas ao abrir o banco: com dois processos no mesmo PostgreSQL, abrir o segundo derrubava os jobs do primeiro. Agora cada `openPostgres` tem um id de instância aleatório e cada job guarda `owner_instance`, `lease_until` (30 s) e `epoch` (migração aditiva 1028). O servidor renova o lease dos próprios jobs a cada 10 s (timer sem segurar o processo; sob pressão do pool pula só enquanto sobrar mais da metade do lease; não ressuscita lease perdido). Ao abrir, só jobs sem dono, com lease vencido ou da própria instância são interrompidos; a varredura periódica recupera jobs de instância morta (`lease_expired`, `epoch` + 1). Fencing: emissão e consumo da concessão e toda escrita de resultado conferem dono e lease na mesma UPDATE; quem perdeu o lease não grava e a escrita não é repetida. PGlite (processo único) mantém o comportamento anterior: abertura interrompe tudo, sem lease. Protocolo v2, aprovação e concessão inalterados. Testes: `tests/agent-lease.test.ts`.

## Ainda sem versão · Despertador LISTEN/NOTIFY do LiveHub

Novidades ao vivo (canal, thread, DM, sala de comunidade e remoções) deixam de esperar o tick de 1 s: após o INSERT de mensagem, resposta, DM, mensagem de comunidade e após a remoção, a própria transação emite `pg_notify('talkbyte_live', '<tipo>:<id do alvo>')` (`apps/web/src/live-wake.ts`), entregue só após o commit. O LiveHub apenas antecipa o próximo tick (no máximo um início a cada 100 ms, coalescendo rajadas); o payload nunca é entregue e não contém corpo nem dados pessoais: a entrega segue pela consulta em lote com revalidação. Reaproveita a conexão LISTEN dedicada já usada por `talkbyte_access` (fora do pool de consultas), com backoff de 1 s a 30 s e um despertar ao reconectar; se cair, vale o tick de 1 s. No PGlite usa `listen` em processo. Sem migração. Testes: `tests/live-notify.test.ts` (PGlite e PostgreSQL) e `tests/sse-scale.test.ts` (p95 com e sem NOTIFY).

## Ainda sem versão · Índices de busca (migração 1026)

A busca por trecho (`ILIKE '%x%'`) de comunidades e skills varria a tabela inteira. A migração aditiva 1026 cria `pg_trgm` e quatro índices GIN (`community.name/description`, `skill.slug/description`). Sem permissão para criar a extensão, segue sem índices e avisa. PGlite carrega o `pg_trgm` do próprio pacote. Em 200 000 linhas no PostgreSQL 16, a busca caiu de 55-67 ms para 0,5-6 ms (p50); termos com menos de 3 caracteres mantêm o comportamento. Novo `tests/search-index.test.ts` (equivalência com e sem índice; medição opt-in com `TALKBYTE_PERF=1`).

## Ainda sem versão · Perfil público de dev (migração 1027)

Rede social de devs: `/posts/u/<usuário>` mostra nome, usuário, título (até 60 caracteres), bio (até 280), até 5 linguagens, contagem de seguidores e seguindo, botão de seguir e as publicações do autor com cursor `(created_at, id)`. `/posts/profile` edita o próprio perfil. Título e bio recusam links, e-mails, telefones e palavrões (mesmo filtro do apelido). O perfil só aparece para quem marcou "Permitir que outras contas encontrem meu perfil" (1006); a própria pessoa sempre vê o seu. Bloqueio em qualquer sentido e suspensão do Feed dão 404 para os outros. O nome do autor no Feed vira link só quando o perfil é público. Migração 1027 (`dev_profile`), aditiva. Código: `devprofile.ts`, `devprofile-views.ts`, `devprofile-migration.ts`. Testes: `tests/devprofile.test.ts` (PGlite e PostgreSQL), `tests/devprofile-http.test.ts`, `tests/browser/devprofile.py` (1280 e 390 px), matriz de rotas.

## Ainda sem versão · Sessões de agente e remotas no LiveHub

`/agent/events` e `/remote/events` faziam polling por conexão (250 ms e 1 s, com revalidação e leitura a cada volta; no remoto, ainda a escrita de expiração). Passaram para o agendador central `live-hub.ts`: uma consulta por tipo e por tick valida (sessão, dono, papel `manage`, sessão de agente ou remota do dono) e traz os eventos novos de todas as conexões (agente: 1 consulta; remoto: 1 escrita de expiração por workspace aberto, em lote, mais 1 leitura). Contratos mantidos: eventos `output`, `stage` e `closed`, `retry`, ids de evento, limite de 4 conexões por conta (429), texto do agente só da memória, protocolo v2, aprovação local e concessão de uso único intocados. Perda de acesso fecha só a conexão afetada com `closed`; conexão sem revalidação por 15 s fecha; pool cheio pula o tick. As conexões de agente têm tick próprio de 250 ms no LiveHub (uma consulta por tick para todas, só roda se houver conexão de agente), então a latência do texto não piora; remoto e demais seguem em 1 s. Testes: `tests/live-hub-agents.test.ts`.

## Ainda sem versão · Limpeza de sessões vencidas (migração 1024)

A tabela `session` acumulava sessões vencidas (a saída do usuário já apagava a linha). Novo `apps/web/src/session-cleanup.ts`: apaga em lotes de 500 (`DELETE ... WHERE token_hash IN (SELECT ... ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, parametrizado, no máximo 20 lotes por passada) as sessões vencidas há mais de 1 hora; sessão válida ou recém-vencida nunca é apagada. Cada lote é uma transação curta com `pg_try_advisory_xact_lock(hashtext('talkbyte.session.cleanup'), 1)`, então nunca há duas limpezas ao mesmo tempo (nem em processos diferentes) e nenhuma trava longa; pool sob pressão (`Database.pressure?()`) adia a passada. O servidor roda uma vez na abertura e a cada 10 minutos (timer sem segurar o processo). Migração aditiva 1024: `session_by_expiry` em `session(expires_at)`. Conexões ao vivo não mudam: toda revalidação já exige `expires_at > now()`. Testes: `tests/session-cleanup.test.ts` (PGlite e PostgreSQL) e as listas de versões dos testes de migração.

## Ainda sem versão · Remoções ao vivo com cursor composto

Nas salas de comunidade ao vivo, as remoções eram acompanhadas por `removed_at > since` com `since` truncado em milissegundos: duas remoções no mesmo milissegundo (ou no mesmo instante do cursor) podiam deixar a segunda sem entrega. Agora o cursor por conexão é `(removed_at, id)`, com o instante em UTC com microssegundos, e a consulta usa `(removed_at, id) > ($since, $id)` ordenada por `(removed_at, id)`, parametrizada e com o índice existente `community_message_removed`; sem migração. Canais, threads e conversas diretas não têm edição nem remoção no LiveHub (só `id > cursor`), então não tinham o problema. Teste: `tests/live-hub.test.ts`.

## Ainda sem versão · Escala do SSE

Conexões ao vivo (canal, thread, conversa direta e sala de comunidade) passam por um agendador central, `apps/web/src/live-hub.ts`. A cada segundo ele faz uma consulta de novidades por tipo de alvo (a partir do menor cursor de cada alvo) e uma consulta de revalidação em lote (sessão, escopo, associação e alvo) para todas as conexões, em vez de duas consultas por conexão. Antes, 200 conexões simultâneas deixavam 43 recusadas pelo pool; agora 200 e 500 abrem com 0 recusas, 4 consultas/s no total e entrega p95 abaixo de 600 ms em PostgreSQL. Pool cheio pula o tick; conexão não revalidada por 15 s fecha; aberturas de stream entram numa fila de 2 por vez. A revalidação de segurança segue em todo tick para toda conexão. Testes: `tests/live-hub.test.ts` e o ensaio opt-in `tests/sse-scale.test.ts` (`TALKBYTE_PERF=1`).

## Ainda sem versão · Dashboard inicial (migração 1022)

`GET /dashboard` (sessão obrigatória) resume, em cartões, o que mudou: mensagens diretas e canais não lidos do workspace ativo (com contagem e link), menções `@usuario` não lidas (trecho escapado), novidades nas comunidades em que a conta participa e o que está em alta no Feed desde a última visita. Configurações ganha "Tela inicial" (Workspace, padrão, ou Dashboard); `/` puro redireciona conforme a escolha e links com `channel` ou `workspace` não mudam. Migração aditiva 1022: `account.home_page`, `account.read_baseline`, `channel_read`, `direct_read`, `mention`, `dashboard_visit` e três índices de janela. Abrir o canal ou a conversa recente, ou receber a mensagem por SSE com a tela aberta, avança o cursor de leitura (só para frente e nunca além da última mensagem). "Em alta" é só a contagem de curtidas e comentários de outras pessoas depois do início da visita (sem recomendação; o Feed segue cronológico). Uma visita termina após 30 minutos sem abrir o painel; a primeira janela é de 7 dias. Barra superior ganha o atalho Dashboard; `toolsDetails` e `sidebarFooter` foram extraídos de `views.ts`. `scripts/verify-postgres-schema.mjs` passou a terminar cada migração com `;`. Testes: `tests/dashboard.test.ts` (PGlite e PostgreSQL), `tests/browser/dashboard.py`, matriz de rotas.

## Ainda sem versão · Polimento da interface

`pattern` do campo "Endereço (opcional)" passou de `[a-z0-9-]*` para `[a-z0-9\-]*`: com a flag `v` do navegador o hífen solto invalidava a classe e a validação era ignorada. Não havia outro `pattern` no código; o teste `tests/html-patterns.test.ts` compila todo `pattern="..."` de `apps/web/src` com `new RegExp(p, 'v')`. Catálogo, entrada, membros, moderação e bloqueados (telas de coluna central) usam a barra `Atalhos principais` com Comunidades marcada e "Mais ferramentas" (Bloqueados, Leitor RSS, Workspace) abaixo do cabeçalho, sem lateral e sem dados de workspace. Lateral de Mensagens diretas: Buscar e Abrir conversa viram botão secundário, "Nenhum membro disponível." ganha o recuo da lateral e, no rodapé, o nome fica em uma linha com reticências (nome completo no `title`). Nenhuma cor nova.

## Ainda sem versão · Navegação compartilhada em DM, thread e comunidades

A barra superior `Atalhos principais` e a lateral (identidade, lista principal, `<details>` "Mais ferramentas" com o mesmo `talkbyte-tools`, rodapé com perfil, engrenagem e Sair) agora são helpers únicos em `views.ts` (`topNav`, `toolsDetails`, `sidebarFooter`) usados por workspace, Mensagens diretas, thread e sala de comunidade; `aria-current="page"` marca Mensagens diretas na DM e Comunidades na sala. Comunidades continuam isoladas: a barra não traz Mensagens diretas, e "Mais ferramentas" só lista Bloqueados, Leitor RSS (da conta) e o link já existente para o workspace; sem Workspaces, convite, dispositivos ou acesso, e nenhuma consulta nova. A sala de comunidade ganhou gaveta no celular (Menu, Fechar, Escape devolve o foco, "Ir para a conversa"), no lugar do bloco empilhado que escondia as salas. O subtítulo do rodapé passou de "Perfil e pessoas" para "Perfil" (o nome acessível do link continua "Perfil e pessoas"), sem corte ao lado da engrenagem. Nenhuma cor alterada. Teste: `tests/nav-everywhere-http.test.ts`.

## Ainda sem versão · Navegação do workspace (sem trocar cores)

Barra superior do canal com `<nav aria-label="Atalhos principais">`: Mensagens diretas (só com papel de escrita), Feed, Comunidades e Skills, em ícone e rótulo a partir de 56rem, só ícone abaixo disso (nome acessível em texto visualmente oculto e `title`) e alvos de 44px em 390 px, com o nome do canal em reticências. Barra lateral: identidade, Canais no topo e `<details>` "Mais ferramentas" (fechada por padrão, estado em `localStorage` só neste aparelho) com Workspaces, Leitor RSS, Dispositivos, Remote Control, Gerenciar acesso e Aceitar convite, com as mesmas regras de papel. Configurações virou engrenagem no rodapé, ao lado de Sair. Onze ícones distintos (traço 1,75). Transições de 150 ms que respeitam `prefers-reduced-motion` e "reduzir animações". Roteiros `keyboard.py`, `workspaces.py`, `workspace_layout.py` e `posts.py` e o teste `posts-http` passaram a abrir "Mais ferramentas" antes de usar esses destinos.

## Ainda sem versão · Design system (sem trocar cores)

`style.css` ganha escalas em `:root` (nenhuma cor muda, nos sete temas): tipografia `--fs-xs` .8125rem, `--fs-sm` .875rem, `--fs-base` 1rem, `--fs-md` 1.125rem, `--fs-lg` 1.375rem, `--fs-xl` 1.75rem, `--fs-2xl` 2.25rem; espaçamento `--space-1..8` (.25, .5, .75, 1, 1.5, 2, 3, 4rem); raios `--radius-sm` .375rem, `--radius` .625rem, `--radius-lg` 1rem, `--radius-pill`; altura de controle `--control-h` 2.75rem (44px) e `--control-h-sm` 2.25rem; pesos 500/600/700/800. Valores distintos de font-size 28 para 11, border-radius 17 para 7, gap 19 para 8. Breakpoints unificados em 45rem e 56rem. Títulos h1 2xl/800, h2 lg/700, h3 md/600. Botões em sistema único (primário, `.secondary`, `.ghost`, `.danger`; `a.secondary` igual a botão, "Comentários" igual a Curtir/Salvar/Apagar, ações do Feed em `flex-wrap`). Cabeçalho das telas de coluna central com marca sem quebra e navegação em abas (`aria-current="page"` nos links de Feed, Skills e Comunidades; em 390 px a nav fica abaixo da marca em linha rolável). Foco com `outline-offset` 3px nos botões. Comunidades: grade de campos e fieldset de Visibilidade com radio colado ao texto. Configurações: temas em grade (15rem) e 2 colunas no celular (altura de 2881 para ~2160 px). Cartões de posts, comunidades, skills, perfil e espaços com mesmo raio e padding. Barra lateral com itens de mesma altura ("Aceitar convite" igual aos demais). Sem dependências, fontes externas ou cores novas.

## Ainda sem versão · Refatoração de Comunidades

`apps/web/src/communities.ts` virou um barril que reexporta os mesmos nomes de `apps/web/src/communities/` (`shared`, `rules`, `queries`, `membership`, `rooms`, `moderation`). Código movido sem reescrita: mesmo SQL parametrizado, mesma ordem de travas e mesmas mensagens; nenhum import externo mudou.

## Ainda sem versão · Acessibilidade por teclado

Roteiro Chromium `tests/browser/keyboard.py` percorre só com teclado login, cadastro, workspace (canal, mensagem, thread, gaveta do menu), mensagens diretas, workspaces, acesso, perfil, configurações ("Só neste aparelho"), Leitor RSS, Feed, skills, comunidades e avisos, em 1280 e 390 px nos temas classic, light e terminal: link de pular, Tab em ordem de documento, foco visível e nunca coberto, nenhum controle inalcançável, `<details>` com Enter e Espaço, Escape na gaveta, foco devolvido após o diálogo de confirmação e anúncios com `role`. Correções: telas sem `nav` (workspaces, acesso, dispositivos, Remote Control, Leitor RSS, perfil, configurações, thread), região de opções da thread e conversas diretas sem nome acessível e, em 390 px, região de opções da sala da comunidade encoberta por rolagem aninhada. Teste `tests/a11y-static.test.ts` valida o HTML de todas as telas (rótulos, nomes, alt, um h1, landmarks, ids únicos, sem tabindex positivo).

## Ainda sem versão · Temas: Só neste aparelho, Terminal e assinatura Cezbyte

Configurações ganha a seção "Só neste aparelho": tema, tamanho da fonte (padrão, grande, maior), densidade (confortável, compacta) e animações (seguir o sistema ou reduzir), guardados só no navegador (`localStorage`, nada vai ao servidor) e com botão "Voltar a seguir a conta". `appearance.js` roda no `<head>` antes do CSS (sem script inline, compatível com a CSP) e valida tudo contra listas fixas. Novo tema Terminal (preto puro, amarelo e vermelho, fonte monoespaçada) com migração 1020 apenas para a restrição `account_theme_check`. Teste de contraste WCAG para os 8 temas concretos (`tests/theme-contrast.test.ts`), roteiro Chromium de zoom de 200% e 390 px. Rodapé "Feito por Cezbyte" com a logo em `apps/web/public/brand/cezbyte.png`, servida e exibida só se o arquivo existir, sobre selo claro para manter o contraste nos temas escuros.

## Ainda sem versão · Repertório de skills

Catálogo em `/skills` para skills no formato de Agent Skills (pasta com `SKILL.md` e arquivos de texto): versões imutáveis com sha256 por arquivo e do pacote, licença obrigatória de lista fechada SPDX, recusa de binários e caminhos perigosos, visibilidade privada, por link ou pública, busca e filtro por ferramenta, diferença entre versões, denúncia com moderação, limite por hora e exportação arquivo a arquivo (mais manifest.json) idêntica byte a byte. Nada é executado nem instalado. Migração 1019, testes em PGlite, PostgreSQL e Chromium.

## Ainda sem versão · Feed próprio

Rede social para devs em `/posts`, separada do leitor RSS (agora "Leitor RSS" no menu): publicações com tópico e bloco de código, abas Seguindo, Tópicos e Recentes com cursor estável, curtir, comentar, salvar, seguir, denunciar, bloqueio, limite por hora e suspensão do Feed, com moderação por contas configuradas. Migração 1018, testes em PGlite, PostgreSQL e Chromium.

## Ainda sem versão · Comunidades

Catálogo com busca por tema, linguagem e idioma; criação pela tela (por exemplo, **Dev com SI**); entrada pública ou por aprovação; salas (até 20); papéis dono, moderador e membro; denúncias sigilosas com decisão única; silêncio temporário, remoção, expulsão e histórico de moderação; bloqueio pessoal; limite de mensagens por minuto e bloqueio de links na primeira hora da conta. Expulsão e bloqueio encerram o SSE na hora. Migração 1016, testes em PGlite, PostgreSQL e Chromium.

## Ainda sem versão · Integração na main

A pilha #17–#50 entrou na `main` pelo PR #55, com upgrade validado a partir da main antiga, da Preview 4 e da Preview 7.

## Ainda sem versão · Identidade

O [PR #48](https://github.com/Zybyte0retr0/VibeSaaS/pull/48) acrescenta a reserva de nomes semelhantes e preserva as contas antigas. Cadastro e perfil explicam o apelido, o usuário e o código copiável. A busca respeita a visibilidade escolhida pela pessoa. Novos testes cobrem concorrência, colisões, privacidade e migração nos dois bancos.

## 0.1.0-preview.7 · Rascunho

O cadastro pode abrir enquanto a tela de login ainda carrega. A janela aguarda a nova página local dentro do mesmo prazo. O [teste offline](docs/TESTES_DESKTOP.md) atrasa o CSS, abre a conta e verifica a mensagem após reiniciar.

## 0.1.0-preview.6 · Rascunho bloqueado

Preservado para comparação. Não distribuir devido à falha de abertura corrigida na prévia seguinte. [Testes do desktop](docs/TESTES_DESKTOP.md).

- **Inicialização e dados.** A janela passa a mostrar o progresso da abertura. O banco roda em uma thread separada, com limite de espera na inicialização. Uma reserva por diretório protege o perfil contra uma segunda abertura por processos compatíveis.
- **Conversas.** Busca de canais pelo teclado, agrupamento por prefixo e blocos de código com botão de cópia. Menções dentro de código deixam de receber destaque.
- **Feed e dispositivos.** No desktop isolado, a interface permite copiar o endereço de uma publicação e orienta a usar o servidor web para parear o Bridge. A confirmação de remoção também cobre seções atualizadas após uma importação.
- **Windows.** O desinstalador em preparação usa a lista de arquivos do pacote para preservar o perfil. A remoção e a reinstalação ainda precisam de teste nativo.

- **Correção do Feed.** Favoritar e desfavoritar preservam o aviso de importação e a posição de leitura. Antes, a página encolhia 40 px no ensaio móvel.

## 0.1.0-preview.5 · 2026-12-12

[Rascunho com hashes verificados](https://github.com/Zybyte0retr0/VibeSaaS/pull/45#issuecomment-7660992589) · [Reproduzir a regressão](HANDOFF.md#preview-5--rolagem-e-leitura)

- A prévia mantém a interface da Preview 4. O teste agora usa a roda do mouse para alcançar o último canal e o botão de criação em 1024 × 640. Verifica que a lateral e o histórico rolam de forma independente, que o campo de envio fica visível e que a página não ganha rolagem horizontal.
- Uma mensagem recebida enquanto se lê o histórico deve manter a posição e o rascunho. O teste aciona o aviso, confere a última mensagem e verifica que o rascunho continua intacto.
- Em janela estreita, o teste verifica a abertura e o fechamento da gaveta com Escape e a devolução do foco ao menu. Os ensaios usam Chromium em Linux. Touchpad físico e instalação nativa continuam pendentes.

## 0.1.0-preview.4 · 2026-12-12

[Baixar a Preview 4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4) · [PR #43](https://github.com/Zybyte0retr0/VibeSaaS/pull/43) · `77206a3`

- **Janela e navegação.** Em uma janela de 1024 × 640 com 21 canais e 24 mensagens de teste, a página ocupava 3.076 pixels de altura. Agora ocupa 640. A lateral e o histórico rolam separadamente, mantendo o campo de envio à vista. Em janelas estreitas, Escape fecha o menu.
- **Leitura de mensagens.** Ao trocar de canal na mesma aba, a conversa recupera a posição de leitura e o rascunho. Ao chegar uma mensagem enquanto você lê o histórico, um indicador avisa sem deslocar a leitura. Mensagens do mesmo autor aparecem agrupadas e as menções ganham destaque.
- **Feed.** A leitura fica separada da gestão de fontes RSS e Atom. É possível favoritar sem recarregar a página, corrigir XML inválido e tentar importar novamente.
- **Dispositivos.** No servidor web, o código de pareamento aparece em grupos, com opção de copiar e prazo informado pelo servidor. A tela acompanha a conexão e pede confirmação antes de revogar o acesso. O aplicativo desktop continua isolado de clientes externos.
- **Validação.** O Chromium no Linux cobriu três tamanhos de janela e zoom de 125%. O Electron extraído do DEB passou por cadastro, envio, conexão em tempo real e abertura do Feed sem interface gráfica. Falta testar a instalação nativa, começando pelo Windows.

## 0.1.0-preview.3 · 2026-12-12

[Baixar a Preview 3](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.3) · [PR #41](https://github.com/Zybyte0retr0/VibeSaaS/pull/41) e [PR #42](https://github.com/Zybyte0retr0/VibeSaaS/pull/42) · `5a1555a`

- O roteiro de aceitação passou a cobrir instalação sem Node.js, reabertura sem internet, porta 3000 ocupada e persistência de conversas. O plano de integração registrou as dependências até o PR #40.
- O fluxo de publicação passou a baixar os anexos do rascunho e conferir os hashes antes da publicação. A prévia manteve as funcionalidades da Preview 2.

## 0.1.0-preview.2 · 2026-12-12

Os PRs #28 a #40 cobrem a preparação e a documentação desta prévia. Os PRs #28 a #37 incluem melhorias no PostgreSQL, nas permissões e na execução local. O PR #38 gerou os instaladores. Os PRs #39 e #40 documentam a instalação e os testes após a publicação.

O [pré-lançamento privado](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.2) saiu do PR #38, commit `00e7962`, após a [execução 48943922284](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48943922284). O Actions gerou o instalador para Windows (`.exe`), os pacotes para Linux (`.deb` e AppImage) e `SHA256SUMS.txt`. É uma versão de teste sem assinatura. O SmartScreen vai alertar. A instalação nativa ainda precisa de teste.

A execução 48943655900 falhou no Windows pela ausência de unzip. Agora o Windows extrai o ZIP com Expand-Archive após a validação SHA-256. O Linux mantém unzip. A CI passou e os hashes dos três anexos conferem com o manifesto do Actions. Os testes de servidor isolado não cobrem a instalação nos sistemas nativos.

## Instaladores · Preview 2

Electron com Node embutido, NSIS por usuário e Linux x64 em Debian e AppImage. Builds em .github/workflows/desktop.yml no PR desktop/preview-installers. Sem assinatura. O SmartScreen vai alertar. Confira a origem e o SHA-256. Dados do Windows em %APPDATA%/TalkByte. Não execute com privilégios elevados.

## Cadastro · Nome de exibição

Rótulo do apelido no cadastro restaurado como Nome de exibição (apelido), mantendo o nome acessível aos leitores de tela e a identificação do campo original.

## Desktop · Primeira execução privada

O servidor desktop usa o diretório TalkByte no perfil de dados do usuário, banco PGlite e porta dinâmica em loopback. Cada execução exige uma credencial efêmera injetada pelo processo da janela. B a G pausadas.

## B · Checkpoint de identidade

Migração 1006, apelido, usuário único e código público de 11 caracteres. Cadastro, edição e busca exata com descoberta opcional. Etapa B pausada por prioridade do instalador.

## A · Conversas de IA e avisos

Registro local de adaptadores e conversas privadas por dispositivo e modelo. A sala de limites recebe sinais do Bridge e notifica por consentimento na página. Sem cota real integrada, execução v2 apenas Ollama. O texto continua volátil.

## Em revisão — Convites e remoções com sessão válida

- Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida.

## Em revisão — Especificação de produto

- Registrados fluxos, modelos de dados propostos e critérios de aceite em [PRODUCT_SPEC](docs/PRODUCT_SPEC.md).

## Em revisão — Criação de canais sob revogação

- A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

## Em revisão — Autorização em conversas diretas

- Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem validade na escrita. O envio trava também a conversa.

## Em revisão — Sessão na escrita de canal

- Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

## Em revisão — PostgreSQL local

- Pool opcional por socket privado, com fila limitada, HTTP 503 em indisponibilidade e ensaio de carga e recuperação. PGlite permanece padrão.

## Histórico de engenharia dos PRs #19 a #24

As versões abaixo identificam etapas internas anteriores aos instaladores. Para baixar um pacote, use as [prévias publicadas](https://github.com/Zybyte0retr0/VibeSaaS/releases). As datas desta seção correspondem à abertura dos PRs em UTC.

### v0.1.0-preview.7 — 12/12/2026 — Recusa de acesso em REPEATABLE READ · [PR #24](https://github.com/Zybyte0retr0/VibeSaaS/pull/24)

- **Atualização** — As travas de sessão e associação identificam o erro de serialização `40001`.
- **Correção** — Após o rollback, a disputa com uma revogação retorna a recusa habitual de acesso e evita o erro HTTP 500. A ordem das travas foi mantida.
- **Testes** — Oito testes passaram no PostgreSQL 17.6, incluindo as disputas em `READ COMMITTED` e `REPEATABLE READ`.
- **CI (CRITICAL-14)** — A verificação confirmou que o workflow já usava apenas `contents: read`, actions fixadas por SHA completo e `npm ci` com o lockfile.

### v0.1.0-preview.6 — 12/12/2026 — Rollback e canais simultâneos · [PR #23](https://github.com/Zybyte0retr0/VibeSaaS/pull/23)

- **Atualização** — Dois testes cobrem a retomada após rollback e a gravação simultânea em canais distintos do mesmo membro.
- **Correção** — A cobertura agora verifica que o rollback libera o próximo escritor sem emitir o evento revertido e que outro canal pode confirmar sua escrita enquanto a primeira transação permanece aberta. O código de produção permaneceu intacto.
- **Testes** — Os sete testes passaram duas vezes no PostgreSQL 17.6 isolado. A suíte local teve 47 aprovações.

### v0.1.0-preview.5 — 12/12/2026 — Ordem das mensagens no SSE · [PR #22](https://github.com/Zybyte0retr0/VibeSaaS/pull/22)

- **Atualização** — O envio trava a associação e depois o canal autorizado antes de gerar o ID da mensagem.
- **Correção** — Escritas no mesmo canal aguardam a confirmação anterior. Isso impede que o cursor SSE avance além de uma mensagem ainda pendente.
- **Testes** — O controle sem trava reproduziu a perda. Cinco testes passaram em cada uma de duas instâncias PostgreSQL 17.6, incluindo a retomada pelo leitor de produção.

### v0.1.0-preview.4 — 12/12/2026 — CRITICAL-10 · Revogação de acesso · [PR #21](https://github.com/Zybyte0retr0/VibeSaaS/pull/21)

- **Atualização** — O envio de mensagens de canal trava a associação com `FOR SHARE` na transação de escrita.
- **Correção** — Se a remoção do membro for confirmada primeiro, o canal rejeita a mensagem. Se a escrita obtiver a trava primeiro, a revogação aguarda sua confirmação.
- **Testes** — 50 testes passaram com PostgreSQL 16.15 habilitado. Conexões independentes verificaram as duas ordens em canais, threads e Projects, além do isolamento entre workspaces.

### v0.1.0-preview.3 — 12/12/2026 — CRITICAL-01 · Integração dos checkpoints · [PR #20](https://github.com/Zybyte0retr0/VibeSaaS/pull/20)

- **Atualização** — A composição reuniu instalação, threads, PWA, Projects, privacidade e CI, além do inventário parcial.
- **Correção** — O plano comum de migrações aplica 1003 e 1004 onde faltavam e preserva 1005. Uma trava evita colisões na inicialização simultânea. A validação de origem dos formulários foi unificada.
- **Testes** — Passaram 47 testes Node e seis Python. A validação cobriu três esquemas PGlite e inicialização concorrente, atualização, reaplicação e restauração no PostgreSQL 17.6.

### v0.1.0-preview.2 — 11/12/2026 — CRITICAL-09 e CRITICAL-13 · Execução remota de texto · [PR #19](https://github.com/Zybyte0retr0/VibeSaaS/pull/19)

- **Atualização** — Além da aprovação local, o Bridge exige uma concessão de uso único vinculada à sessão, dispositivo, operação e modelo. Backend e Bridge devem ser atualizados juntos.
- **Correção** — O Bridge reconfirma a autorização após consumir a concessão e exige origem local no Ollama. Aliases remotos, metadados ambíguos e falhas de consulta bloqueiam o envio.
- **Testes** — A CRITICAL-09 registrou 36 testes aprovados, incluindo concorrência, expiração, revogação e reinício. A CRITICAL-13 registrou 41, com nenhuma chamada nos cenários bloqueados e uma chamada local controlada. A interrupção de inferência real permanece sem comprovação.

## Em revisão · protocolo v7.2

- Bridge exige decisão local afirmativa e estado remoto vigente antes de entregar texto ao provedor. Auditoria distingue cancelamento antes do despacho.
- Cadastro, logout e login por formulário nativo funcionam com a verificação estrita da origem.
- Diagnósticos de Ollama, negociação stdio do Codex e medição de inicialização do banco disponíveis para validação local.

## Em desenvolvimento

- Importação manual de Atom, filtro por categoria e exportação privada de favoritos.

- Gestão de fontes RSS, histórico, busca, paginação e favoritos privados.
- Convites de uso único com expiração e revogação. Papéis e isolamento de workspaces compartilhados.
- Entrega de mensagens por SSE e encerramento de conexões após perda de autorização.
- Bridge local com código de pareamento, heartbeat e revogação pelo proprietário. Solicitações de atividade com decisão local, prazo e cancelamento.
- Migrações numeradas, pacote privado multiplataforma e cobertura HTTP para colaboração e dispositivos.
- Sessões de diagnóstico do Bridge com aprovação, histórico SSE, cancelamento e revogação ativa.
- Feed privado com importação manual de RSS, validação de XML e deduplicação por conta.
- Adaptador Ollama experimental com detecção, aprovação local de uso único e streaming de texto limitado.
- Geração remota experimental com aprovação local, resposta via SSE e aborto do transporte após cancelamento ou revogação.
- Execução da suíte a partir dos fontes TypeScript da branch corrente, sem descobrir arquivos residuais em dist.
- Auditoria durável de sessões remotas, transições atômicas e recuperação após reinício, com conteúdo privado em memória.
