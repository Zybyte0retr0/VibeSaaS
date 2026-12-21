// Limite de tentativas de senha por conta, no banco (LGPD-050/051; login-limit.ts). Aditiva: uma tabela nova e a lista de tipos de alerta ampliada.
// login_miss: uma linha por senha errada, com a CHAVE (SHA-256 do e-mail normalizado, existente ou não, então nada revela se a conta existe) e a hora.
//   Não guarda IP, e-mail nem senha. Janela deslizante de 15 minutos; a retenção apaga o que passou de um dia.
// security_alert: o tipo 'login_limit' entra na lista fechada (a restrição é recriada com os tipos da 1051 mais o novo).
import { securityAlertKinds } from './security-alert-migration.ts';

export const loginAlertKind = 'login_limit';
const kinds = [...securityAlertKinds, loginAlertKind].map(item => `'${item}'`).join(',');

export const loginLimitMigration = {
  version: 1060,
  sql: `
    CREATE TABLE login_miss (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX login_miss_by_key ON login_miss (key_hash, at DESC);
    CREATE INDEX login_miss_by_age ON login_miss (at);
    ALTER TABLE security_alert DROP CONSTRAINT security_alert_kind_check;
    ALTER TABLE security_alert ADD CONSTRAINT security_alert_kind_check CHECK (kind IN (${kinds}))
  `
} as const;
