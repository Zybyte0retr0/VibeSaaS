// Quais nomes o servidor aceita no cabeçalho Host e quando ele pode escutar. O Host alimenta a conferência de Origin, o link e o QR do celular,
// o rpId das passkeys e o Secure do cookie quando não há TALKBYTE_PUBLIC_ORIGIN; por isso um nome desconhecido é recusado (421) antes de
// qualquer autenticação, o que fecha DNS rebinding e proxy mal configurado. Sem rede e sem DNS aqui, só a tabela de interfaces da máquina.
import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { normalizeIp } from './client-ip.ts';

export type Interfaces = () => ReturnType<typeof networkInterfaces>;

// Forma única de um endereço (IPv6 comprimido, ::ffff:a.b.c.d como IPv4, sem zona).
function address(value: string): string | undefined {
  const ip = normalizeIp(value);
  if (!ip || isIP(ip) === 4) return ip;
  return normalizeIp(new URL(`http://[${ip}]`).hostname.slice(1, -1));
}

// Nome ou IP, em minúsculas, sem colchetes, sem porta e sem o ponto final. undefined: forma que não aceitamos.
export function hostName(header: string): string | undefined {
  if (header.length > 260) return undefined;
  const match = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?))(?::(\d{1,5}))?$/i.exec(header);
  if (!match || Number(match[3] ?? 0) > 65535) return undefined;
  if (match[1]) return isIP(match[1]) === 6 ? address(match[1]) : undefined;
  let name: string;
  try { name = new URL('http://' + match[2]).hostname; } catch { return undefined; }
  return name.replace(/\.$/, '') || undefined;
}

export const isLoopback = (name: string) => name === 'localhost' || name === '::1' || (isIP(name) === 4 && name.startsWith('127.'));

// Endereços que não são roteáveis pela internet: loopback, RFC 1918, 100.64/10 (CGNAT, usado por VPNs), link-local e IPv6 local.
export function isPrivate(ip: string) {
  if (isLoopback(ip)) return true;
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return isIP(ip) === 6 && /^(?:f[cd]|fe[89ab])/.test(ip);
}

export function interfaceAddresses(interfaces: Interfaces = networkInterfaces) {
  return Object.values(interfaces()).flatMap(list => list ?? []).flatMap(item => address(item.address) ?? []);
}

// Lista separada por vírgulas de nomes ou IPs, sem esquema, porta ou caminho. Valor inválido impede a partida.
export function parseAllowedHosts(value: string | undefined): ReadonlySet<string> {
  const names = (value ?? '').split(',').map(item => item.trim()).filter(Boolean).map(item => {
    const bare = isIP(item) === 6 ? `[${item}]` : item;
    const name = hostName(bare);
    if (!name || /:\d*$/.test(bare.replace(/^\[.*\]/, ''))) throw new Error('TALKBYTE_ALLOWED_HOSTS aceita só nomes ou IPs separados por vírgula, sem http://, porta ou caminho.');
    return name;
  });
  return new Set(names);
}

export type HostGuard = (header: string, bound: string | undefined, remote: string | undefined) => boolean;

/**
 * Com origem pública: só o nome dela; loopback também quando a conexão vem deste computador (/health, Bridge local e proxy que repassa
 * o próprio 127.0.0.1). Sem ela: loopback e localhost sempre; escutando na rede, também os IPs das interfaces (relidos a cada poucos
 * segundos, porque mudam) e os nomes de TALKBYTE_ALLOWED_HOSTS.
 */
export function hostGuard(publicOrigin: string | undefined, allowed: ReadonlySet<string> = new Set(), interfaces: Interfaces = networkInterfaces,
  cacheMs = 2000): HostGuard {
  const published = publicOrigin ? hostName(new URL(publicOrigin).host) : undefined;
  let own: Set<string> = new Set();
  let until = 0;
  return (header, bound, remote) => {
    const name = hostName(header);
    if (!name) return false;
    if (publicOrigin) return name === published || (isLoopback(name) && isLoopback(address(remote ?? '') ?? ''));
    if (isLoopback(name)) return true;
    const listening = address(bound ?? '');
    if (!listening || isLoopback(listening)) return false;
    if (allowed.has(name)) return true;
    if (!isIP(name)) return false;
    if (Date.now() >= until) {
      own = new Set(interfaceAddresses(interfaces));
      until = Date.now() + cacheMs;
    }
    return own.has(name);
  };
}

export type Exposure = { origin?: string; warning?: string };

/**
 * Regras de partida do servidor web. Lança com explicação: origem pública inválida ou em http fora da rede local, ou escuta em endereço
 * público sem origem https (só com TALKBYTE_ALLOW_PUBLIC_HTTP=1). Escuta na rede local sem https continua permitida, com aviso.
 */
export function checkExposure(host: string, listening: readonly string[], env: NodeJS.ProcessEnv, interfaces: Interfaces = networkInterfaces): Exposure {
  let origin: string | undefined;
  if (env.TALKBYTE_PUBLIC_ORIGIN) {
    let url: URL;
    try { url = new URL(env.TALKBYTE_PUBLIC_ORIGIN); } catch { throw new Error('TALKBYTE_PUBLIC_ORIGIN não é um endereço válido. Exemplo: https://talk.exemplo.com.br'); }
    const name = hostName(url.host);
    if (!name || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new Error('TALKBYTE_PUBLIC_ORIGIN precisa ser um endereço http ou https.');
    if (url.protocol === 'http:' && !(name === 'localhost' || isPrivate(name))) {
      throw new Error('TALKBYTE_PUBLIC_ORIGIN fora deste computador e da rede local precisa usar https. Com http, só localhost ou um IP privado.');
    }
    origin = url.origin;
  }
  if (origin?.startsWith('https://')) return { origin };
  const addresses = listening.flatMap(item => address(item) ?? []);
  // Escuta em todos os endereços: vale cada interface (0.0.0.0 só recebe IPv4).
  const reachable = addresses.flatMap(item => item === '0.0.0.0' ? interfaceAddresses(interfaces).filter(ip => isIP(ip) === 4)
    : item === '::' ? interfaceAddresses(interfaces) : [item]);
  if (reachable.some(ip => !isPrivate(ip)) && env.TALKBYTE_ALLOW_PUBLIC_HTTP !== '1') {
    throw new Error(`HOST=${host} escuta em um endereço público sem HTTPS: senha e mensagens passariam sem cifra pela internet. ` +
      'Escute só na rede local (HOST com o IP privado) ou em 127.0.0.1 com um proxy HTTPS e TALKBYTE_PUBLIC_ORIGIN=https://... ' +
      'Para assumir o risco mesmo assim, defina TALKBYTE_ALLOW_PUBLIC_HTTP=1.');
  }
  const exposed = addresses.some(item => !isLoopback(item));
  return { origin, ...(exposed ? { warning: 'AVISO: servidor acessível pela rede sem HTTPS. Senha e textos passam sem cifra; use apenas uma rede sua e não exponha a porta à internet. ' +
    'Acesso por nome (não por IP) exige o nome em TALKBYTE_ALLOWED_HOSTS.' } : {}) };
}
