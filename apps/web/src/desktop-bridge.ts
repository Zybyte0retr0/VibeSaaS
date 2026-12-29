// Lado do processo principal do app de computador: valida o que a página pede, vigia o processo do Bridge e monta a janela de
// confirmação. Sem Electron aqui, para poder ser testado. A página é tratada como não confiável (inclusive com XSS): ela só pede;
// parear, desligar e enviar texto ao modelo dependem do clique numa janela que ela não alcança. Nunca recebe token nem caminho.

export type BridgeAction =
  | { action: 'status' | 'unlink' | 'consent' }
  | { action: 'link'; value: string }
  | { action: 'model'; value: string }
  | { action: 'enabled'; value: boolean }
  | { action: 'set-consent'; value: string };

export function parseAction(input: unknown): BridgeAction | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const { action, value, ...rest } = input as Record<string, unknown>;
  if (Object.keys(rest).length) return undefined;
  if ((action === 'status' || action === 'unlink' || action === 'consent') && value === undefined) return { action };
  if (action === 'link' && typeof value === 'string' && /^[\w-]{43}$/.test(value)) return { action, value };
  if (action === 'model' && typeof value === 'string' && value.length > 0 && value.length <= 100) return { action, value };
  if (action === 'enabled' && typeof value === 'boolean') return { action, value };
  if (action === 'set-consent' && typeof value === 'string' && /^[\w-]{0,100}$/.test(value)) return { action, value };
  return undefined;
}

/** Só o quadro principal da janela, numa página do servidor local desta execução. */
export function trustedSender(frameUrl: string | undefined, origin: string | undefined, mainFrame: boolean) {
  return Boolean(mainFrame && origin && frameUrl?.startsWith(origin + '/'));
}

export type BridgeStatus = {
  state: 'starting' | 'unpaired' | 'off' | 'no-ollama' | 'no-model' | 'ready' | 'revoked' | 'failed' | 'credential-error';
  paired: boolean; ollama: boolean; models: string[]; model: string;
};
export type Settings = { model: string; enabled: boolean; consent: string };

export function parseSettings(text: string | undefined): Settings {
  let data: Partial<Settings> = {};
  try { data = JSON.parse(text ?? '{}') ?? {}; } catch { /* arquivo corrompido: padrões */ }
  return {
    model: typeof data.model === 'string' && data.model.length <= 100 ? data.model : '',
    enabled: data.enabled !== false,
    consent: typeof data.consent === 'string' && /^[\w-]{0,100}$/.test(data.consent) ? data.consent : ''
  };
}

export type ApprovalJob = { device: string; model: string; prompt: string; expiresAt: number };
export type Child = {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  once(event: 'exit', listener: () => void): unknown;
  kill(): unknown;
};

export type Confirmation = { title: string; intro: string; text?: string; accept: string; reject: string; height?: number };

export type BridgeHost = {
  fork(): Child;
  /** Janela do processo principal. Resolve false se recusar, fechar ou o sinal abortar. */
  confirm(request: Confirmation, signal: AbortSignal): Promise<boolean>;
  settings: Settings;
  save(settings: Settings): void;
  computer: string;
  delays?: number[];
  now?: () => number;
};

const pairErrors: Record<string, string> = {
  code: 'O código venceu ou já foi usado. Gere outro.',
  paired: 'Este computador já está ligado. Desligue antes de ligar de novo.',
  limit: 'O limite de dispositivos do workspace foi atingido.',
  storage: 'Não foi possível guardar a credencial com segurança neste computador. Nada foi ligado.',
  server: 'O Bridge não conseguiu falar com o TalkByte deste computador. Tente de novo.'
};

const restartWindow = 5 * 60_000;

