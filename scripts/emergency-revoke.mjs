// Revogação emergencial pela linha de comando (LGPD, seção 13), para quando o aplicativo não está acessível. Equivale à tela de
// Configurações > Privacidade > Revogação emergencial, sem sessão de responsável: quem tem acesso ao servidor e ao banco já está fora do produto.
// Uso: node scripts/emergency-revoke.mjs (--account ID | --all) --confirm "REVOGAR <8 primeiros do id>|REVOGAR TODAS" [--passkeys] [--incident INC-AAAA-XXXXXXXX]
//   Banco: TALKBYTE_DATA (PGlite) ou TALKBYTE_PG_SOCKET + PGDATABASE + PGUSER (PostgreSQL), como o servidor. Pare o servidor antes (PGlite).
//   Faz o mesmo que a tela: sessões, dispositivos lembrados, logins pendentes, dispositivos do Bridge e (só com --account e --passkeys) passkeys.
//   Não troca senhas. Registra emergency.revoke na trilha (sem ator, pois não há sessão) e, com --incident, o evento na linha do tempo.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { openDatabase } from '../apps/web/src/database.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { recordAuditStrict } from '../apps/web/src/audit.ts';
import { expectedPhrase, nilActor, revokeEverything, summary } from '../apps/web/src/emergency.ts';
import { addEvent } from '../apps/web/src/incidents.ts';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const account = value('--account')?.trim().toLowerCase();
const all = flag('--all');
const fail = message => { console.error(message); process.exit(2); };
if (all === Boolean(account)) fail('Informe exatamente um: --account ID ou --all.');
if (account && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(account)) fail('Id de conta inválido (use o id inteiro).');
if (flag('--passkeys') && !account) fail('--passkeys só vale com --account.');
const phrase = expectedPhrase(account);
if (value('--confirm') !== phrase) fail(`Confirmação ausente ou errada. Use --confirm "${phrase}".`);
const incident = value('--incident')?.trim().toUpperCase();
if (incident && !/^INC-[0-9]{4}-[A-Z0-9]{8}$/.test(incident)) fail('Código de incidente inválido.');

const path = resolve(serverData(process.env, process.platform, homedir()));
const socket = process.env.TALKBYTE_PG_SOCKET;
// Um caminho errado criaria um banco vazio e o comando responderia como se tivesse tratado o banco de verdade.
if (socket === undefined && !existsSync(join(path, 'PG_VERSION'))) {
  console.error(`Não há banco do TalkByte em ${path}. Defina TALKBYTE_DATA com o mesmo caminho usado pelo servidor.`);
  process.exit(2);
}
const db = socket === undefined ? await openDatabase(path, { keyDir: dirname(path) })
  : await (await import('../apps/web/src/postgres.ts')).openPostgres(socket, process.env.PGDATABASE ?? '', process.env.PGUSER ?? '', { keyDir: dirname(path) });
let code = 0;
try {
  const counts = await db.transaction(async tx => {
    if (account && !(await tx.query('SELECT 1 FROM account WHERE id = $1 AND removed_at IS NULL', [account])).rows.length) throw new Error('Conta não encontrada.');
    const done = await revokeEverything(tx, { account, passkeys: flag('--passkeys') });
    if (incident) {
      const { rows: [found] } = await tx.query("SELECT id FROM incident WHERE code = $1 AND workspace_id IS NULL AND status = 'open' FOR SHARE", [incident]);
      if (!found) throw new Error('Incidente em aberto da plataforma não encontrado.');
      await addEvent(tx, found.id, nilActor, 'revocation', account ? 'account' : 'all', `${summary(done)} (linha de comando)`);
    }
    await recordAuditStrict(tx, { action: 'emergency.revoke', targetKind: account ? 'account' : 'platform', targetRef: account });
    return done;
  });
  console.log(`Revogação concluída: ${summary(counts)}; ${counts.challenges} logins pendentes e ${counts.pairings} pareamentos apagados.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falha na revogação.');
  code = 1;
} finally {
  await db.close();
}
process.exitCode = code;
