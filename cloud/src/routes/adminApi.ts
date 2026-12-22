import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getPool } from '../db';
import { createRateLimiter } from '../rateLimit';

/**
 * API de leitura para o suporte consultar o Kuruk Cloud sem entrar no painel.
 *
 * Só leitura, protegida por um token próprio (`KURUK_ADMIN_READ_TOKEN` no `.env` do
 * servidor), enviado como `Authorization: Bearer <token>`. Sem o token configurado, a API
 * fica desligada (503) — nunca aberta. Não devolve dado pessoal: dos clientes, só o nome
 * da empresa.
 */
const router = Router();

/** Tentativas com token errado por IP: 20 a cada 15 min, para não virar força bruta. */
const badTokenLimiter = createRateLimiter({ windowMs: 15 * 60e3, max: 20, keyPrefix: 'admin-read:' });

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

/** Compara em tempo constante: os dois lados viram hash de 32 bytes antes do timingSafeEqual. */
function tokenMatches(given: string, expected: string): boolean {
  return timingSafeEqual(sha256(given), sha256(expected));
}

function requireReadToken(req: Request, res: Response, next: NextFunction): void {
  const expected = (process.env.KURUK_ADMIN_READ_TOKEN ?? '').trim();
  if (expected.length < 24) {
    res.status(503).json({ error: 'API de leitura desligada (token não configurado no servidor).' });
    return;
  }
  const ip = req.ip ?? 'desconhecido';
  const header = req.header('Authorization') ?? '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!given || !tokenMatches(given, expected)) {
    if (badTokenLimiter(ip)) {
      res.status(429).json({ error: 'Muitas tentativas — tente mais tarde.' });
      return;
    }
    res.status(401).json({ error: 'Token inválido.' });
    return;
  }
  next();
}

router.use(requireReadToken);
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function intParam(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * GET /api/admin/client-errors — erros dos clientes agrupados por (empresa, área, mensagem).
 *
 * Filtros (query): `days` (período pela última ocorrência, 1–90, padrão 7), `company`
 * (parte do nome da empresa ou o UUID), `scope` (área exata), `limit` (1–500, padrão 100).
 */
router.get('/client-errors', async (req: Request, res: Response) => {
  const days = intParam(req.query.days, 7, 1, 90);
  const limit = intParam(req.query.limit, 100, 1, 500);
  const company = String(req.query.company ?? '').trim().slice(0, 120);
  const scope = String(req.query.scope ?? '').trim().slice(0, 80);

  const where: string[] = ['e.last_seen_at >= DATE_SUB(NOW(3), INTERVAL ? DAY)'];
  const params: unknown[] = [days];
  if (company) {
    where.push('(e.company_uuid = ? OR c.name LIKE ?)');
    params.push(company, `%${company.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  }
  if (scope) {
    where.push('e.scope = ?');
    params.push(scope);
  }

  const [rows] = await getPool().query(
    `SELECT e.company_uuid, MAX(c.name) AS company_name, e.scope, e.message,
            SUM(e.occurrences) AS occurrences, COUNT(DISTINCT e.machine_id) AS machines,
            MIN(e.first_seen_at) AS first_seen_at, MAX(e.last_seen_at) AS last_seen_at,
            -- Detalhe da ocorrência mais recente que tem detalhe: o prefixo de 20 dígitos
            -- (data/hora) ordena o MAX; CONCAT com detalhe NULL é ignorado.
            SUBSTRING(MAX(CONCAT(DATE_FORMAT(e.last_seen_at, '%Y%m%d%H%i%s%f'), e.detail)), 21) AS last_detail,
            GROUP_CONCAT(DISTINCT e.app_version ORDER BY e.app_version SEPARATOR ', ') AS app_versions
       FROM client_error_reports e
       LEFT JOIN companies c ON c.company_uuid = e.company_uuid
      WHERE ${where.join(' AND ')}
      GROUP BY e.company_uuid, e.scope, e.message
      ORDER BY last_seen_at DESC
      LIMIT ?`,
    [...params, limit],
  );

  const errors = (rows as Record<string, unknown>[]).map((r) => ({
    company: (r.company_name as string | null) ?? null,
    companyUuid: String(r.company_uuid),
    scope: (r.scope as string | null) ?? null,
    message: (r.message as string | null) ?? null,
    occurrences: Number(r.occurrences) || 0,
    machines: Number(r.machines) || 0,
    firstSeenAt: r.first_seen_at ?? null,
    lastSeenAt: r.last_seen_at ?? null,
    lastDetail: (r.last_detail as string | null) || null,
    appVersions: r.app_versions ? String(r.app_versions).split(', ') : [],
  }));

  res.json({ days, company: company || null, scope: scope || null, limit, count: errors.length, errors });
});

export default router;
