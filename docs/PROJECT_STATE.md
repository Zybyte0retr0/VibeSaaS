# Estado do projeto

O checkout do Codex Cloud estava vazio. A primeira entrega implementa cadastro, autenticação, logout revogável, workspace pessoal, canais e histórico de mensagens. A interface web responsiva usa a paleta oficial e português brasileiro.

## Arquitetura

Um serviço Node.js 24 em TypeScript serve HTML e CSS e valida formulários no servidor. PGlite executa PostgreSQL no processo e dispensa serviço remoto na fase inicial. O esquema usa chaves estrangeiras e transação para criar conta, workspace e canal inicial. Sessões usam cookies HttpOnly e SameSite. A autorização limita consultas aos canais do workspace da conta.

A escolha de HTML no servidor reduz dependências e permite testar o fluxo sem JavaScript no navegador. PostgreSQL gerenciado, filas e processos separados entram quando o produto exigir concorrência, alta disponibilidade ou execução externa.

## Verificação

Lint, análise de tipos, build e dois testes HTTP executados. Os testes exercitam cadastro, login, logout, recusa de origem externa, saída HTML escapada, isolamento contra outra conta e persistência após reabrir o banco. Gitleaks e duas regras locais de Semgrep foram executados. A auditoria npm retornou zero vulnerabilidades na consulta. A CI está definida para o primeiro push ou pull request.

## Limites

Workspace pessoal com um proprietário e histórico das últimas 100 mensagens por canal. Convites, tempo real, PWA, Bridge, agentes, GitHub e X estão pendentes. A autenticação inicial ainda precisa de revisão e de recuperação de conta antes de uma implantação pública. Nenhuma integração externa foi simulada. Nenhum serviço pago foi contratado.

Próximo incremento e critérios de aceite em [Roadmap](ROADMAP.md). Para iniciar localmente, consulte [README](../README.md).
