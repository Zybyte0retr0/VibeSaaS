import { PGlite } from '@electric-sql/pglite';

export async function openDatabase(path = 'memory://') {
  const db = new PGlite(path);
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS account (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        name text NOT NULL,
        password text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid UNIQUE NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        name text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session (
        token_hash text PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day'
      );
      CREATE TABLE IF NOT EXISTS channel (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        name text NOT NULL,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE IF NOT EXISTS message (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        channel_id uuid NOT NULL REFERENCES channel(id) ON DELETE CASCADE,
        author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS message_channel_order ON message(channel_id, id DESC);
    `);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export type Database = Awaited<ReturnType<typeof openDatabase>>;
