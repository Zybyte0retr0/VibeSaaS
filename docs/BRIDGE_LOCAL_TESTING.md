# Teste do Bridge entre dispositivos

1. Inicie o TalkByte com `npm ci` e `npm run dev`. Para testar em um segundo computador, use um transporte privado autenticado e HTTPS com certificado confiável. Para um teste na mesma máquina, use loopback.
2. Instale o pacote do Bridge no segundo computador. Verifique o checksum antes de extrair. Execute `doctor` para verificar os recursos e a disponibilidade de provedores.
3. Entre como proprietário do workspace, gere um código na área Dispositivos e execute `talkbyte-bridge pair ORIGEM "Computador de teste"`.
4. Execute `talkbyte-bridge start --once` e confirme o heartbeat. Solicite um diagnóstico no Remote Control e execute `talkbyte-bridge review-session` para conferir o fluxo de aprovação sem um modelo de IA.
5. Para geração, execute `talkbyte-bridge start MODELO` com um modelo Ollama autorizado e já instalado. Abra **Remote Control → Geração remota com Ollama**, escolha o dispositivo e o modelo anunciado, e envie um prompt curto sem dados pessoais.
6. Confirme no terminal apenas após revisar dispositivo, modelo, prompt e prazo. No navegador, confira os eventos e o encerramento.
7. Em outra sessão, cancele durante a resposta. Separe o momento em que o Bridge fecha a conexão HTTP da confirmação de que o processo de inferência realmente parou. Se o provedor não confirmar, registre a parada como desconhecida.
8. Em uma última sessão, revogue o dispositivo durante a resposta, confira que o backend recusa novos eventos e tente um heartbeat com a credencial revogada. Use um código novo caso precise parear novamente.
9. Registre somente versões, sistema, modelo, tipo de teste e tempos observados. Credenciais, prompts e respostas privadas ficam fora dos logs do teste.

A infraestrutura de revogação também é coberta pela suíte HTTP com transporte de teste. A validação de modelo real requer um provedor local autorizado. O procedimento não baixa modelos.

## Relatório local Ollama

Use `talkbyte-bridge validate-ollama` para listar a versão, a memória disponível e os modelos locais. Escolha um modelo pequeno já instalado e compatível com os recursos mostrados. Em um terminal local, execute:

```sh
talkbyte-bridge validate-ollama MODELO complete
talkbyte-bridge validate-ollama MODELO cancel
talkbyte-bridge validate-ollama MODELO revoke
```

Cada execução exige confirmação explícita após mostrar modelo, modo, memória e limites. O comando usa um prompt sintético fixo, solicita até 64 tokens, limita a sessão a 30 segundos e reconsulta os modelos após a aprovação. O JSON registra tempo até o primeiro trecho de texto recebido, número de trechos, bytes, tempo total e tokens quando informados pelo provedor. O protocolo pode agrupar tokens em um trecho, então `firstTextMs` não mede a criação do primeiro token.

Os modos `cancel` e `revoke` encerram a concessão local depois do primeiro trecho e verificam o sinal repassado ao transporte. Eles preservam a conclusão no provedor como desconhecida. Para verificar revogação do dispositivo real, repita os passos 5 a 8 acima com o servidor pareado e o modelo instalado. Se a execução terminar antes do cancelamento, o teste não demonstrou interrupção.

O relatório não inclui prompt, resposta, credencial ou caminho local. Revise o nome do modelo antes de compartilhar o relatório, pois ele pode conter um identificador escolhido pelo proprietário. O procedimento não instala Ollama nem aciona downloads.

## A1 · Sondas opcionais do dono, fora da CI

**Experimentais.** Os testes automatizados usam transportes sintéticos. Antes de enviar qualquer mensagem, confirme que o uso da conta do provedor está autorizado e não gera cobrança adicional. Use um perfil de sistema descartável sem projetos, arquivos privados, extensões, hooks ou servidores MCP. Use executáveis oficiais confiáveis no PATH. O diretório temporário de trabalho não é uma sandbox. O login e as políticas do fornecedor permanecem locais.

1. No servidor web privado, faça o pareamento acima. Use o checkout da mesma versão para o Bridge. Abra **Remote Control → Integrações de IA** como dono do workspace. **Diagnosticar** testa somente o pareamento, mediante `node apps/bridge/desktop.mjs review-session`.
2. Em um terminal interativo no computador do dono, confira a versão e o login com a interface oficial de **um** fornecedor. Não copie a saída. Selecione o identificador exato de um modelo de texto permitido pela conta. Substitua MODELO e execute apenas a linha correspondente.

   - Claude Code · `node apps/bridge/desktop.mjs gateway claude-code MODELO`
   - Codex App Server · `node apps/bridge/desktop.mjs gateway codex MODELO`

3. Em até um minuto, atualize a tela, confira computador, instância, versão, login e capacidades. Escolha **Conectar → Abrir conversa**. A presença da CLI e o login não garantem acesso ao modelo. Versão incompatível, login desconhecido ou falha na negociação exigem revisão local. Não reduza permissões de segurança para prosseguir.
4. Solicite uma resposta fictícia curta. Recuse no terminal e confira que não houve geração. O comando atende uma tentativa. Repita o comando para cada ensaio. Para aprovar, confira o destino e o texto e digite **s**. Confira a ordem do texto e o encerramento no navegador. A mensagem pode sair do computador para o fornecedor.
5. Em outra tentativa, cancele durante a resposta. Observe a diferença entre pedido de parada, transporte interrompido e parada do provedor sem confirmação. **Desconectar** encerra a sessão e permite reconectar. Teste **Revogar** por último e só em instância descartável. A mesma instância não pode se anunciar de novo nesse pareamento.
6. Repita com a outra ferramenta. Registre apenas versão, etapa, resultado e motivo sanitizado. Nunca anexe os quadros, a saída dos comandos, credenciais, caminhos, prompts ou respostas. Sem os dois ensaios reais, a compatibilidade de produção permanece em aberto.
