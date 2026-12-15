// E · Aviso à pessoa denunciada e recurso (perfil de dev). Aditivo: uma tabela nova, nenhuma linha criada.
// Um aviso por decisão que mexeu no perfil (limpar ou limpar e suspender). Não guarda quem denunciou. Guarda uma cópia do
// texto removido (dado pessoal da própria pessoa, apagado junto com a conta) para o recurso poder restaurá-lo.
export const profileNoticeMigration = {
  version: 1035,
  sql: `
    CREATE TABLE profile_notice (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      decision text NOT NULL CHECK (decision IN ('clear', 'suspend')),
      reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'other')),
      suspended_until timestamptz,
      headline_before text NOT NULL DEFAULT '' CHECK (length(headline_before) <= 60),
      bio_before text NOT NULL DEFAULT '' CHECK (length(bio_before) <= 280),
      languages_before text[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      appeal_state text NOT NULL DEFAULT 'none' CHECK (appeal_state IN ('none', 'open', 'upheld', 'accepted')),
      appeal_text text NOT NULL DEFAULT '' CHECK (length(appeal_text) <= 500),
      appealed_at timestamptz,
      appeal_handled_by uuid REFERENCES account(id) ON DELETE SET NULL,
      appeal_decided_at timestamptz,
      CHECK ((appeal_state = 'none') = (appealed_at IS NULL)),
      CHECK ((appeal_state IN ('upheld', 'accepted')) = (appeal_decided_at IS NOT NULL))
    );
    CREATE INDEX profile_notice_by_target ON profile_notice(target_id, created_at DESC);
    CREATE INDEX profile_notice_open_appeal ON profile_notice(appealed_at, id) WHERE appeal_state = 'open'
  `
} as const;
