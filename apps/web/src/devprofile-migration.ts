// E · Rede social de devs: perfil público de dev. Aditivo e isolado: uma tabela nova, nenhuma linha criada,
// nenhuma tabela de workspace, comunidade, RSS ou Feed tocada. Só aparece para quem aceitou ser encontrado
// (account.discoverable, 1006); a própria pessoa sempre vê o seu.
export const devProfileMigration = {
  version: 1027,
  sql: `
    CREATE TABLE dev_profile (
      account_id uuid PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
      headline text NOT NULL DEFAULT '' CHECK (length(headline) <= 60),
      bio text NOT NULL DEFAULT '' CHECK (length(bio) <= 280),
      languages text[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 5),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `
} as const;
