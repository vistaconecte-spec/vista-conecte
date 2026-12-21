/**
 * Pílula "Vendas da Vi" (09/12/2026): o que conta como venda dela, o ranking de objeções e quem pode ver.
 * Rodar:  node tests/vi-vendas.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const { resumir, ehVendaDaVi } = await import(pathToFileURL(join(raiz, 'functions/api/vi-vendas.js')).href);
const main = readFileSync(join(raiz, 'main.js'), 'utf8');
let falhas = 0, total = 0;
const ok = (n, r, e) => { total++; const b = JSON.stringify(r) === JSON.stringify(e); if (!b) { falhas++; console.log(`  X ${n}\n      esperado: ${JSON.stringify(e)}\n      obtido:   ${JSON.stringify(r)}`); } else console.log(`  ok ${n}`); };

const L = [
  { tipo: 'venda', pedido: '#1', pedido_valor: '100.10', origem: 'conversa', objecoes: ['prazo'] },
  { tipo: 'venda', pedido: '#2', pedido_valor: 200.2, origem: 'link', objecoes: [] },
  { tipo: 'pos_venda', pedido: '#3', pedido_valor: 50, origem: 'site', objecoes: [] },
  { tipo: 'venda', pedido: '#4', pedido_valor: 70, origem: 'equipe', objecoes: [] },
  { tipo: 'venda', pedido: null, valor: '155', objecoes: ['prazo', 'frete'] },
  { tipo: 'venda', pedido: null, valor: null, objecoes: [] },
  { tipo: 'venda', pedido: null, valor: 30, objecoes: ['sumiu'] },
];
const r = resumir(L);
ok('venda da Vi é só conversa e link dela', L.map(ehVendaDaVi), [true, true, false, false, false, false, false]);
ok('total da Vi', r.vi, { n: 2, total: 300.3 });
ok('site e equipe ficam separados', r.outras, { n: 2, total: 120 });
ok('paradas com o valor', r.abertas, { n: 3, total: 185 });
ok('conversão', [r.conversas, r.conversao], [7, 57]);
ok('sem motivo e sumiu são a mesma linha', r.objecoes.find(o => o.objecao === 'sumiu'), { objecao: 'sumiu', perdidas: 2, valor: 30, compraram: 0 });
ok('quem comprou mesmo com objeção não conta como perda', r.objecoes.find(o => o.objecao === 'prazo'), { objecao: 'prazo', perdidas: 1, valor: 155, compraram: 1 });
ok('quem comprou não entra em não disse o motivo', resumir([{ tipo: 'venda', pedido: '#9', origem: 'site', objecoes: ['sumiu'] }]).objecoes, []);
ok('período vazio não quebra', resumir([]).conversao, 0);
ok('a pílula carrega a tela', /(else )?if \(sub === 'vivendas'\) vvCarregar\(\);/.test(main), true);

console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
