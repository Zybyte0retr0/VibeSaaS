// Passkeys (WebAuthn, LGPD seção 3; passkeys.ts e webauthn.ts). Aditiva: duas tabelas novas, nenhuma linha existente muda.
// account_passkey guarda só o que é PÚBLICO: identificador da credencial, chave pública (SPKI DER em base64url) e o contador de assinaturas.
//   A chave privada nunca sai do autenticador. Nenhum dado biométrico existe no servidor. O rótulo é "Navegador em Sistema" (ou o que a
//   pessoa digitar, até 60 caracteres). Máximo de 10 por conta (passkeys.ts). Excluir a conta apaga as linhas (cascata e account-data.ts).
// account_passkey_challenge guarda o hash SHA-256 do desafio (32 bytes aleatórios), a finalidade, a conta ou sessão a que está ligado e a
//   validade de 5 minutos. Uso único: a linha é apagada ao ser consumida (DELETE ... RETURNING), com sucesso ou não.
export const passkeyMigration = {
  version: 1047,
  sql: `
    CREATE TABLE account_passkey (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      credential_id text NOT NULL UNIQUE CHECK (char_length(credential_id) BETWEEN 22 AND 1400 AND credential_id ~ '^[A-Za-z0-9_-]+$'),
      public_key text NOT NULL CHECK (char_length(public_key) BETWEEN 50 AND 1000 AND public_key ~ '^[A-Za-z0-9_-]+$'),
      alg smallint NOT NULL CHECK (alg IN (-7, -257)),
      sign_count bigint NOT NULL DEFAULT 0 CHECK (sign_count BETWEEN 0 AND 4294967295),
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
      backed_up boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_used_at timestamptz
    );
    CREATE INDEX account_passkey_account ON account_passkey (account_id, created_at, id);
    CREATE TABLE account_passkey_challenge (
      token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      purpose text NOT NULL CHECK (purpose IN ('register','login','second')),
      account_id uuid REFERENCES account(id) ON DELETE CASCADE,
      session_hash text CHECK (session_hash IS NULL OR session_hash ~ '^[0-9a-f]{64}$'),
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX account_passkey_challenge_expiry ON account_passkey_challenge (expires_at);
    CREATE INDEX account_passkey_challenge_account ON account_passkey_challenge (account_id) WHERE account_id IS NOT NULL
  `
} as const;
