-- Aplicação única pelo dono das tabelas em cluster dedicado. Requer CREATEROLE.
-- Uma role preexistente ou políticas concorrentes exigem revisão manual.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_policy WHERE polrelid IN ('public.privacy_request'::regclass, 'public.privacy_request_event'::regclass))
    OR EXISTS (SELECT FROM pg_class WHERE oid IN ('public.privacy_request'::regclass, 'public.privacy_request_event'::regclass)
      AND (relowner <> current_user::regrole OR relrowsecurity)) THEN
    RAISE EXCEPTION 'Revise o proprietário e as políticas existentes antes de instalar';
  END IF;
END $$;
CREATE ROLE talkbyte_holder NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT talkbyte_holder TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO talkbyte_holder;
GRANT SELECT (id, name) ON public.workspace TO talkbyte_holder;
GRANT SELECT (id, protocol, account_id, kind, scope, workspace_id, status, detail, response,
  received_at, due_at, responded_at, closed_at, escalated_at) ON public.privacy_request TO talkbyte_holder;
GRANT SELECT (id, request_id, actor_role, action, status, at) ON public.privacy_request_event TO talkbyte_holder;
ALTER TABLE public.privacy_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_request_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY holder_read ON public.privacy_request FOR SELECT TO talkbyte_holder
  USING (account_id = nullif(current_setting('talkbyte.holder', true), '')::uuid);
CREATE POLICY holder_events ON public.privacy_request_event FOR SELECT TO talkbyte_holder
  USING (EXISTS (SELECT 1 FROM public.privacy_request r WHERE r.id = request_id));
COMMIT;
