import { BlockList, isIP } from 'node:net';

export type TrustedProxies = BlockList | undefined;

// Normaliza IPv4/IPv6: remove a zona (%eth0), reduz ::ffff:a.b.c.d (e a forma hexadecimal) a IPv4 e põe em minúsculas.
export function normalizeIp(value: string): string | undefined {
  const text = value.trim().replace(/%.*$/, '').toLowerCase();
  const family = isIP(text);
  if (!family) return undefined;
  if (family === 4) return text;
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text) ?? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(text);
  if (hex) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return text;
}

// Lista separada por vírgulas de IPs ou CIDR. Vazia ou ausente: nenhum proxy confiável. Valor inválido lança erro.
export function parseTrustedProxies(value: string | undefined): TrustedProxies {
  const items = (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
  if (!items.length) return undefined;
  const list = new BlockList();
  for (const item of items) {
    const [address, prefix, ...extra] = item.split('/');
    const ip = normalizeIp(address);
    const family = ip ? isIP(ip) : 0;
    const bits = prefix === undefined ? undefined : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
    if (!ip || extra.length || (bits !== undefined && !(bits <= (family === 4 ? 32 : 128)))) {
      throw new Error('TALKBYTE_TRUSTED_PROXIES contém um IP ou CIDR inválido.');
    }
    // Um CIDR IPv6 ::ffff:0:0/96 reduzido a IPv4 perderia o prefixo; só aceitamos o endereço puro nesse caso.
    if (bits === undefined) list.addAddress(ip, family === 4 ? 'ipv4' : 'ipv6');
    else list.addSubnet(ip, bits, family === 4 ? 'ipv4' : 'ipv6');
  }
  return list;
}

function trusted(list: BlockList, ip: string) {
  return list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

// Sem proxies confiáveis, ou se o par TCP não for um deles, o cabeçalho é ignorado. Senão usa o endereço mais à
// direita do X-Forwarded-For que não seja proxy confiável; cabeçalho malformado volta ao endereço do socket.
export function clientAddress(remote: string | undefined, forwarded: string | string[] | undefined, proxies: TrustedProxies): string {
  const socket = remote ? normalizeIp(remote) : undefined;
  if (!socket) return 'unknown';
  if (!proxies || !trusted(proxies, socket) || forwarded === undefined) return socket;
  const hops = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded).split(',');
  for (let index = hops.length - 1; index >= 0; index--) {
    const hop = normalizeIp(hops[index]);
    if (!hop) return socket;
    if (!trusted(proxies, hop)) return hop;
  }
  return socket;
}
