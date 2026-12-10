# >_TalkByte

Fundação do TalkByte para comunicação em canais. Cada cadastro cria um workspace privado com o canal geral. O proprietário pode compartilhar o workspace com convites de uso único e revogar acessos. Os canais entregam novas mensagens em tempo real. A página Dispositivos conecta um Bridge local para pareamento e heartbeat.

Na página Feed, cadastre e categorize fontes, selecione uma fonte ao importar uma atualização e use busca e favoritos. O histórico registra a quantidade de novas publicações por importação.

## Executar localmente

As prévias para Linux e Windows estão disponíveis nas [Releases](https://github.com/Zybyte0retr0/VibeSaaS/releases) do repositório privado. [Instruções de instalação e atualização](docs/RELEASE_INSTALLATION.md)

## Desenvolvimento

Requer Node.js 24 e npm. Execute a partir da raiz do checkout.

```sh
npm ci
npm run dev
```

Abra http://127.0.0.1:3000 no mesmo ambiente. O servidor roda em loopback por padrão. Se o cache npm padrão estiver fora de uma área gravável do Codex Cloud, use `npm ci --cache /workspace/.talkbyte-npm`.

O banco PostgreSQL embarcado via PGlite grava dados em `.talkbyte/postgres`. Use apenas um processo por diretório. Para alterar opções, exporte as variáveis de `.env.example` ou execute `node --env-file=.env dist/apps/web/src/main.js` após o build. A aplicação funciona sem chaves externas. Mantenha o diretório de dados privado.

```sh
npm run lint
npm run typecheck
npm test
npm run start
```

`npm test` gera o build e valida os fluxos HTTP com dados temporários. `npm run start` usa o build e serve o CSS do checkout. O endpoint `/health` verifica a conexão com o banco.

Consulte [estado do projeto](docs/PROJECT_STATE.md), [roadmap](docs/ROADMAP.md) e [segurança](SECURITY.md).

Na tela Remote Control, o proprietário pode solicitar um diagnóstico de conexão para um dispositivo pareado e acompanhar a sessão. No Bridge, execute `node apps/bridge/bridge.mjs review-session` para revisar a operação.

O Feed importa títulos e links de um RSS colado no formulário. As entradas são privadas por conta.

O Bridge permite consultar a disponibilidade de Ollama com `node apps/bridge/bridge.mjs agent-detect`. A execução experimental `agent-local MODELO` exige um modelo previamente disponível e aprovação interativa no dispositivo.

A geração remota experimental exige um dispositivo pareado com Ollama em loopback e um modelo já instalado. Execute `node apps/bridge/bridge.mjs agent-remote MODELO` no dispositivo e abra **Remote Control → Geração remota com Ollama**. A aprovação ocorre no terminal local.

O histórico de geração remota guarda metadados por sete dias. Uma reinicialização interrompe sessões ativas e preserva o registro para revisão, sem gravar o texto no banco.
