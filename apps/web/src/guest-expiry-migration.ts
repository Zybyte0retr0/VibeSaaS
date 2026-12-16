// Convidados com validade (LGPD fase 5; guest-expiry.ts). Aditiva: duas colunas nulas e um índice parcial; nenhuma linha existente muda,
// então todo convidado atual continua sem prazo. membership.expires_at só vale para o papel convidado: o agendador de retenção remove o
// acesso vencido e registra a remoção na trilha (audit_event, member.expire). invitation.guest_days = validade, em dias, que o convidado
// recebe ao aceitar (1 a 365); sem valor, o convite cria um convidado sem prazo, como antes.
export const guestExpiryMigration = {
  version: 1045,
  sql: `
    ALTER TABLE membership ADD COLUMN expires_at timestamptz;
    CREATE INDEX membership_guest_expiry ON membership (expires_at) WHERE expires_at IS NOT NULL;
    ALTER TABLE invitation ADD COLUMN guest_days integer CHECK (guest_days IS NULL OR guest_days BETWEEN 1 AND 365)
  `
} as const;
