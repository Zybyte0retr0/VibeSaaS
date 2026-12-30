// Foto de perfil (photos.ts). Aditiva: uma tabela nova e a lista fechada do registro de exclusões ampliada.
// Os bytes ficam no banco: backup, restauração, PostgreSQL e exclusão de conta já os cobrem. `still` é o primeiro quadro de um GIF
// animado (a versão que o app mostra); sem animação, `bytes` já é a foto parada. Apagar ou trocar leva a `version` antiga ao
// deletion_ledger: restaurar um backup não traz de volta a foto removida.
export const photoMigration = {
  version: 1080,
  sql: `
    CREATE TABLE account_photo (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      version uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
      mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp','image/gif')),
      bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 3300000),
      still bytea CHECK (octet_length(still) BETWEEN 1 AND 3300000),
      still_mime text CHECK (still_mime = 'image/gif'),
      animated boolean NOT NULL,
      width integer NOT NULL CHECK (width BETWEEN 1 AND 2048),
      height integer NOT NULL CHECK (height BETWEEN 1 AND 2048),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK (animated = (still IS NOT NULL) AND (still IS NULL) = (still_mime IS NULL) AND (NOT animated OR mime = 'image/gif'))
    );
    DO $append$
    DECLARE current text;
    BEGIN
      SELECT pg_get_expr(conbin, conrelid) INTO current FROM pg_constraint
        WHERE conrelid = 'deletion_ledger'::regclass AND conname = 'deletion_ledger_kind_check';
      ALTER TABLE deletion_ledger DROP CONSTRAINT deletion_ledger_kind_check;
      EXECUTE format('ALTER TABLE deletion_ledger ADD CONSTRAINT deletion_ledger_kind_check CHECK ((%s) OR kind = %L)', current, 'account_photo');
    END
    $append$;
    CREATE FUNCTION talkbyte_photo_ledger() RETURNS trigger LANGUAGE plpgsql AS $ledger$
    BEGIN
      INSERT INTO deletion_ledger (kind, ref, applied_at) VALUES ('account_photo', OLD.version::text, clock_timestamp()) ON CONFLICT (kind, ref) DO NOTHING;
      RETURN NULL;
    END;
    $ledger$;
    CREATE TRIGGER account_photo_removed AFTER DELETE ON account_photo FOR EACH ROW EXECUTE FUNCTION talkbyte_photo_ledger();
    CREATE TRIGGER account_photo_replaced AFTER UPDATE OF version ON account_photo
      FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version) EXECUTE FUNCTION talkbyte_photo_ledger()
  `
} as const;
