// Inventário dos cookies do TalkByte (LGPD seções 1 e 8). Fonte única: a central de privacidade lista estes itens e tests/cookies.test.ts prova
// que nenhuma resposta do servidor define cookie fora desta lista e que não há script, pixel ou fonte de terceiros nos assets.
// Todos são ESTRITAMENTE NECESSÁRIOS: sem eles não há login nem segurança. Por isso não existe banner de consentimento nem opção de recusar:
// o consentimento só é exigido para cookies opcionais (estatística, publicidade, rastreamento), e o TalkByte não usa nenhum. Se um dia
// houver cookie opcional, ele entra aqui com a finalidade e passa a ter escolha prévia na central antes de ser definido.
// O prefixo __Host- vale em https (Secure, Path=/, sem Domain). Todos são HttpOnly, de primeira parte e sem dado pessoal legível: guardam um
// valor aleatório de 256 bits, e o servidor guarda só o hash.

export type CookieInfo = { name: string; pattern: RegExp; purpose: string; duration: string; flags: string; when: string };

export const cookieInventory: CookieInfo[] = [
  { name: 'tb_session', pattern: /^(?:__Host-)?tb_session$/, purpose: 'Mantém você conectado depois do login e prova que as requisições são suas.', duration: 'Até 24 horas, ou até você sair; o valor é trocado a cada 6 horas.',
    flags: 'HttpOnly, SameSite=Lax', when: 'Ao entrar na conta.' },
  { name: 'tb_login', pattern: /^(?:__Host-)?tb_login$/, purpose: 'Guarda o login pendente entre a senha e o código da verificação em duas etapas.', duration: '5 minutos, ou até o código ser aceito.',
    flags: 'HttpOnly, SameSite=Strict', when: 'Só se a conta tem verificação em duas etapas.' },
  { name: 'tb_td_…', pattern: /^(?:__Host-)?tb_td_[0-9a-f]{16}$/, purpose: 'Lembra este navegador para dispensar o código da verificação em duas etapas no login (um cookie por conta).', duration: '30 dias, ou até você remover o dispositivo.',
    flags: 'HttpOnly, SameSite=Strict', when: 'Só se você marcar "Lembrar este dispositivo".' }
];

export const isKnownCookie = (name: string) => cookieInventory.some(item => item.pattern.test(name));

/** Armazenamento do navegador que NÃO é cookie e nunca sai dele: preferências de aparência e o cache offline do PWA. */
export const browserStorage = [
  { name: 'localStorage (aparência e painéis)', purpose: 'Lembra preferências visuais deste navegador (tamanho do texto, contraste, painéis abertos).', duration: 'Até você limpar os dados do site ou restaurar o padrão.' },
  { name: 'Cache do aplicativo (PWA)', purpose: 'Guarda arquivos estáticos do TalkByte para abrir mais rápido e funcionar sem rede. Não guarda mensagens.', duration: 'Até a próxima versão ou até você limpar os dados do site.' }
];
