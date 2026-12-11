/**
 * Vale-troca de quem escolheu crédito na loja (functions/_vale.js, /api/vale-troca e as etapas
 * na lista de Devolução do main.js, 19/10/2026).
 *
 * Regras da Bárbara: sai quando a peça chega, 90 dias, valor pago, Marcelly manda no WhatsApp.
 * Trava: código estável (dois cliques = um cupom só), valor nunca passa do pago no pedido,
 * cupom preso à cliente do pedido e no formato que a API da loja aceita (`context`), mensagem
 * no tom da loja, e a linha anda chegou → gerar → enviado.
 *
 * Rodar:  node tests/vale.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as V from '../functions/_vale.js';
import { onRequestPost } from '../functions/api/vale-troca.js';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ✓ ${nome}`);
}

console.log('\n1) Código e valor');
{
  const c = V.codigoVale('#9250', 'portal-9250-abc-1');
  ok('código começa com VALE + pedido', /^VALE9250[A-Z0-9]{4}$/.test(c), true);
  ok('mesmo item, mesmo código', V.codigoVale('9250', 'portal-9250-abc-1'), c);
  ok('outro item, outro código', V.codigoVale('9250', 'portal-9250-abc-2') !== c, true);
  ok('valor pago passa', V.validarValor(135.95, '314.33').valor, 135.95);
  ok('valor acima do pedido é recusado', !!V.validarValor(400, '314.33').erro, true);
  ok('linha sem valor é recusada', !!V.validarValor(0, '314.33').erro, true);
  const agora = new Date('2026-10-19T15:00:00Z');
  ok('vale 90 dias', V.dataVale(agora).toISOString(), '2027-01-17T15:00:00.000Z');
}

console.log('\n2) Cupom na Shopify');
{
  const d = V.inputDesconto({ codigo: 'VALE9250ABCD', valor: 135.95, titulo: 'Vale troca #9250', customerId: 'gid://shopify/Customer/1', agora: new Date('2026-10-19T15:00:00Z') });
  ok('uso único', [d.usageLimit, d.appliesOncePerCustomer], [1, true]);
  ok('preso à cliente (campo context, não customerSelection)', [d.context, d.customerSelection], [{ customers: { add: ['gid://shopify/Customer/1'] } }, undefined]);
  ok('valor fixo no pedido inteiro', d.customerGets, { value: { discountAmount: { amount: '135.95', appliesOnEachItem: false } }, items: { all: true } });
  ok('sem cliente cadastrada: vale para quem tiver o código', V.inputDesconto({ codigo: 'X', valor: 1, titulo: 't' }).context, { all: 'ALL' });
}

console.log('\n3) Mensagem para a Marcelly');
{
  const m = V.mensagemVale({ nome: 'Lais Jarilho', valor: 135.95, codigo: 'VALE9250ABCD', ate: '2027-01-17T15:00:00.000Z' });
  ok('tem nome, valor, código e validade', [/^Oi Lais,/.test(m), m.includes('R$ 135,95'), m.includes('VALE9250ABCD'), m.includes('17/01/2027')], [true, true, true, true]);
  ok('avisa que é uso único', /uso único/.test(m), true);
  ok('sem travessão, sem dois-pontos, sem "amor"', [/—/.test(m), /:/.test(m), /amor/i.test(m)], [false, false, false]);
}

console.log('\n4) Endpoint (Shopify simulada)');
{
  const criados = [];
  let existente = null;
  globalThis.fetch = async (url, opts) => {
    const { query, variables } = JSON.parse(opts.body);
    if (query.includes('orders(')) return new Response(JSON.stringify({ data: { orders: { nodes: variables.q === 'name:#9250'
      ? [{ name: '#9250', email: 'l@x.com', customer: { id: 'gid://shopify/Customer/7' }, shippingAddress: { name: 'Lais Jarilho' }, currentTotalPriceSet: { shopMoney: { amount: '314.33' } } }] : [] } } }));
    if (query.includes('codeDiscountNodeByCode')) return new Response(JSON.stringify({ data: { codeDiscountNodeByCode: existente } }));
    criados.push(variables.d);
    return new Response(JSON.stringify({ data: { discountCodeBasicCreate: { codeDiscountNode: { id: 'gid://x', codeDiscount: { endsAt: variables.d.endsAt } }, userErrors: [] } } }));
  };
  const chamar = async b => { const r = await onRequestPost({ env: { SHOPIFY_STORE_DOMAIN: 'l', SHOPIFY_ADMIN_TOKEN: 't' }, request: new Request('https://x', { method: 'POST', body: JSON.stringify(b) }) }); return { s: r.status, j: await r.json() }; };
  const r1 = await chamar({ pedido: '#9250', item_id: 'e1', valor: 135.95, cliente: 'Lais Jarilho' });
  ok('cria o cupom preso à cliente do pedido', [r1.s, r1.j.ok, criados.length, criados[0]?.context?.customers?.add?.[0]], [200, true, 1, 'gid://shopify/Customer/7']);
  ok('devolve a mensagem pronta', /VALE9250/.test(r1.j.mensagem || ''), true);
  existente = { id: 'gid://x', codeDiscount: { endsAt: '2027-01-17T15:00:00Z', customerGets: { value: { amount: { amount: '135.95' } } } } };
  const r2 = await chamar({ pedido: '#9250', item_id: 'e1', valor: 135.95 });
  ok('segundo clique não cria outro', [r2.j.ja_existia, criados.length, r2.j.codigo], [true, 1, r1.j.codigo]);
  existente = null;
  const r3 = await chamar({ pedido: '#9250', item_id: 'e2', valor: 999 });
  ok('valor acima do pago é recusado', [r3.s, criados.length], [422, 1]);
  const r4 = await chamar({ pedido: '#1', item_id: 'e3', valor: 10 });
  ok('pedido inexistente', r4.s, 404);
}

console.log('\n5) Etapas na lista de Devolução (main.js)');
{
  const main = readFileSync(join(raiz, 'main.js'), 'utf8');
  const a = main.indexOf('function valeEhCredito'), b = main.indexOf('function valeAlterar');
  const { valeEhCredito, valeEtapa, valeAcaoHtml } = new Function(`${main.slice(a, b)}; return { valeEhCredito, valeEtapa, valeAcaoHtml };`)();
  ok('crédito do portal', valeEhCredito({ forma: 'credito' }), true);
  ok('crédito digitado à mão', valeEhCredito({ motivo: 'Crédito na loja · Ficou grande' }), true);
  ok('dinheiro de volta não tem vale', [valeEhCredito({ forma: 'devolucao', motivo: 'Dinheiro de volta · x' }), valeAcaoHtml({ id: 'x', forma: 'devolucao' })], [false, '']);
  ok('anda chegou → gerado → enviado', [valeEtapa({}), valeEtapa({ chegou_em: 'x' }), valeEtapa({ chegou_em: 'x', vale_codigo: 'V' }), valeEtapa({ vale_codigo: 'V', vale_enviado_em: 'y' })], ['esperando', 'chegou', 'gerado', 'enviado']);
  ok('antes de chegar só aparece "chegou"', [/valeChegou/.test(valeAcaoHtml({ id: 'a', forma: 'credito' })), /valeGerar/.test(valeAcaoHtml({ id: 'a', forma: 'credito' }))], [true, false]);
  ok('depois de gerado: copiar e marcar enviado', [/valeCopiar/.test(valeAcaoHtml({ id: 'a', forma: 'credito', vale_codigo: 'V' })), /valeEnviado/.test(valeAcaoHtml({ id: 'a', forma: 'credito', vale_codigo: 'V' }))], [true, true]);
}

console.log('\n6) Crédito na loja como saldo (22/10/2026)');
{
  const C = await import('../functions/_credito.js');
  ok('mesmo item, mesma tag', C.tagCredito('est1') === C.tagCredito('est1') && C.tagCredito('est1') !== C.tagCredito('est2'), true);
  const m = C.mensagemCredito({ nome: 'Karina Lam', pedido: '#9185', valor: 179.55, ate: '2027-01-20T18:00:00Z' });
  ok('mensagem com nome, valor e validade', [/^Oi Karina,/.test(m), m.includes('R$ 179,55'), m.includes('20/01/2027')], [true, true, true]);
  ok('fala de saldo, não de cupom', [/saldo/.test(m), /cupom/i.test(m), /mais de uma compra/.test(m)], [true, false, true]);
  ok('explica como entrar na conta', [/ícone de pessoa/.test(m), /código que chega no seu e-mail/.test(m)], [true, true]);
  ok('sem travessão, sem dois-pontos', [/—/.test(m), /:/.test(m)], [false, false]);
  ok('nome do cadastro novo', C.nomeCadastro('Karina Lam Souza'), { firstName: 'Karina', lastName: 'Lam Souza' });
  const { resumoUso } = await import('../functions/api/credito-uso.js');
  ok('uso do crédito: soma o que entrou, o que ela gastou e o que venceu (11/11)', resumoUso([{ balance: { amount: '30.00' }, transactions: { nodes: [
    { __typename: 'StoreCreditAccountCreditTransaction', amount: { amount: '151.20' }, createdAt: '2026-11-01' },
    { __typename: 'StoreCreditAccountDebitTransaction', amount: { amount: '-121.20' }, createdAt: '2026-11-05' }] } }]),
    { saldo: 30, creditado: 151.2, usado: 121.2, expirado: 0, ultimo_uso: '2026-11-05' });
  ok('campos do modelo do crédito (11/11)', C.camposModeloCredito({ nome: 'Bianca Miranda', pedido: '#9065', valor: 151.2, ate: '2027-02-09T17:06:07Z' }), ['Bianca', '#9065', '151,20', '09/02/2027']);

  // 11/12/2026: Evelin #9265, crédito da calça lançado depois do estorno que já a incluía
  const linhas = [{ title: 'Calça Pantalona', variantTitle: 'Preto / M', quantity: 1 }, { title: 'Vestido Amplo', variantTitle: 'Preto / M', quantity: 2 }];
  const est = (valor, ...ls) => ({ createdAt: '2026-11-27T17:10:37Z', totalRefundedSet: { shopMoney: { amount: valor } }, refundLineItems: { nodes: ls.map(([title, variantTitle, quantity]) => ({ quantity, lineItem: { title, variantTitle } })) } });
  const calca = '1× Calça Pantalona (Preto / M) — pedido #9265';
  ok('peça já estornada é barrada', C.estornoDaPeca(calca, linhas, [est('498.35', ['Calça Pantalona', 'Preto / M', 1])]), { valor: 498.35, em: '2026-11-27T17:10:37Z' });
  ok('estorno de outra peça, de R$ 0 ou nenhum não barra', [C.estornoDaPeca(calca, linhas, [est('172.50', ['Vestido Amplo', 'Preto / M', 1])]), C.estornoDaPeca(calca, linhas, [est('0.0', ['Calça Pantalona', 'Preto / M', 1])]), C.estornoDaPeca(calca, linhas, []), C.estornoDaPeca(undefined, linhas, undefined)], [null, null, null, null]);
  ok('comprou duas e só uma foi estornada: a outra pode virar crédito', C.estornoDaPeca('1× Vestido Amplo (Preto / M) — pedido #9265', linhas, [est('172.50', ['Vestido Amplo', 'Preto / M', 1])]), null);
  ok('o aviso diz valor e data do estorno', [/R\$ 498,35/, /27\/11\/2026/, /duas vezes/].map(r => r.test(C.erroJaEstornada({ valor: 498.35, em: '2026-11-27T17:10:37Z' }))), [true, true, true]);

  const chamadas = [];
  let tags = [], cliente = null;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('graphql.json')) {
      const { query, variables } = JSON.parse(opts.body);
      if (query.includes('orders(')) return new Response(JSON.stringify({ data: { orders: { nodes: [{ id: 'gid://shopify/Order/1', name: '#9185', email: 'k@x.com', phone: null, tags, customer: cliente, shippingAddress: { name: 'Karina Lam', phone: '+55 11 99653-8230' }, currentTotalPriceSet: { shopMoney: { amount: '179.55' } } }] } } }));
      if (query.includes('customers(')) return new Response(JSON.stringify({ data: { customers: { nodes: [] } } }));
      if (query.includes('customerCreate')) return new Response(JSON.stringify({ data: { customerCreate: { customer: { id: 'gid://shopify/Customer/novo' }, userErrors: [] } } }));
      if (query.includes('storeCreditAccountCredit')) {
        chamadas.push('CREDITO ' + variables.id + ' ' + variables.c.creditAmount.amount + ' ' + variables.c.notify);
        return new Response(JSON.stringify({ data: { storeCreditAccountCredit: { storeCreditAccountTransaction: { amount: { amount: variables.c.creditAmount.amount }, account: { id: 'a', balance: { amount: variables.c.creditAmount.amount } } }, userErrors: [] } } }));
      }
      if (query.includes('tagsAdd')) { tags = [...tags, ...variables.tags]; return new Response(JSON.stringify({ data: { tagsAdd: { userErrors: [] } } })); }
    }
    if (u.includes('wati_ia_mensagens') && (opts.method || 'GET') === 'GET') return new Response(JSON.stringify([]));
    return new Response('{}');
  };
  const env = { SHOPIFY_STORE_DOMAIN: 'l', SHOPIFY_ADMIN_TOKEN: 't', SUPABASE_SERVICE_ROLE_KEY: 's', META_ACCESS_TOKEN: 'm' };
  const chamar = async b => { const r = await onRequestPost({ env, request: new Request('https://x', { method: 'POST', body: JSON.stringify(b) }) }); return { s: r.status, j: await r.json() }; };
  const r1 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'est9185', valor: 179.55, cliente: 'Karina Lam' });
  ok('visitante: cria o cadastro e lança o saldo com aviso por e-mail', [r1.s, r1.j.ok, r1.j.cadastro_criado, chamadas.includes('CREDITO gid://shopify/Customer/novo 179.55 true')], [200, true, true, true]);
  ok('fora das 24 h: WhatsApp não sai e a mensagem volta pra Marcelly', [r1.j.whatsapp && r1.j.whatsapp.enviado, r1.j.whatsapp && r1.j.whatsapp.motivo, /R\$ 179,55/.test(r1.j.mensagem || '')], [false, 'fora_da_janela', true]);
  const antes = chamadas.length;
  const r2 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'est9185', valor: 179.55 });
  ok('segundo clique não lança de novo (tag no pedido)', [r2.j.ja_existia, chamadas.length], [true, antes]);
  tags = []; cliente = { id: 'gid://shopify/Customer/7' };
  const r3 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'outro', valor: 999 });
  ok('valor acima do pago é recusado', r3.s, 422);
  const r4 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'outro', valor: 179.55 });
  ok('com cadastro: credita no cadastro do pedido', [r4.j.cadastro_criado, chamadas.includes('CREDITO gid://shopify/Customer/7 179.55 true')], [false, true]);
  const tagsAntes = tags; tags = [];
  const r7 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'p1', valor: 120, itens: [{ item_id: 'p1', valor: 60.5, pecas: 'Saia P' }, { item_id: 'p2', valor: 59.5, pecas: 'Blusa P' }] });
  ok('duas peças da mesma solicitação: um crédito só com a soma (11/11)', [r7.j.ok, r7.j.valor, chamadas.filter(c => c === 'CREDITO gid://shopify/Customer/7 120 true').length, tags.length], [true, 120, 1, 2]);
  const r8 = await chamar({ acao: 'credito', pedido: '#9185', item_id: 'p1', valor: 120, itens: [{ item_id: 'p1', valor: 60.5 }, { item_id: 'p2', valor: 59.5 }] });
  ok('clicar de novo no card agrupado não lança outra vez', r8.j.ja_existia, true);
  tags = [...tagsAntes, ...tags];
  const nCred = chamadas.filter(c => c.startsWith('CREDITO')).length;
  const r5 = await chamar({ acao: 'credito_aviso', pedido: '#9185', item_id: 'outro', valor: 179.55, ate: '2027-01-20T18:00:00Z', cliente: 'Karina Lam' });
  ok('credito_aviso: só o aviso, sem lançar de novo', [r5.s, r5.j.ok, chamadas.filter(c => c.startsWith('CREDITO')).length], [200, true, nCred]);
  const r6 = await chamar({ acao: 'credito_aviso', pedido: '#9185', item_id: 'nunca-lancado', valor: 179.55, ate: '2027-01-20T18:00:00Z' });
  ok('credito_aviso de crédito que não existe é recusado', r6.s, 409);
}
{
  const main = readFileSync(join(raiz, 'main.js'), 'utf8');
  const a = main.indexOf('function valeEhCredito'), b = main.indexOf('function valeAlterar');
  const { valeEtapa, valeAcaoHtml } = new Function(`${main.slice(a, b)}; return { valeEtapa, valeAcaoHtml };`)();
  ok('peça chegou: botão conferido e lançar crédito', [/valeCredito/.test(valeAcaoHtml({ id: 'a', forma: 'credito', chegou_em: 'x' })), /valeGerar/.test(valeAcaoHtml({ id: 'a', forma: 'credito', chegou_em: 'x' }))], [true, false]);
  ok('crédito lançado com WhatsApp pendente: copiar a mensagem', valeEtapa({ chegou_em: 'x', credito_lancado_em: 'y', credito_msg: 'm' }), 'gerado');
  ok('crédito lançado e avisado: concluída', valeEtapa({ chegou_em: 'x', credito_lancado_em: 'y', vale_enviado_em: 'y' }), 'enviado');
}

console.log(falhas ? `\n✗ ${falhas} de ${total} falharam` : `\n✓ TODOS OS TESTES PASSARAM — ${total}/${total}`);
if (falhas) process.exit(1);
