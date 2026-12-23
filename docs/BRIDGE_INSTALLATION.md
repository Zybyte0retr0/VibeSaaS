# Instalação do TalkByte Bridge

O Bridge requer Node.js 24 ou posterior e usa as bibliotecas nativas do Node.js. O instalador só copia o cliente. Não instala Node.js, dependências do SaaS, daemons ou serviços de sistema.

## Linux

Com o pacote extraído em um diretório privado, execute:

```sh
sh scripts/bridge/install.sh install
"$HOME/.talkbyte-bridge/install/talkbyte-bridge" doctor
```

O fluxo foi exercitado na máquina Linux x64 do projeto. A validação em distribuições específicas, macOS e WSL2 permanece pendente.

## Windows

No PowerShell, com o pacote extraído no perfil da sua conta, execute:

```powershell
.\scripts\bridge\install.ps1 -Action install
& "$HOME\.talkbyte-bridge\install\talkbyte-bridge.cmd" doctor
```

Use Node.js 24 ou posterior no PATH e o Windows PowerShell do sistema para DPAPI. A execução em Windows 10 e 11 permanece pendente. Siga a política de execução de scripts local.

## Parear e iniciar

Use o caminho do launcher mostrado pelo instalador no lugar de `talkbyte-bridge`. Gere o código em **Dispositivos → Gerar código de pareamento** no TalkByte (a página pede sua senha e, com 2FA, o código ou a passkey) e informe-o no terminal. Trocar a senha da conta revoga os computadores pareados: pareie de novo.

```sh
talkbyte-bridge setup
talkbyte-bridge pair https://talkbyte.exemplo.test "Meu computador"
talkbyte-bridge status
talkbyte-bridge doctor --network
talkbyte-bridge start --once
```

Use HTTPS fora de loopback. O código é solicitado interativamente. Os comandos `review-status` e `review-session` permitem confirmar verificações solicitadas no navegador. `start` envia heartbeat em primeiro plano. `start MODELO` anuncia um modelo Ollama já instalado e continua atendendo, pedindo aprovação a cada mensagem, até Ctrl+C; se a conexão cair, tenta de novo com espera crescente. Use Ctrl+C para encerrar o processo. Nenhum serviço em segundo plano é criado.

`doctor` mostra dados locais de plataforma, memória disponível, Node.js, pareamento e disponibilidade de provedores. Se solicitado, `--network` consulta apenas a rota pública `/health` sem usar o token. O Bridge não envia os dados de máquina do relatório.

## Validade da credencial

O Bridge troca a própria credencial a cada 7 dias, sem pedir nada. A gravação é atômica (arquivo temporário e substituição, também no Windows com DPAPI) e uma trava (`device.lock`) evita que dois processos gravem ao mesmo tempo. Sem contato por 90 dias, a credencial deixa de valer: revogue o dispositivo, apague `device.json` e pareie de novo. Se a tela mostrar que uma credencial antiga foi reutilizada, confira quem mais tinha cópia do arquivo antes de parear. Não copie `device.json` entre computadores nem o restaure de backup. Detalhes no [protocolo](REMOTE_PROTOCOL.md#validade-e-rotação-do-token-do-bridge-migração-1077).

## Atualizar e remover

Depois de atualizar, encerre e abra de novo todos os processos do Bridge abertos neste computador (um processo antigo não relê a credencial trocada).


Pare o Bridge antes de atualizar. Execute o mesmo instalador com `update` a partir do pacote novo. O instalador valida o conteúdo contra os hashes empacotados e substitui a instalação marcada após preparar uma cópia completa. A opção `uninstall` remove o aplicativo e preserva a configuração privada. Revogue o dispositivo no navegador antes de remover seu arquivo de pareamento.

Em POSIX, o diretório precisa pertencer à conta e estar restrito a ela. O arquivo de credencial é criado com modo `0600`, e o cliente recusa arquivos com acesso de grupo, de outros usuários ou com links. No Windows, o arquivo contém uma credencial protegida por DPAPI no escopo da conta. Guarde a instalação no perfil privado. Para migrar um pareamento Windows antigo sem DPAPI, revogue-o no navegador, remova o arquivo legado do perfil e pareie novamente. O token nunca é incluído no pacote ou no diagnóstico.

## Conferir a origem do pacote

Compare o SHA-256 do ZIP com o arquivo entregue separadamente por um canal autorizado antes de extrair. No Linux, use `sha256sum -c ARQUIVO.zip.sha256` no diretório do pacote. No Windows, compare a saída de `Get-FileHash ARQUIVO.zip -Algorithm SHA256` com o valor publicado separadamente. O hash verifica integridade e depende da confiança no canal de entrega. A distribuição não contém uma assinatura de código.

Para gerar o pacote a partir de um checkout revisado:

```sh
python3 scripts/bridge/package.py /caminho/privado/TalkByte-Bridge.zip
```

O manifesto dentro do ZIP identifica a versão, a revisão e os hashes do conteúdo. O gerador inclui apenas os arquivos rastreados da lista de distribuição. [Teste entre dispositivos](BRIDGE_LOCAL_TESTING.md)
