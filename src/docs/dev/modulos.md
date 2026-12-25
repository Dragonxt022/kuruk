# Módulos, Recursos e Tela Inicial

## Liberei um módulo no painel. O que acontece no computador da loja?

Nada precisa ser feito lá. Na próxima conferência da licença (ao abrir o Kuruk, ao sincronizar
ou em até 4 horas) o módulo:

- aparece na tela inicial e no menu, mesmo que o ramo do negócio o escondesse;
- é marcado em **Personalizar o início** (engrenagem);
- tem os recursos ligados em **Configurações › Recursos** (os marcados como *beta* continuam
  desligados, por escolha de quem usa).

Para forçar na hora: **Sincronizar agora**, ou feche e abra o Kuruk.

Isso vale só para o que é novo. Um recurso que o lojista desligar depois continua desligado.
Se o módulo for retirado e liberado de novo no painel (com o computador conferindo a licença
entre as duas mudanças), ele volta a ser ativado.

## Sumiu um atalho da tela inicial

Não existe mais o botão de "olho" para ocultar atalhos: todos os que estavam ocultos voltaram
na atualização. Se um módulo inteiro não aparece, abra a **engrenagem** ao lado da busca e
marque o módulo; se ele não estiver na lista, não está liberado no plano.

O gráfico "Evolução do negócio" ainda pode ser recolhido; o botão com o olho ao lado da busca
traz de volta.

## Arquivos-chave

`src/core/license/moduleActivation.ts`, `src/core/config/businessProfile.ts`,
`src/views/home.ejs`.
