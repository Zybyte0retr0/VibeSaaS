// Presença opcional: quem marca "oculto" não aparece como online, não envia avisos de digitação e não recebe os dos outros.
// Aditiva: coluna com valor padrão; nenhuma linha muda de comportamento. A 1032 está reservada a outra entrega.
export const presenceMigration = {
  version: 1033,
  sql: `
    ALTER TABLE account ADD COLUMN presence_hidden boolean NOT NULL DEFAULT false;
  `
} as const;
