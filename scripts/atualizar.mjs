// Coleta os dados de cupons de parceiros na Shopify e grava site/dados.json.
// Roda no GitHub Actions a cada 10 minutos. Nenhum dado de cliente é gravado.
//
// Segredos (Settings > Secrets and variables > Actions):
//   SHOPIFY_SHOP           ex.: smart-gr-pro.myshopify.com
//   SHOPIFY_CLIENT_ID      Client ID do app criado no Dev Dashboard
//   SHOPIFY_CLIENT_SECRET  Client secret do mesmo app
// Escopos do app: read_discounts, read_orders, read_reports

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const SHOP = process.env.SHOPIFY_SHOP;
const CLIENT_ID = process.env.SHOPIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET;
const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-10';
const MESES = Number(process.env.MESES || 13); // mês atual + 12 anteriores
const TZ = 'America/Sao_Paulo';

if (!SHOP || !CLIENT_ID || !CLIENT_SECRET) {
  console.error('Faltam os segredos SHOPIFY_SHOP, SHOPIFY_CLIENT_ID e SHOPIFY_CLIENT_SECRET.');
  process.exit(1);
}

async function pegarToken() {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
  });
  if (!r.ok) throw new Error(`Falha ao gerar token (${r.status}): ${await r.text()}`);
  const j = await r.json();
  if (!j.access_token) throw new Error('A Shopify não devolveu access_token.');
  return j.access_token;
}

async function gql(token, query, variables = {}, tentativa = 1) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 429 && tentativa < 5) { await new Promise((ok) => setTimeout(ok, 2000 * tentativa)); return gql(token, query, variables, tentativa + 1); }
  if (!r.ok) throw new Error(`GraphQL ${r.status}: ${await r.text()}`);
  const j = await r.json();
  if (j.errors) {
    const throttled = j.errors.some((e) => e.extensions && e.extensions.code === 'THROTTLED');
    if (throttled && tentativa < 5) { await new Promise((ok) => setTimeout(ok, 2000 * tentativa)); return gql(token, query, variables, tentativa + 1); }
    throw new Error(`GraphQL: ${JSON.stringify(j.errors)}`);
  }
  return j.data;
}

// ---------- Cupons de parceiros (tag + metacampos) ----------
async function cuponsShopify(token) {
  const q = `query($after: String) {
    discountNodes(first: 100, after: $after, query: "tag:'cupom-parceiro'") {
      nodes {
        vendedor: metafield(namespace: "custom", key: "vendedor_responsavel") { value }
        parceiro: metafield(namespace: "custom", key: "parceiro") { value }
        discount { ... on DiscountCodeBasic { status codes(first: 1) { nodes { code } } customerGets { value { ... on DiscountPercentage { percentage } } } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const out = [];
  let after = null;
  do {
    const d = await gql(token, q, { after });
    for (const n of d.discountNodes.nodes) {
      const disc = n.discount || {};
      const code = disc.codes && disc.codes.nodes[0] ? disc.codes.nodes[0].code : '';
      // Só entra cupom de parceiro: precisa ter o metacampo de responsável preenchido
      if (!code || !n.vendedor || !n.vendedor.value) continue;
      const v = disc.customerGets && disc.customerGets.value ? disc.customerGets.value.percentage : null;
      out.push({
        cupom: code,
        vendedor: n.vendedor.value,
        parceiro: n.parceiro ? n.parceiro.value : code,
        desconto: v == null ? null : Number(v),
        status: disc.status || '',
        origem: 'Shopify',
      });
    }
    after = d.discountNodes.pageInfo.hasNextPage ? d.discountNodes.pageInfo.endCursor : null;
  } while (after);
  return out;
}

// ---------- Datas no fuso de São Paulo ----------
function hojeSP() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function meses(qtd) {
  const [y, m] = hojeSP().split('-').map(Number);
  const z = (n) => String(n).padStart(2, '0');
  const lista = [];
  for (let i = 0; i < qtd; i++) {
    let yy = y, mm = m - i;
    while (mm <= 0) { mm += 12; yy -= 1; }
    const ultimo = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    lista.push({ inicio: `${yy}-${z(mm)}-01`, fim: `${yy}-${z(mm)}-${z(ultimo)}` });
  }
  return lista;
}

// ---------- Vendas por pedido (relatório de vendas / ShopifyQL) ----------
async function vendasPorPedido(token, codigos) {
  const lista = [...new Set(codigos.flatMap((c) => [c, c.toUpperCase()]))]
    .filter((c) => /^[A-Za-z0-9_-]+$/.test(c))
    .map((c) => `'${c}'`).join(', ');
  const linhas = [];
  for (const per of meses(MESES)) {
    const sql = `FROM sales SHOW orders, gross_sales, discounts, net_sales GROUP BY order_name, discount_code, day WHERE discount_code IN (${lista}) SINCE ${per.inicio} UNTIL ${per.fim} ORDER BY day DESC LIMIT 1000`;
    const d = await gql(token, `query($q: String!) { shopifyqlQuery(query: $q) { parseErrors tableData { rows } } }`, { q: sql });
    const r = d.shopifyqlQuery;
    if (r.parseErrors && r.parseErrors.length) throw new Error(`ShopifyQL (${per.inicio}): ${r.parseErrors.join('; ')}`);
    const rows = (r.tableData && r.tableData.rows) || [];
    if (rows.length >= 1000) console.warn(`Atenção: ${per.inicio} chegou a 1000 linhas; pode haver pedidos de fora.`);
    for (const x of rows) {
      if (!x.discount_code) continue;
      linhas.push({
        pedido: x.order_name,
        cupom: String(x.discount_code).toUpperCase(),
        dia: String(x.day).slice(0, 10),
        pedidos: Number(x.orders) || 0,
        bruto: Number(x.gross_sales) || 0,
        descontos: 0 - (Number(x.discounts) || 0) + 0,
        liquido: Number(x.net_sales) || 0,
      });
    }
  }
  return linhas;
}

async function main() {
  const token = await pegarToken();
  const goaffpro = JSON.parse(await readFile(new URL('../config/goaffpro.json', import.meta.url), 'utf8'));
  const cupons = [...(await cuponsShopify(token)), ...goaffpro];
  const vendas = await vendasPorPedido(token, cupons.map((c) => c.cupom));
  const periodo = meses(MESES);
  const dados = {
    atualizado_em: new Date().toISOString(),
    periodo_disponivel: { inicio: periodo[periodo.length - 1].inicio, fim: hojeSP() },
    cupons,
    vendas,
  };
  await mkdir(new URL('../site/', import.meta.url), { recursive: true });
  await writeFile(new URL('../site/dados.json', import.meta.url), JSON.stringify(dados));
  console.log(`OK: ${cupons.length} cupons, ${vendas.length} linhas de venda.`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
