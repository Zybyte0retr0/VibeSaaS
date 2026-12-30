# Estado do projeto

Ir para…, status, silenciar, salvos e não lida (migração 1082, `claude/ideias-slack-discord`): tudo é da própria conta, com o acesso conferido na consulta. Verificado com PGlite, PostgreSQL 16 e Chromium 1280 e 390 px. Limites: silenciar mexe no contador do painel e na marca "Novas" (as mensagens de canal e diretas não disparam notificação nem push hoje); thread não tem ponto de leitura, então não há "não lida" em resposta; o evento para outras abas só chega a quem está com uma conversa aberta; status não muda ao vivo nas telas abertas; comunidades ficam fora de silenciar, salvar e não lida. Falta Windows, celular físico e leitor de tela real.

Foto de perfil (migração 1080, `claude/foto-perfil`): envio e remoção em Perfil; PNG, JPEG, WebP e GIF reconstruídos sem metadados (JPEG mantém só a orientação); GIF até 3 MB e foto parada até 1 MB, com as fotos grandes reduzidas no navegador antes do envio; GIF animado aparece parado, com o quadro animado em endereço próprio para a ligação. Visível a quem divide workspace, comunidade ou conversa direta, ou vê a pessoa no Feed; bloqueio esconde nos dois sentidos, com o mesmo 404 de "sem foto". Verificado com `tests/photos.test.ts` e `tests/browser/photos.py` (1280 e 390 px); falta Windows e celular físico. Na ligação, a foto animada só se mexe enquanto a pessoa fala (`tests/browser/voice_call_photo.py`).

Ligação de voz (`claude/ligacao-voz`, sem migração): canal e conversa direta, WebRTC em malha (6 pessoas), sinalização em memória autorizada a cada operação e revalidada a cada segundo, microfone só em `/call/room`. Verificado com PGlite, PostgreSQL 16 e Chromium com microfone falso (2 e 3 contas, 1280 e 390 px). Falta Windows, app instalado, celular, redes diferentes. Ver [LIGACAO](LIGACAO.md).

Ações das mensagens nas Comunidades (`claude/botoes-mensagem`, sem migração): sala e fio usam a barra/folha dos canais; em repouso ficam contagens, "N respostas" e, no toque, o "⋯". Verificado em Chromium 1280 (mouse e teclado) e 390 px com toque; falta celular físico e leitor de tela real.

Ensaio de atualização (`claude/ensaio-atualizacao`, sem migração): `tests/upgrade.test.ts` recria o esquema até a 1072 (as migrações publicadas não mudam), grava linhas nos formatos antigos e confere atualização e restauração. Comandos de manutenção exigem banco existente.

Convidado vencido (migração 1073, `claude/seg-convidado-vencido`): `workspace_access` ignora associação de convidado com prazo passado, então HTTP, SSE e escritas negam no instante do vencimento; a varredura continua apagando a linha. Rebaixar para convidado exige prazo de 1 a 365 dias. Consulta nova que autorize por workspace deve usar a view, não `membership` direto.

Host e origem (`claude/seg-origem`): o `Host` é validado antes da autenticação (421); a partida recusa origem pública `http` fora da rede local e escuta pública sem `https`. Acesso pela rede por nome usa `TALKBYTE_ALLOWED_HOSTS`.

Limites de taxa e de conexões (`claude/seg-abuso`, sem migração): escritas por conta com 429, `Retry-After` e texto preservado; baldes separados por finalidade antes do login, contando falhas; credencial válida não é bloqueada por falhas alheias; sessão conferida antes da fila dos fluxos ao vivo e teto global. Verificado com `tests/rate-limits.test.ts` (PGlite). Limites em memória, por processo.

Credenciais (migração 1077, `claude/seg-credenciais`): senhas em scrypt N=2^17 versionado com fila; códigos de recuperação de 80 bits com geração de novos; token do Bridge com rotação automática, janela de 5 minutos, revogação por reuso e validade de 90 dias sem contato. Verificado com PGlite e PostgreSQL 16 local; falta Windows (DPAPI e substituição atômica) e desktop em PC modesto. Ver REMOTE_PROTOCOL e SECURITY_AUDIT.

Feed, parte 2 (migração 1072, `claude/feed-social-2`). Avisos (`feed-notices.ts`) gravados na transação da ação, um por pessoa por ação (resposta, depois comentário, depois menção), nunca para si, entre bloqueados ou com a preferência desligada; curtida, reação, seguir e menção são únicos por índice parcial e desfazer remove o não lido. Lista e contador usam o mesmo predicado; o contador é contado até 100 nas páginas com o item Feed e a cada 3 s no canal `/posts/events` (só o número, sessão conferida). Bloqueio do Feed nos dois sentidos (`feed-visibility.ts`), com trava consultiva por par de contas para que seguir e aviso não nasçam depois do bloqueio. Busca sem total, com `statement_timeout` de 5 s, 30 por minuto por conta e termo de 3 a 80 caracteres; o termo não vai a log nem auditoria. Testes: `tests/feed-notices.test.ts`, `tests/browser/feed_people.py`. Limites: o limite de busca é em memória (um processo); uma resposta sob comentário de pessoa bloqueada fica escondida junto, mas os totais podem contá-la; bloquear a moderação esconde dela a publicação no Feed (a fila e o print denunciado continuam visíveis); sem `pg_trgm` a busca varre a tabela; bloqueios anteriores das Comunidades passam a valer nos dois sentidos no Feed. Consentimento: `discoverable` (v1) só dá busca e perfil por usuário ou código exato; `feed_people` (v1, desligada) dá busca por parte do nome, listas para terceiros e menção, só junto da primeira (`privacy.ts`, `saveDiscovery`). Retirar vale na hora; termo sem aceite responde igual a inexistente.

