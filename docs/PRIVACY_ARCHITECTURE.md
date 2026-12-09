# Arquitetura de privacidade

O [inventário de dados](PRIVACY.md) acompanha os fluxos de conta, sessão, mensagens e dispositivo. Esta página registra o tratamento dos incrementos de geração remota e Feed.

| Fluxo | Dados e acesso | Retenção comprovada |
| --- | --- | --- |
| Geração remota | O operador aprova uma solicitação de texto para o par dispositivo e modelo. Conteúdo transita entre navegador, backend e Bridge. A consulta de histórico requer o proprietário no workspace. | Prompt e resposta ficam em RAM durante a janela limitada do processo. A revogação do dispositivo durante execução limpa o buffer daquela sessão. |
| Auditoria de geração | Modelo, operação, identidade vinculada, horários, sequências, estado, motivo final e volume de saída. | Sete dias após encerramento, com expiração no backend. Banco e backups continuam ativos privativos. |
| Feed manual | Fontes, importações e favoritos isolados por conta. Título e link são os dados importados. O fornecimento de XML ocorre no navegador. | Dados persistem no banco da conta. Retenção global e exclusão de conta ainda precisam de política operacional. |
| Bridge | Identificação do dispositivo e credencial revogável. O servidor conserva o hash do token. | Revogação bloqueia uso futuro da credencial. Retenção geral de histórico de dispositivos permanece pendente. |

A política operacional ainda precisa definir retenção para mensagens, notificações e backups, além de exportação e exclusão de conta, resposta a incidentes e exercício de direitos. A [exportação de favoritos](FEED_INTEGRATIONS.md) é específica do Feed. O uso de provedores externos exigirá avaliação adicional de dados, credenciais e responsabilidades de cada parte.
