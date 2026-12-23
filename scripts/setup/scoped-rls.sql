-- Extensão de privacy-reader.sql. Execute uma vez como dono, após revisar os demais clientes.
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
DO $$
DECLARE
  target regclass;
BEGIN
  FOREACH target IN ARRAY ARRAY['privacy_request','privacy_request_event','incident','incident_event',
                                'message','channel_reply','direct_message','mention']::regclass[] LOOP
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid=target AND relowner=current_user::regrole
        AND NOT relforcerowsecurity AND relrowsecurity=(target IN ('privacy_request'::regclass,'privacy_request_event'::regclass)))
      OR EXISTS (SELECT FROM pg_policy WHERE polrelid=target AND NOT
        (polroles=ARRAY['talkbyte_holder'::regrole::oid] AND polcmd='r'
          AND polname IN ('holder_read','holder_events'))) THEN
      RAISE EXCEPTION 'Confira proprietário, políticas e instalação de privacy-reader.sql para %', target;
    END IF;
  END LOOP;
END $$;

CREATE ROLE talkbyte_request NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE talkbyte_controller NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE talkbyte_chat NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT talkbyte_request, talkbyte_controller, talkbyte_chat TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO talkbyte_request, talkbyte_controller, talkbyte_chat;

-- As views não expõem hashes de outras sessões nem vínculos de outras contas.
CREATE VIEW public.talkbyte_scope WITH (security_barrier=true) AS
  SELECT a.workspace_id, a.account_id, a.role
  FROM public.workspace_access a
  LEFT JOIN public.membership m USING (workspace_id,account_id)
  WHERE a.account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND a.workspace_id=nullif(current_setting('talkbyte.space',true),'')::uuid
    AND (a.role <> 'guest' OR m.expires_at IS NULL OR m.expires_at > clock_timestamp());
GRANT SELECT ON talkbyte_scope TO talkbyte_request, talkbyte_controller, talkbyte_chat;

GRANT SELECT (id,account_id,protocol,status,received_at,closed_at),
  INSERT (protocol,account_id,channel,kind,scope,workspace_id,detail),
  UPDATE (status,closed_at,contact) ON privacy_request TO talkbyte_request;
GRANT INSERT (request_id,actor_id,actor_role,action,status) ON privacy_request_event TO talkbyte_request;
CREATE POLICY request_self ON privacy_request FOR SELECT TO talkbyte_request
  USING (account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid);
CREATE POLICY request_open ON privacy_request FOR INSERT TO talkbyte_request
  WITH CHECK (account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid AND channel='account'
    AND ((scope='account' AND workspace_id IS NULL) OR
         (scope='workspace' AND workspace_id IN (SELECT workspace_id FROM talkbyte_scope))));
CREATE POLICY request_withdraw ON privacy_request FOR UPDATE TO talkbyte_request
  USING (account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid AND closed_at IS NULL)
  WITH CHECK (account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND status='withdrawn' AND closed_at IS NOT NULL AND contact IS NULL);
CREATE POLICY request_log ON privacy_request_event FOR INSERT TO talkbyte_request
  WITH CHECK (actor_id=nullif(current_setting('talkbyte.actor',true),'')::uuid AND actor_role='holder'
    AND ((action='opened' AND status='received') OR (action='withdrawn' AND status='withdrawn'))
    AND EXISTS (SELECT FROM privacy_request r WHERE r.id=request_id AND r.status=privacy_request_event.status));

ALTER TABLE incident ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_event ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON incident TO talkbyte_controller;
GRANT SELECT, INSERT (incident_id,actor_id,action,value,detail) ON incident_event TO talkbyte_controller;
CREATE POLICY controller_read ON incident FOR SELECT TO talkbyte_controller
  USING (workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role='owner'));
CREATE POLICY controller_open ON incident FOR INSERT TO talkbyte_controller
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role='owner')
    AND opened_by=nullif(current_setting('talkbyte.actor',true),'')::uuid);
CREATE POLICY controller_edit ON incident FOR UPDATE TO talkbyte_controller
  USING (workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role='owner'))
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role='owner')
    AND (closed_by IS NULL OR closed_by=nullif(current_setting('talkbyte.actor',true),'')::uuid));
CREATE POLICY controller_events ON incident_event FOR SELECT TO talkbyte_controller
  USING (incident_id IN (SELECT id FROM incident));
CREATE POLICY controller_log ON incident_event FOR INSERT TO talkbyte_controller
  WITH CHECK (incident_id IN (SELECT id FROM incident) AND actor_id=nullif(current_setting('talkbyte.actor',true),'')::uuid);

