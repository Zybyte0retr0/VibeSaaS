# TalkByte

Retome pelo [handoff](HANDOFF.md), pelo [protocolo de execução v8.0](docs/PROTOCOL_V80.md) e pelo [estado do projeto](docs/PROJECT_STATE.md).

Consulte docs/PROJECT_STATE.md e a fila atual em docs/CLAUDE_ROADMAP.md antes de alterar funcionalidades. Use o checkout existente no Codex Cloud. Preserve alterações locais. Nunca versione credenciais, logs, arquivos de configuração privados ou dados locais. Execute lint, análise de tipos, testes e verificações de segredos antes de preparar alterações para revisão.

Para alterações do Bridge, consulte docs/REMOTE_PROTOCOL.md e execute os testes HTTP de sessão e revogação.

Ao verificar adaptadores, diferencie testes de contrato do uso de um modelo real autorizado. Preserve a configuração e as credenciais do agente hospedeiro.

Os testes executam os arquivos TypeScript da branch atual. Artefatos antigos em dist ficam fora da descoberta da suíte.

Mantenha prompts e respostas fora da auditoria persistida. Valide a recuperação com um banco temporário reaberto e preserve a distinção entre aborto do transporte e parada da inferência.

## Prévia obrigatória por entrega

Agrupe as edições da mesma entrega, inclusive documental, em uma única prévia testável no GitHub privado. Consulte tags e releases, inclusive rascunhos. Escolha o próximo número livre crescente e alinhe a origem, a base permitida e a versão em `.github/workflows/desktop.yml`, `scripts/desktop/stage.mjs`, `windows.nsi` e `linux.sh`. Inclua a documentação antes de fechar o SHA. Registros da publicação ficam nas notas da release e no PR, sem gerar outra entrega.

Use PR em rascunho no próprio repositório. Confirme SHA remoto, CI e empacotamento do mesmo commit. Confira os downloads e SHA256SUMS.txt antes de publicar o rascunho como pré-lançamento privado, nunca latest. Confirme tag, commit e anexos depois. Preserve versões anteriores. Em falha, pare a publicação e corrija. Nunca versione binários ou dados privados. Entregue primeiro o link do EXE, depois release, versão, hash, PR, SHA, CI e roteiro de teste. Declare assinatura e validação nativa separadamente.
