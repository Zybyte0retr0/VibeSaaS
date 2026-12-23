# Bridge v1

O Node.js 24 foi escolhido para o primeiro cliente por reutilizar o runtime e dispensar compilação ou dependências extras. Go e Rust continuam candidatos para o instalador e para coleta de métricas de memória. O cliente foi exercitado em Linux. Windows, macOS e WSL estão pendentes de teste.

1. Um proprietário gera um código na página Dispositivos (no máximo 5 em aberto por workspace). O servidor armazena seu hash e aceita um único resgate em até dez minutos, enquanto o workspace tiver menos de 10 dispositivos ativos (senão 429, sem gastar o código).
2. O Bridge envia um formulário com `code` e `name` em `POST /api/bridge/v1/pair`. Em caso de sucesso, recebe ID e token aleatórios uma única vez. O servidor guarda apenas o hash do token.
3. O Bridge abre exclusivamente conexões de saída. Envia `POST /api/bridge/v1/heartbeat` com `Authorization: Bearer <token>`. O servidor responde 204 ou 401. O cliente tenta reconectar após falhas transitórias e para quando a credencial é recusada.
4. A página do proprietário exibe o último contato e permite revogar o token. O servidor verifica a revogação em cada heartbeat.

Use HTTPS fora de loopback. O cliente preserva a validação TLS e recusa redirecionamentos. Na raiz do checkout:

```sh
node apps/bridge/bridge.mjs pair http://127.0.0.1:3000 "Nome do computador"
node apps/bridge/bridge.mjs connect
```

O token fica em `~/.talkbyte-bridge/device.json`, com permissões restritivas em sistemas POSIX. Em Windows, use uma pasta protegida pelas ACLs da conta. Para reconectar após revogação, gere um novo código e use outro diretório de configuração ou mantenha o arquivo anterior em local seguro.

## Confirmação local de atividade

Na página Dispositivos, o proprietário pode pedir confirmação de atividade de um Bridge pareado. O pedido tem duração de cinco minutos e pode ser cancelado enquanto estiver pendente. No computador pareado, execute:

```sh
node apps/bridge/bridge.mjs review-status
```

O cliente consulta `POST /api/bridge/v1/requests/next` com o token do dispositivo. A resposta inclui o identificador e a operação fixa `bridge.status`. O cliente exige uma resposta explícita antes de enviar, em `POST /api/bridge/v1/requests/decide`, o ID e a decisão `approved` ou `denied`. A página Dispositivos mostra o estado ao recarregar. O servidor rejeita decisões repetidas, expiradas, canceladas ou enviadas com uma credencial de dispositivo revogado.

A confirmação atesta a resposta do cliente pareado. O diálogo do cliente oficial exige interação no terminal, mas o protocolo de token portador não atesta presença física. A operação apenas registra a confirmação ou a recusa. Sessões de agentes e operações externas ainda aguardam implementação.

## Próximo incremento

Separar concessões por operação e desenhar o fluxo de sessão com eventos ordenados, cancelamento e um adaptador autorizado. Expandir o contrato somente depois de verificar a revogação durante uma sessão em andamento.

## Sessão de diagnóstico

A tela Remote Control cria sessões para a operação fixa `bridge.probe`. Somente o proprietário pode iniciar, consultar e cancelar. Cada dispositivo tem no máximo uma sessão ativa, com duração de até cinco minutos. No Bridge pareado, use `node apps/bridge/bridge.mjs review-session` para revisar a operação. Caso haja interrupção entre aprovação e conclusão, execute o mesmo comando para recuperar a sessão em andamento e confirme novamente.

O dispositivo consulta `POST /api/bridge/v1/sessions/next` e informa o ID, a revisão e a ação em `POST /api/bridge/v1/sessions/transition`. As transições são condicionais e registradas com sequência monotônica na mesma operação. O navegador acompanha `GET /remote/events` por SSE, com retomada via `Last-Event-ID`. A página preserva o histórico após recarregar. Revogação e expiração fecham o stream após emitirem o estado final. O diagnóstico confirma a conexão autenticada do Bridge. Ele não inicia processos nem expõe arquivos ou respostas de agentes.

## Adaptador experimental local

