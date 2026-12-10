# Executar o TalkByte localmente

As prévias para Linux e Windows incluem o servidor compilado, a interface web e o Bridge. Instale Node.js 24 com npm. Na primeira execução, o npm precisa acessar o registro configurado para instalar as dependências. O TalkByte usa PGlite e funciona sem chaves externas. A aplicação abre no navegador.

Baixe seu ZIP e o respectivo `.sha256` na página de Releases do repositório privado. Compare o checksum antes de extrair o arquivo em uma pasta privada da sua conta. Os pacotes têm SHA-256 para verificar integridade e ainda passam por validação de plataforma.

## Linux

Verifique com `sha256sum -c TalkByte-Linux.zip.sha256`. Depois de extrair, abra um terminal na pasta `TalkByte` e execute:

```sh
npm ci --omit=dev --ignore-scripts
sh ./start-talkbyte.sh
```

## Windows

No PowerShell, compare `Get-FileHash .\TalkByte-Windows.zip -Algorithm SHA256` com o checksum publicado. Depois de extrair, abra o PowerShell na pasta `TalkByte` e execute:

```powershell
npm.cmd ci --omit=dev --ignore-scripts
.\Start-TalkByte.cmd
```

## Acesso e atualização

Abra <http://127.0.0.1:3000> no mesmo computador. Use Ctrl+C no terminal para encerrar. Por padrão, o servidor escuta apenas nesse endereço e guarda os dados em `.talkbyte/postgres`, dentro da pasta extraída. Para atualizar, encerre o processo e preserve esses dados. Aponte `TALKBYTE_DATA` para o diretório existente antes de iniciar o pacote novo. Use um processo por banco.

Para instalar só o cliente de pareamento em outro computador, use `TalkByte-Bridge.zip`. O Bridge também está incluído nos dois pacotes da aplicação. [Instalação do Bridge](BRIDGE_INSTALLATION.md)

## Gerar os pacotes

Em um checkout limpo, execute `npm ci`. Use Python 3.9 ou posterior e execute `python3 scripts/release/package.py /caminho/para/diretorio-vazio`. O comando compila em uma pasta temporária e grava os três ZIPs e checksums fora do repositório. Cada pacote da aplicação registra a revisão de origem em `RELEASE.json`.
