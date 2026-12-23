# Roadmap

Visão curta do que já está na `main` em 22/12/2026. A ordem e o detalhe do que falta estão no [plano mestre](MASTER_PLAN.md); o registro antigo está no [arquivo](arquivo/README.md).

## Na `main`

Contas com 2FA e passkeys, workspaces com papéis, canais, threads, mensagens diretas, reações, fixados e busca; identidade e perfil de desenvolvedor; comunidades; Feed (publicações e leitor RSS/Atom); catálogo de skills; chats de IA pelo Bridge (só Ollama executável), avisos de limite e vínculo com o celular; privacidade (LGPD), trilha de auditoria e resposta a incidentes; app desktop em prévia para Windows e Linux.

## Pendente

- Adaptadores Claude Code e Codex (rascunhos #132 e #133) e teste com modelo real.
- Teste do dono no Windows e no celular. Acesso de fora de casa (decisão D2).
- Decisões do dono: canal de relato de segurança, assinatura dos instaladores e publicação de prévias.
- Antes de uso comercial: [critérios de produção](PRODUCTION_READINESS.md).

## Versões

Uma única série: `0.1.0-preview.N`. O número em preparo está em `scripts/desktop/release.json` e vale para pacotes, instaladores e rascunho de release. O `package.json` traz só a base `0.1.0`. O que o [CHANGELOG](../CHANGELOG.md) marca como "Ainda sem versão" entra na próxima prévia.