`node apps/bridge/bridge.mjs agent-detect` consulta a versão do Ollama em loopback. `node apps/bridge/bridge.mjs agent-local MODELO` requer terminal interativo e confirmação para uma execução de `agent.text.generate`. A concessão é local, de uso único e expira. O adaptador envia apenas texto ao endpoint fixo, limita saída e tempo, rejeita respostas que invoquem ferramentas e pode abortar o transporte. O Bridge não inicia processos nem transmite respostas dessa operação para a web. A parada efetiva da inferência no servidor Ollama e a revogação remota de uma geração real ainda precisam ser medidas.

## Geração remota experimental v6.4

Execute `node apps/bridge/bridge.mjs agent-remote MODELO` em terminal local com um modelo que já apareça no Ollama em loopback. O Bridge anuncia um modelo por vez. No navegador, o proprietário abre Geração remota, seleciona o dispositivo e escreve uma solicitação. A operação fixa `agent.text.generate` usa aprovação interativa e concessão local de uso único. O cliente apresenta dispositivo, sessão, modelo, texto, prazo e limites antes de confirmar. A aprovação não atesta presença física.

`POST /api/bridge/v1/agent/next` anuncia disponibilidade por dez segundos e consulta a fila. `state` acompanha cancelamento, expiração ou perda de autorização a cada 250 ms, com timeout de rede de um segundo. `event` recebe aprovações, resultados e texto ordenado. O SSE retoma a partir de `Last-Event-ID`. O Bridge informa o resultado observável do cancelamento. Um dispositivo revogado perde acesso imediatamente no backend. O Bridge interrompe o transporte após detectar o bloqueio.

Há uma sessão ativa por dispositivo e até quatro por conta, com até 128 sessões recentes por processo. Prompts têm até 4 KiB, o adaptador limita a geração a 256 tokens, contexto 2048 e 60 segundos, e o servidor limita texto a 64 KiB e até 512 eventos antes da transição final. A sessão expira após 90 segundos. O prompt de despacho é descartado no início ou encerramento. Eventos de resposta (e a cópia mostrada ao dono no chat) ficam em memória por até cinco minutos após o prazo da sessão, e somem 30 segundos depois que ninguém acompanha uma sessão terminada ou no logout. Reiniciar o backend perde a fila e o texto recente. O texto só é gravado no banco quando o dono liga o histórico daquele chat; nunca vai a logs nem à auditoria.

Validação atual usa transporte de teste, sem inferência de modelo. Abortamento do transporte não garante interrupção do processo de inferência do Ollama. Testar essa diferença com modelo autorizado permanece pendente.

A solicitação enviada pelo formulário vincula o dispositivo ao modelo exibido. Se o Bridge trocar o anúncio entre a abertura do formulário e o envio, o servidor recusa a operação. A seleção também é revalidada no momento de enfileirar.

## Bridge contínuo

`agent-remote MODELO` (`talkbyte-bridge start MODELO`) fica ligado e atende um pedido de cada vez até Ctrl+C. O protocolo v2 não mudou: nenhum campo novo, e um servidor antigo funciona.

- A aprovação local é pedida a cada mensagem e a concessão continua de uso único. Nada é lembrado entre pedidos. O que foi digitado antes de o pedido aparecer é descartado.
- Falha de rede ou resposta inesperada (inclusive 429 e 5xx): nova tentativa em 1, 2, 4, 8, 16 e 30 s. Resposta 401 (revogado) ou 400 (pedido que o servidor não aceita) encerram o processo com mensagem.
- Ctrl+C ou fim da entrada: com pedido aguardando resposta, não aprova nem recusa (vence sozinho, nada vai ao modelo); com geração em curso, aborta o transporte e envia `failed`, nunca `completed`.

### Agentes no mesmo laço

`start-claude` e `start-codex` usam o mesmo `serveRemoteAgent`: aprovação a cada mensagem com o texto do próprio adaptador, credencial com rotação (`openCredential`) e Ctrl+C que encerra o processo do agente. Um adaptador novo precisa respeitar o `signal` de `streamText` (encerrar os processos filhos no aborto) e não guardar aprovação, concessão ou sessão do provedor entre pedidos.

## Fluxo único por navegador (`/mux/events`)

O HTTP/1.1 aceita 6 conexões por origem. Com um `EventSource` por recurso e por aba, poucas abas paravam a interface. Os navegadores agora abrem um só fluxo (`public/mux.js`, um SharedWorker para todas as abas; sem SharedWorker, um por aba).

