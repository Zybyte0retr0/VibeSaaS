// Feed social (tipos, edição, reações, prints e denúncia de comentário). Aditivo sobre a 1018; 1065/1066 seguem reservadas.
// post_image_purge é a fila de arquivos a apagar do disco: toda linha de post_image que some entra nela (gatilho), e um envio em andamento
// também, com prazo, para que uma queda no meio não deixe arquivo órfão. Nunca se apaga arquivo que não esteja na fila.
export const feedSocialMigration = {
  version: 1071,
  sql: `
    ALTER TABLE post ADD COLUMN kind text NOT NULL DEFAULT '' CHECK (kind IN ('', 'projeto', 'erro', 'conselho'));
    ALTER TABLE post ADD COLUMN edited_at timestamptz;
    ALTER TABLE post_comment ADD COLUMN edited_at timestamptz;

    CREATE TABLE post_reaction (
      post_id bigint NOT NULL REFERENCES post(id) ON DELETE CASCADE,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      code text NOT NULL CHECK (code IN ('heart', 'laugh', 'party', 'eyes', 'done')),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (post_id, account_id, code)
    );
    CREATE INDEX post_reaction_account ON post_reaction(account_id);

    CREATE TABLE post_image (
      post_id bigint PRIMARY KEY REFERENCES post(id) ON DELETE CASCADE,
      id uuid NOT NULL UNIQUE,
      mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
      bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
      width integer NOT NULL CHECK (width BETWEEN 1 AND 16384),
      height integer NOT NULL CHECK (height BETWEEN 1 AND 16384),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE post_image_purge (
      id uuid PRIMARY KEY,
      due_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX post_image_purge_due ON post_image_purge(due_at);

    ALTER TABLE post_report ADD COLUMN comment_id bigint REFERENCES post_comment(id) ON DELETE CASCADE;
    ALTER TABLE post_report ADD COLUMN excerpt_seen text CHECK (excerpt_seen IS NULL OR length(excerpt_seen) <= 280);
    DROP INDEX post_report_open;
    CREATE UNIQUE INDEX post_report_open_target ON post_report(reporter_id, post_id, (COALESCE(comment_id, 0))) WHERE state = 'open';
    CREATE INDEX post_action_actor ON post_action(actor_id, created_at);

    CREATE FUNCTION talkbyte_post_image_gone() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO post_image_purge (id) VALUES (OLD.id) ON CONFLICT (id) DO UPDATE SET due_at = clock_timestamp();
      RETURN OLD;
    END $$;
    CREATE TRIGGER post_image_gone AFTER DELETE ON post_image FOR EACH ROW EXECUTE FUNCTION talkbyte_post_image_gone();

    CREATE FUNCTION talkbyte_post_removed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM post_image WHERE post_id = NEW.id;
      UPDATE post_report SET excerpt_seen = NULL WHERE post_id = NEW.id AND comment_id IS NULL;
      RETURN NULL;
    END $$;
    CREATE TRIGGER post_removed AFTER UPDATE OF removed_at ON post
      FOR EACH ROW WHEN (NEW.removed_at IS NOT NULL) EXECUTE FUNCTION talkbyte_post_removed();

    CREATE FUNCTION talkbyte_post_comment_removed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE post_report SET excerpt_seen = NULL WHERE comment_id = NEW.id;
      RETURN NULL;
    END $$;
    CREATE TRIGGER post_comment_removed AFTER UPDATE OF removed_at ON post_comment
      FOR EACH ROW WHEN (NEW.removed_at IS NOT NULL) EXECUTE FUNCTION talkbyte_post_comment_removed();
  `
} as const;
