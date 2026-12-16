# Modelos de comunicação de incidentes · TalkByte

Minutas para uso dos responsáveis autorizados da CEZBYTE. **Não são texto oficial**: o conteúdo mínimo exigido pela Resolução CD/ANPD nº 15/2024 e pela LGPD (art. 48) e o canal de envio estão PENDENTE_DE_VALIDACAO pelo jurídico. Nada aqui foi enviado a ninguém. Campos entre `[colchetes]` são preenchidos com dados reais fora do repositório; nunca versione o texto preenchido, nomes de titulares ou dados da investigação.

## Modelo A · Comunicação à ANPD (controlador)

PENDENTE_DE_VALIDACAO: confirmar se a CEZBYTE é o controlador do incidente em questão (em workspaces de empresa o controlador costuma ser a organização cliente) e usar o formulário e o canal oficiais da ANPD.

- Identificação do controlador: [PENDENTE_DE_VALIDACAO: razão social, CNPJ e endereço da CEZBYTE; não preenchidos neste repositório]
- Encarregado ou contato: [PENDENTE_DE_VALIDACAO]
- Código do registro interno: [INC-AAAA-XXXXXXXX]
- Data e hora em que a CEZBYTE tomou ciência: [do registro]
- Data e hora estimada da ocorrência: [do registro ou "desconhecida"]
- Natureza do incidente: [tipo do registro]
- Categorias de dados pessoais afetados: [categorias do registro]
- Quantidade de titulares afetados: [número exato, estimativa ou "ainda não determinado"]
- Categorias de titulares: [ex.: usuários de contas, membros de workspaces]
- Riscos e danos prováveis aos titulares: [da avaliação de risco]
- Medidas de contenção e mitigação adotadas: [da contenção]
- Medidas para reverter ou mitigar efeitos para os titulares: [descrever]
- Motivo de eventual atraso na comunicação, se houver: [justificar]
- Forma como os titulares foram ou serão informados: [descrever]
- Anexos: exportação JSON do registro (`talkbyte.incident.v1`), sem dados pessoais.

## Modelo B · Aviso ao controlador cliente (a CEZBYTE como operadora)

PENDENTE_DE_VALIDACAO: prazo e forma conforme o contrato com o cliente (DPA, LGPD-021).

Assunto: Incidente de segurança que pode afetar dados do seu workspace [código do registro interno]

Informamos, sem demora injustificada, que em [data e hora da ciência] tomamos conhecimento de um incidente de segurança do tipo [tipo] que pode ter afetado dados tratados em seu workspace. Categorias de dados envolvidas: [categorias]. Titulares potencialmente afetados: [número ou estimativa]. Medidas já adotadas: [contenção]. Próximos passos e prazo da próxima atualização: [descrever]. Contato para dúvidas: [PENDENTE_DE_VALIDACAO]. Enviaremos o relatório completo quando a investigação terminar.

## Modelo C · Comunicação aos titulares

PENDENTE_DE_VALIDACAO: o jurídico define quando comunicar, o texto final e o canal. A linguagem deve ser simples, direta e sem minimizar.

Assunto: Aviso importante sobre a segurança dos seus dados no TalkByte

Olá. Em [data] identificamos um incidente de segurança que pode ter afetado dados da sua conta: [categorias em linguagem simples, ex.: seu e-mail e informações de uso]. O que aconteceu: [resumo sem detalhes que facilitem novos ataques]. O que já fizemos: [medidas]. O que recomendamos que você faça: [ex.: trocar a senha em Configurações > Segurança, ativar a verificação em duas etapas, desconfiar de mensagens suspeitas]. Seus direitos e como exercê-los: central de privacidade em Configurações > Privacidade e segurança, ou [canal público]. Contato: [PENDENTE_DE_VALIDACAO: encarregado ou canal].

## Modelo D · Relatório de investigação (interno)

1. Resumo e linha do tempo (a do registro; anexar a exportação JSON).
2. Causa raiz e como foi detectado.
3. Dados e titulares afetados (categorias e contagem).
4. Avaliação de risco e critérios aplicados.
5. Decisões de comunicação, quem decidiu e justificativa.
6. Contenção, erradicação e recuperação.
7. Ações corretivas e preventivas, responsável e prazo.
8. Lições aprendidas (as mesmas do encerramento do registro).
9. Pendências e riscos residuais.
