// Depois de uma troca, o nome antigo fica 90 dias reservado para a própria conta, para ninguém assumir a identidade de quem trocou.
// Guarda só a chave visual do nome (a mesma da 1007), a conta e o prazo. Some com a anonimização ou exclusão da conta. No máximo 5 nomes
// reservados por conta. O gatilho roda depois de account_guard_username (ordem alfabética), que já serializa quem disputa o mesmo nome.
export const usernameQuarantineMigration = {
  version: 1076,
  sql: `
    CREATE TABLE username_quarantine (
      visual_key text COLLATE "C" PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX username_quarantine_account ON username_quarantine(account_id);

    CREATE FUNCTION talkbyte_quarantine_username() RETURNS trigger LANGUAGE plpgsql AS $quarantine$
    DECLARE
      next_key text := talkbyte_username_key(NEW.username);
    BEGIN
      IF NEW.removed_at IS NOT NULL THEN
        DELETE FROM username_quarantine WHERE account_id = NEW.id;
        RETURN NULL;
      END IF;
      IF TG_OP = 'UPDATE' THEN
        IF talkbyte_username_key(OLD.username) = next_key THEN RETURN NULL; END IF;
      END IF;
      IF EXISTS (SELECT 1 FROM username_quarantine
        WHERE visual_key = next_key AND account_id <> NEW.id AND expires_at > clock_timestamp()) THEN
        RAISE unique_violation USING MESSAGE = 'Username unavailable';
      END IF;
      DELETE FROM username_quarantine WHERE visual_key = next_key;
      IF TG_OP = 'UPDATE' THEN
        IF (SELECT count(*) FROM username_quarantine WHERE account_id = NEW.id AND expires_at > clock_timestamp()) >= 5 THEN
          RAISE unique_violation USING MESSAGE = 'Too many username changes';
        END IF;
        INSERT INTO username_quarantine (visual_key, account_id, expires_at)
          VALUES (talkbyte_username_key(OLD.username), NEW.id, clock_timestamp() + interval '90 days')
          ON CONFLICT (visual_key) DO UPDATE SET account_id = EXCLUDED.account_id, expires_at = EXCLUDED.expires_at;
      END IF;
      RETURN NULL;
    END;
    $quarantine$;
    CREATE TRIGGER account_quarantine_username AFTER INSERT OR UPDATE OF username, removed_at ON account
      FOR EACH ROW EXECUTE FUNCTION talkbyte_quarantine_username();
  `
} as const;
