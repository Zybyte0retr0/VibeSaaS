# Capacidades de provedores

Execute `node apps/bridge/providers.mjs` no computador do operador. O catálogo JSON versão 1 é local. As sondas paralelas usam `codex --version`, `claude --version` e os endpoints fixos de versão e modelos do Ollama em loopback. Ausência ou erro de sonda aparece como indisponibilidade. A sonda de versão tem limite de 1,5 s e 4 KiB. Ela usa executáveis confiáveis já instalados no PATH da conta.

| Provedor | Evidência no catálogo | Operações habilitadas pelo cliente |
| --- | --- | --- |
| Ollama | Endpoint de versão e lista de modelos locais | Geração de texto com modelo selecionado e aprovação local. Eventos de texto e conclusão. Cancelamento cobre o transporte |
| Codex local | CLI instalada e versão reconhecida. Autenticação sem verificação | Contrato experimental de inicialização. Geração e ferramentas pendentes |
| Claude Code | CLI `claude` encontrada e respondendo a `claude --version` (sonda de 1,5 s). Login não é verificado: só aparece na execução aprovada | Geração de texto (`agent.text.generate`) com aprovação local, concessão de uso único e `claude -p --output-format stream-json`, sem ferramentas. Eventos de texto e conclusão. Cancelamento mata o processo (`process-kill`). **Verificado com binário simulado; falta teste real do dono** |
| Codex Cloud | Integração pendente | Nenhuma |

Ollama só anuncia uma operação de texto no catálogo após listar pelo menos um modelo local. O fluxo remoto continua anunciando ao servidor apenas o modelo escolhido explicitamente pelo operador. A presença em catálogo no dispositivo não equivale a autorização para executar.

## Contratos experimentais

O Codex App Server examinado reportou `0.172.0-alpha.2`. O módulo monta somente `initialize` e valida a resposta correlacionada antes de produzir a notificação `initialized`. A negociação mantém API experimental desativada. O parser limita tamanho, recusa métodos inesperados, não aceita repetição da resposta e não repassa os campos privados do servidor. O módulo não inicia o App Server.

## Claude Code · execução de texto (verificada com binário simulado)

O adaptador (`apps/bridge/adapters/claude-code.mjs`) só entra no catálogo e no registro quando `claude --version` responde. Só então anuncia `agent.text.generate` e os apelidos de modelo `default`, `sonnet`, `opus` e `haiku` (`default` não envia `--model`). Cada geração:

- roda `claude -p --output-format stream-json --verbose --include-partial-messages --tools "" --disallowedTools <lista> --strict-mcp-config --disable-slash-commands --no-session-persistence --max-turns 1 [--model APELIDO]`, sem shell (`spawn` com vetor de argumentos), com o prompt somente pela entrada padrão;
- usa um diretório de trabalho temporário vazio, removido ao fim, e um ambiente mínimo: PATH, pastas de perfil, proxy e certificados da própria rede. Variáveis `TALKBYTE_*`, `ANTHROPIC_*`, tokens e senhas não passam. Nenhuma chave de API do TalkByte existe; vale o login que o usuário já fez na CLI;
- recusa a execução se o evento `init` anunciar qualquer ferramenta ou servidor MCP, ou se uma mensagem pedir uso de ferramenta (o processo é encerrado);
- limita prompt a 4 KiB, texto a 64 KiB, saída bruta a 1 MiB, linha a 128 KiB, 4096 frames e 60 s. O texto é agrupado em eventos de pelo menos 256 bytes ou 150 ms;
- ao cancelar, revogar ou estourar o tempo, encerra o grupo de processos (no Windows, `taskkill /T /F`) e só lança o cancelamento depois de observar a saída do processo. Se o processo não confirmar a saída em 3 s, o resultado é `cancelled_unconfirmed`. Encerrar a CLI não prova que a geração na conta do fornecedor parou;
- mostra ao terminal local apenas códigos fixos de falha (`auth`, `rate_limit`, `provider`, `tools`, `protocol`, `limit`, `unavailable`, `unconfirmed`), nunca o texto de erro do provedor nem o prompt.

Limitações conhecidas: as flags seguem a documentação da CLI e foram exercitadas só com `tests/fixtures/claude-sim.mjs`; uma versão real que recuse alguma flag falha fechada (a sessão termina como falha). No Windows, o atalho `claude.cmd` do npm não roda sem shell: use o instalador nativo (`claude.exe`) ou aponte `TALKBYTE_CLAUDE_BIN` para o `.exe`. Configurações do usuário (hooks, CLAUDE.md global) pertencem à conta do próprio usuário e continuam valendo para a CLI dele. Projetos, arquivos e ferramentas seguem desabilitados.

O contrato Claude lê o formato `SDKPartialAssistantMessage` e `SDKResultMessage` das declarações publicadas do Agent SDK `0.3.337`. Vincula os frames a uma sessão, descarta repetições e conteúdo de ferramentas, limita o número de frames a 512 e o texto a 64 KiB. Códigos de término não carregam mensagens privadas de erro. O decodificador em si não inicia a CLI nem carrega o SDK; quem a inicia é o adaptador acima, que aceita até 4096 frames por execução.

Os testes exercitam frames sintéticos de contrato. Para verificar os artefatos publicados, consulte [Integrações de IA](AI_INTEGRATIONS.md). Versão detectada, contrato estático, uso autorizado e inferência real são evidências distintas.

- [OpenAI Codex App Server](https://developers.openai.com/codex/app-server)
- [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)
- [API Ollama](https://docs.ollama.com/api/introduction)

## Contrato do gateway para revisão v7.2

| Fronteira | Contrato de evolução | Evidência / condição para habilitar |
| --- | --- | --- |
| Descoberta | Vincular ID, categoria local ou cloud, interface CLI/SDK/API, versão do contrato e estado de autenticação ao dispositivo. | O catálogo atual distingue instalação, ausência de modelo e autenticação desconhecida. Cada adaptador deve declarar operações suportadas. |
| Despacho | Conferir sessão, dispositivo, operação, modelo, prazo, decisão local e estado remoto. A próxima revisão deverá vincular uma identidade de tentativa durável. | O cliente de texto só inicia após decisão booleana afirmativa e resposta de estado `running`. O armazenamento local consome a concessão uma vez. |
| Eventos | Correlacionar evento com sessão, versão e sequência. Impor limite de bytes e rejeitar replay e alterações após encerramento. | Contratos locais e integração controlada. Para Codex, a sonda stdio confirmou inicialização real com perfil temporário e rede desativada. |
| Arquivos, projetos e ferramentas | Exigir capacidades independentes para leitura, escrita e ferramenta, escopo local selecionado, aprovação nativa e isolamento do processo. | Continuam desabilitados. Uma listagem de modelo ou uma CLI detectada só habilita descoberta. |
| Cancelamento e recuperação | Registrar a solicitação, a confirmação do Bridge, o resultado observado no transporte e a capacidade de atestar o estado do provedor. | Cancelamento anterior ao despacho recebe motivo próprio. Reiniciar o backend interrompe a sessão. Retomada exige suporte oficial e nova validação do escopo. |

A interface futura deve listar apenas operações anunciadas pelo dispositivo e aceitas pelo adaptador. Com capacidade, autenticação ou versão desconhecida, o gateway limita a integração ao diagnóstico. CLI, SDK e Remote Control nativo têm contratos e permissões distintos.
