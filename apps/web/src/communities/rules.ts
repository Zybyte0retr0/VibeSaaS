import { hasHidden } from '../text-safety.ts';
import type { Visibility } from './shared.ts';

export function messageLimit() {
  const value = Number(process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE ?? 12);
  return Number.isInteger(value) && value >= 1 && value <= 120 ? value : 12;
}

// Same normalization the client applies before rendering: NFKC, no format characters, lower case.
export function normalizeText(value: string) {
  return value.normalize('NFKC').replace(/[\p{Cf}͏ᅟᅠㅤﾠ]/gu, '').toLowerCase();
}
const tlds = 'com|net|org|io|dev|app|br|me|co|ai|xyz|info|gg|ly|to|sh|tv|us|uk|de|fr|es|pt|ru|cn|jp|in|site|online|link|click|top|club|shop|store|live|biz|ws|cc|tk|ml|ga|cf|gq|zip|mov';
const linkPattern = new RegExp(`(?:[a-z][a-z0-9+.-]{1,20}:\\/\\/|www\\s*\\.|\\b[a-z0-9-]+(?:\\s*\\.\\s*[a-z0-9-]+)*\\s*\\.\\s*(?:${tlds})\\b|\\bhxxps?\\b|\\[\\s*\\.\\s*\\]|\\(\\s*dot\\s*\\))`, 'u');
export function containsLink(value: string) {
  return linkPattern.test(normalizeText(value));
}
// Conta por trecho separado por espaço, com a mesma normalização; um endereço vale um link.
export function countLinks(value: string) {
  return normalizeText(value).split(/\s+/).filter(token => token && linkPattern.test(token)).length;
}

export function slugify(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
}

function clean(value: string | null | undefined, max: number) {
  const text = (value ?? '').replace(/[\0\p{Cc}]/gu, ' ').trim();
  return text.length <= max ? text : undefined;
}

export type CommunityInput = {
  name: string; slug?: string; description: string; topic: string; language: string; locale: string; visibility: string;
};

export function validateInput(input: CommunityInput) {
  const name = clean(input.name, 60);
  const description = clean(input.description, 500);
  const topic = clean(input.topic, 40);
  const language = clean(input.language, 40);
  const locale = clean(input.locale, 40);
  const slug = slugify(input.slug?.trim() || input.name);
  if ([name, topic, language, locale].some(item => item && hasHidden(item))) return;
  if (!name || name.length < 2 || description === undefined || !topic || !language || !locale ||
      slug.length < 2 || (input.visibility !== 'public' && input.visibility !== 'approval')) return;
  return { name, description, topic, language, locale, slug, visibility: input.visibility as Visibility };
}