export function createBridgeSupervisor(host: BridgeHost) {
  const delays = host.delays ?? [1000, 4000, 16_000];
  const now = host.now ?? Date.now;
  let settings = host.settings;
  let connection: { origin: string; key: string } | undefined;
  let child: Child | undefined;
  let exited: Promise<void> | undefined;
  let status: BridgeStatus = { state: 'starting', paired: false, ollama: false, models: [], model: settings.model };
  let crashes: number[] = [];
  let timer: NodeJS.Timeout | undefined;
  let closing = false;
  let requests = 0;
  let prompting = false;
  const results = new Map<number, (error: string | undefined) => void>();
  const approvals = new Map<number, AbortController>();

  function persist(change: Partial<Settings>) {
    settings = { ...settings, ...change };
    host.save(settings);
  }
  const configure = () => child?.postMessage({ type: 'configure', ...connection, model: settings.model, enabled: settings.enabled });

  async function approve(id: number, job: ApprovalJob, owner: Child) {
    const control = new AbortController();
    approvals.set(id, control);
    let approved = false;
    try {
      approved = await host.confirm({
        title: 'Enviar mensagem à IA deste computador?',
        intro: `Modelo local ${visible(String(job.model))} · vence às ` +
          new Date(Number(job.expiresAt)).toLocaleTimeString('pt-BR') + '. Só texto, até 256 tokens. A resposta volta ao TalkByte.',
        text: visible(String(job.prompt)), accept: 'Enviar ao modelo', reject: 'Recusar'
      }, control.signal);
    } catch { approved = false; }
    approvals.delete(id);
    if (!control.signal.aborted && owner === child) owner.postMessage({ type: 'decision', id, approved });
  }

  function receive(message: unknown, owner: Child) {
    if (owner !== child || !message || typeof message !== 'object') return;
    const data = message as { type?: string; status?: BridgeStatus; id?: number; error?: string; job?: ApprovalJob };
    if (data.type === 'status' && data.status) {
      status = data.status;
      if (!settings.model && status.model) persist({ model: status.model });
    } else if (data.type === 'result') {
      results.get(data.id!)?.(data.error);
      results.delete(data.id!);
    } else if (data.type === 'approval' && data.job) {
      void approve(data.id!, data.job, owner);
    } else if (data.type === 'approval-cancel') {
      approvals.get(data.id!)?.abort();
    }
  }

  function launch() {
    if (closing || child || !connection) return;
    status = { ...status, state: 'starting' };
    let started: Child;
    try { started = host.fork(); }
    catch { status = { ...status, state: 'failed' }; return; }
    child = started;
    exited = new Promise(resolve => started.once('exit', () => {
      resolve();
      if (child !== started) return;
      child = undefined;
      for (const control of approvals.values()) control.abort();
      for (const done of results.values()) done('server');
      results.clear();
      if (closing) return;
      // Reinício limitado: no máximo delays.length quedas em 5 minutos; depois só a pessoa religa.
      crashes = [...crashes.filter(at => now() - at < restartWindow), now()];
      if (crashes.length > delays.length) { status = { ...status, state: 'failed' }; return; }
      status = { ...status, state: 'starting' };
      timer = setTimeout(launch, delays[crashes.length - 1]);
    }));
    started.on('message', message => receive(message, started));
    configure();
  }

  const ask = (type: 'pair' | 'unlink', extra: Record<string, string>) => new Promise<string | undefined>(resolve => {
    launch();
    if (!child) return resolve('server');
    const id = ++requests;
    const timeout = setTimeout(() => { results.delete(id); resolve('server'); }, 90_000);
    results.set(id, error => { clearTimeout(timeout); resolve(error); });
    child.postMessage({ type, id, ...extra });
  });

  async function confirmOnce(request: Confirmation) {
    if (prompting) return false;
    prompting = true;
    try { return await host.confirm(request, new AbortController().signal); }
    finally { prompting = false; }
  }

  async function handle(request: BridgeAction): Promise<{ error?: string; status?: BridgeStatus; consent?: string }> {
    if (request.action === 'consent') return { consent: settings.consent };
    if (request.action === 'set-consent') { persist({ consent: request.value }); return { consent: settings.consent }; }
    if (request.action === 'status') { launch(); return { status }; }
    if (request.action === 'enabled') {
      persist({ enabled: request.value });
      if (request.value) crashes = [];
      if (child) configure(); else launch();
      return { status };
    }
    if (request.action === 'model') {
      if (!status.models.includes(request.value)) return { error: 'Modelo indisponível neste computador.', status };
      persist({ model: request.value });
      configure();
      return { status };
    }
    if (request.action === 'link') {
      const accepted = await confirmOnce({
        title: 'Ligar este computador?',
        intro: 'O TalkByte vai poder pedir texto à IA local (Ollama) deste computador, pela conta aberta agora. ' +
          'Ligar não envia nada: cada mensagem ainda abre uma janela como esta para você aprovar.',
        accept: 'Ligar este computador', reject: 'Cancelar'
      });
      if (!accepted) return { error: 'Nada foi ligado.', status };
      persist({ enabled: true });
      configure();
      const error = await ask('pair', { code: request.value, name: host.computer });
      return error ? { error: pairErrors[error] ?? pairErrors.server, status } : { status };
    }
    const accepted = await confirmOnce({
      title: 'Desligar este computador?',
      intro: 'A credencial guardada neste computador será apagada. Para bloquear também no TalkByte, use Revogar dispositivo.',
      accept: 'Desligar', reject: 'Cancelar'
    });
    if (!accepted) return { error: 'Nada mudou.', status };
    return await ask('unlink', {}) ? { error: 'Não foi possível apagar a credencial.', status } : { status };
  }

  return {
    handle,
    /** Chamado quando o servidor local está pronto. Só inicia o Bridge se já houver algo ligado. */
    connect(next: { origin: string; key: string }, linked: boolean) {
      connection = next;
      if (linked && settings.enabled) launch();
    },
    async close() {
      closing = true;
      clearTimeout(timer);
      for (const control of approvals.values()) control.abort();
      const last = child;
      if (!last) return;
      last.postMessage({ type: 'stop' });
      const force = setTimeout(() => last.kill(), 2000);
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000).unref())]);
      clearTimeout(force);
    }
  };
}

