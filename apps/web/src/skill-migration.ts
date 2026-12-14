// F · Repertório de skills. Aditivo e isolado: não toca em workspaces, comunidades, Feed nem RSS.
// Nada aqui executa ou instala uma skill; as tabelas só guardam texto e hashes.
// Diferenças do plano: sem skill_share (workspace/comunidade ficariam acoplados); o compartilhamento é a
// visibilidade (private, link, public). O nome da skill é o slug, igual ao `name` do SKILL.md.
export const skillLicenses = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'MPL-2.0', 'CC-BY-4.0', 'CC0-1.0',
  'Unlicense', 'GPL-3.0-only', 'LGPL-3.0-only', 'AGPL-3.0-only'] as const;
export const skillTargets = ['claude', 'codex'] as const;
export const skillVisibilities = ['private', 'link', 'public'] as const;
const list = (values: readonly string[]) => values.map(value => `'${value}'`).join(',');

export const skillMigration = {
  version: 1019,
  sql: `
    CREATE TABLE skill (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]{1,64}$'),
      description text NOT NULL CHECK (length(description) BETWEEN 1 AND 1024),
      license text NOT NULL CHECK (license IN (${list(skillLicenses)})),
      targets text[] NOT NULL CHECK (cardinality(targets) BETWEEN 1 AND 2 AND targets <@ ARRAY[${list(skillTargets)}]::text[]),
      visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN (${list(skillVisibilities)})),
      latest_version integer NOT NULL DEFAULT 1 CHECK (latest_version >= 1),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      removed_at timestamptz,
      removed_by uuid REFERENCES account(id) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX skill_owner_slug ON skill(owner_id, slug) WHERE removed_at IS NULL;
    CREATE INDEX skill_catalog ON skill(updated_at DESC, id DESC) WHERE removed_at IS NULL AND visibility = 'public';
    CREATE INDEX skill_by_owner ON skill(owner_id, updated_at DESC, id DESC);

    CREATE TABLE skill_version (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      skill_id uuid NOT NULL REFERENCES skill(id) ON DELETE CASCADE,
      version integer NOT NULL CHECK (version >= 1),
      author_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      description text NOT NULL CHECK (length(description) BETWEEN 1 AND 1024),
      license text NOT NULL CHECK (license IN (${list(skillLicenses)})),
      targets text[] NOT NULL CHECK (cardinality(targets) BETWEEN 1 AND 2 AND targets <@ ARRAY[${list(skillTargets)}]::text[]),
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      total_bytes integer NOT NULL CHECK (total_bytes BETWEEN 1 AND 262144),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE (skill_id, version)
    );
    CREATE INDEX skill_version_rate ON skill_version(author_id, created_at);

    CREATE TABLE skill_file (
      version_id uuid NOT NULL REFERENCES skill_version(id) ON DELETE CASCADE,
      path text NOT NULL CHECK (length(path) BETWEEN 1 AND 120),
      content text NOT NULL,
      size integer NOT NULL CHECK (size BETWEEN 0 AND 65536),
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      PRIMARY KEY (version_id, path)
    );
    CREATE UNIQUE INDEX skill_file_case ON skill_file(version_id, lower(path));

    -- Versões e arquivos são imutáveis: nenhuma atualização, nem pelo próprio servidor.
    CREATE FUNCTION skill_immutable() RETURNS trigger LANGUAGE plpgsql AS $immutable$
    BEGIN
      RAISE EXCEPTION 'Versões de skill são imutáveis.' USING ERRCODE = '23000';
    END;
    $immutable$;
    CREATE TRIGGER skill_version_immutable BEFORE UPDATE ON skill_version FOR EACH ROW EXECUTE FUNCTION skill_immutable();
    CREATE TRIGGER skill_file_immutable BEFORE UPDATE ON skill_file FOR EACH ROW EXECUTE FUNCTION skill_immutable();

    CREATE TABLE skill_report (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      skill_id uuid NOT NULL REFERENCES skill(id) ON DELETE CASCADE,
      reporter_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      target_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'harassment', 'illegal', 'other')),
      created_at timestamptz NOT NULL DEFAULT now(),
      state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'actioned', 'dismissed')),
      handled_by uuid REFERENCES account(id) ON DELETE SET NULL,
      decided_at timestamptz,
      CHECK (reporter_id <> target_id),
      CHECK ((state = 'open') = (decided_at IS NULL))
    );
    CREATE UNIQUE INDEX skill_report_open ON skill_report(reporter_id, skill_id) WHERE state = 'open';
    CREATE INDEX skill_report_queue ON skill_report(state, created_at, id);
  `
} as const;
