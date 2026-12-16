import { lstat, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';

// Expurgo de backups antigos (LGPD fase 5, seção 10). Backup é cópia de dados pessoais: sem prazo ele guarda para sempre o que o titular pediu
// para apagar. Este módulo só decide e apaga ARQUIVOS DE BACKUP de um diretório indicado, nunca o banco nem o registro de exclusões.
// Regras de segurança: simulação por padrão (só --apply apaga); só arquivos comuns (links simbólicos e pastas são ignorados) cujo nome começa
// com o prefixo e termina numa extensão de backup conhecida; sempre preserva os N mais recentes (mesmo vencidos), para que um defeito de relógio
// ou de rotina nunca apague tudo; prazo mínimo de 7 dias; recusa a raiz do disco, caminho relativo e diretório que contenha o registro de
// exclusões (TALKBYTE_DELETION_LEDGER_FILE precisa ficar FORA do diretório de backup, senão um restore perderia as exclusões posteriores).
// PENDENTE_DE_VALIDACAO (jurídico e dono): o prazo de guarda dos backups, cópias externas (nuvem, fita) e a imutabilidade delas.
export const minBackupDays = 7;
export const defaultBackupDays = 35;
export const defaultKeep = 3;
export const backupExtensions = ['.dump', '.sql', '.sql.gz', '.tar', '.tar.gz', '.tgz', '.bak', '.backup', '.zst'] as const;

export class PruneError extends Error {}
export type PruneOptions = { dir: string; days?: number; keep?: number; prefix?: string; apply?: boolean; now?: number; ledgerFile?: string };
export type PruneResult = { examined: number; kept: number; expired: string[]; removed: string[]; dryRun: boolean };

const safePrefix = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

export async function pruneBackups(options: PruneOptions): Promise<PruneResult> {
  const days = options.days ?? defaultBackupDays;
  const keep = options.keep ?? defaultKeep;
  const prefix = options.prefix ?? 'talkbyte';
  if (!isAbsolute(options.dir)) throw new PruneError('Use um caminho absoluto para o diretório de backups.');
  const dir = resolve(options.dir);
  if (dir === parse(dir).root) throw new PruneError('Recusado: a raiz do disco não é um diretório de backups.');
  if (!Number.isInteger(days) || days < minBackupDays || days > 3650) throw new PruneError(`O prazo deve ser um inteiro de ${minBackupDays} a 3650 dias.`);
  if (!Number.isInteger(keep) || keep < 1 || keep > 1000) throw new PruneError('Manter de 1 a 1000 backups mais recentes.');
  if (!safePrefix.test(prefix)) throw new PruneError('Prefixo inválido (letras, números, ponto, hífen e sublinhado).');
  if (options.ledgerFile) {
    const inside = relative(dir, resolve(options.ledgerFile));
    if (inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)) throw new PruneError('Recusado: o registro de exclusões está dentro do diretório de backups. Mova-o para fora (TALKBYTE_DELETION_LEDGER_FILE).');
  }
  const lowered = prefix.toLowerCase();
  const files: { name: string; mtime: number }[] = [];
  for (const entry of await readdir(dir)) {
    const name = entry.toLowerCase();
    if (!name.startsWith(lowered) || !backupExtensions.some(extension => name.endsWith(extension))) continue;
    const info = await lstat(join(dir, entry));
    if (info.isFile() && !info.isSymbolicLink()) files.push({ name: entry, mtime: info.mtimeMs });
  }
  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  const cutoff = (options.now ?? Date.now()) - days * 86_400_000;
  const expired = files.slice(keep).filter(file => file.mtime < cutoff).map(file => file.name);
  const removed: string[] = [];
  if (options.apply) for (const name of expired) { await unlink(join(dir, name)); removed.push(name); }
  return { examined: files.length, kept: files.length - expired.length, expired, removed, dryRun: !options.apply };
}
