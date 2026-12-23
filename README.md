# >_TalkByte

Fundação do TalkByte para comunicação em canais. Cada cadastro cria um workspace privado com o canal geral. O proprietário pode compartilhar o workspace com convites de uso único e revogar acessos. Os canais entregam novas mensagens em tempo real. No servidor web, a página Dispositivos permite parear um Bridge local e acompanhar a conexão. A edição desktop isolada não aceita o Bridge externo.

Na página Feed, cadastre e categorize fontes, selecione uma fonte ao importar uma atualização e use a busca e os favoritos. O histórico registra a quantidade de novas publicações por importação.

## Como instalar a Preview 4

Última prévia publicada. As versões 5 em diante são rascunhos para revisão, sem publicação. A versão em preparo está em `scripts/desktop/release.json`. Use os arquivos e o manifesto da mesma versão.

A [Preview 4](CHANGELOG.md#010-preview4--2026-12-12) mantém o campo de envio visível em janelas pequenas, recupera rascunhos ao trocar de canal na mesma aba e permite favoritar no Feed sem recarregar a página.

Esta é uma **versão de teste sem assinatura** com Node.js incluído. Use um perfil descartável e dados fictícios. No [pré-lançamento v0.1.0-preview.4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4), baixe o pacote para seu sistema e o arquivo `SHA256SUMS.txt` na mesma pasta. Abra o terminal nessa pasta. **Se o SHA-256 não conferir, não execute o arquivo.**

- **Windows x64** — Baixe o `.exe`. No PowerShell, rode `Get-FileHash .\TalkByte-0.1.0-preview.4-win-x64.exe -Algorithm SHA256` e compare o resultado com a linha do EXE em `SHA256SUMS.txt`. Abra o instalador. Ele não tem assinatura digital. Se o SmartScreen alertar, só prossiga após confirmar a origem e o hash, escolhendo **Mais informações → Executar assim mesmo**.
- **Linux x64** — Baixe o `.deb` para Ubuntu/Debian ou o `.AppImage` portátil. Rode `sha256sum --ignore-missing -c SHA256SUMS.txt` e confirme que o pacote escolhido aparece com `OK`. Instale com `sudo apt install ./TalkByte-0.1.0-preview.4-linux-amd64.deb` ou rode `chmod +x TalkByte-0.1.0-preview.4-linux-x86_64.AppImage` e abra o AppImage.

A instalação nativa no Windows ainda precisa de validação. Siga o [roteiro de aceitação](HANDOFF.md#roteiro-de-aceitação-no-windows) para conferir o histórico após reiniciar sem internet.

## Executar localmente

As prévias para Linux e Windows estão disponíveis nas [Releases](https://github.com/Zybyte0retr0/VibeSaaS/releases) do repositório. [Instruções de instalação e atualização](docs/RELEASE_INSTALLATION.md)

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

`npm test` gera o build e valida os fluxos HTTP com dados temporários. `npm run start` usa o build e serve o CSS do checkout. `/health/live` diz se o processo atende; `/health` e `/health/ready` conferem o banco.

A suíte roda poucos arquivos por vez (metade dos núcleos, um a cada 4 GB de memória, no máximo 4). Ajuste com `npm test -- --test-concurrency=N`.

Para montar os pacotes do desktop, um PR que altere `scripts/desktop` roda o fluxo **TalkByte desktop preview** sem criar nada. O rascunho de release só sai quando o dono executa esse fluxo em Actions e digita a versão.

Consulte o [estado do projeto](docs/PROJECT_STATE.md), o [roadmap](docs/ROADMAP.md) e a seção de [segurança](SECURITY.md).

Na tela Remote Control, o proprietário pode solicitar um diagnóstico de conexão para um dispositivo pareado e acompanhar a sessão. No Bridge, execute `node apps/bridge/bridge.mjs review-session` para revisar a operação.

O Feed importa títulos e links de um RSS colado no formulário. As entradas são privadas por conta.

O Bridge permite consultar a disponibilidade de Ollama com `node apps/bridge/bridge.mjs agent-detect`. A execução experimental `agent-local MODELO` exige um modelo previamente disponível e aprovação interativa no dispositivo.

A geração remota experimental exige um dispositivo pareado com Ollama em loopback e um modelo já instalado. Execute `node apps/bridge/bridge.mjs agent-remote MODELO` no dispositivo e abra **Remote Control → Geração remota com Ollama**. A aprovação ocorre no terminal local.

O histórico de geração remota guarda metadados por sete dias. Uma reinicialização interrompe sessões ativas e preserva o registro para revisão, sem gravar o texto no banco.
