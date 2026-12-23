# Executar o TalkByte localmente

Este guia trata dos pacotes ZIP (servidor local com Node instalado). Os instaladores do app desktop (EXE, DEB e AppImage), com Node embutido, estão no [README](../README.md) e nas [Releases](https://github.com/Zybyte0retr0/VibeSaaS/releases).

As prévias para Linux e Windows incluem servidor compilado, interface web e Bridge. Use Node.js 24 com npm. A preparação das dependências exige acesso ao registro configurado no npm. O TalkByte usa PGlite e funciona sem chaves externas.

Baixe seu ZIP e o respectivo SHA-256 pelos canais privados do projeto. Confirme o hash e extraia em uma pasta privada da sua conta. Os pacotes têm checksum de integridade e seguem em prévia.

## Linux

Verifique o pacote com `sha256sum -c TalkByte-Linux.zip.sha256`. Abra um terminal na pasta extraída `TalkByte` e execute:

```sh
sh ./start-talkbyte.sh setup
sh ./start-talkbyte.sh doctor
sh ./start-talkbyte.sh
```

## Windows

No PowerShell, compare `Get-FileHash .\TalkByte-Windows.zip -Algorithm SHA256` com o checksum publicado. Use a distribuição oficial do Node.js com npm. Abra um PowerShell na pasta extraída `TalkByte` e execute:

```powershell
.\Start-TalkByte.cmd setup
.\Start-TalkByte.cmd doctor
.\Start-TalkByte.cmd
```

Em instalações personalizadas do Node.js nas quais o inicializador não localize o npm junto ao executável, execute `npm.cmd ci --omit=dev --ignore-scripts` na pasta extraída e repita `doctor`.

O pacote Windows ainda requer teste em Windows 10 e 11 x64. O roteiro de validação usa uma pasta privada cujo nome tem espaços e uma conta sem privilégios administrativos:

1. Compare o checksum, extraia o ZIP e rode `setup` e `doctor` enquanto o Defender e as políticas locais estão ativos.
2. Inicie com `Start-TalkByte.cmd` e confirme `Invoke-RestMethod http://127.0.0.1:3000/health`.
3. Em outro terminal, rode `Start-TalkByte.cmd doctor` na mesma porta e confirme o diagnóstico de porta ocupada. Rode `doctor --port 3100` e confirme que a porta alternativa é verificada.
4. Encerre o servidor original com Ctrl+C, reinicie e confirme a preservação dos dados de teste.
5. Rode o smoke de instalação, DPAPI e remoção do Bridge com dados sintéticos. [Teste do Bridge](BRIDGE_LOCAL_TESTING.md)

## Acesso, diagnóstico e atualização

Abra <http://127.0.0.1:3000> no mesmo computador após a mensagem de inicialização. O inicializador trata este pacote como servidor local e escuta em loopback. `start --port 3100` seleciona outra porta. Use Ctrl+C no terminal para encerrar.

`doctor` verifica o runtime, o build, as dependências e a disponibilidade da porta. `repair` reinstala as dependências listadas no lockfile. Para atualizar, encerre o processo, extraia a nova versão em outra pasta e aponte `TALKBYTE_DATA` para o banco existente antes de iniciá-la. Por padrão, o banco está em `.talkbyte/postgres` na raiz extraída. Use um processo por banco. Faça backup apenas em uma unidade privada e com o servidor parado. Para remover o aplicativo, preserve o banco necessário antes de remover a pasta extraída.

Para instalar só o cliente de pareamento em outro computador, use `TalkByte-Bridge.zip`. O Bridge também está incluído nos dois pacotes da aplicação. [Instalação do Bridge](BRIDGE_INSTALLATION.md)

## Gerar os pacotes

Em um checkout limpo, execute `npm ci`. Use Python 3.9 ou posterior e execute `python3 scripts/release/package.py /caminho/para/diretorio-vazio`. O comando compila em uma pasta temporária e grava os três ZIPs e checksums fora do repositório. As prévias incluem os arquivos públicos rastreados da revisão, incluindo recursos estáticos de PWA. Cada pacote da aplicação registra a revisão de origem em `RELEASE.json`.
