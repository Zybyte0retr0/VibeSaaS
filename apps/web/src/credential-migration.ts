// Validade das credenciais (aditiva). account_recovery_code.bits separa os códigos antigos (50 bits) dos novos (80 bits).
// device ganha a data de emissão do token (rotação), o último contato autenticado (expiração por inatividade), o primeiro sinal de um
// Bridge que sabe trocar o token e o motivo de uma revogação automática. device_retired_token guarda só o SHA-256 dos tokens trocados:
// até accept_until ainda entram (janela da troca); depois, reaparecer revoga o dispositivo. Some junto com o dispositivo.
export const bridgeAlertKind = 'bridge_reuse';

export const credentialMigration = {
  version: 1077,
  sql: `
    ALTER TABLE account_recovery_code ADD COLUMN bits smallint NOT NULL DEFAULT 50 CHECK (bits IN (50, 80));
    ALTER TABLE device ADD COLUMN token_issued_at timestamptz NOT NULL DEFAULT clock_timestamp();
    ALTER TABLE device ADD COLUMN active_at timestamptz NOT NULL DEFAULT clock_timestamp();
    ALTER TABLE device ADD COLUMN rotation_seen_at timestamptz;
    ALTER TABLE device ADD COLUMN revoke_reason text CHECK (revoke_reason IN ('token_reuse'));
    CREATE TABLE device_retired_token (
      token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      accept_until timestamptz NOT NULL
    );
    CREATE INDEX device_retired_token_device ON device_retired_token (device_id, retired_at);
    -- Dispositivo do token apresentado: o atual ou um trocado ainda dentro da janela. O chamador confere revogação e validade.
    CREATE FUNCTION talkbyte_device_id(presented text) RETURNS uuid LANGUAGE sql STABLE AS $find$
      SELECT id FROM device WHERE token_hash = presented
      UNION ALL
      SELECT device_id FROM device_retired_token WHERE token_hash = presented AND accept_until > clock_timestamp()
      LIMIT 1
    $find$;
    -- Acrescenta o tipo novo à lista que estiver valendo, sem repeti-la aqui (outras migrações também a ampliam).
    DO $kinds$
    DECLARE current text;
    BEGIN
      SELECT pg_get_expr(conbin, conrelid) INTO current FROM pg_constraint
        WHERE conrelid = 'security_alert'::regclass AND conname = 'security_alert_kind_check';
      ALTER TABLE security_alert DROP CONSTRAINT security_alert_kind_check;
      EXECUTE format('ALTER TABLE security_alert ADD CONSTRAINT security_alert_kind_check CHECK ((%s) OR kind = %L)', current, '${bridgeAlertKind}');
    END
    $kinds$
  `
} as const;
