# Fila de continuidade do TalkByte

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
| P1 | CRITICAL-10 | Revogação, ordem de commit, cursor SSE, rollback e recusa por conflito de serialização cobertos nos PRs #21 a #24. Próxima tarefa detalhada abaixo. Preservar PGlite e deixar índices e restauração de backup para etapas próprias. |
| P1 | CRITICAL-03 | Consolidar capacidades variáveis, operação, sessão, aprovação, eventos, cancelamento e recuperação por provedor. Revisar ferramentas somente após 08. |
| P1 | CRITICAL-08 | Antes de qualquer acesso a arquivos locais, isolar processos, limitar leitura/escrita e testar traversal, symlinks, junctions, hard links e troca concorrente de caminhos. |
| P1 | CRITICAL-04 e 05 | Com contratos oficiais e autorização, validar separadamente Claude CLI/SDK e Codex App Server, incluindo sandbox, streaming, permissões, interrupção e retomada. Cloud e Remote Control dos fornecedores dependem de interfaces oficiais acessíveis. |
| P1 | CRITICAL-12 | Antes da atualização externa, testar DNS, IP conectado, redes reservadas, IPv6, redirects, XML, limites e tempos de resposta. Avaliar X com OAuth oficial, custos e escopos sem contratar serviços. |
| Por entrega | CRITICAL-15 | Validar o conjunto alterado, registrar falhas, riscos e instruções de retomada. Exigir autorização específica para merge. |

### Próxima tarefa crítica · CRITICAL-10 — recuperação de conexões e carga no PostgreSQL

**Pendente para Codex ou Claude Code.** Verificar se o pool descarta uma conexão perdida, libera quem aguarda e volta a aceitar operações sob carga sem duplicar escritas, perder transações confirmadas ou ignorar revogações.

**Arquivos envolvidos.** Conferir o contrato em `apps/web/src/database.ts` e a escrita em `apps/web/src/messages.ts`. Usar `tests/postgres-psql.ts` e `tests/postgres-concurrency.test.ts` como referência para isolamento e regressão. Identificar o adaptador e o pool reais antes do ensaio. Se ainda não existirem, registrar a dependência no [relatório](CRITICAL_ENGINEERING_REPORT.md). Processos independentes de `psql` não comprovam recuperação de um pool.

**Reprodução proposta.** Na raiz, com dependências instaladas, Docker local e dados exclusivamente sintéticos, executar a [suíte de referência](POSTGRES_COMPATIBILITY.md) em Bash. O contêiner usa apenas socket Unix e armazenamento temporário.

```bash
(
  set -eu
  pg=$(docker run -d --rm --network none --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.6-bookworm -c listen_addresses='')
  trap 'docker stop "$pg" >/dev/null' EXIT
  for i in {1..60}; do
    if docker exec "$pg" grep -qx postgres /proc/1/comm &&
       docker exec "$pg" pg_isready -U postgres -q; then break; fi
    sleep 1
  done
  docker exec "$pg" createdb -U postgres talkbyte_test
  export TALKBYTE_PG_PSQL="docker exec -i $pg psql -U postgres -d talkbyte_test"
  node --experimental-transform-types --test tests/postgres-concurrency.test.ts
  # Inserir aqui o futuro ensaio de carga antes da remoção automática.
)
```

**Ensaio a preparar.** Usar o socket privado do contêiner, por exemplo com um diretório temporário compartilhado apenas para esse socket. Não publicar portas. A variável acima configura somente a suíte de referência.

1. Limitar o pool a quatro conexões. Comparar 60 segundos com quatro clientes e 60 segundos com oito, alternando leituras e escritas identificadas em dois canais. Fixar prazos de aquisição e consulta antes de iniciar.
2. Sob carga, reservar uma conexão do teste, obter seu `pg_backend_pid()` e interromper somente esse backend por uma conexão de controle após uma escrita e antes do commit. Confirmar rollback por leitura independente. Repetir com uma conexão ociosa. Se a confirmação ficar incerta, reconciliar pelo identificador antes de qualquer nova tentativa.
3. Medir vazão, latência p95, erros, espera na fila, conexões ativas e tempo até a primeira escrita confirmada após a falha. Conferir o estado final em `pg_stat_activity` e encerrar o pool.

**Conclusão.** Repetir em duas bases novas. Exigir os oito testes de referência sem saltos, substituição da conexão dentro dos prazos definidos, fila drenada, limite do pool respeitado e nenhuma sessão residual do pool após encerramento. Conferir zero duplicatas, perdas de escritas confirmadas, gravações revertidas visíveis ou acessos após revogação. Registrar comando reproduzível, versões, limites, métricas e falhas induzidas no relatório e resumir no `HANDOFF.md`. Sem ensaio no pool real, manter a tarefa pendente.

## Desenvolvimento de produto para Claude Code

1. **Comunicação**. A partir de canais e DMs, revisar o checkpoint de threads. Grupos privados, participantes removidos, contagem, paginação, reações únicas, menções, fixadas e não lidas dependem de autorização e cursores consistentes. Depois implementar pesquisa, presença opcional, digitação efêmera e notificações sem conteúdo sensível.
2. **Projetos**. A camada de dados Projects e a migração 1004 estão na composição. Rotas e interface permanecem pendentes. Kanban, tarefas, subtarefas e arquivos exigem isolamento por workspace. Acesso local de IA depende de 08.
3. **Interface e distribuição**. Consolidar design system, navegação, central de IA, microinterações, responsividade, teclado e leitores de tela. Revisar PWA sem cache privado, atualizações, instaladores Windows/Linux e desinstalação. Medir desempenho em hardware modesto.
4. **Feed e integrações**. Manter RSS/Atom manuais, favoritos e exportação. Após 12, implementar atualização limitada, deduplicação, fontes autorizadas e integrações convencionais. Avaliar outros agentes pela [matriz](INTEGRATION_MATRIX.md).
5. **Operação e comercialização**. Rever políticas de retenção, exportação, exclusão, consentimento, incidentes, revogação e LGPD. Preparar planos e limites sem cobrança. Seguir os [critérios operacionais](PRODUCTION_READINESS.md) antes de promover a versão.