Desempenho e envio confiável (`claude/desempenho-envio`, migração 1078): chave de envio por formulário em canal, thread e direta, única por autor e destino; o resumo do texto sai do banco ao editar, apagar, vencer a retenção ou excluir a conta (não há remoção por moderação nessas três tabelas); rascunho em `sessionStorage`; cursor no catálogo de comunidades e em Fontes; `getViewer` carrega só o workspace ativo, sem cache; "última mensagem" força o índice da sala (canal parado varria a tabela); não lidas do painel com teto de 100. O parâmetro `v` de `/messages` continua opcional: é aviso de página desatualizada, e a autorização é refeita no banco com ou sem ele. Verificado com PGlite, PostgreSQL 16 e Chromium 1280/390 px; falta Windows. Fora: chave de envio em comunidades, "mensagens anteriores" no canal e na sala.

App de computador com o Bridge (`claude/desktop-completo`, sem migração): pareamento e cada mensagem confirmados em janela do processo principal, fora do alcance da página; chat por IA e avisos testados no Electron do Linux com Ollama falso; ligar exige senha (e código com 2FA) e a credencial troca sozinha, sem afetar o Bridge de terminal do mesmo computador. Falta Windows, EXE e modelo real.

Feed como rede social de devs (migração 1071, `claude/feed-social`): tipos Projeto, Erro e Pedido de conselho, um print por publicação (`feed-images.ts`, sem dependência: PNG, JPEG e WebP reconstruídos sem metadados, até 5 MB e 40 megapixels), reações, edição própria, denúncia de comentário com o trecho visto, máscara de segredos e dados pessoais no texto e aviso ao vivo por SSE (`feed-live.ts`, só contagens, sessão conferida a cada passada, canal do fluxo único `/mux/events`; teto por conta de 16 canais pelo fluxo único e 6 conexões diretas). Visibilidade: contas do servidor; nenhuma consulta lê tabelas de workspace ou comunidade. Testes: `tests/feed-social.test.ts`, `tests/browser/feed_social.py`. Limites: os prints ficam em `<dados>/feed-images` e não entram no backup do banco; rotação EXIF é perdida (foto de celular pode aparecer deitada); vários processos sobre o mesmo PostgreSQL precisariam de pasta compartilhada; JPEG e WebP são conferidos pela estrutura, não decodificados.


Várias abas e Bridge contínuo (`claude/abas-e-bridge-continuo`, sem migração): um fluxo SSE por navegador (`/mux/events`, SharedWorker; um por aba sem ele) no lugar de um `EventSource` por recurso, e `talkbyte-bridge start MODELO` atendendo em sequência com aprovação a cada mensagem. Reproduzido na `main`: a quarta aba não carregava. Verificado com PGlite, PostgreSQL 16 local e Chromium 1280/390 px (5 abas); falta Windows, celular, modelo real e o app desktop. Ver HANDOFF.

Vários adaptadores no mesmo computador (migração 1070, `claude/varios-adaptadores`): anúncio, execução ativa e campo de protocolo por adaptador; antes o computador tinha um anúncio e uma execução só. Só o Ollama é executável na `main`. Verificado com um segundo adaptador simulado (PGlite, PostgreSQL local e Chromium 1280/390 px); falta #132/#133 sobre esta base, modelo real e Windows. Ver HANDOFF.

Chat individual por IA (A3, migração 1067, `claude/chats-ia`): um chat por computador, adaptador e modelo, com lista na lateral, streaming com cursor conferido a cada reconexão, aprovação local, parada, envio sem recarregar e histórico opcional de 7, 30 ou 90 dias (desligado por padrão). Teto de 4 execuções por conta, uma por computador. Verificado com Bridge real e modelo simulado (PGlite, PostgreSQL local e Chromium 1280/390 px); falta teste com modelo real. Ver HANDOFF.

Acabamento das comunidades (migrações 1063 e 1064, `claude/acabamento-comunidades`): Reações nas mensagens das salas e nas respostas de fio das comunidades (as mesmas seis do canal), ao vivo, só com contagens; denúncia de respostas de fio (mesma fila de moderação); título do canal inteiro em 390 px; tabelas de privacidade, auditoria e poderes do administrador empilhadas em tela estreita. Migrações 1063 (`community_reaction`, `community_reply_reaction`, colunas `reaction_changed_at` em `community_message` e `community_reply`, índice único `(community_id, id)` em `community_reply`) e 1064 (`community_report.reply_id`, CHECK de alvo único e índice de denúncias abertas recriado com a resposta). `communities/reactions.ts`: `toggleCommunityReaction` (sessão → taxa advisory `community.react` → associação FOR SHARE → sala FOR UPDATE → linha do alvo FOR UPDATE; silenciado 403, expulso/saiu/fora/removido/autor bloqueado 404), contagens sem as pessoas que o leitor bloqueou, reações apagadas junto com a mensagem ou resposta removida. LiveHub: `reactionDelivery` (evento `reactions`, cursor `(reaction_changed_at, id)`, só contagens). `POST /communities/:id/reactions`, `community-reactions.js`. Exportação (`community_reactions`, `community_reply_reactions`), exclusão de conta e `compliance/lgpd/fields.json`. Denúncia de resposta: `reportCommunity({reply})`, fila com trecho, decisão `delete-message` remove a resposta e a trilha grava `delete-reply`. Visual: `menu` com rótulo recolhível, `.top-nav` encolhe antes do título (`style.css`), `stack-tables.ts` acrescenta `data-label` e papéis ARIA às `.privacy-table` e o CSS empilha as linhas até 45rem. As tabelas de comunidade não estão sob RLS escopado (`row-security.ts` só lista tabelas de workspace): nenhum GRANT novo foi necessário. Teste: `tests/community-reactions.test.ts`, `tests/community-reactions-http.test.ts`, `tests/stack-tables.test.ts`; o teste de tempo real do fio (`tests/community-threads.test.ts`) agora espera a condição com prazo de 30 s em vez de ticks fixos.

