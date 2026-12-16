// Registro de incidentes de segurança e de dados (LGPD, seção 13; incidents.ts). Aditiva: duas tabelas novas, nenhuma linha existente muda.
// incident guarda o estado atual de cada incidente (categoria, classificação, categorias de dados e CONTAGEM de titulares afetados,
//   critérios de risco, decisões de comunicar ou não com justificativa, prazos, contenção e lições). Nunca guarda dados pessoais dos titulares.
// incident_event é a linha do tempo IMUTÁVEL (só INSERT). Correções entram como novos eventos.
// Guarda mínima de 5 anos: nenhum DELETE é aceito em incident nem em incident_event (a retenção da fase 2 não toca nestas tabelas).
//   Um expurgo após o prazo exige uma migração própria, revisada pelo jurídico (PENDENTE_DE_VALIDACAO). Incidente encerrado não muda mais.
// Contas referenciadas (opened_by, actor_id) são identificadores sem chave estrangeira: a exclusão da conta não toca no registro.
export const incidentCategories = ['unauthorized_access', 'data_exposure', 'credential_compromise', 'loss_or_destruction', 'alteration',
  'availability', 'third_party', 'other'] as const;
export const incidentDataCategories = ['identity', 'contact', 'credentials', 'content', 'usage', 'workspace', 'remote_control', 'privacy_requests', 'other'] as const;
export const incidentSeverities = ['low', 'medium', 'high', 'critical'] as const;
export const incidentEventActions = ['opened', 'classified', 'impact', 'risk', 'containment', 'decision', 'communicated', 'note', 'lessons', 'closed', 'exported'] as const;

const list = (items: readonly string[]) => items.map(item => `'${item}'`).join(',');
const decision = (name: string) => `
      ${name}_decision text CHECK (${name}_decision IN ('notify','dont_notify')),
      ${name}_reason text CHECK (${name}_reason IS NULL OR char_length(${name}_reason) BETWEEN 10 AND 1500),
      ${name}_decided_at timestamptz,
      ${name}_communicated_at timestamptz,
      ${name}_reference text CHECK (${name}_reference IS NULL OR char_length(${name}_reference) BETWEEN 1 AND 80),
      ${name}_due_at timestamptz NOT NULL,
      CHECK (${name}_decision IS NOT NULL OR (${name}_reason IS NULL AND ${name}_decided_at IS NULL AND ${name}_communicated_at IS NULL)),
      CHECK (${name}_decision IS DISTINCT FROM 'dont_notify' OR (${name}_reason IS NOT NULL AND ${name}_communicated_at IS NULL)),
      CHECK (${name}_communicated_at IS NULL OR ${name}_decision = 'notify')`;

export const incidentMigration = {
  version: 1041,
  sql: `
    CREATE TABLE incident (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text NOT NULL UNIQUE CHECK (code ~ '^INC-[0-9]{4}-[A-Z0-9]{8}$'),
      title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
      summary text NOT NULL CHECK (char_length(summary) BETWEEN 10 AND 2000),
      category text NOT NULL CHECK (category IN (${list(incidentCategories)})),
      severity text NOT NULL CHECK (severity IN (${list(incidentSeverities)})),
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      detected_at timestamptz NOT NULL,
      occurred_at timestamptz,
      opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      opened_by uuid NOT NULL,
      data_categories text[] NOT NULL DEFAULT '{}' CHECK (data_categories <@ ARRAY[${list(incidentDataCategories)}]::text[]),
      holders_count integer CHECK (holders_count IS NULL OR holders_count >= 0),
      holders_basis text NOT NULL DEFAULT 'unknown' CHECK (holders_basis IN ('exact','estimate','unknown')),
      crit_sensitive boolean NOT NULL DEFAULT false,
      crit_vulnerable boolean NOT NULL DEFAULT false,
      crit_financial boolean NOT NULL DEFAULT false,
      crit_authentication boolean NOT NULL DEFAULT false,
      crit_confidentiality boolean NOT NULL DEFAULT false,
      crit_large_scale boolean NOT NULL DEFAULT false,
      risk_relevant boolean,
      risk_assessed_at timestamptz,
      risk_assessed_by uuid,
      containment text NOT NULL DEFAULT 'none' CHECK (containment IN ('none','in_progress','contained')),${decision('anpd')},${decision('holders')},
      lessons text CHECK (lessons IS NULL OR char_length(lessons) BETWEEN 10 AND 2000),
      closed_at timestamptz,
      closed_by uuid,
      CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
      CHECK (status = 'open' OR (lessons IS NOT NULL AND risk_relevant IS NOT NULL AND containment = 'contained'
        AND anpd_decision IS NOT NULL AND holders_decision IS NOT NULL
        AND (anpd_decision = 'dont_notify' OR anpd_communicated_at IS NOT NULL)
        AND (holders_decision = 'dont_notify' OR holders_communicated_at IS NOT NULL)))
    );
    CREATE INDEX incident_open ON incident (opened_at DESC) WHERE status = 'open';
    CREATE INDEX incident_recent ON incident (opened_at DESC);
    CREATE FUNCTION talkbyte_incident_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'incident não pode ser apagado (guarda mínima de 5 anos)'; END IF;
      IF OLD.status = 'closed' THEN RAISE EXCEPTION 'incidente encerrado é imutável'; END IF;
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.code IS DISTINCT FROM OLD.code OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
          OR NEW.opened_by IS DISTINCT FROM OLD.opened_by OR NEW.detected_at IS DISTINCT FROM OLD.detected_at
          OR NEW.anpd_due_at IS DISTINCT FROM OLD.anpd_due_at OR NEW.holders_due_at IS DISTINCT FROM OLD.holders_due_at THEN
        RAISE EXCEPTION 'identificação, abertura e prazos do incidente são imutáveis';
      END IF;
      RETURN NEW;
    END;
    $guard$;
    CREATE TRIGGER incident_guard BEFORE UPDATE OR DELETE ON incident FOR EACH ROW EXECUTE FUNCTION talkbyte_incident_guard();

    CREATE TABLE incident_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      incident_id uuid NOT NULL REFERENCES incident(id),
      actor_id uuid NOT NULL,
      action text NOT NULL CHECK (action IN (${list(incidentEventActions)})),
      value text CHECK (value IS NULL OR char_length(value) <= 60),
      detail text CHECK (detail IS NULL OR char_length(detail) <= 2000),
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX incident_event_by_incident ON incident_event (incident_id, id);
    CREATE FUNCTION talkbyte_incident_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      RAISE EXCEPTION 'incident_event é imutável';
    END;
    $guard$;
    CREATE TRIGGER incident_event_immutable BEFORE UPDATE OR DELETE ON incident_event FOR EACH ROW EXECUTE FUNCTION talkbyte_incident_event_immutable()
  `
} as const;
