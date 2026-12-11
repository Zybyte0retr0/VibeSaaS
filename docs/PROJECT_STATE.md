# Estado do projeto

## Incremento Feed v6.4

O Feed importa Atom e RSS por colagem, filtra publicações por categoria e exporta favoritos privados em JSON paginado. O servidor continua sem baixar URLs.

## Incremento Feed v6.3

O Feed oferece fontes manuais categorizadas, histórico de importações, favoritos, busca, paginação e remoção de fontes com preservação de publicações existentes. As operações são privadas por conta e preservam o parser RSS seguro. Este incremento parte diretamente do PR #4, sem depender do adaptador experimental.

## Implementado e verificado

A fundação Node.js 24, TypeScript, HTML no servidor e PGlite continua funcional. O cadastro cria um workspace pessoal associado a uma organização. Contas podem participar de outros workspaces por convite. O proprietário gera e revoga convites e membros. Administradores criam canais, membros trocam mensagens e convidados podem ler.

O SSE entrega mensagens do canal por ordem de ID, recupera eventos a partir do cursor e revalida o acesso a cada consulta. Presença, digitação, notificações e contagem de não lidas estão pendentes. O Bridge local usa conexões de saída para pareamento, heartbeat e revogação. O primeiro fluxo com decisão local registra confirmação ou recusa de atividade e bloqueia solicitações canceladas, expiradas ou de dispositivos revogados.

As migrações numeradas preservam dados existentes. O contrato de persistência permite implementar outro adaptador sem alterar as rotas. PGlite continua sendo o único adaptador validado. Em PostgreSQL convencional, a próxima etapa é testar pool, concorrência de migrações, isolamento no banco, backups e restauração. O SSE usa polling em intervalos de um segundo e precisa de fanout e avaliação de carga para a produção.

## Qualidade

Lint, análise de tipos, build e testes HTTP incluem colaboração com três contas, convites expirados, revogados e usados, revogação de sessão SSE e pareamento pelo cliente Bridge real. Gitleaks é aplicado no checkout, build e histórico. O Semgrep usa quatro regras locais. A auditoria npm retornou zero vulnerabilidades. O OSV Scanner identificou os pacotes, mas a consulta ao serviço de advisories retornou 403.

## Continuidade

