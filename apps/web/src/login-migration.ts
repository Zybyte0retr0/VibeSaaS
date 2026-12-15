// Verificação em duas etapas NO LOGIN (login.ts). Aditiva: duas tabelas novas, nenhuma linha existente muda.
// account_login_challenge: desafio pendente depois da senha correta. Só o hash SHA-256 do token (cookie HttpOnly) é guardado;
//   vale 5 minutos, é de uso único e morre após 5 códigos errados.
// account_trusted_device: "lembrar este dispositivo por 30 dias". Só o hash do token de 32 bytes aleatórios; o rótulo é
//   "Navegador em Sistema" resumido do User-Agent (sem IP nem versão). Máximo de 20 por conta (login.ts apaga o mais antigo).
export const loginMigration = {
  version: 1038,
  sql: `
    CREATE TABLE account_login_challenge (
      token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
    );
    CREATE INDEX account_login_challenge_account ON account_login_challenge (account_id);
    CREATE INDEX account_login_challenge_expiry ON account_login_challenge (expires_at);
    CREATE TABLE account_trusted_device (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX account_trusted_device_account ON account_trusted_device (account_id, created_at, id)
  `
} as const;
