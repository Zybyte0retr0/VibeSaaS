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

## Segurança e rotação

- Gere material somente em seu dispositivo. O script `generate-secret.mjs` gera material criptográfico opcional para integrações futuras e grava um arquivo novo em um diretório privado.
- Mantenha `talkbyte.env`, `secret.txt`, dados e a identidade do Bridge fora do Git. Separe dados e configuração de desenvolvimento e produção.
- Para trocar a credencial de um dispositivo, revogue-o na página Dispositivos, arquive ou remova sua configuração local conforme sua política e faça um novo pareamento. Confirme que o heartbeat antigo recebe HTTP 401.
- Para uma futura credencial de fornecedor, crie uma substituta no provedor, atualize o gerenciador local, valide o acesso e revogue a anterior no provedor.
- Em caso de exposição, revogue antes de investigar, revise os acessos e confirme que o material anterior perdeu validade.

Os scripts Bash e PowerShell chamam o mesmo assistente Node e aceitam um diretório opcional.
