-- 0062_admin_push — aparelhos do atendimento que pediram aviso (Web Push) de suporte.
-- A chave é o hash do endpoint: reativar no mesmo aparelho atualiza a linha, sem duplicar.

CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
  endpoint_hash CHAR(64) PRIMARY KEY,
  username VARCHAR(120) NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh VARCHAR(255) NOT NULL,
  auth VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;
