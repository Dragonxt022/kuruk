import type { TipPack } from '../types';

const O = '/app/odonto';
const PAC = O + '/pacientes/:id';

const pack: TipPack = {
  modulo: 'odonto',
  dicas: [
    { id: 'odonto.painel.dia', rota: O + '/painel', permissao: 'odonto.reports.view', titulo: 'O consultório hoje', texto: 'Veja os próximos atendimentos e os relatórios, e exporte em CSV quando precisar.' },
    { id: 'odonto.agenda.profissional', rota: O + '/agenda', permissao: 'odonto.agenda.manage', quando: 'sem_profissionais', titulo: 'Cadastre quem atende', texto: 'A agenda é organizada por profissional. Cadastre pelo menos um, com o CRO.', link: { rotulo: 'Profissionais', href: O + '/profissionais', permissao: 'odonto.professionals.manage' } },
    { id: 'odonto.agenda.horarios', rota: O + '/agenda', permissao: 'odonto.agenda.manage', titulo: 'Horários livres', texto: 'Escolha o profissional no topo para ver os horários vagos. Alterne entre dia, semana e mês.' },
    { id: 'odonto.agenda.situacao', rota: O + '/agenda', permissao: 'odonto.agenda.manage', titulo: 'Marque o que aconteceu', texto: 'Confirme, inicie o atendimento, marque como atendido ou registre a falta direto no agendamento.' },
    { id: 'odonto.pacientes.primeiro', rota: O + '/pacientes', permissao: 'odonto.patients.create', quando: 'sem_pacientes', titulo: 'Seu primeiro paciente', texto: 'Clique em “Novo paciente”. O paciente também vira um cliente, para a cobrança do tratamento.' },
    { id: 'odonto.pacientes.ficha', rota: O + '/pacientes', permissao: 'odonto.patients.view', titulo: 'Tudo fica na ficha', texto: '“Abrir ficha” reúne anamnese, prontuário, odontograma, planos, exames e documentos.' },
    { id: 'odonto.ficha.ordem', rota: PAC, permissao: 'odonto.patients.view', titulo: 'Por onde começar', texto: 'Primeiro a anamnese, depois o odontograma e então o plano de tratamento.' },
    { id: 'odonto.anamnese.revisao', rota: PAC + '/anamnese', permissao: 'odonto.clinical.view', titulo: 'Nada se apaga', texto: 'Cada vez que salvar, fica uma nova versão. As respostas antigas continuam no histórico.' },
    { id: 'odonto.anamnese.modelos', rota: O + '/anamnese-modelos', permissao: 'odonto.clinical.view', titulo: 'Seu questionário', texto: 'Monte as perguntas do jeito da clínica. Uma nova versão não altera o que já foi respondido.' },
    { id: 'odonto.prontuario.evolucao', rota: PAC + '/prontuario', permissao: 'odonto.clinical.view', titulo: 'Anote cada atendimento', texto: 'Use “Nova evolução”. Para corrigir, “Retificar” cria outra versão e guarda o motivo.' },
    { id: 'odonto.odontograma.dente', rota: PAC + '/odontograma', permissao: 'odonto.clinical.view', titulo: 'Clique no dente', texto: 'Clique num dente ou numa face para registrar a situação e ver o histórico dele.' },
    { id: 'odonto.planos.cobranca', rota: PAC + '/planos', permissao: 'odonto.plans.view', titulo: 'Do orçamento à cobrança', texto: 'Monte o plano, marque como apresentado, aprove e use “Gerar cobrança”. A conta vai para o Financeiro.' },
    { id: 'odonto.exames.fotos', rota: PAC + '/exames', permissao: 'odonto.exams.view', titulo: 'Antes, durante e depois', texto: 'Anexe radiografias e fotos. Marcando a fase da foto, dá para comparar a evolução.' },
    { id: 'odonto.documentos.emitir', rota: PAC + '/documentos', permissao: 'odonto.documents.view', titulo: 'Atestado, receita e contrato', texto: 'Escolha um modelo, confira o rascunho e emita. Documento emitido não se edita: cria-se uma nova versão.' },
    { id: 'odonto.modelos.variaveis', rota: O + '/modelos-documentos', permissao: 'odonto.documents.view', titulo: 'Modelos com preenchimento automático', texto: 'Escreva {{paciente.nome}} ou {{data}} no modelo e o sistema preenche na hora de gerar.' },
    { id: 'odonto.profissionais.cro', rota: O + '/profissionais', permissao: 'odonto.professionals.view', titulo: 'CRO nos documentos', texto: 'Atestado e receita só são emitidos com um profissional que tenha CRO cadastrado.' },
    { id: 'odonto.procedimentos.catalogo', rota: O + '/procedimentos', permissao: 'odonto.procedures.view', titulo: 'Sua tabela de serviços', texto: 'Cadastre os procedimentos com valor e duração para montar planos sem digitar tudo de novo.' },
  ],
};

export default pack;
