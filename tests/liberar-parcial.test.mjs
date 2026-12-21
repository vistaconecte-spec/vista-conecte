/**
 * Liberação PARCIAL do pedido (tag liberar-parcial, 21/12/2026).
 *
 * POR QUE ISTO EXISTE: a Bárbara decidiu que a Vi resolve sozinha o prazo vencido com parte do pedido pronta. A
 * cliente aceita receber em duas remessas, a Vi põe a tag e o painel manda para PRONTOS só a parte pronta. O que
 * não pode acontecer: a etiqueta pesar o pedido inteiro, a cópia mandar embalar peça que não está pronta, e
 * sobretudo o processamento na Shopify dar o pedido INTEIRO como enviado (as peças que faltam sumiriam da
 * produção e a cliente nunca receberia o resto).
 *
 * Rodar:  node tests/liberar-parcial.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(raiz, 'main.js'), 'utf8');
const imp = p => import(pathToFileURL(join(raiz, ...p.split('/'))).href);
const lib = await imp('functions/_liberacao-parcial.js');
const proc = await imp('functions/api/shopify-processar.js');
const etq = await imp('functions/api/etiquetas-dados.js');
const prev = await imp('functions/api/previsao-pedido.js');

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) falhas++;
  console.log(`${bateu ? '  ✓' : '  ✗'} ${nome}${bateu ? '' : `\n      esperado ${JSON.stringify(esperado)}\n      veio     ${JSON.stringify(real)}`}`);
}

console.log('1) Alocação no painel (parteLiberavel)');
const i1 = main.indexOf('function parteLiberavel'), f1 = main.indexOf('function renderProntosParaEnvio');
ok('funções da liberação existem antes do render', i1 > 0 && f1 > i1, true);
const { parteLiberavel, linhasDoPedido } = new Function(main.slice(i1, f1) + '\nreturn { parteLiberavel, linhasDoPedido };')();
// mundo de mentira: conjunto = duas peças; o resto é a própria peça
const CONJ = { 'conjunto-peace': ['calca-peace', 'cropped-peace'] };
const reqsDoItem = it => (CONJ[it.modelKey] || [it.modelKey]).map(key => ({ key, cor: it.cor, tam: it.tam, qtd: it.qtd }));
const arara = est => (key, cor, tam) => est[key + '|' + cor + '|' + tam] || 0;
const it = (modelKey, linha, qtd = 1, extra = {}) => ({ modelKey, cor: 'Preto', tam: 2, qtd, linha, ...extra });
{
  const r = parteLiberavel([it('macacao-amplo', '11111'), it('vestido-amplo', '22222')], reqsDoItem, arara({ 'macacao-amplo|Preto|2': 1 }));
  ok('sai só a linha pronta', r.itens.map(x => x.modelKey), ['macacao-amplo']);
  ok('o resto fica', r.resto.map(x => x.modelKey), ['vestido-amplo']);
  ok('linhas da remessa', r.linhas, { 11111: 1 });
  ok('reqs para dar baixa na arara', r.reqs, [{ key: 'macacao-amplo', cor: 'Preto', tam: 2, qtd: 1 }]);
}
ok('nada pronto → null (o pedido segue parado como antes)',
  parteLiberavel([it('macacao-amplo', '11111')], reqsDoItem, arara({})), null);
ok('conjunto só sai com as duas peças',
  parteLiberavel([it('conjunto-peace', '33333')], reqsDoItem, arara({ 'calca-peace|Preto|2': 1 })), null);
ok('conjunto com as duas peças sai',
  parteLiberavel([it('conjunto-peace', '33333'), it('vestido-amplo', '22222')], reqsDoItem, arara({ 'calca-peace|Preto|2': 1, 'cropped-peace|Preto|2': 1 })).linhas, { 33333: 1 });
{
  const r = parteLiberavel([it('macacao-amplo', '11111', 3)], reqsDoItem, arara({ 'macacao-amplo|Preto|2': 2 }));
  ok('linha com 3, 2 prontas: saem 2, fica 1', [r.itens[0].qtd, r.resto[0].qtd, r.linhas['11111']], [2, 1, 2]);
}
{
  // duas linhas pedindo a MESMA peça, só 1 na arara: não pode prometer a peça duas vezes
  const r = parteLiberavel([it('macacao-amplo', '11111'), it('macacao-amplo', '44444')], reqsDoItem, arara({ 'macacao-amplo|Preto|2': 1 }));
  ok('a mesma peça não vai para duas linhas', r.linhas, { 11111: 1 });
}
ok('item sem linha da Shopify não sai sozinho',
  parteLiberavel([it('macacao-amplo', null), it('vestido-amplo', '22222')], reqsDoItem, arara({ 'macacao-amplo|Preto|2': 1 })), null);
{
  // item manual: uma linha da Shopify rende duas peças; ou sai a linha inteira, ou nada
  const manual = [it('macacao-amplo', '55555', 1, { tam: 1 }), it('macacao-amplo', '55555', 1, { tam: 2 })];
  ok('linha manual com uma peça só pronta não sai', parteLiberavel(manual, reqsDoItem, arara({ 'macacao-amplo|Preto|2': 1 })), null);
  ok('linha manual inteira pronta sai', parteLiberavel(manual, reqsDoItem, arara({ 'macacao-amplo|Preto|2': 1, 'macacao-amplo|Preto|1': 1 })).linhas, { 55555: 2 });
}
ok('linhasDoPedido soma por linha', linhasDoPedido([it('a', '1', 2), it('b', '2'), it('c', null)]), { 1: 2, 2: 1 });

console.log('\n2) O render usa a parte e o resto continua parado');
{
  const ini = main.indexOf('function renderProntosParaEnvio'), corpo = main.slice(ini, main.indexOf('window._prontosEnvio = prontos', ini));
  ok('só com a tag e sem troca aguardando', /ped\.liberar_parcial && !ped\.aguarda_troca \? parteLiberavel/.test(corpo), true);
  ok('dá baixa só na parte', /parte\.reqs\.forEach\(r => estDec/.test(corpo), true);
  ok('o resto vai para PEDIDOS PARADOS com as faltas', /pendentes\.push\(\{ \.\.\.ped, itens: parte\.resto, faltas/.test(corpo), true);
  ok('pronto leva as linhas da parte', /liberado_parcial: true,\s*linhas:\s*parte\.linhas/.test(corpo), true);
  ok('pedido com a tag inteiro pronto também leva as linhas', /ped\.liberar_parcial \? \{ linhas: linhasDoPedido\(ped\.itens\) \}/.test(corpo), true);
}

console.log('\n3) Janela de etiquetas e cópia');
{
  const i = main.indexOf('const ETQ_SACOS'), f = main.indexOf('async function etqLerResultado');
  const ctx = new Function(main.slice(i, f) + '\nreturn { etqPendentes, etqParciais };')();
  const agora = Date.parse('2026-12-22T12:00:00Z');
  const res = { feitos: { '#1': { em: '2026-12-18T12:00:00Z' }, '#2': { em: '2026-12-18T12:00:00Z' }, '#3': { em: '2026-12-18T12:00:00Z' } } };
  const prontos = [{ numero: '#1' }, { numero: '#2', parcial: true }, { numero: '#3', parcial: true }];
  ok('2ª remessa volta para a janela depois que a 1ª saiu; sem remessa nova, não',
    ctx.etqPendentes(prontos, res, agora, { '#2': '2026-12-19T10:00:00Z', '#3': '2026-12-17T10:00:00Z' }).map(p => p.numero), ['#2']);
  ok('parcial sem saber quando saiu volta (o robô confere)', ctx.etqPendentes([{ numero: '#2', parcial: true }], res, agora, {}).map(p => p.numero), ['#2']);
  ok('etqParciais só dos pedidos com linhas', ctx.etqParciais([{ numero: '#10', linhas: { 111: 1 } }, { numero: '#11' }, { numero: '#12', linhas: { 222: 2 } }], ['#10', '#11']), { 10: { 111: 1 } });

  const i2 = main.indexOf('const LIBERACAO_PARCIAL_ID'), f2 = main.indexOf('async function liberacaoParcialGravar');
  const { liberacaoParcialMesclar } = new Function(main.slice(i2, f2) + '\nreturn { liberacaoParcialMesclar };')();
  const agoraD = new Date('2026-12-22T12:00:00Z');
  const m = liberacaoParcialMesclar({ itens: { '#9000': { linhas: { 1: 1 }, em: '2026-10-01T00:00:00Z' }, '#9500': { linhas: { 2: 1 }, em: '2026-12-20T00:00:00Z' } } }, { 10000: { 3: 1 } }, 'L1', agoraD);
  ok('grava a nova, mantém a recente e poda a de 45+ dias', Object.keys(m.itens).sort(), ['#10000', '#9500']);
  ok('a nova leva lote e data', [m.itens['#10000'].lote, m.itens['#10000'].em], ['L1', '2026-12-22T12:00:00.000Z']);

  ok('etqGerar grava a liberação ANTES do lote', main.indexOf('await liberacaoParcialGravar(parc, lote, agora)') > 0
    && main.indexOf('await liberacaoParcialGravar(parc, lote, agora)') < main.indexOf("await salvarNuvemREST('etiquetas-pedido'"), true);
  ok('falha ao gravar a liberação não manda o lote', /catch \(e\) \{ alert\('Não consegui gravar as peças da remessa parcial[^}]*return; \}/.test(main), true);
  ok('a janela e a cópia pedem os dados com as linhas', /'&parciais=' \+ encodeURIComponent\(JSON\.stringify\(parc\)\)/.test(main), true);
  ok('a cópia imprime só a parte pronta', /if \(p\.liberado_parcial\) detalhe\[p\.numero\] = \{ \.\.\.\(detalhe\[p\.numero\] \|\| \{\}\), itens: p\.itens/.test(main), true);
}

console.log('\n4) Linhas da liberação (servidor)');
ok('limpa ids e quantidades', lib.limparLinhas({ 'gid://shopify/LineItem/123456': 2, abc: 1, 999999: 0, 7777777: '1' }), { 123456: 2, 7777777: 1 });
ok('parâmetro do painel', lib.lerParciaisParam('{"#9266":{"123456":1},"x":{}}'), { 9266: { 123456: 1 } });
ok('parâmetro estragado = nada', lib.lerParciaisParam('{nao'), {});
ok('linhas gravadas do pedido', lib.linhasGravadas({ itens: { '#9266': { linhas: { 123456: 1 } } } }, '9266'), { 123456: 1 });
ok('tag lida de lista ou texto', [lib.temTagParcial(['a', 'liberar-parcial']), lib.temTagParcial('a, liberar-parcial'), lib.temTagParcial(['liberar-parcial-x'])], [true, true, false]);

console.log('\n5) Processar na Shopify só a parte');
const fo = (id, linhas, status = 'OPEN') => ({ node: { id, status, lineItems: { edges: linhas.map(([foli, li, q]) => ({ node: { id: foli, remainingQuantity: q, lineItem: { id: 'gid://shopify/LineItem/' + li } } })) } } });
const pedido = (extra = {}) => ({
  id: 'gid://shopify/Order/1', name: '#10500', cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', tags: ['liberar-parcial'],
  shippingAddress: { name: 'Maria da Silva', city: 'Recife' }, fulfillments: [],
  fulfillmentOrders: { edges: [fo('gid://FO/1', [['gid://FOLI/1', 111111, 1], ['gid://FOLI/2', 222222, 2]])] }, ...extra,
});
const et = { codigo: 'VSCNT0123456', nome: 'MARIA SILVA', cidade: 'Recife' };
ok('com a tag e sem linhas gravadas NÃO processa', (r => [r.acao, /liberação parcial/.test(r.motivo)])(proc.avaliar(pedido(), et, null)), ['pular', true]);
{
  const r = proc.avaliar(pedido(), et, { 222222: 1 });
  ok('com as linhas: só a linha liberada, na quantidade liberada', [r.acao, r.itens, r.parte], ['processar', 1, [{ fulfillmentOrderId: 'gid://FO/1', fulfillmentOrderLineItems: [{ id: 'gid://FOLI/2', quantity: 1 }] }]]);
}
ok('nunca passa do que falta enviar', proc.avaliar(pedido(), et, { 111111: 5 }).itens, 1);
ok('linha liberada já enviada → pular', proc.avaliar(pedido(), et, { 333333: 1 }).acao, 'pular');
ok('fulfillment order em espera não entra', proc.avaliar(pedido({ fulfillmentOrders: { edges: [fo('gid://FO/9', [['gid://FOLI/9', 111111, 1]], 'ON_HOLD')] } }), et, { 111111: 1 }).acao, 'pular');
ok('sem a tag continua tudo como antes', (r => [r.acao, r.itens, !!r.parte])(proc.avaliar(pedido({ tags: [] }), et, null)), ['processar', 3, false]);
{
  const fonte = readFileSync(join(raiz, 'functions', 'api', 'shopify-processar.js'), 'utf8');
  ok('manda a parte no fulfillmentCreateV2', /lineItemsByFulfillmentOrder: r\.parte \|\| r\.abertos/.test(fonte), true);
  ok('tira a tag depois de enviar a parte', /if \(r\.parte\)[\s\S]{0,200}tagsRemove/.test(fonte), true);
  ok('pergunta o id da linha do pedido', /lineItems\(first: 50\) \{ edges \{ node \{ id remainingQuantity lineItem \{ id \} \} \} \}/.test(fonte), true);
}

console.log('\n6) Etiqueta: peso, peças e declaração só da parte');
{
  const linha = (id, nome, qtd, g, preco) => ({ node: { id: 'gid://shopify/LineItem/' + id, name: nome, quantity: qtd, currentQuantity: qtd, unfulfilledQuantity: qtd,
    variant: { inventoryItem: { measurement: { weight: { value: g, unit: 'GRAMS' } } } },
    discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: String(preco) } }, originalUnitPriceSet: { shopMoney: { amount: String(preco) } } } });
  const o = (tags) => ({ name: '#10500', tags, shippingAddress: {}, shippingLine: {}, totalWeight: 1950,
    lineItems: { edges: [linha(111111, 'Macacão Amplo - Preto / M', 1, 650, 199), linha(222222, 'Conjunto Peace - Preto / M', 2, 650, 259)] } });
  const p = etq.normalizar(o(['liberar-parcial']), { 111111: 1 });
  ok('só a linha liberada', [p.pecas, p.peso_g, p.saco, p.itens.map(x => x.nome), p.liberado_parcial], [1, 650, 'P', ['Macacão Amplo - Preto / M'], true]);
  const sem = etq.normalizar(o([]), { 111111: 1 });
  ok('linhas sem a tag são ignoradas (pedido inteiro)', [sem.pecas, sem.peso_g, sem.liberado_parcial], [3, 1950, undefined]);
  const fonte = readFileSync(join(raiz, 'functions', 'api', 'etiquetas-dados.js'), 'utf8');
  ok('robô sem ?parciais lê a liberação gravada', /parciais\[n\] \|\| linhasGravadas\(gravadas, n\)/.test(fonte), true);
  ok('pede o id da linha', /lineItems\(first: 30\) \{ edges \{ node \{ id name quantity/.test(fonte), true);
}

console.log('\n7) Previsão para a Vi');
{
  const pend = [{ peca: 'Macacão', cor: 'Preto', tamanho: 'M', situacao: 'pronta' }, { peca: 'Vestido', cor: 'Preto', tamanho: 'M', situacao: 'em_producao', libera_em: '2026-12-28' }];
  const r = prev.resumoPrevisao(pend, true);
  ok('com a tag: parte pronta e o que segue', [r.liberar_parcial, r.parte_pronta.length, r.segue_depois[0].libera_em, r.libera_pedido_em], [true, 1, '2026-12-28', '2026-12-28']);
  ok('sem a tag: igual a antes', Object.keys(prev.resumoPrevisao(pend, false)), ['pendentes', 'libera_pedido_em']);
}

console.log('\n8) Leitura dos pedidos');
{
  const fonte = readFileSync(join(raiz, 'functions', 'api', 'shopify-orders.js'), 'utf8');
  ok('cada item leva a linha da Shopify', /itensPedido\.push\(\{ modelKey, cor: color, tam: sizeIdx, qtd: qty, linha:/.test(fonte), true);
  ok('pedido diz se tem a tag', /liberar_parcial: String\(order\.tags \|\| ''\)\.split\(','\)\.map\(t => t\.trim\(\)\)\.includes\('liberar-parcial'\)/.test(fonte), true);
}

console.log(`\n${total - falhas}/${total} ok${falhas ? `, ${falhas} falha(s)` : ''}`);
process.exit(falhas ? 1 : 0);
