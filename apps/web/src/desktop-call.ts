// Decisões de janela e permissão do app de computador para a ligação de voz, sem Electron aqui (testável). Regra: só a janela
// `/call/room` da origem local pode existir além da principal, e só ela recebe microfone. Câmera, tela e todo o resto: negados.

export function callWindowUrl(url: string | undefined, origin: string | undefined) {
  if (!url || !origin) return false;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  return parsed.origin === origin && !parsed.username && !parsed.password && parsed.pathname === '/call/room';
}

export type PermissionAsk = {
  permission: string;
  /** Veio de uma janela aberta por setWindowOpenHandler para a ligação (nunca a principal). */
  callWindow: boolean;
  mainFrame: boolean;
  requestingUrl: string | undefined;
  /** getUserMedia: o que foi pedido ('audio', 'video'). No "check" do Electron vem um único tipo. */
  mediaTypes?: readonly string[];
};

export function allowPermission(ask: PermissionAsk, origin: string | undefined) {
  if (!ask.mainFrame || !origin || !ask.requestingUrl) return false;
  // Como antes: notificações só para a página local.
  if (ask.permission === 'notifications') return ask.requestingUrl.startsWith(origin + '/');
  return ask.permission === 'media' && ask.callWindow && callWindowUrl(ask.requestingUrl, origin)
    && ask.mediaTypes?.length === 1 && ask.mediaTypes[0] === 'audio';
}
