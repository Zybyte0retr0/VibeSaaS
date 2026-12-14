// Processo falso que simula o protocolo do media-session.ps1 (somente para testes).
import { createInterface } from 'node:readline';
const mode = process.argv[2];
const send = object => process.stdout.write(JSON.stringify(object) + '\n');
setTimeout(() => { if (mode !== 'never') send({ ready: true }); }, mode === 'slow' ? 300 : 0);
createInterface({ input: process.stdin }).on('line', line => {
  const { id, action } = JSON.parse(line);
  const reply = () => send({ id, state: 'ok', playback: 'Playing', title: action, artists: [] });
  if (mode === 'die' && action === 'next') process.exit(1);
  if (mode === 'giant') return process.stdout.write('x'.repeat(20000) + '\n');
  if (mode === 'order') {
    send({ id: 9999, state: 'ok', title: 'intruso' });
    return void setTimeout(reply, action === 'status' ? 200 : 0);
  }
  reply();
});
