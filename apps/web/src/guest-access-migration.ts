// Convidado vencido perde a LEITURA no instante do vencimento, sem esperar a varredura (guest-expiry.ts). A view workspace_access é o ponto
// único de autorização de quem lê e escreve; ela passa a ignorar a associação de convidado cujo prazo já passou, pelo relógio do servidor de
// banco. Mesmas colunas, na mesma ordem (CREATE OR REPLACE VIEW): permissões, views dependentes (direct_access, direct_read_access,
// talkbyte_scope) e políticas de RLS continuam valendo. A linha fica em membership até a varredura, que a enxerga direto na tabela, registra
// member.expire e a apaga; renovar o prazo antes disso devolve o acesso. O dono vem de workspace e nunca vence. Nenhum dado muda.
// O filtro fica FORA do UNION ALL: com WHERE dentro de um ramo o PostgreSQL deixa de usar os índices em junções (varredura de membership a cada
// tick do LiveHub). Assim o filtro desce para os ramos e o plano é o mesmo de antes.
export const guestAccessMigration = {
  version: 1073,
  sql: `
    CREATE OR REPLACE VIEW workspace_access AS
      SELECT t.workspace_id, t.account_id, t.role, t.access_version FROM (
        SELECT id AS workspace_id, owner_id AS account_id, 'owner'::text AS role, id AS access_version, NULL::timestamptz AS expires_at FROM workspace
        UNION ALL SELECT workspace_id, account_id, role, access_version, expires_at FROM membership
      ) t WHERE t.role <> 'guest' OR t.expires_at IS NULL OR t.expires_at > clock_timestamp();
  `
} as const;
