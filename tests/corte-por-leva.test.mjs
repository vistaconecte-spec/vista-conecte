// A aba CORTE separa as fichas por leva (09/12/2026). O Anselmo não achava as fichas novas
// porque as duas levas apareciam numa lista só, com o mesmo modelo repetido.
import { readFileSync } from 'node:fs';
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8').replace(/\r/g, '');
const ini = main.indexOf('function crtGruposDeLeva('), fim = main.indexOf('\n}\n', ini) + 3;
const agrupar = new Function(main.slice(ini, fim) + 'return crtGruposDeLeva;')();
let n = 0, erros = 0;
const ok = (nome, a, b) => { n++; const bom = JSON.stringify(a) === JSON.stringify(b); if (!bom) erros++; console.log((bom ? '  ✓ ' : '  ✗ ') + nome + (bom ? '' : `\n     veio ${JSON.stringify(a)}, esperado ${JSON.stringify(b)}`)); };
const agora = Date.parse('2026-12-09T17:00:00Z');
const f = (key, at, total, piloto = false) => ({ key, at, total, piloto });
const g = agrupar([
  f('teste', '2026-12-08T12:00:00Z', 1, true),
  f('macacao', '2026-12-04T18:43:56Z', 66), f('macacao', '2026-12-09T16:24:15Z', 48),
  f('saia', '2026-12-04T18:43:56Z', 4), f('good', '2026-12-09T16:35:10Z', 4), f('velho', '', 2),
], agora);
ok('piloto na frente, sem data, e depois da mais antiga para a mais nova', g.map(x => x.titulo), ['PILOTO', 'LEVA SEM DATA', 'LEVA DE 04/12', 'LEVA DE 09/12']);
ok('o mesmo modelo fica em levas diferentes', g.slice(2).map(x => x.fichas.map(y => y.key)), [['macacao', 'saia'], ['macacao', 'good']]);
ok('soma as peças de cada leva', g.map(x => x.pecas), [1, 2, 70, 52]);
ok('só a que entrou hoje ou ontem é NOVA', g.map(x => x.nova), [false, false, false, true]);
ok('o dia é o do Brasil, não o UTC', agrupar([f('a', '2026-12-10T01:30:00Z', 1)], agora)[0].titulo, 'LEVA DE 09/12');
ok('virada do ano fica em ordem', agrupar([f('b', '2027-01-04T15:00:00Z', 1), f('a', '2026-12-28T15:00:00Z', 1)], agora).map(x => x.titulo), ['LEVA DE 28/12', 'LEVA DE 04/01']);
const pega = nome => { const i = main.indexOf('function ' + nome + '('); return main.slice(i, main.indexOf('\n}\n', i) + 3); };
const aguarda = banco => new Function('loadLocal', "const CORTE_TECIDO_KEY='corte-tecido';" + pega('crtDiaDaLeva') + pega('crtAguardaTecido') + 'return crtAguardaTecido;')(k => banco[k] || null);
const esp = aguarda({ 'vc:corte-tecido': { levas: { '2026-12-09': { chegou: ['saia'] } } } });
ok('ficha da leva que espera tecido fica travada', esp('macacao', '2026-12-09T16:24:15Z'), true);
ok('modelo cujo tecido já chegou é liberado', esp('saia', '2026-12-09T16:24:15Z'), false);
ok('a outra leva do mesmo modelo não trava', esp('macacao', '2026-12-04T18:43:56Z'), false);
ok('sem a linha na nuvem nada trava', aguarda({})('macacao', '2026-12-09T16:24:15Z'), false);
ok('conta quantas fichas da leva esperam', agrupar([{ ...f('a', '2026-12-09T16:24:15Z', 1), aguarda: true }, f('b', '2026-12-09T16:24:15Z', 1)], agora)[0].esperando, 1);
const origem = new Function('loadLocal', pega('crtEntradaNoCorte') + 'return crtEntradaNoCorte;')(() => ({
  pagas: [{ id: 'saia|1|2026-12-04T18:43:56Z', key: 'saia', leva: 1 }, { id: 'saia|1|2026-11-24T12:00:00Z', key: 'saia', leva: 1 }, { id: 'saia|2|2026-12-02T12:00:00Z', key: 'saia', leva: 2 }],
}));
ok('na costura a leva guarda a data em que entrou no corte', origem('saia', 1, '2026-12-08T21:12:19Z'), '2026-12-04T18:43:56Z');
ok('sem misturar com a outra leva do modelo', origem('saia', 2, '2026-12-04T23:12:11Z'), '2026-12-02T12:00:00Z');
ok('sem registro do corte devolve null', origem('calca', 1, '2026-12-08T21:12:19Z'), null);
const corpo = main.slice(main.indexOf('function renderCorte()'), main.indexOf('// ─── ABA COSTURA'));
ok('quem espera tecido não ganha CORTAR PRIMEIRO', /const prioritarias = [^;]*!l\.aguarda/.test(corpo), true);
console.log(`\n${n - erros}/${n} ok`);
process.exit(erros ? 1 : 0);
