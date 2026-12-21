import { stepupPurposes } from './stepup-migration.ts';

// Como a sessão foi aberta (acesso privilegiado, privileged.ts). Aditiva: uma coluna nula em session e a finalidade 'emergency' na concessão.
// session.auth_method: 'password' (só senha, conta sem 2FA), 'trusted' (senha mais dispositivo lembrado: o código foi dispensado),
//   'totp' (senha mais código do aplicativo ou de recuperação) e 'passkey' (login com passkey ou senha mais passkey no segundo passo).
//   Nulo nas sessões anteriores à migração: valem como fator fraco e vencem em até 24 h. Só 'totp' e 'passkey' abrem acesso privilegiado.
//   A rotação do token copia o valor para a linha sucessora. Nenhum dado pessoal: é só um rótulo da forma de entrada.
// account_stepup_grant ganha a finalidade 'emergency' (revogação emergencial com passkey no lugar do código do aplicativo).
const purposes = [...stepupPurposes, 'emergency'].map(item => `'${item}'`).join(',');

export const sessionStrengthMigration = {
  version: 1053,
  sql: `
    ALTER TABLE session ADD COLUMN auth_method text CHECK (auth_method IS NULL OR auth_method IN ('password','trusted','totp','passkey'));
    ALTER TABLE account_stepup_grant DROP CONSTRAINT account_stepup_grant_purpose_check;
    ALTER TABLE account_stepup_grant ADD CONSTRAINT account_stepup_grant_purpose_check CHECK (purpose IN (${purposes}))
  `
} as const;
