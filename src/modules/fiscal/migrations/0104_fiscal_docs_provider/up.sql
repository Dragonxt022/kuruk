-- 0104_fiscal_docs_provider — numeração única POR EMISSOR.
--
-- O emissor simulado numera a partir de 1 na homologação, e a Focus NFe também. Sem o
-- emissor na chave, a primeira nota de teste de verdade batia no número de uma simulada.
DROP INDEX IF EXISTS idx_fiscal_docs_num;
CREATE UNIQUE INDEX idx_fiscal_docs_num
  ON fiscal_documents(model, serie, number, environment, COALESCE(provider, ''));
