/**
 * Nota fiscal pela Focus NFe, de ponta a ponta, com uma Focus de MENTIRA.
 *
 * Sobe um servidor que responde como a API da Focus, o cloud de verdade e o app, e percorre
 * o que o lojista faz: vê o valor na mensalidade, aceita, passa pelos passos, emite o teste
 * e a nota no PDV. Nada sai para a internet. Não prova que a Focus real aceita os dados: isso
 * só a homologação com uma loja de verdade mostra.
 *
 * Pré-requisito: MySQL do cloud no ar (docker compose -f cloud/docker-compose.yml up -d) e
 * CLOUD_DB_PORT=3307 npm run cloud:migrate.
 *
 * Uso: npm run kuruk -- test:fiscal-focus
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Browser } from 'playwright';
import { getSqlite } from '../../core/database/connection';
import { settingsRepository } from '../../core/repositories/SettingsRepository';
import { generateTestCertificate } from '../../modules/fiscal/services/certificate';
import { runFocusQueue } from '../../modules/fiscal/services/focusEmission';
import { splitCents, validGtin } from '../../modules/fiscal/services/focusPayload';
import { certsDir } from '../../modules/fiscal/services/paths';
import { Reporter, setupServer, openBrowser, newPage, loginUi, loginApi, api, snapDir, snap, teardown, type E2EServer } from './harness';

const PORT = Number(process.env.KURUK_PORT ?? 3619);
const CLOUD_PORT = PORT + 1000;
const FOCUS_PORT = PORT + 2000;
const SHOTS = snapDir('e2e-fiscal-focus');
const TSX = require.resolve('tsx/cli');
const CNPJ = String(Date.now()).slice(-12); // base; os dígitos verificadores vêm abaixo
const PRECO = 7990;

function cnpjValido(base: string): string {
  const dv = (d: string) => {
    let peso = 2; let soma = 0;
    for (let i = d.length - 1; i >= 0; i--) { soma += Number(d[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
    const r = soma % 11;
    return r < 2 ? '0' : String(11 - r);
  };
  const a = base + dv(base);
  return a + dv(a);
}

// ───────────────────────── Focus de mentira ─────────────────────────
interface FocusBody {
  cnpj_emitente?: string;
  cpf_destinatario?: string;
  items: { valor_bruto: number; valor_desconto?: number }[];
  formas_pagamento: { valor_pagamento: number }[];
}
interface Documento { id: number; status: string; number: number; environment: number; protocol: string; xml_path: string | null }
/** O que os testes leem das respostas do app. */
interface Resposta { disponivel: boolean; documento: Documento; plano: { aceitoEm: string | null; precoCents: number }; config: { ambiente: number } }
type Note = Record<string, unknown> & { status: string };
const focus = {
  /** Espera antes de responder, para o teste agir com a nota ainda em andamento. */
  demoraMs: 0,
  modo: 'ok' as 'ok' | 'rejeita' | 'cai-depois-de-autorizar' | 'fora',
  notas: new Map<string, Note>(),
  envios: [] as { ref: string; body: FocusBody; token: string }[],
  empresa: null as Record<string, unknown> | null,
  empresaToken: '',
  numero: 0,
};

