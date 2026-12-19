/**
 * Texto de tela para os códigos que vêm do banco (situação, tipo, cargo).
 *
 * Os códigos são gravados sem acento e com sublinhado ("concluida", "em_atendimento") e várias
 * telas os imprimiam crus. Só entra no mapa o que a regra geral — trocar `_` por espaço e pôr
 * a primeira maiúscula — não resolve sozinha.
 */
window.rotulo = function (codigo) {
  if (codigo === null || codigo === undefined || codigo === '') return '—';
  var mapa = {
    concluida: 'Concluída',
    concluido: 'Concluído',
    credito_loja: 'Crédito de loja',
    convenio: 'Convênio',
    nao_compareceu: 'Não compareceu',
  };
  var chave = String(codigo);
  if (Object.prototype.hasOwnProperty.call(mapa, chave)) return mapa[chave];
  var texto = chave.replace(/_/g, ' ');
  return texto.charAt(0).toUpperCase() + texto.slice(1);
};
