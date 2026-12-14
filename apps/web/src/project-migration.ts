export const projectMigration = {
  version: 1004,
  sql: `
    CREATE TABLE project (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX project_workspace_page ON project(workspace_id, created_at DESC, id DESC);

    CREATE TABLE project_task (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz
    );
    CREATE INDEX project_task_page ON project_task(project_id, created_at DESC, id DESC);
  `
} as const;