LGPD fase 8 (migrações 1060–1062, `claude/lgpd-fase8`): limite de senhas por conta no banco (`login-limit.ts`; 10 erros em 15 min, espera de 30 s dobrando até 15 min só para aparelhos sem dispositivo lembrado nem passkey; alerta `login_limit`), painel `/settings/integrations` e política de IA em `/workspace-privacy#ai` (`integrations.ts`, regra `talkbyte_device_allows` aplicada no despacho; sem subagente no Bridge) e RLS opcional nas escritas de edição e exclusão (`scoped-rls-fase8.sql`, papel `talkbyte_integration`). Migrações reservadas a outra tarefa: 1055–1059.

Threads nas salas de comunidade (migração 1055, `claude/threads-pins`): responder a uma mensagem da sala em fio próprio (`/communities/:id/rooms/:sala/threads/:mensagem`), até 1000 respostas por fio, 2000 caracteres, ao vivo pelo LiveHub (conexão `cthread`, cursor composto `(changed_at, id)` para edição e remoção, respostas novas por id, contagem `replies` na sala), presença e digitando, edição e remoção das próprias respostas (120 por hora), moderação valendo (silêncio e expulsão impedem escrever, dono e moderadores removem por hierarquia com trilha `delete-reply`, bloqueio esconde), cota de envio única com as mensagens da sala (12 por minuto), exportação (`community_replies`), exclusão de conta e inventário de dados. Tabelas próprias: nenhuma consulta lê workspace. Mensagens fixadas (migração 1056): dono e administrador fixam até 5 por canal (`POST /messages/pin`, evento `updated` com `pinned`, trilha `message.pin` e `message.unpin` em `audit_event` sem conteúdo) e dono e moderador até 5 por sala de comunidade (`POST /communities/:id/rooms/:sala/pins`, evento `pins`, trilha em `community_action`); lista no topo, ao vivo; apagar a mensagem desafixa. Reações em comunidades ficam de fora.

Reações em mensagens (migração 1054, `claude/reacoes`): seis reações fixas (curtir, amei, engraçado, comemorar, estou vendo, feito) em mensagens de canal, respostas de thread e conversas diretas, com contagem ao vivo pelo evento `updated`, `POST /messages/react` (só quem escreve; 60 por minuto por conta; mesma negativa para inexistente, apagada e sem acesso), exclusão junto com a mensagem (gatilho) e com a conta, exportação e inventário de dados. Comunidades ficam de fora. O teto de 120 edições por hora passou a contar `edited_at` e `deleted_at` (reações movem `changed_at`).
## Backup automático e restauração · `claude/backup-automatico`

Banco local (PGlite): cópia diária e antes de migrar, retenção, restauração pelo app, pelo diálogo de falha e por `scripts/backup.mjs`. Testes em `tests/backup.test.ts`. Sem migração. Limites: a cópia fica no mesmo computador; não testado no Windows. Contrato em [BACKUP](BACKUP.md).

## Mensagens mais antigas · `claude/mensagens-antigas`

Histórico paginado por cursor (`before`) em canal, thread, conversa direta, sala e fio. Testado em PGlite e PostgreSQL (`tests/older-messages.test.ts`) e em Chromium a 1280 e 390 px com 700 e 5.000 mensagens fictícias. Sem migração.

## Recuperação de conta sem e-mail (migração 1079)

Feito: chave da pessoa, "Perdi o acesso", troca com espera e código do responsável por linha de comando (`tests/recovery.test.ts`, PGlite e PostgreSQL). Falta: teste do dono no Windows. Limitações em [RECUPERACAO_DE_CONTA](RECUPERACAO_DE_CONTA.md).

## Proteções para conta comprometida · `claude/seg-conta-comprometida`

Migração 1074. Reautenticação para parear Bridge e conceder administrador, revogação ampla na troca de senha, fim da janela de 7 dias da 2FA e encerramento das outras sessões ao mudar 2FA ou passkeys. Celular ligado não executa essas ações nem perde a restrição na disputa com elas. Validado em PGlite, PostgreSQL 16 descartável e Chromium (1280 e 390 px); falta o teste do dono no Windows. Limitações em SECURITY_AUDIT.

## Acabamento das telas

Ações de mensagem compactas, links em mensagens, arquivo `.xml` nas Fontes e estados vazios. Verificação em `tests/message-links.test.ts`, `tests/ux-polish.test.ts` e `tests/browser/ux_polish.py`. Falta teste em celular e Windows reais.

## Operação e qualidade (22/12)

`claude/operacao-qualidade`, sem migração: fonte única da versão do desktop, sondas de saúde, prazos HTTP, páginas 401/404, hash das migrações e correção dos roteiros de navegador que falhavam na `main`. Limitações: pacotes montados pelo fluxo ainda sem teste nativo no Windows; roteiros de navegador continuam fora do CI; sem canal de relato de segurança (decisão do dono).

## Integração revisada dos rascunhos #112–#115

Revisão de segurança dos rascunhos da fase 8 (2FA e dispositivos, ordem das skills no PostgreSQL, RLS opcional por papel e leitura SSE com RLS) e aproveitamento do que passou. Mantidos: [isolamento opcional por papel](LGPD_FASE8.md), indicador de controle remoto e revogação em lote, dicionário de 543 campos (somente metadados do esquema), ordem das skills, ajuste do teste Chromium. Removidos: teste do instalador no Windows da CI, criação de rascunhos das prévias 8 a 11 e troca de versão do desktop. Sem migrações novas (a última continua 1052). LGPD-060 segue parcial e a RLS segue desligada por padrão.

