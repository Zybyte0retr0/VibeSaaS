import { execFileSync } from 'node:child_process';
import { access, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const entry = new URL('../../dist/apps/web/src/main.js', import.meta.url);
const require = createRequire(new URL('../../package.json', import.meta.url));
const host = '127.0.0.1';

const usage = `Uso: inicializador [start|doctor|setup|repair] [--port PORTA]
  start   Inicia o servidor local. Use Ctrl+C para encerrar.
  doctor  Verifica Node.js, build, dependências e disponibilidade da porta.
  setup   Instala as dependências bloqueadas pelo lockfile.
  repair  Reinstala as dependências usando o mesmo lockfile.
A porta padrão é 3000. A instalação não modifica o banco local.`;

function options(args) {
  let [action = 'start', ...rest] = args;
  if (action.startsWith('--port')) {
    rest = args;
    action = 'start';
  }
  if (!['start', 'doctor', 'setup', 'repair'].includes(action) ||
      (rest.length && (rest.length !== 2 || rest[0] !== '--port' || action === 'setup' || action === 'repair'))) {
    throw new Error(usage);
  }
  if (action === 'setup' || action === 'repair') return { action };
  const portText = rest[1] ?? process.env.PORT ?? '3000';
  const port = Number(portText);
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) {
    throw new Error('Informe uma porta entre 1 e 65535 com --port PORTA.');
  }
  return { action, port };
}

async function requirements() {
  try {
    await access(entry);
  } catch {
    throw new Error('Servidor compilado ausente. Use o pacote de prévia completo ou execute npm run build no checkout.');
  }
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const installed = join(await realpath(root), 'node_modules');
  for (const name of Object.keys(manifest.dependencies)) {
    try {
      const path = relative(join(installed, name), require.resolve(name));
      if (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)) continue;
    } catch {
      // Treat a missing local package the same way as a resolution outside this installation.
    }
    throw new Error('Dependências locais ausentes. Execute o inicializador com setup.');
  }
}

function verifyPort(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', error => {
      reject(new Error(error.code === 'EADDRINUSE'
        ? `Porta ${port} já em uso. Escolha outra com --port PORTA.`
        : `Não foi possível usar a porta ${port} (${error.code ?? 'erro de rede'}).`));
    });
    probe.listen(port, host, () => probe.close(error => error ? reject(error) : resolve()));
  });
}

async function install() {
  const args = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  try {
    if (process.platform === 'win32') {
      // Official Windows Node.js distributions install npm next to node.exe.
      // Call the JS entry directly to avoid reparsing arguments through cmd.exe.
      const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      await access(npm);
      execFileSync(process.execPath, [npm, ...args], { cwd: root, stdio: 'inherit' });
    } else {
      execFileSync('npm', args, { cwd: root, stdio: 'inherit' });
    }
  } catch {
    throw new Error('A instalação não pôde ser concluída. Verifique npm, acesso ao registro e permissões locais.');
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
  } else {
    if (Number(process.versions.node.split('.')[0]) < 24) {
      throw new Error('É necessário Node.js 24 ou posterior com npm.');
    }
    const { action, port } = options(args);
    if (action === 'setup' || action === 'repair') {
      await install();
      await requirements();
      console.log('Dependências instaladas. Execute o inicializador com doctor.');
    } else {
      await verifyPort(port);
      await requirements();
      if (action === 'doctor') {
        console.log(`Node.js ${process.versions.node}, build e dependências locais disponíveis. Porta ${port} livre em ${host}.`);
      } else {
        process.chdir(root);
        process.env.HOST = host;
        process.env.PORT = String(port);
        console.log(`Abra http://${host}:${port} no navegador após a mensagem de inicialização.`);
        await import(entry);
      }
    }
  }
} catch (error) {
  console.error(`TalkByte: ${error.message}`);
  process.exitCode = 1;
}
