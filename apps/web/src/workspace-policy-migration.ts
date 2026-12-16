// Painel do controlador do workspace (LGPD, seção 9; workspace-policy.ts). Aditiva: uma tabela nova, uma coluna nula e a view da trilha
// recriada com uma coluna a mais no fim; nenhuma linha existente muda e nenhum workspace ganha política sozinho.
// workspace_policy: uma linha por workspace que escolheu alguma política (sem linha = padrão: manter mensagens para sempre e 2FA opcional).
//   message_retention_days: apagar mensagens de canal e respostas de thread com mais de N dias (30 a 3650). Mensagens diretas ficam FORA:
//   são privadas entre os dois participantes e o dono do workspace não decide sobre elas. retention_effective_at = quando a regra passa a
//   valer (7 dias depois do aviso, sempre que ela fica mais rígida), para os membros serem avisados antes de qualquer exclusão.
//   require_two_factor: membros e administradores sem 2FA ativa não acessam o workspace até ativar; o dono é sempre isento (não se tranca fora).
// audit_event.workspace_id: o workspace a que o evento pertence (sem chave estrangeira: a trilha sobrevive ao workspace). A view audit_trail
//   expõe a coluna e passa a trazer, por workspace, os eventos do próprio audit_event e das solicitações do titular ligadas ao workspace.
export const workspacePolicyMigration = {
  version: 1043,
  sql: `
    CREATE TABLE workspace_policy (
      workspace_id uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
      message_retention_days integer CHECK (message_retention_days IS NULL OR message_retention_days BETWEEN 30 AND 3650),
      retention_announced_at timestamptz,
      retention_effective_at timestamptz,
      require_two_factor boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_by uuid REFERENCES account(id) ON DELETE SET NULL,
      CHECK ((message_retention_days IS NULL) = (retention_effective_at IS NULL))
    );

    ALTER TABLE audit_event ADD COLUMN workspace_id uuid;
    CREATE INDEX audit_event_by_workspace ON audit_event (workspace_id, at DESC, id DESC) WHERE workspace_id IS NOT NULL;

    CREATE OR REPLACE VIEW audit_trail AS
      SELECT 'audit_event'::text AS source, id::text AS source_id, at, correlation_id, actor_id, action, target_kind, target_ref, result, ip_prefix,
        workspace_id
        FROM audit_event
      UNION ALL
      SELECT 'privacy_request_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'privacy.' || e.action, 'privacy_request', r.protocol, 'ok', NULL::text,
        r.workspace_id
        FROM privacy_request_event e JOIN privacy_request r ON r.id = e.request_id
      UNION ALL
      SELECT 'community_action', id::text, created_at, NULL::uuid, actor_id, 'community.' || action, 'community', community_id::text, 'ok', NULL::text, NULL::uuid
        FROM community_action
      UNION ALL
      SELECT 'post_action', id::text, created_at, NULL::uuid, actor_id, 'moderation.' || action, CASE WHEN post_id IS NULL THEN 'account' ELSE 'post' END,
        COALESCE(post_id::text, target_id::text), 'ok', NULL::text, NULL::uuid
        FROM post_action
      UNION ALL
      SELECT 'incident_event', e.id::text, e.at, NULL::uuid, e.actor_id, 'incident.' || e.action, 'incident', i.code, 'ok', NULL::text, NULL::uuid
        FROM incident_event e JOIN incident i ON i.id = e.incident_id
      UNION ALL
      SELECT 'deletion_ledger', id::text, recorded_at, NULL::uuid, NULL::uuid, 'erasure.account', 'account', ref, 'ok', NULL::text, NULL::uuid
        FROM deletion_ledger WHERE kind = 'account'
  `
} as const;
