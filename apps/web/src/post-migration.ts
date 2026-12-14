// E · Feed próprio. Aditivo: nenhuma linha é criada e nenhuma tabela do RSS (feed_*), de workspaces
// ou de comunidades é tocada. Reaproveita account_block (1016). 1017 fica reservada para skills.
export const postTopics = ['ia', 'si', 'agi', 'programacao', 'carreira', 'saas', 'ferramentas', 'vagas'] as const;
export const postLanguages = ['text', 'javascript', 'typescript', 'python', 'rust', 'go', 'java', 'c', 'cpp', 'csharp',
  'sql', 'bash', 'html', 'css', 'json', 'yaml', 'markdown'] as const;
const list = (values: readonly string[]) => values.map(value => `'${value}'`).join(',');

export const postMigration = {
  version: 1018,
  sql: `
    CREATE TABLE post (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      topic text NOT NULL CHECK (topic IN (${list(postTopics)})),
      body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
      code_language text CHECK (code_language IS NULL OR code_language IN (${list(postLanguages)})),
      code text CHECK (code IS NULL OR length(code) BETWEEN 1 AND 8000),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      removed_at timestamptz,
      removed_by uuid REFERENCES account(id) ON DELETE SET NULL,
      CHECK ((removed_at IS NULL) = (body IS NOT NULL)),
      CHECK ((code IS NULL) = (code_language IS NULL)),
      CHECK (removed_at IS NULL OR code IS NULL)
    );
    CREATE INDEX post_recent ON post(created_at DESC, id DESC) WHERE removed_at IS NULL;
    CREATE INDEX post_topic ON post(topic, created_at DESC, id DESC) WHERE removed_at IS NULL;
    CREATE INDEX post_by_author ON post(author_id, created_at DESC, id DESC);

    CREATE TABLE post_comment (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      post_id bigint NOT NULL REFERENCES post(id) ON DELETE CASCADE,
      parent_id bigint REFERENCES post_comment(id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      removed_at timestamptz,
      removed_by uuid REFERENCES account(id) ON DELETE SET NULL,
      CHECK ((removed_at IS NULL) = (body IS NOT NULL))
    );
    CREATE INDEX post_comment_thread ON post_comment(post_id, created_at, id);
    CREATE INDEX post_comment_rate ON post_comment(author_id, created_at);

    CREATE TABLE post_like (
      post_id bigint NOT NULL REFERENCES post(id) ON DELETE CASCADE,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (post_id, account_id)
    );
    CREATE TABLE post_save (
      post_id bigint NOT NULL REFERENCES post(id) ON DELETE CASCADE,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (account_id, post_id)
    );
    CREATE TABLE account_follow (
      follower_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      followed_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (follower_id, followed_id),
      CHECK (follower_id <> followed_id)
    );
    CREATE INDEX account_follow_by_followed ON account_follow(followed_id);

    CREATE TABLE post_report (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      post_id bigint NOT NULL REFERENCES post(id) ON DELETE CASCADE,
      reporter_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      target_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'other')),
      created_at timestamptz NOT NULL DEFAULT now(),
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'actioned', 'dismissed')),
      handled_by uuid REFERENCES account(id) ON DELETE SET NULL,
      decision text CHECK (decision IN ('dismiss', 'remove', 'suspend')),
      decided_at timestamptz,
      CHECK (reporter_id <> target_id),
      CHECK ((state = 'open') = (decided_at IS NULL))
    );
    CREATE UNIQUE INDEX post_report_open ON post_report(reporter_id, post_id) WHERE state = 'open';
    CREATE INDEX post_report_queue ON post_report(state, created_at, id);

    CREATE TABLE post_action (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      actor_id uuid REFERENCES account(id) ON DELETE SET NULL,
      target_id uuid REFERENCES account(id) ON DELETE SET NULL,
      post_id bigint,
      action text NOT NULL,
      detail text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX post_action_history ON post_action(id DESC);

    CREATE TABLE account_feed_suspension (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      until timestamptz NOT NULL,
      reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
      created_by uuid REFERENCES account(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `
} as const;
