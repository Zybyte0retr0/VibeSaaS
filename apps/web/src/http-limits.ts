// Prazos e tetos do servidor HTTP. Valem para o recebimento do pedido e para a conexão ociosa entre pedidos: resposta em
// andamento (SSE, download) não tem prazo. O prazo do pedido inteiro cobre o envio de um print de 5 MB a cerca de 17 kB/s.
export const httpLimits = {
  headersTimeout: 20_000,
  requestTimeout: 300_000,
  // Maior que a ociosidade padrão dos proxies (60 s), para o proxy não reusar uma conexão que o servidor acabou de fechar.
  keepAliveTimeout: 65_000,
  connectionsCheckingInterval: 5_000,
  maxHeaderSize: 16_384,
  maxHeadersCount: 100
} as const;
