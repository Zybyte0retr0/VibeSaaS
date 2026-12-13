# Aparência

Em **Configurações → Aparência**, marque um tema e escolha **Salvar tema**. O mesmo tema vale em todos os workspaces da conta. Outras abas e dispositivos recebem a escolha na próxima página carregada.

| Tema | Uso |
| --- | --- |
| TalkByte | Padrão preto com texto branco, ações amarelas e detalhes vermelhos |
| Claro | Branco e preto, com cinzas para separar superfícies |
| Órbita | Violeta escuro e lavanda |
| Atlântico | Azul profundo e turquesa |
| Grafite | Cinza neutro com detalhes âmbar |
| Meia-noite | Azul-marinho com ciano |
| Alto contraste | Preto puro, branco, amarelo forte e contorno de foco mais espesso |

A migração 1009 define `account.theme` com valor inicial `classic`. A 1010 amplia a restrição sem redefinir preferências antigas. A rota autenticada `/settings` aceita só os sete identificadores de `themes.ts`. O servidor aplica o tema e a cor da barra ao renderizar o HTML. Login, inicialização e tela offline usam o padrão. A preferência não é gravada no armazenamento do navegador.

Ao alterar uma paleta, confira os pares de cores em `tests/theme.test.ts`. Rode `npm test` e `python3 -B tests/browser/themes.py` com Playwright e Chromium. Verifique também a troca de conta, o foco com teclado e a persistência ao reabrir o banco. Os testes de contraste medem os pares declarados e não substituem uma auditoria completa de acessibilidade.
