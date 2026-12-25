/**
 * Dicas contextuais de uso. O conteúdo fica em `content/<modulo>.ts`; as regras de quem vê
 * o quê, em `service.ts`. Ver src/docs/dev/dicas.md.
 */

/** Situação da loja que torna uma dica oportuna (consultada no banco na hora). */
export type TipSignal =
  | 'sem_produtos'
  | 'sem_clientes'
  | 'sem_fornecedores'
  | 'sem_vendas'
  | 'sem_mesas'
  | 'sem_cozinha'
  | 'sem_pacientes'
  | 'sem_profissionais'
  | 'caixa_fechado';

export interface TipLink {
  rotulo: string;
  href: string;
  /** Sem a permissão, o link some (a dica continua). */
  permissao?: string;
  recurso?: string;
}

export interface Tip {
  /** Estável para sempre: é o que fica gravado como "já vi". */
  id: string;
  /** Caminho da tela; `:id` casa com um trecho qualquer. */
  rota: string;
  titulo: string;
  texto: string;
  permissao?: string;
  /** Capability que precisa estar ligada. */
  recurso?: string;
  /** Fala de saldo em estoque: some quando o controle de quantidade está desligado. */
  estoque?: true;
  /** Só aparece enquanto a loja estiver nesta situação — e passa na frente das outras. */
  quando?: TipSignal;
  link?: TipLink;
}

export interface TipPack {
  /** Id do manifesto do módulo, ou `core` para as telas do sistema. */
  modulo: string;
  /** Capability exigida por todas as dicas do pacote. */
  recurso?: string;
  dicas: Tip[];
}
