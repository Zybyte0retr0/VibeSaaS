# Colaboração, mensagens ao vivo e pareamento de dispositivos

- Adiciona workspaces compartilhados com convites de uso único, papéis e revogação de acesso.
- Entrega mensagens ao vivo por SSE com cursor e revalidação da autorização.
- Introduz um Bridge local com pareamento, heartbeat e revogação, além de migrações numeradas.
- Atualiza o Private Setup, as regras locais de segurança e a documentação de continuidade.

## Validação

- Lint, typecheck e build passaram.
- Seis testes passaram, incluindo isolamento entre três contas, expiração e revogação, SSE e migração de dados existentes.
- Gitleaks e Semgrep sem achados no escopo analisado. npm audit reportou zero vulnerabilidades. A consulta do OSV retornou HTTP 403.

## Fora deste incremento

Sessões de agentes, presença, digitação, notificações e feed ainda aguardam implementação. O Bridge executa somente pareamento e heartbeat.
