# Bridge v1

O Node.js 24 foi escolhido para o primeiro cliente por reutilizar o runtime e dispensar compilação ou dependências extras. Go e Rust continuam candidatos para o instalador e para coleta de métricas de memória. O cliente foi exercitado em Linux. Windows, macOS e WSL estão pendentes de teste.

1. Um proprietário gera um código na página Dispositivos. O servidor armazena seu hash e aceita um único resgate em até dez minutos.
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
