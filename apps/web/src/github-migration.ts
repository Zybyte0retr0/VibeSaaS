// Ligação opcional com uma conta GitHub (OAuth Device Flow, escopo read:user). Aditivo.
// O token fica CIFRADO (AES-256-GCM, chave em arquivo 0600 fora do banco e do Git, conta como dado autenticado adicional).
export const githubMigration = {
  version: 1023,
  sql: `
    CREATE TABLE github_link (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      github_login text NOT NULL CHECK (github_login ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$'),
      github_id bigint NOT NULL UNIQUE,
      token_cipher text NOT NULL CHECK (length(token_cipher) BETWEEN 20 AND 2000),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- Auditoria mínima: só "vinculou" e "desvinculou", sem login, token nem dados do GitHub.
    CREATE TABLE github_link_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      action text NOT NULL CHECK (action IN ('link', 'unlink')),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX github_link_event_by_account ON github_link_event(account_id, id DESC);
  `
} as const;
