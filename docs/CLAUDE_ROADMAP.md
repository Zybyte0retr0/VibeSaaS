# Fila de continuidade do TalkByte

## Situação em 22/12

A fila vigente está no [roadmap](ROADMAP.md) e no [plano mestre](MASTER_PLAN.md). As seções abaixo são registro histórico de cada etapa (versões, ramos e procedimentos da época).

## Integração revisada dos rascunhos #112–#115

Revisão de segurança dos rascunhos da fase 8 (2FA e dispositivos, ordem das skills no PostgreSQL, RLS opcional por papel e leitura SSE com RLS) e aproveitamento do que passou. Mantidos: [isolamento opcional por papel](LGPD_FASE8.md), indicador de controle remoto e revogação em lote, dicionário de 543 campos (somente metadados do esquema), ordem das skills, ajuste do teste Chromium. Removidos: teste do instalador no Windows da CI, criação de rascunhos das prévias 8 a 11 e troca de versão do desktop. Sem migrações novas (a última continua 1052). LGPD-060 segue parcial e a RLS segue desligada por padrão.

## 2026-12-12 · Preview 2 publicada para testes

O [pré-lançamento privado](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.2) saiu do PR #38, commit `00e7962`, após a [execução 48943922284](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48943922284). O Actions gerou EXE, DEB, AppImage e `SHA256SUMS.txt`. É uma versão de teste sem assinatura. O SmartScreen vai alertar. A instalação nativa ainda precisa de teste.

Baixe em uma pasta nova com `gh release download v0.1.0-preview.2 -R Zybyte0retr0/VibeSaaS --dir preview2`. No PowerShell, entre em `preview2` e compare `Get-FileHash .\*.exe -Algorithm SHA256` com as notas da versão. No Linux, entre na mesma pasta e rode `sha256sum -c SHA256SUMS.txt` com os quatro anexos presentes. Em caso de divergência, pare.

No Desktop, instale primeiro no Windows como usuário comum sem Node pré-instalado. Em perfil de teste, confira cadastro, login, canal, mensagem direta e logout. Feche e reabra sem rede, com a porta 3000 ocupada. Confira o histórico e o banco em `%APPDATA%\TalkByte\postgres`. Repita no Linux com DEB e AppImage. Registre só resultados sanitizados. Não recrie a tag nem republique a prévia. C a G continuam pausadas.

## Instaladores · Preview 2

Electron com Node embutido, NSIS por usuário e Linux x64 em Debian e AppImage. Builds em .github/workflows/desktop.yml no PR desktop/preview-installers. Sem assinatura. O SmartScreen vai alertar. Confira a origem e o SHA-256. Dados do Windows em %APPDATA%/TalkByte. Não execute com privilégios elevados.


## Cadastro · Nome de exibição

Rótulo do apelido no cadastro restaurado como Nome de exibição (apelido), mantendo o nome acessível aos leitores de tela e a identificação do campo original.

Gerar instaladores de teste Windows e Linux no Actions. Não publicar artefatos de execução falha.

## Desktop · Primeira execução privada

O servidor desktop usa o diretório TalkByte no perfil de dados do usuário, banco PGlite e porta dinâmica em loopback. Cada execução exige uma credencial efêmera injetada pelo processo da janela. C a G pausadas.

Restaurar a identificação acessível do nome no cadastro e repetir os dois cenários Chromium antes de preparar os instaladores.

## B · Identidade

