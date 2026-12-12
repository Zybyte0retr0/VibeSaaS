# Plano de integração

## Proposta para aprovação do dono · PRs #1 a #45

Consulta de 12/12/2026. Referências verificadas em `main` (`08e21cf`) e no #45 (`b686bb7`). O plano abaixo substitui as instruções históricas de merge. Nenhuma mudança de base, integração ou baixa de PR foi executada.

### Caminho recomendado

1. **Revisar a composição anterior.** Os PRs #1–#4 formam a base de comunicação. Os #5, #7, #9, #10, #12 e #14 cobrem Bridge e agentes. Os #6, #8 e #11 cobrem Feed. Os #13, #15 e #16 tratam de inventário, mensagens diretas e PostgreSQL. O #17 reúne esses incrementos. Cada ponta de #1 a #17 tem um commit posterior de remoção do template de ambiente. Os respectivos pais já são ancestrais do #45. Confira também os ajustes finais de cada PR, sem aplicar novamente a sequência inteira.
2. **Conferir a reconciliação.** O #18 (`a60fe77`) contém o empacotamento e a remoção do template. O #19 (`f39c201`) inclui #18 e a reconciliação da main. O #20 reúne os seis checkpoints. Os PRs #1 e #17 conflitam com a main em `docs/PRIVATE_SETUP.md`. O arquivo no #45 é idêntico ao do #17 e preserva o texto da main com as orientações de rotação. Não ressuscitar arquivos de ambiente nem descartar os acréscimos de segurança.
3. **Revisar a pilha de baixo para cima.** Compare #19 → #20 → #21–#24 → #25–#27 → #28–#33 → #34–#37 → #38–#40 pelos critérios da tabela. Depois confira #41 (plano e aceitação), #42 (conferência dos downloads), #43 (layout e Feed), #44 (notas) e #45 (rolagem e aviso de mensagem). Cada origem de #20 a #45 contém a ponta da base anterior. As regras de publicação antigas devem ceder ao consentimento explícito registrado no #46.
4. **Reduzir o número de integrações.** Após aprovação, criar uma candidata de integração a partir do SHA revisado do #45 para a main. Incluir nessa candidata a regra de consentimento do #46, revisada separadamente, antes de qualquer distribuição. Repetir a análise abaixo e a CI completa contra a main vigente. Preferir um único merge que preserve o histórico após aprovação final. Se a equipe preferir merges graduais, partir do #19 sobre a main e avançar em ordem numérica até #45, mudando a base de cada PR somente após o anterior, sem squash e com nova CI. Não combinar os dois caminhos.
5. **Só após validar o resultado na main**, propor ao dono o fechamento de #1–#17 como substituídos pela composição e #18 pelo #19. No caminho consolidado, #19–#45 que continuarem abertos também podem ser fechados como substituídos após comprovar a inclusão das mudanças. Registrar a referência da integração, preservar comentários, branches e tags. #46 é trabalho posterior e #47 é recuperação, ambos fora da decisão sobre os 45 originais.

### Verificações antes de decidir

Atualize os SHAs com `gh pr list --state open --limit 100 --json number,headRefOid,baseRefName,mergeable` e `git ls-remote --heads origin`. Em cópia isolada com esses objetos, rode `git merge-base --is-ancestor 08e21cf b686bb7` e compare `git merge-tree --write-tree 08e21cf b686bb7` com `git rev-parse 'b686bb7^{tree}'`. As árvores coincidiram na consulta. Se a main avançar, substitua as referências e refaça o ensaio. Revise o diff inclusive permissões de workflow e segredos. Exija lint, tipos, build, testes padrão, PostgreSQL descartável, navegador, scanners e aprovação humana. Qualquer divergência suspende a proposta. Uma decisão de merge não autoriza publicar uma release.

## Histórico da pilha #19 a #40 · plano de revisão e integração

Em 12/12/2026, os 22 PRs estavam abertos em rascunho com CI verde nas pontas consultadas, até o #40 (`39263e0`). Cada origem de #20 a #40 continha o commit da base anterior. As verificações na última coluna são critérios de revisão. Revalidar conflitos, CI e aprovações após qualquer troca de base.

