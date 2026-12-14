// "adapter@version" pairs, comma separated. Anything malformed fails closed at startup.
function parseVerified(raw: string | undefined, name: string, adapters: string): ReadonlySet<string> {
  const items = (raw ?? '').split(',').map(item => item.trim()).filter(Boolean);
  if (items.length > 16 || items.some(item => !new RegExp(`^(${adapters})@[\\w.+-]{1,40}$`).test(item))) {
    throw new Error(`${name} inválido.`);
  }
  return new Set(items);
}

export function parseVerifiedRelays(raw: string | undefined): ReadonlySet<string> {
  return parseVerified(raw, 'TALKBYTE_VERIFIED_RELAYS', 'claude-code|codex|ollama');
}

// Versions whose native session resume and confirmed stop were checked by the owner. Empty by default.
export function parseVerifiedNative(raw: string | undefined): ReadonlySet<string> {
  return parseVerified(raw, 'TALKBYTE_VERIFIED_NATIVE', 'claude-code|codex');
}
