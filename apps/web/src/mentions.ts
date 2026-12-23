import { extractMentions } from './read-state.ts';

// Trechos onde um "@nome" não é menção: blocos ``` , `código` e endereços. A tela usa o mesmo corte para não criar link ali.
export const unmentionable = /(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>"']{2,2000})/g;
export const mentionToken = /(?<![\p{L}\p{N}_@.-])@([A-Za-z][A-Za-z0-9_-]{2,29})(?![A-Za-z0-9_-])/gu;

export const mentionNames = (body: string) => extractMentions(body.replace(unmentionable, ' '));