### Ordem de revisão e verificações específicas antes de cada merge

Revise de baixo para cima, do #19 ao #40, comparando cada origem com sua
base imediata. As bases da tabela são as originais, antes de qualquer integração.

| PR | Origem | Base original | Entrega e verificação |
| --- | --- | --- | --- |
| #19 | `v70-core` | `release-platforms-v66` | CRITICAL-09 e 13. Conferir a migração 1005 e atualizar Bridge e backend juntos. Exigir aprovação local, concessão de uso único e revalidação do modelo. Confirmar zero chamadas nos casos bloqueados e uma no caso local controlado. A parada da inferência real segue pendente. |
| #20 | `integration/v70-checkpoints` | `v70-core` | CRITICAL-01 reúne instalação, threads, PWA, Projects, privacidade/CI e inventário parcial. Validar inicialização concorrente, atualização de 9 para 11 migrações, reaplicação e restauração. Conferir 1003 e 1004 sem perder 1005, origem exata dos formulários e cache apenas da tela offline e CSS. |
| #21 | `critical-10/postgres-concurrency` | `integration/v70-checkpoints` | CRITICAL-10 protege a escrita de canal com a trava de associação. Verificar com conexões independentes as duas ordens de revogação e escrita em canais, threads e Projects. Confirmar isolamento entre workspaces e recusa após remoção ou rebaixamento. |
| #22 | `critical-10/channel-sse` | `critical-10/postgres-concurrency` | Ordena mensagens por canal. Conferir a sequência associação → canal → geração do ID. O controle sem trava deve reproduzir a perda e o leitor SSE protegido deve retomar sem pular a mensagem de ID menor. |
| #23 | `critical-10/channel-rollback` | `critical-10/channel-sse` | Acrescenta testes e documentação. Confirmar que o rollback libera o próximo escritor sem evento revertido e que um segundo canal confirma enquanto a primeira transação continua aberta. |
| #24 | `critical-10/serialization-denial` | `critical-10/channel-rollback` | Trata SQLSTATE 40001 apenas nas travas de sessão e associação. Confirmar recusa após rollback, sem escrita nem erro 500, nos dois níveis de isolamento testados. Preservar os demais erros e a ordem das travas. |
| #25 | `docs/preview-2-7` | `critical-10/serialization-denial` | Histórico das prévias .2 a .7. Conferir correspondência com #19 a #24, datas de abertura em UTC, resultados e registro da CRITICAL-14 no handoff. |
| #26 | `docs/claude-desktop-handoff` | `docs/preview-2-7` | Transferência ao Claude Code Desktop. Conferir referências de branches, proteção do trabalho local no clone e atualização e instruções para Windows, Ollama e PostgreSQL. Distinguir instruções de testes efetivamente executados. |
| #27 | `docs/pr-stack-19-26` | `docs/claude-desktop-handoff` | Plano e histórico. Conferir referências do #19 ao #26 e distinguir os registros históricos das tags publicadas. |
| #28 | `critical-10/pool-recovery` | `docs/pr-stack-19-26` | Pool PostgreSQL opcional. Repetir carga, perda e recuperação em banco descartável, com espera limitada e sem perder escritas confirmadas. Preservar PGlite. |
| #29 | `critical-10/channel-session` | `critical-10/pool-recovery` | Escrita em canais e threads. Verificar logout e expiração durante a espera, na ordem sessão → associação → canal. |
| #30 | `critical-02/direct-session` | `critical-10/channel-session` | Mensagens diretas. Verificar revogação dos participantes, ordem das travas e isolamento entre workspaces. |
| #31 | `critical-02/channel-admin` | `critical-02/direct-session` | Criação de canal. Confirmar recusa após rebaixamento ou revogação enquanto a escrita espera. |
| #32 | `docs/product-spec` | `critical-02/channel-admin` | Especificação de produto. Separar propostas das entregas e manter B a G pausadas. |
| #33 | `critical-02/invite-session` | `docs/product-spec` | Convites e remoções. Conferir sessão revogada e rollback se o convite expirar na fila. |
| #34 | `product/agent-connections` | `critical-02/invite-session` | Conversas por IA e avisos. Verificar isolamento, duplicatas e eventos atrasados. Cotas reais seguem pendentes. |
| #35 | `product/identity` | `product/agent-connections` | Identidade parcial. Revisar migração 1006 e privacidade da busca. Colisão forçada e cadastro concorrente pendentes para a retomada de B. |
| #36 | `desktop/local-runtime` | `product/identity` | Servidor desktop. Revalidar banco novo, loopback, acesso sem credencial, reinício sem rede e porta ocupada. |
| #37 | `desktop/registration-label` | `desktop/local-runtime` | Cadastro. Repetir no Chromium a identificação acessível do apelido, login e logout. |
| #38 | `desktop/preview-installers` | `desktop/registration-label` | Instaladores. Conferir a tag em 00e7962, manifesto e anexos. Pendem testes nativos do EXE, DEB e AppImage. Não recriar o rascunho da versão. |
| #39 | `docs/preview-2-handoff` | `desktop/preview-installers` | Continuidade. Validar referências ao build e à versão privada, mantendo explícito o teste nativo pendente. |
| #40 | `docs/preview-2-install` | `docs/preview-2-handoff` | Guia de instalação e histórico. Conferir nomes, hashes e aviso de assinatura. Distinguir documentação posterior do pacote do #38. |

