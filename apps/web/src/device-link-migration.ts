// A2 · Ligar o celular ao computador. O vínculo NÃO dá permissão nova: o celular entra com a senha da mesma conta, e a sessão ligada passa a
// ver só os computadores aprovados. device_phone é o aparelho (cookie próprio, só o hash), device_phone_session as famílias de sessão dele
// (a rotação preserva a família; um login novo com o mesmo cookie acrescenta outra) e device_link o par aparelho × computador, que só vale
// com o "Permitir" da sessão que gerou o código. Revogar apaga as linhas e encerra as sessões; não há estado "revogado" guardado.
export const deviceLinkMigration = {
  version: 1069,
  sql: `
    CREATE TABLE device_phone (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      phone_hash text NOT NULL CHECK (phone_hash ~ '^[0-9a-f]{64}$'),
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE (owner_id, phone_hash)
    );
    CREATE TABLE device_phone_session (
      family uuid PRIMARY KEY,
      phone_id uuid NOT NULL REFERENCES device_phone(id) ON DELETE CASCADE
    );
    CREATE INDEX device_phone_session_phone ON device_phone_session(phone_id);
    CREATE TABLE device_link (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      phone_id uuid NOT NULL REFERENCES device_phone(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      issuer_family uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      approved_at timestamptz,
      UNIQUE (phone_id, device_id)
    );
    CREATE INDEX device_link_device ON device_link(device_id);
    CREATE TABLE device_link_code (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      device_id uuid NOT NULL REFERENCES device(id) ON DELETE CASCADE,
      issuer_family uuid NOT NULL,
      code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
      expires_at timestamptz NOT NULL,
      misses integer NOT NULL DEFAULT 0,
      UNIQUE (owner_id, device_id)
    );
    ALTER TABLE agent_job ADD COLUMN phone_id uuid REFERENCES device_phone(id) ON DELETE SET NULL;
    CREATE INDEX agent_job_phone ON agent_job(phone_id) WHERE phone_id IS NOT NULL;
    -- Sessão sem aparelho ligado (ou com pedido vencido) não tem restrição; a de um aparelho ligado só vê computadores aprovados.
    CREATE FUNCTION talkbyte_phone_sees(session_family uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT NOT EXISTS (SELECT 1 FROM device_phone_session s JOIN device_link l ON l.phone_id = s.phone_id
          WHERE s.family = session_family AND (l.approved_at IS NOT NULL OR l.expires_at > clock_timestamp()))
        OR EXISTS (SELECT 1 FROM device_phone_session s JOIN device_link l ON l.phone_id = s.phone_id
          WHERE s.family = session_family AND l.device_id = target AND l.approved_at IS NOT NULL)
    $$
  `
} as const;
