# >_TalkByte

Fundação do TalkByte para comunicação em canais. Cada cadastro cria um workspace privado com o canal geral. O proprietário pode criar canais, enviar mensagens e consultar o histórico.

## Desenvolvimento

Requer Node.js 24 e npm. Execute a partir da raiz do checkout.

```sh
npm ci
npm run dev
```

Abra http://127.0.0.1:3000 no mesmo ambiente. O servidor roda em loopback por padrão. Se o cache npm padrão estiver fora de uma área gravável do Codex Cloud, use `npm ci --cache /workspace/.talkbyte-npm`.

O banco PostgreSQL embarcado via PGlite grava dados em `.talkbyte/postgres`. Use apenas um processo por diretório. A aplicação funciona sem chaves externas. Para alterar as opções do servidor, gere a configuração no seu computador. [Configuração local privada](docs/PRIVATE_SETUP.md)

```sh
npm run lint
npm run typecheck
npm test
npm run start
```

`npm test` gera o build e valida os fluxos HTTP com dados temporários. `npm run start` usa o build e serve o CSS do checkout. O endpoint `/health` verifica a conexão com o banco.

Consulte [estado do projeto](docs/PROJECT_STATE.md), [roadmap](docs/ROADMAP.md) e [segurança](SECURITY.md).
