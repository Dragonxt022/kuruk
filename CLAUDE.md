# Kuruk: regras do projeto

## Antes de mudar qualquer coisa
1. Ler as regras de negócio abaixo e conferir se a mudança quebra alguma.
2. Quando o Bruno explicar uma regra nova ou corrigir um comportamento, anotar aqui na mesma tarefa.
3. Se um pedido contrariar uma regra anotada, avisar antes de fazer.

## Regras de negócio

### Venda no PDV
- **Produto por peso/volume (kg, g, L, ml) pede o peso antes de entrar na venda.** Nunca lançar "1" sozinho: o preço é por quilo (R$ 65/kg viraria R$ 65 de sorvete).
- **Pesagem nunca soma.** Cada pesagem é uma linha própria (PDV, Mesas, cupom, devolução). Só item por unidade inteira pode agrupar.
- **Complemento depende do item principal.** Removendo o principal, os complementos saem juntos. Complemento não fica solto na venda.
- **Dá para desfazer um lançamento** direto na lista "Adicionar produtos", sem sair dela.
- A lista de produtos mostra **SKU e código de barras** (código grande aparece abreviado) e a **quantidade na venda** bem visível.

### Caixa
- **Fundo de troco já vem preenchido** com o valor contado no último fechamento; na primeira vez, 0,00.
- **Aviso de caixa aberto há mais de 24h não se repete** a cada tela: uma vez por dia; o sino continua avisando.

### Tela inicial
- A ordem dos módulos segue o ramo do negócio; o que está desligado não aparece.
- A engrenagem tem **um único** botão "Voltar ao padrão" (ordem e módulos).

## Telas
- Botões com ícone e com espaço entre eles; nada colado.
- Nome de item nunca cortado ou quebrado letra por letra.
- Tabelas com linhas zebradas.
- O botão de ajuda (chat) não fica em cima de botão importante, também no celular e tablet.
- Ao falar de uma tela, abrir a tela para o Bruno ver.

## Ambiente
- `npm run dev:electron` usa `database/kuruk.db`; o Kuruk instalado usa `%APPDATA%\Kuruk`; a demonstração usa `demo-data/`.
- Com o app de desenvolvimento aberto, **não recompilar o `better-sqlite3`** nem fechar o app. Rodar testes com o Node do Electron (`ELECTRON_RUN_AS_NODE=1`).
- Teste de integração sempre em banco descartável (`node scripts/test-isolated.js <arquivo>`).
