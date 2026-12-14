import type { Database } from './database.ts';
import { denyConflict, lockSession } from './access-lock.ts';

export const themes = {
  classic: { name: 'TalkByte', canvas: '#09090B', detail: 'Preto, amarelo e vermelho' },
  light: { name: 'Claro', canvas: '#FFFFFF', detail: 'Branco e preto' },
  orbit: { name: 'Órbita', canvas: '#110F21', detail: 'Violeta e lavanda' },
  ocean: { name: 'Atlântico', canvas: '#071625', detail: 'Azul profundo e turquesa' },
  graphite: { name: 'Grafite', canvas: '#17181B', detail: 'Cinza neutro e âmbar' },
  midnight: { name: 'Meia-noite', canvas: '#0B1020', detail: 'Azul-marinho e ciano' },
  contrast: { name: 'Alto contraste', canvas: '#000000', detail: 'Preto puro, branco e amarelo forte' },
  terminal: { name: 'Terminal', canvas: '#000000', detail: 'Preto puro, fonte monoespaçada e amarelo' },
  system: { name: 'Seguir o sistema', canvas: '#09090B', detail: 'Claro ou TalkByte, conforme o aparelho' }
} as const;
export type Theme = keyof typeof themes;

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && Object.hasOwn(themes, value);
}

export function saveTheme(db: Database, account: string, sessionHash: string, theme: Theme) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, sessionHash)) return false;
    await tx.query('SELECT id FROM account WHERE id=$1 FOR UPDATE', [account]);
    const saved = await tx.query(`UPDATE account SET theme=$3 WHERE id=$1 AND EXISTS (
      SELECT FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp()
    )`, [account, sessionHash, theme]);
    return !!saved.affectedRows;
  }).catch(denyConflict(false));
}
