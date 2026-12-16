// Revogação emergencial (LGPD seção 13; emergency.ts). Aditiva: só amplia a lista fechada de ações da linha do tempo do incidente com
// 'revocation' (quem revogou, o alcance e quantas sessões, dispositivos lembrados, dispositivos do Bridge e passkeys saíram; sem dados pessoais).
// Nenhuma linha existente muda. A trilha de auditoria registra o mesmo ato em audit_event (emergency.revoke).
import { incidentEventActions } from './incident-migration.ts';

export const incidentEventActionsV2 = [...incidentEventActions, 'revocation'] as const;
const list = incidentEventActionsV2.map(item => `'${item}'`).join(',');

export const emergencyMigration = {
  version: 1049,
  sql: `
    ALTER TABLE incident_event DROP CONSTRAINT incident_event_action_check;
    ALTER TABLE incident_event ADD CONSTRAINT incident_event_action_check CHECK (action IN (${list}))
  `
} as const;
