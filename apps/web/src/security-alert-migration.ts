// Alertas de acesso suspeito e de alterações críticas (LGPD seção 3; security-alerts.ts). Aditiva: duas tabelas novas.
// security_alert: aviso interno por conta (sem e-mail). Guarda só o tipo (lista fechada), um detalhe curto (rótulo resumido do navegador e prefixo
//   do IP, como já aparecem na lista de sessões e na trilha) e as datas. Fica até a retenção do agendador (padrão 90 dias).
// account_seen_device: impressão digital (SHA-256) do par navegador + prefixo de rede já usado pela conta, só para saber se um login é de um
//   aparelho nunca visto. Não guarda o rótulo nem o IP. No máximo 50 por conta; some com a conta e pela retenção (padrão 180 dias sem uso).
export const securityAlertKinds = [
  'new_device', 'password_change', 'twofactor_enable', 'twofactor_disable', 'passkey_add', 'passkey_remove', 'data_export',
  'deletion_request', 'emergency_revoke', 'token_reuse'
] as const;
const kinds = securityAlertKinds.map(item => `'${item}'`).join(',');

export const securityAlertMigration = {
  version: 1051,
  sql: `
    CREATE TABLE security_alert (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN (${kinds})),
      detail text CHECK (detail IS NULL OR char_length(detail) <= 120),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      seen_at timestamptz,
      seen_how text CHECK (seen_how IS NULL OR seen_how IN ('seen','not_me')),
      CHECK ((seen_at IS NULL) = (seen_how IS NULL))
    );
    CREATE INDEX security_alert_unseen ON security_alert (account_id, id DESC) WHERE seen_at IS NULL;
    CREATE INDEX security_alert_by_account ON security_alert (account_id, id DESC);
    CREATE INDEX security_alert_by_age ON security_alert (created_at);
    CREATE TABLE account_seen_device (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
      first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (account_id, fingerprint)
    );
    CREATE INDEX account_seen_device_by_age ON account_seen_device (last_seen_at)
  `
} as const;
