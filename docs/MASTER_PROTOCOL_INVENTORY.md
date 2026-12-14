# Inventário do Master Engineering Protocol v6.0

Este inventário acompanha as 150 etapas originais pelos seus identificadores e títulos. A base verificada é a composição dos PRs #1 a #10, revisada na v6.6. A camada HTTPS do Feed e o catálogo local de provedores têm evidência própria nos PRs #11 e #12. Os PRs permanecem em rascunho. Os estados descrevem o escopo citado na coluna de evidência e podem mudar à medida que houver novas verificações.

| Estado | Critério |
| --- | --- |
| Not Started | Nenhuma implementação específica da etapa foi identificada na base. |
| In Progress | Existe trabalho parcial ou uma avaliação em andamento. |
| Implemented | Existe código, política ou procedimento de acordo com o escopo descrito. A validação integral segue pendente. |
| Verified | A evidência confirma o escopo descrito em teste ou inspeção. |
| Experimental | Existe um caminho de avaliação com limites conhecidos, como uso de transporte de teste ou contrato offline. |
| Blocked | Uma dependência concreta impediu a verificação ou execução descrita. |
| Ready for Review | A entrega descrita está preparada para revisão. |
| Production Ready | Critérios de operação, segurança e implantação aprovados e verificados. Nenhuma etapa recebeu este estado nesta revisão. |

Consulte as bases e verificações em [Plano de integração](PR_INTEGRATION_PLAN.md), [Estado do projeto](PROJECT_STATE.md) e [Critérios de produção](PRODUCTION_READINESS.md). Os resultados de colaboração e sessão estão nos [testes HTTP](../tests/workspace.test.ts). As demais evidências estão no [protocolo remoto](REMOTE_PROTOCOL.md), [integrações de IA](AI_INTEGRATIONS.md), [Feed](FEED_INTEGRATIONS.md), [scanners](SCANNERS.md) e [skills](SKILLS_INVENTORY.md). Os links locais refletem o checkout. Para recursos de outros ramos, use o PR indicado no plano.

## Missão executiva e diretrizes supremas

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 001 — ASSUMIR A RESPONSABILIDADE TÉCNICA | In Progress | Trabalho mantido em incrementos revisados no GitHub. A responsabilidade técnica é contínua. |
| 002 — ESTABELECER A IDENTIDADE OFICIAL | Implemented | Marca, identificador técnico e textos iniciais no README, manifesto npm e interface. |
| 003 — RECONHECER O AMBIENTE OFICIAL | Verified | Checkout oficial e visibilidade privada revisados no GitHub. O serviço de teste roda em loopback. |
| 004 — INSPECIONAR O REPOSITÓRIO | Verified | Branches, bases e CI dos PRs #1 a #12 conferidas na revisão v6.6. |
| 005 — INSPECIONAR AS CAPACIDADES DO CODEX CLOUD | In Progress | Build e teste local disponíveis. Publicação e restauração do ambiente em uma nova tarefa Cloud pendentes. |
| 006 — ESTABELECER PRINCÍPIOS INEGOCIÁVEIS | In Progress | Testes de autorização, retenção da auditoria de IA e segurança no Git. Revisão de implantação pendente. |
| 007 — PROIBIR IMPLEMENTAÇÕES FICTÍCIAS | Verified | A evidência diferencia o Bridge real, o transporte de teste e a inferência ainda ausente. |
| 008 — DEFINIR AUTONOMIA CONTROLADA | Implemented | A política de integração preserva a revisão e separa publicação de aprovação de merge. |
| 009 — PROTEGER TRABALHOS EXISTENTES | Verified | Bases existentes preservadas. As composições de teste usam árvore temporária. |
| 010 — ESTABELECER O CRITÉRIO DE SUCESSO | Implemented | Condições de revisão, teste e evidência estão definidas no plano de integração. |

