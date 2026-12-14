// Legacy accounts stay private. Skip UUID version/variant bytes and reject biased samples.
export const identityMigration = {
  version: 1006,
  sql: `
    CREATE FUNCTION talkbyte_public_code() RETURNS text LANGUAGE plpgsql VOLATILE AS $code$
    DECLARE
      bytes bytea;
      n integer;
      result text := '';
    BEGIN
      LOOP
        bytes := uuid_send(gen_random_uuid());
        FOR i IN 0..15 LOOP
          IF i IN (6,8) THEN CONTINUE; END IF;
          n := get_byte(bytes,i);
          IF n < 252 THEN
            result := result || substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', (n % 36)+1, 1);
            IF length(result)=11 THEN RETURN result; END IF;
          END IF;
        END LOOP;
      END LOOP;
    END;
    $code$;
    ALTER TABLE account
      ADD COLUMN username text NOT NULL DEFAULT ('dev-' || lower(talkbyte_public_code())) UNIQUE
        CHECK (username ~ '^[a-z][a-z0-9_-]{2,29}$'),
      ADD COLUMN public_code text NOT NULL DEFAULT talkbyte_public_code() UNIQUE
        CHECK (public_code ~ '^[A-Z0-9]{11}$'),
      ADD COLUMN discoverable boolean NOT NULL DEFAULT false;
  `
} as const;

// 1006 already backfills the username and code. Reserve lookalikes even for accounts
// that predate this policy, without renaming anyone or making a private profile public.
export const identityGuardMigration = {
  version: 1007,
  sql: `
    LOCK TABLE account IN SHARE ROW EXCLUSIVE MODE;
    CREATE FUNCTION talkbyte_username_key(value text) RETURNS text
      LANGUAGE sql IMMUTABLE STRICT AS $key$
        SELECT translate(value, '01l', 'oii')
      $key$;

    CREATE TABLE account_username_guard (
      visual_key text COLLATE "C" PRIMARY KEY,
      holders bigint NOT NULL CHECK (holders > 0)
    );
    INSERT INTO account_username_guard (visual_key, holders)
      SELECT talkbyte_username_key(username), count(*) FROM account GROUP BY 1;

    CREATE FUNCTION talkbyte_guard_username() RETURNS trigger LANGUAGE plpgsql AS $guard$
    DECLARE
      previous_key text;
      next_key text;
    BEGIN
      IF TG_OP <> 'INSERT' THEN previous_key := talkbyte_username_key(OLD.username); END IF;
      IF TG_OP <> 'DELETE' THEN next_key := talkbyte_username_key(NEW.username); END IF;
      IF previous_key = next_key THEN
        -- A legacy collision allows keeping the exact handle, not taking a third spelling.
        IF OLD.username <> NEW.username AND EXISTS (
          SELECT 1 FROM account_username_guard WHERE visual_key = previous_key AND holders > 1
        ) THEN
          RAISE unique_violation USING MESSAGE = 'Username unavailable';
        END IF;
        RETURN NULL;
      END IF;

      IF next_key IS NOT NULL THEN
        INSERT INTO account_username_guard (visual_key, holders) VALUES (next_key, 1);
      END IF;
      IF previous_key IS NOT NULL THEN
        UPDATE account_username_guard SET holders = holders - 1
          WHERE visual_key = previous_key AND holders > 1;
        IF NOT FOUND THEN
          DELETE FROM account_username_guard WHERE visual_key = previous_key;
        END IF;
      END IF;
      RETURN NULL;
    END;
    $guard$;
    CREATE TRIGGER account_guard_username AFTER INSERT OR UPDATE OF username OR DELETE ON account
      FOR EACH ROW EXECUTE FUNCTION talkbyte_guard_username();
  `
} as const;
