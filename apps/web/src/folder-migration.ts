// Folders are named by an opaque id and a label only. The server never stores a path.
export const folderMigration = {
  version: 1017,
  sql: `
    CREATE TABLE agent_folder (
      id uuid PRIMARY KEY,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
      created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz
    );
    CREATE INDEX agent_folder_device ON agent_folder(device_id);
    ALTER TABLE agent_job ADD COLUMN folder_id uuid REFERENCES agent_folder(id);
    CREATE INDEX agent_job_folder ON agent_job(folder_id) WHERE folder_id IS NOT NULL;
    ALTER TABLE approval_request ADD COLUMN decided_by_account uuid REFERENCES account(id);
  `
} as const;
