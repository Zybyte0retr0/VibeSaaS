// Adaptador Codex (gateway real, parte A2). Aditiva: libera o provedor `codex` nos CHECKs e na regra única de permissão.
// A lista passa a ser ollama | claude-code | codex em agent_job.adapter e em workspace_ai_policy.providers. As linhas existentes e os
// padrões não mudam. talkbyte_device_allows (4 argumentos) é recriada com a nova lista; a forma de 3 argumentos continua valendo
// para o Ollama. Nenhuma tabela ou coluna nova.
export const aiProviderList = ['ollama', 'claude-code', 'codex'] as const;
const list = aiProviderList.map(item => `'${item}'`).join(',');

export const codexMigration = {
  version: 1066,
  sql: `
    ALTER TABLE agent_job DROP CONSTRAINT agent_job_adapter_check;
    ALTER TABLE agent_job ADD CONSTRAINT agent_job_adapter_check CHECK (adapter IN (${list}));
    ALTER TABLE workspace_ai_policy DROP CONSTRAINT workspace_ai_policy_providers_check;
    ALTER TABLE workspace_ai_policy ADD CONSTRAINT workspace_ai_policy_providers_check
      CHECK (providers IS NULL OR (cardinality(providers) BETWEEN 1 AND 5 AND providers <@ ARRAY[${list}]::text[]));
    CREATE OR REPLACE FUNCTION talkbyte_device_allows(target uuid, operation text, wanted_model text, wanted_provider text) RETURNS boolean
      LANGUAGE sql STABLE AS $allows$
      SELECT COALESCE((SELECT p.paused_at IS NULL AND CASE operation
          WHEN 'diagnostic' THEN p.allow_diagnostic
          WHEN 'generate' THEN p.allow_generate AND (p.models IS NULL OR wanted_model = ANY(p.models))
          ELSE false END
        FROM device_permission p WHERE p.device_id = target), operation IN ('diagnostic', 'generate'))
      AND (operation <> 'generate' OR (wanted_provider IN (${list}) AND COALESCE((SELECT w.ai_enabled
          AND (w.providers IS NULL OR wanted_provider = ANY(w.providers)) AND (w.models IS NULL OR wanted_model = ANY(w.models))
        FROM device d JOIN workspace_ai_policy w ON w.workspace_id = d.workspace_id WHERE d.id = target), true)))
    $allows$
  `
} as const;
