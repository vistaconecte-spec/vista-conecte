/**
 * Estorno marcado na Shopify x dinheiro devolvido no Mercado Pago (functions/_estorno-marcado.js).
 *
 * POR QUE ISTO EXISTE: a Evelin #9265 ficou de 27/11 a 11/12/2026 sem os R$ 498,35 porque o pedido foi pago
 * por link e o estorno na Shopify só anota. Aviso que erra para menos deixa cliente sem dinheiro; aviso que
 * erra para mais faz a Bárbara devolver duas vezes.
 *
 * Rodar:  node tests/estorno-marcado.test.mjs
 */
import { readFileSync } from 'node:fs';
const { estornoManual, acharPagamento, pendencia, janelas, TAG_CONFERIDO } = await import('../functions/_estorno-marcado.js');
let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  if (JSON.stringify(real) === JSON.stringify(esperado)) return console.log(`  ✓ ${nome}`);
  falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`);
}
const tx = (kind, gateway, amount, status = 'SUCCESS', createdAt = '2026-11-27T17:10:36Z') => ({ kind, gateway, status, createdAt, amountSet: { shopMoney: { amount } } });
const pedido = (extra = {}) => ({ id: 'gid://shopify/Order/18935', name: '#9265', email: 'Eve@x.com', tags: [], createdAt: '2026-10-07T20:02:03Z', shippingAddress: { name: 'Evelin Braga' }, totalPriceSet: { shopMoney: { amount: '825.1' } }, transactions: [tx('SALE', 'manual', '825.1'), tx('REFUND', 'manual', '498.35')], ...extra });
const pag = (extra = {}) => ({ id: 181, status: 'approved', transaction_amount: 825.1, transaction_amount_refunded: 0, payer: { email: 'eve@x.com' }, ...extra });

console.log('1) O que conta como estorno só marcado');
ok('manual e feito', estornoManual(pedido()), { valor: 498.35, em: '2026-11-27T17:10:36Z' });
ok('pelo gateway, falhado ou de R$ 0 não conta', [tx('REFUND', 'MP Cartões', '50'), tx('REFUND', 'manual', '50', 'FAILURE'), tx('REFUND', 'manual', '0.0')].map(t => estornoManual(pedido({ transactions: [t] }))), [null, null, null]);
ok('dois estornos somam', estornoManual(pedido({ transactions: [tx('REFUND', 'manual', '100.10'), tx('REFUND', 'manual', '50.20', 'SUCCESS', '2026-12-01T10:00:00Z')] })), { valor: 150.3, em: '2026-12-01T10:00:00Z' });

console.log('2) Achar o pagamento certo');
ok('mesmo valor e e-mail ganham de outro com o mesmo valor', acharPagamento(pedido(), [pag({ id: 1, payer: { email: 'outra@x.com' } }), pag({ id: 2 })]).id, 2);
ok('e-mail diferente, mas o único com esse valor', acharPagamento(pedido(), [pag({ id: 3, payer: {} })]).id, 3);
ok('dois com o mesmo valor e nenhum e-mail: não chuta', acharPagamento(pedido(), [pag({ id: 1, payer: {} }), pag({ id: 2, payer: {} })]), null);
ok('referência do pedido vale mais que tudo', acharPagamento(pedido(), [pag({ id: 1 }), pag({ id: 9, external_reference: '18935', transaction_amount: 800 })]).id, 9);
ok('recusado e pendente não servem', acharPagamento(pedido(), [pag({ status: 'rejected' }), pag({ status: 'pending' })]), null);

console.log('3) Quanto falta');
const p = pendencia(pedido(), pag());
ok('nada devolvido: falta tudo', [p.tipo, p.falta, p.devolvido, p.pagamento, p.cliente], ['falta_devolver', 498.35, 0, '181', 'Evelin Braga']);
ok('devolvido certo: sem aviso', pendencia(pedido(), pag({ transaction_amount_refunded: 498.35 })), null);
ok('devolvido em parte: falta a diferença', pendencia(pedido(), pag({ transaction_amount_refunded: 400 })).falta, 98.35);
ok('contestação perdida já devolveu', pendencia(pedido(), pag({ status: 'charged_back' })), null);
ok('pagamento não achado pede conferência, não afirma que falta', pendencia(pedido(), null).tipo, 'sem_pagamento');
ok('marcado como devolvido por fora sai', pendencia(pedido({ tags: [TAG_CONFERIDO] }), pag()), null);
ok('janela começa colada no pedido', janelas('2026-10-07T20:02:03Z')[0], ['2026-10-06T20:02:03.000Z', '2026-10-08T20:02:03.000Z']);

console.log('4) O aviso no painel');
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const i = main.indexOf('function estMarcadosHtml'), f = main.indexOf('function estMarcadosRender');
const html = new Function(main.slice(i, f) + '; return estMarcadosHtml;')();
const h = html({ pendencias: [p], erros: [] });
ok('mostra cliente, pedido, valor e o atalho', ['Evelin Braga', '#9265', 'R$ 498,35', '27/11/2026', 'activities?q=181'].map(t => h.includes(t)), [true, true, true, true, true]);
ok('sem pendência não aparece nada', html({ pendencias: [], erros: [] }), '');
ok('leitura que falhou aparece escrita', [/Não consegui conferir/.test(html({ erro: 'x' })), /#1/.test(html({ pendencias: [], erros: [{ pedido: '#1' }] }))], [true, true]);
ok('nome com código não vira código na tela', html({ pendencias: [{ ...p, cliente: '<img src=x>' }] }).includes('<img'), false);

console.log(falhas ? `\n✗ ${falhas} de ${total} falharam` : `\n✓ ${total}/${total}`);
if (falhas) process.exit(1);
