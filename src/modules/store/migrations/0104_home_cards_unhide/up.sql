-- 0104_home_cards_unhide — o "olhinho" de ocultar atalhos da tela inicial foi removido.
-- Sem o botão de restaurar, quem tinha atalho oculto precisa recebê-lo de volta na atualização.
DELETE FROM settings WHERE key = 'interface.cards_ocultos';
