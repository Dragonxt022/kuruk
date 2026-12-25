# Dicas de uso — como funciona

Uma lâmpada no cabeçalho guarda as dicas da tela em que a pessoa está. Sozinha, abre só uma
faixinha com o título (some em 12 segundos); um clique mostra o texto. Funciona sem internet.

## Para quem usa

- **Fechar (×)**: some agora; a dica volta em outro dia (no máximo 3 vezes sozinha).
- **Não mostrar de novo**: aquela dica não abre mais sozinha, mas continua na lâmpada.
- **Desligar dicas**: nada abre sozinho. A lâmpada permite ligar de novo ou ver tudo outra vez.
- Cada usuário tem o seu histórico. Ele fica neste computador (não sincroniza).

## Quando abre sozinha

Só se as dicas estiverem ligadas, no máximo **uma por tela por dia** e com pelo menos 3 minutos
entre uma e outra. Nunca abre no PDV, na cozinha, na comanda aberta, na importação de NF-e, no
celular, com janela aberta ou durante o tutorial da tela — nesses casos só a bolinha da lâmpada avisa.

O cartão não chama `focus()`, não escuta o teclado e o clique nele não tira o foco do campo em
uso: o leitor de código de barras continua funcionando com a dica aberta.

## O que cada um vê

A dica só aparece se o módulo está no plano, o recurso está ligado e o usuário tem a permissão.
Dicas sobre saldo somem com o controle de estoque desligado. Algumas dependem da situação da
loja (caixa fechado, nenhum produto, nenhuma mesa...) e passam na frente das outras.

## Para quem programa

- Conteúdo: `src/core/tips/content/<modulo>.ts`. Regras: `src/core/tips/service.ts`.
- Tela: `src/public/js/dicas.js`, `src/public/css/dicas.css`, incluídos por `partials/nav.ejs`.
- API: `GET /api/tips?path=`, `POST /api/tips/:id/seen|dismiss`, `/enabled`, `/reset`.
- Tabelas: `user_tips` e `user_tip_prefs` (migration `0106_user_tips`).
- **Tela ou módulo novo precisa de dica**: registre o pacote em `TIP_PACKS`. O teste
  `node scripts/kuruk test:dicas` falha se faltar.
- O `id` da dica é o que fica gravado como "já vi": não renomeie. Texto de até 190 letras, e só
  sobre o que existe na tela.