## Visão estratégica do produto

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 011 — DEFINIR O PRODUTO CENTRAL | Implemented | A interface reúne canais, Dispositivos, Remote Control e Feed. Os módulos comerciais seguem parciais. |
| 012 — UTILIZAR REFERÊNCIAS FUNCIONAIS | Implemented | Referências funcionais declaradas no protocolo. O produto usa layout e terminologia próprios. |
| 013 — DEFINIR OS TRÊS PILARES | In Progress | Comunicação e Feed exercitados. A execução remota de IA permanece experimental. |
| 014 — IMPLEMENTAR O MODELO BYOAI | Experimental | O Bridge usa um Ollama local anunciado pelo operador. Não houve inferência real validada. |
| 015 — DEFINIR O CENÁRIO PRINCIPAL | Experimental | Pareamento e aprovação exercitados. Seleção de ambientes cloud e retomada de inferência seguem pendentes. |
| 016 — DIFERENCIAR EXECUÇÃO LOCAL E CLOUD | Implemented | A documentação distingue processo local, provedor remoto, contrato offline e inferência. |
| 017 — DEFINIR O PÚBLICO-ALVO | Implemented | O protocolo define usuários iniciais. Validação de mercado permanece fora deste inventário técnico. |
| 018 — ESTABELECER O DIFERENCIAL COMPETITIVO | Experimental | Solicitação remota autorizada e SSE exercitados com transporte controlado. |
| 019 — ORGANIZAR O ECOSSISTEMA | In Progress | Core, Workspace, Communication, Bridge, Remote e Feed têm implementação. Os demais módulos são parciais ou pendentes. |
| 020 — DEFINIR A PRIORIDADE DO MVP | In Progress | Fluxos de colaboração entregues para revisão. Geração remota real e provisão operacional ainda exigem validação. |

## Identidade visual e experiência

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 021 — DEFINIR A DIREÇÃO ARTÍSTICA | Implemented | A interface utiliza superfícies escuras, texto branco, amarelo em ações e vermelho em detalhes. |
| 022 — ESTABELECER A PALETA OFICIAL | Implemented | Tokens de superfície, texto, controles, ações, foco e alertas em style.css. |
| 023 — CRIAR A IDENTIDADE DA MARCA | In Progress | Wordmark textual aplicado. Ícones do aplicativo, Bridge e PWA pendentes. |
| 024 — IMPLEMENTAR O DESIGN SYSTEM | In Progress | Tokens de cor e padrões CSS reutilizados. Tipografia, animação, elevação e catálogo ainda precisam de consolidação. |
| 025 — DESENVOLVER COMPONENTES ESSENCIAIS | In Progress | Formulários, navegação, avatar, estados vazios, erros e status existem. O catálogo completo não foi entregue. |
| 026 — CRIAR A NAVEGAÇÃO GLOBAL | In Progress | A navegação aponta para fluxos disponíveis. Atividade, equipes, projetos e personalização pendentes. |
| 027 — DESENVOLVER A INTERFACE DESKTOP | In Progress | Navegação e conversa no layout desktop. Painéis contextuais e recolhimento previstos. |
| 028 — DESENVOLVER A INTERFACE MOBILE | In Progress | CSS responsivo com pontos de quebra. Navegação inferior e validação em dispositivos físicos pendentes. |
| 029 — IMPLEMENTAR ACESSIBILIDADE | In Progress | HTML semântico, rótulos e foco visível. Auditoria WCAG e leitores de tela pendentes. |
| 030 — IMPLEMENTAR INTERNACIONALIZAÇÃO | Not Started | Interface em português com formatação localizada. Catálogo de tradução e opção em inglês pendentes. |

## Comunicação empresarial

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 031 — IMPLEMENTAR ORGANIZAÇÕES | In Progress | Cadastro associa organização e workspace. Administração independente de políticas e equipes pendente. |
| 032 — IMPLEMENTAR WORKSPACES | Verified | Seleção, convites e revogação exercitados com múltiplas contas. Projetos e configurações dedicadas pendentes. |
| 033 — IMPLEMENTAR EQUIPES | Not Started | Papéis e membros existem no workspace. Equipes internas com canais e projetos próprios aguardam implementação. |
| 034 — IMPLEMENTAR CANAIS | Verified | Criação e acesso a canais do workspace exercitados. Privacidade por canal, arquivamento e favoritos pendentes. |
| 035 — IMPLEMENTAR MENSAGENS | Verified | Envio, leitura ordenada e SSE verificados. Edição, exclusão, Markdown e estados de leitura pendentes. |
| 036 — IMPLEMENTAR CONVERSAS PRIVADAS | Not Started | A composição dos PRs #1–#10 ainda usa canais do workspace. Conversas individuais são um incremento independente. |
| 037 — IMPLEMENTAR THREADS | Not Started | Estrutura de respostas vinculadas e autorização por thread pendentes. |
| 038 — IMPLEMENTAR PRESENÇA E ATIVIDADE | Not Started | O heartbeat atual pertence a dispositivos. Presença de membros e atividade de colaboração pendentes. |
| 039 — IMPLEMENTAR ARQUIVOS E PESQUISA | Not Started | Busca do Feed disponível. Arquivos e busca na comunicação pendentes. |
| 040 — PREPARAR CHAMADAS E REUNIÕES | Not Started | Integração de chamadas e reuniões sem implementação. |

