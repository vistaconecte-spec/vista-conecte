/**
 * Teste do parser de pedidos (functions/api/shopify-orders.js).
 *
 * POR QUE ISTO EXISTE: em 28/07/2026 uma regra de cor fixa do EXACT_TITLE_MAP
 * ("Calça Peace" → Marsala, criada para pedidos antigos sem cor no título) passou a
 * capturar os produtos UNIFICADOS — que têm o mesmo título e a cor na variante.
 * Resultado: todos os pedidos do modelo colapsaram numa cor só e a produção foi
 * calculada em cima disso. Estes testes travam esse comportamento.
 *
 * Rodar ANTES de todo deploy que toque em shopify-orders.js:
 *     node tests/shopify-orders.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const src  = readFileSync(join(raiz, 'functions/api/shopify-orders.js'), 'utf8');
// Carrega só as constantes e funções puras (corta o handler HTTP)
const puro = src.slice(0, src.indexOf('export async function onRequest'));
const { parseLineItem, parseLineItemMulti, EXACT_TITLE_MAP, PRODUCT_MAP, normalizeColor, ITENS_MANUAIS } =
  new Function(puro + '; return { parseLineItem, parseLineItemMulti, EXACT_TITLE_MAP, PRODUCT_MAP, normalizeColor, ITENS_MANUAIS };')();

const MODELOS = new Function(readFileSync(join(raiz, 'data.js'), 'utf8') + '; return MODELOS;')();

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ✓ ${nome}`);
}
const parse = (title, variant_title) => {
  const r = parseLineItem({ title, variant_title, fulfillable_quantity: 1 }, '#TESTE', []);
  return r ? { modelo: r.modelKey, cor: r.color, tam: r.sizeIdx } : null;
};

console.log('\n1) Produto UNIFICADO: a cor vem da variante, nunca da regra fixa');
ok('Conjunto Peace + "Preto / M"',   parse('Conjunto Peace', 'Preto / M'),   { modelo:'conjunto-peace', cor:'Preto',   tam:2 });
ok('Conjunto Peace + "Nude / M"',    parse('Conjunto Peace', 'Nude / M'),    { modelo:'conjunto-peace', cor:'Nude',    tam:2 });
ok('Calça Peace + "Preto / M"',      parse('Calça Peace', 'Preto / M'),      { modelo:'calca-peace',    cor:'Preto',   tam:2 });
ok('Calça Peace + "Marsala / GG"',   parse('Calça Peace', 'Marsala / GG'),   { modelo:'calca-peace',    cor:'Marsala', tam:4 });
ok('Macacão Manga Longa + "Militar / G"', parse('Macacão Manga Longa', 'Militar / G'), { modelo:'macacao-manga-longa', cor:'Militar', tam:3 });

// Pedido #8602 (Mavi Marques): título "Saia Midi Fenda Frontal" + variante "Preto / G".
// "Fenda Frontal" faz parte do NOME do modelo, não é cor — era lido como cor e a peça
// preta sumia numa cor inexistente.
ok('Saia Midi Fenda Frontal + "Preto / G"', parse('Saia Midi Fenda Frontal', 'Preto / G'), { modelo:'saia-midi', cor:'Preto', tam:3 });
ok('Saia Midi Fenda Frontal + "Marrom / M"', parse('Saia Midi Fenda Frontal', 'Marrom / M'), { modelo:'saia-midi', cor:'Marrom', tam:2 });
ok('Saia Midi (nome curto) + "Preto / P"',   parse('Saia Midi', 'Preto / P'),               { modelo:'saia-midi', cor:'Preto', tam:1 });

console.log('\n2) Pedido ANTIGO sem cor: a regra fixa continua valendo');
ok('Conjunto Peace + "M"', parse('Conjunto Peace', 'M'), { modelo:'conjunto-peace', cor:'Off White', tam:2 });
ok('Calça Peace + "P"',    parse('Calça Peace', 'P'),    { modelo:'calca-peace',    cor:'Marsala',   tam:1 });

console.log('\n3) Produto por cor no título (pré-unificação)');
ok('Calça Peace Marsala + "M"',       parse('Calça Peace Marsala', 'M'),       { modelo:'calca-peace', cor:'Marsala', tam:2 });
ok('Mini Saia Canelada Branca + "P"', parse('Mini Saia Canelada Branca', 'P'), { modelo:'mini-saia-canelada', cor:'Branco', tam:1 });

console.log('\n4) Cores: branco ≠ off white, e acento/caixa normalizados');
ok('branca → Branco',    normalizeColor('Branca'),   'Branco');
ok('offwhite → Off White', normalizeColor('Offwhite'), 'Off White');
ok('preta → Preto',      normalizeColor('preta'),    'Preto');
ok('petroleo → Petróleo', normalizeColor('Petroleo'), 'Petróleo');

console.log('\n5) Tamanho ilegível não vira peça fantasma');
ok('variante null → ignorado',  parse('Calça Peace', null), null);
ok('tamanho XPTO → ignorado',   parse('Calça Peace', 'XPTO'), null);

console.log('\n5b) G1 é tamanho válido (grade PP..GG + G1), índice 5');
ok('G1 → índice 5',                parse('Calça Pantalona', 'Cinza / G1'), { modelo:'calca-pantalona-viscolycra', cor:'Cinza', tam:5 });
ok('G1 na Pantalona Moletom',      parse('Calça Pantalona Moletom', 'Preto / G1'), { modelo:'calca-pantalona', cor:'Preto', tam:5 });
ok('GG continua no índice 4',      parse('Calça Pantalona', 'Cinza / GG'), { modelo:'calca-pantalona-viscolycra', cor:'Cinza', tam:4 });
// os 4 modelos que vendem G1 precisam declarar o tamanho no data.js, senão a peça
// entra num índice que o modelo não tem e some da tela
for (const k of ['calca-pantalona-viscolycra', 'calca-pantalona', 'cropped-moletom', 'conjunto-boho']) {
  ok(`${k} declara G1 na grade`, (MODELOS[k].tamanhos || []).includes('G1'), true);
}

console.log('\n6) Armadilha estrutural: título do EXACT_TITLE_MAP que é produto unificado');
// Se um título do mapa de cor fixa também existir como produto unificado, a cor da
// variante TEM que vencer. Este teste roda para todas as entradas do mapa.
for (const [titulo, regra] of Object.entries(EXACT_TITLE_MAP)) {
  const r = parse(titulo, 'Preto / M');
  ok(`"${titulo}" + variante com cor → Preto (não "${regra.color}")`, r && r.cor, 'Preto');
}

console.log('\n7) Toda cor fixa do mapa existe no modelo do data.js');
for (const [titulo, regra] of Object.entries(EXACT_TITLE_MAP)) {
  const def = MODELOS[regra.modelKey];
  ok(`${titulo} → ${regra.modelKey}/${regra.color} existe no catálogo`,
     !!(def && (def.cores.includes(regra.color) || Object.keys(def.aberto).includes(regra.color))), true);
}

console.log('\n8) Todo modelKey citado no PRODUCT_MAP existe no data.js');
const orfaos = [...new Set(Object.values(PRODUCT_MAP))].filter(k => !MODELOS[k]);
ok('sem modelKey órfão', orfaos, []);

console.log('\n8b) Conjunto com título próprio não pode casar com o conjunto errado');
// #8748: "Conjunto Cropped Canelado + Calça Pantalona Cinza" (variante só com o tamanho).
// O casamento por prefixo é ganancioso e casou com o Conjunto Calça Pantalona + Cropped
// MOLETOM, jogando todo o resto do título para dentro da "cor". Resultado: três avisos de
// cor inexistente e — o que importa — a peça ERRADA indo para a produção (moletom no lugar
// de canelado). Confirmado com a Bárbara em 10/08/2026.
const conj = (title, variant_title) =>
  parseLineItemMulti({ title, variant_title, fulfillable_quantity: 1 }, '#8748', [])
    .map(r => ({ modelo: r.modelKey, cor: r.color, tam: r.sizeIdx }));

ok('#8748 vira as DUAS peças certas',
   conj('Conjunto Cropped Canelado + Calça Pantalona Cinza', 'G'),
   [{ modelo:'cropped-canelado', cor:'Cinza', tam:3 },
    { modelo:'calca-pantalona-viscolycra', cor:'Cinza', tam:3 }]);
ok('NÃO vira o conjunto do cropped moletom',
   conj('Conjunto Cropped Canelado + Calça Pantalona Cinza', 'G')
     .some(p => p.modelo === 'conjunto-calca-pantalona-cropped' || p.modelo === 'cropped-moletom'), false);
ok('a cor sai do título e volta ao formato do cadastro (não "CINZA")',
   conj('Conjunto Cropped Canelado + Calça Pantalona Cinza', 'G')[0].cor, 'Cinza');
ok('cor de duas palavras também',
   conj('Conjunto Cropped Canelado + Calça Pantalona Off White', 'P')[0].cor, 'Off White');
ok('se a cor vier na variante, ela manda',
   conj('Conjunto Cropped Canelado + Calça Pantalona', 'Marsala / GG')[0].cor, 'Marsala');
ok('Cropped Canelado + Saia Midi vira as duas peças (pedido da Marcelly, 04/11/2026)',
   conj('Conjunto Cropped Canelado + Saia Midi Off White', 'M'),
   [{ modelo:'cropped-canelado', cor:'Off White', tam:2 },
    { modelo:'saia-midi', cor:'Off White', tam:2 }]);
ok('o conjunto do cropped MOLETOM continua funcionando como antes',
   conj('Conjunto Calça Pantalona com Cropped moletom', 'Cinza / G'),
   [{ modelo:'conjunto-calca-pantalona-cropped', cor:'Cinza', tam:3 }]);
ok('"Conjunto Cropped Moletom" (#8980) é o conjunto da calça BÁSICA, não da pantalona',
   conj('Conjunto Cropped Moletom', 'Vermelho / G'),
   [{ modelo:'conjunto-cropped-basica', cor:'Vermelho', tam:3 }]);
ok('o rascunho antigo "Conjunto Cropped Moletom Pantalona" continua na pantalona',
   conj('Conjunto Cropped Moletom Pantalona Cinza', 'G')[0].modelo, 'conjunto-calca-pantalona-cropped');
ok('Cinza foi cadastrado no Cropped Canelado (pedidos #8719 e #8748)',
   (MODELOS['cropped-canelado'].cores || []).includes('Cinza'), true);
// Toda peça declarada nesses conjuntos tem que existir de verdade
const CONJ_TITULO = new Function(puro + '; return CONJUNTOS_POR_TITULO;')();
Object.entries(CONJ_TITULO).forEach(([titulo, pecas]) => {
  pecas.forEach(k => ok(`${k} existe no data.js`, !!MODELOS[k], true));
  ok(`"${titulo.slice(0, 28)}…" tem 2+ peças`, pecas.length >= 2, true);
});

console.log('\n9) Item montado à mão no pedido, com tamanho por peça');
// #8719: item digitado direto no pedido (sem produto na Shopify, variante null) juntando
// DUAS peças em tamanhos DIFERENTES. Sem mapa vira "produto não mapeado", o pedido some da
// produção e ninguém corta a peça. Conjunto normal não resolve: lá o tamanho escolhido vale
// para todas as peças. Modelos confirmados com a Bárbara em 10/08/2026.
const TITULO_8719 = 'CONJUNTO CALÇA PANTALONA BOLSO FRONTAL CINZA GG E CROPPED M';
const multi = (title, fq = 1) =>
  parseLineItemMulti({ title, variant_title: null, fulfillable_quantity: fq }, '#8719', [])
    .map(r => ({ modelo: r.modelKey, cor: r.color, tam: r.sizeIdx }));

ok('#8719 vira DUAS peças', multi(TITULO_8719).length, 2);
ok('a calça é a Pantalona Viscolycra Cinza GG',
   multi(TITULO_8719)[0], { modelo: 'calca-pantalona-viscolycra', cor: 'Cinza', tam: 4 });
ok('o cropped é o Canelado Cinza M — tamanho DIFERENTE da calça',
   multi(TITULO_8719)[1], { modelo: 'cropped-canelado', cor: 'Cinza', tam: 2 });
ok('caixa e espaço extra não quebram o mapa',
   multi('conjunto  calça pantalona bolso frontal cinza gg e cropped m ').length, 2);
ok('item devolvido (nada a enviar) não vira peça', multi(TITULO_8719, 0).length, 0);

// #9657 (16/11/2026): rascunho com tamanho por peça no título, sem cadastro manual
const T9657 = 'Conjunto Cropped Canelado M + Calça Pantalona Nude P';
ok('#9657 vira o cropped canelado Nude M',
   multi(T9657)[0], { modelo: 'cropped-canelado', cor: 'Nude', tam: 2 });
ok('#9657 vira a pantalona viscolycra Nude P',
   multi(T9657)[1], { modelo: 'calca-pantalona-viscolycra', cor: 'Nude', tam: 1 });
ok('tamanho por peça vale para outro conjunto por título (saia midi)',
   multi('Conjunto Cropped Canelado G + Saia Midi Preto M'),
   [{ modelo: 'cropped-canelado', cor: 'Preto', tam: 3 }, { modelo: 'saia-midi', cor: 'Preto', tam: 2 }]);
// #9748 e #9741 (16/11/2026): "peça TAMANHO e peça TAMANHO" no título digitado
ok('#9748 Peace Preto: calça PP e cropped M',
   multi('CONJUNTO PEACE PRETO CALÇA PP E CROPPED M'),
   [{ modelo: 'calca-peace', cor: 'Preto', tam: 0 }, { modelo: 'cropped-peace', cor: 'Preto', tam: 2 }]);
ok('#9741 Cozy Marsala: calça P e moletom PP (ordem trocada no título)',
   multi('CONJUNTO COZY MOLETOM PP E CALÇA P MARSALA'),
   [{ modelo: 'calca-pantalona', cor: 'Marsala', tam: 1 }, { modelo: 'moletom-ziper-bolsos', cor: 'Marsala', tam: 0 }]);
ok('peça avulsa digitada continua uma peça só',
   multi('MINI SAIA CANELADA PRETA M'), [{ modelo: 'mini-saia-canelada', cor: 'Preto', tam: 2 }]);
{
  const mainSrc = readFileSync(join(raiz, 'main.js'), 'utf8');
  const blocoMain = mainSrc.slice(mainSrc.indexOf('const CONJUNTO_PECAS = {'));
  const copia = src.slice(src.indexOf('const PECAS_DO_CONJUNTO = {'), src.indexOf('const PECA_DE_BAIXO'));
  const pares = [...copia.matchAll(/'([a-z0-9-]+)':\s*\['([a-z0-9-]+)',\s*'([a-z0-9-]+)'\]/g)];
  ok('cópia das peças de cada conjunto bate com o CONJUNTO_PECAS do main.js',
     pares.filter(([, k, a, b]) => !new RegExp(`'${k}':\\s*\\['${a}',\\s*'${b}'\\]`).test(blocoMain)).map(p => p[1]), []);
}
ok('conjunto normal com variante continua igual',
   parseLineItemMulti({ title: 'Conjunto Cropped Canelado + Calça Pantalona Nude', variant_title: 'M', fulfillable_quantity: 1 }, '#x', [])
     .map(r => r.sizeIdx), [2, 2]);
ok('item normal continua passando pelo parser de sempre',
   parseLineItemMulti({ title: 'Conjunto Peace', variant_title: 'Preto / M', fulfillable_quantity: 1 }, '#T', [])
     .map(r => ({ modelo: r.modelKey, cor: r.color, tam: r.sizeIdx })),
   [{ modelo: 'conjunto-peace', cor: 'Preto', tam: 2 }]);
ok('produto realmente desconhecido continua sendo denunciado', (() => {
  const ig = [];
  parseLineItemMulti({ title: 'PRODUTO QUE NAO EXISTE XPTO', variant_title: 'Preto / M', fulfillable_quantity: 1 }, '#T', ig);
  return ig.length > 0;
})(), true);
// #9008 (04/09/2026): mesmo caso, mas o título não trazia NEM o tamanho — nada a inferir.
// Confirmado com a Bárbara em 09/09/2026: Pantalona Viscolycra + Cropped Canelado, Marrom, M.
const TITULO_9008 = 'Conjunto Pantalona + Cropped Canelado Marrom';
const m9008 = (t = TITULO_9008) =>
  parseLineItemMulti({ title: t, variant_title: null, fulfillable_quantity: 1 }, '#9008', [])
    .map(r => ({ modelo: r.modelKey, cor: r.color, tam: r.sizeIdx }));

ok('#9008 vira DUAS peças', m9008().length, 2);
ok('a calça é a Pantalona VISCOLYCRA Marrom M (não a de moletom)',
   m9008()[0], { modelo: 'calca-pantalona-viscolycra', cor: 'Marrom', tam: 2 });
ok('o cropped é o CANELADO Marrom M (não o moletom)',
   m9008()[1], { modelo: 'cropped-canelado', cor: 'Marrom', tam: 2 });
ok('#9008 não é mais recusado como variante inválida', (() => {
  const ig = [];
  parseLineItemMulti({ title: TITULO_9008, variant_title: null, fulfillable_quantity: 1 }, '#9008', ig);
  return ig.length;
})(), 0);
ok('Marrom foi cadastrado na Pantalona Viscolycra (pedido #9008)',
   (MODELOS['calca-pantalona-viscolycra'].cores || []).includes('Marrom'), true);
ok('e tem linha em aberto{}, senão a cor entra como provisória',
   Array.isArray(MODELOS['calca-pantalona-viscolycra'].aberto['Marrom']), true);

// Modelo e tamanho declarados no mapa precisam existir de verdade
Object.entries(ITENS_MANUAIS).forEach(([, pecas]) => {
  pecas.forEach(p => {
    ok(`${p.modelKey} existe no data.js`, !!MODELOS[p.modelKey], true);
    const grade = (MODELOS[p.modelKey] && MODELOS[p.modelKey].tamanhos) || ['PP', 'P', 'M', 'G', 'GG'];
    ok(`tamanho ${p.size} existe na grade de ${p.modelKey}`, grade.includes(p.size), true);
  });
});

console.log('');
console.log('10) Conjunto Good (Short + Regata em moletom careca)');
// #8991 (02/09/2026): o produto existia na loja mas não no cadastro do sistema — o item
// caía em "produto não mapeado" e o pedido ficava fora da conta de produção. Cores e grade
// são as da loja: Preto e Vermelho, PP–GG.
ok('#8991: Conjunto Good + "Preto / G"', parse('Conjunto Good', 'Preto / G'),
   { modelo: 'conjunto-good', cor: 'Preto', tam: 3 });
ok('a cor vem da variante, não de regra fixa', parse('Conjunto Good', 'Vermelho / PP'),
   { modelo: 'conjunto-good', cor: 'Vermelho', tam: 0 });
ok('as três chaves existem no data.js',
   ['conjunto-good', 'short-good', 'regata-good'].every(k => !!MODELOS[k]), true);
// O conjunto só entra na produção se distribuir para as peças (senão vira peça fantasma que
// ninguém corta): quem manda nisso é o CONJUNTO_PECAS do main.js.
const SRC_MAIN = readFileSync(join(raiz, 'main.js'), 'utf8');
const INI_CP = SRC_MAIN.indexOf('const CONJUNTO_PECAS = {');
const CONJ_PECAS = new Function(SRC_MAIN.slice(INI_CP, SRC_MAIN.indexOf('};', INI_CP) + 2)
  + '; return CONJUNTO_PECAS;')();
ok('o conjunto distribui para as DUAS peças', CONJ_PECAS['conjunto-good'], ['short-good', 'regata-good']);
['short-good', 'regata-good'].forEach(k => {
  ok(`${k}: cores batem com as da loja`, MODELOS[k].cores, ['Preto', 'Vermelho']);
  ok(`${k}: tecido é o moletom careca`, MODELOS[k].tecido, 'Moletom Careca');
  ok(`${k}: toda cor da loja tem linha em aberto{}`,
     ['Preto', 'Vermelho'].every(c => Array.isArray(MODELOS[k].aberto[c])), true);
});

// ── só pedido PAGO vira demanda de produção (15/09/2026) ─────────────────────
// Pix vencido e cartão barrado deixam o pedido `pending` aberto na Shopify; antes ele contava
// como peça a cortar até alguém cancelar à mão. Agora fica de fora até ser pago.
console.log('\n📋 Produção só com pedido pago');
ok('fetchAllOrders (abertos) devolve só pedido pago',
   /ids=\$\{vivos[\s\S]{0,900}?return orders\.filter\(o => STATUS_PAGO_PRODUCAO\.has\(o\.financial_status\)\);/.test(src), true);
// fetchProcessados (enviados → baixa de estoque) NÃO pede financial_status à Shopify: um filtro
// por pagamento ali descartaria todo pedido enviado e a baixa automática pararia em silêncio.
ok('fetchProcessados continua filtrando só cancelado (baixa de estoque intacta)',
   /fulfillments[\s\S]*?return orders\.filter\(o => !o\.cancelled_at\);/.test(src), true);
ok('pago e parcialmente reembolsado contam; pending/refunded/voided não',
   /STATUS_PAGO_PRODUCAO = new Set\(\['paid', 'partially_refunded'\]\)/.test(src), true);

// ── item segurado na Shopify conta na produção (23/11/2026) ──────────────────
// A saia da Paula (#9371) ficou segurada "até ficar pronta" e vinha com fulfillable 0, então
// nunca entrou numa leva. Item removido do pedido (current_quantity 0) continua fora.
console.log('\n📋 Item segurado entra na produção');
const { comItemSegurado } = new Function(puro + '; return { comItemSegurado };')();
const qtdAberta = it => { const r = parseLineItem(comItemSegurado(it), '#TESTE', []); return r ? r.qty : 0; };
ok('saia segurada (current 1, fulfillable 0) conta 1',
   qtdAberta({ title: 'Saia Midi Fenda Frontal', variant_title: 'Preto / M', quantity: 1, current_quantity: 1, fulfillable_quantity: 0, fulfillment_status: null }), 1);
ok('conjunto removido do pedido (current 0) continua fora',
   qtdAberta({ title: 'Conjunto Urban Slit', variant_title: 'Preta / M', quantity: 1, current_quantity: 0, fulfillable_quantity: 0, fulfillment_status: null }), 0);
ok('peça já enviada continua fora',
   qtdAberta({ title: 'Moletom Gola Alta', variant_title: 'Preto / M', quantity: 1, current_quantity: 1, fulfillable_quantity: 0, fulfillment_status: 'fulfilled' }), 0);
ok('linha parcial segue no fulfillable',
   qtdAberta({ title: 'Saia Midi Fenda Frontal', variant_title: 'Preto / M', quantity: 2, current_quantity: 2, fulfillable_quantity: 1, fulfillment_status: 'partial' }), 1);
ok('item normal não muda',
   qtdAberta({ title: 'Saia Midi Fenda Frontal', variant_title: 'Preto / M', quantity: 1, current_quantity: 1, fulfillable_quantity: 1, fulfillment_status: null }), 1);
ok('pedido sem current_quantity (resposta antiga) não muda',
   qtdAberta({ title: 'Saia Midi Fenda Frontal', variant_title: 'Preto / M', quantity: 1, fulfillable_quantity: 0, fulfillment_status: null }), 0);
ok('o laço dos pedidos abertos passa por comItemSegurado',
   /for \(const item0 of order\.line_items \|\| \[\]\) \{\s*const item = comItemSegurado\(item0\);/.test(src), true);

// ── uma peça do conjunto vai em outro tamanho (25/12/2026, #10441) ──────────
console.log('\n📋 Troca de tamanho por pedido');
const conjGG = { title: 'Conjunto Camiseta Oversized com Mini Saia Canelada', variant_title: 'Marsala + Nude / GG', quantity: 1, fulfillable_quantity: 1 };
const enxuto = l => l.map(p => [p.modelKey, p.color, p.sizeIdx, p.qty]);
const trocado = [['camiseta-oversized', 'Marsala', 4, 1], ['mini-saia-canelada', 'Nude', 3, 1]];
ok('#10441: camiseta segue GG e a saia vai G', enxuto(parseLineItemMulti(conjGG, '#10441', [], false)), trocado);
ok('#10441 já enviado: a baixa sai da G', enxuto(parseLineItemMulti({ ...conjGG, fulfillable_quantity: 0 }, '#10441', [], true)), trocado);
ok('outro pedido do mesmo conjunto não muda', enxuto(parseLineItemMulti(conjGG, '#10442', [], false)), [['conjunto-camiseta-mini-saia', 'Marsala + Nude', 4, 1]]);
const outraDela = { title: 'Macaquinho Amplo', variant_title: 'Militar / GG', quantity: 1, fulfillable_quantity: 1 };
ok('as outras peças do #10441 não mudam', enxuto(parseLineItemMulti(outraDela, '#10441', [], false)), enxuto(parseLineItemMulti(outraDela, '#1', [], false)));

console.log(`\n${falhas === 0 ? '✅ TODOS OS TESTES PASSARAM' : '❌ ' + falhas + ' FALHA(S)'} — ${total - falhas}/${total}\n`);
process.exit(falhas === 0 ? 0 : 1);
