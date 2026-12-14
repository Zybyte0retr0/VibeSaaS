# Capacidades de provedores

Execute `node apps/bridge/providers.mjs` no computador do operador. O catálogo JSON versão 1 é local. As sondas paralelas usam `codex --version`, `claude --version` e os endpoints fixos de versão e modelos do Ollama em loopback. Ausência ou erro de sonda aparece como indisponibilidade. A sonda de versão tem limite de 1,5 s e 4 KiB. Ela usa executáveis confiáveis já instalados no PATH da conta.

| Provedor | Evidência no catálogo | Operações habilitadas pelo cliente |
| --- | --- | --- |
| Ollama | Endpoint de versão e lista de modelos locais | Geração de texto com modelo selecionado e aprovação local. Eventos de texto e conclusão. Cancelamento cobre o transporte |
| Codex local | CLI instalada e versão reconhecida. Autenticação sem verificação | Texto experimental no gateway v3 via App Server. Modo pasta com aprovação remota de leitura e edição, só após a versão constar em `TALKBYTE_VERIFIED_RELAYS`. Sem isso, sem aprovação de ferramentas |
| Claude Code | CLI instalada e versão reconhecida, quando disponível. Autenticação sem verificação | Texto experimental no gateway v3 via CLI com stream JSON. Ferramentas desabilitadas, exceto no modo pasta com aprovação remota (`--permission-prompt-tool`), só após a versão constar em `TALKBYTE_VERIFIED_RELAYS` |
| Codex Cloud | Integração pendente | Nenhuma |

Ollama só anuncia uma operação de texto no catálogo após listar pelo menos um modelo local. O fluxo remoto continua anunciando ao servidor apenas o modelo escolhido explicitamente pelo operador. A presença em catálogo no dispositivo não equivale a autorização para executar.

## Contratos experimentais

O Codex App Server examinado reportou `0.172.0-alpha.2`. O módulo de negociação monta somente `initialize` e valida a resposta correlacionada antes de produzir a notificação `initialized`. A negociação mantém API experimental desativada. O parser limita tamanho, recusa métodos inesperados, não aceita repetição da resposta e não repassa os campos privados do servidor. O adaptador separado codex.mjs inicia o App Server apenas no fluxo gateway.

O contrato Claude lê o formato `SDKPartialAssistantMessage` e `SDKResultMessage` das declarações publicadas do Agent SDK `0.3.337`. Vincula os frames a uma sessão, descarta repetições e conteúdo de ferramentas, limita o número de frames a 512 e o texto a 64 KiB. Códigos de término não carregam mensagens privadas de erro. O adaptador separado claude-code.mjs usa o decodificador com a saída da CLI.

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
| Arquivos, projetos e ferramentas | Exigir capacidades independentes para leitura, escrita e ferramenta, escopo local selecionado, aprovação nativa e isolamento do processo. | Desabilitados por padrão. Só o modo pasta autorizada (migração 1017) os habilita, com aprovação por pedido e versão verificada. Uma listagem de modelo ou uma CLI detectada só habilita descoberta. |
| Cancelamento e recuperação | Registrar a solicitação, a confirmação do Bridge, o resultado observado no transporte e a capacidade de atestar o estado do provedor. | Cancelamento anterior ao despacho recebe motivo próprio. Reiniciar o backend interrompe a sessão. Retomada exige suporte oficial e nova validação do escopo. |

A interface futura deve listar apenas operações anunciadas pelo dispositivo e aceitas pelo adaptador. Com capacidade, autenticação ou versão desconhecida, o gateway limita a integração ao diagnóstico. CLI, SDK e Remote Control nativo têm contratos e permissões distintos.

## Gateway A1 · Validação pendente no computador do dono

O catálogo local continua separado da execução. O comando explícito `gateway` verifica versão, opções e estado local pelo código de saída. O operador escolhe o modelo. Claude Code e Codex não anunciam listagem de modelos nem cota. Retomada (`session.resume`) e confirmação de parada (`cancel.confirm`) só são aceitas pelo servidor para versões em `TALKBYTE_VERIFIED_NATIVE` (padrão vazio). Retomada: o Bridge guarda o id nativo localmente (Claude `--resume`, Codex `thread/start` persistente e `thread/resume`), nunca o envia ao servidor e esquece a entrada se a retomada falhar. Parada: Codex envia `turn/interrupt` e espera `turn/completed` `interrupted` do mesmo turno; Claude recebe SIGINT (ao grupo de processos, em POSIX) e a saída do processo é a prova; em ambos, até 5 s, depois SIGKILL. A aprovação remota de ferramentas só é anunciada no modo pasta, para versões listadas em `TALKBYTE_VERIFIED_RELAYS`. Sem `cancel.confirm`, o cancelamento se limita ao transporte. Veja as [sondas individuais](BRIDGE_LOCAL_TESTING.md). Testes sintéticos não comprovam login, disponibilidade do modelo nem resposta real.
