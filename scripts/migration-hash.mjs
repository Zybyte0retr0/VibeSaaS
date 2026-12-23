import { createHash } from 'node:crypto';

// Fim de linha normalizado: o mesmo SQL tem o mesmo hash no Windows e no Linux.
export const sqlHash = sql => createHash('sha256').update(sql.replaceAll('\r\n', '\n'), 'utf8').digest('hex');
