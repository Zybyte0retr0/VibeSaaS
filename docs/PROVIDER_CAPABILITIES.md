# Capacidades de provedores

Execute `node apps/bridge/providers.mjs` no computador do operador. O catálogo JSON versão 1 é local. As sondas paralelas usam `codex --version`, `claude --version` e os endpoints fixos de versão e modelos do Ollama em loopback. Ausência ou erro de sonda aparece como indisponibilidade. A sonda de versão tem limite de 1,5 s e 4 KiB. Ela usa executáveis confiáveis já instalados no PATH da conta.

| Provedor | Evidência no catálogo | Operações habilitadas pelo cliente |
| --- | --- | --- |
| Ollama | Endpoint de versão e lista de modelos locais | Geração de texto com modelo selecionado e aprovação local. Eventos de texto e conclusão. Cancelamento cobre o transporte |
| Codex local | CLI instalada e versão reconhecida. Autenticação sem verificação | Contrato experimental de inicialização. Geração e ferramentas pendentes |
| Claude Code | CLI instalada e versão reconhecida, quando disponível. Autenticação sem verificação | Contrato experimental de leitura de eventos do Agent SDK. Geração e ferramentas pendentes |
| Codex Cloud | Integração pendente | Nenhuma |

Ollama só anuncia uma operação de texto no catálogo após listar pelo menos um modelo local. O fluxo remoto continua anunciando ao servidor apenas o modelo escolhido explicitamente pelo operador. A presença em catálogo no dispositivo não equivale a autorização para executar.

## Contratos experimentais

O Codex App Server examinado reportou `0.172.0-alpha.2`. O módulo monta somente `initialize` e valida a resposta correlacionada antes de produzir a notificação `initialized`. A negociação mantém API experimental desativada. O parser limita tamanho, recusa métodos inesperados, não aceita repetição da resposta e não repassa os campos privados do servidor. O módulo não inicia o App Server.

O contrato Claude lê o formato `SDKPartialAssistantMessage` e `SDKResultMessage` das declarações publicadas do Agent SDK `0.3.337`. Vincula os frames a uma sessão, descarta repetições e conteúdo de ferramentas, limita o número de frames a 512 e o texto a 64 KiB. Códigos de término não carregam mensagens privadas de erro. O módulo não inicia a CLI nem carrega o SDK.

Os testes exercitam frames sintéticos de contrato. Para verificar os artefatos publicados, consulte [Integrações de IA](AI_INTEGRATIONS.md). Versão detectada, contrato estático, uso autorizado e inferência real são evidências distintas.

- [OpenAI Codex App Server](https://developers.openai.com/codex/app-server)
- [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)
- [API Ollama](https://docs.ollama.com/api/introduction)
