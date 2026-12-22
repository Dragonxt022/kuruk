-- 0061_client_error_detail — detalhe técnico (mensagem/causa) de cada erro de cliente.
-- Coluna opcional: os apps antigos não mandam `detail` e continuam aceitos (o cloud tira
-- o detalhe do `context` que eles já enviam). Preenche as linhas existentes pelo mesmo
-- critério: contexto em texto, ou o campo `erro` do contexto em objeto.

ALTER TABLE client_error_reports ADD COLUMN detail TEXT NULL AFTER message;

UPDATE client_error_reports
   SET detail = LEFT(JSON_UNQUOTE(context), 2000)
 WHERE detail IS NULL AND context IS NOT NULL AND JSON_TYPE(context) = 'STRING';

UPDATE client_error_reports
   SET detail = LEFT(JSON_UNQUOTE(JSON_EXTRACT(context, '$.erro')), 2000)
 WHERE detail IS NULL AND context IS NOT NULL AND JSON_TYPE(context) = 'OBJECT'
   AND JSON_TYPE(JSON_EXTRACT(context, '$.erro')) = 'STRING';
