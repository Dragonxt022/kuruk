-- 0100_nfe_fiscal_backfill — completa o NCM dos produtos que vieram de uma NF-e.
--
-- Até aqui o importador guardava o NCM só no item da nota (purchase_invoice_items)
-- e deixava `products.ncm` vazio. Quem importava a primeira compra via a tela
-- "Dados fiscais dos produtos" pedindo para digitar de novo o mesmo NCM que o XML
-- já trazia. A importação nova grava direto no produto; esta migration acerta o que
-- já foi importado antes.
--
-- Só preenche campo vazio: NCM revisado pelo lojista nunca é sobrescrito por uma
-- nota antiga. Usa o item mais recente que aponta para o produto.

UPDATE products
   SET ncm = (
         SELECT replace(pii.ncm, '.', '')
           FROM purchase_invoice_items pii
          WHERE pii.product_id = products.id
            AND pii.deleted_at IS NULL
            AND pii.ncm IS NOT NULL
            AND length(trim(replace(pii.ncm, '.', ''))) = 8
          ORDER BY pii.id DESC
          LIMIT 1
       ),
       updated_at = datetime('now')
 WHERE (ncm IS NULL OR trim(ncm) = '')
   AND EXISTS (
         SELECT 1
           FROM purchase_invoice_items pii
          WHERE pii.product_id = products.id
            AND pii.deleted_at IS NULL
            AND pii.ncm IS NOT NULL
            AND length(trim(replace(pii.ncm, '.', ''))) = 8
       );
