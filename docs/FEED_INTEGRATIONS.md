# Feed

## Política de acesso externo v6.6

O leitor HTTPS preparado para uma etapa futura exige origens exatas autorizadas pelo operador. Valida todos os registros IPv4 retornados, rejeita endereços reservados, fixa o endereço da conexão e confere o par TCP após TLS. O transporte IPv6 permanece desabilitado. Cada redirecionamento passa pela mesma política. A leitura tem prazo total de oito segundos, corpo de até 256 KiB, no máximo três redirecionamentos e quatro consultas simultâneas por leitor. Respostas comprimidas são recusadas para evitar expansão desproporcional.

O leitor ainda não é chamado por rotas, importações ou jobs. Os testes usam transporte controlado e simulam DNS variável e respostas inválidas. Antes de habilitar downloads, valide a rede de saída e o TLS no staging autorizado, com limites por conta e fonte. A importação manual segue disponível.

A página Feed importa manualmente títulos e links de RSS de uma conta autenticada. Cole o XML no formulário. Reimportar um documento preserva os itens anteriores e ignora URLs duplicadas da mesma conta. A página lista até 100 itens e abre os links no navegador. O servidor não baixa URLs. A análise rejeita DOCTYPE, XML inválido e profundidade excessiva. Apenas links HTTP(S) sem credenciais são exibidos.

Assinaturas automáticas de RSS e Atom continuam pendentes. Uma assinatura remota precisa limitar destinos, redirecionamentos, tempo e bytes, com testes contra SSRF e sem resolver entidades XML externas.

X permanece pendente. A documentação oficial da timeline retornou 403 no proxy. Antes de oferecer conexão, confirme OAuth, escopos, limites e custos por fonte oficial. Nenhuma conta ou plano foi conectado.

## Gestão v6.3

Cadastre fontes com nome e categoria. Selecione a fonte ao colar uma atualização RSS. O Feed mantém um histórico privado das últimas importações, oferece busca literal por título ou link, favoritos e páginas de 20 itens. A remoção da fonte preserva publicações já importadas, favoritos e o nome registrado no histórico. Publicações legadas continuam disponíveis sem associação a uma fonte. O servidor continua sem baixar URLs.

## Gestão v6.4

Selecione RSS ou Atom antes de colar o XML. Atom exige o namespace oficial e importa apenas links alternativos HTTP(S) sem credenciais. A análise preserva os limites de profundidade e entradas e rejeita DOCTYPE. O filtro por categoria usa a fonte associada à publicação. O download de favoritos é JSON privado com até 100 itens por página e fornece um cursor em `next`. A atualização segue manual. X e downloads automáticos não foram habilitados.
