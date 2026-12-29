// Trilha de auditoria operacional (LGPD, seção 12; audit.ts). Aditiva: uma tabela e uma view novas, nenhuma linha existente muda.
// audit_event guarda só QUEM (conta), O QUE (ação de um conjunto fechado), SOBRE O QUÊ (tipo e identificador), RESULTADO, QUANDO, o id de
// correlação da requisição e o prefixo do IP (IPv4 /24, IPv6 /48, já truncado no servidor conforme TALKBYTE_TRUSTED_PROXIES). A tabela NÃO tem
// coluna de texto livre: conteúdo de mensagem, prompt, senha, token e e-mail não cabem nela. É só INSERT; o único DELETE aceito é o da
// retenção opcional (talkbyte.audit_retention = on, definido só dentro da transação do job; desligada por padrão, PENDENTE_DE_VALIDACAO).
// audit_trail unifica por view o que já existia, sem duplicar: privacy_request_event, community_action, post_action (decisões de moderação),
// incident_event e a baixa de contas do deletion_ledger. Nenhuma coluna de texto livre (detail) é projetada.
export const auditActions = [
  'login.success', 'login.failure', 'login.code_failure', 'login.code_limited', 'password.change', 'password.change_failure',
  'twofactor.enable', 'twofactor.disable', 'trusted_device.add', 'trusted_device.remove', 'session.revoke_others', 'session.revoke',
  'account.deletion_request', 'account.deletion_cancel', 'data.export', 'data.export_failure', 'device.pair', 'device.revoke', 'device_link.redeem', 'device_link.approve', 'device_link.deny', 'device_link.revoke',
  'device.approval', 'audit.view', 'incident.view',
  // Painel do controlador e administração do workspace (migração 1043): só quem, o quê e sobre quê; nunca conteúdo nem papel de convite em texto livre.
  'invite.create', 'invite.accept', 'invite.revoke', 'member.role_administrator', 'member.role_member', 'member.role_guest', 'member.remove',
  'member.leave', 'channel.create', 'workspace.retention', 'workspace.twofactor_policy', 'workspace.export', 'workspace.export_failure',
  'workspace.trail_view', 'member.expire', 'member.guest_expiry', 'age.declare', 'incident.workspace_ack',
  // Passkeys, verificação da cadeia da trilha e revogação emergencial (migrações 1047 a 1049).
  'passkey.register', 'passkey.remove', 'passkey.login', 'passkey.login_failure', 'passkey.clone_suspected', 'audit.verify', 'emergency.revoke', 'emergency.revoke_failure',
  // Rotação do token, alertas da conta e passkey nas ações sensíveis (fase 7; sem migração própria: a coluna action só confere o formato).
  'session.reuse_detected', 'alert.seen', 'alert.not_me', 'stepup.passkey', 'stepup.passkey_failure',
  // Fase 8: limite de senhas por conta e painel de integrações (sem migração: a coluna action só confere o formato).
  'login.limit', 'integration.permission', 'integration.pause', 'integration.resume', 'workspace.ai_policy',
  // Mensagens fixadas no canal (migração 1056): só quem, o quê e sobre qual mensagem.
  'message.pin', 'message.unpin',
  // Credenciais (migração 1077; a coluna action só confere o formato): códigos novos e rotação do token do Bridge.
  'twofactor.recovery', 'device.rotate', 'device.reuse_detected',
  // Recuperação de conta (migração 1079). O motivo do código do responsável é uma lista fechada e vai no nome da ação.
  'recovery.key_create', 'recovery.key_request', 'recovery.cancel', 'recovery.used', 'recovery.failure', 'recovery.operator_used',
  'recovery_operator.forgot_password', 'recovery_operator.unknown_twofactor', 'recovery_operator.lost_device', 'recovery_operator.other',
  // Restauração de um backup local (restore.ts): só o fato, sem nome de arquivo nem conteúdo.
  'backup.restore'
] as const;

export const auditMigration = {
  version: 1042,
  sql: `
    CREATE TABLE audit_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT clock_timestamp(),
      correlation_id uuid,
      actor_id uuid,
      action text NOT NULL CHECK (action ~ '^[a-z_]{2,30}[.][a-z_]{2,30}$'),
      target_kind text CHECK (target_kind IS NULL OR target_kind ~ '^[a-z_]{2,30}$'),
      target_ref text CHECK (target_ref IS NULL OR target_ref ~ '^[0-9a-zA-Z-]{1,64}$'),
      result text NOT NULL CHECK (result IN ('ok','denied','failed')),
      ip_prefix text CHECK (ip_prefix IS NULL OR ip_prefix ~ '^[0-9a-f.:]{3,40}/(24|48)$')
    );
    CREATE INDEX audit_event_recent ON audit_event (at DESC, id DESC);
    CREATE INDEX audit_event_by_actor ON audit_event (actor_id, at DESC) WHERE actor_id IS NOT NULL;
    CREATE INDEX audit_event_by_correlation ON audit_event (correlation_id) WHERE correlation_id IS NOT NULL;
    CREATE FUNCTION talkbyte_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      IF TG_OP = 'DELETE' AND current_setting('talkbyte.audit_retention', true) = 'on' THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'audit_event é imutável';
    END;
    $guard$;
    CREATE TRIGGER audit_event_immutable BEFORE UPDATE OR DELETE ON audit_event FOR EACH ROW EXECUTE FUNCTION talkbyte_audit_immutable();

    CREATE VIEW audit_trail AS
      SELECT 'audit_event'::text AS source, id::text AS source_id, at, correlation_id, actor_id, action, target_kind, target_ref, result, ip_prefix
        FROM audit_event
      UNION ALL
      SELECT 'privacy_request_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'privacy.' || e.action, 'privacy_request', r.protocol, 'ok', NULL::text
        FROM privacy_request_event e JOIN privacy_request r ON r.id = e.request_id
      UNION ALL
      SELECT 'community_action', id::text, created_at, NULL::uuid, actor_id, 'community.' || action, 'community', community_id::text, 'ok', NULL::text
        FROM community_action
      UNION ALL
      SELECT 'post_action', id::text, created_at, NULL::uuid, actor_id, 'moderation.' || action, CASE WHEN post_id IS NULL THEN 'account' ELSE 'post' END,
        COALESCE(post_id::text, target_id::text), 'ok', NULL::text
        FROM post_action
      UNION ALL
      SELECT 'incident_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'incident.' || e.action, 'incident', i.code, 'ok', NULL::text
        FROM incident_event e JOIN incident i ON i.id = e.incident_id
      UNION ALL
      SELECT 'deletion_ledger', id::text, recorded_at, NULL::uuid, NULL::uuid, 'erasure.account', 'account', ref, 'ok', NULL::text
        FROM deletion_ledger WHERE kind = 'account'
  `
} as const;
