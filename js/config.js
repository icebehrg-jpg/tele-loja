/* =========================================================================
 * Configuração central da Consulta de Produtos
 * Ajuste aqui as fontes do feed, cache e regras de exibição.
 * ========================================================================= */
window.APP_CONFIG = Object.freeze({
  /** Feed oficial do Google Merchant Center (Atom + namespace g:) */
  feedUrl: 'https://static.kalunga.com.br/Especial/parceiros/googlemerchant/kalunga_datafeed.xml',

  /**
   * Ordem de tentativa para obter o feed. O primeiro que responder vence.
   *  - 'proxy'  → endpoint do mesmo domínio (ex.: server/proxy.mjs → /api/feed). Evita CORS.
   *  - 'direct' → URL oficial direto do navegador (só funciona se o servidor liberar CORS).
   *  - 'demo'   → catálogo de demonstração embutido (data/sample-feed.js).
   */
  feedSources: ['proxy', 'direct', 'demo'],
  proxyUrl: 'api/feed',

  /** Cache local (IndexedDB) do feed já processado */
  cacheTtlMs: 6 * 60 * 60 * 1000, // 6 h
  fetchTimeoutMs: 30000,

  /** Renderização incremental da lista de resultados */
  pageSize: 60,

  /** Regras comerciais de exibição */
  maxInstallments: 10,
  minInstallmentValue: 20,

  logoUrl: 'https://erp.kalunga.com.br/Content/img/logo-kalunga-branco.png',
  imageBase: 'https://img.kalunga.com.br/FotosdeProdutos/',

  /** Estoque nas lojas: simulado de forma determinística (mesmo produto = mesmo número) */
  stockSimulated: true
});
