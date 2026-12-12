# Plano de integração

A revisão v6.6 conferiu as bases, os commits e a CI da pilha abaixo no GitHub privado. Cada PR estava aberto, em rascunho e com a verificação de qualidade concluída com sucesso na revisão indicada. A situação se refere a esses commits. A integração em branches permanentes depende de revisão e autorização.

| PR | Branch | Base | Commit verificado | Escopo |
| --- | --- | --- | --- | --- |
| [#1](https://github.com/Zybyte0retr0/VibeSaaS/pull/1) | `collaboration-bridge` | `main` | `c396d88` | Contas, workspaces, canais, SSE e pareamento |
| [#2](https://github.com/Zybyte0retr0/VibeSaaS/pull/2) | `bridge-local-approval` | `collaboration-bridge` | `7e54291` | Pedido e decisão local do Bridge |
| [#3](https://github.com/Zybyte0retr0/VibeSaaS/pull/3) | `bridge-remote-sessions` | `bridge-local-approval` | `33be362` | Diagnóstico com sessão, eventos e revogação |
| [#4](https://github.com/Zybyte0retr0/VibeSaaS/pull/4) | `feed-rss-import` | `bridge-remote-sessions` | `679300e` | Importação manual de RSS |
| [#5](https://github.com/Zybyte0retr0/VibeSaaS/pull/5) | `secure-agent-adapter` | `feed-rss-import` | `41e4c71` | Adaptador Ollama experimental |
| [#6](https://github.com/Zybyte0retr0/VibeSaaS/pull/6) | `feed-source-management` | `feed-rss-import` | `53e1c5e` | Fontes, importações e favoritos |
| [#7](https://github.com/Zybyte0retr0/VibeSaaS/pull/7) | `remote-ai-end-to-end` | `secure-agent-adapter` | `2f2dee9` | Geração remota com aceite local e SSE |
| [#8](https://github.com/Zybyte0retr0/VibeSaaS/pull/8) | `feed-atom-import` | `feed-source-management` | `48723e8` | Atom, filtro e exportação |
| [#9](https://github.com/Zybyte0retr0/VibeSaaS/pull/9) | `durable-agent-sessions` | `remote-ai-end-to-end` | `4198fe5` | Auditoria durável de sessões |
| [#10](https://github.com/Zybyte0retr0/VibeSaaS/pull/10) | `provider-capability-contracts` | `remote-ai-end-to-end` | `60c6539` | Verificação offline dos contratos Codex e Claude |
| [#11](https://github.com/Zybyte0retr0/VibeSaaS/pull/11) | `secure-feed-networking-v66` | `feed-atom-import` | `372acb4` | Política HTTPS para o Feed, validada em testes controlados e ainda desconectada das rotas |
| [#12](https://github.com/Zybyte0retr0/VibeSaaS/pull/12) | `gateway-v66` | `provider-capability-contracts` | `4d50a38` | Catálogo local de provedores e contratos experimentais Codex e Claude |

| [#13](https://github.com/Zybyte0retr0/VibeSaaS/pull/13) | `inventory-v66` | `durable-agent-sessions` | `2615052` | Inventário, privacidade e prontidão |
| [#14](https://github.com/Zybyte0retr0/VibeSaaS/pull/14) | `bridge-desktop-v66` | `remote-ai-end-to-end` | `d36e278` | CLI e instaladores do Bridge |
| [#15](https://github.com/Zybyte0retr0/VibeSaaS/pull/15) | `messaging-v66` | `feed-rss-import` | `2a7f916` | Mensagens diretas privadas |
| [#16](https://github.com/Zybyte0retr0/VibeSaaS/pull/16) | `postgres-schema-validation-v66` | `durable-agent-sessions` | `1e9c989` | Teste de esquema em PostgreSQL 17 |

## Ordem e composição

1. Revise a cadeia #1 → #2 → #3 → #4.
2. Depois do #4, revise #5 → #7 e #6 → #8 de forma independente.
3. Sobre #7, revise #9 e #10 em paralelo. Nenhum dos dois exige o outro.
4. Revise #11 sobre #8 e #12 sobre #10 de forma independente. A política HTTPS ainda precisa de validação de TLS e saída em staging. O catálogo não habilita inferência por Codex ou Claude.
5. Revise #13 e #16 sobre #9, #14 sobre #7 e #15 sobre #4. A branch integration-v66 reúne os incrementos para testes e continuidade. A integração definitiva na main exige revisão e autorização.
6. Antes de propor qualquer mudança de base, confirme a árvore resultante e verifique se a revisão não inclui commits inesperados. Reexecute a validação quando um commit de origem mudar.

A migração 1002 pertence às mensagens diretas. A migração 6 pertence à gestão de fontes do Feed. A auditoria usa o identificador 1001. O PR #9 corrige o marcador 6 que a auditoria usava na primeira revisão em bancos que ainda não aplicaram a gestão de fontes. A recuperação assume um backend por banco e marca sessões ativas como interrompidas. Um teste com banco temporário reaberto cobre essa transição.

## Reprodução da composição verificada

Na v6.6, a composição de #9, #10 e #8 foi conferida sem conflitos. Esses três commits contêm a pilha #1 a #10. Em uma árvore limpa, instalação pelo lockfile, lint, análise de tipos, build e 18 testes passaram, incluindo RSS, Atom, autorização e recuperação. Os PRs #11 e #12 possuem resultados de CI próprios e ficam fora desse total.

O procedimento abaixo requer Node.js 24 e os três commits disponíveis no clone. O commit temporário é criado sem alterar referências locais ou publicadas.

```sh
set -eu
pair=$(git merge-tree --write-tree 4198fe5 60c6539)
preview=$(git -c user.name=TalkByte -c user.email=talkbyte@users.noreply.github.com \
  commit-tree "$pair" -p 4198fe5 -p 60c6539 -m 'Integration validation')
tree=$(git merge-tree --write-tree "$preview" 48723e8)
review=$(mktemp -d)
git archive "$tree" | tar -x -C "$review"
cd "$review"
npm ci
npm run lint
npm run typecheck
npm run build
npm test
```

Execute também Gitleaks no Git e nos arquivos gerados aplicáveis, Semgrep e `npm audit` antes de publicar novos commits.

Consulte [inventário do protocolo](MASTER_PROTOCOL_INVENTORY.md) e [critérios de produção](PRODUCTION_READINESS.md) para acompanhar os requisitos que exigem validação independente de CI.

A composição ampliada na branch integration-v66 reúne os PRs #1 a #16. Foram resolvidos localmente os conflitos de documentação do Feed e a contagem de migrações legadas no teste de integração. Em instalação limpa, lint, typecheck, build e 29 testes passaram. A checagem de esquema executou as oito migrações no PostgreSQL 17.6 e reaplicou a validação após restore. A aplicação segue usando PGlite. A main permanece a base de revisão.

## Composição em revisão v7.2

A base de distribuição publicada no PR #18 era `a60fe77` com dois checks bem-sucedidos. A `main` estava em `08e21cf`. Os PRs #1 e #17 apresentavam conflito em `docs/PRIVATE_SETUP.md`. Os PRs #2 a #16 e #18 apareciam integráveis. Os heads dos PRs #1 a #17 não apresentavam checks no rollup consultado após a remoção descentralizada de arquivos de ambiente.

A composição `v70-core` parte do código do #18 e inclui a correção de configuração da main. O commit local de integração `fcd1d4a` preservou as instruções de segurança da distribuição, que englobam as da main. `git merge-tree --write-tree 08e21cf HEAD` verifica a compatibilidade dessa composição. Os PRs históricos mantêm suas bases. Para integração futura, revisar a diferença consolidada e as migrações em um banco descartável, selecionar um único caminho para entrada na main e obter autorização para o merge.

## CRITICAL-01 · Composição de revisão

A branch `integration/v70-checkpoints` usa `v70-core` em `f39c201` como base. O commit `d314113` aplica as diferenças revisadas dos seis checkpoints locais sobre `a60fe77`. As referências originais ficaram separadas. O histórico da composição é linear e o PR #19 mantém sua base `release-platforms-v66`.

| Origem | Decisão |
| --- | --- |
| Instalação `56761d2` | Usar o inicializador em loopback e incluir os recursos públicos rastreados da PWA. |
| Threads `86f595d` | Integrar 1003, páginas e SSE existentes. Preservar os testes anteriores e a navegação de foco da PWA. |
| PWA `f3f2924` | Manter uma política de referrer, validar Origin e restringir imagens, manifesto e worker à própria origem. |
| Projects `2ebdd65` | Integrar 1004 e a camada de dados sem adicionar rotas ou acesso pelo Bridge. |
| Privacidade `7d55c51` | Verificar o índice na CI e validar os três ZIPs temporários antes da cópia ao destino. |
| Inventário `7ff4152` | Preservar as seções 00–29 como [registro parcial histórico](V7_REQUIREMENTS_INVENTORY.md). |

O GitHub indicou conflito dos PRs #1 (`957d38f`) e #17 (`7cee476`) sobre `main` (`08e21cf`). A simulação com `git merge-tree --write-tree --name-only` indicou somente `docs/PRIVATE_SETUP.md`. O documento da composição é idêntico ao de #17 e conserva todo o texto de main. A resolução herdada de `v70-core` já contém a seção de segurança e rotação. Não reintroduza os PRs históricos em cima desta árvore.

Para revisar, compare `git diff f39c201..HEAD`, constate `git merge-base --is-ancestor 08e21cf HEAD` e compare a saída de `git merge-tree --write-tree 08e21cf HEAD` com `git rev-parse HEAD^{tree}`. Após qualquer avanço das bases, repita a simulação e os testes na nova composição. Mantenha o caminho de revisão #18 → #19 → composição. Uma futura integração em main exige autorização própria.
