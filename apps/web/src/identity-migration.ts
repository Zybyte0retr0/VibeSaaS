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