- **Verified** — Fundação, código preservado em Git local, autorização de canais, colaboração, entrega por SSE, Bridge inicial, segurança local e continuação de dados.
- **Verified** — Repositório GitHub privado com a fundação em `main`. O incremento de colaboração foi publicado em `collaboration-bridge` e está no [PR #1](https://github.com/Zybyte0retr0/VibeSaaS/pull/1).
- **Pending** — Sessões remotas e adaptadores, presença, digitação, PWA, feed, integrações externas, scanners complementares e validação de publicação e restauração da configuração Cloud.
- **Implemented** — Configuração do Private Setup e instruções para reproduzir a instalação de uma skill documental auditada.

Consulte [Roadmap](ROADMAP.md), [Segurança](../SECURITY.md) e [Protocolo Bridge](REMOTE_PROTOCOL.md).

A revisão v6.6 usa o [inventário das 150 etapas](MASTER_PROTOCOL_INVENTORY.md), o [plano de integração](PR_INTEGRATION_PLAN.md) e os [critérios de produção](PRODUCTION_READINESS.md) como referências compartilhadas entre branches.

A composição limpa dos PRs #1 a #10 passou em lint, análise de tipos, build e 18 testes. A política de rede do Feed (#11) e o catálogo de provedores (#12) têm CI própria. Os downloads de fontes externas seguem desabilitados nas rotas e o catálogo não inicia sessões de inferência por Codex ou Claude.

## Codex Cloud

O rascunho existente instala com `npm ci --cache /workspace/.talkbyte-npm` e `npm run build` na raiz do checkout. Use Node.js 24, `npm run start` e a rota `/health`. O banco embarcado dispensa variáveis obrigatórias. O processo atual tem apenas portal SSH. A instalação da skill documental pode ser repetida pelo script em scripts/setup.

Para publicar um snapshot, abra **Settings → Codex Cloud → Environments → VibeSaaS**, revise e salve o rascunho e selecione **Publish**. A publicação e a restauração em uma nova tarefa Cloud continuam pendentes.

## Continuidade v6.2

A tela Remote Control e o Bridge suportam sessões de diagnóstico com aprovação local, recuperação de sessão, eventos ordenados, cancelamento, prazo e revogação durante a operação. O teste HTTP valida concorrência na criação, isolamento, rejeição de transições fora de ordem, replay e fechamento do stream quando o dispositivo é revogado. Os PRs #1 e #2 mantêm a ordem de revisão com CI aprovada. A integração com fornecedores de IA continua pendente de adaptação e validação.

O Feed v6.2 importa RSS colado no navegador como fonte privada por conta, deduplica URLs e testa o isolamento e a rejeição de XML inválido. Atualização automática, Atom e integração com X continuam pendentes.

## Continuidade v6.3

Os PRs #1 a #4 permanecem em rascunho e passaram na CI. O próximo incremento contém um adaptador experimental Ollama com detecção, concessão local de texto, NDJSON e abortamento do transporte. Os testes usam respostas controladas. Codex local está instalado, porém sem inferência autorizada para o TalkByte. Ollama está indisponível nesta máquina. Execução de um modelo, integração remota de IA e cancelamento do processo de inferência seguem pendentes.

## Continuidade v6.4

O incremento Remote AI parte do PR #5. O PR #6 continua um ramo independente. A geração remota experimental vincula navegador, backend, Bridge e adaptador Ollama com aprovação local, envio de eventos, SSE, cancelamento confirmado no transporte e revogação durante streaming. O teste usa respostas controladas e mede a interrupção do transporte. Não houve inferência real nesta instância. O estado de geração é volátil por desenho. O próximo teste requer um Ollama autorizado com modelo instalado e medição da interrupção no servidor de inferência.

## Continuidade v6.5

A auditoria de geração é durável no PGlite. Estado e evento são gravados juntos. Prompts e respostas continuam voláteis. A recuperação marca operações ativas como interrompidas em vez de repetir inferência. Os testes HTTP exercitam reinício com banco real, replay, aprovações concorrentes e cancelamento em disputa com conclusão. O Ollama segue indisponível no loopback da máquina. Nenhum modelo foi baixado ou executado.

## Entrega integrada v6.6

A branch integration-v66 reúne os PRs #1 a #16 para continuidade. O Bridge é instalável por usuário no Linux e tem instalador PowerShell e DPAPI aguardando validação no Windows. A comunicação inclui mensagens diretas 1:1 com SSE e autorização reavaliada. O catálogo detecta provedores locais e separa contratos experimentais de execução autorizada. O Feed mantém RSS e Atom manuais. O transporte HTTPS ainda aguarda validação operacional. A validação de esquema e restore no PostgreSQL 17.6 é separada do runtime PGlite. Consulte o plano de integração e CLAUDE.md.

## Incremento crítico v7.2

A distribuição `a60fe77` foi o ponto de partida confirmado. A composição `v70-core` inclui o estado da main e a correção de formulários e despacho no Bridge. A negociação de inicialização do Codex foi exercitada com o binário Linux real e perfil descartável. O diagnóstico Ollama foi implementado e o serviço estava indisponível nesta máquina. A versão publicada do produto continua 0.1.0 Preview 1. Os dois protocolos armazenados usam `%USERPROFILE%` para proteger o nome do perfil Windows.

O catálogo de modelos da plataforma permite escolher Astra ou Sol e o esforço na criação de um subagente. A revisão crítica independente foi solicitada com Astra Ultra. A sessão principal não tem um comando de troca de modelo ou de esforço em andamento. O [HANDOFF](../HANDOFF.md) contém o ponto exato de troca manual.

A medição local da composição v7 anterior a esta correção, com 30 consultas a /health por cenário no Linux x64/Node 24, registrou 2.669 ms até saúde em banco novo e 182 ms na reabertura no mesmo processo. Os RSS medidos foram 488 e 458 MiB. O ensaio usa PGlite e loopback; hardware de referência, navegador e distribuição Windows ainda precisam de medições próprias. Reproduza com `npm run build && node scripts/measure-local.mjs`.
