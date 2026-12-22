import { Router } from 'express';
import { requireCompanyAuth, type AuthedRequest } from '../auth';
import { getPool } from '../db';
import { decryptLicenseKey as open, encryptLicenseKey as seal } from '../licenseKeyVault';
import { getLatestCompanySubscription } from '../subscriptions';
import { createRateLimiter } from '../rateLimit';
import {
  createCompany,
  focusConfigured,
  focusProductionEnabled,
  getTestNote,
  updateCompany,
} from '../focusNfe';

/**
 * Nota fiscal pela conta principal do Kuruk na Focus NFe.
 *
 *   GET  /status      o serviço está ligado? quanto custa? esta loja já foi cadastrada?
 *   POST /aceite      registra que o cliente viu e aceitou o valor mensal
 *   POST /empresa     cadastra (ou atualiza) a loja; devolve só o token de HOMOLOGAÇÃO
 *   POST /producao    confere a nota de teste na Focus e só então libera o token de produção
 *
 * Nada do corpo destas rotas pode ir para log: tem certificado, senha e CSC.
 */
const router = Router();
const limited = createRateLimiter({ windowMs: 10 * 60_000, max: 20, keyPrefix: 'fiscal:' });

interface FiscalCompanyRow {
  cnpj: string;
  focus_id: number;
  token_homologacao_enc: string;
  token_producao_enc: string | null;
  test_ok_at: Date | null;
  production_at: Date | null;
}

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const text = (v: unknown, max = 60) => String(v ?? '').trim().slice(0, max);

async function findCompany(uuid: string): Promise<FiscalCompanyRow | undefined> {
  const [rows] = await getPool().query('SELECT * FROM fiscal_companies WHERE company_uuid = ?', [uuid]);
  return (rows as FiscalCompanyRow[])[0];
}