## 2026-12-12 · Estado dos instaladores

A Preview 4 é a última publicada. A Preview 5 está em rascunho com [hashes conferidos](https://github.com/Zybyte0retr0/VibeSaaS/pull/45#issuecomment-7660992589). A Preview 6 falhou ao abrir o cadastro durante o carregamento e deve permanecer em rascunho. A Preview 7 corrige a corrida e também exige autorização do dono para publicação. Consulte o [PR #46](https://github.com/Zybyte0retr0/VibeSaaS/pull/46) para os resultados do empacotamento e o [PR #47](https://github.com/Zybyte0retr0/VibeSaaS/pull/47) para recuperação.

O Electron Linux passou na reabertura sem internet e com a porta ocupada. O Chromium 156 passou no ensaio ampliado, incluindo a correção da altura do Feed e a seleção inequívoca do botão de revogação. [Evidências e limites](TESTES_DESKTOP.md). Falta validar os instaladores nativos.

Lease dos jobs de agente (migração 1028): cada instância PostgreSQL tem id aleatório; `agent_job` ganha `owner_instance`, `lease_until` e `epoch`. Renovação a cada 10 s (lease 30 s), recuperação de lease vencido na abertura e na varredura, e escritas de resultado com fencing por dono e lease. PGlite inalterado. Evidência em `tests/agent-lease.test.ts`.

A base de interface é a [Preview 4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4). Os quatro anexos são o EXE, o DEB, o AppImage e o manifesto SHA-256. O [histórico de mudanças](../CHANGELOG.md) distingue as versões disponíveis das alterações em teste local.

| Entrega | Origem | Evidência |
| --- | --- | --- |
| Preview 3 | [#41](https://github.com/Zybyte0retr0/VibeSaaS/pull/41) e [#42](https://github.com/Zybyte0retr0/VibeSaaS/pull/42) · `5a1555a` | [CI](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48989495482) e [conferência dos anexos do rascunho](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48989495442) |
| Preview 4 | [#43](https://github.com/Zybyte0retr0/VibeSaaS/pull/43) · `77206a3` | [CI](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48995902454) e [empacotamento Windows e Linux](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48995902450) aprovados |

Na revisão da documentação, repetimos lint, tipos, build e testes sobre o código de `77206a3` em uma árvore isolada. A suíte padrão teve 51 aprovações, 12 casos condicionais pulados e nenhuma falha. No Chromium 156 em Linux, `tests/browser/workspace_layout.py` confirmou navegação, posição de leitura, rascunho, envio, SSE, Feed, pareamento web e revogação.

**Limites do ensaio.** A execução anterior do Electron extraído do DEB usou perfil isolado e modo sem interface gráfica. A instalação pelo sistema operacional continua pendente. Primeiro execute o [roteiro no Windows](../HANDOFF.md#roteiro-de-aceitação-no-windows) e depois valide o DEB e o AppImage no Linux.

## 2026-12-12 · Preview 2 publicada para testes

O [pré-lançamento privado](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.2) saiu do PR #38, commit `00e7962`, após a [execução 48943922284](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48943922284). O Actions gerou EXE, DEB, AppImage e `SHA256SUMS.txt`. É uma versão de teste sem assinatura. O SmartScreen vai alertar. A instalação nativa ainda precisa de teste.

A execução 48943655900 falhou no Windows pela ausência de unzip. Agora o Windows extrai o ZIP com Expand-Archive após a validação SHA-256. O Linux mantém unzip. A CI passou e os hashes dos três anexos conferem com o manifesto do Actions. O appimagetool avisou que faltam metadados opcionais do AppStream. Os testes de servidor isolado não cobrem a instalação nos sistemas nativos. O servidor da prévia não aceita acesso do Bridge externo.

## Instaladores · Preview 2

Electron com Node embutido, NSIS por usuário e Linux x64 em Debian e AppImage. Builds em .github/workflows/desktop.yml no PR desktop/preview-installers. Sem assinatura. O SmartScreen vai alertar. Confira a origem e o SHA-256. Dados do Windows em %APPDATA%/TalkByte. Não execute com privilégios elevados.


## Cadastro · Nome de exibição

Rótulo do apelido no cadastro restaurado como Nome de exibição (apelido), mantendo o nome acessível aos leitores de tela e a identificação do campo original.

Base #36. O formulário Chromium falhava ao localizar Nome. Após a correção, Chromium Linux passou em cadastro, logout, login, foco, manifesto, SSE e fallback offline sem cache privado. A pilha anterior passou nos onze casos de concorrência e no ensaio de carga PostgreSQL.

## Desktop · Primeira execução privada

O servidor desktop usa o diretório TalkByte no perfil de dados do usuário, banco PGlite e porta dinâmica em loopback. Cada execução exige uma credencial efêmera injetada pelo processo da janela. C a G pausadas.

Base #35. Servidor compilado em Linux, sem rede externa, porta 3000 ocupada, diretório de instalação somente leitura e perfil temporário vazio. Cadastro, criação de canal, convite, mensagem pública no canal e direta, logout, reinício, novo login e histórico passaram. Acesso sem credencial recusado. Lint, tipos, build, 51 testes padrão e seis testes Python passaram. A regressão de rótulo no teste de formulário Chromium segue para PR separado. Não testado no Windows.

## B · Identidade

O [PR #48](https://github.com/Zybyte0retr0/VibeSaaS/pull/48) parte do #46, que já inclui a 1006 do #35. Nomes de usuário passam por NFKC, restrição ao alfabeto ASCII e minúsculas. O índice único cobre a forma canônica. A 1007 reserva também as equivalências `0/o` e `1/i/l` em cada gravação. Contas antigas mantêm seus vínculos e grafias. Se já havia variantes, a reserva permanece até a última sair. A regra não cobre toda semelhança possível entre fontes.

O apelido pode se repetir e aparece no chat. A lista local em português e inglês verifica palavras e fragmentos, com limites para disfarces inéditos. O código público fixo tem 11 letras ou algarismos aleatórios. O cadastro tenta até cinco códigos em colisões, sem repetir outros erros de unicidade.

A busca é exata, autenticada e limitada a 15 consultas por conta por minuto no processo. A descoberta começa desligada. A projeção pública contém somente usuário, apelido e código. A validação também omite apelidos legados com padrões de contato detectáveis.

Em 13/12/2026, lint, tipos e build passaram. A suíte padrão teve 58 aprovações e 15 testes condicionais, executados separadamente em PostgreSQL 17.6 descartável. Os 14 testes de concorrência e migração e o teste do pool passaram. Chromium 156 confirmou cadastro e login, cópia de código, alteração de visibilidade, busca nos dois modos e apelido no chat. Os testes de layout e PWA também passaram.

## A · Conversas de IA e avisos

**Celular ligado ao computador (A2, migração 1069, `claude/celular-computador`).** Código e QR locais, Permitir no computador, lista com revogação e escopo por computador nos chats e avisos. Verificado com dados sintéticos (PGlite, PostgreSQL 16 e Chromium a 1280 e 390 px, com o endereço de rede da máquina). Só rede local, aprovação no terminal, sem celular físico. O vínculo restringe e não substitui a autenticação.

**Avisos de limite (A4, migração 1068, `claude/avisos-limite`).** Persistentes por conta, sala ao vivo por SSE, preferências, lembrete estimado opcional e Web Push sem corpo (desligado por padrão). Verificado com sinais sintéticos (PGlite, PostgreSQL 16 e Chromium 1280/390 px). Sem fonte real de cota, sem teste de push real e sem notificação nativa no desktop. O parágrafo abaixo descreve a base anterior.

Registro local de adaptadores e conversas privadas por dispositivo e modelo. A sala de limites recebe sinais do Bridge e notifica por consentimento na página. Sem cota real integrada, execução v2 apenas Ollama. O texto continua volátil.

Base #33. Registro, eventos atrasados, duplicação, isolamento e autorização testados com adaptador sintético. Fluxo HTTP, cancelamento e revogação na suíte de 49 testes. Doze condicionais pulados. Chromium Linux em 360 e 1280 px verificou largura e separação dos formulários. Faltam fontes oficiais de limite, execução de outras ferramentas e ensaio entre dispositivos.

## Incremento Feed v6.4

O Feed importa Atom e RSS por colagem, filtra publicações por categoria e exporta favoritos privados em JSON paginado. O servidor continua sem baixar URLs.

## Incremento Feed v6.3

O Feed oferece fontes manuais categorizadas, histórico de importações, favoritos, busca, paginação e remoção de fontes com preservação de publicações existentes. As operações são privadas por conta e preservam o parser RSS seguro. Este incremento parte diretamente do PR #4, sem depender do adaptador experimental.

## Implementado e verificado

A fundação Node.js 24, TypeScript, HTML no servidor e PGlite continua funcional. O cadastro cria um workspace pessoal associado a uma organização. Contas podem participar de outros workspaces por convite. O proprietário gera e revoga convites e membros. Administradores criam canais, membros trocam mensagens e convidados podem ler.

O SSE entrega mensagens do canal por ordem de ID, recupera eventos a partir do cursor e revalida o acesso a cada consulta. Presença e digitação (canal e DM, opcionais, em memória, migração 1033) e a contagem de não lidas existem; notificações sem conteúdo sensível seguem pendentes. O Bridge local usa conexões de saída para pareamento, heartbeat e revogação. O primeiro fluxo com decisão local registra confirmação ou recusa de atividade e bloqueia solicitações canceladas, expiradas ou de dispositivos revogados.

As migrações numeradas preservam dados existentes. O contrato de persistência permite implementar outro adaptador sem alterar as rotas. PGlite permanece padrão. O adaptador PostgreSQL opcional tem validação sintética local. Ainda faltam qualificação operacional e recuperação de backups representativos. O SSE usa polling em intervalos de um segundo e precisa de fanout e avaliação de carga para a produção.

## Qualidade

Lint, análise de tipos, build e testes HTTP incluem colaboração com três contas, convites expirados, revogados e usados, revogação de sessão SSE e pareamento pelo cliente Bridge real. Gitleaks é aplicado no checkout, build e histórico. O Semgrep usa quatro regras locais. A auditoria npm retornou zero vulnerabilidades. O OSV Scanner identificou os pacotes, mas a consulta ao serviço de advisories retornou 403.

## Continuidade

- **Verified** — Fundação, código preservado em Git local, autorização de canais, colaboração, entrega por SSE, Bridge inicial, segurança local e continuação de dados.
- **Verified** — Repositório GitHub privado com a fundação em `main`. O incremento de colaboração foi publicado em `collaboration-bridge` e está no [PR #1](https://github.com/Zybyte0retr0/VibeSaaS/pull/1).
- **Pending** — Sessões remotas e adaptadores, presença, digitação, PWA, feed, integrações externas, scanners complementares e validação de publicação e restauração da configuração Cloud.
- **Implemented** — Configuração do Private Setup e instruções para reproduzir a instalação de uma skill documental auditada.

Consulte [Roadmap](ROADMAP.md), [Segurança](../SECURITY.md) e [Protocolo Bridge](REMOTE_PROTOCOL.md).

A revisão v6.6 usa o [inventário das 150 etapas](MASTER_PROTOCOL_INVENTORY.md), o [plano de integração](PR_INTEGRATION_PLAN.md) e os [critérios de produção](PRODUCTION_READINESS.md) como referências compartilhadas entre branches.

A composição limpa dos PRs #1 a #10 passou em lint, análise de tipos, build e 18 testes. A política de rede do Feed (#11) e o catálogo de provedores (#12) têm CI própria. Os downloads de fontes externas seguem desabilitados nas rotas e o catálogo não inicia sessões de inferência por Codex ou Claude.

## Codex Cloud

O rascunho existente instala com `npm ci --cache /workspace/.talkbyte-npm` e `npm run build` na raiz do checkout. Use Node.js 24, `npm run start` e a rota `/health`. O banco embarcado dispensa variáveis obrigatórias. O processo atual tem apenas portal SSH. A instalação da skill documental pode ser repetida pelo script em scripts/setup.

Para publicar um snapshot, abra **Settings → Codex Cloud → Environments → VibeSaaS**, revise e salve o rascunho e selecione **Publish**. A publicação e a restauração em uma nova tarefa Cloud continuam pendentes.

## Continuidade v6.2

A tela Remote Control e o Bridge suportam sessões de diagnóstico com aprovação local, recuperação de sessão, eventos ordenados, cancelamento, prazo e revogação durante a operação. O teste HTTP valida concorrência na criação, isolamento, rejeição de transições fora de ordem, replay e fechamento do stream quando o dispositivo é revogado. Os PRs #1 e #2 mantêm a ordem de revisão com CI aprovada. A integração com fornecedores de IA continua pendente de adaptação e validação.

O Feed v6.2 importa RSS colado no navegador como fonte privada por conta, deduplica URLs e testa o isolamento e a rejeição de XML inválido. Atualização automática, Atom e integração com X continuam pendentes.

## Continuidade v6.3

Os PRs #1 a #4 permanecem em rascunho e passaram na CI. O próximo incremento contém um adaptador experimental Ollama com detecção, concessão local de texto, NDJSON e abortamento do transporte. Os testes usam respostas controladas. Codex local está instalado, porém sem inferência autorizada para o TalkByte. Ollama está indisponível nesta máquina. Execução de um modelo, integração remota de IA e cancelamento do processo de inferência seguem pendentes.

## Continuidade v6.4

O incremento Remote AI parte do PR #5. O PR #6 continua um ramo independente. A geração remota experimental vincula navegador, backend, Bridge e adaptador Ollama com aprovação local, envio de eventos, SSE, cancelamento confirmado no transporte e revogação durante streaming. O teste usa respostas controladas e mede a interrupção do transporte. Não houve inferência real nesta instância. O estado de geração é volátil por desenho. O próximo teste requer um Ollama autorizado com modelo instalado e medição da interrupção no servidor de inferência.

## Continuidade v6.5

A auditoria de geração é durável no PGlite. Estado e evento são gravados juntos. Prompts e respostas continuam voláteis. A recuperação marca operações ativas como interrompidas em vez de repetir inferência. Os testes HTTP exercitam reinício com banco real, replay, aprovações concorrentes e cancelamento em disputa com conclusão. O Ollama segue indisponível no loopback da máquina. Nenhum modelo foi baixado ou executado.

## Entrega integrada v6.6

A branch integration-v66 reúne os PRs #1 a #16 para continuidade. O Bridge é instalável por usuário no Linux e tem instalador PowerShell e DPAPI aguardando validação no Windows. A comunicação inclui mensagens diretas 1:1 com SSE e autorização reavaliada. O catálogo detecta provedores locais e separa contratos experimentais de execução autorizada. O Feed mantém RSS e Atom manuais. O transporte HTTPS ainda aguarda validação operacional. A validação de esquema e restore no PostgreSQL 17.6 é separada do runtime PGlite. Consulte o plano de integração e CLAUDE.md.

## Incremento crítico v7.2

A distribuição `a60fe77` foi o ponto de partida confirmado. A composição `v70-core` inclui o estado da main e a correção de formulários e despacho no Bridge. A negociação de inicialização do Codex foi exercitada com o binário Linux real e perfil descartável. O diagnóstico Ollama foi implementado e o serviço estava indisponível nesta máquina. Naquele checkpoint, a versão publicada era 0.1.0 Preview 1. Os dois protocolos armazenados usam `%USERPROFILE%` para proteger o nome do perfil Windows.

O catálogo de modelos da plataforma permite escolher Astra ou Sol e o esforço na criação de um subagente. A revisão crítica independente foi solicitada com Astra Ultra. A sessão principal não tem um comando de troca de modelo ou de esforço em andamento. O [HANDOFF](../HANDOFF.md) contém o ponto exato de troca manual.

A medição local da composição v7 anterior a esta correção, com 30 consultas a /health por cenário no Linux x64/Node 24, registrou 2.669 ms até saúde em banco novo e 182 ms na reabertura no mesmo processo. Os RSS medidos foram 488 e 458 MiB. O ensaio usa PGlite e loopback; hardware de referência, navegador e distribuição Windows ainda precisam de medições próprias. Reproduza com `npm run build && node scripts/measure-local.mjs`.

## Revisão v8.0 · CRITICAL-09

Base local `4341845` em `v70-core`, PR #19 sobre `release-platforms-v66`. A migração 1005 usa o intervalo reservado após os checkpoints 1003 e 1004. O diagnóstico do Ollama nesta instância informou serviço indisponível e zero modelos.

A correção `b02d1fe` preserva o protocolo de geração v2 e a aprovação local. Acrescenta consulta após consumo e separa saída nunca iniciada, aborto do transporte e interrupção desconhecida. [Evidência e riscos](CRITICAL_ENGINEERING_REPORT.md). Atualize o servidor e o Bridge juntos. A verificação anterior da migração 1005 aplicou e reaplicou as nove migrações no PostgreSQL 17.6 descartável. A execução desta correção usou PGlite e HTTP controlado.

Linux x64, Node.js 24.22.3. Lint, tipos, build e 36 testes passaram, sem omissões. Gitleaks no índice, artefatos e histórico, Semgrep com quatro regras locais e npm audit sem achados no escopo executado. O diagnóstico local do Bridge foi exercitado sem pareamento. A interface recebeu rótulos de estado, ainda sem ensaio visual específico. A CI remota deve ser conferida no [PR #19](https://github.com/Zybyte0retr0/VibeSaaS/pull/19) pelo SHA do HEAD.

O [protocolo v8.0](PROTOCOL_V80.md) preserva os requisitos com identidade e caminho pessoal substituídos. A [fila de continuidade](CLAUDE_ROADMAP.md) referencia os requisitos anteriores. O pacote de fontes leva somente a árvore versionada e dois prompts ao lado da pasta TalkByte. Gere-o com `python3 scripts/release/source-kit.py ../TalkByte-continuacao.zip` no checkout limpo. Escolha um caminho novo.

### Retomada no Windows

Em uma pasta vazia extraia o ZIP, confira a soma com `Get-FileHash` e abra a pasta TalkByte. A extração não contém histórico Git. Para um clone privado, use estes comandos no PowerShell somente se o destino não existir.

```powershell
Set-Location "$HOME\Projetos"
git clone --branch v70-core https://github.com/Zybyte0retr0/VibeSaaS.git TalkByte
Set-Location TalkByte
git status -sb
git log -1 --oneline
```

Se o clone já existir, confira origem e alterações locais antes de atualizar. Com árvore limpa, use `git switch v70-core` e `git pull --ff-only origin v70-core`. Em caso de divergência, preserve o trabalho e compare revisões antes de integrar. Siga [CLAUDE.md](../CLAUDE.md) para instalar e testar.

## CRITICAL-13 · v70-core

Em `ed2b086`, cada envio Ollama revalida o inventário local e exige roteamento explícito para execução local. [Contrato](REMOTE_PROTOCOL.md) e [testes de regressão](CRITICAL_ENGINEERING_REPORT.md). Sem alteração de esquema, dependências ou permissões. Atualize o Bridge instalado antes de usar a mudança.

Linux x64, Node.js 24.22.3. Lint, tipos, build e 41 testes aprovados, sem omissões. Gitleaks sem achados no índice, histórico e artefatos verificados, Semgrep sem achados em quatro regras locais e npm audit sem vulnerabilidades reportadas. `node apps/bridge/desktop.mjs validate-ollama` informou indisponibilidade. O contrato da versão v0.40.22 foi consultado no código oficial. Nenhum modelo foi baixado e nenhuma inferência real foi executada.

## CRITICAL-01 · Composição dos checkpoints

A revisão `d314113` em `integration/v70-checkpoints` tem pai único `f39c201` do PR #19. A branch original, a main e as seis referências locais foram preservadas. [Origem e reconciliação](PR_INTEGRATION_PLAN.md) · [Riscos e diagnóstico](CRITICAL_ENGINEERING_REPORT.md).

- **Linux x64, Node.js 24.22.3.** Instalação pelo lockfile, `npm run lint`, `npm run typecheck`, `npm run build` e `npm test` passaram. Foram 47 testes Node, sem omissões. O ensaio real CRITICAL-09 ficou fora do escopo. Os testes de contrato do Bridge usam respostas controladas.
- **Persistência.** PGlite temporário reabriu três bases com 1003, 1004 ou 1005 isolada após 1002. O teste `tests/checkpoint-migrations.test.ts` confere preenchimento das lacunas, reaplicação, preservação de registros e isolamento de Projects. A suíte HTTP de threads cobriu papéis, paginação, cursor, CSRF e encerramento do SSE após revogação. PostgreSQL 17.6 validou duas instalações concorrentes no mesmo banco novo, atualização da base do PR #19, reaplicação e restauração com 11 versões. [Reprodução](POSTGRES_COMPATIBILITY.md).
- **Instalação e PWA.** Os ZIPs Linux, Windows e Bridge passaram na política de arquivos, no teste de integridade e nos checksums. A cópia Linux extraída passou por setup com cache local, doctor e inicialização em loopback. Chromium 156 passou no [teste da PWA](PWA.md) com banco temporário, inclusive modo offline sem conteúdo privado. Windows 10/11 e instalação em dispositivos móveis físicos seguem sem validação.
- **Segurança.** Os seis testes Python da política de arquivos passaram. Gitleaks sem achados no índice, histórico pertinente, build e pacotes extraídos. Semgrep aplicou quatro regras locais aos 14 arquivos JS/TS alterados elegíveis. Nenhum achado. npm audit reportou zero vulnerabilidades. As verificações foram direcionadas à composição.

## CRITICAL-10 · Revogação e escrita

A revisão `9db2898` em `critical-10/postgres-concurrency` parte de `f256c23`. PostgreSQL 16.15 local sem TCP, quatro conexões reais e dados sintéticos. Threads e Projects já eram seguros nas duas ordens. Mensagens de canal gravavam após a remoção do membro e agora travam `membership`. [Evidência e riscos](CRITICAL_ENGINEERING_REPORT.md) · [Reprodução](POSTGRES_COMPATIBILITY.md).

- **Linux x64, Node.js 24.22.3.** `npm ci`, lint, tipos e build passaram. `npm test` com `TALKBYTE_PG_PSQL`: 50 testes aprovados. Sem a variável: 47 aprovados e 3 pulados. O ensaio de esquema passou duas vezes em base nova com 11 versões, e o teste de concorrência passou duas vezes nela.
- **Mutação.** Sem o `FOR SHARE` em `projects.ts`, `threads.ts` ou `messages.ts`, os testes das duas ordens falharam.
- **Segurança.** Política de arquivos e `npm audit --audit-level=high` sem achados. Gitleaks e Semgrep não estavam instalados nesta máquina e ficam para a CI do PR.


## CRITICAL-10 · Cursor SSE de mensagens

`critical-10/channel-sse` parte de `70923be` (#21). A revisão `6b185c2` serializa a atribuição dos IDs de mensagem por canal após a trava da associação. Leitor, migrações, PGlite e Bridge permanecem inalterados.

Linux x64, Node.js 24.22.3. Lint, typecheck e build passaram. `npm test` passou em 47 testes com 5 condicionais pulados. Com `TALKBYTE_PG_PSQL`, os 5 passaram duas vezes em PostgreSQL 17.6, com instâncias descartáveis distintas, sem rede e sem portas TCP. No controle, o cursor avançou para 12 e perdeu 11. Com a trava, os pares de processos 255/248 e 241/235 demonstraram espera e a leitura entregou 15 e 16 em ordem nas duas rodadas. [Regressão e limites](CRITICAL_ENGINEERING_REPORT.md).

### CRITICAL-10 — rollback e canais distintos

PostgreSQL 17.6 passou duas vezes nos sete [testes de concorrência](POSTGRES_COMPATIBILITY.md). A trava atual liberou o próximo escritor após rollback e permitiu commit simultâneo em outro canal do mesmo workspace. Nenhuma mudança em produção ou em migrações.

### CRITICAL-10 · Pool local e recuperação

Base `4afb05a`. O [adaptador opcional](POSTGRES_COMPATIBILITY.md) usa uma conexão por transação e descarta conexões com falha. Sem repetição de escritas. Saturação devolveu HTTP 503 em /health e a rota voltou a 200. Um ensaio HTTP adicional com PostgreSQL passou em cadastro, canais, mensagens, isolamento, autenticação e revogação. A suíte padrão manteve PGlite. Lint, tipos, build e 47 testes passaram, com nove condicionais exercitados separadamente.

Duas instâncias descartáveis PostgreSQL 17.6 sem rede, executadas em paralelo no Linux, passaram nos oito testes de concorrência e no ensaio de carga. Cada fase durou 60 s. Métricas de chamadas da aplicação, sem representar tráfego HTTP ou metas comerciais.

| Base | Clientes | Operações/s | p95 (ms) | Espera máxima acumulada (ms) | Escrita após falha (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| A | 4 | 517.8 | 5.80 | 552.7 | 146.9 |
| A | 8 | 1316.2 | 2.18 | 552.7 | 184.4 |
| B | 4 | 511.6 | 6.20 | 557.3 | 113.4 |
| B | 8 | 1313.3 | 2.22 | 557.3 | 109.9 |

A confirmou 55025 mensagens e registrou zero sessões em 2.6 ms. B confirmou 54748 mensagens e registrou zero sessões em 37.2 ms. Nenhuma perda, duplicação ou escrita revertida visível. Pico de quatro conexões e zero esperas no fim de cada fase. Houve somente os erros induzidos. Uma primeira leitura imediata após fechar o pool encontrou uma sessão ainda visível. O teste agora mede a saída assíncrona dos processos no servidor e falha se ultrapassar 1,5 s.

### Sessão na escrita de canal

`critical-10/channel-session`. Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

A versão anterior não esperava o logout concorrente. O teste exige espera real nas duas ordens, recusa da sessão de outra conta e zero gravações quando o prazo vence na fila do canal. Um SSE aberto com a sessão vencida também é recusado. A autorização temporal é avaliada na inserção, sem garantia de que o relógio permaneça dentro do prazo até o commit.

Lint, análise de tipos, build e 47 testes padrão aprovados. Os nove testes de concorrência PostgreSQL passaram sem skips. O fluxo HTTP com sessão trocada e encerrada passou também com o pool em PostgreSQL 17.6 descartável.

### Autorização em conversas diretas

`critical-02/direct-session`. Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem validade na escrita. O envio trava também a conversa.

Sobre #29. Dez testes PostgreSQL 17.6 passaram, incluindo a disputa entre abertura, envio, logout e mudança de papel nos dois níveis de isolamento, o envio a destinatário removido e o vencimento enquanto a conversa estava travada. O ensaio HTTP pelo pool confirmou isolamento, paginação e encerramento do SSE após revogação.

### Criação de canais sob revogação

`critical-02/channel-admin`. A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

Sobre #30. Em PostgreSQL 17.6, remoção, rebaixamento de administrador para membro e logout impediram a escrita quando confirmados primeiro em READ COMMITTED e REPEATABLE READ. Na ordem inversa, a revogação aguardou e a tentativa posterior foi negada. O fluxo HTTP com o pool local manteve criação, rejeição a duplicatas e bloqueio da sessão encerrada.

### Especificação de produto

Sobre #31, plano A–G em [PRODUCT_SPEC](PRODUCT_SPEC.md). Apenas documentação. Lint, tipos, build e 47 testes passaram. Onze condicionais pulados. Próxima entrega de código prioriza autorização em convites.

### Convites e remoções com sessão válida

`critical-02/invite-session`. Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida.

Base #32. Onze testes de concorrência PostgreSQL passaram. Cobertura de expiração após espera real, revogação, logout e sessão de outra conta. O teste verifica ausência da associação e do consumo indevido.
