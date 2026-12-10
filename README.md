# Apuração de cupons de parceiros · Smart GR

Página para os vendedores acompanharem as vendas dos cupons de parceiros e repassarem aos parceiros.

- **Página:** publicada no GitHub Pages (link em *Settings → Pages*).
- **Dados:** a cada 10 minutos o GitHub Actions roda `scripts/atualizar.mjs`, que busca na Shopify
  os cupons com a tag `cupom-parceiro` (responsável e parceiro vêm dos metacampos
  `custom.vendedor_responsavel` e `custom.parceiro`) e as vendas por pedido do relatório de vendas
  (últimos 13 meses). O resultado vai para `dados.json`, publicado junto com a página.
  Nenhum dado de cliente é coletado.
- **GoAffPro:** BARBARAFERNANDE e CAMILABIGARELLI ficam em `config/goaffpro.json`.

## Configuração (uma vez)

1. Na Shopify, crie um app no **Dev Dashboard** com os escopos `read_discounts`, `read_orders` e
   `read_reports`, e instale na loja. Copie o **Client ID** e o **Client secret**.
2. No GitHub: *Settings → Secrets and variables → Actions → New repository secret*:
   - `SHOPIFY_SHOP` = `smart-gr-pro.myshopify.com`
   - `SHOPIFY_CLIENT_ID` = Client ID do app
   - `SHOPIFY_CLIENT_SECRET` = Client secret do app
3. *Settings → Pages → Build and deployment → Source:* **GitHub Actions**.
4. *Actions → Atualizar painel de cupons → Run workflow* para a primeira publicação.

## Manutenção

- Novo cupom de parceiro: na Shopify, adicione a tag `cupom-parceiro` e preencha os metacampos
  "Vendedor responsável" e "Parceiro". Ele entra na próxima atualização.
- Trocar o responsável de um cupom: altere o metacampo na Shopify.
- O GitHub pausa rotinas agendadas de repositórios sem atividade por 60 dias; se a página parar
  de atualizar, reative em *Actions*.
