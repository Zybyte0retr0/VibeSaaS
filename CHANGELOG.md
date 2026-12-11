# Alterações

## Em revisão · protocolo v7.2

- Bridge exige decisão local afirmativa e estado remoto vigente antes de entregar texto ao provedor. Auditoria distingue cancelamento antes do despacho.
- Cadastro, logout e login por formulário nativo funcionam com a verificação estrita da origem.
- Diagnósticos de Ollama, negociação stdio do Codex e medição de inicialização do banco disponíveis para validação local.

## Em desenvolvimento

- Importação manual de Atom, filtro por categoria e exportação privada de favoritos.

- Gestão de fontes RSS, histórico, busca, paginação e favoritos privados.
- Convites de uso único com expiração e revogação. Papéis e isolamento de workspaces compartilhados.
- Entrega de mensagens por SSE e encerramento de conexões após perda de autorização.
- Bridge local com código de pareamento, heartbeat e revogação pelo proprietário. Solicitações de atividade com decisão local, prazo e cancelamento.
- Migrações numeradas, pacote privado multiplataforma e cobertura HTTP para colaboração e dispositivos.
- Sessões de diagnóstico do Bridge com aprovação, histórico SSE, cancelamento e revogação ativa.
- Feed privado com importação manual de RSS, validação de XML e deduplicação por conta.
- Adaptador Ollama experimental com detecção, aprovação local de uso único e streaming de texto limitado.
- Geração remota experimental com aprovação local, resposta via SSE e aborto do transporte após cancelamento ou revogação.
- Execução da suíte a partir dos fontes TypeScript da branch corrente, sem descobrir arquivos residuais em dist.
- Auditoria durável de sessões remotas, transições atômicas e recuperação após reinício, com conteúdo privado em memória.