## Universal ai remote control

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 041 — IMPLEMENTAR A CENTRAL REMOTE CONTROL | Experimental | Central com diagnóstico e geração de texto. A geração foi validada com transporte controlado. |
| 042 — VALIDAR CLAUDE CODE | Experimental | O PR #10 validou tipos oficiais do Claude Agent SDK. Sessão autenticada e inferência pendentes. |
| 043 — VALIDAR CODEX LOCAL | Experimental | O PR #10 validou schema do Codex App Server. Sessão autenticada e inferência pendentes. |
| 044 — VALIDAR CODEX CLOUD | Blocked | Consulta de documentação pública recebeu HTTP 403 no proxy. Nenhum endpoint privado foi usado. |
| 045 — VALIDAR OUTROS AGENTES | In Progress | Origens oficiais verificadas para candidatos. Integrações funcionais adicionais pendentes. |
| 046 — VALIDAR MODELOS LOCAIS | Blocked | Ollama em loopback não estava disponível. Testes do adaptador usam respostas controladas. |
| 047 — CRIAR UMA MATRIZ DE COMPATIBILIDADE | Experimental | A matriz de integrações separa contrato, disponibilidade, autenticação e inferência. Validação multiplataforma pendente. |
| 048 — CRIAR O CONTRATO UNIVERSAL DE ADAPTADORES | Experimental | Adaptador Ollama, verificadores offline e contratos experimentais Codex e Claude no PR #12. O contrato comum ainda precisa de um segundo runtime autorizado. |
| 049 — IMPLEMENTAR DESCOBERTA DE AGENTES | In Progress | O PR #12 adiciona catálogo local e sondas de versão para Codex, Claude e Ollama. Autenticação e descoberta em outros sistemas pendentes. |
| 050 — IMPLEMENTAR A ÁREA MINHAS IAS | In Progress | Remote Control exibe dispositivo, modelo anunciado e sessões recentes. A central completa de agentes é independente. |

## Talkbyte bridge e conectividade

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 051 — DESENVOLVER O TALKBYTE BRIDGE | Verified | Pareamento, heartbeat, aprovação local e revogação exercitados com o cliente Node. |
| 052 — ESCOLHER A TECNOLOGIA DO BRIDGE | Implemented | Node.js documentado como escolha inicial. Cliente usa a biblioteca padrão e adaptadores pequenos. |
| 053 — SUPORTAR MÚLTIPLOS SISTEMAS OPERACIONAIS | In Progress | Linux foi exercitado. Instaladores e verificação nativa de Windows, macOS e WSL não fazem parte dos PRs #1–#10. |
| 054 — IMPLEMENTAR PAREAMENTO SEGURO | Verified | Código temporário de uso único, limitação de tentativas e revogação exercitados. QR Code pendente. |
| 055 — IMPLEMENTAR IDENTIDADE DE DISPOSITIVO | In Progress | Identificador, nome, credencial revogável e último contato existem. Credencial nativa por sistema pendente. |
| 056 — IMPLEMENTAR CONEXÕES DE SAÍDA | Verified | Conexões de saída autenticadas exercitadas. HTTPS exigido fora do loopback e redirecionamentos recusados. |
| 057 — IMPLEMENTAR HEARTBEAT E DISPONIBILIDADE | Verified | Heartbeat e expiração do anúncio verificados. UI de atualização e estados adicionais pendentes. |
| 058 — IMPLEMENTAR RECONEXÃO | In Progress | Retomada de SSE por cursor e fail-safe após perda de sessão. Backoff e jitter completos pendentes. |
| 059 — IMPLEMENTAR REVOGAÇÃO | Verified | Revogação do dispositivo fecha SSE e rejeita eventos posteriores. Aborto medido somente no transporte controlado. |
| 060 — IMPLEMENTAR CONTROLE LOCAL | In Progress | Pareamento, diagnóstico, aprovação e cancelamento disponíveis na CLI. Projetos e painel local dedicados pendentes. |

