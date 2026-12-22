// Um fluxo SSE só para tudo o que as páginas acompanham ao vivo. O HTTP/1.1 limita 6 conexões por origem: com um EventSource por
// recurso e por aba, três abas já travavam as demais. Este arquivo roda nos dois lados: como SharedWorker (uma conexão para todas as
// abas) e como script da página (LiveSource, com a mesma interface do EventSource). Sem SharedWorker, cada aba usa um fluxo próprio.
// Nada é guardado: URLs, cursores e textos vivem só na memória enquanto a aba está aberta.
{
  const perStream = 16;

  // Mantém os canais, abre /mux/events e retoma cada canal do próprio cursor.
  const createHub = (onUnavailable = () => {}) => {
    const channels = new Set();
    let sources = [];
    let timer;
    let number = 0;
    let failures = 0;
    let opened = false;

    function schedule(delay = 50) {
      if (timer) return;
      timer = setTimeout(connect, delay);
    }
    function connect() {
      timer = undefined;
      for (const source of sources) source.close();
      sources = [];
      const active = [...channels].filter(channel => !channel.waiting);
      for (let index = 0; index < active.length; index += perStream) open(active.slice(index, index + perStream));
    }
    function open(batch) {
      const query = new URLSearchParams();
      const byId = new Map();
      for (const channel of batch) {
        channel.buffer = '';
        byId.set(channel.id, channel);
        query.append('s', channel.id);
        query.append('u', channel.url);
        query.append('c', channel.cursor);
      }
      const source = new EventSource('/mux/events?' + query);
      sources.push(source);
      const on = (type, handle) => source.addEventListener(type, event => {
        const data = JSON.parse(event.data);
        const channel = byId.get(Array.isArray(data) ? data[0] : data);
        if (channel && channels.has(channel)) handle(channel, data[1]);
      });
      on('up', channel => channel.emit('open'));
      on('c', feed);
      on('down', channel => {
        channels.delete(channel);
        channel.emit('failed');
      });
      // O servidor encerrou o canal: como o EventSource, tenta de novo depois do intervalo, a partir do cursor.
      on('end', channel => {
        channel.waiting = true;
        channel.emit('lost');
        setTimeout(() => {
          if (!channels.has(channel)) return;
          channel.waiting = false;
          schedule();
        }, channel.retry);
      });
      source.onopen = () => { opened = true; failures = 0; };
      source.onerror = () => {
        source.close();
        sources = sources.filter(item => item !== source);
        const lost = batch.filter(channel => channels.has(channel) && !channel.waiting);
        if (!lost.length) return;
        for (const channel of lost) channel.emit('lost');
        if (++failures >= 3 && !opened) onUnavailable();
        schedule(Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5)));
      };
    }
    // Cada canal recebe o texto SSE original da sua rota.
    function feed(channel, chunk) {
      const blocks = (channel.buffer + chunk).split('\n\n');
      channel.buffer = blocks.pop();
      for (const block of blocks) {
        let type = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ') && /^\d{1,19}$/.test(line.slice(4))) channel.cursor = line.slice(4);
          else if (line.startsWith('event: ')) type = line.slice(7);
          else if (line.startsWith('data: ')) data.push(line.slice(6));
          else if (/^retry: \d+$/.test(line)) channel.retry = Number(line.slice(7));
        }
        if (data.length && channels.has(channel)) channel.emit('event', { type, data: data.join('\n'), lastEventId: channel.cursor });
      }
    }
    return {
      add(url, emit) {
        const channel = { id: String(++number), url, emit, cursor: '', retry: 2000, waiting: false, buffer: '' };
        channels.add(channel);
        schedule();
        return channel;
      },
      remove(channel) {
        if (channels.delete(channel)) schedule();
      }
    };
  };

  if (typeof window === 'undefined') {
    // SharedWorker: um hub para todas as abas. Cada porta só recebe os próprios canais.
    const ports = new Map();
    const hub = createHub(() => { for (const port of ports.keys()) port.postMessage({ kind: 'unavailable' }); });
    const drop = port => {
      for (const channel of ports.get(port)?.values() ?? []) hub.remove(channel);
      ports.delete(port);
    };
    self.onconnect = connection => {
      const port = connection.ports[0];
      port.onmessage = ({ data }) => {
        if (data.op === 'bye') return drop(port);
        // A aba segura a trava enquanto existe: quando fecha sem avisar (queda), o worker a recebe e libera os canais.
        if (data.op === 'lock') return void navigator.locks?.request(data.name, () => drop(port));
        if (!ports.has(port)) ports.set(port, new Map());
        const own = ports.get(port);
        if (data.op === 'sub') {
          own.set(data.key, hub.add(data.url, (kind, event) => port.postMessage({ key: data.key, kind, event })));
        } else if (data.op === 'unsub' && own.has(data.key)) {
          hub.remove(own.get(data.key));
          own.delete(data.key);
        }
      };
      port.start();
    };
  } else {
    const open = new Map();
    let count = 0;
    let worker;
    let local;

    const deliver = (source, kind, event) => {
      if (source.readyState === 2) return;
      if (kind === 'event') return void source.dispatchEvent(new MessageEvent(event.type, event));
      source.readyState = kind === 'open' ? 1 : kind === 'failed' ? 2 : 0;
      if (kind === 'failed') open.delete(source.key);
      const notice = new Event(kind === 'open' ? 'open' : 'error');
      source.dispatchEvent(notice);
      if (kind !== 'open') source.onerror?.(notice);
    };
    const subscribe = source => {
      if (worker) worker.port.postMessage({ op: 'sub', key: source.key, url: source.path });
      else source.channel = local.add(source.path, (kind, event) => deliver(source, kind, event));
    };
    const useLocal = () => {
      if (local) return;
      worker?.port.postMessage({ op: 'bye' });
      worker = undefined;
      local = createHub();
      for (const source of open.values()) subscribe(source);
    };
    try {
      worker = new SharedWorker('/mux.js');
      worker.onerror = useLocal;
      worker.port.onmessage = ({ data }) => {
        if (data.kind === 'unavailable') return useLocal();
        const source = open.get(data.key);
        if (source) deliver(source, data.kind, data.event);
      };
      if (navigator.locks) {
        const name = 'talkbyte-tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2);
        void navigator.locks.request(name, () => {
          worker?.port.postMessage({ op: 'lock', name });
          return new Promise(() => {});
        });
      }
    } catch {
      useLocal();
    }

    window.LiveSource = class LiveSource extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      constructor(url) {
        super();
        const target = new URL(url, location.href);
        this.path = target.pathname + target.search;
        this.key = ++count;
        this.readyState = 0;
        this.onerror = null;
        open.set(this.key, this);
        subscribe(this);
      }
      close() {
        this.readyState = 2;
        if (!open.delete(this.key)) return;
        if (worker) worker.port.postMessage({ op: 'unsub', key: this.key });
        else local.remove(this.channel);
      }
    };

    window.addEventListener('pagehide', () => {
      if (worker) return worker.port.postMessage({ op: 'bye' });
      for (const source of open.values()) local.remove(source.channel);
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) for (const source of open.values()) subscribe(source);
    });
  }
}
