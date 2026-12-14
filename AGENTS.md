# TalkByte

Retome pelo [handoff](HANDOFF.md), pelo [protocolo de execução v8.0](docs/PROTOCOL_V80.md) e pelo [estado do projeto](docs/PROJECT_STATE.md).

Consulte docs/PROJECT_STATE.md e a fila atual em docs/CLAUDE_ROADMAP.md antes de alterar funcionalidades. Use o checkout existente no Codex Cloud. Preserve alterações locais. Nunca versione credenciais, logs, arquivos de configuração privados ou dados locais. Execute lint, análise de tipos, testes e verificações de segredos antes de preparar alterações para revisão.

Para alterações do Bridge, consulte docs/REMOTE_PROTOCOL.md e execute os testes HTTP de sessão e revogação.

Ao verificar adaptadores, diferencie testes de contrato do uso de um modelo real autorizado. Preserve a configuração e as credenciais do agente hospedeiro.

Os testes executam os arquivos TypeScript da branch atual. Artefatos antigos em dist ficam fora da descoberta da suíte.

Mantenha prompts e respostas fora da auditoria persistida. Valide a recuperação com um banco temporário reaberto e preserve a distinção entre aborto do transporte e parada da inferência.

## Protocolo de engenharia V3

- **Papéis.** O fundador decide a visão e as ações irreversíveis. Claude supervisiona, prioriza, revisa e acompanha o limite. Codex implementa, testa e registra evidências.
- **Identidade visual · decisão do fundador de 14/12/2026.** Prevalece o padrão do [PR #49](https://github.com/Zybyte0retr0/VibeSaaS/pull/49), com preto como cor principal, amarelo e vermelho nos detalhes e texto branco. Esta decisão substitui a paleta da etapa 48 do protocolo V3.
- **Tarefa.** Registre ID, objetivo, prioridade P0–P3, dependências, arquivos, escopo, critérios de aceite, testes, evidência e checkpoint.
- **Ciclo.** Escolha a tarefa de maior impacto, implemente, valide, faça commit e push, atualize o HANDOFF e siga para a próxima tarefa autorizada. Preserve o trabalho ao atingir o limite.
- **Pronto.** Exija integração na base de trabalho, persistência e permissões verificadas, erros tratados, testes aprovados, documentação atualizada e evidência reproduzível. Compilar é só uma verificação.
- **Limites.** Trabalhe apenas no TalkByte. Não toque na TV Box. Ações comerciais, merge, force push, publicação, custos e uso de arquivos `.env` ou segredos exigem o sim explícito do fundador. Nunca versionar material privado. Skills de terceiros exigem auditoria prévia e aprovação do fundador antes de instalar ou executar.

## Preview somente em rascunho até o sim do fundador

Quando o fundador solicitar uma Preview, prepare uma única **release em rascunho** no GitHub privado. Consulte tags e releases, incluindo rascunhos, e escolha o próximo número livre crescente. Alinhe as branches de origem e base e a versão em `.github/workflows/desktop.yml`, `scripts/desktop/stage.mjs`, `windows.nsi` e `linux.sh`. Inclua a documentação antes de fechar o SHA.

Use PR em rascunho. Confira se o SHA remoto do PR, a CI, o empacotamento e o alvo do rascunho coincidem. Exija sucesso de todos os jobs, baixe o EXE, o DEB, o AppImage e `SHA256SUMS.txt` e verifique os hashes. Registre a evidência no PR e no rascunho. Informe as limitações de assinatura e de testes nativos. Em caso de falha, mantenha o rascunho e corrija. Nunca versione binários, credenciais ou dados privados.

**Só publique como pré-lançamento privado após o sim explícito do dono neste chat para a versão e o SHA verificados.** Autorizações anteriores, CI verde e pedidos de push ou PR não autorizam publicação. Se o SHA mudar, repita as verificações e obtenha novo sim. Até lá, mantenha a release em rascunho, sem criar tag. Após aprovação, nunca marque como estável ou latest. Confira tag, commit e anexos e preserve as versões anteriores.