## Sessões, streaming e execução

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 061 — IMPLEMENTAR GERENCIAMENTO DE SESSÕES | Verified | Sessões de diagnóstico e metadados de geração, com migração, concorrência e reinício testados. |
| 062 — IMPLEMENTAR MÁQUINA DE ESTADOS | Verified | Transições condicionais, estado terminal, sequência e concorrência cobertos na suíte. |
| 063 — IMPLEMENTAR STREAMING | Verified | Eventos de texto e terminal ordenados em SSE com transporte controlado. Inferência real pendente. |
| 064 — IMPLEMENTAR HISTÓRICO E RETOMADA | Verified | Histórico por cursor e auditoria durável testados. Reinício não reexecuta inferência. |
| 065 — IMPLEMENTAR APROVAÇÕES | Verified | Confirmação interativa e concessão local de uso único exercitadas. Sem atestado de presença física. |
| 066 — IMPLEMENTAR CANCELAMENTO | Experimental | Cancelamento solicitado, aborto do transporte e falha sem confirmação registrados separadamente. Parada do provedor não verificada. |
| 067 — IMPLEMENTAR VISUALIZAÇÃO DE ALTERAÇÕES | Not Started | Geração remota atual é textual e não acessa projetos. Diff e revisão de arquivos pendentes. |
| 068 — IMPLEMENTAR NOTIFICAÇÕES DE IA | Not Started | Página e SSE exibem estados da sessão. Notificações autônomas pendentes. |
| 069 — IMPLEMENTAR COMPARTILHAMENTO AUTORIZADO | Not Started | Acesso restrito ao proprietário. Compartilhamento explícito com terceiros pendente. |
| 070 — IMPLEMENTAR ISOLAMENTO ENTRE AGENTES | In Progress | Isolamento por workspace, proprietário e dispositivo. Sem ferramentas ou execução arbitrária no adaptador atual. |

## Talkbyte feed e integração com x

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 071 — CRIAR A CENTRAL DE FEED | Verified | Página Feed privada com importação manual e gestão de fontes exercitadas. |
| 072 — VALIDAR A API OFICIAL DO X | Blocked | A consulta oficial do X recebeu HTTP 403. Preço, escopos e limites ainda não verificados. |
| 073 — IMPLEMENTAR CONEXÃO DE CONTA X | Not Started | A conexão OAuth com X aguarda contrato e permissões oficiais verificadas. |
| 074 — IMPLEMENTAR TIMELINE | Not Started | Sem timeline oficial do X. Feed local exibe itens importados pelo usuário. |
| 075 — ORGANIZAR ABAS DO FEED | In Progress | Categorias, busca e favoritos no Feed. Abas por timeline/listas dependem da integração oficial. |
| 076 — IMPLEMENTAR INTERAÇÕES COM PUBLICAÇÕES | Verified | Favoritos e exportação JSON exercitados. Ações sobre publicações do X pendentes. |
| 077 — IMPLEMENTAR FEED PRIVADO | Verified | Fontes, importações, leitura e favoritos exercitados com duas contas. |
| 078 — PREPARAR FONTES COMPLEMENTARES | Verified | RSS e Atom usam o mesmo fluxo manual, com validação XML e deduplicação. Downloads automáticos pendentes. |
| 079 — IMPLEMENTAR CONTROLE DE CUSTOS DO FEED | Implemented | Nenhuma ingestão paga ou automática está habilitada. Orçamentos por plano e provedor pendentes. |
| 080 — INTEGRAR FEED E PRODUTIVIDADE | Not Started | Conversão de publicações em tarefas e compartilhamento interno pendentes. |

