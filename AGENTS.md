# TalkByte

Retome pelo [handoff](HANDOFF.md), pelas [diretrizes de execução](docs/MODEL_ROUTING.md) e pelo [estado do projeto](docs/PROJECT_STATE.md).

Leia docs/PROJECT_STATE.md e docs/ROADMAP.md antes de alterar funcionalidades. Use o checkout existente no Codex Cloud. Preserve alterações locais. Nunca versione credenciais, logs, arquivos de configuração privados ou dados locais. Execute lint, análise de tipos, testes e verificações de segredos antes de preparar alterações para revisão.

Para alterações do Bridge, consulte docs/REMOTE_PROTOCOL.md e execute os testes HTTP de sessão e revogação.

Ao verificar adaptadores, diferencie testes de contrato do uso de um modelo real autorizado. Preserve a configuração e as credenciais do agente hospedeiro.

Os testes executam os arquivos TypeScript da branch atual. Artefatos antigos em dist ficam fora da descoberta da suíte.

Mantenha prompts e respostas fora da auditoria persistida. Valide a recuperação com um banco temporário reaberto e preserve a distinção entre aborto do transporte e parada da inferência.
