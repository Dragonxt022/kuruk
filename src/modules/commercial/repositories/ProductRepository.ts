import { BaseRepository, type Row } from '../../../core/database/repository';

export interface ProductRow extends Row {
  id: number;
  name: string;
  description: string | null;
  sku: string | null;
  barcode: string | null;
  category_id: number | null;
  unit: string;
  price_cents: number;
  cost_cents: number;
  track_stock: number;
  stock_qty: number;
  min_stock: number;
  favorite: number;
  active: number;
  purchase_unit: string | null;
  purchase_unit_qty: number | null;
  image_url: string | null;
  /** Id da foto no banco de imagens do Kuruk Cloud (catalog_images.id), quando vinculada. */
  catalog_image_id: number | null;
  product_type: string;
  parent_product_id: number | null;
  visivel_cardapio: number;
  controla_lote: number;
}

const PRODUCT_COLS = `p.id, p.name, p.description, p.sku, p.barcode, p.category_id, c.name AS category,
  p.unit, p.price_cents, p.cost_cents, p.track_stock, p.stock_qty, p.min_stock, p.favorite, p.active,
  p.purchase_unit, p.purchase_unit_qty, p.image_url, p.catalog_image_id, p.updated_at, p.product_type, p.parent_product_id, p.visivel_cardapio, p.controla_lote,
  p.ncm, p.cest, p.csosn, p.cst, p.origem, p.unit_fiscal,
  (SELECT pai.barcode FROM products pai WHERE pai.id = p.parent_product_id) AS parent_barcode,
  c.image_url AS category_image_url,
  (SELECT EXISTS(SELECT 1 FROM complement_group_items cgi WHERE cgi.product_id = p.id AND cgi.deleted_at IS NULL) OR p.product_type = 'complemento') AS is_complement`;

export class ProductRepository extends BaseRepository<ProductRow> {
  constructor() {
    super('products');
  }

  findDetailed(id: number | string): Row | undefined {
    return this.rawOne(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.id = ? AND p.deleted_at IS NULL`,
      id,
    );
  }

  search(query: string, limit?: number): Row[] {
    let sql = `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL
         AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
         AND (p.name LIKE ? OR p.barcode = ? OR p.sku = ?
              OR p.parent_product_id IN (SELECT pai.id FROM products pai WHERE pai.barcode = ? AND pai.deleted_at IS NULL)
              OR EXISTS (SELECT 1 FROM product_barcodes pb
                          WHERE pb.product_id = p.id AND pb.barcode = ? AND pb.deleted_at IS NULL))
       ORDER BY p.favorite DESC, p.name`;
    const params: unknown[] = [`%${query}%`, query, query, query, query];
    if (limit && limit > 0) { sql += ' LIMIT ?'; params.push(limit); }
    return this.raw(sql, ...params);
  }

  searchAll(query: string, limit?: number): Row[] {
    let sql = `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL
         AND (p.name LIKE ? OR p.barcode = ? OR p.sku = ?
              OR p.parent_product_id IN (SELECT pai.id FROM products pai WHERE pai.barcode = ? AND pai.deleted_at IS NULL)
              OR EXISTS (SELECT 1 FROM product_barcodes pb
                          WHERE pb.product_id = p.id AND pb.barcode = ? AND pb.deleted_at IS NULL))
       ORDER BY p.favorite DESC, p.name`;
    const params: unknown[] = [`%${query}%`, query, query, query, query];
    if (limit && limit > 0) { sql += ' LIMIT ?'; params.push(limit); }
    return this.raw(sql, ...params);
  }

  listTopLevel(): Row[] {
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.parent_product_id IS NULL
         AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
       ORDER BY p.favorite DESC, p.name`,
    );
  }