## Produtividade e colaboração

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 081 — IMPLEMENTAR PROJETOS | Not Started | Modelo de projetos e autorização de acesso a diretórios pendentes. |
| 082 — IMPLEMENTAR TAREFAS | Not Started | Criação, atribuição e acompanhamento de tarefas pendentes. |
| 083 — IMPLEMENTAR KANBAN | Not Started | Quadros, colunas e movimentação de cartões pendentes. |
| 084 — IMPLEMENTAR INTEGRAÇÃO GITHUB | Not Started | GitHub é usado pela engenharia do repositório. O produto ainda não integra contas ou PRs. |
| 085 — IMPLEMENTAR TALKBYTE DOCS | Not Started | Módulo de documentos, edição, histórico e compartilhamento pendentes. |
| 086 — IMPLEMENTAR CENTRAL DE ATIVIDADE | Not Started | Logs de auditoria de sessões existem. Central agregada de atividade pendente. |
| 087 — IMPLEMENTAR COMMAND PALETTE | Not Started | Paleta de comandos global e atalhos pendentes. |
| 088 — PREPARAR TALKBYTE FLOW | Not Started | Composição e execução controlada de fluxos pendentes. |
| 089 — PREPARAR INTEGRAÇÕES MCP | Not Started | Extensões MCP no aplicativo pendentes. Nenhum servidor foi habilitado por esse requisito. |
| 090 — PREPARAR EXTENSIBILIDADE | In Progress | Protocolos versionados e adaptador separado permitem evolução. Plugins e governança de extensões pendentes. |

## Arquitetura e infraestrutura

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 091 — DEFINIR A ARQUITETURA PRINCIPAL | Implemented | Web Node.js com SSR, SSE, Bridge e PGlite documentados. Implantação distribuída ainda não foi validada. |
| 092 — DEFINIR A STACK TECNOLÓGICA | Verified | Node.js 24, TypeScript, npm e PGlite exercitados em build e suíte automatizada. |
| 093 — ORGANIZAR O MONOREPO | Implemented | Árvore com apps, scripts, testes e docs. Sem serviços separados de infraestrutura. |
| 094 — MODELAR O BANCO DE DADOS | Verified | Migrações, dados legados e isolamento exercitados no PGlite. PostgreSQL convencional pendente. |
| 095 — IMPLEMENTAR INTEGRIDADE E DESEMPENHO | In Progress | Constraints e índices presentes, incluindo sessões ativas únicas. Capacidade e carga pendentes. |
| 096 — IMPLEMENTAR ISOLAMENTO MULTI-TENANT | Verified | Testes cruzados de contas e workspaces para canais, sessões e Feed. Revisão integral multi-tenant pendente. |
| 097 — IMPLEMENTAR APIs VERSIONADAS | Implemented | Rotas do Bridge usam prefixo v1. Outras APIs não têm contrato versionado comum. |
| 098 — IMPLEMENTAR COMUNICAÇÃO EM TEMPO REAL | Verified | SSE para canais e sessões com ordenação, cursor e verificação de autorização. Réplicas pendentes. |
| 099 — IMPLEMENTAR PROTOCOLO DO BRIDGE | Verified | Pareamento, atividade, diagnóstico e geração têm mensagens estruturadas sob v1. Geração real pendente. |
| 100 — ESTABELECER DECISÕES ARQUITETÔNICAS | Implemented | Decisões e limites registrados no estado do projeto e no protocolo remoto. |

