/**
 * Testes do acompanhamento do Direct do Instagram (/api/instagram + /instagram.html, 21/12/2026).
 *
 * POR QUE ISTO EXISTE: a rota fala com a Graph API com o token da página, e a Graph devolve esse
 * token dentro de paging.next. Se ele vazar para o navegador, qualquer um com a tela aberta manda
 * mensagem em nome da loja. Também trava que a rota não é pública e que o painel abre a pílula.
 *
 * Rodar:  node tests/instagram.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const mid = readFileSync(join(raiz, 'functions', 'api', '_middleware.js'), 'utf8');
const html = readFileSync(join(raiz, 'instagram.html'), 'utf8');
const mainJs = readFileSync(join(raiz, 'main.js'), 'utf8');
const index = readFileSync(join(raiz, 'index.html'), 'utf8');
const api = await import(pathToFileURL(join(raiz, 'functions', 'api', 'instagram.js')).href);

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  X ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ok ${nome}`);
}

// Graph falsa: devolve o token da página dentro do paging.next, como a de verdade faz.
const chamadas = [];
globalThis.fetch = async (url) => {
  chamadas.push(String(url));
  if (String(url).includes('fields=access_token')) return new Response(JSON.stringify({ access_token: 'TOKENDAPAGINA123' }));
  return new Response(JSON.stringify({ data: [{ id: 'c1', updated_time: '2026-12-21T10:00:00+0000' }], paging: { cursors: { after: 'QVF' }, next: 'https://graph.facebook.com/v21.0/1/conversations?access_token=TOKENDAPAGINA123&after=QVF' } }));
};
const env = { META_ACCESS_TOKEN: 'SYS' };
const r = await api.onRequestGet({ request: new Request('https://x/api/instagram?acao=conversas'), env });
const txt = await r.text();
ok('lista responde 200', r.status, 200);
ok('token da página NÃO vaza no paging.next', txt.includes('TOKENDAPAGINA123'), false);
ok('cursor continua indo', JSON.parse(txt).paging.cursors.after, 'QVF');
const r2 = await api.onRequestGet({ request: new Request('https://x/api/instagram?acao=conversa&id=../me%2Faccounts'), env });
ok('id de conversa estranho é recusado', r2.status, 400);
const r3 = await api.onRequestGet({ request: new Request('https://x/api/instagram?acao=apagar'), env });
ok('ação desconhecida é recusada', r3.status, 400);
ok('sem token do sistema dá erro claro', (await api.onRequestGet({ request: new Request('https://x/api/instagram?acao=conversas'), env: {} })).status, 500);
ok('rota só lê (sem POST)', typeof api.onRequestPost, 'undefined');
ok('rota NÃO é pública', /PUBLICO = new Set\(\[[^\]]*'\/api\/instagram'/.test(mid), false);
ok('tela sem travessão', /—/.test(html.replace(/<!--[\s\S]*?-->/g, '')), false);
ok('pílula Instagram no ATENDIMENTO', index.includes(`atdShowSub('insta')`) && index.includes('id="insta-frame"'), true);
ok('atdShowSub abre o iframe', mainJs.includes("'whats', 'insta']") && mainJs.includes("'/instagram.html?embed=1"), true);

console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
