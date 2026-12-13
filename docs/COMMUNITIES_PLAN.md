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
