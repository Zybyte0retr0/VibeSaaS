# Minuta · Termos do Remote Control e dos agentes de SI

Status: **PENDENTE_DE_VALIDACAO** (jurídico e dono da CEZBYTE). Descreve o que o código faz hoje; não é parecer jurídico. A versão exibida no aplicativo só existirá após aprovação (tipo `remote_control_terms` do mecanismo `legal_document`). Itens LGPD: 020, 091.

1. **O que é**: o Remote Control liga um dispositivo seu (Bridge) a um workspace. Hoje só gera texto com modelos locais autorizados por você.
2. **Aprovação local**: cada geração exige aprovação no próprio computador, com concessão de uso único. Não existe sessão não assistida.
3. **O que o agente não faz**: não lê arquivos, não abre diretórios, não executa comandos nem ferramentas, não acessa projetos, cofres ou credenciais. Esses recursos ficam desabilitados.
4. **Texto**: prompts e respostas são voláteis e não são guardados pelo TalkByte. Antes do envio, o texto é conferido: credenciais bloqueiam o envio e dados pessoais comuns são mascarados por padrão.
5. **Proibições**: é vedada qualquer gravação oculta, captura de tela ou teclado, vigilância clandestina ou acesso a dispositivo sem autorização de quem o usa. O código do Bridge não tem essas funções (`apps/bridge/`).
6. **Privilégios**: execute o Bridge como usuário comum. O `doctor` avisa quando o processo está elevado.
7. **Revogação**: o dono do dispositivo ou do workspace revoga a qualquer momento; a credencial e as sessões ligadas a ela deixam de valer. Interromper a conexão não comprova a parada do modelo local.
8. **Responsabilidade**: você responde pelo que digita e pelos dispositivos que pareia. Organização e CEZBYTE: papéis e limites conforme `WORKSPACE_ADMIN_POLICY.md` (pendente de validação).
9. **Pendências do jurídico**: base legal, limitação de responsabilidade, guarda de registros de auditoria, regras para fornecedores externos quando existirem.
