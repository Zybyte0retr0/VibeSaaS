// Janela da ligação de voz (docs/LIGACAO.md): WebRTC nativo em malha, só áudio, negociação "perfect negotiation".
// O servidor só diz quem está e repassa a sinalização. Nada é gravado; nenhum SDP ou candidato vai para o console.
{
  const root = document.querySelector('[data-call-room]');
  const $ = name => root?.querySelector(`[data-call-${name}]`);
  const voice = window.talkbyteVoice;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // Vale a preferência do sistema e a de Aparência deste dispositivo.
  const calm = () => reduced.matches || document.documentElement.dataset.motion === 'reduce';
  const reasons = {
    replaced: 'Você entrou na ligação em outra janela. Esta foi encerrada.',
    revoked: 'Você não tem mais acesso a esta ligação.',
    lost: 'Sua sessão terminou. Entre de novo no TalkByte.'
  };

  let audio;            // AudioContext, criado no primeiro clique
  let local;            // MediaStream do microfone
  let mine;             // medidor do próprio microfone
  let session;          // { peer, iceServers, stream, beat }
  let muted = false;
  let outputId = '';
  const peers = new Map();

  const say = text => { $('status').textContent = text; };
  const fail = text => { const box = $('error'); box.textContent = text; box.hidden = !text; };

  function micError(error) {
    if (!navigator.mediaDevices?.getUserMedia) return 'O navegador só libera o microfone em endereço https ou neste computador (localhost).';
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'Permissão do microfone negada. Libere o microfone para este endereço (no navegador e no sistema) e tente de novo.';
    if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'Nenhum microfone encontrado. Ligue um microfone e tente de novo.';
    return 'Não foi possível usar o microfone. Feche outros programas que o estejam usando e tente de novo.';
  }

  // Medidor de um fluxo: só analisa; não toca nem grava.
  function meter(stream) {
    const source = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const detect = voice.detector();
    return {
      level: () => (analyser.getFloatTimeDomainData(samples), voice.rms(samples)),
      speaking: (level, silent) => detect(level, performance.now(), silent),
      stop: () => source.disconnect()
    };
  }

  async function microphone(deviceId) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('indisponível');
    audio ??= new AudioContext();
    void audio.resume();
    const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {})
    } });
    const track = stream.getAudioTracks()[0];
    track.enabled = !muted;
    for (const [id, peer] of peers) await peer.sender?.replaceTrack(track).catch(() => say('Não foi possível trocar o microfone para ' + peers.get(id).name + '.'));
    local?.getTracks().forEach(item => item.stop());
    mine?.stop();
    local = stream;
    mine = meter(stream);
    track.addEventListener('ended', () => { if (local === stream) fail('O microfone foi desconectado. Escolha outro.'); });
    await devices();
  }

  async function devices() {
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const current = local?.getAudioTracks()[0]?.getSettings().deviceId ?? '';
    const fill = (select, kind, chosen, fallback) => {
      const options = list.filter(item => item.kind === kind && item.deviceId && item.deviceId !== 'default')
        .map((item, index) => new Option(item.label || `${fallback} ${index + 1}`, item.deviceId));
      select.replaceChildren(new Option('Padrão do sistema', ''), ...options);
      select.value = options.some(item => item.value === chosen) ? chosen : '';
    };
    fill($('mic'), 'audioinput', current, 'Microfone');
    fill($('mic-live'), 'audioinput', current, 'Microfone');
    if ('setSinkId' in HTMLMediaElement.prototype && list.some(item => item.kind === 'audiooutput' && item.deviceId)) {
      fill($('output').querySelector('select'), 'audiooutput', outputId, 'Saída');
      $('output').hidden = false;
    }
  }

  async function withMicrophone(deviceId) {
    fail('');
    try { await microphone(deviceId); return true; }
    catch (error) { fail(micError(error)); return false; }
  }

  async function post(path, fields) {
    return fetch(path, { method: 'POST', body: new URLSearchParams(fields) });
  }

  // ---- Participantes ----
  function avatar(person) {
    const span = document.createElement('span');
    span.className = 'avatar';
    span.setAttribute('aria-hidden', 'true');
    const initial = () => { span.textContent = (Array.from(person.name)[0] ?? '').toUpperCase(); };
    if (!person.photo) { initial(); return span; }
    const base = '/avatars/' + encodeURIComponent(person.account);
    const version = '?v=' + encodeURIComponent(person.photo.v);
    const image = document.createElement('img');
    image.alt = '';
    image.width = image.height = 64;
    image.loading = 'lazy';
    image.src = base + version;
    image.addEventListener('error', () => {
      // A animada falhou: volta para a parada. A parada falhou: inicial.
      if (image.dataset.still && image.getAttribute('src') !== image.dataset.still) {
        delete image.dataset.animated;
        image.src = image.dataset.still;
      } else initial();
    });
    if (person.photo.animated) {
      image.dataset.still = base + version;
      image.dataset.animated = base + '/animated' + version;
      // Carregada antes, para não piscar na primeira fala.
      span.preload = new Image();
      if (!calm()) span.preload.src = image.dataset.animated;
    }
    span.append(image);
    return span;
  }

  function tile(person, self) {
    const item = document.createElement('li');
    item.className = 'call-tile';
    item.dataset.peer = person.peer;
    item.dataset.account = person.account;
    const name = document.createElement('strong');
    name.textContent = person.name + (self ? ' (você)' : '');
    const muteText = document.createElement('span');
    muteText.className = 'call-muted';
    const talking = document.createElement('span');
    talking.className = 'call-talking';
    const connection = document.createElement('span');
    connection.className = 'call-connection';
    item.append(avatar(person), name, muteText, talking, connection);
    $('tiles').append(item);
    return item;
  }

  function showMuted(element, value) {
    element.querySelector('.call-muted').textContent = value ? 'mudo' : '';
  }

  // Sem aria-live: o leitor de tela encontra "falando" ao passar pelo participante, sem anúncio a cada fala.
  function showSpeaking(element, value) {
    if (element.classList.contains('speaking') === value && !(value && calm())) return;
    element.classList.toggle('speaking', value);
    element.querySelector('.call-talking').textContent = value ? 'falando' : '';
    const image = element.querySelector('img[data-animated]');
    if (!image) return;
    const wanted = value && !calm() ? image.dataset.animated : image.dataset.still;
    if (image.getAttribute('src') !== wanted) image.setAttribute('src', wanted);
  }

  const alone = () => { $('alone').hidden = peers.size > 0; };

  function addPeer(person) {
    if (peers.has(person.peer) || person.peer === session.peer) return;
    const element = tile(person);
    const pc = new RTCPeerConnection({ iceServers: session.iceServers });
    const peer = {
      id: person.peer, name: person.name, element, pc, muted: person.muted, polite: session.peer < person.peer,
      making: false, ignoring: false, queue: Promise.resolve(), since: performance.now(), player: new Audio(), meter: undefined
    };
    peers.set(peer.id, peer);
    showMuted(element, peer.muted);
    const status = text => { element.querySelector('.call-connection').textContent = text; };
    status('conectando…');
    peer.player.autoplay = true;
    const volume = document.createElement('input');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '100';
    volume.value = '100';
    volume.addEventListener('input', () => { peer.player.volume = volume.value / 100; });
    const label = document.createElement('label');
    label.className = 'call-volume';
    label.textContent = 'Volume de ' + person.name;
    label.append(volume);
    element.append(label);

    peer.sender = pc.addTrack(local.getAudioTracks()[0], local);
    pc.ontrack = ({ track, streams }) => {
      const stream = streams[0] ?? new MediaStream([track]);
      peer.player.srcObject = stream;
      if (outputId) void peer.player.setSinkId?.(outputId).catch(() => {});
      void peer.player.play().catch(() => say('Clique na página para ouvir o áudio.'));
      peer.meter?.stop();
      peer.meter = meter(stream);
    };
    pc.onnegotiationneeded = async () => {
      try {
        peer.making = true;
        await pc.setLocalDescription();
        send(peer, 'description', pc.localDescription);
      } catch { /* o ICE restart tenta de novo */ } finally { peer.making = false; }
    };
    pc.onicecandidate = ({ candidate }) => { if (candidate) send(peer, 'candidate', candidate.toJSON()); };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      element.dataset.state = state;
      peer.since = performance.now();
      if (state === 'connected') { status('conectado'); peer.failed = false; }
      else if (state === 'failed') {
        status('não conectou');
        if (!peer.failed) fail(`Não foi possível conectar com ${peer.name}. Em redes diferentes é preciso um servidor TURN (peça a quem administra o TalkByte).`);
        peer.failed = true;
        pc.restartIce();
      } else if (state === 'disconnected') status('reconectando…');
    };
    alone();
  }

  function removePeer(id) {
    const peer = peers.get(id);
    if (!peer) return;
    peers.delete(id);
    peer.pc.close();
    peer.meter?.stop();
    peer.player.srcObject = null;
    peer.element.remove();
    alone();
  }

  // Sinalização em fila: a ordem das ofertas e candidatos importa.
  let outbox = Promise.resolve();
  function send(peer, type, data) {
    const current = session;
    const body = JSON.stringify(data);
    outbox = outbox.then(async () => {
      if (session !== current || peers.get(peer.id) !== peer) return;
      const fields = { peer: current.peer, to: peer.id, type, data: body };
      const response = await post('/call/signal', fields).catch(() => undefined);
      if (!response || response.status >= 500 || response.status === 429) {
        await new Promise(done => setTimeout(done, 1000));
        if (session === current) await post('/call/signal', fields).catch(() => {});
      }
    });
  }

  function receive(data) {
    const peer = peers.get(data.from);
    if (!peer) return;
    const { pc } = peer;
    peer.queue = peer.queue.then(async () => {
      if (data.description) {
        const collision = data.description.type === 'offer' && (peer.making || pc.signalingState !== 'stable');
        peer.ignoring = !peer.polite && collision;
        if (peer.ignoring || (data.description.type === 'answer' && pc.signalingState !== 'have-local-offer')) return;
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await pc.setLocalDescription();
          send(peer, 'description', pc.localDescription);
        }
      } else if (data.candidate) {
        await pc.addIceCandidate(data.candidate).catch(error => { if (!peer.ignoring) throw error; });
      }
    }).catch(() => {});
  }

  // ---- Entrar, acompanhar e sair ----
  async function enter() {
    const fields = { [root.dataset.kind]: root.dataset.target };
    const response = await post('/call/join?workspace=' + encodeURIComponent(root.dataset.workspace), fields).catch(() => undefined);
    if (!response?.ok) {
      finish(response ? await response.text() : 'Sem conexão com o servidor.');
      return;
    }
    const joined = await response.json();
    session = { peer: joined.peer, iceServers: joined.iceServers };
    $('setup').hidden = true;
    $('live').hidden = false;
    const self = tile(joined.self, true);
    self.dataset.self = '1';
    session.self = self;
    showMuted(self, muted);
    if (muted) void post('/call/mute', { peer: session.peer, muted: '1' });
    for (const person of joined.participants) addPeer(person);
    alone();
    listen(session);
    session.beat = setInterval(() => void beat(), 10_000);
    say('Você entrou na ligação.');
    $('mute').focus();
  }

  function listen(current) {
    const stream = new LiveSource('/call/events?peer=' + encodeURIComponent(current.peer));
    current.stream = stream;
    const on = (type, handle) => stream.addEventListener(type, event => { if (session === current) handle(JSON.parse(event.data)); });
    on('roster', ({ participants }) => {
      const here = new Set(participants.map(item => item.peer));
      for (const id of [...peers.keys()]) if (!here.has(id)) removePeer(id);
      for (const person of participants) {
        addPeer(person);
        const peer = peers.get(person.peer);
        peer.muted = person.muted;
        showMuted(peer.element, person.muted);
      }
    });
    on('joined', person => { if (!peers.has(person.peer)) say(person.name + ' entrou.'); addPeer(person); });
    on('left', ({ peer }) => { const found = peers.get(peer); if (found) say(found.name + ' saiu.'); removePeer(peer); });
    on('state', ({ peer, muted: value }) => {
      const found = peers.get(peer);
      if (!found) return;
      found.muted = value;
      showMuted(found.element, value);
    });
    on('signal', receive);
    on('declined', ({ name }) => say(name + ' recusou a chamada.'));
    on('bye', ({ reason }) => { if (reasons[reason]) finish(reasons[reason]); else void beat(); });
    stream.onerror = () => {
      if (session !== current) return;
      say('Reconectando ao servidor…');
      // Recusado (servidor reiniciado ou participação vencida): o sinal de vida diz o que houve.
      if (stream.readyState === 2) void beat();
    };
    stream.addEventListener('open', () => { if (session === current && $('status').textContent === 'Reconectando ao servidor…') say('Conectado.'); });
  }

  let beating = false;
  async function beat() {
    const current = session;
    if (!current || beating) return;
    beating = true;
    try {
      const response = await post('/call/alive', { peer: current.peer }).catch(() => undefined);
      if (session !== current || !response) return;
      if (response.status === 401) return finish(reasons.lost);
      if (!response.ok) return;
      const { gone } = await response.json();
      if (!gone) {
        if (current.stream.readyState === 2) listen(current);
        return;
      }
      if (reasons[gone]) return finish(reasons[gone]);
      // Reentrada: o servidor esqueceu (reinício ou silêncio longo). O microfone continua aberto.
      drop();
      say('Reconectando…');
      await enter();
    } finally {
      beating = false;
    }
  }

  // Desfaz a participação (sem fechar o microfone).
  function drop() {
    const current = session;
    if (!current) return;
    session = undefined;
    clearInterval(current.beat);
    current.stream?.close();
    for (const id of [...peers.keys()]) removePeer(id);
    $('tiles').replaceChildren();
  }

  function finish(message) {
    drop();
    local?.getTracks().forEach(track => track.stop());
    mine?.stop();
    local = mine = undefined;
    $('live').hidden = true;
    $('setup').hidden = false;
    $('join').disabled = false;
    $('level').value = 0;
    say('');
    if (message) say(message);
  }

  function toggleMute() {
    if (!session) return;
    muted = !muted;
    local?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    $('mute').setAttribute('aria-pressed', String(muted));
    $('mute').textContent = muted ? 'Ativar microfone (M)' : 'Silenciar (M)';
    showMuted(session.self, muted);
    if (muted) showSpeaking(session.self, false);
    void post('/call/mute', { peer: session.peer, muted: muted ? '1' : '0' });
  }

  if (root) {
    if (!window.RTCPeerConnection) fail('Este navegador não faz ligação de voz.');
    else if (!navigator.mediaDevices?.getUserMedia) fail(micError());
    $('test').addEventListener('click', () => void withMicrophone($('mic').value));
    $('join').addEventListener('click', async () => {
      $('join').disabled = true;
      say('Entrando…');
      if (await withMicrophone($('mic').value)) await enter();
      else { say(''); $('join').disabled = false; }
    });
    $('mic').addEventListener('change', () => { if (local) void withMicrophone($('mic').value); });
    $('mic-live').addEventListener('change', () => void withMicrophone($('mic-live').value));
    $('output').querySelector('select').addEventListener('change', event => {
      outputId = event.target.value;
      for (const peer of peers.values()) void peer.player.setSinkId(outputId).catch(() => fail('Não foi possível usar essa saída de áudio.'));
    });
    $('mute').addEventListener('click', toggleMute);
    $('leave').addEventListener('click', () => {
      if (session) void post('/call/leave', { peer: session.peer });
      finish('Você saiu da ligação.');
      $('join').focus();
    });
    document.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'm' || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      if (event.target.closest?.('input:not([type="range"]), textarea, select, [contenteditable]')) return;
      toggleMute();
    });
    // Um clique libera o áudio que o navegador tenha segurado.
    document.addEventListener('click', () => {
      void audio?.resume();
      for (const peer of peers.values()) if (peer.player.paused && peer.player.srcObject) void peer.player.play().catch(() => {});
    });
    window.addEventListener('pagehide', () => {
      // keepalive: o pedido de saída segue mesmo com a janela fechando.
      if (session) void fetch('/call/leave', { method: 'POST', keepalive: true, body: new URLSearchParams({ peer: session.peer }) });
      finish('');
    });
    navigator.mediaDevices?.addEventListener('devicechange', () => { if (local) void devices(); });
    reduced.addEventListener('change', () => { for (const image of root.querySelectorAll('img[data-animated]')) image.src = image.dataset.still; });

    setInterval(() => {
      if (!mine) return;
      const level = mine.level();
      $('level').value = Math.min(1, level * 6);
      if (!session) return;
      showSpeaking(session.self, mine.speaking(level, muted));
      for (const peer of peers.values()) {
        if (peer.meter) showSpeaking(peer.element, peer.meter.speaking(peer.meter.level(), peer.muted));
        // Sem conectar há 10 s: reenvia a oferta que ficou sem resposta ou reinicia o ICE.
        if (peer.pc.connectionState !== 'connected' && performance.now() - peer.since > 10_000) {
          peer.since = performance.now();
          if (peer.pc.signalingState === 'have-local-offer') send(peer, 'description', peer.pc.localDescription);
          else peer.pc.restartIce();
        }
      }
    }, 60);
  }
}
