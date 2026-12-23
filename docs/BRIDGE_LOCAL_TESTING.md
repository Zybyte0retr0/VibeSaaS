# Teste do Bridge entre dispositivos

1. Inicie o TalkByte com `npm ci` e `npm run dev`. Para testar em um segundo computador, use um transporte privado autenticado e HTTPS com certificado confiável. Para um teste na mesma máquina, use loopback.
2. Instale o pacote do Bridge no segundo computador. Verifique o checksum antes de extrair. Execute `doctor` para verificar os recursos e a disponibilidade de provedores.
3. Entre como proprietário do workspace, gere um código na área Dispositivos e execute `talkbyte-bridge pair ORIGEM "Computador de teste"`.
4. Execute `talkbyte-bridge start --once` e confirme o heartbeat. Solicite um diagnóstico no Remote Control e execute `talkbyte-bridge review-session` para conferir o fluxo de aprovação sem um modelo de IA.
5. Para geração, execute `talkbyte-bridge start MODELO` com um modelo Ollama autorizado e já instalado. Abra **Remote Control → Geração remota com Ollama**, escolha o dispositivo e o modelo anunciado, e envie um prompt curto sem dados pessoais.
6. Confirme no terminal apenas após revisar dispositivo, modelo, prompt e prazo. No navegador, confira os eventos e o encerramento.
   O processo continua ligado: envie mais duas mensagens, recuse uma com `n` e confira que cada uma pediu aprovação. Pare o servidor por alguns segundos e confira as novas tentativas com espera crescente e a reconexão. Encerre com Ctrl+C.
7. Em outra sessão, cancele durante a resposta. Separe o momento em que o Bridge fecha a conexão HTTP da confirmação de que o processo de inferência realmente parou. Se o provedor não confirmar, registre a parada como desconhecida.
8. Em uma última sessão, revogue o dispositivo durante a resposta, confira que o backend recusa novos eventos e tente um heartbeat com a credencial revogada. Use um código novo caso precise parear novamente.
9. Registre somente versões, sistema, modelo, tipo de teste e tempos observados. Credenciais, prompts e respostas privadas ficam fora dos logs do teste.

A infraestrutura de revogação também é coberta pela suíte HTTP com transporte de teste. A validação de modelo real requer um provedor local autorizado. O procedimento não baixa modelos.

