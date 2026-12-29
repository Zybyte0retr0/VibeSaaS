# TalkByte Private Setup

A versão atual funciona sem chaves de serviço. O assistente gera `talkbyte.env` no seu computador, em um diretório privado e com proteção contra sobrescrita.

Execute na raiz do projeto com Node.js 24.

```sh
node scripts/setup/private-setup.mjs
npm run build
node --env-file=private/talkbyte.env dist/apps/web/src/main.js
```

O arquivo configura o endereço local (`HOST`), a porta (`PORT`) e o caminho dos dados (`TALKBYTE_DATA`). O script aceita como argumento um caminho fora do projeto. Para manter o banco nesse diretório, use o caminho absoluto sugerido pelo script em `TALKBYTE_DATA`. Proteja o diretório e o arquivo com as permissões da sua conta. A configuração `private/` e os dados locais estão excluídos do Git.

Se usar um proxy reverso HTTPS, configure `TALKBYTE_PUBLIC_ORIGIN` com a origem pública da aplicação.

### Limite de login atrás de proxy (`TALKBYTE_TRUSTED_PROXIES`)

O limite de tentativas de login, cadastro e pareamento é por endereço IP. Por padrão o servidor usa só o endereço da conexão TCP e **ignora** `X-Forwarded-For`, pois qualquer cliente poderia forjá-lo. Atrás de um proxy reverso isso faz todos os usuários compartilharem o IP do proxy (os tetos por endereço, como 60 logins por minuto e 30 cadastros por hora, passam a valer para todo mundo junto). Para corrigir, liste os proxies confiáveis, separados por vírgula, com IPs ou CIDR IPv4/IPv6:

```
TALKBYTE_TRUSTED_PROXIES=192.0.2.0/24,2001:db8::/32
```

Só quando a conexão vem de um proxy listado o servidor lê `X-Forwarded-For` e usa o endereço mais à direita que não seja um proxy listado (os da esquerda podem ser forjados pelo cliente). Entrada malformada no cabeçalho faz o servidor voltar ao endereço da conexão. `::ffff:a.b.c.d` é tratado como IPv4. Valor inválido na variável impede a inicialização. Liste apenas proxies que sobrescrevem ou acrescentam o cabeçalho e que não são acessíveis diretamente pela internet; vazio (padrão) significa nenhum.

## Chave dos segredos do servidor (2FA)

O servidor cifra em repouso o segredo TOTP (AES-256-GCM, `apps/web/src/secret-box.ts`). A chave mestra de 32 bytes fica em `server-secret.key`, na pasta pai do banco (`.talkbyte/` por padrão; `%APPDATA%\TalkByte\` no desktop), criada com permissão 0600 na primeira abertura e nunca sobrescrita. No Windows o arquivo herda a ACL da pasta do perfil do usuário (acesso só do usuário, do SYSTEM e de administradores); o TalkByte não altera ACL. Vários processos sobre o mesmo PostgreSQL devem usar a mesma chave: defina `TALKBYTE_SECRET_KEY` (base64 de 32 bytes, por exemplo `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), que tem precedência sobre o arquivo.

- **Prints do Feed:** ficam na pasta `feed-images`, ao lado do banco (mesmo lugar de `server-secret.key`). Inclua-a no backup; sem ela as publicações voltam sem a imagem. Depois de restaurar o banco, o registro de exclusões apaga de novo o que foi removido.
- **Backup automático (banco local):** um por dia e antes de cada atualização, na pasta `backups` ao lado do banco, no mesmo computador. Comandos, variáveis e restauração em [BACKUP.md](BACKUP.md).
- **Backup:** `pg_dump`, a pasta do PGlite copiada sem o arquivo e qualquer backup do banco NÃO levam a chave. Guarde `server-secret.key` (ou `TALKBYTE_SECRET_KEY`) em local separado e protegido. Sem ela a 2FA não volta, mas o app abre em modo degradado (aviso no log, nenhuma chave nova criada, nenhuma linha alterada): contas sem 2FA seguem normais e as ações que exigem o código falham fechado com mensagem clara. Restaure `server-secret.key` e reinicie para voltar ao normal. Sem a chave, o único caminho é apagar as linhas de `account_totp` e `account_recovery_code` (cada dono reativa a 2FA).
- **Rotação:** 1) copie a chave atual para `server-secret.old.key` (uma por linha) ou `TALKBYTE_SECRET_KEY_OLD` (separadas por vírgula); 2) gere uma nova e coloque em `server-secret.key` (substitua o arquivo com o servidor parado) ou em `TALKBYTE_SECRET_KEY`; 3) inicie: a abertura decifra com a antiga e recifra com a nova; 4) confirme o log sem erro e, depois que todos os processos subiram com a nova, apague a antiga. Se a antiga não decifrar algum valor, o app abre em modo degradado e nenhuma linha é alterada.
- Nunca versione, registre ou envie a chave. Mensagens de erro e logs trazem só o `keyId` (8 hex do SHA-256 da chave).

