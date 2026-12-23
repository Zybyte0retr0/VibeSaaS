import { createHash, randomUUID } from 'node:crypto';

// Chave de envio (idempotência): cada formulário de mensagem leva uma, gerada pelo servidor. Repetir o mesmo formulário com o mesmo texto
// (clique duplo, voltar e reenviar, reenviar depois de queda de rede) devolve o envio original em vez de gravar outra mensagem.
// Única por autor e destino (migração 1078). O servidor nunca reenvia sozinho: quem repete é a pessoa.
export const newSendKey = () => randomUUID();

const format = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Valor gravado: a chave do formulário mais o resumo do texto. Texto diferente no mesmo formulário é outra mensagem.
 * Sem chave (formulário aberto antes da atualização, ou cliente que não a manda) fica vazio, gravado como NULL (NULLIF no INSERT:
 * o adaptador psql dos ensaios de concorrência não passa parâmetro nulo), e nada é deduplicado. */
export function sendKey(key: string | null | undefined, body: string) {
  return key && format.test(key) ? `${key}.${createHash('sha256').update(body).digest('hex').slice(0, 32)}` : '';
}