## Segurança crítica e proteção do repositório

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 101 — ESTABELECER A REGRA ABSOLUTA DE SEGREDOS | Verified | Gitignore e verificações de segredos presentes. Checkout, build e histórico analisados antes de publicação. |
| 102 — PROIBIR ARQUIVOS DE AMBIENTE REAIS | Verified | Exemplos sanitizados rastreados. Arquivos env reais excluídos por padrão. |
| 103 — IMPLEMENTAR GITIGNORE PREVENTIVO | Verified | Ignora credenciais, banco local, logs e pacotes privados. |
| 104 — CRIAR O TALKBYTE PRIVATE SETUP | Verified | Scripts de configuração privada e gerador local já exercitados no ambiente de teste. |
| 105 — DISPONIBILIZAR ARQUIVOS PRIVADOS SEPARADAMENTE | Verified | Artefato de configuração separado do Git pelo mecanismo privado do workspace. Validação fora da instância pendente. |
| 106 — GERAR SEGREDOS NO DISPOSITIVO DO PROPRIETÁRIO | Verified | Gerador usa aleatoriedade criptográfica e escreve com permissão restrita. Nenhum segredo real foi gerado para publicação. |
| 107 — IMPLEMENTAR TALKBYTE VAULT | Not Started | Cofre nativo ou centralizado ainda pendente. Credencial do Bridge usa arquivo privado. |
| 108 — PROTEGER SEGREDOS DURANTE EXECUÇÃO | In Progress | Hashes, arquivo privado, retenção de metadados e conteúdo efêmero. Integração com cofre nativo pendente. |
| 109 — AUDITAR O GIT ANTES DE COMMITS | Verified | Verificação pré-push documentada, executada e repetida pela CI aplicável. |
| 110 — TRATAR VAZAMENTOS | In Progress | Rotação e relato privado documentados. Ensaio de resposta a incidente pendente. |

## Cybersecurity e privacidade

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 111 — IMPLEMENTAR THREAT MODEL | Implemented | Modelo de ameaças cobre sessão, isolamento, autoria, Bridge, provedor e dados de auditoria. |
| 112 — IMPLEMENTAR AUTENTICAÇÃO SEGURA | In Progress | Cadastro e login com hash de senha e cookie HttpOnly e SameSite, com Secure em HTTPS. MFA, passkeys e recuperação pendentes. |
| 113 — IMPLEMENTAR AUTORIZAÇÃO CENTRALIZADA | Verified | Verificações server-side de papel e escopo exercitadas em testes HTTP. Revisão integral antes de produção pendente. |
| 114 — PROTEGER A APLICAÇÃO WEB | In Progress | Verificações de origem, CSP, leitura autorizada e escape HTML. Teste em staging pendente. |
| 115 — PROTEGER O BRIDGE | Verified | Pareamento, HTTPS fora do loopback, revogação e rejeição de replay exercitados. Cofre nativo em avaliação. |
| 116 — PROTEGER AGENTES DE IA | Experimental | Ollama restrito a endpoint fixo e geração textual. Teste de inferência e cancelamento real no provedor pendentes. |
| 117 — IMPLEMENTAR CRIPTOGRAFIA ADEQUADA | In Progress | TLS e hashes implementados. Criptografia em repouso, rotação e gestão operacional de chaves pendentes. |
| 118 — IMPLEMENTAR TALKBYTE GUARD | Not Started | Módulo Guard ainda pendente. A revisão atual usa política de segurança e scanners. |
| 119 — IMPLEMENTAR LGPD E PRIVACIDADE | In Progress | Inventário preliminar e retenção de auditoria definidos. Direitos dos titulares, backups e revisão jurídica pendentes. |
| 120 — PROTEGER A IDENTIDADE DO PROPRIETÁRIO | Implemented | Política de dados sintéticos e exclusão de material do proprietário. O produto ainda precisa de processos operacionais de privacidade. |

## Skills e ferramentas de engenharia

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 121 — ESTABELECER GOVERNANÇA DE SKILLS | Implemented | Inventário com origem, commit e revisão de licença e hooks. Adoção seletiva e fixada. |
| 122 — OPENAI SKILLS | In Progress | Origem e política de licenças por componente registradas. Instalação adicional pendente. |
| 123 — LGPD SKILLS | In Progress | Origem e licença registradas. Mapeamento consultado. Adoção de scripts auxiliares pendente. |
| 124 — BETTER AUTH SKILLS | In Progress | Origem conferida. Licença e aplicação no stack atual ainda precisam ser verificadas. |
| 125 — SUPABASE AGENT SKILLS | Verified | Skill documental PostgreSQL auditada e instalada a partir do commit fixado. Script de reinstalação disponível. |
| 126 — TRAIL OF BITS SKILLS | In Progress | Origem e licença registradas. Componentes com hooks aguardam revisão individual. |
| 127 — MICROSOFT POSTGRESQL SKILLS | In Progress | Orientação PostgreSQL avaliada. Scripts de migração e permissões pendentes. |
| 128 — PRIVACY DATA PROTECTION SKILLS | In Progress | Origem e licença registradas. Seleção e auditoria de scripts Python pendentes. |
| 129 — AGENT SECURITY SKILLS | In Progress | Origem e licença registradas. Hooks e permissões do plugin ainda aguardam revisão. |
| 130 — IMPLEMENTAR INVENTÁRIO E PERSISTÊNCIA | Implemented | Inventário e script reproduzível da skill instalada. Outras coleções permanecem em triagem. |

