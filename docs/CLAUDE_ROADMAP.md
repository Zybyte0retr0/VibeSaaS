# Fila de continuidade do TalkByte

Selecione uma linha por execução supervisionada. Use o [inventário das 150 etapas](MASTER_PROTOCOL_INVENTORY.md) para os requisitos originais e o [protocolo v7](PROTOCOL_V7.md) para o detalhamento de produto. O [protocolo v8](PROTOCOL_V80.md) rege esta fila. O [estado técnico](PROJECT_STATE.md) registra as evidências mais recentes. As listas históricas continuam disponíveis.

## Engenharia crítica

| Ordem | Frente | Próxima entrega e dependências |
| --- | --- | --- |
| P0 | CRITICAL-13 | Validar a origem local do modelo no instante do envio. Recusar ambiguidades, aliases remotos e falhas de descoberta antes de transmitir conteúdo. Testes controlados independem do serviço real. |
| P0 | CRITICAL-09 | Após 13, medir cancelamento e revogação com Ollama autorizado. Registrar separadamente pedido, interrupção do fluxo e evidência independente do provedor. Ampliar o vínculo para agente e projeto quando houver suporte seguro. [Resultado atual](CRITICAL_ENGINEERING_REPORT.md). |
| P0 | CRITICAL-01 | Antes de integrar, revisar diferenças dos seis checkpoints, migrações 1003/1004 e conflitos históricos de documentação #1/#17. Testar a composição sem alterar main. [Bases](PR_INTEGRATION_PLAN.md). |
| P0 | CRITICAL-02 e 11 | Por fronteira alterada, testar IDOR, sessões e privilégios, CSRF, injeções, XSS, replay, concorrência e vazamentos. Verificar isolamento entre usuários e organizações em mensagens, dispositivos, SSE, Feed, notificações e projetos. |
| P0 | CRITICAL-14 | Revisar o checkpoint de privacidade/CI, integridade de pacotes, permissões, lockfile, migrações e scanners antes de distribuir. OSV depende de acesso oficial autorizado. |
| P1 | CRITICAL-07 e 06 | Validar armazenamento de credenciais e ciclo de pareamento em Windows, perda de rede, heartbeat, revogação e reinício do Bridge. Depois ensaiar entre dois dispositivos em rede privada sem repetir tarefas. |
| P1 | CRITICAL-10 | Após estabilizar migrações, validar adaptador PostgreSQL, pool, transações concorrentes, índices, isolamento, carga e recuperação de backup com dados sintéticos. Preservar PGlite. |
| P1 | CRITICAL-03 | Consolidar capacidades variáveis, operação, sessão, aprovação, eventos, cancelamento e recuperação por provedor. Revisar ferramentas somente após 08. |
| P1 | CRITICAL-08 | Antes de qualquer acesso a arquivos locais, isolar processos, limitar leitura/escrita e testar traversal, symlinks, junctions, hard links e troca concorrente de caminhos. |
| P1 | CRITICAL-04 e 05 | Com contratos oficiais e autorização, validar separadamente Claude CLI/SDK e Codex App Server, incluindo sandbox, streaming, permissões, interrupção e retomada. Cloud e Remote Control dos fornecedores dependem de interfaces oficiais acessíveis. |
| P1 | CRITICAL-12 | Antes da atualização externa, testar DNS, IP conectado, redes reservadas, IPv6, redirects, XML, limites e tempos de resposta. Avaliar X com OAuth oficial, custos e escopos sem contratar serviços. |
| Por entrega | CRITICAL-15 | Validar o conjunto alterado, registrar falhas, riscos e instruções de retomada. Exigir autorização específica para merge. |

## Desenvolvimento de produto para Claude Code

1. **Comunicação**. A partir de canais e DMs, revisar o checkpoint de threads. Grupos privados, participantes removidos, contagem, paginação, reações únicas, menções, fixadas e não lidas dependem de autorização e cursores consistentes. Depois implementar pesquisa, presença opcional, digitação efêmera e notificações sem conteúdo sensível.
2. **Projetos**. Revisar o checkpoint de Projects e a migração isolada. Kanban, tarefas, subtarefas e arquivos exigem isolamento por workspace. Acesso local de IA depende de 08.
3. **Interface e distribuição**. Consolidar design system, navegação, central de IA, microinterações, responsividade, teclado e leitores de tela. Revisar PWA sem cache privado, atualizações, instaladores Windows/Linux e desinstalação. Medir desempenho em hardware modesto.
4. **Feed e integrações**. Manter RSS/Atom manuais, favoritos e exportação. Após 12, implementar atualização limitada, deduplicação, fontes autorizadas e integrações convencionais. Avaliar outros agentes pela [matriz](INTEGRATION_MATRIX.md).
5. **Operação e comercialização**. Rever políticas de retenção, exportação, exclusão, consentimento, incidentes, revogação e LGPD. Preparar planos e limites sem cobrança. Seguir os [critérios operacionais](PRODUCTION_READINESS.md) antes de promover a versão.
