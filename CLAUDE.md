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
- **Os adicionais acompanham a quantidade do principal** (2 X-Burger levam 2 Bacon). Vale no PDV, nas Mesas e no pedido por QR, para principal vendido por unidade (numa pesagem, o adicional é o daquela porção).
- **Adicional não entra como item avulso** (sem preço próprio ou cadastrado como complemento): só dentro de um produto principal.
- **Clicar no produto do carrinho** (ou em "+ Complementos") reabre a modal para alterar os complementos.
- **Dá para desfazer um lançamento** direto na lista "Adicionar produtos", sem sair dela.
- Toda tabela de produtos (PDV e cadastro) mostra **SKU e código de barras** (código grande aparece abreviado) e a **quantidade na venda** bem visível.

- **No fechamento da comanda o caixa inclui, remove e muda a quantidade** ali mesmo; a mudança vale na mesa. Remover pede confirmação (ou o PIN, se ligado).

### Mesas
- **Mesa só fica ocupada quando tem item.** Tocar na mesa e sair sem lançar nada a deixa livre, com R$ 0,00 nunca aparecendo como ocupada. O tempo "aberta há" conta do primeiro item.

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
- Botões de ação mostram o **nome junto do ícone**, também no celular; texto apagado continua legível no modo escuro.
- No celular, **"Finalizar" e "Editar" aparecem uma vez só** (na barra fixa de baixo).
- O botão de ajuda (chat) não fica em cima de botão importante, também no celular e tablet.
- Ao falar de uma tela, abrir a tela para o Bruno ver.

## Ambiente
- `npm run dev:electron` usa `database/kuruk.db`; o Kuruk instalado usa `%APPDATA%\Kuruk`; a demonstração usa `demo-data/`.
- Com o app de desenvolvimento aberto, **não recompilar o `better-sqlite3`** nem fechar o app. Rodar testes com o Node do Electron (`ELECTRON_RUN_AS_NODE=1`).
- Teste de integração sempre em banco descartável (`node scripts/test-isolated.js <arquivo>`).
