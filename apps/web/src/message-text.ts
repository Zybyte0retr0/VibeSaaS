// Mensagens de canal, thread, DM e comunidade: remove controles C0/C1 (menos \n e \t; NUL fica para a rota recusar) e controles de direção
// (bidi: U+061C, U+200E/F, U+202A–202E, U+2066–2069), que permitem inverter o texto exibido. Preserva acentos,
// emoji e ZWJ/ZWNJ (U+200D/C), usados em sequências de emoji.
export function cleanMessage(raw: string): string {
  return raw.replace(/\r\n?/g, '\n')
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F؜‎‏‪-‮⁦-⁩]/g, '').trim();
}
