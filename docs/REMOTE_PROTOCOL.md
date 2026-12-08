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

## Próximo incremento

Definir escopos de dispositivo e sessão, aprovação local explícita, eventos ordenados de sessão, cancelamento e testes de contrato. O protocolo atual cobre pareamento, identidade, heartbeat e revogação. Ainda não oferece comandos de shell, sessões de agentes ou execução remota.
