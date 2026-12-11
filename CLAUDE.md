# TalkByte

Retome pelo [handoff](handoff.md) e siga AGENTS.md. Antes de editar, leia docs/PROJECT_STATE.md, docs/PR_INTEGRATION_PLAN.md, docs/THREAT_MODEL.md e docs/ROADMAP.md. Consulte docs/MASTER_PROTOCOL_INVENTORY.md para o histórico das 150 etapas.

O repositório oficial é o GitHub privado Zybyte0retr0/VibeSaaS. A branch v70-core continua o trabalho integrado a partir da distribuição v6.6. Confira o estado do Git e das PRs. Preserve alterações locais, bases dos PRs e a main. Peça autorização específica antes de merge na main, publicação pública ou serviços pagos.

## Desenvolvimento

Use Node.js 24. Execute npm ci, npm run lint, npm run typecheck, npm run build e npm test. Use npm run dev para desenvolvimento local ou npm start após o build. A aplicação usa PGlite e um processo por banco. Use dados sintéticos.

## Segurança e continuidade

- Mantenha credenciais, sessões autenticadas, logs, bancos, backups e pacotes privados fora do Git. Valide alterações com Gitleaks, Semgrep e npm audit.
- Mensagens diretas exigem associação vigente ao workspace. Preserve os testes de isolamento, revogação e retomada SSE.
- O Bridge exige aprovação local para geração. Preserve a distinção entre testes de transporte e inferência real. Consulte docs/BRIDGE_INSTALLATION.md e docs/AI_INTEGRATIONS.md.
- RSS e Atom são manuais. A política HTTPS existe para validação separada. Downloads pelo servidor exigem revisão de rede e autorização antes da ativação.
- Ao concluir um incremento, registre evidências e pendências em docs/PROJECT_STATE.md e mantenha alterações revisáveis.
