// No conversation data is copied into the account inbox. A missing meter means unknown.
export const limitNoticesMigration = {
  version: 1015,
  sql: `
    ALTER TABLE agent_connection ADD UNIQUE (id, owner_id, model);
    CREATE TABLE limit_meter (
      connection_id uuid NOT NULL,
      owner_id uuid NOT NULL,
      model text NOT NULL,
      cycle bigint NOT NULL CHECK (cycle > 0),
      state text NOT NULL CHECK (state IN ('limited','available')),
      observation_seq bigint NOT NULL CHECK (observation_seq > 0),
      observed_at timestamptz NOT NULL,
      reset_at timestamptz,
      reminder_requested boolean NOT NULL DEFAULT false,
      PRIMARY KEY (connection_id, model),
      FOREIGN KEY (connection_id, owner_id, model)
        REFERENCES agent_connection(id, owner_id, model) ON DELETE CASCADE,
      CHECK (NOT reminder_requested OR (reset_at IS NOT NULL AND state='limited'))
    );
    CREATE INDEX limit_reminder_due ON limit_meter(reset_at) WHERE reminder_requested;

    CREATE TABLE limit_notice (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      model text NOT NULL,
      cycle bigint NOT NULL CHECK (cycle > 0),
      kind text NOT NULL CHECK (kind IN ('confirmed','estimated')),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      read_at timestamptz,
      UNIQUE (connection_id, model, cycle, kind),
      UNIQUE (id, owner_id),
      FOREIGN KEY (connection_id, owner_id, model)
        REFERENCES agent_connection(id, owner_id, model) ON DELETE CASCADE
    );
    CREATE INDEX limit_inbox ON limit_notice(owner_id, created_at DESC, id DESC);
    CREATE INDEX limit_unread ON limit_notice(owner_id) WHERE read_at IS NULL;

    CREATE TABLE notification_pref (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      limit_notices boolean NOT NULL DEFAULT true,
      agent_done boolean NOT NULL DEFAULT true,
      mentions boolean NOT NULL DEFAULT true,
      feeds boolean NOT NULL DEFAULT false
    );
    INSERT INTO notification_pref(account_id) SELECT id FROM account;
    CREATE FUNCTION create_notification_pref() RETURNS trigger LANGUAGE plpgsql AS $pref$
    BEGIN
      INSERT INTO notification_pref(account_id) VALUES (NEW.id);
      RETURN NEW;
    END
    $pref$;
    CREATE TRIGGER account_notification_pref AFTER INSERT ON account
      FOR EACH ROW EXECUTE FUNCTION create_notification_pref();

    ALTER TABLE session ADD UNIQUE (family_id,account_id);
    CREATE TABLE push_subscription (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL,
      installation_id uuid NOT NULL,
      session_family uuid NOT NULL,
      endpoint_hash bytea NOT NULL CHECK (octet_length(endpoint_hash)=32),
      encrypted_subscription bytea,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revoked_at timestamptz,
      UNIQUE (id,account_id),
      FOREIGN KEY (session_family,account_id) REFERENCES session(family_id,account_id) ON DELETE CASCADE,
      CHECK ((revoked_at IS NULL AND encrypted_subscription IS NOT NULL
                AND octet_length(encrypted_subscription) BETWEEN 32 AND 8192)
             OR (revoked_at IS NOT NULL AND encrypted_subscription IS NULL))
    );
    CREATE UNIQUE INDEX push_active_endpoint ON push_subscription(endpoint_hash) WHERE revoked_at IS NULL;
    CREATE UNIQUE INDEX push_active_install ON push_subscription(installation_id) WHERE revoked_at IS NULL;
    CREATE INDEX push_by_session ON push_subscription(session_family);

    CREATE TABLE notification_delivery (
      notice_id uuid NOT NULL,
      subscription_id uuid NOT NULL,
      account_id uuid NOT NULL,
      state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','cancelled','failed')),
      attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      lease_until timestamptz,
      PRIMARY KEY (notice_id,subscription_id),
      FOREIGN KEY (notice_id,account_id) REFERENCES limit_notice(id,owner_id) ON DELETE CASCADE,
      FOREIGN KEY (subscription_id,account_id) REFERENCES push_subscription(id,account_id) ON DELETE CASCADE,
      CHECK ((state='sending') = (lease_until IS NOT NULL))
    );
    CREATE INDEX notification_due ON notification_delivery(next_attempt_at) WHERE state='pending';
    CREATE INDEX notification_recovery ON notification_delivery(lease_until) WHERE state='sending';
    CREATE INDEX notification_by_subscription ON notification_delivery(subscription_id);
  `
} as const;
