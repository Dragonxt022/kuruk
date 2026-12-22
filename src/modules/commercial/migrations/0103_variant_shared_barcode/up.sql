-- 0103_variant_shared_barcode — variações do mesmo produto podem dividir o código de barras.
--
-- Muita confecção usa um código só para P, M e G. O índice único recusava isso; a regra
-- passa a ser "o código não se repete entre produtos DIFERENTES". Índice não expressa isso
-- (compara família, não linha), por isso são gatilhos — com a mesma mensagem do índice, que
-- as telas já traduzem para o lojista.
DROP INDEX IF EXISTS idx_products_barcode_unique;

CREATE TRIGGER trg_products_barcode_family_ins AFTER INSERT ON products
WHEN NEW.barcode IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: products.barcode')
   WHERE EXISTS (
     SELECT 1 FROM products o
      WHERE o.barcode = NEW.barcode AND o.deleted_at IS NULL AND o.id <> NEW.id
        AND COALESCE(o.parent_product_id, o.id) <> COALESCE(NEW.parent_product_id, NEW.id));
END;

CREATE TRIGGER trg_products_barcode_family_upd AFTER UPDATE OF barcode, deleted_at, parent_product_id ON products
WHEN NEW.barcode IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: products.barcode')
   WHERE EXISTS (
     SELECT 1 FROM products o
      WHERE o.barcode = NEW.barcode AND o.deleted_at IS NULL AND o.id <> NEW.id
        AND COALESCE(o.parent_product_id, o.id) <> COALESCE(NEW.parent_product_id, NEW.id));
END;
