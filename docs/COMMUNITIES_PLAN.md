# D · Comunidades e Dev com SI

[Plano mestre](MASTER_PLAN.md), etapa 6, seções 5.2 e 8. Implementar depois da A4. A comunidade reúne pessoas por tema, linguagem e idioma. Uma associação a um workspace não concede acesso a nenhuma comunidade, nem o inverso.

## 1. Dados e migração

**1016 proposta** para PGlite e PostgreSQL, próxima versão livre depois da 1015 segundo a pilha do PR #54. Reconfirmar antes de implementar. Registrar a migração aditiva em `apps/web/src/migration-plan.ts`. Preservar contas, workspaces, chats e avisos existentes. Criar as tabelas vazias.

| Estrutura proposta | Campos e garantias |
| --- | --- |
| `community` | ID, slug normalizado único, nome, descrição, tema, linguagem, idioma, visibilidade (pública ou com aprovação), dono e criação. Indexar filtros do catálogo e desempatar por ID. |
| `community_member` | Uma linha por comunidade e conta. Estado (pendente, ativo, recusado, saiu ou expulso), papel, entrada, fim do silêncio, data de expulsão e versão do acesso. Derivar o papel de dono de `community.owner_id` para evitar duas fontes de autoridade. |
| `community_room` | ID, comunidade, nome normalizado único por comunidade e posição de 1 a 20, também única por comunidade. Reservar 1 para `#geral`. |
| `community_message` | ID ordenável, comunidade, sala, autor, corpo, criação e remoção. Chaves compostas para sala e associação da mesma comunidade. Indexar sala e ID para histórico e retomada. |
| `community_report` | ID, comunidade, denunciante, motivo, criação, estado, responsável e decisão com data. Exigir exatamente um alvo da mesma comunidade, mensagem ou pessoa. Indexar a fila por comunidade, estado, data e ID. |
| `account_block` | Par único de contas, quem bloqueou e quem foi bloqueado. Impedir autobloqueio. O efeito desta etapa se limita às comunidades. |

Criar comunidade, associação ativa do dono e `#geral` na mesma transação. Se uma inserção falhar, desfazer as três. A primeira comunidade, **Dev com SI**, será criada pelo dono do servidor pela tela, sem carga inicial na migração.

## 2. Papéis e moderação

Proposta para `apps/web/src/communities.ts`. A visibilidade controla a entrada. O catálogo mostra só metadados públicos. O histórico, os participantes e o fluxo de eventos (SSE) exigem associação ativa.

| Quem | Permissões |
| --- | --- |
| Conta sem acesso | Entrar diretamente na pública ou solicitar entrada na restrita. Um pedido pendente pode ser cancelado. A expulsão impede nova entrada até o dono removê-la. |
| Membro | Ler, postar se não estiver silenciado, denunciar, bloquear e sair. O silêncio mantém a leitura e termina pelo relógio do banco. |
| Moderador | Também aceitar ou recusar pedidos, tratar denúncias, apagar mensagens, silenciar por prazo definido e expulsar membros. Sem poder sobre outros moderadores ou o dono. |
| Dono | Também gerenciar salas e visibilidade, nomear ou destituir moderadores e rever sanções. Impedir saída sem sucessor. Manter `#geral` e o limite de 20 salas. |

**Disputas.** Derivar o ator da sessão. Para escrita e moderação, seguir a ordem das mensagens de canal. Travar sessão, associações afetadas em ordem estável de conta e, no envio, sala antes de atribuir o ID. Revalidar escopo, papel, estado e prazo após a espera. Uma aprovação só pode consumir um pedido pendente da versão esperada. Uma expulsão que vencer a disputa impede a gravação. Uma escrita já autorizada pode terminar antes da expulsão.

**Corte imediato.** Alterar a versão de acesso ao sair, trocar papel ou aplicar sanção. Após o commit, invalidar assinaturas em todas as instâncias. Em `live.ts`, verificar sessão, versão e sala ao abrir, retomar e antes de cada lote. Encerrar o fluxo antigo mesmo se a pessoa voltar. A remoção de mensagem apaga o corpo, mantém o ID e envia a remoção às telas abertas. Histórico, busca e reconexão não podem devolver o texto removido.

