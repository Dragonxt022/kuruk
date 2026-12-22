DROP TRIGGER IF EXISTS trg_products_barcode_family_ins;
DROP TRIGGER IF EXISTS trg_products_barcode_family_upd;
UPDATE products SET barcode = NULL
WHERE deleted_at IS NULL AND barcode IS NOT NULL AND id NOT IN (
  SELECT MIN(id) FROM products WHERE deleted_at IS NULL AND barcode IS NOT NULL GROUP BY barcode
);
CREATE UNIQUE INDEX idx_products_barcode_unique ON products(barcode) WHERE deleted_at IS NULL AND barcode IS NOT NULL;
