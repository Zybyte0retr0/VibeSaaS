// Passkey nas ações sensíveis (LGPD seção 3; stepup.ts). Aditiva: libera a finalidade 'stepup' nos desafios de passkey e cria a concessão.
// account_stepup_grant: depois de uma passkey com verificação do usuário aceita para uma finalidade (exportar, excluir, trocar a senha), a
//   concessão vale 5 minutos e uma única vez para a MESMA sessão (família do token, que sobrevive à rotação) e a mesma finalidade. Guarda só
//   conta, família, finalidade e validade; nenhum dado da passkey.
export const stepupPurposes = ['export', 'deletion', 'password'] as const;
const purposes = stepupPurposes.map(item => `'${item}'`).join(',');

export const stepupMigration = {
  version: 1052,
  sql: `
    ALTER TABLE account_passkey_challenge DROP CONSTRAINT account_passkey_challenge_purpose_check;
    ALTER TABLE account_passkey_challenge ADD CONSTRAINT account_passkey_challenge_purpose_check
      CHECK (purpose IN ('register','login','second','stepup'));
    CREATE TABLE account_stepup_grant (
      account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      family uuid NOT NULL,
      purpose text NOT NULL CHECK (purpose IN (${purposes})),
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (family, purpose)
    );
    CREATE INDEX account_stepup_grant_expiry ON account_stepup_grant (expires_at);
    CREATE INDEX account_stepup_grant_account ON account_stepup_grant (account_id)
  `
} as const;
