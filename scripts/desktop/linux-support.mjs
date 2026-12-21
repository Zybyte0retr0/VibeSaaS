import { accessSync, constants, existsSync } from 'node:fs';
import { join } from 'node:path';

export const softwareFlag = '--talkbyte-software-render';

// Modo de GPU: TALKBYTE_GPU=auto (padrão), software (sem GPU desde o início) ou hardware (nunca cai para software).
export function gpuMode(env) {
  const value = (env.TALKBYTE_GPU ?? 'auto').toLowerCase();
  return ['auto', 'software', 'hardware'].includes(value) ? value : 'auto';
}

// Decide se esta execução já deve usar renderização por software.
// `marked` é verdadeiro quando uma execução anterior perdeu o processo de GPU e gravou o marcador no perfil.
export function useSoftware({ env, argv, marked }) {
  const mode = gpuMode(env);
  if (mode === 'hardware') return false;
  return mode === 'software' || argv.includes(softwareFlag) || marked === true;
}

// Falhas do processo de GPU que justificam trocar para software e reabrir uma vez.
export function gpuFailure(details) {
  return details?.type === 'GPU' && ['crashed', 'launch-failed', 'abnormal-exit', 'killed', 'oom'].includes(details.reason);
}

// Primeiro abridor de links disponível no PATH (xdg-open e equivalentes). Sem ele, o app só mostra o endereço.
export function findOpener(env, exists = existsSync, executable = path => { accessSync(path, constants.X_OK); return true; }) {
  for (const dir of (env.PATH ?? '').split(':')) {
    if (!dir) continue;
    for (const name of ['xdg-open', 'gio', 'kde-open', 'exo-open']) {
      const path = join(dir, name);
      try { if (exists(path) && executable(path)) return path; } catch { /* não executável */ }
    }
  }
  return undefined;
}

// Só endereços http(s) sem credenciais embutidas saem do app, e só depois de a pessoa confirmar.
export function externalTarget(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
