// LGPD-037: o que a exclusão da conta apaga, o que anonimiza e o que permanece, com o motivo de cada exceção.
// As exceções são a descrição técnica do que o código faz hoje (account-data.ts eraseDueAccount). O enquadramento legal de cada uma
// (LGPD, art. 16) está PENDENTE_DE_VALIDACAO com o jurídico; a tela diz isso e não promete prazo que o código não cumpre.
export type OutcomeKind = 'deleted' | 'anonymized' | 'kept';
export type Outcome = { kind: OutcomeKind; what: string; why: string };

export const deletionOutcomes: readonly Outcome[] = [
  { kind: 'deleted', what: 'Sessões, dispositivos do Bridge, passkeys, verificação em duas etapas, chave de recuperação, alertas e dispositivos lembrados', why: 'Só servem à conta.' },
  { kind: 'deleted', what: 'Perfil de dev, seguidores, bloqueios, curtidas, salvos, skills e Feed pessoal', why: 'Só servem à conta.' },
  { kind: 'deleted', what: 'Preferências de privacidade, aceites de documentos e o texto e o contato das suas solicitações', why: 'Dados do titular sem outra finalidade depois da exclusão.' },
  { kind: 'anonymized', what: 'Nome, e-mail, nome de usuário e código público da conta', why: 'Trocados por valores aleatórios inutilizáveis; o nome de usuário fica livre.' },
  { kind: 'anonymized', what: 'Texto de publicações e comentários', why: 'O texto some; a estrutura da discussão fica para as outras pessoas.' },
  { kind: 'kept', what: 'Mensagens de canais, threads, comunidades e conversas diretas', why: 'Fazem parte da conversa de outras pessoas. Aparecem como Conta removida, sem seu nome, e-mail ou usuário. Para tirar o texto, apague as mensagens antes de pedir a exclusão.' },
  { kind: 'kept', what: 'Registro técnico de auditoria de eventos críticos (ator, ação, resultado, hora), sem conteúdo de mensagens, senhas ou e-mails', why: 'Segurança e prova do que aconteceu. O prazo de guarda é decidido pela organização com o jurídico.' },
  { kind: 'kept', what: 'Registro de que a exclusão ocorreu e metadados das suas solicitações (tipo, datas, situação)', why: 'Comprovar o atendimento do seu pedido e reaplicar a exclusão se um backup for restaurado.' },
  { kind: 'kept', what: 'Cópias de segurança até o vencimento', why: 'São expurgadas por prazo; uma restauração reaplica a exclusão.' }
] as const;

export const deletionOutcomeLabels: Record<OutcomeKind, string> = { deleted: 'Apagado', anonymized: 'Anonimizado ou sem texto', kept: 'Permanece, por quê' };
