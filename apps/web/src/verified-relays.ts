// "adapter@version" pairs, comma separated. Anything malformed fails closed at startup.
export function parseVerifiedRelays(raw: string | undefined): ReadonlySet<string> {
  const items = (raw ?? '').split(',').map(item => item.trim()).filter(Boolean);
  if (items.length > 16 || items.some(item => !/^(claude-code|codex|ollama)@[\w.+-]{1,40}$/.test(item))) {
    throw new Error('TALKBYTE_VERIFIED_RELAYS inválido.');
  }
  return new Set(items);
}