`GET /mux/events?s=ID&u=CAMINHO&c=CURSOR` repetidos, de 1 a 16 canais. `CAMINHO` só pode ser uma rota de stream (`/events`, `/direct/events`, `/threads/events`, `/agent/events`, `/agent/limits/events`, `/remote/events`, `/posts/events` e as de sala e fio de comunidade), com a mesma consulta de antes. Cada canal executa a própria rota: sessão, papel, dono, revisão `v`, vínculo do aparelho, cursor (o `c` vale como `Last-Event-ID` e substitui `after`) e revalidação em lote são os mesmos. A rotação de sessão acontece só no pedido físico.

Quadros: `up` (id), `c` (`[id, texto SSE original da rota]`), `down` (`[id, status]`, canal recusado) e `end` (id, encerrado pelo servidor). O navegador retoma cada canal do próprio cursor. Fechar a aba remove os canais dela (aviso de saída ou trava do Web Locks); fechar a conexão libera tudo no servidor. Limites por conta: 12 conexões e 64 canais (os limites de 4 e 3 conexões continuam nas rotas diretas, que seguem disponíveis).

## Auditoria durável v6.5

O banco mantém a identidade da sessão, proprietário, workspace, dispositivo, adaptador, operação, modelo, estados, sequências, horários, volume de saída e motivo final por sete dias após o encerramento. O prompt e a resposta ficam em RAM, com o limite de 128 buffers e descarte até cinco minutos após o prazo de 90 segundos. A revogação de uma geração ativa limpa seu buffer e impede replay da resposta. Backups precisam respeitar a política de retenção em produção.

As transições gravam estado e evento na mesma transação. O histórico distingue cancelamento solicitado, transporte abortado e aborto sem confirmação. A confirmação do Bridge cobre o transporte. O Ollama não envia aqui confirmação independente de que o cálculo parou. Revogar grava o estado terminal e invalida a credencial na mesma transação. O Bridge detecta a perda de autorização e aborta o transporte. A credencial invalidada não pode enviar confirmação posterior.

Ao abrir o banco após reinício, sessões ativas viram interrompidas com motivo backend_restarted. O histórico pode ser consultado por cursor, sem repetir inferência. A topologia atual exige um backend por banco. Réplicas PostgreSQL precisam de identidade e lease por instância para recuperação seletiva.

A migração de auditoria usa o identificador 1001 para preservar a migração 6 do Feed. Bancos da primeira revisão do PR, que aplicaram a auditoria no identificador 6 sem o Feed, têm o marcador corrigido durante a abertura. As tabelas e os dados existentes são reaproveitados.

## Concessão de despacho da geração de texto

O envelope de trabalho passou à versão 2. Atualize backend e Bridge juntos para usar geração remota. O namespace HTTP continua em `/api/bridge/v1/agent/`. Depois da aprovação local, o Bridge envia `POST grant` com sessão, operação e modelo. O backend autentica o dispositivo, confere o escopo persistido e muda a sessão de pendente para em execução na mesma operação que registra a aprovação. Uma única resposta contém o segredo aleatório de 256 bits. O banco guarda o hash. A concessão vale por até cinco segundos, limitada também pelo vencimento da sessão.

Antes de chamar o adaptador, o Bridge confirma o estado e usa `POST dispatch` com o mesmo escopo e segredo. Um UPDATE condicional consome o hash, registra o instante de despacho e exige dispositivo vigente, sessão em execução e prazo válido. Apenas um consumidor recebe 204. O Bridge precisa receber essa confirmação dentro da validade. Reiniciar o backend interrompe sessões ativas. Se a confirmação se perder após o consumo, a execução pode ficar sem iniciar e o segredo não pode ser reaproveitado. Uma nova execução exige nova sessão e nova aprovação.

Depois do 204, o Bridge consulta `state` novamente. O adaptador confere a origem do modelo e o Bridge revalida `state` e o prazo após essa consulta. Só envia com `running` e concessão vigente. Falha de rede, JSON inválido ou perda da autorização impedem o envio. Atualize o backend e o Bridge juntos. Um cliente antigo não faz a leitura final.

| Situação | Ação do Bridge | Motivo na auditoria |
| --- | --- | --- |
| Cancelamento antes do consumo | `cancelled_before_dispatch` | `bridge_reported_not_started` |
| Consumo confirmado, cancelamento antes da chamada | `cancelled_before_provider` | `bridge_stopped_before_provider` |
| Monitor detectou cancelamento e o fluxo lançou AbortError | `cancelled` | `transport_aborted` |
| Cancelamento disputou a conclusão ou faltou evidência de aborto | `cancelled_unconfirmed` | `transport_abort_unconfirmed` |

