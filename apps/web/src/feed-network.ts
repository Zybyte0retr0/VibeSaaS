import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { TLSSocket } from 'node:tls';

const deniedIPv4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) deniedIPv4.addSubnet(address, bits);

const redirects = new Set([301, 302, 303, 307, 308]);
const maximumBytes = 256 * 1024;

export class FeedNetworkError extends Error {}

function secureUrl(value: string | URL, base?: URL) {
  if (String(value).length > 2048) throw new FeedNetworkError('URL acima do limite.');
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new FeedNetworkError('URL inválida.');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(url.hostname) || isIP(url.hostname)) {
    throw new FeedNetworkError('O destino requer HTTPS, porta padrão e um nome DNS.');
  }
  return url;
}

export function requirePublicIPv4(records: readonly string[]) {
  if (!records.length || records.some(ip => isIP(ip) !== 4 || deniedIPv4.check(ip))) {
    throw new FeedNetworkError('A resolução inclui um destino não permitido.');
  }
  return records[0];
}

type FeedResponse = {
  status: number;
  location?: string;
  encoding?: string;
  contentLength?: string;
  body: AsyncIterable<Buffer>;
  close: () => void;
};

type FeedTransport = (url: URL, address: string, signal: AbortSignal) => Promise<FeedResponse>;

async function resolveIPv4(host: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    // IPv6 transport stays disabled. There is no fallback lookup or address family.
    return await resolver.resolve4(host);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

const connectPinned: FeedTransport = (url, address, signal) => new Promise((resolve, reject) => {
  const outgoing = request(url, {
    method: 'GET',
    signal,
    agent: false,
    family: 4,
    rejectUnauthorized: true,
    servername: url.hostname,
    lookup: (_host, _options, callback) => callback(null, address, 4),
    headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', 'Accept-Encoding': 'identity' }
  }, incoming => {
    const socket = incoming.socket as TLSSocket;
    if (!socket.authorized || socket.remoteAddress !== address) {
      incoming.destroy();
      reject(new FeedNetworkError('O endereço conectado difere do endereço validado.'));
      return;
    }
    resolve({
      status: incoming.statusCode ?? 0,
      location: incoming.headers.location,
      encoding: incoming.headers['content-encoding'],
      contentLength: incoming.headers['content-length'],
      body: incoming as AsyncIterable<Buffer>,
      close: () => incoming.destroy()
    });
  });
  outgoing.once('error', reject);
  outgoing.end();
});

async function readDocument(response: FeedResponse, signal: AbortSignal) {
  if (response.status !== 200 || (response.encoding && response.encoding.toLowerCase() !== 'identity')) {
    throw new FeedNetworkError('Resposta HTTP ou codificação incompatível.');
  }
  if (response.contentLength !== undefined &&
      (!/^\d+$/.test(response.contentLength) || Number(response.contentLength) > maximumBytes)) {
    throw new FeedNetworkError('Resposta acima do limite permitido.');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > maximumBytes) throw new FeedNetworkError('Resposta acima do limite permitido.');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
}

// This is an operator-side policy object. No application route constructs or invokes it.
export function createFeedReader(
  approvedOrigins: readonly string[],
  { resolve = resolveIPv4, transport = connectPinned }: {
    resolve?: (hostname: string, signal: AbortSignal) => Promise<readonly string[]>;
    transport?: FeedTransport;
  } = {}
) {
  const allowed = new Set(approvedOrigins.map(value => {
    const url = secureUrl(value);
    if (url.pathname !== '/' || url.search) throw new FeedNetworkError('Configure somente origens HTTPS exatas.');
    return url.origin;
  }));
  let inflight = 0;

  return async function readFeed(value: string) {
    if (inflight >= 4) throw new FeedNetworkError('Limite de consultas simultâneas atingido.');
    inflight++;
    const signal = AbortSignal.timeout(8000);
    try {
      let url = secureUrl(value);
      for (let hop = 0; hop <= 3; hop++) {
        if (!allowed.has(url.origin)) throw new FeedNetworkError('Origem fora da lista permitida.');
        signal.throwIfAborted();
        const address = requirePublicIPv4(await resolve(url.hostname, signal));
        signal.throwIfAborted();
        const response = await transport(url, address, signal);
        try {
          if (!redirects.has(response.status)) return await readDocument(response, signal);
          if (!response.location || hop === 3) throw new FeedNetworkError('Redirecionamento fora da política.');
          url = secureUrl(response.location, url);
        } finally {
          response.close();
        }
      }
      throw new FeedNetworkError('Redirecionamento fora da política.');
    } finally {
      inflight--;
    }
  };
}
