# Roadmap

1. Fundação executável com fluxo autenticado de canais e mensagens e testes de persistência e isolamento.
2. Adesão a workspace com convites revogáveis e papéis. Aceite quando duas contas convidadas puderem conversar no mesmo canal e uma terceira conta externa receber 404 em leitura e escrita. Os pontos de partida são o esquema em `apps/web/src/database.ts`, as consultas em `apps/web/src/auth.ts` e os testes HTTP.
3. Bridge com identidade de dispositivo, pareamento com expiração e revogação. Validar permissões e contratos oficiais antes de habilitar um adaptador.
4. Sessão remota com streaming, cancelamento e aprovações, condicionada a um adaptador autorizado que possa ser validado.
5. Feed com fontes oficiais, comunicação em tempo real, PWA, colaboração e preparação comercial, na ordem de dependências do protocolo.
