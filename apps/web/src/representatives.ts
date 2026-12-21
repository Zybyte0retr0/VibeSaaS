// LGPD-041: pedidos feitos por representante, sem coletar documentos. O TalkByte não pede RG, CPF, procuração nem foto.
// A identidade vem da conta autenticada do titular; quem age por outra pessoa o faz a partir da conta dela e declara o papel no texto.
// A verificação adicional (quando o encarregado achar necessária) é feita fora da plataforma, por contato direto com a pessoa titular.
// O formato do vínculo de representação aceito (procuração, responsável legal) é PENDENTE_DE_VALIDACAO com o jurídico.
export const representativeSteps: readonly string[] = [
  'O pedido é aberto a partir da conta do próprio titular, que já o identifica. Se o representante tem a senha dessa conta, o titular escolheu isso e responde por isso.',
  'Diga no texto do pedido que está agindo como representante, quem é e qual é o vínculo. Não anexe nem digite documentos: a plataforma não os recebe nem guarda.',
  'Sem acesso à conta, use o canal público: ele só aceita pedidos que não exponham dados pessoais. Para acesso, exportação ou exclusão, o responsável entra em contato com o titular por um meio já conhecido, antes de qualquer resposta.',
  'Para titular menor de idade ou incapaz, o responsável legal pede pela conta do titular ou pelo canal público; a forma de comprovar o vínculo é definida com o jurídico (pendente).'
];
