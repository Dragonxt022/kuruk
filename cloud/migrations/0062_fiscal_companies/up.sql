-- 0062_fiscal_companies — lojas cadastradas na Focus NFe pela conta principal do Kuruk.
--
-- O token MASTER fica só no ambiente do servidor (FOCUS_NFE_MASTER_TOKEN). Aqui ficam os
-- tokens de cada loja, cifrados. Certificado, senha e CSC passam pela nuvem a caminho da
-- Focus e nunca são gravados.
CREATE TABLE fiscal_companies (
  company_uuid VARCHAR(64) NOT NULL PRIMARY KEY,
  cnpj VARCHAR(14) NOT NULL,
  focus_id BIGINT NOT NULL,
  token_homologacao_enc VARCHAR(1024) NOT NULL,
  token_producao_enc VARCHAR(1024) NULL,
  test_ok_at DATETIME(3) NULL,
  production_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_fiscal_companies_cnpj (cnpj)
) ENGINE=InnoDB;

-- Aceite do valor mensal da nota fiscal. Cada linha guarda o preço que o cliente VIU: se o
-- preço mudar depois, quem já aceitou continua com o valor combinado.
CREATE TABLE fiscal_acceptances (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_uuid VARCHAR(64) NOT NULL,
  price_cents INT NOT NULL,
  included_notes INT NULL,
  accepted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_fiscal_acceptances_company (company_uuid, id)
) ENGINE=InnoDB;
