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
// 21/12/2026: o Instagram saiu do ATENDIMENTO e virou aba própria (INSTAGRAM no menu lateral).
ok('pílula antiga saiu do ATENDIMENTO', index.includes(`atdShowSub('insta')`) || index.includes('id="insta-frame"'), false);
ok('aba INSTAGRAM no menu', mainJs.includes('abrirInstagram(igItem)') && index.includes('id="panel-instagram"') && index.includes('id="ig-frame"'), true);
ok('aba abre a tela e volta no F5', mainJs.includes("'/instagram.html?embed=1") && mainJs.includes("instagram: '__instagram__'"), true);
ok('aba pede a senha da dona', index.includes('igUnlock()') && /async function igUnlock[\s\S]{0,200}=== 'dona'/.test(mainJs), true);

// Painel: ações novas só aceitam o que é esperado
const chama = async (qs) => (await api.onRequestGet({ request: new Request('https://x/api/instagram?' + qs), env })).status;
const agora = Math.floor(Date.now() / 1000);
ok('métricas com período válido', await chama(`acao=metricas&desde=${agora - 7 * 86400}&ate=${agora}`), 200);
ok('métricas com mais de 30 dias é recusada', await chama(`acao=metricas&desde=${agora - 40 * 86400}&ate=${agora}`), 400);
ok('métricas sem período é recusada', await chama('acao=metricas'), 400);
ok('série de métrica desconhecida é recusada', await chama(`acao=serie&metrica=impressions,x&desde=${agora - 86400}&ate=${agora}`), 400);
ok('série de alcance aceita', await chama(`acao=serie&metrica=reach&desde=${agora - 86400}&ate=${agora}`), 200);
ok('público só nos recortes conhecidos', [await chama('acao=publico&por=city'), await chama('acao=publico&por=email')], [200, 400]);
ok('posts e perfil respondem', [await chama('acao=posts'), await chama('acao=perfil')], [200, 200]);
const urlPosts = chamadas.find((u) => u.includes('/media?'));
ok('posts pedem números e comentários com respostas', /insights\.metric/.test(decodeURIComponent(urlPosts)) && /replies/.test(decodeURIComponent(urlPosts)), true);

// Vendas orgânicas: a regra que separa Instagram sem anúncio do anúncio pago
const vendas = await import(pathToFileURL(join(raiz, 'functions', 'api', 'instagram-vendas.js')).href);
const cl = (landing_site, referring_site = '', source_name = 'web') => vendas.classificar({ landing_site, referring_site, source_name });
ok('link da bio', cl('/?utm_source=instagram&utm_medium=social&utm_content=link_in_bio&fbclid=x', 'https://l.instagram.com/'), 'ig_bio');
ok('story/post sem UTM é orgânico', cl('/products/macacao-amplo?fbclid=x', 'https://instagram.com/'), 'ig_organico');
ok('link da Vi no Direct', cl('/cart/1:1?utm_source=instagram&utm_medium=direct&utm_campaign=vi', ''), 'ig_direct');
ok('anúncio com utm facebook é pago', cl('/products/x?utm_source=facebook&utm_content=Facebook_UA&fbclid=x', 'https://instagram.com/'), 'meta_pago');
ok('anúncio de catálogo (IGShopping) é pago', cl('/products/x?utm_source=IGShopping&utm_content=Facebook_UA', 'https://instagram.com/'), 'meta_pago');
ok('anúncio com nome de campanha é pago', cl('/products/x?utm_source=FB&utm_campaign=%5BABO%5D%20Vencedores%7C120242164376200033', 'https://instagram.com/'), 'meta_pago');
ok('anúncio com ad_id é pago', cl('/products/vestido-amplo?ad_id=120239773576220033', ''), 'meta_pago');
ok('Google', cl('/', 'https://www.google.com/'), 'google');
ok('sem origem', cl('', ''), 'direto');
ok('pedido manual fica em outros', cl('', '', 'shopify_draft_order'), 'outros');
ok('vendas recusa período estranho', (await vendas.onRequestGet({ request: new Request('https://x/api/instagram-vendas?desde=1&ate=2'), env: {} })).status, 400);
ok('vendas não é pública', /PUBLICO = new Set\(\[[^\]]*'\/api\/instagram-vendas'/.test(mid), false);

console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