## Ferramentas gratuitas de segurança

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 131 — CONFIGURAR GITLEAKS | Verified | Gitleaks executado na árvore e no histórico. Há integração com a CI de qualidade. |
| 132 — CONFIGURAR SEMGREP | Verified | Quatro regras locais executadas. Cobertura de autorização, SSRF e outros riscos ainda precisa aumentar. |
| 133 — CONFIGURAR TRIVY | Not Started | Scanner de imagem aguardando artefato de container elegível. |
| 134 — CONFIGURAR OWASP ZAP | Not Started | Verificação dinâmica aguardando staging autorizado com TLS. |
| 135 — CONFIGURAR OSV SCANNER | Blocked | A resolução de pacotes funcionou. Consultas de advisories receberam HTTP 403 na execução anterior. |
| 136 — CONFIGURAR CHECKOV | Not Started | Sem infraestrutura gerenciada como código para esse scanner. |
| 137 — CONFIGURAR OWASP DEPENDENCY-CHECK | Not Started | Análise complementar aguardando ecossistema relevante e fonte de advisories acessível. |
| 138 — IMPLEMENTAR POLÍTICA DE SCANNERS | Implemented | Política separa ferramentas executadas, bloqueadas e condicionais. A CI aplica as verificações elegíveis. |
| 139 — PROTEGER A CADEIA DE SUPRIMENTOS | In Progress | Lockfile, versões fixadas de ações e auditoria npm. Proveniência e SBOM de release pendentes. |
| 140 — IMPLEMENTAR QUALITY GATES | Verified | CI de lint, tipos, testes, auditoria e scanners nos rascunhos. Aprovação de produção segue separada. |

## Testes, operações e continuidade

| Etapa | Estado | Evidência e limite |
| --- | --- | --- |
| 141 — IMPLEMENTAR ESTRATÉGIA DE TESTES | Implemented | Suíte de contrato, integração HTTP e segurança. Benchmark e testes de navegador ainda pendentes. |
| 142 — IMPLEMENTAR TESTES CRÍTICOS | Verified | Autenticação, escopo, revogação, concorrência, reinício e parser cobertos nos 18 testes da composição #1 a #10 verificada na v6.6. |
| 143 — IMPLEMENTAR CI/CD | In Progress | CI com build e verificações. Entrega, staging, implantação e rollback automatizados pendentes. |
| 144 — IMPLEMENTAR AMBIENTES E OBSERVABILIDADE | In Progress | Endpoint de saúde e setup de desenvolvimento existem. Observabilidade operacional, staging e SLIs pendentes. |
| 145 — IMPLEMENTAR BACKUPS, RECUPERAÇÃO E DESEMPENHO | In Progress | Reabertura e recuperação de PGlite exercitadas. Backups, restauração e desempenho de produção pendentes. |
| 146 — PREPARAR O MODELO COMERCIAL | Not Started | Planos comerciais e cobrança não foram implementados. |
| 147 — IMPLEMENTAR DOCUMENTAÇÃO E CONTINUIDADE | Implemented | Guia, roadmap, threat model e continuidade atualizados por incremento. |
| 148 — ESTABELECER O ROADMAP EXECUTIVO | Ready for Review | O plano de integração consolida dependências, verificação e condições operacionais. |
| 149 — EXECUTAR IMEDIATAMENTE NO CODEX CLOUD | Verified | Incrementos da base v6.5 implementados e testados no Codex Cloud. |
| 150 — RELATÓRIO FINAL E PROTOCOLO DE CONTINUIDADE | Implemented | Continuidade apoiada por estado do projeto, inventário, PRs e evidência de validação. |
