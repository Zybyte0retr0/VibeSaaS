// Escrita de edição e exclusão de mensagens sob o papel restrito de chat (LGPD-060, fase 8). Aditiva: nenhuma tabela nem linha muda.
// Os gatilhos que registram a exclusão (deletion_ledger) e apagam as reações da mensagem apagada passam a rodar com os direitos do dono da
// função (SECURITY DEFINER, caminho de busca fixo): o papel talkbyte_chat não ganha escrita nessas tabelas. Sem a opção de RLS ligada nada muda.
export const rlsWriteMigration = {
  version: 1062,
  sql: `
    ALTER FUNCTION talkbyte_ledger_record() SECURITY DEFINER SET search_path = pg_catalog, public;
    ALTER FUNCTION channel_reaction_purge() SECURITY DEFINER SET search_path = pg_catalog, public;
    ALTER FUNCTION thread_reaction_purge() SECURITY DEFINER SET search_path = pg_catalog, public;
    ALTER FUNCTION direct_reaction_purge() SECURITY DEFINER SET search_path = pg_catalog, public
  `
} as const;
