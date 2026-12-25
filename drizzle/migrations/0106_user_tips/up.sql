-- Dicas de uso: o que cada usuário já viu e se quer continuar vendo.
-- Preferência local deste computador (não sincroniza), como `user_startup`.
CREATE TABLE IF NOT EXISTS user_tips (
  user_id INTEGER NOT NULL,
  tip_id TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  dismissed INTEGER NOT NULL DEFAULT 0,
  last_seen_on TEXT,
  PRIMARY KEY (user_id, tip_id)
);

CREATE TABLE IF NOT EXISTS user_tip_prefs (
  user_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1
);
