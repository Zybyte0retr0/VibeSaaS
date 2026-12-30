# Ligação de voz (`claude/ligacao-voz`)

Sem migração e sem dependência. Ligação em canal do workspace e em conversa direta, só áudio, até 6 pessoas, WebRTC nativo do navegador em malha (cada um conectado a cada um). Sem vídeo, tela, gravação ou ligação em Comunidades.

## Uso

O botão do cabeçalho ("Ligar" ou "Entrar na ligação") abre a janela `/call/room`, de nome fixo: a pessoa segue usando o app e fechar a janela sai. Antes de entrar há escolha do microfone, teste de nível e o aviso de IP. Na ligação: mudo (tecla M), troca de microfone e de saída (quando o navegador permite), volume por pessoa e sair. Em conversa direta, a outra pessoa vê "Fulano está ligando" nas telas de canal, thread e conversa, com Entrar e Recusar, sem som.

## Quem entra

Sessão válida, membro com papel que escreve (convidado fica de fora), 2FA quando o workspace exige, canal do próprio workspace ou conversa de que participa. Bloqueio entre contas: na conversa direta a ligação é negada; no canal, o par bloqueado não se vê, não troca sinalização nem áudio (os demais ouvem os dois). O servidor confere em cada operação e revalida tudo a cada segundo: remoção, papel rebaixado, sessão encerrada ou exclusão tiram a pessoa e os outros fecham a conexão com ela. Um cliente adulterado não recebe mais sinalização, mas só os navegadores honestos derrubam a conexão de áudio já aberta.

## Privacidade

- O áudio vai direto entre os navegadores (cifrado pelo WebRTC, DTLS-SRTP). Não passa pelo servidor e não é gravado.
- **Quem está na ligação pode ver o endereço IP dos outros.** A tela avisa antes de entrar.
- O servidor guarda em memória quem está em cada ligação. SDP e candidatos passam pela memória até serem entregues; nada vai para banco, log ou trilha de auditoria.
- A foto animada só troca na janela da ligação, enquanto a pessoa fala (medido no navegador de quem assiste). Com "reduzir movimento" fica só o anel.

## Rotas e contrato

Todas exigem sessão; os `POST` exigem `Origin`. `GET /call/room?workspace=&channel=|conversation=` é a única resposta com `Permissions-Policy: microphone=(self)`.

| Rota | Campos | Resposta |
| --- | --- | --- |
| `POST /call/join?workspace=` | `channel` ou `conversation` | `{peer, self, title, participants, iceServers}`; 409 cheia |
| `GET /call/events?peer=` | `Last-Event-ID` | SSE: `roster`, `joined`, `left`, `state`, `signal`, `declined`, `bye` |
| `GET /call/events?workspace=[&channel=\|conversation=]` | | SSE `state`: `{room, ringing}` |
| `POST /call/signal` | `peer`, `to`, `type` (`description`, `candidate`), `data` | só para participante da mesma ligação |
| `POST /call/mute`, `/call/alive`, `/call/leave` | `peer` (e `muted`) | `alive` devolve `{ok}` ou `{gone}` |
| `POST /call/decline?workspace=` | `conversation` | recusa a chamada direta |

Participante: `{peer, account, name, muted, photo: {v, animated} | null}`. A foto usa `/avatars/<conta>?v=` e `/avatars/<conta>/animated?v=`; os dados vêm de `callsFor(db).photos` (`calls.ts`, `accountPhotos` em `photos.ts`). A imagem fica em cache privado por 60 s (`Vary: Cookie`). A animada só toca enquanto a pessoa fala, nunca com movimento reduzido (sistema ou Aparência).

## Limites

6 pessoas por ligação, 200 ligações, uma por conta (entrar em outra janela derruba a anterior). Entrar 10 por 10 s e 40 por minuto; sinalização 300 por 10 s e 900 por minuto. SDP até 20.000 caracteres e só com áudio; candidato até 1.000. Sai quem fica 30 s sem fluxo e sem sinal de vida, ou 90 s sem sinal de vida.

**Um processo só.** O estado fica em memória, como a presença. Reiniciar o servidor esquece as ligações e as janelas abertas entram de novo sozinhas. Vários processos exigiriam estado compartilhado.

## Redes, https e TURN

- O navegador só libera o microfone em `https` ou em `localhost`/`127.0.0.1`. Para outra máquina, mesmo na mesma rede, o servidor precisa estar em `https`.
- Por padrão não há STUN nem TURN (`iceServers` vazio): nenhum terceiro recebe o IP e não há custo. Funciona no mesmo computador e, em geral, na mesma rede local. **Entre redes diferentes não conecta.**
- `TALKBYTE_ICE_SERVERS` aceita uma lista JSON, só `stun:`, `turn:` e `turns:`; valor inválido impede a partida; o app de computador ignora a variável. Exemplo: `[{"urls":"turns:turn.exemplo.com:5349","username":"talkbyte","credential":"troque"}]`. O usuário e a senha do TURN são entregues a quem entra na ligação: use uma credencial própria para isso.

## App de computador

A janela `/call/room` da origem local é a única extra permitida, com as mesmas preferências seguras e sem preload, e é a única que recebe microfone (nunca câmera ou tela): `desktop-call.ts`. Fechar a janela principal fecha a da ligação. **O servidor do app instalado só atende o próprio computador**: nele não há com quem falar; a ligação entre pessoas vale no servidor compartilhado, pelo navegador.

## Testes

`tests/calls.test.ts` (autorização, isolamento, revogação, limites, cabeçalhos, Electron), `tests/route-matrix.test.ts` e `tests/browser/voice_call_photo.py` (GIF enviado pelo formulário, duas contas), `tests/browser/voice_call.py` (2 e 3 contas com microfone falso, áudio por `getStats`, 1280 e 390 px). Falta testar: Windows, app instalado, celular físico, Firefox e Safari, leitor de tela, redes diferentes com TURN e áudio real (eco e ruído).