  /**
   * Tudo que pode ir para o carrinho — inclusive as VARIANTES (filhas), que listTopLevel
   * exclui por filtrar parent_product_id IS NULL. Só o pai variante fica de fora, porque
   * ele não é vendável. Usado pelo PDV para validar o carrinho restaurado do localStorage:
   * com listTopLevel, toda linha de variação era descartada como "produto inexistente".
   */
  listSellable(): Row[] {
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL
         AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
       ORDER BY p.favorite DESC, p.name`,
    );
  }

  listAll(): Row[] {
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.parent_product_id IS NULL
       ORDER BY p.favorite DESC, p.name`,
    );
  }

  /**
   * Busca só os produtos pedidos. O PDV usa isto para validar o carrinho restaurado do
   * localStorage — antes ele baixava o catálogo vendável INTEIRO só para conferir 1 ou 2
   * itens, o que pesa muito no celular pela rede local.
   */
  listSellableByIds(ids: number[]): Row[] {
    const clean = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (!clean.length) return [];
    const placeholders = clean.map(() => '?').join(', ');
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.id IN (${placeholders})
         AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
       ORDER BY p.name`,
      ...clean,
    );
  }

  /** Vendáveis marcados como favoritos — a grade de acesso rápido do PDV. */
  listFavorites(limit = 40): Row[] {
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.favorite = 1
         AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
       ORDER BY p.name LIMIT ?`,
      limit,
    );
  }

  findByBarcode(barcode: string): Row | undefined {
    const direct = this.rawOne(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.barcode = ? AND p.deleted_at IS NULL
          AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)`,
      barcode,
    );
    if (direct) return direct;
    // Código secundário (caixa/lastro/inner): o produto é o mesmo — bipar a caixa acha o
    // produto. A quantidade por embalagem fica em product_barcodes.pack_qty para uma
    // futura multiplicação no PDV.
    return this.rawOne(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
         JOIN product_barcodes pb ON pb.product_id = p.id
        WHERE pb.barcode = ? AND pb.deleted_at IS NULL AND p.deleted_at IS NULL
          AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
        LIMIT 1`,
      barcode,
    );
  }

  /**
   * Tudo que um código bipado pode ser no caixa. Mais de um resultado quando as variações
   * dividem o código (nas próprias linhas ou no produto-pai): aí o operador escolhe.
   */
  findSellableByBarcode(barcode: string): Row[] {
    const exact = this.sellableByExactBarcode(barcode);
    if (exact.length) return exact;
    const byId = new Map<unknown, Row>();
    for (const code of this.similarBarcodes(barcode)) {
      for (const row of this.sellableByExactBarcode(code)) byId.set((row as unknown as { id: number }).id, row);
    }
    return [...byId.values()];
  }

  /**
   * Códigos cadastrados que são o mesmo que o leitor mandou, escrito de outro jeito: com
   * Caps Lock as letras saem trocadas, e zeros à esquerda somem no Excel ou são
   * acrescentados pelo leitor (UPC lido como EAN-13). Só vale quando o código exato não existe.
   */
  private similarBarcodes(barcode: string): string[] {
    const code = barcode.trim();
    if (!code) return [];
    const semZeros = /^\d+$/.test(code) ? code.replace(/^0+/, '') : '';
    const find = (where: string, value: string): string[] =>
      (this.raw(
        `SELECT barcode FROM products WHERE deleted_at IS NULL AND ${where}
         UNION SELECT barcode FROM product_barcodes WHERE deleted_at IS NULL AND ${where}`,
        value, value,
      ) as unknown as { barcode: string }[]).map((r) => r.barcode);
    const sameLetters = find('TRIM(barcode) = ? COLLATE NOCASE', code);
    if (sameLetters.length || !semZeros) return sameLetters;
    return find("LTRIM(TRIM(barcode), '0') = ?", semZeros);
  }

  private sellableByExactBarcode(barcode: string): Row[] {
    const own = this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.deleted_at IS NULL AND p.active = 1
          AND NOT (p.product_type = 'variante' AND p.parent_product_id IS NULL)
          AND (p.barcode = ?
               OR p.id IN (SELECT pb.product_id FROM product_barcodes pb WHERE pb.barcode = ? AND pb.deleted_at IS NULL))
        ORDER BY p.id`,
      barcode, barcode,
    );
    // Código próprio da variação vence o do pai.
    if (own.length) return own;
    return this.raw(
      `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.deleted_at IS NULL AND p.active = 1
          AND p.parent_product_id IN (
            SELECT pai.id FROM products pai WHERE pai.deleted_at IS NULL
              AND (pai.barcode = ?
                   OR pai.id IN (SELECT pb.product_id FROM product_barcodes pb WHERE pb.barcode = ? AND pb.deleted_at IS NULL)))
        ORDER BY p.id`,
      barcode, barcode,
    );
  }

  /** Produto a abrir no cadastro: código dividido entre variações abre o produto-pai. */
  findForEditByBarcode(barcode: string): Row | undefined {
    const rows = this.raw('SELECT id, parent_product_id FROM products WHERE barcode = ? AND deleted_at IS NULL', barcode);
    if (!rows.length) return this.findByBarcode(barcode);
    const first = rows[0] as unknown as { id: number; parent_product_id: number | null };
    return this.findDetailed(rows.length > 1 ? (first.parent_product_id ?? first.id) : first.id);
  }

  findVariants(parentId: number): Row[] {
    return this.raw(
      `SELECT ${PRODUCT_COLS},
              (SELECT json_group_array(json_object('attribute_id', pvv.attribute_id, 'attribute_name', pa.name, 'value_id', pvv.attribute_value_id, 'value', pav.value))
               FROM product_variant_values pvv
               LEFT JOIN product_attributes pa ON pa.id = pvv.attribute_id
               LEFT JOIN product_attribute_values pav ON pav.id = pvv.attribute_value_id
               WHERE pvv.product_id = p.id AND pvv.deleted_at IS NULL) AS variant_attrs
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.parent_product_id = ? AND p.deleted_at IS NULL
       ORDER BY p.name`,
      parentId,
    );
  }

  softDeleteWithVariants(id: number | string): void {
    this.transaction(() => {
      this.rawRun(
        `UPDATE products SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE parent_product_id = ?`,
        id,
      );
      this.softDelete(id);
    });
  }

  setFavorite(id: number | string, favorite: boolean): void {
    this.update(id, { favorite: favorite ? 1 : 0 } as unknown as Partial<ProductRow>);
  }

  setCardapioOnline(id: number | string, visivel: boolean): void {
    this.update(id, { visivel_cardapio: visivel ? 1 : 0 } as unknown as Partial<ProductRow>);
  }

  updateStock(id: number | string, qty: number): void {
    this.rawRun("UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ?", qty, id);
  }

  updateCost(id: number | string, costCents: number): void {
    this.rawRun("UPDATE products SET cost_cents = ?, updated_at = datetime('now') WHERE id = ?", costCents, id);
  }

  generateAutoSku(id: number): void {
    this.rawRun("UPDATE products SET sku = ? WHERE id = ?", `P${String(id).padStart(6, '0')}`, id);
  }
}

export const productRepository = new ProductRepository();
