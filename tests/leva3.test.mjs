/**
 * 3ª LEVA DE PRODUÇÃO (07/12/2026).
 *
 * POR QUE ISTO EXISTE: duas compras de tecido na mesma semana (04/12 e 08/12) deixaram 13
 * modelos com a leva 1 em corte e a 2ª em costura, e a compra nova não tinha onde entrar.
 * A 3ª leva usa os campos da 2ª com o número 3 (prod3, status3, status3_at, prod3_at,
 * prazo3, leva3). O risco é ela ficar de fora de alguma conta: aí o A PRODUZIR não desconta
 * o que ela produz e o tecido é comprado em dobro, ou a ficha some do corte/costura.
 *
 * Rodar:  node tests/leva3.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz  = join(dirname(fileURLToPath(import.meta.url)), '..');
const main  = readFileSync(join(raiz, 'main.js'), 'utf8');
const index = readFileSync(join(raiz, 'index.html'), 'utf8');
const prev  = readFileSync(join(raiz, 'functions', 'api', 'previsao-pedido.js'), 'utf8');

function extrair(nome) {
  const i = main.indexOf(`function ${nome}(`);
  if (i < 0) throw new Error(`função ${nome} não encontrada em main.js`);
  const fim = main.indexOf('\n}', i);
  return main.slice(i, fim + 2);
}
const BASE = ['chaveCor', 'coresDoModelo', 'tamanhosDe', 'necessidadeLeva', 'calcFaltaLiquido', 'prodTotalCor'];
function mundo(nomes, MODELOS, salvos, CONJUNTO_PECAS = {}) {
  const corpo = [...BASE, ...nomes].map(extrair).join('\n');
  return new Function('MODELOS', 'CONJUNTO_PECAS', 'salvos',
    `const loadLocal = k => salvos[k.replace('vc:', '')] || null;\n${corpo}\nreturn { ${[...BASE, ...nomes].join(', ')} };`
  )(MODELOS, CONJUNTO_PECAS, salvos);
}

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ✓ ${nome}`);
}

const MOD = { mac: { nome: 'Macacão Amplo', cores: ['Preto'], aberto: { Preto: [2,3,4,3,1] } } };
const TRES = {
  status: 'Em corte',         prod:  { Preto: [1,1,1,1,0] }, status_at:  '2026-12-04T10:00:00Z',
  status2: 'Em costura',      prod2: { Preto: [1,1,1,0,0] }, status2_at: '2026-12-04T10:00:00Z',
  status3: 'Comprando tecido', prod3: { Preto: [0,1,2,2,1] }, status3_at: '2026-12-08T10:00:00Z', leva3: true,
};

console.log('\n1) A PRODUZIR desconta as três levas');
{
  const w = mundo([], MOD, { mac: TRES });
  ok('prodTotalCor soma leva 1 + 2 + 3', w.prodTotalCor(TRES, 'Preto'), [2,3,4,3,1]);
  ok('só a 3ª leva já conta', w.prodTotalCor({ prod3: { Preto: [0,1,0,0,0] } }, 'Preto'), [0,1,0,0,0]);
  ok('nada em leva nenhuma = null (preserva o fallback)', w.prodTotalCor({}, 'Preto'), null);
  ok('falta líquida zera com as três levas cobrindo o pedido',
     w.calcFaltaLiquido([2,3,4,3,1], [0,0,0,0,0], w.prodTotalCor(TRES, 'Preto'), false), 0);
}

console.log('\n2) Corte e costura enxergam a 3ª leva (fichas do Anselmo e da Eli)');
{
  const em = (st) => mundo(['cstLevasDe'], MOD, { mac: { ...TRES, status3: st } }).cstLevasDe(st)
    .filter(l => l.leva === 3).map(l => [l.leva, l.total, l.at]);
  ok('3ª leva em corte vira ficha de corte', em('Em corte'), [[3, 6, '2026-12-08T10:00:00Z']]);
  ok('3ª leva em costura vira ficha de costura', em('Em costura'), [[3, 6, '2026-12-08T10:00:00Z']]);
}

console.log('\n3) Mandar para o corte leva a 3ª leva junto');
{
  const w = mundo(['levasEmCompraParaCorte'], MOD, { mac: TRES });
  ok('a 3ª leva em compra entra na lista', w.levasEmCompraParaCorte().map(l => [l.leva, l.total]), [[3, 6]]);
  const w2 = mundo(['levasEmCompraParaCorte'], MOD, { mac: { status: 'Comprando tecido', prod3: { Preto: [0,1,1,1,0] } } });
  ok('fallback da leva 1 desconta o que a 3ª leva já produz',
     w2.levasEmCompraParaCorte()[0].prod, { Preto: [2,2,3,2,1] });
  ok('mandarTudoParaCorte grava status3/status3_at', /if \(l\.leva === 3\) \{\s*saved\.status3 = 'Em corte'; saved\.status3_at = agora;/.test(main), true);
}

console.log('\n4) Costura → estoque zera a 3ª leva');
{
  const w = mundo(['levaParaEstoque'], MOD, {});
  const saved = { est: { Preto: [0,0,0,0,0] }, prod3: { Preto: [0,1,2,2,1] } };
  const n = w.levaParaEstoque(saved, ['Preto'], 3, 5);
  ok('6 peças entram no estoque', [n, saved.est.Preto], [6, [0,1,2,2,1]]);
  ok('a 3ª leva fica zerada', saved.prod3.Preto, [0,0,0,0,0]);
  ok('mandarTudoParaEstoque limpa status3', /if \(l\.leva === 3\)\s*\{ saved\.status3 = ''; saved\.status3_at = null; saved\.prod3_at = agora; \}/.test(main), true);
}

console.log('\n5) Tirar sobra da compra começa pela 3ª leva');
{
  // pedidos 2,3,4,3,1 = leva 1 + 2 + 3 exatamente; com 1 G a mais na 3ª, a sobra sai dela
  const sv = { ...TRES, prod3: { Preto: [0,1,2,3,1] } };
  const w = mundo(['sobrasNaCompra'], MOD, {});
  const r = w.sobrasNaCompra(sv, MOD.mac);
  ok('1 peça de sobra, tirada da 3ª leva', [r.total, r.tira3, r.tira2, r.tira1], [1, { Preto: [0,0,0,1,0] }, {}, {}]);
  ok('leva vazia volta para sem status', /aplicar\('prod3', s\.tira3\)\) \{ saved\.status3 = ''; saved\.status3_at = null; \}/.test(main), true);
}

console.log('\n6) Salvar a tela não apaga a 3ª leva');
{
  const mesclar = new Function(extrair('mesclarModelo') + '; return mesclarModelo;')();
  const nuvem = { ...TRES };
  const dom = { prod: TRES.prod, prod2: TRES.prod2, prod3: { Preto: [9,9,9,9,9] }, status3: 'Em corte', updated_at: 'x' };
  const vazio = { est: new Set(), prod: new Set(), prod2: new Set(), prod3: new Set(), cfg: false, status: false, cores: false };
  const r = mesclar(nuvem, dom, vazio);
  ok('sem tocar, a 3ª leva vem da nuvem', [r.prod3, r.status3], [TRES.prod3, 'Comprando tecido']);
  const r2 = mesclar(nuvem, dom, { ...vazio, prod3: new Set(['Preto|0']), status: true });
  ok('célula tocada na 3ª leva sobe da tela', r2.prod3.Preto, [9,1,2,2,1]);
  ok('status escolhido no dropdown da 3ª leva sobe', r2.status3, 'Em corte');
  const r3 = mesclar(nuvem, dom, { est: new Set(), prod: new Set(), prod2: new Set(), cfg: false, status: false, cores: false });
  ok('tocado antigo (sem prod3) não quebra', r3.prod3, TRES.prod3);
  ok('salvarModelo guarda a 3ª leva', /\.\.\.\(existente\.leva3 \|\| prod3Final \? \{/.test(main), true);
  ok('confirmarStatus aceita leva 3', /if \(leva === 3\) \{\s*saved\.status3\s*= novoStatus;/.test(main), true);
}

console.log('\n7) Tela do modelo tem a 3ª leva');
{
  for (const id of ['leva3-vazio', 'leva3-bar', 'prod3-status', 'prod3-prazo', 'leva3-wrap', 'prod3-tbody', 'prod3-thead', 'prod3-tfoot', 'prod3-entrega-g'])
    ok(`index.html tem #${id}`, index.includes(`id="${id}"`), true);
  ok('o input da 3ª leva marca a célula tocada', main.includes('oninput="marcarProd3Editado(this)'), true);
  ok('renderModelo desenha a 3ª leva', /renderLeva3\(def, d, cores, SZ, tu\);/.test(main), true);
  ok('edição da 3ª leva protege a tela do redesenho', /prod2Editado \|\| prod3Editado \|\| cfgEditado\) return;/.test(main), true);
}

console.log('\n8) Previsão de entrega da cliente lê a 3ª leva');
{
  ok('situacaoPeca percorre as três levas', /\[1, 2, 3\]\.map\(\(n\) =>/.test(prev), true);
  ok('a consulta traz prod3/status3/entrega3', /prod3:dados->prod3,status3:dados->>status3,status3_at:dados->>status3_at,entrega3:dados->>entrega3,entrega3_ref:dados->>entrega3_ref/.test(prev), true);
}

console.log(falhas ? `\n✗ ${falhas} de ${total} falharam` : `\n✓ ${total}/${total} passaram`);
process.exit(falhas ? 1 : 0);
