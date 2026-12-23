// Prontidão: uma consulta ao banco, com as chamadas simultâneas juntas e o sucesso guardado por pouco tempo, para que
// sondas frequentes não virem carga. Falha não é guardada: a recuperação aparece na chamada seguinte.
export function readiness(check: () => Promise<unknown>, ttlMs = 1000, now = () => performance.now()) {
  let okUntil = -Infinity;
  let pending: Promise<void> | undefined;
  return () => {
    if (now() < okUntil) return Promise.resolve();
    pending ??= check().then(() => { okUntil = now() + ttlMs; }).finally(() => { pending = undefined; });
    return pending;
  };
}
