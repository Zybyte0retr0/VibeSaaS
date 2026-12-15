// Central de privacidade (privacy.ts, LGPD): sessões identificáveis, histórico imutável de preferências, solicitações do titular
// (art. 18) e documentos legais versionados. Aditiva: colunas novas em session (a 1039 preenche public_id das linhas existentes e deixa
// created_at, last_seen_at e device_label nulos) e tabelas novas; nenhuma linha existente muda de valor e nenhum comportamento padrão muda.
// Registro de consentimento: consent_record só recebe INSERT. UPDATE e DELETE são recusados, exceto na exclusão da conta
// (talkbyte.erasing = on, definido só dentro da transação de eraseDueAccount) ou quando a conta já não existe (cascata).
// Os documentos legais nascem vazios: nada é exibido como vigente até existir uma versão aprovada com referência de aprovação.
export const privacyMigration = {
  version: 1039,
  sql: `
    ALTER TABLE session ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid(),
      ADD COLUMN created_at timestamptz,
      ADD COLUMN last_seen_at timestamptz,
      ADD COLUMN device_label text CHECK (device_label IS NULL OR char_length(device_label) <= 80);
    ALTER TABLE session ALTER COLUMN created_at SET DEFAULT clock_timestamp();
    CREATE UNIQUE INDEX session_public_id ON session (public_id);

    CREATE TABLE consent_record (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      purpose text NOT NULL CHECK (purpose IN ('discoverable','presence')),
      version text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
      granted boolean NOT NULL,
      source text NOT NULL CHECK (source IN ('signup','settings','profile','system')),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX consent_record_by_account ON consent_record (account_id, purpose, id DESC);
    CREATE FUNCTION talkbyte_consent_immutable() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF TG_OP = 'DELETE' AND (current_setting('talkbyte.erasing', true) = 'on'
          OR NOT EXISTS (SELECT 1 FROM account WHERE id = OLD.account_id)) THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'consent_record é imutável';
    END;
    $guard$;
    CREATE TRIGGER consent_record_immutable BEFORE UPDATE OR DELETE ON consent_record
      FOR EACH ROW EXECUTE FUNCTION talkbyte_consent_immutable();

    CREATE TABLE privacy_request (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      protocol text NOT NULL UNIQUE CHECK (protocol ~ '^LGPD-[0-9]{4}-[A-Z0-9]{8}$'),
      account_id uuid REFERENCES account(id) ON DELETE CASCADE,
      channel text NOT NULL CHECK (channel IN ('account','public')),
      kind text NOT NULL CHECK (kind IN ('confirmation','access','correction','elimination','portability','sharing_info',
        'consent_revocation','objection','automated_review')),
      scope text NOT NULL DEFAULT 'account' CHECK (scope IN ('account','workspace')),
      workspace_id uuid REFERENCES workspace(id) ON DELETE SET NULL,
      status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','in_review','answered','rejected','forwarded','withdrawn')),
      detail text CHECK (detail IS NULL OR char_length(detail) <= 1500),
      contact text CHECK (contact IS NULL OR char_length(contact) <= 254),
      tracking_hash text CHECK (tracking_hash IS NULL OR tracking_hash ~ '^[0-9a-f]{64}$'),
      response text CHECK (response IS NULL OR char_length(response) BETWEEN 1 AND 4000),
      responded_at timestamptz,
      responded_by uuid REFERENCES account(id),
      assigned_to uuid REFERENCES account(id),
      escalated_at timestamptz,
      received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      due_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '15 days',
      closed_at timestamptz,
      CHECK ((channel = 'account' AND account_id IS NOT NULL AND tracking_hash IS NULL)
        OR (channel = 'public' AND account_id IS NULL AND tracking_hash IS NOT NULL)),
      CHECK (scope = 'account' OR channel = 'account')
    );
    CREATE INDEX privacy_request_by_account ON privacy_request (account_id, received_at DESC) WHERE account_id IS NOT NULL;
    CREATE INDEX privacy_request_open ON privacy_request (due_at) WHERE closed_at IS NULL;
    CREATE INDEX privacy_request_by_workspace ON privacy_request (workspace_id, received_at DESC) WHERE workspace_id IS NOT NULL;

    -- Trilha de auditoria: só ator, ação, situação e hora. Nunca o texto do pedido nem da resposta.
    CREATE TABLE privacy_request_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      request_id uuid NOT NULL REFERENCES privacy_request(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES account(id),
      actor_role text NOT NULL CHECK (actor_role IN ('holder','public','officer','controller','system')),
      action text NOT NULL CHECK (action IN ('opened','status','assigned','answered','escalated','withdrawn')),
      status text CHECK (status IS NULL OR status IN ('received','in_review','answered','rejected','forwarded','withdrawn')),
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX privacy_request_event_by_request ON privacy_request_event (request_id, id);

    CREATE TABLE legal_document (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL CHECK (kind IN ('privacy_policy','terms_of_service','acceptable_use','cookies','remote_control_terms','retention_policy')),
      version text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
      title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200000),
      state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','in_review','approved','superseded')),
      approval_ref text CHECK (approval_ref IS NULL OR char_length(approval_ref) BETWEEN 1 AND 200),
      effective_from timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE (kind, version),
      CHECK (state NOT IN ('approved','superseded') OR (approval_ref IS NOT NULL AND effective_from IS NOT NULL))
    );
    CREATE TABLE legal_acceptance (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      document_id uuid NOT NULL REFERENCES legal_document(id),
      source text NOT NULL CHECK (source IN ('signup','settings')),
      accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE (account_id, document_id)
    );
  `
} as const;
