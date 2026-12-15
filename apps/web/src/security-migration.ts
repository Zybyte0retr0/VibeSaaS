// Segurança da conta (two-factor.ts, account-data.ts): verificação em duas etapas (TOTP) opcional, códigos de recuperação,
// limite de tentativas de código e de senha (por tipo) e exclusão agendada com carência. Aditiva: colunas anuláveis em account e três tabelas novas.
// A 1032 (abaixo) passa o segredo TOTP a ser guardado cifrado (secret-box.ts).
export const accountSecurityMigration = {
  version: 1031,
  sql: `
    ALTER TABLE account ADD COLUMN deletion_requested_at timestamptz,
      ADD COLUMN deletion_due_at timestamptz,
      ADD COLUMN deletion_retry_at timestamptz,
      ADD COLUMN deletion_block_kind text CHECK (deletion_block_kind IN ('workspace','community')),
      ADD COLUMN deletion_block_name text;
    CREATE INDEX account_deletion_due ON account (deletion_due_at) WHERE deletion_due_at IS NOT NULL AND removed_at IS NULL;
    CREATE TABLE account_totp (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      secret text NOT NULL CHECK (secret ~ '^[A-Z2-7]{32}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      enabled_at timestamptz,
      last_step bigint NOT NULL DEFAULT 0
    );
    CREATE TABLE account_recovery_code (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      salt text NOT NULL,
      hash text NOT NULL,
      used_at timestamptz,
      PRIMARY KEY (account_id, hash)
    );
    CREATE TABLE account_code_miss (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      kind text NOT NULL DEFAULT 'code' CHECK (kind IN ('code','password')),
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX account_code_miss_recent ON account_code_miss (account_id, kind, at)
  `
} as const;

// Segredo TOTP cifrado em repouso: a coluna aceita o formato `v1:<keyId>:<nonce>:<ct>:<tag>` além do Base32 em claro legado,
// que o servidor recifra na abertura (secrets-migration.ts). Aditiva: só troca a restrição CHECK.
export const totpSealedMigration = {
  version: 1032,
  sql: `
    ALTER TABLE account_totp DROP CONSTRAINT account_totp_secret_check,
      ADD CONSTRAINT account_totp_secret_check CHECK (secret ~ '^[A-Z2-7]{32}$' OR secret ~ '^v1:[0-9a-f]{8}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]*:[A-Za-z0-9_-]{22}$')
  `
} as const;
