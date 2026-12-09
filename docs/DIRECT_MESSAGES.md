# Mensagens diretas

Em um workspace compartilhado, abra **Mensagens diretas**, encontre outro membro pelo nome e inicie a conversa. Proprietários, administradores e membros podem conversar em pares. O mesmo par usa uma conversa por workspace, mesmo se os dois iniciarem juntos. A lista filtra membros do workspace atual.

A conversa mostra até 50 mensagens por página. O link **Mensagens anteriores** abre o histórico. A página mais recente recebe mensagens em tempo real por SSE. Ao reconectar, o navegador pede somente eventos posteriores ao último ID recebido.

O servidor confere a organização e os dois participantes em cada leitura, envio e consulta de eventos. Administradores externos à conversa e convidados não recebem acesso. Remover qualquer dos participantes do workspace impede novas leituras e escritas e encerra conexões SSE na próxima verificação, normalmente em até um segundo com o banco disponível. Os textos persistem no banco para o histórico. Uma nova autorização do mesmo membro permite acesso à conversa anterior.

A migração 1002 introduz tabelas, índices e a projeção de autorização próprias para mensagens diretas, preservando canais e mensagens existentes. A visualização reutiliza os componentes e o transporte SSE dos canais. Valide alteração de permissões e entrega com o teste HTTP de mensagens diretas em `npm test`.
