# Progresso do TalkByte · 14 de dezembro de 2026

**T3 · Revisão dirigida do [plano mestre](MASTER_PLAN.md).** Referência de produto [PR #54](https://github.com/Zybyte0retr0/VibeSaaS/pull/54), código e testes em `4a2324c`, checkpoint V3 em `5cdd3df`. A3 concluída no escopo local. A4 validada até 4/8. Nenhuma área recebeu aceite de produção. Esta revisão não substitui a auditoria da etapa 12.

**Estimativas de planejamento:** 75% para a candidata Preview 7, 65% para um MVP privado e 40% para a visão completa. Cada meta tem seu próprio escopo e seus próprios pesos, detalhados abaixo. A ausência de validação física ou de autorização continua bloqueando as respectivas entregas.

## 1. O que está na branch avaliada

Há uma divergência importante na seção 0 do plano mestre. O [PR #49](https://github.com/Zybyte0retr0/VibeSaaS/pull/49) tem [CI verde](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/49064913223) em `4af1088`. O ancestral comum com o #54 é `f1b74c2`. A interface de workspaces (`62e8c67`) e os temas (`d7dda3b`, `367c939`, `ee28534`) vieram depois da separação. Estar na base declarada de um PR não garante que os commits posteriores estejam no seu conteúdo.

- **No #54** há dados e rotas de workspaces, trilho de navegação e tema padrão. O registro de migrações passa de 1008 a 1012 e segue até 1015. As migrações 1009–1011 continuam reservadas ao #49. A 1016 está proposta para D.
- **Antes de integrar** comparar `git log --oneline f1b74c2..4af1088` e `git branch --contains ee28534`. Conferir `apps/web/src/migration-plan.ts`, `views.ts` e os testes de atualização a partir de bancos das duas pontas. Exigir dados preservados, gestão de membros, temas e chats funcionais juntos. D1 cabe ao fundador. Nenhuma composição foi feita nesta revisão.

## 2. Funcionalidades e evidências

**Legenda.** N = não iniciada. L = planejada, com escopo definido. P = parcial, com uma parte utilizável e outra ausente. I = implementada sem validação do cenário indicado. V = implementada e validada no escopo descrito. R = pronta para produção, com aceite operacional e nativo. Um teste de contrato só valida o contrato. A classificação toma como referência a árvore do #54, salvo quando outra versão está explícita.

| Funcionalidade | Estado | Evidência e limite |
| --- | --- | --- |
| Cadastro, login, logout, sessão, reinício e perfil B | V | `tests/workspace.test.ts` e `identity.test.ts`. Nome normalizado, apelido filtrado, código único com repetição limitada, busca exata opcional e migração de contas. |
| Canais, mensagens diretas e threads | V | Histórico, paginação, isolamento, SSE com cursor, rollback e revogação exercitados em `workspace.test.ts` e `postgres-concurrency.test.ts`. |
| C · Associações, papéis, convites, saída e revogação | V | Migração 1008, `workspaces.test.ts`, acesso por sessão, concorrência e invalidação entre instâncias. |
| C · Criar, alternar e administrar pela interface | P | Trilho e rotas presentes. O painel ampliado e os testes de navegador do #49 faltam nesta ponta. Não há aceite conjunto para transferência de dono, renomeação ou exclusão. |
| Projects e acesso da IA a diretórios | P | `checkpoint-migrations.test.ts` cobre dados e permissões de projetos e tarefas. A seleção segura de pastas no desktop e a execução isolada pelo celular continuam pendentes. |
| RSS/Atom manual | V | Importação, filtros, fontes, favoritos privados, deduplicação e exportação em `workspace.test.ts`. |
| Atualização externa do Feed | P | `feed-network.test.ts` exercita bloqueio de redes internas, redirecionamentos, tamanho e concorrência com transporte controlado. A tela trabalha com importação manual. |
| Desktop e Bridge locais | V | Perfil privado, porta dinâmica, reinício, segunda instância, diagnóstico e proteção POSIX em `desktop.test.ts`, `bridge-desktop.test.ts` e `release-launch.test.ts`. Escopo de laboratório Linux. |
| A1 · Registro v3, capacidades, conexão, diagnóstico e concessão | V | `gateway.test.ts`, `gateway-bridge.test.ts` e `workspace.test.ts`. Pareamento, autorização, uso único, recusa de replay, cancelamento do transporte e revogação. |
| A1 · Texto real com Claude Code, Codex e Ollama | I | Adaptadores presentes. Contratos e origem local do modelo testados com fontes sintéticas. Faltam sondas autorizadas do fundador e prova de interrupção no provedor. |
| A1 · Retomar sessão nativa e confirmar parada pelo fornecedor | L | Capacidades previstas na seção 3.1. Retomar o SSE do TalkByte e abortar o transporte não comprovam esses recursos. |
| A2 · Código, QR, confirmação, revogação e decisão única local | V | `device-link.test.ts` e `browser/device_link.py` a 390 px. Aprovação simultânea testada por adaptador sintético, inclusive recusa após revogação. |
| A2 · Controle entre redes e em telefone físico | P | Fluxo local validado. Faltam D2, HTTPS privado, aparelho real e confirmação das políticas de inatividade e de taxa da seção 3.4. |
| A3 · Chat por conexão, SSE, aprovação, parada e histórico opcional | V | `agent-chats.test.ts`, `workspace.test.ts` e `browser/agent_chats.py`. Tentativa isolada, lacunas, duplicatas, troca de chat e exclusão. Histórico desligado por padrão, prazos de 7, 30 ou 90 dias. |
| A4 · Medidores, sala privada, contador, leitura e lembretes | V | 1015 e passos 1–4. Horário da fonte, rótulos distintos, duas abas, reinício, dois consumidores, troca de ciclo e cancelamento. Validação com fonte sintética. |
| A4 · Cotas oficiais e notificação na página | P | Sala persistente e botão de permissão da aba. Nenhuma fonte real de cota aprovada. Faltam preferência efetiva por conta e deduplicação por aparelho. |
| A4 · Preferências, Electron e Web Push | L | Esquema de preferências, inscrições e entregas já criado. [Passos 5–8](LIMIT_NOTICES_PLAN.md) ainda sem fluxo completo de consentimento, envio, recuperação e descarte. |
| D · Comunidades e Dev com SI | L | [Plano de comunidades](COMMUNITIES_PLAN.md). Catálogo, salas, entrada, papéis, moderação, denúncias, bloqueio e antispam por construir. Sem comunidade pré-carregada. |
| G · Feed do X | L | OAuth com PKCE, timeline, sincronização e desconexão previstos. Dependem de escopo oficial e custo autorizado (D4). |
| E · Rede de desenvolvedores | L | Publicar código e texto, seguir, comentar, curtir, salvar, denunciar, moderar e navegar em Seguindo, Tópicos e Recentes. RSS não atende a esses critérios. |
| F · Repertório de skills | L | Catálogo, licença, versões, comparação, hash, compartilhamento e exportação por ferramenta. Auditoria de terceiros adiada. Nada instalado ou executado. |
| Temas, componentes e navegação | P | Contraste do padrão em `theme.test.ts`. Sete paletas, miniaturas, persistência e modo automático estão na ponta do #49. Faltam composição, padronização dos componentes e navegação móvel completa. |
| Terminal, preferência local, fonte, densidade e movimento | L | Etapa 10. Falta também validar teclado, zoom, leitor de tela e cor da PWA instalada. |
| Cursor e v0 | L | Etapa 11 depende de interfaces oficiais, autenticação e custo. |
| Gemini CLI, Aider, Copilot CLI e plugins Claude/Codex | N | Ideias posteriores ao 1.0. Aplicativo móvel nativo é condicional à insuficiência da PWA. |
| Banco, migrações e disponibilidade | V | PGlite reaberto e PostgreSQL descartável com pool, recuperação, isolamento e carga limitada. A prova cobre o laboratório, sem garantia de capacidade em produção. |
| PWA, empacotamento e distribuição | P | Manifesto, página offline e pacotes na Preview 7. Faltam aparelhos físicos, ciclo nativo Windows e validação de distribuição da pilha atual. |
| Segurança, privacidade e auditoria final | P | Sessões e acessos exercitados, conteúdo privado separado da auditoria, scanners e política de arquivos na CI. Faltam revisão final, cofres por plataforma, recuperação operacional, desempenho em máquina modesta e aceite da etapa 12. |

### Telas e controles que podem induzir a erro

- Em **Integrações**, “Conectar” fica desabilitado para conexão offline ou sem `chat.text`. “Diagnosticar” solicita diagnóstico do dispositivo. Nenhum dos dois prova inferência. O servidor inicia sem fontes de cota ou retransmissores de aprovação verificados por padrão.
- Em **Avisos das IAs**, “Ativar notificações nesta aba” usa a permissão do navegador apenas naquela página. Não habilita alertas nativos, entrega com a PWA fechada nem os quatro interruptores da conta. A sala tem backend real. A origem dos eventos foi simulada nos testes.
- No **Feed**, cadastrar uma fonte organiza importações. Não inicia busca externa. X, rede social e catálogo de skills são planos. Não foi confirmado botão visível sem manipulador ou tela fictícia apresentada como funcional na amostra. Não houve varredura de todas as telas.

## 3. Percentuais ponderados

Estimativas de cobertura do escopo, sem equivalência com horas restantes ou probabilidade de sucesso. Cada linha atribui 40 pontos ao fluxo principal, 30 ao segundo resultado mais importante, 20 à extensão e 10 ao acabamento ou à operação. Atribuí esses pesos para privilegiar uso efetivo e risco de falha. Cada objetivo recebe 100% do peso para V ou R, 75% para I, 50% para P e zero para L ou N. V pode receber o peso integral de um teste local sem significar R. Documentos sozinhos não pontuam.

| Área | 40 pontos | 30 pontos | 20 pontos | 10 pontos | Progresso |
| --- | --- | --- | --- | --- | ---: |
| Frontend | V · conta e conversas | V · chats e sala | P · gestão de espaços | L · telas sociais | 80% |
| Backend | V · sessões e autorização | V · operações e SSE | P · avisos e entrega | L · serviços sociais | 80% |
| Banco | V · persistência e restrições | V · concorrência e pool | P · migrações entre pilhas | L · dados sociais | 80% |
| Comunicação | V · canais | V · mensagens diretas | V · threads | P · gestão entre espaços | 95% |
| Comunidades | L · salas e acesso | L · moderação | L · catálogo | L · Dev com SI | 0% |
| Remote Control | V · pareamento e concessão | P · celular entre redes | P · decisões e parada reais | L · pastas autorizadas | 65% |
| Integrações com IA | I · execução com provedores reais | V · contrato sintético | L · fonte oficial de limites | L · Cursor e v0 | 60% |
| Segurança | V · isolamento e revogação testados | V · proteção contra replay e origem | P · cofres e privacidade operacional | L · auditoria de saída | 80% |
| Infraestrutura | V · servidor local e reinício | V · CI e recuperação do pool | L · topologia entre redes | P · restauração operacional | 75% |
| Testes | V · regressões locais | V · disputas em PostgreSQL | P · jornadas em aparelhos | L · aceite final | 80% |
| Distribuição | V · pacotes da Preview 7 | P · instalação Windows | P · Linux gráfico | L · pacote da pilha atual | 65% |
| Visual | V · contraste padrão | P · responsividade e componentes | L · seletor integrado ao #54 | L · preferências por aparelho | 55% |

### Metas ponderadas por jornada

As áreas acima se sobrepõem. Para evitar contar o mesmo chat em frontend, backend e comunicação, cada meta abaixo usa uma lista independente de resultados. Os números entre parênteses são pesos em pontos, somando 100 por meta. Aplicam-se os mesmos fatores da tabela.

- **Próximo Preview · 75%.** Adotei a Preview 7, último rascunho corrigido, como candidata sob decisão do fundador. V em CI (25), empacotamento (20), hashes (15) e regressão offline Linux (15). Ainda sem pontos para o roteiro nativo Windows com reinstalação e touchpad (15) ou autorização de publicação para esse SHA (10). Se a próxima prévia precisar incluir A4, esta pontuação não se transfere. Será necessário outro SHA, pacote e aceite.
- **MVP privado · 65%.** Recorte proposto para testar colaboração e uma IA pessoal pelo celular. V em conta e comunicação (20) e chat com aprovação local simulada (20). P em gestão de espaços (10), ciclo real celular–IA (20), instalação nativa (10) e avisos consentidos (10). L em aceite operacional do piloto (10). Cálculo de 40 pontos comprovados mais metade de 50 parciais.
- **Visão completa · 40%.** V em comunicação e identidade (10). P em workspaces (10), plataformas desktop e móvel (15), controle de IAs reais com chats (20), avisos em todos os aparelhos (10) e aparência (5). Sem crédito para D, E, F e G (15 juntos), adaptadores extras (5) e aceite 1.0 (10). Cálculo de 10 mais metade de 60. Plugins pós-1.0 e aplicativo nativo condicional ficam fora da meta.

## 4. Distribuição e próximos passos

As tags remotas terminam em [v0.1.0-preview.4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4), pré-lançamento publicado em 12/12/2026, SHA `77206a3`. Os metadados de releases mostram **5, 6 e 7 em rascunho**. A 5 está em `b686bb7`. Não distribuir a 6 (`58071e8`), que falhou durante o cadastro antecipado. A 7 (`1ae95fa`, #46) tem [CI, pacotes e hashes registrados](https://github.com/Zybyte0retr0/VibeSaaS/pull/46#issuecomment-7661477643). Não inclui os incrementos posteriores do #54. Não baixei nem regenerei anexos nesta revisão.

1. **Engenharia** · seguir o [Próximo Passo Exato](../HANDOFF.md#5-próximo-passo-exato). Começar A4 5/8 testando em duas contas os padrões e o isolamento de `notification_pref`. Evitar duplicar a navegação de configurações do #49.
2. **Antes de compor a pilha** · conciliar a interface e as migrações do #49 com a 1015, sob decisão D1. Testar os dois caminhos de atualização. Não há autorização de merge nesta rodada.
3. **Fundador** · seguir a [lista de verificação](OWNER_CHECKLIST.md) para Windows, telefone e provedores reais. Decidir D2 para acesso entre redes. A assinatura (D5) continua pendente e o SmartScreen pode alertar. Uma Preview permanece em rascunho até aprovação explícita da versão e do SHA.

## 5. Como conferir a evidência

- [CI da T1](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/49192975842) e [workflow](../.github/workflows/quality.yml). A CI executa política de arquivos, instalação pelo lockfile, lint, tipos, testes com build, auditoria npm, Gitleaks e Semgrep. Não cobre por si só aparelhos, provedores reais ou os ensaios locais abaixo.
- Na WIP `a8c7700`, passaram `npm run lint`, `npm run typecheck`, `npm run build` e `npm test` (78 aprovados e 17 opcionais pulados). Gitleaks sem vazamentos no incremento. Semgrep sem achados nas quatro regras locais. Não inferir ausência geral de vulnerabilidades.
- `bash scripts/test-postgres-pool.sh` em PostgreSQL 17.6 descartável, sem rede, passou em 15 casos de concorrência, 2 de pool e invalidação e 1 da migração. Os 17 opcionais da suíte estão incluídos nessa contagem. Em um `pool_test` vazio pelo mesmo tipo de socket, rodar `node --experimental-transform-types --test tests/agent-notices.test.ts` com `TALKBYTE_TEST_SOCKET` configurado. Em outro banco vazio, repetir para `device-link.test.ts` e `agent-chats.test.ts`. Os três grupos passaram em 4, 4 e 3 testes, respectivamente.
- Com build atualizado e Chromium, executar com `python3 -B` os roteiros `tests/browser/limit_notices.py`, `device_link.py` e `agent_chats.py`. Os três passaram. O primeiro foi repetido com a asserção de rótulos do commit `4a2324c`. São ensaios sintéticos locais.
- Conferir distribuição com `git ls-remote --tags origin 'v0.1.0-preview*'`, `gh release list --limit 10` e `gh pr checks 46`. Não equiparar uma tag, um rascunho e um produto instalado.
