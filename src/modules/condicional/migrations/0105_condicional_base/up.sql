-- 0105_condicional_base — venda condicional: o cliente leva peças para provar em casa.
-- A saída baixa o estoque na hora (a peça não está na loja); no acerto tudo volta ao
-- estoque e só o que o cliente ficou vira venda, na mesma transação.

CREATE TABLE condicionais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'finalizado', 'devolvido')),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  customer_name TEXT NOT NULL,
  due_date TEXT NOT NULL,
  notes TEXT,
  total_cents INTEGER NOT NULL,
  sale_id INTEGER,
  user_id INTEGER REFERENCES users(id),
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  uuid TEXT NOT NULL UNIQUE,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  synced_at TEXT,
  origin_machine TEXT,
  comment TEXT NOT NULL DEFAULT 'Condicionais: peças que o cliente levou para provar, com data para voltar. Vira venda só do que ele ficar.'
);

CREATE TABLE condicional_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condicional_id INTEGER NOT NULL REFERENCES condicionais(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0),
  unit_price_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  kept_qty REAL NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT 'Peças de uma condicional, com o preço congelado na saída e quanto o cliente ficou.'
);

CREATE INDEX idx_condicionais_status ON condicionais(status);
CREATE INDEX idx_condicional_items_condicional ON condicional_items(condicional_id);
