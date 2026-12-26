// Defesa de contestação no Mercado Pago (26/12/2026): formato da doc oficial e trava, porque só dá pra enviar uma vez.
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../functions/api/mp-contestacoes.js', import.meta.url), 'utf8');
const { onRequestPost } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
let falhas = 0;
const ok = (n, r, e) => { const b = JSON.stringify(r) === JSON.stringify(e); if (!b) falhas++; console.log(`  ${b ? 'ok' : 'X'} ${n}${b ? '' : ` esperado ${JSON.stringify(e)} obtido ${JSON.stringify(r)}`}`); };
const pdf = { nome: 'defesa.pdf', tipo: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') };
async function rodar(status, arquivos, extra = {}) {
  const envios = [];
  globalThis.fetch = async (url, o = {}) => {
    if (o.method === 'POST') { envios.push({ url, h: o.headers, campos: [...o.body.keys()] }); return new Response('[]', { status: 200 }); }
    return new Response(JSON.stringify(/users\/me/.test(url) ? { id: 77 } : { documentation_status: envios.length ? 'review_pending' : status }), { status: 200 });
  };
  const r = await onRequestPost({ env: { MP_ACCESS_TOKEN: 't' }, request: new Request('https://x/', { method: 'POST', body: JSON.stringify({ chargeback: '123', arquivos, ...extra }) }) });
  return { http: r.status, corpo: await r.json(), envios };
}
let r = await rodar('pending', [pdf, pdf]);
ok('envia uma vez', [r.http, r.envios.length, r.corpo.documentacao], [200, 1, 'review_pending']);
ok('campo file', r.envios[0].campos, ['file', 'file']);
ok('dono da conta no cabeçalho', r.envios[0].h['X-Caller-Id'], '77');
ok('chave contra repetição', !!r.envios[0].h['X-Idempotency-Key'], true);
r = await rodar('review_pending', [pdf]); ok('já enviado não envia de novo', [r.http, r.envios.length], [409, 0]);
r = await rodar('review_pending', [pdf], { complemento: true }); ok('complemento pedido pelo MP envia', [r.http, r.envios.length], [200, 1]);
r = await rodar('not_supplied', [pdf], { complemento: true }); ok('complemento fora do prazo barra', [r.http, r.envios.length], [409, 0]);
r = await rodar('pending', Array(11).fill(pdf)); ok('mais de 10 arquivos barra', [r.http, r.envios.length], [400, 0]);
r = await rodar('pending', [{ ...pdf, tipo: 'text/html' }]); ok('formato errado barra', [r.http, r.envios.length], [400, 0]);
r = await rodar('pending', [{ ...pdf, base64: '' }]); ok('arquivo vazio barra', [r.http, r.envios.length], [400, 0]);
if (falhas) process.exit(1);