Essas ações exigem o estado `cancelling` e o dispositivo autenticado da sessão. A segunda exige despacho e zero bytes de saída. A auditoria registra o que o Bridge informou. A leitura final ainda pode preceder uma revogação enquanto a resposta viaja até o Bridge ou durante a chamada ao provedor. Durante a execução, o Bridge consulta o estado a cada 250 ms após a consulta anterior e a requisição de estado tem timeout de um segundo. O agendamento, a rede e o provedor influenciam o atraso observado. Abortar o transporte não comprova que o provedor parou de processar.

## Origem do modelo Ollama · CRITICAL-13

A descoberta inicial serve para seleção. Em cada execução local, remota ou de diagnóstico, após aprovação, o adaptador consulta `GET /api/tags` em `127.0.0.1:11434` sem prompt, cache ou redirecionamento. A consulta tem limite de dois segundos e 64 KiB e recebe o sinal de cancelamento. Exige HTTP 200 e inventário JSON íntegro.

O nome selecionado precisa coincidir exatamente com `name` e `model` numa única entrada. A verificação de colisões considera caixa, namespace padrão e tag implícita. O Bridge requer tamanho inteiro positivo, digest de 64 dígitos hexadecimais e formato `gguf` ou `safetensors`. Recusa marcadores remotos, mesmo vazios, seletores de origem fornecidos pelo usuário, aliases de nuvem e entradas ambíguas. Um modelo local fora desse contrato fica indisponível.

