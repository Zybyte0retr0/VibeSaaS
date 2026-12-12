# Inventário de recuperação do TalkByte · 12/12/2026

Arquivo de referência para recuperação. Não integrar estas branches históricas por cima da pilha atual. O código revisado está nos PRs #19, #20 e #46. B a G continuam pausadas.

Verificamos 22 árvores de trabalho, 55 branches locais e 48 remotas. Não havia stashes. A árvore de limpeza da versão reproduzia exatamente a árvore publicada em `a60fe77`. Nenhuma credencial, arquivo de ambiente, imagem, compilado, banco ou log foi adicionado.

O [PR #46](https://github.com/Zybyte0retr0/VibeSaaS/pull/46) recuperou o trabalho do desktop em `9bad8ee` sobre `b686bb7`, preservando os testes do #45. A regra de publicação está em `b8be26d` e o empacotamento em `5dda477`. Mantenha as prévias em rascunho até autorização explícita do dono no chat.

| Referência de recuperação | SHA | Observação |
| --- | --- | --- |
| [`backup/codex-v70-agents`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-agents) | `c2d20a5` | Validação local, incorporada no #19 |
| [`backup/codex-v70-install`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-install) | `56761d2` | Instalação, incorporada no #20 |
| [`backup/codex-v70-mobile`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-mobile) | `79373c4` | PWA, cópia textual de f3f2924. Os ícones já existem no #20 |
| [`backup/codex-v70-workspace`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-workspace) | `86f595d` | Threads antes da integração no #20 |
| [`backup/codex-v70-projects`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-projects) | `2ebdd65` | Projects antes da integração no #20 |
| [`backup/codex-v70-privacy`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-privacy) | `7d55c51` | Privacidade e CI, incorporadas no #20 |
| [`backup/codex-v70-audit`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-v70-audit) | `7ff4152` | Inventário anterior ao #20 |
| [`backup/codex-previa-original`](https://github.com/Zybyte0retr0/VibeSaaS/tree/backup/codex-previa-original) | `44000de` | Estado exato dos 19 arquivos sobre o #44. Inclui a falha de rolagem conhecida |

Para conferir a recuperação, execute `git ls-remote --heads origin "refs/heads/backup/codex-*"`. Use uma nova árvore de trabalho para examinar uma referência. As branches de arquivo não são candidatas a publicação. Os testes de integração devem usar a branch do #46.
