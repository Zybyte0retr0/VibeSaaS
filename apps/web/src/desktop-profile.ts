import path from 'node:path';

const flag = '--talkbyte-test-profile=';

type Api = Pick<typeof path, 'isAbsolute' | 'relative' | 'resolve' | 'sep'>;

// Perfil alternativo SÓ para testes automatizados. Sem o argumento ou a variável, devolve undefined e o app
// segue usando o perfil padrão do usuário (appData). Aceita apenas um diretório estritamente dentro do
// diretório temporário do sistema e já existente e vazio (criado pelo roteiro de teste). Caminhos já resolvidos
// por realpath pelo chamador, para links simbólicos não escaparem do tmp.
export function testProfile(argv: readonly string[], env: Record<string, string | undefined>, tmp: string,
  state: { real: (value: string) => string; isEmptyDirectory: (value: string) => boolean }, api: Api = path): string | undefined {
  const fromArgument = argv.find(item => item.startsWith(flag))?.slice(flag.length);
  const requested = fromArgument ?? env.TALKBYTE_TEST_PROFILE;
  if (requested === undefined) return undefined;
  if (!requested || !api.isAbsolute(requested)) throw new Error('O perfil de teste deve ser um caminho absoluto.');
  let directory: string;
  let root: string;
  try {
    directory = api.resolve(state.real(requested));
    root = api.resolve(state.real(tmp));
  } catch {
    throw new Error('O perfil de teste não existe. O roteiro de teste deve criá-lo vazio antes de abrir o app.');
  }
  const inside = api.relative(root, directory);
  if (!inside || inside.startsWith('..') || api.isAbsolute(inside)) {
    throw new Error('O perfil de teste deve ficar dentro da pasta temporária do sistema.');
  }
  if (!state.isEmptyDirectory(directory)) throw new Error('O perfil de teste deve ser um diretório vazio.');
  return directory;
}
