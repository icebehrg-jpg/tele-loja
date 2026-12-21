# Tele-loja · Consulta de produtos Kalunga

Substitui as telas legadas "Consulta a Produtos" e "Consulta de Produtos" por uma tela única, sem janelas:
busca no topo com **filtros em menus logo abaixo** (departamento, marca, preço, disponível no site, ordenação),
**lista compacta à esquerda** e o **produto completo à direita**: foto com zoom e galeria, código de barras,
preço, disponibilidade, estoque da rede e da minha loja, códigos com cópia em um clique, **descrição** e
**estoque nas lojas (loja e quantidade)**, cada um com rolagem própria. Clique ou ↑ ↓ trocam o produto na hora.
**Alt+W** expande o produto em tela cheia. Nada é listado até o Enter.

Tipografia: Archivo (Google Fonts). Cores: azul Kalunga como única cor de marca sobre cinzas frios;
verde, âmbar e cinza apenas para status de estoque.

Stack: HTML + CSS + JavaScript puro (sem build) sobre **Bootstrap 5.3** e Bootstrap Icons.

## Como rodar

| Modo | Comando | Catálogo |
|---|---|---|
| **Recomendado** | `npm start` (ou `node server/proxy.mjs`) → http://localhost:8080 | Feed **ao vivo** do Merchant Center (via proxy, sem CORS) |
| Duplo clique no `index.html` | — | Catálogo demo; dá para **arrastar o XML** do feed para a tela |
| Qualquer servidor estático | `npx serve .` | Tenta direto → cai no demo; upload de XML funciona |

> O servidor `static.kalunga.com.br` não envia cabeçalho CORS, então o navegador não pode baixar o feed
> diretamente. O `server/proxy.mjs` (Node 18+, zero dependências) baixa o XML no servidor, mantém 30 min
> em memória e entrega comprimido com gzip (~3 MB → ~400 KB).
> Em produção, o mesmo papel pode ser feito por um endpoint do ERP, nginx `proxy_pass` ou uma função serverless.

## Estrutura

```
.gitignore / .gitattributes / .editorconfig   Configuração do repositório
package.json            `npm start` sobe o servidor local (Node 18+, sem dependências)
index.html              Layout (header, busca, filtros, resultados, detalhe, modais)
css/app.css             Tokens, grid de layout, componentes, responsivo, impressão
js/config.js            URL do feed, ordem das fontes, cache, regras de parcelamento
js/utils.js             normalize (sem acento), highlight, debounce, PRNG, máscaras, toast
js/stores.js            210 lojas (código, UF, cidade, região) — gerado da lista interna
js/feed-parser.js       Parser Atom/RSS g: sem DOMParser (roda no worker e no main thread)
js/feed.worker.js       Download com progresso + parse fora da thread de UI
js/feed-service.js      Cache IndexedDB → proxy → direto → demo; upload de XML
js/search-engine.js     Índices O(1) código/EAN, busca por tokens, ranking, facetas
js/stock-service.js     Estoque nas lojas SIMULADO e determinístico (contrato pronto p/ API)
js/barcode.js           EAN-13 / UPC-A em SVG
js/app.js               Controlador de UI (estado, render, eventos, teclado)
data/sample-feed.js     Catálogo demo no mesmo formato do feed (fallback offline)
data/sample-feed.xml    O mesmo demo como XML, para testar o upload
server/proxy.mjs        Servidor estático + /api/feed
```

## Mapeamento do feed → tela

| Campo do feed | Uso |
|---|---|
| `g:id` | Código Kalunga (busca exata O(1)) |
| `g:gtin` | EAN (busca exata, aceita com/sem zeros; código de barras SVG no painel do produto) |
| `g:brand` / `g:manufacturer` | Marca (busca + faceta) |
| `g:mpn` | Referência do fabricante (busca ignora espaços/hífens: `t296 420br` acha `T296420BR`) |
| `title` | Descrição; o final `PT 500 FL` (com ou sem traço) vira **Embalagem** |
| `description` | Bloco Descrição, com listas e seções formatadas |
| `g:image_link`, `g:additional_image_link` | Foto principal e galeria (até 8), com zoom |
| `g:price`, `g:installment` | Preço e parcelamento |
| `g:quantity`, `g:availability` | Disponibilidade no site |
| `g:product_type` | Departamento (faceta) e trilha de categorias |
| `g:shipping_weight`, `link` | Ficha técnica e "Ver no site" |

## Busca

- A pesquisa só roda no **Enter** (ou no botão Pesquisar). O catálogo é baixado em segundo plano ao abrir
  a página, sem exibir nada; se o Enter vier antes de terminar, a busca espera e roda sozinha.
- Uma nova pesquisa limpa os filtros, porque as marcas e departamentos disponíveis dependem do resultado.
- **Tudo** (padrão): número de 1–7 dígitos tenta o código; 8/12/13/14 dígitos tenta o EAN; o restante
  busca todos os termos (E lógico) em código, EAN, descrição, marca, referência e categoria.
- Ignora acentos e maiúsculas/minúsculas; destaca os termos encontrados.
- **Leitor de código de barras**: o bipe envia o EAN + Enter → o item é localizado, o painel abre e o campo
  fica selecionado para o próximo bipe.
- A URL guarda a busca (`?q=epson&modo=brand`), então dá para compartilhar uma consulta.

## Atalhos

`/` ou `F2` buscar · `↑ ↓ PgUp PgDn` trocar de produto · **`Alt+W` produto em tela cheia** (`Esc` volta) ·
`Alt+N` nova consulta · `Alt+1…6` tipo de pesquisa · `Esc` limpar o campo · `?` ajuda

O endereço guarda a busca e o produto aberto (`?q=chamex&id=474100`), então dá para mandar o link de um item.

## Desempenho (feed sintético de 7,3 MB / 6.380 itens, Node)

parse ≈ 110 ms (no worker) · índice ≈ 30 ms · busca 1–20 ms por tecla.
Lista renderizada em lotes de 60 com `IntersectionObserver` + `content-visibility: auto`; imagens com
`loading="lazy"`; um único listener por área (delegação de eventos); cache do catálogo processado no IndexedDB (6 h).

## Estoque nas lojas

O painel mostra apenas **loja e quantidade**, com a "minha loja" (escolhida no topo) sempre na primeira linha,
busca por loja e a opção "só com estoque". Os números hoje são **simulados** (`js/stock-service.js`), gerados a
partir do código do produto e da loja, então o mesmo item sempre mostra os mesmos valores. Para ligar ao ERP, troque `forProduct(p)` por uma chamada
à API mantendo o formato `{ rows:[{store, qty, status}], total, withStock }`.

## Publicar no GitHub Pages

Em **Settings → Pages**, escolha a branch `main` e a pasta `/ (root)`. A página abre direto do `index.html`.
O Pages só serve arquivos estáticos, então lá não há o `/api/feed`: a tela abre com o catálogo de
demonstração e o XML do feed pode ser carregado pelo menu de catálogo (ícone de banco de dados) ou arrastado para a tela.
Para o feed ao vivo, hospede o `server/proxy.mjs` (ou um endpoint equivalente no ERP).