function startFocus(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      if (focus.demoraMs && req.method === 'POST') await new Promise((r) => setTimeout(r, focus.demoraMs));
      const url = new URL(req.url ?? '/', `http://localhost:${FOCUS_PORT}`);
      const token = Buffer.from(String(req.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString().replace(/:$/, '');
      const body = raw ? JSON.parse(raw) : {};
      const json = (code: number, data: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (focus.modo === 'fora') { req.socket.destroy(); return; }

      if (url.pathname.startsWith('/v2/empresas')) {
        if (token !== 'master-de-teste') return json(401, { mensagem: 'token inválido' });
        focus.empresa = body; focus.empresaToken = token;
        return json(200, { id: 77, cnpj: body.cnpj, token_homologacao: 'loja-homolog', token_producao: 'loja-prod' });
      }
      if (url.pathname.startsWith('/xml/')) {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return void res.end('<nfeProc><protNFe><infProt><nProt>135260000000001</nProt></infProt></protNFe></nfeProc>');
      }
      if (token !== 'loja-homolog' && token !== 'loja-prod') return json(401, { mensagem: 'token inválido' });

      if (req.method === 'POST' && url.pathname === '/v2/nfce') {
        const ref = url.searchParams.get('ref')!;
        focus.envios.push({ ref, body, token });
        const antiga = focus.notas.get(ref);
        if (antiga?.status === 'autorizado') return json(422, { codigo: 'already_processed', mensagem: 'A nota já foi processada.' });
        if (focus.modo === 'rejeita') {
          const nota = { status: 'erro_autorizacao', status_sefaz: '778', mensagem_sefaz: 'Rejeição: Informado NCM inexistente' };
          focus.notas.set(ref, nota);
          return json(201, nota);
        }
        const numero = ++focus.numero;
        const nota = {
          status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso da NF-e',
          chave_nfe: 'NFe' + String(numero).padStart(44, '3'), numero: String(numero), serie: '1',
          caminho_xml_nota_fiscal: `/xml/${ref}.xml`, qrcode_url: `http://sefaz.test/qr?p=${numero}`,
        };
        focus.notas.set(ref, nota);
        if (focus.modo === 'cai-depois-de-autorizar') { req.socket.destroy(); return; }
        return json(201, nota);
      }
      const ref = decodeURIComponent(url.pathname.replace('/v2/nfce/', ''));
      const nota = focus.notas.get(ref);
      if (!nota) return json(404, { codigo: 'nfce_nao_encontrada', mensagem: 'Nota não encontrada' });
      if (req.method === 'DELETE') {
        Object.assign(nota, { status: 'cancelado', status_sefaz: '135', caminho_xml_cancelamento: `/xml/${ref}-can.xml` });
      }
      return json(200, nota);
    });
  });
  return new Promise((resolve) => server.listen(FOCUS_PORT, () => resolve(server)));
}

const CLOUD_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  CLOUD_DB_HOST: '127.0.0.1', CLOUD_DB_PORT: process.env.CLOUD_DB_PORT ?? '3307',
  CLOUD_DB_USER: 'root', CLOUD_DB_PASSWORD: 'kuruk', CLOUD_DB_NAME: 'kuruk_cloud',
  CLOUD_PORT: String(CLOUD_PORT),
  LICENSE_KEY_VAULT_SECRET: 'cofre-so-do-teste',
  FOCUS_NFE_API_BASE: `http://localhost:${FOCUS_PORT}`,
  FOCUS_NFE_MASTER_TOKEN: 'master-de-teste',
};

