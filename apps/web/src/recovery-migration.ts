// Recuperação de conta sem e-mail (recovery.ts). Aditiva: duas tabelas novas e duas listas fechadas ampliadas.
// account_recovery_key: a chave em vigor da conta (no máximo uma). Só o SHA-256 com sal; a chave tem 140 bits aleatórios.
// account_recovery_pending: troca de chave sem a antiga ('key') ou código do responsável do servidor ('operator'), que só valem depois de ready_at.
// As linhas nunca são atualizadas em hash: usar, trocar ou cancelar APAGA, e o gatilho leva o identificador ao deletion_ledger. Assim,
// reaplicar as exclusões sobre um backup antigo apaga de novo a chave já usada (ela não volta a valer).
export const recoveryLedgerKinds = ['recovery_key', 'recovery_pending'] as const;
export const recoveryAlertKinds = ['recovery_used', 'recovery_key_created', 'recovery_key_requested', 'recovery_operator_code'] as const;

const append = (table: string, constraint: string, column: string, values: readonly string[]) => `
    DO $append$
    DECLARE current text;
    BEGIN
      SELECT pg_get_expr(conbin, conrelid) INTO current FROM pg_constraint
        WHERE conrelid = '${table}'::regclass AND conname = '${constraint}';
      ALTER TABLE ${table} DROP CONSTRAINT ${constraint};
      EXECUTE format('ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK ((%s) OR ${column} = ANY(%L::text[]))', current, '{${values.join(',')}}');
    END
    $append$;`;

export const recoveryMigration = {
  version: 1079,
  sql: `
    CREATE TABLE account_recovery_key (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL UNIQUE REFERENCES account(id) ON DELETE CASCADE,
      salt text NOT NULL CHECK (salt ~ '^[0-9a-f]{32}$'),
      key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
      family uuid,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      confirmed_at timestamptz
    );
    CREATE TABLE account_recovery_pending (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('key','operator')),
      salt text NOT NULL CHECK (salt ~ '^[0-9a-f]{32}$'),
      key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      ready_at timestamptz NOT NULL,
      expires_at timestamptz,
      UNIQUE (account_id, kind),
      CHECK ((kind = 'operator') = (expires_at IS NOT NULL))
    );
    CREATE INDEX account_recovery_pending_expiry ON account_recovery_pending (expires_at) WHERE expires_at IS NOT NULL;
    ${append('deletion_ledger', 'deletion_ledger_kind_check', 'kind', recoveryLedgerKinds)}
    ${append('security_alert', 'security_alert_kind_check', 'kind', recoveryAlertKinds)}
    CREATE FUNCTION talkbyte_recovery_ledger() RETURNS trigger LANGUAGE plpgsql AS $ledger$
    BEGIN
      INSERT INTO deletion_ledger (kind, ref, applied_at) VALUES (TG_ARGV[0], OLD.id::text, clock_timestamp()) ON CONFLICT (kind, ref) DO NOTHING;
      RETURN NULL;
    END;
    $ledger$;
    CREATE TRIGGER account_recovery_key_ledger AFTER DELETE ON account_recovery_key
      FOR EACH ROW EXECUTE FUNCTION talkbyte_recovery_ledger('recovery_key');
    CREATE TRIGGER account_recovery_pending_ledger AFTER DELETE ON account_recovery_pending
      FOR EACH ROW EXECUTE FUNCTION talkbyte_recovery_ledger('recovery_pending')
  `
} as const;
