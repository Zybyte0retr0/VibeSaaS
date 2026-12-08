# Feed

A página Feed importa manualmente títulos e links de RSS de uma conta autenticada. Cole o XML no formulário. Reimportar um documento preserva os itens anteriores e ignora URLs duplicadas da mesma conta. A página lista até 100 itens e abre os links no navegador. O servidor não baixa URLs. A análise rejeita DOCTYPE, XML inválido e profundidade excessiva. Apenas links HTTP(S) sem credenciais são exibidos.

Atom e RSS por assinatura automática continuam pendentes. Uma assinatura remota precisa limitar destinos, redirecionamentos, tempo e bytes, com testes contra SSRF e sem resolver entidades XML externas.

X permanece pendente. A documentação oficial da timeline retornou 403 no proxy. Antes de oferecer conexão, confirme OAuth, escopos, limites e custos por fonte oficial. Nenhuma conta ou plano foi conectado.

Na v6.5, nenhum download automático ou conector X foi habilitado. O PR #8 continua preservando Atom, RSS e exportação privada nas bases de revisão.
