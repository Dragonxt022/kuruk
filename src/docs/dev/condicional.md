# Módulo Condicional — Regras de Negócio

Venda condicional ("sacola", "mala"): o cliente leva peças de roupa ou calçado para provar em
casa e paga só o que ficar. Feito para lojas. Módulo `condicional` no painel; recurso
`condicional.vendas` em Configurações › Recursos (liga sozinho quando o módulo é liberado).

## Como o lojista registra a saída

1. Abre o **PDV** e passa as peças no carrinho (com tamanho e cor, pelo código de barras).
2. Clica em **Levar para provar (condicional)**, acima dos botões de desconto e acréscimo.
3. Escolhe o **cliente cadastrado** (obrigatório), a data para voltar (padrão: 2 dias) e, se
   quiser, uma observação.
4. **Registrar saída**: o estoque baixa na hora e aparece **Saída registrada**, com os botões
   **Imprimir** (comprovante com as peças, o valor e a assinatura), **WhatsApp** e **Sem imprimir**. Nada é cobrado e nada entra no caixa.

## Como fazer o acerto quando o cliente volta

1. Abre **Condicional** (botão no PDV com o carrinho vazio, ou o atalho na tela inicial).
2. Clica em **Cliente voltou** na linha dele.
3. Bipa o que o cliente **devolveu** (ou ajusta quantas ficou de cada peça).
4. **Cobrar no PDV**: as peças que ficaram vão para o carrinho com o preço combinado na saída;
   recebe normalmente (precisa de caixa aberto). O resto volta ao estoque.
5. Se não ficou com nada: **Devolveu tudo**.

## Regras

- Cliente cadastrado é obrigatório; kit, combo, serviço e item de produção não vão em condicional.
- O preço é o do dia da saída, mesmo que o produto mude de preço depois.
- Nada se perde se o acerto não for finalizado: a condicional continua **em aberto** e o
  estoque não muda até a venda ser concluída.
- Passou da data, aparece como **Atrasada**. O botão **WhatsApp** abre a mensagem de lembrete
  (o sistema não envia sozinho).
- A venda do acerto é uma venda normal: aparece em Vendas, caixa e relatórios, e pode ser
  devolvida ou cancelada como qualquer outra.
- Permissões: usa as de venda (`store.sales.create`); não há cargo novo para configurar.

## Erros comuns

| Mensagem | O que fazer |
| --- | --- |
| "Recurso desativado: condicional.vendas" | Liberar o módulo Condicional no painel, ou ligar em Configurações › Recursos |
| "Escolha um cliente cadastrado" | Cadastrar o cliente em Clientes antes da saída |
| "tem variações" | Escolher o tamanho/cor, não o produto principal |
| "Abra o caixa antes de realizar uma venda." | Abrir o caixa antes de cobrar o acerto |

## Arquivos-chave

`src/modules/condicional/` (regra em `condicional.ts`); PDV em
`src/modules/store/views/store-pdv.ejs`. Tabelas `condicionais` e `condicional_items`
(sincronizam). Endpoints em `/api/condicional`.
