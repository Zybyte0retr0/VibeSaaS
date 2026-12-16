// Incidentes por workspace e aviso ao cliente controlador (LGPD fase 5, modelo B; incidents.ts). Aditiva: uma coluna nula, uma tabela nova,
// a função de guarda recriada e a view audit_trail recriada (só o ramo de incident_event muda); nenhuma linha existente muda.
// incident.workspace_id: NULL = incidente da plataforma (responsáveis de privacidade da CEZBYTE); preenchido = incidente do próprio workspace,
//   registrado e acompanhado pelo DONO dele (controlador). Sem chave estrangeira: a guarda mínima de 5 anos sobrevive ao workspace. Imutável.
// incident_workspace: a CEZBYTE (operadora) marca que um incidente da plataforma afeta workspaces específicos. Cada linha guarda a mensagem ao
//   dono (sem dados pessoais), o prazo de ciência de referência (PENDENTE_DE_VALIDACAO) e a ciência registrada pelo dono. Só INSERT, e UPDATE
//   apenas para registrar a ciência uma única vez. DELETE sempre recusado.
export const incidentScopeMigration = {
  version: 1044,
  sql: `
    ALTER TABLE incident ADD COLUMN workspace_id uuid;
    CREATE INDEX incident_by_workspace ON incident (workspace_id, opened_at DESC) WHERE workspace_id IS NOT NULL;
    CREATE INDEX incident_platform_recent ON incident (opened_at DESC) WHERE workspace_id IS NULL;
    CREATE OR REPLACE FUNCTION talkbyte_incident_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'incident não pode ser apagado (guarda mínima de 5 anos)'; END IF;
      IF OLD.status = 'closed' THEN RAISE EXCEPTION 'incidente encerrado é imutável'; END IF;
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.code IS DISTINCT FROM OLD.code OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
          OR NEW.opened_by IS DISTINCT FROM OLD.opened_by OR NEW.detected_at IS DISTINCT FROM OLD.detected_at
          OR NEW.anpd_due_at IS DISTINCT FROM OLD.anpd_due_at OR NEW.holders_due_at IS DISTINCT FROM OLD.holders_due_at
          OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
        RAISE EXCEPTION 'identificação, abertura, escopo e prazos do incidente são imutáveis';
      END IF;
      RETURN NEW;
    END;
    $guard$;

    CREATE TABLE incident_workspace (
      incident_id uuid NOT NULL REFERENCES incident(id),
      workspace_id uuid NOT NULL,
      flagged_by uuid NOT NULL,
      flagged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      message text NOT NULL CHECK (char_length(message) BETWEEN 10 AND 1500),
      ack_due_at timestamptz NOT NULL,
      acknowledged_at timestamptz,
      acknowledged_by uuid,
      PRIMARY KEY (incident_id, workspace_id),
      CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL))
    );
    CREATE INDEX incident_workspace_by_workspace ON incident_workspace (workspace_id, flagged_at DESC);
    CREATE FUNCTION talkbyte_incident_workspace_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'incident_workspace não pode ser apagado'; END IF;
      IF OLD.acknowledged_at IS NOT NULL THEN RAISE EXCEPTION 'a ciência já foi registrada'; END IF;
      IF NEW.incident_id IS DISTINCT FROM OLD.incident_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
          OR NEW.flagged_by IS DISTINCT FROM OLD.flagged_by OR NEW.flagged_at IS DISTINCT FROM OLD.flagged_at
          OR NEW.message IS DISTINCT FROM OLD.message OR NEW.ack_due_at IS DISTINCT FROM OLD.ack_due_at THEN
        RAISE EXCEPTION 'só a ciência pode ser registrada';
      END IF;
      RETURN NEW;
    END;
    $guard$;
    CREATE TRIGGER incident_workspace_guard BEFORE UPDATE OR DELETE ON incident_workspace FOR EACH ROW EXECUTE FUNCTION talkbyte_incident_workspace_guard();

    CREATE OR REPLACE VIEW audit_trail AS
      SELECT 'audit_event'::text AS source, id::text AS source_id, at, correlation_id, actor_id, action, target_kind, target_ref, result, ip_prefix,
        workspace_id
        FROM audit_event
      UNION ALL
      SELECT 'privacy_request_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'privacy.' || e.action, 'privacy_request', r.protocol, 'ok', NULL::text,
        r.workspace_id
        FROM privacy_request_event e JOIN privacy_request r ON r.id = e.request_id
      UNION ALL
      SELECT 'community_action', id::text, created_at, NULL::uuid, actor_id, 'community.' || action, 'community', community_id::text, 'ok', NULL::text, NULL::uuid
        FROM community_action
      UNION ALL
      SELECT 'post_action', id::text, created_at, NULL::uuid, actor_id, 'moderation.' || action, CASE WHEN post_id IS NULL THEN 'account' ELSE 'post' END,
        COALESCE(post_id::text, target_id::text), 'ok', NULL::text, NULL::uuid
        FROM post_action
      UNION ALL
      SELECT 'incident_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'incident.' || e.action, 'incident', i.code, 'ok', NULL::text, i.workspace_id
        FROM incident_event e JOIN incident i ON i.id = e.incident_id
      UNION ALL
      SELECT 'deletion_ledger', id::text, recorded_at, NULL::uuid, NULL::uuid, 'erasure.account', 'account', ref, 'ok', NULL::text, NULL::uuid
        FROM deletion_ledger WHERE kind = 'account'
  `
} as const;
