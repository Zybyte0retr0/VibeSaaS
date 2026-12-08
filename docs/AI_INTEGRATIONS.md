# Integrações de IA

| Integração | Estado | Evidência |
| --- | --- | --- |
| TalkByte Bridge | Verified | Pareamento real, heartbeat e revogação pelo cliente Node |
| Codex local | Pending | Repositório oficial `openai/codex` acessível. Avaliar App Server, notificações, aprovação e cancelamento com cliente local autorizado |
| Claude Code | Pending | Repositórios oficiais do CLI e do Agent SDK acessíveis. Validar escopos, condições comerciais e reaproveitamento do login local autorizado |
| Codex Cloud | Blocked | A página oficial retornou 403 no proxy desta máquina. Contrato de API pública ainda precisa de verificação |
| Demais agentes | Pending | Compatibilidade depende de documentação oficial e testes com a versão real |

O proxy também retornou 403 nas páginas oficiais de App Server, Claude Code Remote Control e Claude Agent SDK. As consultas Git confirmaram a disponibilidade dos repositórios de origem. As capacidades ainda precisam de teste.

## Triagem v6.2

As origens oficiais de Claude Agent SDK, Codex, Gemini CLI, OpenCode, GitHub Copilot CLI e Ollama responderam a consultas Git. As interfaces candidatas são, respectivamente, o Agent SDK, o App Server, o modo programático da CLI, o SDK ou servidor do OpenCode, a interface programática do Copilot e a API local do Ollama. Cada uma ainda precisa de verificação de versão, termos, permissões e contrato. Nenhum adaptador de IA foi habilitado neste incremento. A operação `bridge.probe` confirma apenas a conectividade do Bridge.
