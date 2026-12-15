// E · Denúncia de perfil de dev. Aditivo: uma tabela nova, nenhuma linha criada, nenhuma tabela de workspace,
// comunidade ou RSS tocada. Guarda uma cópia do título e da bio vistos na denúncia para a moderação decidir
// mesmo que a pessoa edite depois (a cópia some quando a conta é excluída).
export const profileReportMigration = {
  version: 1034,
  sql: `
    CREATE TABLE profile_report (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      target_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'other')),
      headline_seen text NOT NULL DEFAULT '' CHECK (length(headline_seen) <= 60),
      bio_seen text NOT NULL DEFAULT '' CHECK (length(bio_seen) <= 280),
      created_at timestamptz NOT NULL DEFAULT now(),
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'actioned', 'dismissed')),
      handled_by uuid REFERENCES account(id) ON DELETE SET NULL,
      decision text CHECK (decision IN ('dismiss', 'clear', 'suspend')),
      decided_at timestamptz,
      CHECK (reporter_id <> target_id),
      CHECK ((state = 'open') = (decided_at IS NULL))
    );
    CREATE UNIQUE INDEX profile_report_open ON profile_report(reporter_id, target_id) WHERE state = 'open';
    CREATE INDEX profile_report_queue ON profile_report(state, created_at, id);
    CREATE INDEX profile_report_by_target ON profile_report(target_id)
  `
} as const;
