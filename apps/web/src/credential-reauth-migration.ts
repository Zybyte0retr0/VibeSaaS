import { loginAlertKind } from './login-limit-migration.ts';
import { securityAlertKinds } from './security-alert-migration.ts';
import { stepupPurposes } from './stepup-migration.ts';

// Reautenticação em ações que entregam acesso. Aditiva: só amplia duas listas fechadas, sem tocar em linhas existentes.
// account_stepup_grant: finalidades próprias para desativar a 2FA, parear um Bridge e conceder o papel de administrador (a de um não serve ao outro).
// security_alert: avisos para pareamento, convite de administrador e promoção a administrador.
// talkbyte_phone_sees (1069): a sessão de um aparelho continua restrita mesmo com o pedido vencido, até ser encerrada.
export const reauthPurposes = ['twofactor_disable', 'bridge_pair', 'admin_grant'] as const;
export const reauthAlertKinds = ['bridge_pair', 'admin_invite', 'admin_promotion'] as const;
const list = (items: readonly string[]) => items.map(item => `'${item}'`).join(',');

export const credentialReauthMigration = {
  version: 1074,
  sql: `
    ALTER TABLE account_stepup_grant DROP CONSTRAINT account_stepup_grant_purpose_check;
    ALTER TABLE account_stepup_grant ADD CONSTRAINT account_stepup_grant_purpose_check
      CHECK (purpose IN (${list([...stepupPurposes, 'emergency', ...reauthPurposes])}));
    ALTER TABLE security_alert DROP CONSTRAINT security_alert_kind_check;
    ALTER TABLE security_alert ADD CONSTRAINT security_alert_kind_check
      CHECK (kind IN (${list([...securityAlertKinds, loginAlertKind, ...reauthAlertKinds])}));
    CREATE OR REPLACE FUNCTION talkbyte_phone_sees(session_family uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT NOT EXISTS (SELECT 1 FROM device_phone_session s WHERE s.family = session_family)
        OR EXISTS (SELECT 1 FROM device_phone_session s JOIN device_link l ON l.phone_id = s.phone_id
          WHERE s.family = session_family AND l.device_id = target AND l.approved_at IS NOT NULL)
    $$
  `
} as const;
