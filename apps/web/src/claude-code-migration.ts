// Adaptador Claude Code (gateway real, parte A). Aditiva: libera o provedor `claude-code` nos CHECKs e na regra única de permissão.
// agent_job.adapter: ollama | claude-code. workspace_ai_policy.providers: mesma lista. As linhas e os padrões existentes não mudam
// ('ollama' continua o padrão, sem política = tudo permitido). talkbyte_device_allows ganha o 4º argumento (provedor); a forma de
// três argumentos continua existindo e vale para o Ollama, como antes (clientes e testes antigos).
export const aiProviderList = ['ollama', 'claude-code'] as const;
const list = aiProviderList.map(item => `'${item}'`).join(',');

export const claudeCodeMigration = {
  version: 1065,
  sql: `
    ALTER TABLE agent_job DROP CONSTRAINT agent_job_adapter_check;
    ALTER TABLE agent_job ADD CONSTRAINT agent_job_adapter_check CHECK (adapter IN (${list}));
    ALTER TABLE workspace_ai_policy DROP CONSTRAINT workspace_ai_policy_providers_check;
    ALTER TABLE workspace_ai_policy ADD CONSTRAINT workspace_ai_policy_providers_check
      CHECK (providers IS NULL OR (cardinality(providers) BETWEEN 1 AND 5 AND providers <@ ARRAY[${list}]::text[]));
    CREATE FUNCTION talkbyte_device_allows(target uuid, operation text, wanted_model text, wanted_provider text) RETURNS boolean
      LANGUAGE sql STABLE AS $allows$
      SELECT COALESCE((SELECT p.paused_at IS NULL AND CASE operation
          WHEN 'diagnostic' THEN p.allow_diagnostic
          WHEN 'generate' THEN p.allow_generate AND (p.models IS NULL OR wanted_model = ANY(p.models))
          ELSE false END
        FROM device_permission p WHERE p.device_id = target), operation IN ('diagnostic', 'generate'))
      AND (operation <> 'generate' OR (wanted_provider IN (${list}) AND COALESCE((SELECT w.ai_enabled
          AND (w.providers IS NULL OR wanted_provider = ANY(w.providers)) AND (w.models IS NULL OR wanted_model = ANY(w.models))
        FROM device d JOIN workspace_ai_policy w ON w.workspace_id = d.workspace_id WHERE d.id = target), true)))
    $allows$;
    CREATE OR REPLACE FUNCTION talkbyte_device_allows(target uuid, operation text, wanted_model text) RETURNS boolean
      LANGUAGE sql STABLE AS $allows$ SELECT talkbyte_device_allows(target, operation, wanted_model, 'ollama') $allows$
  `
} as const;
