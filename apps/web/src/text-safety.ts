// Caracteres invisíveis e de direção (bidi) em nomes e textos curtos, num só lugar. Ficam apenas os que têm função de escrita: sequências de
// emoji (ZWJ, seletor de variação, bandeiras por etiquetas) e ZWJ/ZWNJ entre letras de escritas que dependem deles (árabe, persa, índicas).
// Letras árabes e hebraicas e acentos não são tocados. Mensagens usam message-text.ts; código e texto longo não são alterados aqui.
const joining = ['Arabic', 'Syriac', 'Nko', 'Mongolian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu',
  'Kannada', 'Malayalam', 'Sinhala', 'Myanmar', 'Khmer'].map(script => `\\p{Script=${script}}`).join('');
const legitimate = [
  '(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}]\\uFE0F?)\\u200D(?=\\p{Extended_Pictographic})',
  '(?<=\\p{Extended_Pictographic})[\\uFE0E\\uFE0F]',
  '(?<=[#*0-9])\\uFE0F(?=\\u20E3)',
  '(?<=\\u{1F3F4})[\\u{E0020}-\\u{E007E}]+\\u{E007F}',
  `(?<=[${joining}])[\\u200C\\u200D](?=[${joining}])`
].join('|');
// U+2800 (braille vazio) não é "ignorável" no Unicode, mas aparece em branco.
const hidden = '[\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}\\u2800]';
const pattern = new RegExp(`(${legitimate})|${hidden}`, 'gu');

export function stripHidden(value: string, replace: (character: string) => string = () => '') {
  return value.replace(pattern, (match: string, keep: string | undefined) => keep ?? replace(match));
}

// Para texto longo (publicações e comentários): tira só controles e caracteres de formatação, poupando as mesmas sequências legítimas. O resto
// do que a pessoa escreveu fica como está.
const formatting = new RegExp(`(${legitimate})|[\\p{Cc}\\p{Cf}]`, 'gu');
export function stripFormatting(value: string, replace: (character: string) => string) {
  return value.replace(formatting, (match: string, keep: string | undefined) => keep ?? replace(match));
}

export const hasHidden = (value: string) => stripHidden(value) !== value;

// Controles que mudam a ordem de exibição (ataque "Trojan Source"). Só para sinalizar em código; o conteúdo não muda.
export const hasBidiControls = (value: string) => /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value);
