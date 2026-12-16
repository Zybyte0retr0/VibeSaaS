// Declaração de idade mínima (LGPD fase 5, art. 14; age.ts). Só uma declaração: o TalkByte NÃO coleta data de nascimento nem documento.
// Reaproveita o registro imutável de consentimentos (consent_record, 1039): amplia as listas fechadas de finalidade (age_declaration) e de
// origem (login, para contas anteriores à regra, que declaram no próximo acesso). Nenhuma linha existente muda.
// PENDENTE_DE_VALIDACAO (jurídico): valor da idade mínima (padrão 18) e adequação ao ECA Digital.
export const ageDeclarationMigration = {
  version: 1046,
  sql: `
    ALTER TABLE consent_record DROP CONSTRAINT consent_record_purpose_check;
    ALTER TABLE consent_record ADD CONSTRAINT consent_record_purpose_check CHECK (purpose IN ('discoverable','presence','age_declaration'));
    ALTER TABLE consent_record DROP CONSTRAINT consent_record_source_check;
    ALTER TABLE consent_record ADD CONSTRAINT consent_record_source_check CHECK (source IN ('signup','settings','profile','system','login'))
  `
} as const;
