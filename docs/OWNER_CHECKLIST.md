# TalkByte · Checklist do dono

Marque cada item só depois de decidir ou testar. Use dados fictícios. Registre apenas versão, etapa, resultado e motivo sem dados pessoais. Não compartilhe códigos de vínculo, credenciais, conversas, capturas ou logs.

## Decisões

- [ ] **D1 — Integração na `main`.** Confira as bases no [HANDOFF](../HANDOFF.md#5-próximo-passo-exato) e revise o [plano de integração](PR_INTEGRATION_PLAN.md). O #47 é um backup paralelo. Informe quais PRs autoriza integrar, em que ordem e quando, ou adie a decisão.
- [ ] **D2 — Servidor compartilhado.** Escolha onde o computador e o celular acessarão o mesmo servidor. Para começar, use HTTPS confiável em rede privada. Decida separadamente se precisa de acesso entre redes. Confira o custo antes de contratar qualquer serviço. Mantenha o Electron em loopback, sem abrir portas públicas.

## Claude Code e Codex reais

Siga a seção A1 do [roteiro do Bridge](BRIDGE_LOCAL_TESTING.md) uma vez por ferramenta. Confirme que o uso é autorizado e sem cobrança adicional.

1. Use um perfil descartável sem projetos privados. Pareie o Bridge da mesma versão do servidor. Confira localmente a versão, o login oficial e o modelo permitido.
2. Execute o comando da ferramenta indicado no roteiro. Em **Remote Control → Integrações de IA**, confira o computador e escolha **Conectar → Abrir conversa**.
3. Repita o comando a cada tentativa. Primeiro recuse e confira que nada foi gerado. Depois aprove um pedido fictício e confira a resposta. Em outra tentativa, cancele durante a transmissão. Interromper o transporte não comprova a parada do modelo.
4. Teste desconectar e reconectar. Revogue por último, só na instância descartável, e confirme que ela não consegue se anunciar novamente nesse pareamento.

- [ ] Claude Code testado.
- [ ] Codex App Server testado.

## Celular físico

- [ ] Siga o [roteiro de vínculo](DEVICE_LINK_PLAN.md) na rede privada. Entre na mesma conta e workspace nos dois aparelhos. No computador, abra **Dispositivos → Vincular celular**.
- [ ] Leia o QR com a câmera ou digite o código em **Meus computadores**. Execute `node apps/bridge/desktop.mjs review-link` no computador. Só confirme se os oito caracteres coincidirem.
- [ ] Atualize a página, envie uma tarefa fictícia pelo celular e aprove no computador. Revogue o vínculo durante a resposta. Confira que o celular deixa de receber eventos e não consegue iniciar outra tarefa pelo vínculo antigo.

## Windows nativo

- [ ] Siga o [roteiro de aceitação no Windows](../HANDOFF.md#roteiro-de-aceitação-no-windows) em um perfil comum descartável, sem Node.js. Baixe o instalador x64 da Preview 7 privada e `SHA256SUMS.txt`. Compare o SHA-256 local com o manifesto e as notas da versão. Pare se faltar uma referência ou houver divergência.
- [ ] O instalador não tem assinatura e o SmartScreen pode alertar. Mantenha as proteções ativas. Se a política bloquear, pare. Instale sem privilégios administrativos e teste cadastro, canais, convites, mensagens diretas e logout.
- [ ] Reabra sem internet com a porta 3000 ocupada. Confira que as mensagens persistem sem duplicação. Teste mouse, touchpad e segunda instância. Desinstale, reinstale e confirme que o perfil de teste foi preservado.
