/**
 * /api/pronta-entrega (21/10/2026): pronta entrega = estoque físico menos o que os pedidos em aberto
 * já vão consumir; conjunto só está pronto quando as duas peças sobram na cor e no tamanho.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(raiz, 'functions/api/pronta-entrega.js'), 'utf8');
const puro = src.slice(src.indexOf('const chaveCor'), src.indexOf('export async function onRequestGet')).replace(/function acharModelo[\s\S]*?\n}\n/, '');
const { sobraDasPecas, tamanhosProntos, soCoresDoSite } = new Function(puro.replace(/async function coresDoSite[\s\S]*?\n}\n/, '') + '; return { sobraDasPecas, tamanhosProntos, soCoresDoSite };')();
let falhas = 0, total = 0;
const ok = (n, r, e) => { total++; const b = JSON.stringify(r) === JSON.stringify(e); if (!b) { falhas++; console.log(`  ✗ ${n}\n      esperado: ${JSON.stringify(e)}\n      obtido:   ${JSON.stringify(r)}`); } else console.log(`  ✓ ${n}`); };

const est = { 'macaquinho-amplo': { Preto: [0, 2, 1, 0, 0], 'Off White': [1, 0, 0, 0, 0] } };
ok('sem pedido em aberto, sobra = estoque', sobraDasPecas([{ key: 'macaquinho-amplo', cor: 'preto' }], est, {}, 5), [0, 2, 1, 0, 0]);
ok('pedido em aberto consome o estoque', sobraDasPecas([{ key: 'macaquinho-amplo', cor: 'Preto' }], est, { 'macaquinho-amplo': { preto: [0, 2, 0, 0, 0] } }, 5), [0, 0, 1, 0, 0]);
ok('mais pedido que estoque fica negativo (não é pronta)', sobraDasPecas([{ key: 'macaquinho-amplo', cor: 'Off White' }], est, { 'macaquinho-amplo': { 'off white': [3] } }, 5), [-2, 0, 0, 0, 0]);
const est2 = { 'calca-boho': { Preto: [0, 0, 1, 1, 0] }, 'blusa-boho': { Preto: [0, 0, 0, 1, 0] } };
ok('conjunto: só pronto onde as duas peças sobram', sobraDasPecas([{ key: 'calca-boho', cor: 'Preto' }, { key: 'blusa-boho', cor: 'Preto' }], est2, {}, 5), [0, 0, 0, 1, 0]);
ok('cor que não existe = 0', sobraDasPecas([{ key: 'macaquinho-amplo', cor: 'Marsala' }], est, {}, 5), [0, 0, 0, 0, 0]);
const T = ['PP', 'P', 'M', 'G', 'GG', 'G1'];
ok('tamanho único com sobra serve do PP ao GG', tamanhosProntos([2, 0, 0, 0, 0, 0], T, true), ['PP', 'P', 'M', 'G', 'GG']);
ok('tamanho único sem sobra não tem nada', tamanhosProntos([0, 0, 0, 0, 0, 0], T, true), []);
ok('peça com tamanho mostra só o que sobra', tamanhosProntos([0, 1, 0, 2, 0, 0], T, false), ['P', 'G']);
ok('demanda de tamanho único cai no índice 0', /const i = idxEstoque\(pc\.key, p\.sizeIdx\)/.test(src), true);
// 21/12/2026: cor que o site não vende não é pronta entrega (Telha do Vestido Frente Única Curto, Vinícius #3175)
const pe = [{ cor: 'Telha', tamanhos: ['PP'] }, { cor: 'Off White', tamanhos: ['M'] }];
ok('cor fora do site sai da lista', soCoresDoSite(pe, ['Preto', 'Militar', 'Off White', 'Fúcsia']), [{ cor: 'Off White', tamanhos: ['M'] }]);
ok('acento e maiúscula não atrapalham', soCoresDoSite([{ cor: 'Fucsia', tamanhos: ['P'] }], ['Fúcsia']), [{ cor: 'Fucsia', tamanhos: ['P'] }]);
ok('sem lista do site não filtra', soCoresDoSite(pe, null), pe);
ok('a resposta passa pelo filtro do site', /pronta_entrega: soCoresDoSite\(pronta, coresSite\)/.test(src), true);
console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