/** Controles, bidi e largura zero aparecem como \uXXXX: o que se lê é o que vai ao modelo. Quebra de linha e tab ficam. */
export function visible(value: string) {
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g,
    character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

const escape = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

export const confirmationStyle = 'body{margin:0;background:#000;color:#fff;font:15px system-ui;display:flex;flex-direction:column;height:100vh;box-sizing:border-box;padding:20px;gap:12px}' +
  'h1{font-size:19px;margin:0;color:#ffd23f}p{margin:0}pre{flex:1;min-height:0;overflow:auto;margin:0;padding:12px;border:1px solid #555;white-space:pre-wrap;overflow-wrap:anywhere;font:14px monospace}' +
  'nav{display:flex;gap:12px;justify-content:flex-end;margin-top:auto}a{padding:10px 18px;border:1px solid #fff;color:#fff;text-decoration:none}a.go{border-color:#ffd23f;color:#ffd23f}' +
  'a:focus-visible,pre:focus-visible{outline:3px solid #ff454f;outline-offset:2px}';

/** Documento sem nenhum script: a decisão é o clique num link para um endereço inexistente, que o processo principal intercepta e
 *  nunca deixa carregar. (O Chromium não deixa um documento data: navegar, nem para uma âncora dele mesmo.) */
export const decisionUrl = 'https://decision.invalid/';

export function confirmationDocument(request: Confirmation, styleHash: string) {
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'">
<title>${escape(request.title)}</title><style>${confirmationStyle}</style>
<h1>${escape(request.title)}</h1><p>${escape(request.intro)}</p>
${request.text === undefined ? '' : `<p id="label">Texto que irá ao modelo:</p><pre tabindex="0" aria-labelledby="label">${escape(request.text)}</pre>`}
<nav><a href="${decisionUrl}reject">${escape(request.reject)}</a><a class="go" href="${decisionUrl}accept">${escape(request.accept)}</a></nav></html>`;
}