## 3. Denúncias, bloqueio e antispam

**Denunciar.** Permitir ao membro selecionar uma mensagem visível ou uma pessoa da comunidade e escolher um motivo. Validar o alvo no servidor e deduplicar denúncias abertas do mesmo autor para o mesmo alvo. Guardar a referência, sem copiar o texto da mensagem. Só o dono e moderadores autorizados consultam a fila. Impedir que a pessoa denunciada veja ou julgue o próprio caso. Encaminhar casos contra moderadores ao dono. Antes de abrir o catálogo ao público, definir com o dono do servidor quem revisa denúncias contra o próprio dono da comunidade.

**Decidir.** Em uma transação, conferir novamente o papel, aplicar a medida ou arquivar e encerrar a denúncia ainda aberta. Registrar responsável, decisão e instante. Uma segunda decisão não repete a sanção. Mostrar ao denunciante apenas o andamento. Não expor o denunciante à pessoa denunciada, ao chat nem aos alertas.

**Bloquear.** A ação é pessoal, unilateral, reversível e idempotente. Ocultar a pessoa de quem a bloqueou em listas, histórico, buscas, citações e novos eventos de todas as comunidades. Limpar itens já exibidos e invalidar as assinaturas da conta nas outras abas. Filtrar no servidor antes de paginar. O bloqueio não expulsa ninguém nem muda o que terceiros veem.

**Antispam.** Propor um limite configurável de mensagens por conta em 60 segundos, somando salas e comunidades. Serializar a contagem e a escrita pela conta após validar a sessão e antes de travar associações. Usar o relógio do banco, contar também mensagens removidas e retornar HTTP 429 com tempo de espera. Limitar denúncias e pedidos de entrada separadamente. Na primeira hora desde o cadastro, recusar links mesmo sem esquema, com caixa mista ou caracteres invisíveis. Testar a mesma normalização usada na renderização. Nunca buscar prévias, resolver endereços ou carregar imagens externas automaticamente.

## 4. Rotas e telas

Em `apps/web/src/server.ts`, autenticar a sessão, conferir a origem nas escritas e delegar a autorização a `communities.ts`. O servidor deve resolver o vínculo entre comunidade, sala e alvo. Tratar IDs alheios como indisponíveis. As rotas abaixo são propostas.

| Tela | Rotas e comportamento |
| --- | --- |
| Catálogo | `GET /communities` com busca paginada por tema, linguagem e idioma. Mostrar descrição, visibilidade e ação adequada ao estado da pessoa. Prever lista vazia e pedido pendente. |
| Criação | `POST /communities`. O dono do servidor cria **Dev com SI** com tema **SI e AGI**, linguagem **geral**, idioma **português** e visibilidade escolhida na tela. Explicar que SI significa superinteligência. Abrir `#geral` após salvar. |
| Comunidade | `GET /communities/:id` e ações de entrada, cancelamento de pedido e saída por POST. Para membros, listar salas e mostrar a ação de criar sala apenas ao dono. |
| Conversa | Sob `/communities/:id/rooms/:room`, ler e enviar em `/messages` e acompanhar `/events` por SSE. Exibir prazo do silêncio, espera por taxa e perda de acesso. Oferecer denúncia na mensagem e denúncia ou bloqueio no perfil. |
| Moderação | Sob `/communities/:id`, enviar denúncias em `/reports`, consultar a fila em `/moderation` e decidir em `/reports/:report/decision`. Separar pedidos, denúncias e sanções. Confirmar expulsão e remoção antes do envio. |
| Bloqueados | Adicionar e remover em `/community-blocks/:account` por PUT e DELETE. Permitir desbloqueio pela lista privada mesmo quando o perfil está oculto. |

Em `apps/web/src/views.ts` e `apps/web/public/style.css`, reutilizar as cores por função de cada tema. No desktop, manter salas ao lado da conversa. A 390 px, alternar lista e sala com retorno de foco e sem rolagem horizontal. Anunciar erros e mudanças de acesso ao leitor de tela. Cancelar o SSE anterior e limpar a conversa ao trocar de sala.

## 5. Testes e critério de pronto