## Notificações push (opcional, sem custo)

Desligado por padrão. Para ligar, defina `TALKBYTE_WEB_PUSH=1` e reinicie. No primeiro uso o servidor gera o par VAPID e grava `vapid.key` (0600) na mesma pasta de `server-secret.key`, fora do Git. Apagar o arquivo invalida as inscrições. `TALKBYTE_PUSH_CONTACT` (um `mailto:` ou `https:`) identifica o servidor para o serviço de push; alguns serviços recusam o padrão fictício.

O navegador só permite push em `localhost` ou HTTPS: para o celular é preciso publicar o TalkByte com HTTPS. No iPhone, instale a PWA na tela inicial. O envio vai sem corpo; o texto é fixo e montado no aparelho. O servidor só chama os serviços do Google, Mozilla, Microsoft e Apple, no máximo uma vez por minuto por aparelho, sem fila de reenvio. Sair da conta, trocar a senha ou revogar a sessão interrompe o envio. O desktop (Electron) não recebe push.

## Segurança e rotação

- Gere material somente em seu dispositivo. O script `generate-secret.mjs` gera material criptográfico opcional para integrações futuras e grava um arquivo novo em um diretório privado.
- Mantenha `talkbyte.env`, `secret.txt`, dados e a identidade do Bridge fora do Git. Separe dados e configuração de desenvolvimento e produção.
- Para trocar a credencial de um dispositivo, revogue-o na página Dispositivos, arquive ou remova sua configuração local conforme sua política e faça um novo pareamento. Confirme que o heartbeat antigo recebe HTTP 401.
- Para uma futura credencial de fornecedor, crie uma substituta no provedor, atualize o gerenciador local, valide o acesso e revogue a anterior no provedor.
- Em caso de exposição, revogue antes de investigar, revise os acessos e confirme que o material anterior perdeu validade.

Os scripts Bash e PowerShell chamam o mesmo assistente Node e aceitam um diretório opcional.

## Celular na rede local

O servidor escuta em `127.0.0.1` por padrão. Para o celular da mesma rede alcançá-lo, inicie com `HOST=0.0.0.0` só naquela execução e abra no computador o endereço de rede (`http://IP-DO-COMPUTADOR:3000`) antes de gerar o código em Configurações → Aparelhos ligados. O sistema pode pedir liberação no firewall; a decisão é sua. Sem HTTPS, senha e textos passam sem cifra pela rede: use apenas rede própria e não exponha a porta à internet. O Bridge no mesmo computador continua em `http://127.0.0.1:3000`.

## Endereços aceitos e HTTPS

- **Só neste computador** (padrão): `http://127.0.0.1:3000` ou `http://localhost:3000`.
- **Celular pelo IP**: com `HOST=0.0.0.0` (ou o IP privado), os IPs das interfaces desta máquina são aceitos sozinhos, mesmo que mudem. O console e a página Aparelhos ligados avisam que não há cifra.
- **Por nome ou por um IP que não é desta máquina** (ex.: `http://NOME-DO-PC:3000`, `pc.local`, Docker, ou o encaminhamento `netsh portproxy` do Windows para o WSL): liste em `TALKBYTE_ALLOWED_HOSTS`, separados por vírgula, sem `http://` nem porta. Só vale quando o servidor escuta na rede. Sem isso a resposta é 421.
- **`TALKBYTE_PUBLIC_ORIGIN`**: precisa ser `https://`, exceto `localhost` e IPs privados. Só o nome dela é aceito (e loopback para conexões do próprio computador, como `/health` e o Bridge local). Um proxy reverso deve repassar esse nome no `Host` ou usar `127.0.0.1` na própria máquina.
- **Endereço público sem HTTPS**: se `HOST` alcança um IP público (inclusive IPv6 global com `HOST=::`) e a origem pública não é `https`, o servidor não inicia. `TALKBYTE_ALLOW_PUBLIC_HTTP=1` assume o risco. A conferência é feita na partida; um IP público que apareça depois não é detectado.
