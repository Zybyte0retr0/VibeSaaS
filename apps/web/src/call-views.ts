import { brand, escapeHtml, icon, page } from './views.ts';
import type { CallKind } from './calls.ts';

const query = (workspace: string, kind: CallKind, target: string) =>
  `?workspace=${workspace}&amp;${kind === 'channel' ? 'channel' : 'conversation'}=${target}`;

/** Botão do cabeçalho: a ligação fica numa janela própria, de nome fixo, e a pessoa segue usando o app. */
export function callButton(workspace: string, kind: CallKind, target: string) {
  return `<a class="call-button" data-call-open title="Ligar" href="/call/room${query(workspace, kind, target)}" target="talkbyte-call">${icon('phone')}<span class="label">Ligar</span></a>`;
}

/** Linha com quem está na ligação e o aviso de chamada recebida; alimentada por call-status.js. */
export function callBar(workspace: string, at?: { kind: CallKind; target: string }) {
  const events = at ? `/call/events${query(workspace, at.kind, at.target)}` : `/call/events?workspace=${workspace}`;
  return `<div class="call-bar" data-call-watch="${events}" hidden><span class="call-people" data-call-people hidden></span><div class="call-ringing" data-call-ringing></div></div>`;
}

export function callPage(workspace: string, kind: CallKind, target: string, title: string) {
  const name = kind === 'channel' ? '#' + title : title;
  return page('Ligação · ' + name, `<div class="call-page" data-call-room data-workspace="${workspace}" data-kind="${kind === 'channel' ? 'channel' : 'conversation'}" data-target="${target}">
    <header>${brand}<nav aria-label="Ligação"><span class="call-where">${escapeHtml(name)}</span></nav></header>
    <main id="main-content" tabindex="-1">
      <h1>Ligação de voz</h1>
      <p class="error" role="alert" data-call-error hidden></p>
      <p class="call-status" role="status" data-call-status></p>
      <section data-call-setup aria-label="Antes de entrar">
        <p class="call-warning">O áudio vai direto de um computador ao outro, sem passar pelo servidor e sem gravação. Por isso, <strong>quem estiver na ligação pode ver o seu endereço IP</strong>.</p>
        <label>Microfone<select data-call-mic><option value="">Padrão do sistema</option></select></label>
        <button type="button" class="secondary" data-call-test>Testar microfone</button>
        <label class="call-level">Nível do microfone<meter min="0" max="1" value="0" data-call-level></meter></label>
        <button type="button" data-call-join>${icon('phone')}Entrar na ligação</button>
      </section>
      <section data-call-live hidden aria-label="Na ligação">
        <ul class="call-tiles" data-call-tiles aria-label="Participantes"></ul>
        <p class="hint" data-call-alone hidden>Só você por enquanto.</p>
        <div class="call-controls">
          <button type="button" data-call-mute aria-pressed="false" aria-keyshortcuts="M">Silenciar (M)</button>
          <button type="button" class="secondary" data-call-leave>Sair da ligação</button>
        </div>
        <div class="call-devices">
          <label>Microfone<select data-call-mic-live></select></label>
          <label data-call-output hidden>Saída de áudio<select></select></label>
        </div>
      </section>
    </main>
  </div>`, ['/call-voice.js', '/call.js']);
}
