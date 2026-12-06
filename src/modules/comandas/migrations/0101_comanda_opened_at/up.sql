-- 0101_comanda_opened_at — guarda QUANDO a comanda foi aberta.
--
-- A grade de Mesas mostra "aberta há 45 min / 2 dias". Até aqui essa hora só existia no
-- histórico de auditoria (`abrir_comanda`), então comandas antigas ou chegadas por
-- sincronização ficavam sem tempo. Agora a própria comanda carrega a data (UTC, mesmo
-- formato de datetime('now')), e ela viaja junto na sincronização.
ALTER TABLE comandas ADD COLUMN opened_at TEXT;

-- Preenche as já existentes: 1) registro de abertura na auditoria; 2) primeiro item lançado;
-- 3) última atualização da comanda (aproximação, só quando não há nada melhor).
UPDATE comandas
   SET opened_at = COALESCE(
         (SELECT MIN(a.created_at) FROM audit_logs a
           WHERE a.entity = 'comanda' AND a.action = 'abrir_comanda' AND a.entity_id = CAST(comandas.id AS TEXT)),
         (SELECT MIN(i.updated_at) FROM comanda_items i WHERE i.comanda_id = comandas.id),
         comandas.updated_at
       )
 WHERE opened_at IS NULL;
