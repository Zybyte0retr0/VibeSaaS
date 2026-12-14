// Busca por trecho (ILIKE '%termo%') no catálogo de comunidades e de skills.
// Aditiva: só cria a extensão pg_trgm e índices GIN; nenhuma linha ou coluna muda.
// Sem permissão para CREATE EXTENSION (ou sem a extensão no servidor), a migração segue sem os índices e emite um aviso:
// as consultas continuam corretas, apenas varrem a tabela. Os índices usam as colunas puras porque ILIKE já ignora maiúsculas.
export const searchIndexMigration = {
  version: 1026,
  sql: `
    DO $search$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm') THEN
          BEGIN
            CREATE EXTENSION IF NOT EXISTS pg_trgm;
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'talkbyte 1026: pg_trgm não pôde ser criada (%); índices de busca ignorados.', SQLERRM;
          END;
        ELSE
          RAISE WARNING 'talkbyte 1026: pg_trgm indisponível neste servidor; índices de busca ignorados.';
        END IF;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        CREATE INDEX IF NOT EXISTS community_name_trgm ON community USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS community_description_trgm ON community USING gin (description gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS skill_slug_trgm ON skill USING gin (slug gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS skill_description_trgm ON skill USING gin (description gin_trgm_ops);
      END IF;
    END
    $search$;`
} as const;
