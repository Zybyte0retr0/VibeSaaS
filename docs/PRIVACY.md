# Inventário preliminar de dados

| Dados | Finalidade e origem | Retenção atual |
| --- | --- | --- |
| Nome, e-mail e hash de senha | Cadastro e autenticação, fornecidos pelo titular | Vida da conta. Exclusão pelo próprio titular em Configurações, com carência de 7 dias (cancelável com a senha); depois disso a conta é anonimizada |
| Cookie de sessão e hash | Autenticação no navegador e revogação | Validade de 24 horas. Limpeza de registros vencidos pendente |
| IP em memória | Limitação de tentativas no servidor | Janela de um minuto. Entradas são limpas por novas tentativas ou reinício |
| Papel, membro e referência ao criador | Administração de acesso ao workspace | Vínculo até revogação. Metadados de convites permanecem para consulta |
| Conteúdo, autor e horários de mensagens | Comunicação, fornecidos por membros | Persistência local. Política de retenção e exclusão pendente |
| Identificador, nome e último contato do dispositivo | Identidade e disponibilidade, fornecidos pelo Bridge | Revogação bloqueia o token. Limpeza de histórico pendente |

Nenhum SDK de publicidade ou telemetria é usado nesta fase. O inventário, o fluxo de acesso, correção, exclusão e exportação de dados e a resposta a incidentes precisam de revisão antes da abertura a usuários. Avalie finalidade, base legal e fornecedores conforme a operação real. O inventário registra o comportamento observado do código.