Usar somente contas e mensagens fictícias. Em `tests/communities.test.ts`, executar os casos funcionais em PGlite e PostgreSQL descartável. Para concorrência, usar duas conexões PostgreSQL independentes e barreiras explícitas para controlar a ordem de confirmação.

| Ensaio | Resultado exigido |
| --- | --- |
| Migrar da 1015 e reabrir | Dados anteriores intactos e nenhuma comunidade automática. Simular falha ao inserir `#geral` e verificar rollback. Com 19 salas, disputar duas criações e terminar com 20. |
| Entrada e isolamento | Duas decisões opostas sobre o mesmo pedido produzem um único resultado. Pendentes, recusados, expulsos e colegas de workspace sem associação não obtêm mensagens por URL direta, busca, histórico ou SSE. Recusar sala ou denúncia de outra comunidade. |
| Expulsão e moderação | Exercitar as duas ordens de escrita e expulsão. Após revogar, nenhuma nova escrita, entrega ou retomada com acesso antigo. Rebaixar moderador durante decisão. Verificar silêncio até o prazo e exclusão durante reconexão. |
| Denúncia e bloqueio | Denunciar pessoa e mensagem, repetir o envio, disputar a decisão e garantir uma sanção. Verificar sigilo e impedimento do denunciado. Em duas abas, bloquear e desbloquear sem alterar a visão de uma terceira conta. |
| Taxa e links | Disputar a última vaga em salas distintas. Conferir 429 e liberação após 60 segundos. Testar links aos 59 min 59 s e aos 60 min, texto comum e tentativas de disfarce. Interceptar a rede e exigir zero pedidos de prévia. |

Em `tests/browser/communities.py`, usar Chromium no desktop e a 390 px. Criar **Dev com SI** pelo formulário, encontrá-la pelos três filtros, entrar com outra conta, conversar em `#geral`, denunciar, bloquear e moderar. Conferir teclado, foco, temas, reconexão e troca de sala sem texto residual.

**Pronto quando** o fluxo pela tela passar nos dois tamanhos, as disputas respeitarem a autorização no banco e nenhum acesso revogado continuar recebendo conteúdo. Registrar separadamente o que foi emulado e o que passou em banco real descartável.

## 6. Oito commits de implementação

Cada entrega inclui seus testes e funciona sem a próxima. Manter a participação pública desativada até validar as proteções. Antes de cada push, rodar lint, tipos, build, suíte padrão, ensaios da seção 5 aplicáveis, Semgrep e Gitleaks. Conferir a CI e corrigir falhas antes de avançar.

| Ordem | Escopo do commit | Verificação mínima |
| --- | --- | --- |
| 1 · Esquema | Registrar a migração aditiva e as restrições. | Migrar, reabrir e recusar chaves cruzadas nos dois bancos. |
| 2 · Criação e catálogo | Em `communities.ts`, criar comunidade, dono e sala juntos. Listar metadados com filtros. | Rollback, slug duplicado, filtros e disputa pela última sala. |
| 3 · Associação | Implementar entrada, pedido, decisão, saída, papéis e versão de acesso. | Uma decisão por pedido e isolamento do workspace. |
| 4 · Moderação | Aplicar silêncio, expulsão, remoção e revisão de denúncias. | Recusar decisão em causa própria ou após perder o papel. |
| 5 · Proteção contra abuso | Implementar bloqueio pessoal, filtros de visibilidade, cotas e política de links. | Relógio controlado, bloqueio unilateral e limite concorrente. |
| 6 · Conversa | Integrar histórico, envio e SSE em `server.ts` e `live.ts` com as verificações anteriores. | Disputar expulsão e envio. Testar retomada, remoção e bloqueio em duas abas. |
| 7 · Catálogo e entrada pela tela | Ligar formulário, filtros, pedidos e gestão de salas em `views.ts` e `style.css`. | Criar Dev com SI pela tela e verificar acesso restrito a 390 px. |
| 8 · Conversa e segurança pela tela | Ligar chat, denúncias, fila, sanções e lista de bloqueados. | Executar o roteiro completo da seção 5. Antes da abertura pública, testar também o responsável definido para denúncias contra donos. |