let saidaCloud = '';
async function startCloud(extra: NodeJS.ProcessEnv): Promise<ChildProcess> {
  const proc = spawn(process.execPath, [TSX, 'cloud/src/server.ts'], { env: { ...CLOUD_ENV, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout!.on('data', (d) => { saidaCloud += d; });
  proc.stderr!.on('data', (d) => { saidaCloud += d; });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://localhost:${CLOUD_PORT}/api/health`).then((r) => r.ok, () => false)) return proc;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('o cloud não subiu: ' + saidaCloud.slice(-600));
}
const stop = (p?: ChildProcess) => new Promise<void>((r) => { if (!p || p.exitCode != null) return r(); p.once('exit', () => r()); p.kill(); });

async function main(): Promise<void> {
  const t = new Reporter('Nota fiscal pela Focus');
  let server: E2EServer | undefined;
  let browser: Browser | undefined;
  let cloud: ChildProcess | undefined;
  const fake = await startFocus();
  try {
    t.section('Contas');
    t.check('rateio não perde centavo', splitCents(100, [333, 333, 334]).reduce((a, b) => a + b, 0) === 100);
    t.check('código interno de 13 dígitos não vira GTIN', !validGtin('1234567890123') && validGtin('7891000100103'));

    const uuid = randomUUID();
    const chave = randomUUID();
    execFileSync(process.execPath, [TSX, 'cloud/src/provision-company.ts', uuid, chave, 'Loja Teste Fiscal'], { env: CLOUD_ENV, stdio: 'pipe' });
    cloud = await startCloud({});
    const adminUser = `fiscal${Date.now()}`;
    const adminPass = randomUUID();
    execFileSync(process.execPath, [TSX, 'cloud/src/provision-admin.ts', adminUser, adminPass], { env: CLOUD_ENV, stdio: 'pipe' });
    const cloudUrl = `http://localhost:${CLOUD_PORT}`;
    let painel = '';
    const postPainel = (route: string, data: Record<string, string>) => fetch(cloudUrl + route, {
      method: 'POST', redirect: 'manual', headers: { cookie: painel }, body: new URLSearchParams(data),
    });
    const definirValor = async (price: string, includedNotes = '') => decodeURIComponent(
      (await postPainel('/admin/plans/nota-fiscal', { price, includedNotes })).headers.get('location') ?? '');
    t.check('sem login ninguém muda o valor', !(await definirValor('1,00')).includes('ok='));
    painel = ((await postPainel('/admin/login', { username: adminUser, password: adminPass })).headers.get('set-cookie') ?? '').split(';')[0];
    t.check('valor inválido é recusado', (await definirValor('abc')).includes('error='));
    process.env.KURUK_SYNC_SERVER_URL = `http://localhost:${CLOUD_PORT}`;
    process.env.KURUK_FOCUS_API_BASE = `http://localhost:${FOCUS_PORT}`;
    fs.rmSync(path.join(certsDir(), 'certificado.pfx'), { force: true });

    server = await setupServer({ port: PORT, capabilities: [{ key: 'fiscal.nfce', module: 'fiscal' }] });
    const db = getSqlite();
    db.prepare('UPDATE license SET company_uuid = ?, license_key = ?').run(uuid, chave);
    settingsRepository.set('sync.server_url', process.env.KURUK_SYNC_SERVER_URL);
    const cookie = (await loginApi(server.base))!;
    const call = async (method: string, route: string, body?: unknown) => {
      const r = await api(server!.base, route, { method, body: body == null ? undefined : JSON.stringify(body) }, cookie);
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      // O envelope desembrulha { ok, documento }: aqui volta ao formato com nome.
      const data = (j.data ?? j) as Record<string, unknown>;
      const nota = 'provider_ref' in data || 'xml_path' in data ? { documento: data } : data;
      return { status: r.status, body: nota as unknown as Resposta, error: String(j.error ?? '') };
    };

    t.section('Valor na mensalidade');
    const cedo = await call('POST', '/api/fiscal/focus/conectar', { autorizado: true });
    t.check('sem certificado não conecta', cedo.status === 400, cedo.error);
    await definirValor('');
    t.check('sem valor no painel a ativação fica fechada', (await call('GET', '/api/fiscal/focus')).body.disponivel === false);
    t.check('valor definido no painel', (await definirValor('79,90', '500')).includes('ok='));
    const errado = await call('POST', '/api/fiscal/focus/aceite', { precoCents: 100 });
    t.check('aceite com preço diferente do atual é recusado', errado.status === 400 && errado.error.includes('mudou'), errado.error);

    const cnpj = cnpjValido(CNPJ);
    const cert = generateTestCertificate(cnpj);
    const pfx = path.join(path.dirname(process.env.KURUK_DB_PATH!), 'loja.pfx');
    fs.writeFileSync(pfx, cert.pfx);

    browser = await openBrowser();
    const page = await newPage(browser);
    const erros: string[] = [];
    page.on('pageerror', (e) => erros.push(e.message));
    await loginUi(page, server.base);
    await page.goto(`${server.base}/app/fiscal/configuracao`, { waitUntil: 'load' });
    await page.locator('.nf-preco').waitFor({ timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('.nf-preco')!.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'));
    await page.waitForTimeout(900);
    const cartao = (await page.locator('.nf-preco').innerText()).replace(/\s+/g, ' ');
    t.check('cartão mostra o valor antes de qualquer passo', cartao.includes('79,90') && cartao.includes('500 notas'), cartao);
    const avancar = page.locator('.wizard-footer .btn:not(.secondary):visible');
    t.check('sem marcar o aceite não começa', await avancar.isDisabled());
    await snap(page, SHOTS, 'cartao-do-valor');
    await page.check('.nf-preco-aceite input');
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/focus/aceite')), avancar.click()]);
    await page.locator('#nf-cert').waitFor({ state: 'visible' });
    t.check('aceite registrado na nuvem', !!(await call('GET', '/api/fiscal/focus')).body.plano.aceitoEm);

    t.section('Passo a passo');
    await page.waitForTimeout(600);
    await page.setInputFiles('#nf-cert', pfx);
    await page.fill('#nf-senha', 'senha-errada');
    await avancar.click();
    await page.waitForTimeout(700);
    t.check('senha errada explica o erro', (await page.locator('.wizard-footer .error').innerText()).length > 5, await page.locator('.wizard-footer .error').innerText());
    await page.fill('#nf-senha', cert.password);
    await avancar.click();
    await page.waitForTimeout(1200);
    t.check('CNPJ e razão social vêm do certificado', (await page.inputValue('#nf-cnpj')).replace(/\D/g, '') === cnpj && !!(await page.inputValue('#nf-razao')));
    // Cidade e CEP vêm da internet; aqui entram direto para o teste não depender dela.
    await call('PUT', '/api/fiscal/empresa', {
      razaoSocial: 'LOJA TESTE LTDA', nomeFantasia: 'Loja Teste', cnpj, ie: '110042490114', cep: '01001-000', rua: 'Praça da Sé',
      numero: '1', bairro: 'Sé', cidade: 'São Paulo', uf: 'SP', municipioIbge: '3550308',
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(900);
    await snap(page, SHOTS, 'painel-com-pendencias');
    await page.getByRole('button', { name: 'Revisar passo a passo' }).click();
    await page.waitForTimeout(500);
    t.check('quem já aceitou não vê o cartão de novo', (await page.locator('.nf-preco').count()) === 0);
    await avancar.click(); await page.waitForTimeout(500);
    await avancar.click(); await page.waitForTimeout(1500);
    await snap(page, SHOTS, 'passo-empresa');
    await avancar.click(); await page.waitForTimeout(1200);
    await page.fill('#nf-idcsc', '000001');
    await page.fill('#nf-csc', 'CODIGO-CSC-DE-TESTE');
    await snap(page, SHOTS, 'passo-csc');
    await avancar.click(); await page.waitForTimeout(1200);
    const conectar = page.getByRole('button', { name: 'Conectar e testar' });
    t.check('sem autorizar o envio do certificado não conecta', await conectar.isDisabled());
    await page.check('.fiscal-autorizo input');
    await conectar.click();
    await page.locator('.fiscal-etapas li.ok').nth(1).waitFor({ timeout: 15000 });
    await snap(page, SHOTS, 'passo-conectar');
    t.check('um clique cadastra a loja e aprova o teste', (await page.locator('.fiscal-etapas').innerText()).includes('aceita pela SEFAZ'));
    t.check('a Focus recebeu certificado, senha e CSC',
      focus.empresa?.arquivo_certificado_base64 === cert.pfx.toString('base64') && focus.empresa?.senha_certificado === cert.password
      && focus.empresa?.csc_nfce_producao === 'CODIGO-CSC-DE-TESTE' && focus.empresa?.municipio === 'São Paulo', String(focus.empresa?.municipio));
    t.check('nada secreto no log da nuvem', !saidaCloud.includes(cert.password) && !saidaCloud.includes('CODIGO-CSC') && !saidaCloud.includes('loja-homolog'));
    const estado = await call('GET', '/api/fiscal/config');
    t.check('nada secreto na configuração', !JSON.stringify(estado.body).includes('loja-') && !JSON.stringify(estado.body).includes('CODIGO-CSC'));
    await avancar.click(); await page.waitForTimeout(700);
    await snap(page, SHOTS, 'passo-final');

    t.section('Produção travada');
    const travada = await call('PUT', '/api/fiscal/ambiente', { ambiente: 1 });
    t.check('com o teste aprovado, a trava do servidor ainda segura', travada.status === 400 && travada.error.includes('liberação'), travada.error);

    t.section('Emissão');
    const sale = async (total: number, itens: [string, number, number][], desconto = 0) => {
      const id = Number(db.prepare(
        `INSERT INTO sales (user_id, subtotal_cents, discount_cents, surcharge_cents, total_cents, payment_method, status, uuid)
         VALUES (1, ?, ?, 0, ?, 'dinheiro', 'concluida', ?)`).run(total + desconto, desconto, total, randomUUID()).lastInsertRowid);
      for (const [name, qty, cents] of itens) {
        const pid = Number(db.prepare(`INSERT INTO products (name, price_cents, ncm, unit, uuid) VALUES (?, ?, '61091000', 'un', ?)`).run(name, cents, randomUUID()).lastInsertRowid);
        db.prepare('INSERT INTO sale_items (sale_id, product_id, product_name, qty, unit_price_cents, total_cents) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, pid, name, qty, cents, Math.round(cents * qty));
      }
      return id;
    };
    const emitir = (saleId: number, cpf?: string) => call('POST', '/api/fiscal/documentos/emitir', { saleId, cpf });

    const v1 = await sale(9999, [['Camiseta', 1, 3333], ['Meia', 2, 3334]], 2);
    const n1 = await emitir(v1, '529.982.247-25');
    t.check('nota autorizada com número da Focus', n1.status === 201 && n1.body.documento?.status === 'autorizada' && n1.body.documento.number > 0, n1.error || JSON.stringify(n1.body).slice(0, 300));
    t.check('XML guardado', !!n1.body.documento.xml_path && n1.body.documento.protocol === '135260000000001');
    const env = focus.envios.at(-1)!.body;
    const soma = env.items.reduce((a, i) => a + Math.round(i.valor_bruto * 100) - Math.round((i.valor_desconto ?? 0) * 100), 0);
    t.check('itens menos desconto fecham com a venda', soma === 9999 && env.formas_pagamento[0].valor_pagamento === 99.99, String(soma));
    t.check('CPF e emitente certos', env.cpf_destinatario === '52998224725' && env.cnpj_emitente === cnpj);
    t.check('segunda nota da mesma venda é recusada', (await emitir(v1)).status === 400);
    t.check('CPF errado é recusado antes de enviar', (await emitir(await sale(1000, [['X', 1, 1000]]), '111.111.111-11')).error.includes('CPF'));

    focus.modo = 'rejeita';
    const v2 = await sale(5000, [['Calça', 1, 5000]]);
    const n2 = await emitir(v2);
    t.check('rejeição mostra o motivo da SEFAZ', n2.status === 422 && n2.error.includes('NCM'), n2.error);
    focus.modo = 'ok';
    const n2b = await emitir(v2);
    t.check('tentar de novo aproveita a mesma referência', n2b.body.documento?.status === 'autorizada' && focus.envios.at(-1)!.ref === focus.envios.at(-2)!.ref, n2b.error);

    focus.modo = 'cai-depois-de-autorizar';
    const v3 = await sale(4000, [['Bermuda', 1, 4000]]);
    const n3 = await emitir(v3);
    t.check('conexão caiu: a nota fica na fila', n3.body.documento?.status === 'pendente', n3.error);
    const enviosAntes = focus.envios.length;
    focus.modo = 'ok';
    db.prepare('UPDATE fiscal_documents SET next_attempt_at = NULL WHERE sale_id = ?').run(v3);
    await runFocusQueue();
    const d3 = db.prepare('SELECT status, number FROM fiscal_documents WHERE sale_id = ?').all(v3) as { status: string; number: number }[];
    t.check('a fila descobre que já estava autorizada, sem nota em dobro',
      d3.length === 1 && d3[0].status === 'autorizada' && focus.envios.length === enviosAntes, JSON.stringify(d3));

    focus.modo = 'fora';
    const v4 = await sale(3000, [['Boné', 1, 3000]]);
    const n4 = await emitir(v4);
    t.check('sem internet: a nota espera', n4.body.documento?.status === 'pendente', n4.error);
    focus.modo = 'ok';
    db.prepare('UPDATE fiscal_documents SET next_attempt_at = NULL WHERE sale_id = ?').run(v4);
    await runFocusQueue();
    t.check('a internet voltou: a fila emite sozinha', (db.prepare('SELECT status FROM fiscal_documents WHERE sale_id = ?').get(v4) as { status: string }).status === 'autorizada');

    const cancela = await call('POST', `/api/fiscal/documentos/${n1.body.documento.id}/cancelar`, { motivo: 'Cliente desistiu da compra' });
    t.check('cancelamento dentro do prazo', cancela.status === 200 && (db.prepare('SELECT status FROM fiscal_documents WHERE id = ?').get(n1.body.documento.id) as { status: string }).status === 'cancelada', cancela.error);
    db.prepare("UPDATE fiscal_documents SET authorized_at = datetime('now', '-31 minutes') WHERE sale_id = ?").run(v2);
    const tarde = await call('POST', `/api/fiscal/documentos/${n2b.body.documento.id}/cancelar`, { motivo: 'Cliente desistiu da compra' });
    t.check('depois de 30 minutos não cancela', tarde.status === 400 && tarde.error.includes('30 minutos'), tarde.error);

    t.section('PDV e impressão');
    await page.goto(`${server.base}/app/store/pdv`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    const v5 = await sale(2500, [['Cinto', 1, 2500]]);
    await page.evaluate((id) => {
      const d = (window as unknown as { Alpine: { $data(el: Element | null): Record<string, unknown> & { showDoneSale(): void } } }).Alpine.$data(document.querySelector('[x-data="pdvPage()"]'));
      d.doneSale = { id, itemCount: 1, totalCents: 2500, changeCents: 0, payments: [], customer: '', printMode: 'ask' };
      d.nota = { saleId: id, estado: 'nenhuma', docId: null, erro: '', cpf: '' };
      d.showDoneSale();
    }, v5);
    await page.waitForTimeout(400);
    await page.keyboard.press('F8');
    const emitiu = await page.locator('.done-sale-nota.pronta').waitFor({ timeout: 8000 }).then(() => true, () => false);
    t.check('F8 na venda concluída emite a nota', emitiu, emitiu ? '' : await page.locator('.done-sale-nota').evaluate((el) => el.outerHTML));
    await snap(page, SHOTS, 'pdv-nota-autorizada');
    const doc5 = db.prepare('SELECT id FROM fiscal_documents WHERE sale_id = ?').get(v5) as { id: number };
    await page.goto(`${server.base}/app/fiscal/notas/${doc5.id}/cupom`, { waitUntil: 'load' });
    const cupom = await page.locator('body').innerText();
    t.check('cupom de 80 mm avisa que é teste e traz o QR Code', cupom.includes('SEM VALOR FISCAL') && (await page.locator('.qr').count()) === 1);
    await snap(page, SHOTS, 'cupom');

    t.section('CPF na nota ao finalizar');
    await api(server.base, '/api/finance/cash/open', { method: 'POST', body: JSON.stringify({ openingCents: 0 }) }, cookie);
    const boneId = Number(db.prepare("INSERT INTO products (name, price_cents, ncm, unit, barcode, uuid) VALUES ('Boné Azul', 3000, '65050022', 'un', '7891000100103', ?)").run(randomUUID()).lastInsertRowid);
    const cliente = Number(db.prepare("INSERT INTO customers (name, document, uuid) VALUES ('Ana', '529.982.247-25', ?)").run(randomUUID()).lastInsertRowid);
    const vendas = () => (db.prepare('SELECT COUNT(*) AS n FROM sales').get() as { n: number }).n;
    const janela = page.locator('dialog.cpf-dlg[open]');
    const concluida = page.locator('dialog.done-sale-dlg[open]');
    // Vai até a pergunta só com o teclado, como o caixa: bipar, F2, Enter, F2.
    const ateAPergunta = async () => {
      await page.goto(`${server!.base}/app/store/pdv`, { waitUntil: 'load' });
      await page.waitForTimeout(700);
      if (!(await page.locator('.cart-line').count())) {
        await page.locator('.pdv-search-box input').focus();
        await page.keyboard.type('7891000100103');
        await page.keyboard.press('Enter');
        await page.locator('.cart-line').first().waitFor({ timeout: 8000 });
        await page.waitForTimeout(600);
      }
      if (!(await page.locator('.btn-edit-payment').first().isVisible())) {
        await page.keyboard.press('F2');
        await page.locator('dialog[x-ref="pay"][open]').waitFor({ timeout: 8000 });
        await page.waitForTimeout(300);
        await page.keyboard.press('Enter');
        await page.locator('dialog[x-ref="pay"][open]').waitFor({ state: 'detached', timeout: 8000 });
      }
      await page.keyboard.press('F2');
      await janela.waitFor({ timeout: 8000 });
      await page.waitForTimeout(250);
    };
    const antes = vendas();
    await ateAPergunta();
    t.check('a pergunta vem antes de registrar a venda', vendas() === antes);
    await snap(page, SHOTS, 'cpf-pergunta');
    await page.keyboard.type('7891000100103');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    t.check('bipe com a pergunta aberta não fecha a venda', vendas() === antes && await janela.isVisible());
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    t.check('Esc volta para a venda sem fechar', vendas() === antes && !(await janela.isVisible()));

    await ateAPergunta();
    // Vai e volta várias vezes: o foco tem de acompanhar sempre, senão o teclado fica mudo.
    // Mais rápido que isto a tecla é tratada como leitor de código e ignorada.
    let mudo = 0;
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('s');
      await page.waitForTimeout(90);
      if (!(await page.evaluate(() => document.activeElement?.matches('.cpf-dlg-campo')))) mudo++;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(90);
      if (!(await page.evaluate(() => !!document.activeElement?.closest('.cpf-dlg-acoes')))) mudo++;
    }
    t.check('o foco acompanha a pergunta e o campo', mudo === 0, String(mudo));
    await page.keyboard.press('s');
    await page.waitForTimeout(200);
    await page.keyboard.type('11111111111');
    await page.keyboard.press('Enter');
    t.check('CPF errado avisa e não fecha', await janela.getByText('CPF inválido').waitFor({ timeout: 3000 }).then(() => true, () => false) && vendas() === antes);
    await snap(page, SHOTS, 'cpf-invalido');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('52998224725');
    await page.keyboard.press('Enter');
    await concluida.waitFor({ timeout: 8000 });
    await page.locator('.done-sale-nota.pronta').waitFor({ timeout: 8000 });
    t.check('com CPF a nota é emitida sozinha, sem F8', true);
    await concluida.getByText('Emitir nota').waitFor({ state: 'hidden', timeout: 3000 });
    t.check('com a nota pronta há um só botão de imprimir', (await concluida.locator('button:visible', { hasText: /[Ii]mprimir (nota|cupom)/ }).allInnerTexts()).join().includes('nota') && (await concluida.locator('button:visible').count()) === 2);
    t.check('Sim: a nota sai com o CPF digitado', vendas() === antes + 1 && focus.envios.at(-1)!.body.cpf_destinatario === '52998224725');
    await page.keyboard.press('Escape');

    await ateAPergunta();
    await page.keyboard.press('n');
    await concluida.waitFor({ timeout: 8000 });
    await page.keyboard.press('F8');
    await page.locator('.done-sale-nota.pronta').waitFor({ timeout: 8000 });
    t.check('Não: passa direto e a nota sai sem CPF', vendas() === antes + 2 && !focus.envios.at(-1)!.body.cpf_destinatario);
    await page.keyboard.press('Escape');

    // Enter apressado, com a nota ainda em andamento: imprime a nota, não o cupom comum.
    for (const [modo, papel] of [['ok', '/app/fiscal/notas/'], ['rejeita', '/app/store/vendas/']] as const) {
      await ateAPergunta();
      await page.evaluate(() => {
        const w = window as unknown as { abertos: string[]; open: (u: string) => null };
        w.abertos = [];
        w.open = (u) => { w.abertos.push(u); return null; };
      });
      const abertos = () => page.evaluate(() => (window as unknown as { abertos: string[] }).abertos);
      focus.modo = modo;
      focus.demoraMs = 1500;
      await page.keyboard.press('s');
      await page.waitForTimeout(200);
      await page.keyboard.type('52998224725');
      await page.keyboard.press('Enter');
      await concluida.waitFor({ timeout: 8000 });
      await page.waitForTimeout(200);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      const cedo = (await abertos()).length;
      await page.waitForFunction(() => (window as unknown as { abertos: string[] }).abertos.length > 0, undefined, { timeout: 8000 }).catch(() => undefined);
      const fim = await abertos();
      t.check(modo === 'ok' ? 'Enter antes da autorização espera e imprime a nota' : 'nota recusada: sai o cupom comum',
        cedo === 0 && fim.length === 1 && fim[0].startsWith(papel), JSON.stringify({ cedo, fim }));
      focus.modo = 'ok';
      focus.demoraMs = 0;
    }

    const comCliente = async () => {
      const id = await sale(3000, [['Boné', 1, 3000]]);
      db.prepare('UPDATE sales SET customer_id = ? WHERE id = ?').run(cliente, id);
      return id;
    };
    await emitir(await comCliente(), '');
    t.check('cliente cadastrado que disse Não fica fora da nota', !focus.envios.at(-1)!.body.cpf_destinatario);
    await emitir(await comCliente());
    t.check('sem pergunta, vale o CPF do cadastro', focus.envios.at(-1)!.body.cpf_destinatario === '52998224725');
    focus.modo = 'rejeita';
    const recusada = await comCliente();
    await emitir(recusada, '');
    focus.modo = 'ok';
    await emitir(recusada);
    t.check('tentar de novo respeita o Não', !focus.envios.at(-1)!.body.cpf_destinatario && boneId > 0);

    await page.goto(`${server.base}/app/fiscal/notas`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    await snap(page, SHOTS, 'lista-de-notas');

    t.section('Vendas sem nota');
    // Mais de 30 no dia: o seletor antigo só trazia as 30 últimas.
    const muitas = db.prepare(`INSERT INTO sales (uuid, subtotal_cents, total_cents, payment_method, customer_name, created_at)
      VALUES (?, ?, ?, 'pix', ?, datetime('now', ?))`);
    const primeira = Number(muitas.run(randomUUID(), 123456, 123456, 'Dona Zuleica', '-3 days').lastInsertRowid);
    for (let i = 0; i < 70; i++) muitas.run(randomUUID(), 1000 + i, 1000 + i, null, '-0 days');
    const lista = async (qs: string) => {
      const r = await api(server!.base, `/api/fiscal/documentos/vendas-disponiveis?${qs}`, {}, cookie);
      const j = (await r.json()) as { data?: unknown };
      return (j.data ?? j) as { vendas: { id: number }[]; total: number };
    };
    const so = async (q: string) => { const r = await lista('q=' + encodeURIComponent(q)); return r.total === 1 && r.vendas[0].id === primeira; };
    t.check('acha pelo número, valor e cliente', (await so('#' + primeira)) && (await so('1.234,56')) && (await so('zuleica')));
    t.check('% na busca é texto, não curinga', (await lista('q=%25')).total === 0);
    await page.getByRole('tab', { name: 'Vendas sem nota' }).click();
    const linhas = page.locator('.nf-vendas-table tbody tr');
    await linhas.first().waitFor({ timeout: 5000 });
    t.check('mostra 50 e avisa o total do dia', (await linhas.count()) === 50 && Number.parseInt(await page.locator('.nf-resumo').innerText(), 10) >= 70);
    await page.getByRole('button', { name: 'Mostrar mais' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.nf-vendas-table tbody tr').length >= 70, undefined, { timeout: 5000 });
    await page.locator('.nf-busca').fill('zuleica');
    await page.waitForFunction(() => document.querySelectorAll('.nf-vendas-table tbody tr').length === 1, undefined, { timeout: 5000 });
    t.check('a busca acha venda de outro dia', (await linhas.innerText()).includes('#' + primeira));
    const comItem = await comCliente();
    await page.locator('.nf-busca').fill('#' + comItem);
    await linhas.filter({ hasText: '#' + comItem }).waitFor({ timeout: 5000 });
    focus.modo = 'rejeita';
    await linhas.getByRole('button', { name: 'Emitir nota' }).click();
    await linhas.getByRole('button', { name: 'Tentar de novo' }).waitFor({ timeout: 8000 });
    t.check('recusa aparece na própria linha', (await linhas.locator('.nf-erro').innerText()).includes('NCM'));
    focus.modo = 'ok';
    await linhas.getByRole('button', { name: 'Tentar de novo' }).click();
    await linhas.getByRole('link', { name: 'Imprimir nota' }).waitFor({ timeout: 8000 });
    t.check('emitida, a linha oferece imprimir', (await linhas.innerText()).includes('Autorizada'));
    await snap(page, SHOTS, 'vendas-sem-nota');

    t.section('Produção liberada no servidor');
    await stop(cloud);
    cloud = await startCloud({ FOCUS_NFE_PRODUCAO: '1' });
    await definirValor('129,90');
    t.check('preço novo não muda o de quem já aceitou', (await call('GET', '/api/fiscal/focus')).body.plano.precoCents === PRECO);
    const livre = await call('PUT', '/api/fiscal/ambiente', { ambiente: 1 });
    t.check('ativa a emissão de verdade', livre.status === 200 && livre.body.config.ambiente === 1, livre.error);
    const real = await emitir(v5);
    t.check('venda com nota de teste pode receber a de verdade', real.body.documento?.environment === 1 && focus.envios.at(-1)!.token === 'loja-prod', real.error);

    const admin = await browser.newContext({ viewport: { width: 1400, height: 900 }, extraHTTPHeaders: { cookie: painel } });
    const tela = await admin.newPage();
    await tela.goto(`${cloudUrl}/admin/plans`, { waitUntil: 'load' });
    t.check('painel mostra o valor atual', (await tela.inputValue('#fiscal-price')) === '129,90');
    await snap(tela, SHOTS, 'painel-valor');
    await tela.goto(`${cloudUrl}/admin/companies/${uuid}`, { waitUntil: 'load' });
    t.check('ficha da empresa mostra o aceite', (await tela.locator('body').innerText()).includes('R$ 79,90 por mês'));
    await admin.close();

    const celular = await newPage(browser, { mobile: true });
    await celular.context().addCookies((await page.context().cookies()));
    await celular.goto(`${server.base}/app/fiscal/configuracao`, { waitUntil: 'load' });
    await celular.waitForTimeout(700);
    const largura = await celular.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    t.check('tela cabe no celular', largura <= 1, String(largura));
    t.check('nenhum erro de JavaScript nas telas', erros.length === 0, erros.join(' | '));
  } catch (e) {
    t.check('execução sem exceção', false, e instanceof Error ? (e.stack ?? e.message).slice(0, 700) : String(e));
  } finally {
    fs.rmSync(path.join(certsDir(), 'certificado.pfx'), { force: true });
    await stop(cloud);
    fake.closeAllConnections();
    fake.close();
    if (server) await teardown(server.server, browser);
  }
  t.finish();
}
void main();
