-- 0060_blog — página Novidades do site, assinantes por e-mail e envios.
--
-- Idempotente: o migrator pode repetir a migration depois de uma falha parcial.

-- status: rascunho, publicada ou descartada. A descartada só existe para rascunho
-- automático apagado no painel: sem a linha, a importação criaria o mesmo rascunho de novo.
CREATE TABLE IF NOT EXISTS blog_posts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(120) NOT NULL UNIQUE,
  kind VARCHAR(20) NOT NULL DEFAULT 'artigo',
  title VARCHAR(200) NOT NULL,
  summary VARCHAR(300) NULL,
  body_md MEDIUMTEXT NOT NULL,
  youtube_id VARCHAR(20) NULL,
  cover_file VARCHAR(80) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'rascunho',
  source_key VARCHAR(80) NULL UNIQUE,
  author VARCHAR(100) NULL,
  published_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_blog_posts_public (status, published_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- status: pendente (falta confirmar), ativo ou saiu. O token abre a página em que a pessoa
-- confirma, escolhe os assuntos e cancela, sem senha.
CREATE TABLE IF NOT EXISTS blog_subscribers (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(160) NOT NULL UNIQUE,
  kinds VARCHAR(120) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pendente',
  token CHAR(48) NOT NULL UNIQUE,
  ip VARCHAR(64) NULL,
  last_mail_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  confirmed_at DATETIME(3) NULL,
  left_at DATETIME(3) NULL,
  KEY idx_blog_subscribers_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- status: enviando, concluida ou cancelada. request_key evita dois envios no clique duplo.
CREATE TABLE IF NOT EXISTS blog_campaigns (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_key CHAR(36) NOT NULL UNIQUE,
  subject VARCHAR(160) NOT NULL,
  intro TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'enviando',
  last_error VARCHAR(300) NULL,
  created_by VARCHAR(100) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blog_campaign_posts (
  campaign_id BIGINT NOT NULL,
  post_id BIGINT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, post_id),
  CONSTRAINT fk_blog_campaign_posts_campaign FOREIGN KEY (campaign_id) REFERENCES blog_campaigns (id) ON DELETE CASCADE,
  CONSTRAINT fk_blog_campaign_posts_post FOREIGN KEY (post_id) REFERENCES blog_posts (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- status: pendente, enviando, enviada, falhou ou cancelada.
CREATE TABLE IF NOT EXISTS blog_deliveries (
  campaign_id BIGINT NOT NULL,
  subscriber_id BIGINT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pendente',
  attempts INT NOT NULL DEFAULT 0,
  error VARCHAR(300) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (campaign_id, subscriber_id),
  KEY idx_blog_deliveries_status (status, updated_at),
  CONSTRAINT fk_blog_deliveries_campaign FOREIGN KEY (campaign_id) REFERENCES blog_campaigns (id) ON DELETE CASCADE,
  CONSTRAINT fk_blog_deliveries_subscriber FOREIGN KEY (subscriber_id) REFERENCES blog_subscribers (id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO admin_role_permissions (role_id, permission_key)
SELECT id, 'blog' FROM admin_roles WHERE slug = 'administrador';
