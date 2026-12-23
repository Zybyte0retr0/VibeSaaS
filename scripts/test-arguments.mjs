// Cada arquivo de teste é um processo com seu próprio banco PGlite (centenas de MB). O padrão do Node (núcleos - 1)
// esgota a memória de um PC comum, então o padrão é metade dos núcleos, um processo a cada 4 GB e no máximo 4.
// Ajuste: npm test -- --test-concurrency=N
export function testArguments(extra, cores, memory) {
  const options = extra.filter(item => item.startsWith('-'));
  const files = extra.filter(item => !item.startsWith('-'));
  if (!options.some(item => item.startsWith('--test-concurrency'))) {
    const safe = Math.max(1, Math.min(4, Math.floor(cores / 2), Math.round(memory / 2 ** 32)));
    options.push('--test-concurrency=' + safe);
  }
  return [...options, ...(files.length ? files : ['tests/*.test.ts'])];
}