-- Só a role de chat usa esta projeção no lugar da tabela de sessões durante a escrita.
CREATE SCHEMA talkbyte_rls;
REVOKE ALL ON SCHEMA talkbyte_rls FROM PUBLIC;
GRANT USAGE ON SCHEMA talkbyte_rls TO talkbyte_chat;
CREATE VIEW talkbyte_rls.session WITH (security_barrier=true) AS
  SELECT account_id, token_hash, expires_at FROM public.session
  WHERE token_hash=current_setting('talkbyte.session_hash',true)
    AND account_id=nullif(current_setting('talkbyte.actor',true),'')::uuid;
ALTER TABLE mention ENABLE ROW LEVEL SECURITY;
ALTER TABLE message ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_reply ENABLE ROW LEVEL SECURITY;
ALTER TABLE direct_message ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON talkbyte_rls.session, message, channel_reply, direct_message,
  workspace_access, direct_read_access, direct_access TO talkbyte_chat;
GRANT SELECT (id,name,username,removed_at) ON account TO talkbyte_chat;
GRANT SELECT (id,workspace_id,name) ON channel TO talkbyte_chat;
GRANT SELECT (id,created_at) ON direct_conversation TO talkbyte_chat;
GRANT INSERT (channel_id,author_id,body,send_key) ON message TO talkbyte_chat;
GRANT INSERT (parent_id,author_id,body,send_key) ON channel_reply TO talkbyte_chat;
GRANT INSERT (conversation_id,author_id,body,send_key) ON direct_message TO talkbyte_chat;
GRANT INSERT (account_id,workspace_id,channel_id,message_id,author_id) ON mention TO talkbyte_chat;
CREATE POLICY channel_read ON message FOR SELECT TO talkbyte_chat
  USING (channel_id IN (SELECT c.id FROM channel c JOIN talkbyte_scope USING (workspace_id)));
CREATE POLICY channel_send ON message FOR INSERT TO talkbyte_chat
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND channel_id IN (SELECT c.id FROM channel c JOIN talkbyte_scope USING (workspace_id) WHERE role<>'guest'));
CREATE POLICY reply_read ON channel_reply FOR SELECT TO talkbyte_chat
  USING (EXISTS (SELECT FROM message m WHERE m.id=parent_id));
CREATE POLICY reply_send ON channel_reply FOR INSERT TO talkbyte_chat
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND EXISTS (SELECT FROM talkbyte_scope WHERE role<>'guest')
    AND EXISTS (SELECT FROM message m WHERE m.id=parent_id));
CREATE POLICY dm_read ON direct_message FOR SELECT TO talkbyte_chat
  USING (conversation_id IN (SELECT d.id FROM direct_read_access d JOIN talkbyte_scope USING (workspace_id,account_id)));
CREATE POLICY dm_send ON direct_message FOR INSERT TO talkbyte_chat
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND conversation_id IN (SELECT d.id FROM direct_access d JOIN talkbyte_scope USING (workspace_id,account_id)));
-- Reações (migração 1054): o papel de chat só lê o código e o alvo (nunca quem reagiu) para contar no evento `updated`, e só de
-- mensagens que ele já enxerga (as políticas de message, channel_reply e direct_message valem dentro do EXISTS). Escrita segue com o dono.
ALTER TABLE channel_reaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE thread_reaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE direct_reaction ENABLE ROW LEVEL SECURITY;
GRANT SELECT (message_id,code) ON channel_reaction TO talkbyte_chat;
GRANT SELECT (reply_id,code) ON thread_reaction TO talkbyte_chat;
GRANT SELECT (message_id,code) ON direct_reaction TO talkbyte_chat;
CREATE POLICY channel_reaction_read ON channel_reaction FOR SELECT TO talkbyte_chat
  USING (EXISTS (SELECT FROM message m WHERE m.id=message_id));
CREATE POLICY thread_reaction_read ON thread_reaction FOR SELECT TO talkbyte_chat
  USING (EXISTS (SELECT FROM channel_reply r WHERE r.id=reply_id));
CREATE POLICY direct_reaction_read ON direct_reaction FOR SELECT TO talkbyte_chat
  USING (EXISTS (SELECT FROM direct_message d WHERE d.id=message_id));
CREATE POLICY own_mentions ON mention FOR INSERT TO talkbyte_chat
  WITH CHECK (author_id=nullif(current_setting('talkbyte.actor',true),'')::uuid
    AND workspace_id IN (SELECT workspace_id FROM talkbyte_scope WHERE role<>'guest')
    AND EXISTS (SELECT FROM message m WHERE m.id=mention.message_id AND m.channel_id=mention.channel_id
      AND m.author_id=mention.author_id)
    AND EXISTS (SELECT FROM workspace_access a WHERE a.account_id=mention.account_id AND a.workspace_id=mention.workspace_id));
COMMIT;
