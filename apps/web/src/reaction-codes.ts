// Lista fechada de reações. O banco guarda só o código; o símbolo e o nome acessível ficam aqui e em public/live.js
// (tests/reactions.test.ts confere que os dois lados concordam).
export const reactionCodes = [
  { code: 'up', glyph: '👍', label: 'Curtir' },
  { code: 'heart', glyph: '❤️', label: 'Amei' },
  { code: 'laugh', glyph: '😂', label: 'Engraçado' },
  { code: 'party', glyph: '🎉', label: 'Comemorar' },
  { code: 'eyes', glyph: '👀', label: 'Estou vendo' },
  { code: 'done', glyph: '✅', label: 'Feito' }
] as const;

export type ReactionCode = typeof reactionCodes[number]['code'];
export type Reaction = { code: ReactionCode; count: number; mine: boolean };
export const isReactionCode = (value: unknown): value is ReactionCode => reactionCodes.some(item => item.code === value);
