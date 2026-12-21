// Painel de integrações por conta e política de IA do workspace (LGPD-111, 032, 085, 127; integrations.ts). Aditiva: duas tabelas e uma função nova.
// device_permission: permissões de UM dispositivo Bridge. Sem linha = tudo permitido (comportamento anterior). A granularidade é
//   dispositivo x operação (diagnóstico, geração) x modelo (lista; nula = qualquer modelo local). `paused_at` desativa tudo sem revogar a credencial.
//   O Bridge não tem a noção de subagente: o servidor só enxerga o dispositivo, a operação e o modelo.
// workspace_ai_policy: o que o dono do workspace permite de IA ali (liga/desliga, provedores e modelos). Sem linha = tudo permitido.
// talkbyte_device_allows: a regra única, usada na abertura da sessão, na concessão de despacho e na aprovação do diagnóstico.
export const aiProviders = ['ollama'] as const;
const providerList = aiProviders.map(item => `'${item}'`).join(',');

export const integrationMigration = {
  version: 1061,
  sql: `
    CREATE TABLE device_permission (
      device_id uuid PRIMARY KEY REFERENCES device(id) ON DELETE CASCADE,
      allow_diagnostic boolean NOT NULL DEFAULT true,
      allow_generate boolean NOT NULL DEFAULT true,
      models text[] CHECK (models IS NULL OR cardinality(models) BETWEEN 1 AND 20),
      paused_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE workspace_ai_policy (
      workspace_id uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
      ai_enabled boolean NOT NULL DEFAULT true,
      providers text[] CHECK (providers IS NULL OR (cardinality(providers) BETWEEN 1 AND 5 AND providers <@ ARRAY[${providerList}]::text[])),
      models text[] CHECK (models IS NULL OR cardinality(models) BETWEEN 1 AND 20),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE FUNCTION talkbyte_device_allows(target uuid, operation text, wanted_model text) RETURNS boolean
      LANGUAGE sql STABLE AS $allows$
      SELECT COALESCE((SELECT p.paused_at IS NULL AND CASE operation
          WHEN 'diagnostic' THEN p.allow_diagnostic
          WHEN 'generate' THEN p.allow_generate AND (p.models IS NULL OR wanted_model = ANY(p.models))
          ELSE false END
        FROM device_permission p WHERE p.device_id = target), operation IN ('diagnostic', 'generate'))
      AND (operation <> 'generate' OR COALESCE((SELECT w.ai_enabled AND (w.providers IS NULL OR 'ollama' = ANY(w.providers))
          AND (w.models IS NULL OR wanted_model = ANY(w.models))
        FROM device d JOIN workspace_ai_policy w ON w.workspace_id = d.workspace_id WHERE d.id = target), true))
    $allows$
  `
} as const;
