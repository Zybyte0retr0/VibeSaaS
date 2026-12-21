import { spawnSync } from 'node:child_process';

// LGPD-092: o Bridge deve rodar como usuário comum. Só detecta e avisa; nunca tenta elevar nem baixar privilégio.
// 'elevated' = root no Linux/macOS ou Prompt de Comando como Administrador no Windows. 'unknown' = não foi possível checar.
export function privilegeState(options = {}) {
  const { platform = process.platform, probe = windowsProbe } = options;
  const uid = 'uid' in options ? options.uid : process.getuid?.();
  if (platform === 'win32') {
    const answer = probe();
    return answer === true ? 'elevated' : answer === false ? 'normal' : 'unknown';
  }
  return typeof uid === 'number' ? (uid === 0 ? 'elevated' : 'normal') : 'unknown';
}

// fltmc só funciona em sessão elevada. Sem shell, sem argumentos do usuário, com tempo limite curto.
function windowsProbe() {
  const root = process.env.SystemRoot;
  if (!root) return undefined;
  const result = spawnSync(`${root}\\System32\\fltmc.exe`, [], { stdio: 'ignore', timeout: 3000, windowsHide: true });
  return result.error ? undefined : result.status === 0;
}

export const elevatedWarning = 'Aviso: este processo está elevado (administrador ou root). O Bridge não precisa disso. Feche e abra um terminal comum.';
