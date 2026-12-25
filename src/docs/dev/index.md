# Documentação Técnica — Índice

Regras de negócio por módulo, para suporte e treinamento de agentes de IA. É a versão técnica
(administrador), separada da wiki do cliente.

## Como usar

- Cada documento descreve **um módulo**: visão geral, entidades, regras, integrações,
  sincronização, permissões, endpoints, erros comuns e arquivos-chave.
- O conteúdo vive em `src/docs/dev/*.md` (Markdown), versionado no repositório — legível
  tanto aqui quanto direto no código.
- Acesso restrito: permissão `dev.docs.view` (por padrão, só o Administrador).

## Módulos

| Documento | Assunto |
| --- | --- |
| [Estoque](/admin/documentacao?doc=estoque) | Produtos, saldo/ledger, lotes, FIFO, validade, custo/CMV, compras, NF-e |
| [Vendas / PDV](/admin/documentacao?doc=vendas) | Venda, pagamentos, cancelamento, devolução, orçamentos |
| [Condicional](/admin/documentacao?doc=condicional) | Cliente leva peças para provar em casa: saída, acerto e devolução |
| [Módulos, recursos e tela inicial](/admin/documentacao?doc=modulos) | Ativação automática de módulos, atalhos do início e como reexibir |
| [Financeiro](/admin/documentacao?doc=financeiro) | Caixa, contas a pagar/receber, formas de pagamento, convênios |
| [Fiscal](/admin/documentacao?doc=fiscal) | NFC-e, certificado, prontidão, emissão e cancelamento |
| [Comercial](/admin/documentacao?doc=comercial) | Clientes, fornecedores, categorias, listas de preço |
| [Comandas](/admin/documentacao?doc=comandas) | Mesas e comandas |
| [Cardápio Online / QR](/admin/documentacao?doc=cardapio-online) | Cardápio público, QR da mesa, pedido do cliente e recompra |
| [Food Service](/admin/documentacao?doc=foodservice) | Cozinha (KDS) e roteamento de produção |
| [Download do instalador](/admin/documentacao?doc=downloads) | Cadastro obrigatório, token de download, leads e painel |
| [Etiquetas](/admin/documentacao?doc=etiquetas) | Gerador de etiquetas de produto |
| [Kuruk Odonto](/admin/documentacao?doc=odonto) | Pacientes, ficha clínica, profissionais e procedimentos |
| [Perfis por segmento](/admin/documentacao?doc=segmentos) | O que ligar em cada ramo (módulos, recursos e cargos) |
| [Assinatura](/admin/documentacao?doc=assinatura) | Cobrança e pagamento online (Pix, boleto, cartão) via Mercado Pago |
| [DRE](/admin/documentacao?doc=dre) | Demonstrativo de resultado |
| [Painel](/admin/documentacao?doc=painel) | Painel de controle (KPIs) |
| [NF-e](/admin/documentacao?doc=nfe) | Importação de NF-e de compra |
| [KURUK IA](/admin/documentacao?doc=kuruk-ia) | Chat de suporte com IA (Ollama/OpenAI/DeepSeek/Claude) sobre a documentação e a wiki |

## Arquitetura e dependências

O Core não conhece os módulos: cada um se registra por manifesto (`module.manifest.ts`) e
expõe serviços pelo registry. Um módulo só usa outro via serviço registrado ou repositório
compartilhado.

```
core
 ├─ commercial ── nfe
 │             ├─ labels
 │             └─ odonto  (paciente é um cliente + ficha clínica própria)
 ├─ finance
 ├─ store            (depende de commercial + finance)
 │    └─ fiscal      (depende de commercial + store)
 ├─ comandas         (usa commercial + store + foodservice)
 ├─ foodservice
 ├─ dre
 └─ overview         (lê commercial + finance + store + dre; sempre ativo)
```

Fluxo de dados do dia a dia:

```
compra / NF-e  ─►  estoque (ledger + lotes)  ─►  venda  ─►  caixa
                         ▲                          │
                    custo/CMV                       ▼
                         └──────────────  DRE / Painel
```

## Conceitos que atravessam os módulos

- **Ledger**: saldo de estoque e de caixa são derivados de movimentações append-only, nunca
  editados direto. `stock_qty` não sincroniza — é recalculado.
- **Retrocompatibilidade**: mudanças são aditivas; comportamento novo entra por configuração
  com padrão que preserva o que já existia.
- **Recursos (capabilities)**: funcionalidades opcionais nascem desligadas; quando o módulo é
  liberado no painel elas ligam sozinhas (ver `modulos.md`). Ajuste em Configurações › Recursos.
- **Abertura por usuário**: `user_startup` guarda, por usuário, um módulo e a opção de tela
  cheia para abrir o Kuruk direto nele. Configurada em Usuários › Editar, desligada por
  padrão e revalidada contra as permissões do usuário a cada abertura; não sincroniza.
- **Segredos**: chaves sensíveis ficam no cofre (`core/secrets`), nunca na tabela `settings`.
- **Sincronização**: tabelas declaram `syncTables`; FKs viram UUIDs; conflitos por
  last-write-wins com auditoria. Tabelas derivadas/config locais ficam de fora.