### Ordem de merge recomendada, somente após autorização

1. Confirmar que `release-platforms-v66` (PR #18) ainda é o destino acordado e contém a base revisada. Se o destino mudou, parar e recalcular a pilha. Este plano não inclui integrar em `main`.
2. Integrar **#19 → #20 → #21 → #22 → #23 → #24 → #25 → #26 → #27 → #28 → #29 → #30 → #31 → #32 → #33 → #34 → #35 → #36 → #37 → #38 → #39 → #40**, um de cada vez, no mesmo destino. Preferir commits de merge que conservem a ancestralidade. Manter as branches enquanto houver dependentes.
3. Após cada merge, confirmar que o destino contém o commit de origem aprovado. Antes de integrar o próximo PR, conferir e, quando autorizado, redirecionar sua base para esse destino. Por exemplo, após #19, revisar #20 contra `release-platforms-v66`. Integrar #20 apenas em `v70-core` deixaria a mudança fora do destino já atualizado.
4. A cada passo, comparar o novo diff com o incremento revisado. Se reaparecerem commits anteriores, houver squash, divergência ou conflitos, suspender a sequência e revisar a composição em branch separada, sem reescrever o histórico. Evitar publicar estados intermediários da CRITICAL-10 antes de validar o conjunto até #24.

### Antes de autorizar cada passo

- Registrar base e HEAD, conferir o diff, resolver comentários, sair do rascunho com autorização e exigir aprovações e CI verde na base atual. Repetir a validação se a base ou o HEAD mudar. Conferir lockfile, lint, tipos, build, testes, scanners e ausência de arquivos privados.
- Para #21 a #24, exigir também PostgreSQL descartável com `TALKBYTE_PG_PSQL` e dados sintéticos. Conferir respectivamente 3, 5, 7 e 8 testes de concorrência nas versões descritas. Testes pulados na suíte padrão não comprovam esses cenários.
- Ao resolver divergências, preservar a política de configuração privada já reconciliada no #19. Os conflitos históricos de #1 e #17 em `docs/PRIVATE_SETUP.md` pertencem àquelas branches. Não reaplicar os seis checkpoints do #20.
- Os pontos de sobreposição mais prováveis são as travas e os testes cumulativos de #21 a #24 e as notas de continuidade em `HANDOFF.md`. Preservar regressões anteriores e conferir se o próximo passo documental ainda corresponde à base integrada.

- Rever em conjunto as travas dos PRs #28 a #31 e #33 e as alterações de cadastro dos PRs #35 a #37. Preservar a separação entre o [teste do pacote publicado](../HANDOFF.md) e o código de uma futura integração. Os PRs #39 e #40 só alteram documentação.

## Histórico anterior ao plano da pilha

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
