# Aparência

O [PR #49](https://github.com/Zybyte0retr0/VibeSaaS/pull/49) oferece **sete paletas fixas e uma opção automática**. O padrão é TalkByte.

Em **Configurações → Aparência**, compare as miniaturas do chat, marque um tema e escolha **Salvar tema**. O mesmo tema vale em todos os workspaces da conta. Outras abas e dispositivos recebem a escolha na próxima página carregada.

| Tema | Uso |
| --- | --- |
| TalkByte | Padrão preto com texto branco, ações amarelas e detalhes vermelhos |
| Claro | Branco e preto, com cinzas para separar superfícies |
| Órbita | Violeta escuro e lavanda |
| Atlântico | Azul profundo e turquesa |
| Grafite | Cinza neutro com detalhes âmbar |
| Meia-noite | Azul-marinho com ciano |
| Alto contraste | Preto puro, branco, amarelo forte e contorno de foco mais espesso |

**Seguir o sistema** usa Claro no modo claro do aparelho e TalkByte no modo escuro. A miniatura dividida mostra as duas opções. A conta salva a escolha automática e cada aparelho resolve a paleta localmente. O navegador acompanha mudanças sem recarregar a página. Sem JavaScript, a escolha automática usa TalkByte.

## Preferências e compatibilidade

| Entrega | Migração | Efeito sobre a conta |
| --- | --- | --- |
| `d7dda3b` | 1009 | Cria `account.theme` com padrão `classic` e habilita TalkByte, Claro, Órbita e Atlântico. |
| `367c939` | 1010 | Aceita Grafite, Meia-noite e Alto contraste sem alterar escolhas existentes. |
| `ee28534` | 1011 | Aceita `system`. A tela mostra miniaturas das sete paletas e a prévia dividida. |

A rota autenticada `/settings` aceita os oito identificadores de `themes.ts`. O servidor entrega a preferência no HTML. Com `system`, o script local consulta `prefers-color-scheme` antes do CSS e atualiza a barra e o endereço do manifesto. O manifesto recebe só o identificador público da paleta. Login, inicialização e tela offline usam o padrão.

## O que ainda falta

- **Só neste aparelho** ainda não está disponível. Em dois aparelhos, “Seguir o sistema” pode mostrar cores diferentes porque cada um usa o modo local. Salvar uma paleta fixa altera a preferência da conta inteira.
- O [plano mestre do PR #50](https://github.com/Zybyte0retr0/VibeSaaS/pull/50) prevê Terminal, escala de fonte, densidade e um controle próprio de redução de animações. Essas opções continuam pendentes.
- **PWA instalada** precisa de validação nativa. Confira em dois aparelhos com modos opostos se a barra acompanha a página ao abrir, trocar o modo e reabrir. A atualização das cores do aplicativo instalado depende do navegador.

## Como conferir

1. Com Node.js 24 e o lockfile do projeto, execute `npm ci` e `npm test`. Os testes verificam as sete paletas, a persistência após reabertura do banco e o isolamento entre contas.
2. Com Playwright e Chromium, execute `python3 -B tests/browser/themes.py`. Confira miniaturas a 360 px, troca automática sem recarregar, cor da barra e manifesto.
3. Ao mudar uma paleta, mantenha pelo menos 4,5:1 para texto normal e 3:1 para bordas de controle e sinal nos pares cobertos por `tests/theme.test.ts`. Confirme também a navegação por teclado e o foco visível. Os testes de pares não cobrem todas as combinações de tela e estado.