/** Preço do adicional, só no servidor. Sem ele o serviço não abre: ninguém ativa sem saber o valor. */
function monthlyPriceCents(): number | null {
  const n = Math.round(Number(process.env.FISCAL_PRECO_MENSAL_CENTAVOS));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function includedNotes(): number | null {
  const n = Math.trunc(Number(process.env.FISCAL_NOTAS_INCLUIDAS));
  return Number.isFinite(n) && n > 0 ? n : null;
}

interface AcceptanceRow { price_cents: number; included_notes: number | null; accepted_at: Date }

async function findAcceptance(uuid: string): Promise<AcceptanceRow | undefined> {
  const [rows] = await getPool().query(
    'SELECT price_cents, included_notes, accepted_at FROM fiscal_acceptances WHERE company_uuid = ? ORDER BY id DESC LIMIT 1',
    [uuid],
  );
  return (rows as AcceptanceRow[])[0];
}

/** Mensalidade de hoje, quando dá para saber (assinatura mensal ativa). */
async function currentMonthlyCents(uuid: string): Promise<number | null> {
  const sub = await getLatestCompanySubscription(uuid);
  if (!sub || sub.status !== 'autorizada' || Number(sub.frequency) !== 1 || sub.frequency_type !== 'months') return null;
  return Number(sub.amount_cents) || null;
}

/** Cada CNPJ cadastrado custa na Focus: só entra quem tem o módulo fiscal no plano. */
async function hasFiscalModule(uuid: string): Promise<boolean> {
  const [rows] = await getPool().query('SELECT modules FROM companies WHERE company_uuid = ?', [uuid]);
  const raw = (rows as { modules: string[] | string | null }[])[0]?.modules;
  if (raw == null) return true; // mesma regra da licença: nunca configurado = sem restrição
  const modules = (typeof raw === 'string' ? JSON.parse(raw) : raw) as string[];
  return modules.includes('fiscal');
}

router.use(requireCompanyAuth);

router.get('/status', async (req: AuthedRequest, res) => {
  const row = await findCompany(req.companyUuid!);
  const price = monthlyPriceCents();
  const accepted = await findAcceptance(req.companyUuid!);
  res.json({
    plano: {
      precoCents: accepted?.price_cents ?? price,
      notasIncluidas: accepted ? accepted.included_notes : includedNotes(),
      mensalidadeCents: await currentMonthlyCents(req.companyUuid!),
      aceitoEm: accepted?.accepted_at ?? null,
    },
    disponivel: focusConfigured() && (price != null || !!accepted),
    producaoLiberada: focusProductionEnabled(),
    cadastrada: !!row,
    testeOk: !!row?.test_ok_at,
  });
});

router.post('/aceite', async (req: AuthedRequest, res) => {
  const uuid = req.companyUuid!;
  if (await findAcceptance(uuid)) {
    res.json({ ok: true });
    return;
  }
  const price = monthlyPriceCents();
  if (price == null) {
    res.status(503).json({ error: 'O valor da nota fiscal ainda não foi definido. Fale com o suporte.' });
    return;
  }
  // O aceite vale para o preço que estava na tela, não para o que o servidor tem agora.
  if (Number((req.body as { precoCents?: number } | undefined)?.precoCents) !== price) {
    res.status(409).json({ error: 'O valor mudou. Confira o novo preço antes de aceitar.' });
    return;
  }
  await getPool().query(
    'INSERT INTO fiscal_acceptances (company_uuid, price_cents, included_notes) VALUES (?, ?, ?)',
    [uuid, price, includedNotes()],
  );
  res.status(201).json({ ok: true });
});

router.post('/empresa', async (req: AuthedRequest, res) => {
  const uuid = req.companyUuid!;
  if (!focusConfigured()) {
    res.status(503).json({ error: 'A emissão de notas ainda não foi ativada pelo Kuruk. Fale com o suporte.' });
    return;
  }
  if (limited(uuid)) {
    res.status(429).json({ error: 'Muitas tentativas seguidas. Aguarde alguns minutos.' });
    return;
  }
  if (!(await hasFiscalModule(uuid))) {
    res.status(403).json({ error: 'A nota fiscal não está incluída no seu plano. Fale com o suporte.' });
    return;
  }

  if (!(await findAcceptance(uuid))) {
    res.status(409).json({ error: 'Confira e aceite o valor mensal da nota fiscal antes de conectar.' });
    return;
  }

  const b = (req.body ?? {}) as Record<string, unknown>;
  if (b.autorizado !== true) {
    res.status(400).json({ error: 'É preciso autorizar o envio do certificado para a Focus NFe.' });
    return;
  }
  const cnpj = digits(b.cnpj);
  if (cnpj.length !== 14) {
    res.status(400).json({ error: 'CNPJ inválido.' });
    return;
  }

  const current = await findCompany(uuid);
  if (current && current.cnpj !== cnpj) {
    res.status(409).json({ error: 'Esta licença já emite notas por outro CNPJ. Fale com o suporte para trocar.' });
    return;
  }
  const [taken] = await getPool().query(
    'SELECT 1 FROM fiscal_companies WHERE cnpj = ? AND company_uuid <> ?', [cnpj, uuid],
  );
  if ((taken as unknown[]).length) {
    res.status(409).json({ error: 'Este CNPJ já está ligado a outra licença do Kuruk. Fale com o suporte.' });
    return;
  }

  const payload: Record<string, unknown> = {
    nome: text(b.razaoSocial, 120),
    nome_fantasia: text(b.nomeFantasia) || text(b.razaoSocial),
    cnpj,
    inscricao_estadual: digits(b.ie),
    regime_tributario: Number(b.crt) || 1,
    logradouro: text(b.rua),
    numero: text(b.numero),
    complemento: text(b.complemento),
    bairro: text(b.bairro),
    municipio: text(b.cidade),
    uf: text(b.uf, 2).toUpperCase(),
    cep: digits(b.cep),
    telefone: digits(b.telefone),
    habilita_nfce: true,
    habilita_contingencia_offline_nfce: true,
    serie_nfce_homologacao: String(Number(b.serie) || 1),
    serie_nfce_producao: String(Number(b.serie) || 1),
  };
  // Só no primeiro cadastro: depois quem conta é a Focus, e voltar o número repetiria notas.
  if (!current && Number(b.proximoNumero) > 1) {
    payload.proximo_numero_nfce_producao = String(Math.trunc(Number(b.proximoNumero)));
  }
  const optional: Record<string, unknown> = {
    csc_nfce_producao: b.csc,
    id_token_nfce_producao: b.idCsc,
    csc_nfce_homologacao: b.cscTeste,
    id_token_nfce_homologacao: b.idCscTeste,
    arquivo_certificado_base64: b.certificadoBase64,
    senha_certificado: b.certificadoSenha,
  };
  for (const [key, value] of Object.entries(optional)) if (value) payload[key] = String(value);

  const result = current ? await updateCompany(current.focus_id, payload) : await createCompany(payload);
  if (!result.ok) {
    const own = result.status === 401 || result.status === 403;
    if (own) console.error('[fiscal] a Focus recusou o token master');
    res.status(result.status >= 500 || own ? 502 : 422).json({
      error: own ? 'O Kuruk não conseguiu se identificar na Focus NFe. Fale com o suporte.' : result.error,
    });
    return;
  }

  const homolog = result.data.token_homologacao || (current ? open(current.token_homologacao_enc) : null);
  const prod = result.data.token_producao || (current ? open(current.token_producao_enc) : null);
  if (!homolog || !(result.data.id || current)) {
    res.status(502).json({ error: 'A Focus NFe cadastrou a loja, mas não devolveu o acesso. Fale com o suporte.' });
    return;
  }
  await getPool().query(
    `INSERT INTO fiscal_companies (company_uuid, cnpj, focus_id, token_homologacao_enc, token_producao_enc)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE token_homologacao_enc = VALUES(token_homologacao_enc),
                             token_producao_enc = VALUES(token_producao_enc)`,
    [uuid, cnpj, result.data.id ?? current!.focus_id, seal(homolog), prod ? seal(prod) : null],
  );
  res.json({ ok: true, tokenHomologacao: homolog });
});

router.post('/producao', async (req: AuthedRequest, res) => {
  const uuid = req.companyUuid!;
  const row = await findCompany(uuid);
  if (!row) {
    res.status(404).json({ error: 'Conecte a loja e emita a nota de teste primeiro.' });
    return;
  }
  const homolog = open(row.token_homologacao_enc);
  const ref = String((req.body as { ref?: string } | undefined)?.ref ?? '');
  if (!homolog || !/^[a-z0-9]{8,64}$/i.test(ref)) {
    res.status(400).json({ error: 'Nota de teste inválida. Emita outra e tente de novo.' });
    return;
  }
  // Não basta o app dizer que passou: a nuvem confere na própria Focus.
  if (!row.test_ok_at) {
    const note = await getTestNote(homolog, ref);
    if (!note.ok || note.data.status !== 'autorizado') {
      res.status(409).json({ error: 'A nota de teste ainda não foi autorizada pela SEFAZ.' });
      return;
    }
    await getPool().query('UPDATE fiscal_companies SET test_ok_at = NOW(3) WHERE company_uuid = ?', [uuid]);
  }
  if (!focusProductionEnabled()) {
    res.status(403).json({ error: 'O teste passou! A emissão com valor fiscal ainda está em liberação pelo Kuruk.' });
    return;
  }
  const prod = open(row.token_producao_enc);
  if (!prod) {
    res.status(502).json({ error: 'A Focus NFe ainda não liberou o acesso de produção desta loja. Fale com o suporte.' });
    return;
  }
  await getPool().query(
    'UPDATE fiscal_companies SET production_at = COALESCE(production_at, NOW(3)) WHERE company_uuid = ?', [uuid],
  );
  res.json({ ok: true, tokenProducao: prod });
});

export default router;