Revisar o [PR #48](https://github.com/Zybyte0retr0/VibeSaaS/pull/48) sobre o #46. Conferir migração de contas privadas, disputa de nomes, filtro local e busca pelo código no [roteiro](../HANDOFF.md#5-próximo-passo-exato). Manter C a G em pausa até nova orientação.

## A · Conversas de IA e avisos

Registro local de adaptadores e conversas privadas por dispositivo e modelo. A sala de limites recebe sinais do Bridge e notifica por consentimento na página. Sem cota real integrada, execução v2 apenas Ollama. O texto continua volátil.

Manter provedores sem contrato verificado desativados.

## [Direção de produto](PRODUCT_SPEC.md)

Seguir em ordem A–G após as proteções de convites e remoções. O usuário traz as próprias IAs. Adaptadores plugáveis para Claude, Codex, modelos locais, Cursor, v0 e outros, chat por conexão e sala separada de notificações de limites. Windows e Linux antes do celular. Em seguida identidade (nome único, apelido moderado, código alfanumérico único de 11 caracteres e busca), múltiplos workspaces, comunidades como Dev com SI, rede social de devs, skills compartilhadas e aba X oficial. Refinar acessibilidade e visual a cada passo. Ao final auditar segurança, testes e qualidade. Plugins somente após o produto pronto.

Nunca versionar dados brutos, conjuntos de dados ou cargas iniciais, dumps, saídas de testes de carga, logs, dados pessoais ou material de autenticação. Somente código, testes com pequenas fixtures sintéticas e documentação. Não apagar material anterior. Comunicar o arquivo, branch e PR se encontrado.

Selecione uma linha por execução supervisionada. Use o [inventário das 150 etapas](MASTER_PROTOCOL_INVENTORY.md) para os requisitos originais e o [protocolo v7](PROTOCOL_V7.md) para o detalhamento de produto. O [protocolo v8](PROTOCOL_V80.md) rege esta fila. O [estado técnico](PROJECT_STATE.md) registra as evidências mais recentes. As listas históricas continuam disponíveis.

## Engenharia crítica

| Ordem | Frente | Próxima entrega e dependências |
| --- | --- | --- |
| P0 | CRITICAL-13 | Origem revalidada e restrição local testada com transporte controlado em `ed2b086`. Confirmar suporte ao seletor `:local` no dispositivo autorizado antes do ensaio real de 09. |
| P0 | CRITICAL-09 | Após 13, medir cancelamento e revogação com Ollama autorizado. Registrar separadamente pedido, interrupção do fluxo e evidência independente do provedor. Ampliar o vínculo para agente e projeto quando houver suporte seguro. [Resultado atual](CRITICAL_ENGINEERING_REPORT.md). |
| P0 | CRITICAL-01 | Composição dos seis checkpoints validada em `d314113`. Revisar a diferença sobre `f39c201` sem reaplicar os patches. Preservar #19 e aguardar autorização para merge. [Bases](PR_INTEGRATION_PLAN.md). |
| P0 | CRITICAL-02 e 11 | Por fronteira alterada, testar IDOR, sessões e privilégios, CSRF, injeções, XSS, replay, concorrência e vazamentos. Verificar isolamento entre usuários e organizações em mensagens, dispositivos, SSE, Feed, notificações e projetos. |
| P0 | CRITICAL-14 | A política de privacidade verifica índice e ZIPs na composição. Falta validar a distribuição em Windows e revisar permissões antes de distribuir. OSV depende de acesso oficial autorizado. |
| P1 | CRITICAL-07 e 06 | Validar armazenamento de credenciais e ciclo de pareamento em Windows, perda de rede, heartbeat, revogação e reinício do Bridge. Depois ensaiar entre dois dispositivos em rede privada sem repetir tarefas. |
| P1 | CRITICAL-10 | Revogação, ordem de commit, cursor SSE, rollback e recusa por conflito de serialização cobertos nos PRs #21 a #24. Pool local e ensaio de falha detalhados abaixo. Preservar PGlite e deixar índices e restauração de backup para etapas próprias. |
| P1 | CRITICAL-03 | Consolidar capacidades variáveis, operação, sessão, aprovação, eventos, cancelamento e recuperação por provedor. Revisar ferramentas somente após 08. |
| P1 | CRITICAL-08 | Antes de qualquer acesso a arquivos locais, isolar processos, limitar leitura/escrita e testar traversal, symlinks, junctions, hard links e troca concorrente de caminhos. |
| P1 | CRITICAL-04 e 05 | Com contratos oficiais e autorização, validar separadamente Claude CLI/SDK e Codex App Server, incluindo sandbox, streaming, permissões, interrupção e retomada. Cloud e Remote Control dos fornecedores dependem de interfaces oficiais acessíveis. |
| P1 | CRITICAL-12 | Antes da atualização externa, testar DNS, IP conectado, redes reservadas, IPv6, redirects, XML, limites e tempos de resposta. Avaliar X com OAuth oficial, custos e escopos sem contratar serviços. |
| Por entrega | CRITICAL-15 | Validar o conjunto alterado, registrar falhas, riscos e instruções de retomada. Exigir autorização específica para merge. |

### Ordem recomendada dos bloqueios de engenharia

1. **CRITICAL-10, infraestrutura.** Pool PostgreSQL por socket local e carga sintética em `critical-10/pool-recovery`. Reproduzir com `bash scripts/test-postgres-pool.sh` em duas instâncias descartáveis. [Procedimento e limites](POSTGRES_COMPATIBILITY.md). A validação operacional com carga representativa, restauração e índices permanece separada.
2. **CRITICAL-10 e 02, autorização.** Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida. Próximo passo — Comece A pelo registro plugável de conexões do Bridge e separação entre chats privados e avisos de retorno confirmado.
3. **CRITICAL-09 e 13, dispositivo autorizado.** Claude Code Desktop deve medir inferência real, cancelamento e revogação com Ollama local. Preservar aprovação e bloqueio de modelos remotos.
4. **CRITICAL-07, 06 e 14.** No Desktop, validar instalação e proteção das credenciais em Windows nativo e retomada do Bridge após falhas. Antes de distribuição, resolver lacunas de scanners, validar TLS, backups, restauração e limites operacionais.
5. **Integração e produto.** Rever a pilha na ordem do plano. Manter acesso de agentes a arquivos e rede externa do Feed desativados até concluir a avaliação específica. Itens funcionais abaixo continuam na fila.

## Desenvolvimento de produto para Claude Code

1. **Comunicação**. A partir de canais e DMs, revisar o checkpoint de threads. Grupos privados, participantes removidos, contagem, paginação, reações únicas, menções, fixadas e não lidas dependem de autorização e cursores consistentes. Depois implementar pesquisa, presença opcional, digitação efêmera e notificações sem conteúdo sensível.
2. **Projetos**. A camada de dados Projects e a migração 1004 estão na composição. Rotas e interface permanecem pendentes. Kanban, tarefas, subtarefas e arquivos exigem isolamento por workspace. Acesso local de IA depende de 08.
3. **Interface e distribuição**. Consolidar design system, navegação, central de IA, microinterações, responsividade, teclado e leitores de tela. Revisar PWA sem cache privado, atualizações, instaladores Windows/Linux e desinstalação. Medir desempenho em hardware modesto.
4. **Feed e integrações**. Manter RSS/Atom manuais, favoritos e exportação. Após 12, implementar atualização limitada, deduplicação, fontes autorizadas e integrações convencionais. Avaliar outros agentes pela [matriz](INTEGRATION_MATRIX.md).
5. **Operação e comercialização**. Rever políticas de retenção, exportação, exclusão, consentimento, incidentes, revogação e LGPD. Preparar planos e limites sem cobrança. Seguir os [critérios operacionais](PRODUCTION_READINESS.md) antes de promover a versão.
