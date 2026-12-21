// Mensagens fixadas em canais e em salas de comunidade. Aditiva: só colunas anuláveis e índices parciais; nenhuma linha muda.
// A fixação é uma propriedade da própria mensagem (`pinned_at`, `pinned_by`), então some junto com ela: apagar a mensagem limpa a fixação e
// a exclusão do workspace ou da comunidade leva tudo em cascata. `pinned_by` vira NULL se a conta de quem fixou for removida.
// Canal (tabela de workspace): fixar move `changed_at`, o mesmo cursor composto (changed_at, id) das edições, e o evento `updated` leva `pinned`.
// Sala de comunidade (tabelas próprias, nenhuma de workspace): `pin_changed_at` alimenta o cursor composto (pin_changed_at, id) do evento `pins`.
// O teto de fixadas por canal ou sala vale no código, sob a trava do canal ou da sala. A ação fica na trilha: audit_event (canal) e community_action (sala).
export const pinMigration = {
  version: 1056,
  sql: `
    ALTER TABLE message ADD COLUMN pinned_at timestamptz, ADD COLUMN pinned_by uuid REFERENCES account(id) ON DELETE SET NULL;
    CREATE INDEX message_pinned ON message(channel_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;
    CREATE INDEX message_pinned_by ON message(pinned_by) WHERE pinned_by IS NOT NULL;
    ALTER TABLE community_message ADD COLUMN pinned_at timestamptz, ADD COLUMN pinned_by uuid REFERENCES account(id) ON DELETE SET NULL,
      ADD COLUMN pin_changed_at timestamptz;
    CREATE INDEX community_message_pinned ON community_message(room_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;
    CREATE INDEX community_message_pin_changed ON community_message(room_id, pin_changed_at, id) WHERE pin_changed_at IS NOT NULL;
    CREATE INDEX community_message_pinned_by ON community_message(pinned_by) WHERE pinned_by IS NOT NULL;
  `
} as const;
