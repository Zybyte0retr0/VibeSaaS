# Matriz de integração

| Provedor | Categoria | Interface candidata | Estado |
| --- | --- | --- | --- |
| Ollama | Modelo local | HTTP em loopback | Cliente de texto experimental. Inferência real ainda exige modelo autorizado |
| Codex local | Agente de programação | App Server | CLI observada e contratos de inicialização verificados. Execução não habilitada |
| Claude Code | Agente de programação | Claude Agent SDK | Declarações verificadas e parser experimental. CLI indisponível nesta instância |
| Codex Cloud | Agente em nuvem | Interface oficial a verificar | Pendente. A documentação retornou 403 do proxy na v6.5. Nenhuma API privada utilizada |
| Gemini CLI | Agente de programação | Modo headless e saída estruturada | Em avaliação |
| OpenCode | Agente de programação | SDK ou servidor documentado | Em avaliação |
| GitHub Copilot CLI | Agente de programação | SDK oficial | Em avaliação |
| LM Studio | Modelo local | API de servidor local | Em avaliação |
| llama.cpp | Modelo local | API do servidor compatível com OpenAI | Em avaliação |

Para ativar uma integração nova, valide a versão, autenticação, escopos, saída, aprovação local e cancelamento em ambiente autorizado. O catálogo atual não anuncia provedores candidatos como conectados.

- [Gemini CLI headless](https://geminicli.com/docs/cli/headless/)
- [OpenCode SDK](https://opencode.ai/docs/sdk/)
- [GitHub Copilot SDK](https://github.com/github/copilot-sdk)
- [LM Studio REST API](https://lmstudio.ai/docs/developer/rest)
- [llama.cpp HTTP server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server)
