// Lado do processo principal para "Backups deste computador": formato fixo do que a página pode pedir e os textos das confirmações.
// Sem Electron, para poder ser testado. A página nunca envia nem recebe caminho: só um identificador de uma lista fechada.
import { backupIdPattern } from './backup.ts';
import type { Confirmation } from './desktop-bridge.ts';

export type BackupAction = { action: 'status' | 'create' | 'open' } | { action: 'restore'; value: string };

export function parseBackupAction(input: unknown): BackupAction | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const { action, value, ...rest } = input as Record<string, unknown>;
  if (Object.keys(rest).length) return undefined;
  if ((action === 'status' || action === 'create' || action === 'open') && value === undefined) return { action };
  if (action === 'restore' && typeof value === 'string' && backupIdPattern.test(value)) return { action, value };
  return undefined;
}

export const backupDate = (createdAt: string) => new Date(createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export const restoreWarning = 'O TalkByte fecha, troca o banco e reabre. O banco atual não é apagado: fica guardado. ' +
  'O que foi escrito depois dessa data deixa de aparecer. Senha e verificação em duas etapas voltam a ser as daquela data. ' +
  'Todas as sessões, celulares, computadores ligados, passkeys e convites em aberto são desconectados. ' +
  'Quem foi removido de um workspace depois dessa data volta a ter acesso.';

export function restoreConfirmation(createdAt: string, keyWarning: boolean): Confirmation {
  return {
    title: 'Restaurar este backup?',
    intro: `Backup de ${backupDate(createdAt)}. ${restoreWarning}` +
      (keyWarning ? ' ATENÇÃO: a chave deste computador não abre os segredos deste backup; a verificação em duas etapas ficará indisponível.' : ''),
    accept: 'Restaurar e reabrir', reject: 'Cancelar', height: 420
  };
}

export type RestoreOutcome = {
  keyWarning: boolean; missingImages: number; resurrectedAccounts: number; previousReadable: boolean;
};

export function restoreSummary(done: RestoreOutcome) {
  return [
    'Entre de novo com a sua senha.',
    done.previousReadable ? '' : 'O banco anterior não abriu: algo excluído há pouco pode ter voltado.',
    done.missingImages ? `Publicações que ficaram sem o print: ${done.missingImages}.` : '',
    done.resurrectedAccounts ? `Contas excluídas que não puderam ser apagadas de novo: ${done.resurrectedAccounts}.` : '',
    done.keyWarning ? 'A verificação em duas etapas está indisponível: a chave deste computador não é a do backup.' : ''
  ].filter(Boolean).join('\n');
}
