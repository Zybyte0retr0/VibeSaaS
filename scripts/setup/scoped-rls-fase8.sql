-- Fase 8 da LGPD (LGPD-060): amplia scoped-rls.sql. Execute uma vez como dono, DEPOIS de scoped-rls.sql (que cria o papel talkbyte_chat)
-- e com as migrações 1056, 1061 e 1062 já aplicadas (o servidor as aplica ao abrir o banco). Quem já instalou scoped-rls.sql roda só este arquivo.
--   1. talkbyte_chat passa a editar e apagar (UPDATE de texto e marcas de tempo) as PRÓPRIAS mensagens de canal, respostas de thread e
--      mensagens diretas, e a apagar as menções delas. Não ganha escrita em deletion_ledger nem nas tabelas de reação: os gatilhos dessas
--      tabelas rodam como o dono da função (migração 1062).
--   2. talkbyte_integration (novo) lê e escreve as permissões de dispositivos e a política de IA do workspace só da conta dona.
-- Com TALKBYTE_SCOPED_RLS=1 a partida falha se o papel ou a RLS dessas tabelas faltar. Sem a opção nada disto é usado.
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
DO $$
BEGIN
  IF to_regrole('talkbyte_chat') IS NULL OR to_regclass('public.device_permission') IS NULL OR to_regclass('public.workspace_ai_policy') IS NULL THEN
    RAISE EXCEPTION 'Instale scoped-rls.sql e aplique as migrações 1061 e 1062 antes deste arquivo.';
  END IF;
END $$;

-- Edição e exclusão de mensagens ---------------------------------------------------------------------------------------------------
GRANT UPDATE (body, edited_at, deleted_at, changed_at) ON message, channel_reply, direct_message TO talkbyte_chat;
-- Apagar uma mensagem de canal também limpa a fixação (migração 1056).
GRANT UPDATE (pinned_at, pinned_by) ON message TO talkbyte_chat;
CREATE POLICY channel_edit ON message FOR UPDATE TO talkbyte_chat
  USING (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND channel_id IN (SELECT c.id FROM channel c JOIN talkbyte_scope USING (workspace_id) WHERE role<>'guest'))
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid);
CREATE POLICY reply_edit ON channel_reply FOR UPDATE TO talkbyte_chat
  USING (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND EXISTS (SELECT FROM talkbyte_scope WHERE role<>'guest') AND EXISTS (SELECT FROM message m WHERE m.id=parent_id))
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid);
-- Apagar a própria mensagem direta continua possível sem escrita no workspace; editar exige a escrita.
CREATE POLICY dm_edit ON direct_message FOR UPDATE TO talkbyte_chat
  USING (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND conversation_id IN (SELECT d.id FROM direct_read_access d JOIN talkbyte_scope USING (workspace_id,account_id)))
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND (deleted_at IS NOT NULL OR conversation_id IN (SELECT d.id FROM direct_access d JOIN talkbyte_scope USING (workspace_id,account_id))));
GRANT SELECT (message_id, account_id, author_id, workspace_id), DELETE ON mention TO talkbyte_chat;
CREATE POLICY mention_author_read ON mention FOR SELECT TO talkbyte_chat
  USING (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid);
CREATE POLICY mention_author_delete ON mention FOR DELETE TO talkbyte_chat
  USING (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role<>'guest'));

-- Integrações e política de IA ---------------------------------------------------------------------------------------------------
CREATE ROLE talkbyte_integration NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT talkbyte_integration TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO talkbyte_integration;
ALTER TABLE device_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_ai_policy ENABLE ROW LEVEL SECURITY;
-- Só colunas de identificação, para as políticas saberem de quem é o dispositivo ou o workspace.
GRANT SELECT (id, workspace_id) ON device TO talkbyte_integration;
GRANT SELECT (id, owner_id) ON workspace TO talkbyte_integration;
GRANT SELECT, INSERT, UPDATE ON device_permission, workspace_ai_policy TO talkbyte_integration;
CREATE POLICY integration_device ON device_permission FOR ALL TO talkbyte_integration
  USING (device_id IN (SELECT d.id FROM device d JOIN workspace w ON w.id=d.workspace_id
    WHERE w.owner_id=nullif(current_setting('talkbyte.actor',true),'')::uuid))
  WITH CHECK (device_id IN (SELECT d.id FROM device d JOIN workspace w ON w.id=d.workspace_id
    WHERE w.owner_id=nullif(current_setting('talkbyte.actor',true),'')::uuid));
CREATE POLICY integration_workspace ON workspace_ai_policy FOR ALL TO talkbyte_integration
  USING (workspace_id IN (SELECT id FROM workspace WHERE owner_id=nullif(current_setting('talkbyte.actor',true),'')::uuid))
  WITH CHECK (workspace_id IN (SELECT id FROM workspace WHERE owner_id=nullif(current_setting('talkbyte.actor',true),'')::uuid));
COMMIT;
