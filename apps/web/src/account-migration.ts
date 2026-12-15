// Exclusão de conta por anonimização (account-data.ts): a linha de account fica, esvaziada, e removed_at a marca.
// direct_read_access é só de LEITURA: a pessoa que continua ativa lê a conversa direta mesmo depois que a outra ponta
// excluiu a conta. Escrita, abertura de conversa e streams seguem em direct_access (as duas pontas ativas e sem convidado).
// Aditiva: coluna anulável e uma view nova; nenhuma linha muda.
export const accountRemovalMigration = {
  version: 1030,
  sql: `
    ALTER TABLE account ADD COLUMN removed_at timestamptz;
    CREATE VIEW direct_read_access AS
      SELECT c.id, c.workspace_id, participant.account_id, participant.peer_id
      FROM direct_conversation c
      CROSS JOIN LATERAL (VALUES (c.first_id, c.second_id), (c.second_id, c.first_id)) participant(account_id, peer_id)
      JOIN workspace_access me ON me.workspace_id = c.workspace_id AND me.account_id = participant.account_id AND me.role <> 'guest'
      WHERE EXISTS (SELECT 1 FROM workspace_access other WHERE other.workspace_id = c.workspace_id
          AND other.account_id = participant.peer_id AND other.role <> 'guest')
        OR EXISTS (SELECT 1 FROM account removed WHERE removed.id = participant.peer_id AND removed.removed_at IS NOT NULL);
  `
} as const;