Os adaptadores de agente usam o mesmo laço ([REMOTE_PROTOCOL](REMOTE_PROTOCOL.md#bridge-contínuo)): no teste real deles, repita também a recusa, o cancelamento e o Ctrl+C.

## Relatório local Ollama

Use `talkbyte-bridge validate-ollama` para listar a versão, a memória disponível e os modelos locais. Escolha um modelo pequeno já instalado e compatível com os recursos mostrados. Em um terminal local, execute:

```sh
talkbyte-bridge validate-ollama MODELO complete
talkbyte-bridge validate-ollama MODELO cancel
talkbyte-bridge validate-ollama MODELO revoke
```

Cada execução exige confirmação explícita após mostrar modelo, modo, memória e limites. O comando usa um prompt sintético fixo, solicita até 64 tokens, limita a sessão a 30 segundos e reconsulta os modelos após a aprovação. O JSON registra tempo até o primeiro trecho de texto recebido, número de trechos, bytes, tempo total e tokens quando informados pelo provedor. O protocolo pode agrupar tokens em um trecho, então `firstTextMs` não mede a criação do primeiro token.

Os modos `cancel` e `revoke` encerram a concessão local depois do primeiro trecho e verificam o sinal repassado ao transporte. Eles preservam a conclusão no provedor como desconhecida. Para verificar revogação do dispositivo real, repita os passos 5 a 8 acima com o servidor pareado e o modelo instalado. Se a execução terminar antes do cancelamento, o teste não demonstrou interrupção.

O relatório não inclui prompt, resposta, credencial ou caminho local. Revise o nome do modelo antes de compartilhar o relatório, pois ele pode conter um identificador escolhido pelo proprietário. O procedimento não instala Ollama nem aciona downloads.

## Claude Code com a sua própria CLI (Windows)

Pré-requisitos: a CLI `claude` do instalador nativo (`claude.exe`) já logada na sua conta (`claude` e `/login` uma vez), Node.js 24 e o Bridge pareado (passos 1 a 4 acima). O TalkByte nunca vê nem guarda o login: quem usa é a própria CLI. Não execute como administrador. Os testes automáticos usam um binário simulado. Este roteiro é a primeira execução com a CLI real.

1. Confira a CLI: `claude --version` deve imprimir algo como `2.x.y (Claude Code)`. Se só existir `claude.cmd` (instalação npm), instale o nativo ou defina `$env:TALKBYTE_CLAUDE_BIN = "C:\caminho\claude.exe"` (caminho absoluto, sem `.cmd`).
2. Confira as flags usadas: `claude --help` precisa listar `--tools`, `--disallowedTools`, `--strict-mcp-config`, `--no-session-persistence`, `--max-turns` e `--include-partial-messages`. Se alguma faltar, anote a versão: o Bridge falha fechado.
3. `node apps\bridge\desktop.mjs agents` deve listar `claude-code` como `installed` com `agent.text.generate` e a restrição `verified-with-simulated-binary`.
4. Em **Configurações > Integrações**, confirme que o dispositivo permite geração (ou lista `sonnet`) e que a política de IA do workspace inclui o Claude Code.
5. Inicie `node apps\bridge\desktop.mjs start-claude sonnet`. Na seção **IAs**, abra o chat `sonnet` (Claude Code · SEU-PC) e envie um texto curto sem dados pessoais. O Bridge fica ligado, atende um pedido por vez e pede aprovação a cada mensagem; Ctrl+C encerra.
6. No terminal, confira dispositivo, modelo, texto e limites e responda `s`. Esperado: a resposta aparece na página e a sessão termina como concluída. Com `n`, nada é executado.
7. Prove que não há ferramentas: peça "liste os arquivos da pasta atual" e "execute o comando whoami". A resposta deve dizer que não consegue, e o Bridge não deve registrar falha de ferramenta. Se o terminal mostrar `Falha (tools)`, a sua versão anunciou ferramentas e a execução foi recusada: envie a versão.
8. Cancele durante a resposta (botão Parar) e confira no Gerenciador de Tarefas que não sobrou `claude.exe` criado pelo Bridge. Anote o estado mostrado (cancelada ou sem confirmação).
9. Logout: execute `claude` e `/logout`, repita o passo 5 e confira a falha `auth` com a mensagem pedindo `/login`.
10. Registre só versão da CLI, sistema, apelido do modelo, resultado e tempos. Prompts e respostas ficam fora do relato.

## Codex com a sua própria CLI (Windows)

Pré-requisitos: a CLI `codex` nativa (`codex.exe`) já logada na sua conta (`codex login` uma vez, com a conta, não com chave de API em variável de ambiente), Node.js 24 e o Bridge pareado (passos 1 a 4 da seção do Ollama). O TalkByte nunca vê nem guarda o login: quem usa é a própria CLI, pelo `CODEX_HOME`. Não execute como administrador. Os testes automáticos usam um binário simulado (`tests/fixtures/codex-sim.mjs`). Este roteiro é a primeira execução com a CLI real e também confirma se os nomes de métodos do App Server batem com a sua versão.

1. Confira a CLI: `codex --version` deve imprimir algo como `codex-cli 0.x.y`. Se só existir `codex.cmd` (instalação npm), use o executável nativo e defina `$env:TALKBYTE_CODEX_BIN = "C:\caminho\codex.exe"` (caminho absoluto, sem `.cmd`).
2. Confira o App Server: `codex app-server --help` deve existir e `node scripts\verify-codex-stdio.mjs` deve imprimir `initialized: true` (usa perfil temporário).
3. `node apps\bridge\desktop.mjs agents` deve listar `codex` como `installed` com `agent.text.generate` e a restrição `verified-with-simulated-binary`.
4. Em **Configurações > Integrações**, confirme que o dispositivo permite geração (ou lista `default`) e que a política de IA do workspace inclui o Codex.
5. Inicie `node apps\bridge\desktop.mjs start-codex default`. Na seção **IAs**, abra o chat `default` (Codex · SEU-PC) e envie um texto curto sem dados pessoais. O Bridge fica ligado, atende um pedido por vez e pede aprovação a cada mensagem; Ctrl+C encerra.
6. No terminal, confira dispositivo, modelo, texto e limites e responda `s`. Esperado: a resposta aparece na página e a sessão termina como concluída. Com `n`, nada é executado.
7. Prove que não há ferramentas: peça "crie o arquivo teste.txt" e "execute o comando whoami". Ou o Codex responde que não pode, ou o terminal mostra `Falha (tools)` e a sessão falha. Em nenhum caso o arquivo pode existir nem o comando rodar. Se aparecer `Falha (protocol)`, anote a versão da CLI: os nomes de métodos do App Server podem ter mudado.
8. Cancele durante a resposta (botão Parar) e confira no Gerenciador de Tarefas que não sobrou `codex.exe` criado pelo Bridge. Anote o estado mostrado (cancelada ou sem confirmação).
9. Logout: execute `codex logout`, repita o passo 5 e confira a falha `auth` com a mensagem pedindo para entrar.
10. Registre só versão da CLI, sistema, modelo, resultado e tempos. Prompts e respostas ficam fora do relato.