No `POST /api/chat`, o Bridge acrescenta o seletor de origem `:local` à referência com tag. Para uma referência sem tag, explicita `:latest` antes do seletor. Não tenta novamente sem a restrição. O [parser oficial](https://github.com/ollama/ollama/blob/v0.40.22/internal/modelref/modelref.go) e o [ChatHandler](https://github.com/ollama/ollama/blob/v0.40.22/server/routes.go#L3117-L3174) do Ollama v0.40.22 implementam essa restrição no próprio servidor. Os campos do inventário seguem [model_list.go](https://github.com/ollama/ollama/blob/v0.40.22/server/model_list.go#L184-L204).

Use uma instalação local confiável com suporte ao seletor. A consulta do catálogo e a inferência são separadas. A proteção contra uma troca para a nuvem nesse intervalo depende do servidor respeitar `:local`. O digest é validado quanto ao formato. Não há garantia de imutabilidade dos pesos locais. O Bridge não baixa modelos.

## Vínculo celular e computador (A2, migração 1069)

Não muda o protocolo do Bridge. Um **aparelho ligado** é uma sessão comum da conta, identificada pela família da sessão, que só alcança os computadores aprovados (`talkbyte_phone_sees`). O vínculo nunca amplia o acesso.

| Passo | Rota | Regra |
| --- | --- | --- |
| Gerar | `POST /settings/phones/code` (`device`) | dono do computador, fora de um aparelho ligado; 8 caracteres de um alfabeto de 32, 5 minutos, um por computador; só o SHA-256 é gravado; 10 por conta em 10 minutos. O QR leva `ORIGEM/link#c=CÓDIGO` (o fragmento não vai ao servidor) |
| Resgatar | `POST /link` (`code`, `label`) | mesma conta, outro navegador; comparação em tempo constante; 5 erros da conta apagam os códigos vivos; 10 tentativas por conta em 5 minutos; devolve o cookie do aparelho (90 dias, só o hash no banco) |
| Responder | `POST /settings/phones/decide` (`id`, `decision`) | só o navegador que gerou o código, em até 5 minutos, uma vez. Recusar encerra as sessões do aparelho |
| Acompanhar | `GET /link/status`, `GET /settings/phones/status` | `{pending: [id]}` |
| Revogar | `POST /settings/phones/revoke` (`id`) | qualquer navegador da conta que não seja aparelho ligado, ou o próprio aparelho |

A cada requisição e a cada retomada de SSE o servidor relê o escopo. No aparelho ligado: `/agent*` mostra, aceita envio, cancelamento, histórico, cursor e avisos só dos computadores aprovados (antes do Permitir, nenhum); `/devices`, `/remote`, `/settings/integrations`, gerar e decidir vínculos respondem 403. Revogar o aparelho, o computador (ou a revogação emergencial) encerra sessões e fluxos, apaga inscrições push do aparelho e termina como `revoked` (`link_revoked`) o que o aparelho pediu; uma inferência já despachada pode continuar no modelo. A aprovação de cada pedido continua no terminal do computador.

## Vários adaptadores no mesmo computador (migração 1070)

Processos do Bridge no mesmo computador usam a mesma credencial e se distinguem pelo adaptador. O servidor guarda um anúncio por computador e adaptador, cada um válido por 10 segundos a partir do próprio `agent/next`; um não sobrescreve nem renova o outro. Há no máximo uma execução ativa por computador e adaptador, e quatro por conta.

`agent/next`, `agent/grant` e `agent/dispatch` aceitam o campo opcional `adapter`. Ausente significa `ollama`, então um Bridge antigo funciona como antes, e o envelope do Ollama não muda (nos outros o envelope traz `adapter`, que o Bridge confere). A tarefa só é entregue, concedida e despachada a quem informa o mesmo adaptador. `state` e `event` continuam identificados pela tarefa e pela credencial do computador. O servidor recusa (400) adaptador fora de `executableAdapters`, hoje `ollama`, `claude-code` e `codex`.

No envio pelo navegador o adaptador vem do chat, lido do banco, nunca de campo do formulário. Sem chat, só há envio se um único adaptador anuncia o modelo. Revogar o computador derruba todos os anúncios. Avisos de limite já eram separados por `provider`.

Limitação: dois processos do mesmo adaptador no mesmo computador continuam com um anúncio só, o último.

### Como um adaptador novo entra

1. Somar o id a `executableAdapters` (`agent-sessions.ts`) e ao registro do Bridge (`adapters/registry.mjs`).
2. Migração aditiva: CHECK de `agent_job.adapter`, lista de provedores da política do workspace e `talkbyte_device_allows` (quatro argumentos).
3. O servidor já passa o adaptador da tarefa à regra ao abrir, entregar, conceder, despachar e recusar.

## Bridge dentro do aplicativo de computador

O protocolo não muda. O processo principal do app inicia `apps/bridge/app-agent.mjs` num processo utilitário (Node embutido no Electron), reinicia no máximo 3 vezes em 5 minutos e o encerra ao sair; se o processo principal morre, o filho morre junto.

| Assunto | Regra |
| --- | --- |
| Pareamento | o código é gerado por `POST /devices/pair` (com as mesmas regras do servidor: senha atual e, com 2FA, código) e só é resgatado depois de uma confirmação em janela do aplicativo. Ligar não envia nada ao modelo |
| Aprovação | cada mensagem abre uma janela própria (outra partição, sem script, sem preload), com o texto inteiro; sem botão pré-selecionado; Esc, fechar ou prazo vencido não enviam |
| Página | preload com funções fixas; o processo principal aceita só o quadro principal da origem local e formatos conhecidos. Pedidos da página a `/api/bridge/` são cancelados. A credencial nunca vai à página |
| Credencial | `<perfil>/bridge/device.json`, como no Bridge de terminal (DPAPI no Windows; 0700/0600 no Linux). Separada de `~/.talkbyte-bridge`. `safeStorage` não é usado: no Linux sem cofre ele recua para uma chave fixa |
| Origem | a porta local muda a cada abertura; o app usa a origem e a chave da execução atual e ignora a origem gravada |
| Rotação | a mesma de [Validade e rotação](#validade-e-rotação-do-token-do-bridge-migração-1077) (`openCredential`); encerrar ou reconfigurar interrompe a troca e solta a trava, e a próxima abertura a conclui. Desligar apaga também as sobras de gravação |
| Revogação | o primeiro 401 para o atendimento e a tela de Dispositivos pede para ligar de novo |
| Dois Bridges | o do app e o de terminal usam pastas, dispositivos e trocas separados; revogar um não afeta o outro |
| Adaptadores | só Ollama. Claude Code e Codex entram pela fábrica `createAdapter` de `app-agent.mjs` e por `executableAdapters` no servidor |

## Registro local e sala de limites

`apps/bridge/adapters/registry.mjs` aceita fábricas revisadas no código do Bridge. A execução v2 é restrita aos adaptadores revisados (`ollama`, `claude-code` e `codex`). Integrações com `readLimit(model)` podem enviar uma observação oficial normalizada via POST autenticado em `/api/bridge/v1/agent/limit`.

| Campo | Regra |
| --- | --- |
| `provider`, `model` | identificadores; obrigatórios |
| `state` | `limited` ou `available` |
| `cycle` | inteiro positivo, crescente a cada novo esgotamento |
| `observedAt` | milissegundos UTC crescentes, no máximo um minuto de atraso |
| `window` | opcional: `session`, `daily`, `weekly` ou `monthly` |
| `resetAt` | opcional, só com `limited`: horário informado pela ferramenta, depois de `observedAt` e no máximo 40 dias à frente |

Qualquer outro campo recusa o envio: nenhum texto de prompt ou resposta entra. Bridges antigos (cinco campos) seguem válidos. Um retorno exige `limited` seguido de `available` no mesmo ciclo. Não derivar disponibilidade de um relógio. Eventos não concedem permissão de execução. Até 32 medidores por computador. A confiança termina no dispositivo pareado; o servidor não consulta o fornecedor. Nenhuma fonte de cota real foi habilitada.

### Avisos no servidor (migração 1068)

Os avisos são da conta dona do computador, ficam no banco por 7 dias (`TALKBYTE_RETENTION_LIMIT_NOTICE_DAYS`, máximo de 200 por conta) e saem da sala quando o computador é revogado. Rotas, sempre com sessão: `GET /agent/limits` (`[{id, unread, seq}]`), `POST /agent/read` (`id` de um aviso, ou `id=all&upto=seq`), `GET /agent/limits/events?after=seq` (SSE; cursor obrigatório, `Last-Event-ID` tem precedência e não pode passar do último aviso da conta; eventos `notice` e `state`; até três fluxos por conta) e `GET /notices` (leva à sala). Preferências e push em `/settings/notifications`, `/settings/push/subscribe` e `/settings/push/remove`. O lembrete `estimated` é opcional, desligado por padrão, conferido a cada 30 s e nunca afirma que o limite voltou.

## Validade e rotação do token do Bridge (migração 1077)

- **Quando troca**: 7 dias depois da emissão. O Bridge pergunta ao conectar e depois de hora em hora, pela própria conexão de saída: `POST /api/bridge/v1/rotate` (Bearer, formulário). Sem `next`, responde `{"due": bool, "applied": false}`. Com `next` (43 caracteres base64url, gerado no computador), o servidor passa a aceitar `next` no lugar do atual e responde `applied: true`. O servidor guarda só o SHA-256.
- **Queda no meio**: o Bridge grava `next` no `device.json` antes de enviar. No uso seguinte, se houver `next`, ele é testado primeiro; recusado com 401, o pedido é reenviado com o token antigo. Repetir o mesmo `next` é inofensivo. `409`: quem apresentou um token já substituído não escolhe o próximo.
- **Sobreposição**: o token anterior continua valendo por 5 minutos, para pedidos em voo e outros processos. Ele é relido quando o arquivo muda.
- **Reuso**: um token trocado que reaparece depois da janela revoga o dispositivo (e as tarefas), registra `device.reuse_detected` e cria o alerta `bridge_reuse` para o dono. O servidor lembra os 20 últimos tokens de cada dispositivo.
- **Inatividade**: 90 dias sem nenhum pedido autenticado e o token deixa de valer (`401`); a tela Dispositivos avisa 30 dias antes e marca como expirado. É preciso revogar e parear de novo. A contagem dos dispositivos já pareados começa na aplicação da migração.
- **Bridge antigo**: continua funcionando com o token fixo (vale a regra dos 90 dias) e aparece com o aviso para atualizar. Servidor antigo: o Bridge novo recebe recusa em `/rotate` e segue com o token que tem.
- **Cuidados**: depois de atualizar o Bridge, encerre e abra de novo **todos** os processos abertos: um processo antigo não relê o arquivo e, depois de uma troca, seu token velho revoga o dispositivo. O mesmo vale para uma cópia do `device.json` em outro lugar ou um backup dele restaurado. Voltar o banco do servidor a um backup anterior à última troca exige novo pareamento (sem revogação automática).
- **Releitura do pedido pendente** (`agent/next`): é proposital. Só o token do computador lê; o envio ao modelo depende da concessão, de uso único, e a primeira concessão tira o pedido da fila (`tests/credentials.test.ts`).

## Endurecimento do cliente (auditoria 14/12/2026)

O Bridge escapa como `\uXXXX` os controles C1, bidi e de largura zero do texto remoto antes de mostrá-lo para aprovação, recusa jobs com `expiresAt` além de 10 minutos e, com `NODE_TLS_REJECT_UNAUTHORIZED=0`, não envia a credencial por HTTPS. O formato do protocolo v2 não mudou.

## Permissões por dispositivo (fase 8)

O servidor confere `talkbyte_device_allows(dispositivo, operação, modelo)` antes de abrir a tarefa, de entregar o prompt, de emitir a concessão de despacho e de consumi-la, e antes de aprovar o diagnóstico e o pedido de status. Operações: `diagnostic` (`bridge.probe` e `bridge.status`) e `generate` (`agent.text.generate`). Falha de autorização impede o envio: a tarefa pendente termina em `denied` com motivo `policy_denied`. O protocolo v2 e a concessão de uso único não mudam; o Bridge não precisa ser atualizado. Não há noção de subagente no protocolo.

## Chats de IA (A3)

Não muda o protocolo do Bridge. Cada tentativa é ligada a um chat (dono, dispositivo, adaptador, modelo). `GET /agent/events` confere sessão, papel e dono a cada conexão; recusa (404) `Last-Event-ID` malformado ou além do último evento e `chat` diferente do da tentativa. O cliente ignora eventos já aplicados e, diante de lacuna, reabre e recebe desde o início. Trecho de texto descartado aparece como indisponível, nunca é pulado em silêncio nem pedido de novo ao modelo. A aprovação continua só no computador; o navegador mostra o pedido pendente.

## Provedor Codex (migração 1066)

O protocolo v2 não mudou. `node apps/bridge/desktop.mjs start-codex [MODELO]` anuncia o provedor `codex` pelo mesmo campo opcional `adapter` (`agent/next`, `grant`, `dispatch`) do Claude Code. A migração 1066 só acrescenta `codex` à lista fechada de provedores (CHECKs e `talkbyte_device_allows`). Todas as regras do Claude Code valem: provedor do chat, anunciado pelo Bridge, entrega só ao Bridge do mesmo provedor, concessão de uso único, `cancelled` só com o processo observado e `cancelled_unconfirmed` sem confirmação. No Bridge, qualquer pedido de aprovação do Codex é negado e a sessão termina como `failed`, sem texto enviado.

## Provedor Claude Code (migração 1065)

O protocolo v2 não mudou. O Bridge pode anunciar o provedor `claude-code` com `node apps/bridge/desktop.mjs start-claude [MODELO]` (modelos `default`, `sonnet`, `opus`, `haiku`). Um campo opcional `adapter` entra em `agent/next`, `grant` e `dispatch`, e o envelope da tarefa devolve `adapter` quando não é o Ollama. Sem o campo vale `ollama`, então Bridge e servidor antigos continuam compatíveis. O servidor só grava no job um provedor anunciado pelo dispositivo, o do chat aberto (nunca um campo do formulário), entrega o prompt só ao Bridge do mesmo provedor e exige o mesmo `adapter` ao conceder e despachar. A concessão continua de uso único e a falha de autorização impede o envio.

`talkbyte_device_allows(dispositivo, operação, modelo, provedor)` aplica operação, modelos permitidos, pausa e política de IA do workspace (lista de provedores, modelos e liga/desliga) também ao Claude Code. A forma de três argumentos equivale a `ollama`. Prompts e respostas seguem em RAM, fora da auditoria. Para o Claude Code, `cancelled` significa que o processo filho foi encerrado e sua saída observada; `cancelled_unconfirmed` cobre o caso sem confirmação. Nada disso atesta que a geração na conta do fornecedor parou.

## Cabeçalho `Host` (todas as rotas)

Toda requisição, inclusive `/health`, ativos, Bridge e `/mux/events`, precisa de exatamente um `Host` reconhecido (`host-guard.ts`), conferido antes da autenticação. Caso contrário a resposta é **421** com texto fixo, sem repetir o nome recebido (HTTP/1.1 sem `Host` recebe o 400 do Node). Aceitos: sem `TALKBYTE_PUBLIC_ORIGIN`, `localhost` e IPs de loopback; escutando na rede, também os IPs das interfaces da máquina e os nomes de `TALKBYTE_ALLOWED_HOSTS`. Com origem pública, só o nome dela (a porta não é comparada), e loopback apenas quando a conexão vem do próprio computador. O Bridge pareado por nome de máquina precisa do nome na variável. Detalhes em [PRIVATE_SETUP](PRIVATE_SETUP.md#endereços-aceitos-e-https).
