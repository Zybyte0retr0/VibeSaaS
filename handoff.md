# Continuidade do TalkByte

A composição v7 fica na branch `v70-core`, baseada em `a60fe77` da distribuição v6.6. A `main` não contém a composição de produto. Antes de editar, confira `git status --short --branch`, `git log -1` e a base do PR remoto.

## Retomar

1. Leia o [estado do projeto](docs/PROJECT_STATE.md), a [fila v7](docs/roadmap/PROTOCOL_V7.md) e o [inventário das 150 etapas](docs/MASTER_PROTOCOL_INVENTORY.md).
2. Com Node.js 24, use `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build` e `npm test`. Use `npm run dev` para iniciar em loopback. A rota `/health` consulta o banco.
3. Para cada alteração, verifique a árvore rastreada e os arquivos distribuídos. Execute Gitleaks, Semgrep e npm audit antes de publicar. Gere a configuração privada no dispositivo. Preserve aprovação local de IA e revogação. Faça push normal e use PR de revisão no repositório privado.

## Ponto de partida

O último release publicado ao abrir a fase foi 0.1.0 Preview 1. O adaptador do aplicativo usa PGlite. O esquema e a restauração haviam sido ensaiados em PostgreSQL 17.6. Windows 10/11, iOS, Android, assinaturas de provedores e inferência real precisam de ambientes próprios. O HTTP 403 do OSV deixou a consulta de vulnerabilidades incompleta. Arquivos históricos contêm um antigo exemplo de configuração com valores locais padrão. Os pacotes de distribuição e a árvore atual excluem arquivos de ambiente.

Em caso de interrupção antes da consolidação, use `git worktree list` e confira as branches locais `v70-install`, `v70-agents`, `v70-workspace`, `v70-mobile`, `v70-privacy` e `v70-audit`. Só integre incrementos após revisar os diffs e testar a composição.
