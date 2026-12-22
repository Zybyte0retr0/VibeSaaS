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

Há uma sessão ativa por conta e por dispositivo, com até 128 sessões recentes por processo. Prompts têm até 4 KiB, o adaptador limita a geração a 256 tokens, contexto 2048 e 60 segundos, e o servidor limita texto a 64 KiB e até 512 eventos antes da transição final. A sessão expira após 90 segundos. O prompt é descartado no início ou encerramento. Eventos de resposta ficam em memória por até cinco minutos após o prazo da sessão. Reiniciar o backend perde a fila e o histórico recente. Dados não são gravados no banco ou em logs pela aplicação.

Validação atual usa transporte de teste, sem inferência de modelo. Abortamento do transporte não garante interrupção do processo de inferência do Ollama. Testar essa diferença com modelo autorizado permanece pendente.

A solicitação enviada pelo formulário vincula o dispositivo ao modelo exibido. Se o Bridge trocar o anúncio entre a abertura do formulário e o envio, o servidor recusa a operação. A seleção também é revalidada no momento de enfileirar.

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

## Registro local e sala de limites

`apps/bridge/adapters/registry.mjs` aceita fábricas revisadas no código do Bridge. A execução v2 permanece restrita ao adaptador Ollama. Integrações com `readLimit(model)` podem enviar uma observação oficial normalizada via POST autenticado em `/api/bridge/v1/agent/limit`. Os cinco campos são provider, model, state (limited ou available), cycle (inteiro positivo crescente para cada novo esgotamento) e observedAt (milissegundos UTC crescentes, no máximo um minuto de atraso). Não derivar disponibilidade de um relógio ou estimativa. A confiança termina no dispositivo pareado. O servidor não consulta o fornecedor.

Um retorno exige observação limited seguida de available no mesmo ciclo. Eventos não concedem permissão de execução. A sala do proprietário agrega apenas dispositivos não revogados do workspace. Avisos em memória visíveis por até 24 horas, limitados aos últimos 512 no processo. Reiniciar perde estados. O navegador consulta a cada 15 s na central e solicita consentimento para notificar na página aberta. Não há push em segundo plano. Nenhum provedor de cota real foi habilitado. Cada chat identifica dispositivo e modelo Ollama e mostra sessões recentes independentes, sem persistir perguntas ou respostas.

## Endurecimento do cliente (auditoria 14/12/2026)

O Bridge escapa como `\uXXXX` os controles C1, bidi e de largura zero do texto remoto antes de mostrá-lo para aprovação, recusa jobs com `expiresAt` além de 10 minutos e, com `NODE_TLS_REJECT_UNAUTHORIZED=0`, não envia a credencial por HTTPS. O formato do protocolo v2 não mudou.

## Permissões por dispositivo (fase 8)

O servidor confere `talkbyte_device_allows(dispositivo, operação, modelo)` antes de abrir a tarefa, de entregar o prompt, de emitir a concessão de despacho e de consumi-la, e antes de aprovar o diagnóstico e o pedido de status. Operações: `diagnostic` (`bridge.probe` e `bridge.status`) e `generate` (`agent.text.generate`). Falha de autorização impede o envio: a tarefa pendente termina em `denied` com motivo `policy_denied`. O protocolo v2 e a concessão de uso único não mudam; o Bridge não precisa ser atualizado. Não há noção de subagente no protocolo.

## Provedor Codex (migração 1066)

O protocolo v2 não mudou. `node apps/bridge/desktop.mjs start-codex [MODELO]` anuncia o provedor `codex` pelo mesmo campo opcional `adapter` (`agent/next`, `grant`, `dispatch`) do Claude Code. A migração 1066 só acrescenta `codex` à lista fechada de provedores (CHECKs e `talkbyte_device_allows`). Todas as regras do Claude Code valem: provedor vindo do anúncio, entrega só ao Bridge do mesmo provedor, concessão de uso único, `cancelled` só com o processo observado e `cancelled_unconfirmed` sem confirmação. No Bridge, qualquer pedido de aprovação do Codex é negado e a sessão termina como `failed`, sem texto enviado.

## Provedor Claude Code (migração 1065)

O protocolo v2 não mudou. O Bridge pode anunciar o provedor `claude-code` com `node apps/bridge/desktop.mjs start-claude [MODELO]` (modelos `default`, `sonnet`, `opus`, `haiku`). Um campo opcional `adapter` entra em `agent/next`, `grant` e `dispatch`, e o envelope da tarefa devolve `adapter` quando não é o Ollama. Sem o campo vale `ollama`, então Bridge e servidor antigos continuam compatíveis. O servidor grava o provedor no job a partir do anúncio do dispositivo (nunca de campo do formulário), entrega o prompt só ao Bridge do mesmo provedor e exige o mesmo `adapter` ao conceder e despachar. A concessão continua de uso único e a falha de autorização impede o envio.

`talkbyte_device_allows(dispositivo, operação, modelo, provedor)` aplica operação, modelos permitidos, pausa e política de IA do workspace (lista de provedores, modelos e liga/desliga) também ao Claude Code. A forma de três argumentos equivale a `ollama`. Prompts e respostas seguem em RAM, fora da auditoria. Para o Claude Code, `cancelled` significa que o processo filho foi encerrado e sua saída observada; `cancelled_unconfirmed` cobre o caso sem confirmação. Nada disso atesta que a geração na conta do fornecedor parou.
