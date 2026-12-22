DROP INDEX IF EXISTS idx_fiscal_docs_num;
CREATE UNIQUE INDEX idx_fiscal_docs_num ON fiscal_documents(model, serie, number, environment);
