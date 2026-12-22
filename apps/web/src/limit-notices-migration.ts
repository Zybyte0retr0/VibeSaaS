// A4 · Avisos de limite persistentes. Só metadados (provedor, computador, modelo, tipo de janela, ciclo e horários): nenhuma coluna
// recebe texto de prompt, resposta ou mensagem. Os avisos são da conta dona do computador (workspace.owner_id), não do workspace aberto.
// `seq` é o cursor do fluxo ao vivo: as inserções de uma conta são serializadas por trava de taxa (agent-notices.ts), então a ordem
// do cursor acompanha a ordem de commit. notification_pref sem linha vale o padrão. push_subscription guarda o endereço cifrado
// (secret-box.ts) e a família da sessão que o inscreveu: sem sessão viva dessa família, nada é enviado.
export const limitNoticesMigration = {
  version: 1068,
  sql: `
    CREATE TABLE limit_meter (
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
      model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
      cycle bigint NOT NULL CHECK (cycle > 0),
      state text NOT NULL CHECK (state IN ('limited', 'available')),
      window_kind text NOT NULL DEFAULT 'unknown' CHECK (window_kind IN ('session', 'daily', 'weekly', 'monthly', 'unknown')),
      observed_at timestamptz NOT NULL,
      reset_at timestamptz,
      PRIMARY KEY (device_id, provider, model)
    );
    CREATE TABLE limit_notice (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
      model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
      cycle bigint NOT NULL CHECK (cycle > 0),
      kind text NOT NULL CHECK (kind IN ('restored', 'estimated')),
      window_kind text NOT NULL DEFAULT 'unknown' CHECK (window_kind IN ('session', 'daily', 'weekly', 'monthly', 'unknown')),
      reset_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      read_at timestamptz,
      UNIQUE (device_id, provider, model, cycle, kind)
    );
    CREATE INDEX limit_notice_owner ON limit_notice(owner_id, seq);
    CREATE INDEX limit_notice_age ON limit_notice(created_at);
    CREATE TABLE notification_pref (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      limit_restored boolean NOT NULL DEFAULT true,
      limit_estimated boolean NOT NULL DEFAULT false
    );
    CREATE TABLE push_subscription (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      session_family uuid NOT NULL,
      endpoint_hash text NOT NULL UNIQUE CHECK (endpoint_hash ~ '^[0-9a-f]{64}$'),
      sealed text NOT NULL,
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_sent_at timestamptz,
      failures integer NOT NULL DEFAULT 0
    );
    CREATE INDEX push_subscription_account ON push_subscription(account_id)
  `
} as const;
