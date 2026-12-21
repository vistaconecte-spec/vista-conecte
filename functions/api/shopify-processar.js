/**
 * Cloudflare Pages Function: /api/shopify-processar
 *
 * Processa (fulfillment) um pedido na Shopify com o código de rastreio da etiqueta da Frenet.
 * Pedido da Bárbara em 26/10/2026: a Manu processava cada pedido à mão na Shopify e digitava o
 * código (às vezes com o link errado, "rastreio.frenet.com.br/" sem o código). Agora o robô de
 * etiquetas vê a etiqueta paga na Frenet e chama esta rota. Com o envio registrado COM código,
 * a Shopify manda o e-mail de envio e o Wati dispara sozinho o pedido_despachado_vi.
 *
 * Decisões dela (26/10/2026): processa logo depois de pagar (não espera a postagem) e só
 * etiqueta ligada ao pedido com certeza (feita pelo robô, ou importada da Shopify pela Frenet);
 * etiqueta feita à mão no simulador da Frenet fica de fora.
 *
 *   POST { numero, codigo, url, transportadora, nome, cidade, confirmar }
 *   → { numero, acao: 'processar' | 'processado' | 'ja_processado' | 'pular', motivo, itens }
 *
 * Sem confirmar:true só diz o que faria. Nome e cidade da etiqueta têm que bater com o endereço
 * de entrega do pedido: é a segunda trava contra código no pedido errado.
 */
import { enderecoPendente } from './etiquetas-dados.js';
import { temTagParcial, lerLiberacao, linhasGravadas, itensDaParte, TAG_LIBERAR_PARCIAL } from '../_liberacao-parcial.js';
const API_VERSION = '2024-04';
const H = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const normCod = s => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

/** Nome da etiqueta e da entrega batem se o primeiro nome e o último sobrenome são iguais. Pura (testes). */
export function mesmaPessoa(a, b) {
  const x = norm(a).split(' '), y = norm(b).split(' ');
  if (!x[0] || !y[0]) return false;
  return x[0] === y[0] && x[x.length - 1] === y[y.length - 1];
}

/** O que fazer com este pedido. `linhas` = parte liberada do pedido com a tag liberar-parcial. Pura (testes). */
export function avaliar(o, et, linhas = null) {
  if (!o) return { acao: 'pular', motivo: 'pedido não encontrado na Shopify' };
  const cod = normCod(et.codigo);
  if (!/^[A-Z0-9]{8,13}$/.test(cod)) return { acao: 'pular', motivo: 'código de rastreio estranho: ' + et.codigo };
  // 08/12/2026 (#9688): envio cancelado não conta; a etiqueta guardada de um envio desfeito volta a ser usada
  const jaTem = (o.fulfillments || []).filter(f => f.status !== 'CANCELLED').flatMap(f => f.trackingInfo || []).map(t => normCod(t.number));
  if (jaTem.includes(cod)) return { acao: 'ja_processado', motivo: 'já está na Shopify com este código' };
  if (o.cancelledAt) return { acao: 'pular', motivo: 'pedido cancelado' };
  if (!['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus)) return { acao: 'pular', motivo: 'pagamento ' + o.displayFinancialStatus };
  if ((o.tags || []).includes('troca-aguardando')) return { acao: 'pular', motivo: 'troca esperando a peça antiga' };
  if (enderecoPendente(o.tags, o.shippingAddress)) return { acao: 'pular', motivo: 'endereço a corrigir: a cliente avisou que está errado' };
  if (o.displayFulfillmentStatus === 'FULFILLED') return { acao: 'pular', motivo: 'já processado com outro código (' + (jaTem.join(', ') || 'sem código') + ')' };
  const a = o.shippingAddress || {};
  const nomeEntrega = a.name || [a.firstName, a.lastName].filter(Boolean).join(' ');
  // Nome completo idêntico dispensa a cidade: no 1º lote (26/10/2026) a Frenet pôs a cidade do CEP e a cliente
  // tinha escrito o distrito (Trancoso, Amarantina) ou "Sai Paulo", e 3 pedidos certos ficaram para trás.
  const cidadeOk = norm(et.cidade) === norm(a.city) || norm(et.nome) === norm(nomeEntrega);
  if (!mesmaPessoa(et.nome, nomeEntrega) || !cidadeOk)
    return { acao: 'pular', motivo: `etiqueta (${et.nome}, ${et.cidade}) não bate com a entrega (${nomeEntrega}, ${a.city})` };
  const abertos = ((o.fulfillmentOrders && o.fulfillmentOrders.edges) || []).map(e => e.node)
    .filter(f => ['OPEN', 'IN_PROGRESS'].includes(f.status));
  // Liberação parcial (21/12/2026): com a tag, só as linhas que o painel gravou ao gerar a etiqueta. Sem elas, NÃO
  // processa: o envio de tudo o que está aberto daria o pedido inteiro como enviado e o resto sumiria da produção.
  if (temTagParcial(o.tags)) {
    if (!linhas) return { acao: 'pular', motivo: 'liberação parcial sem as peças da remessa gravadas: gerar a etiqueta pelo painel (PRONTOS PARA ENVIO)' };
    const parte = itensDaParte(abertos, linhas);
    if (!parte.itens) return { acao: 'pular', motivo: 'as peças liberadas deste pedido já foram enviadas' };
    return { acao: 'processar', motivo: '', parte: parte.porFo, itens: parte.itens };
  }
  const comItens = abertos
    .map(f => ({ id: f.id, itens: ((f.lineItems && f.lineItems.edges) || []).reduce((s, e) => s + (e.node.remainingQuantity || 0), 0) }))
    .filter(f => f.itens > 0);
  if (!comItens.length) return { acao: 'pular', motivo: 'nada a enviar neste pedido' };
  return { acao: 'processar', motivo: '', abertos: comItens, itens: comItens.reduce((s, f) => s + f.itens, 0) };
}

const QUERY = `query($q: String) {
  orders(first: 5, query: $q) { edges { node {
    id name cancelledAt displayFinancialStatus displayFulfillmentStatus tags
    shippingAddress { name firstName lastName address1 address2 city zip }
    fulfillments { status trackingInfo { number } }
    fulfillmentOrders(first: 10) { edges { node { id status lineItems(first: 50) { edges { node { id remainingQuantity lineItem { id } } } } } } }
  } } }
}`;
const MUTATION = `mutation($f: FulfillmentV2Input!) {
  fulfillmentCreateV2(fulfillment: $f) { fulfillment { id status } userErrors { field message } }
}`;

async function gql(env, query, variables) {
  const r = await fetch(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST', headers: { 'X-Shopify-Access-Token': env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!r.ok) throw new Error('Shopify GraphQL: HTTP ' + r.status);
  const j = await r.json();
  if (j.errors) throw new Error('GraphQL: ' + JSON.stringify(j.errors).slice(0, 300));
  return j.data;
}

export async function onRequestPost({ env, request }) {
  if (!env.SHOPIFY_STORE_DOMAIN || !env.SHOPIFY_ADMIN_TOKEN) return new Response(JSON.stringify({ erro: 'env não configurado' }), { status: 500, headers: H });
  let b; try { b = await request.json(); } catch (_) { return new Response(JSON.stringify({ erro: 'JSON inválido' }), { status: 400, headers: H }); }
  const numero = '#' + String(b.numero || '').replace(/\D/g, '');
  if (numero === '#') return new Response(JSON.stringify({ erro: 'informe numero' }), { status: 400, headers: H });
  try {
    const d = await gql(env, QUERY, { q: 'name:' + numero });
    const o = d.orders.edges.map(e => e.node).find(x => x.name === numero);
    // Pedido com a tag liberar-parcial: as linhas da remessa vêm da liberação gravada pelo painel
    const linhas = o && temTagParcial(o.tags) ? linhasGravadas(await lerLiberacao(env), numero) : null;
    const r = avaliar(o, b, linhas);
    const base = { numero, codigo: normCod(b.codigo), acao: r.acao, motivo: r.motivo, itens: r.itens || 0 };
    if (r.acao !== 'processar' || b.confirmar !== true) return new Response(JSON.stringify(base), { headers: H });
    const m = await gql(env, MUTATION, { f: {
      lineItemsByFulfillmentOrder: r.parte || r.abertos.map(f => ({ fulfillmentOrderId: f.id })),
      trackingInfo: { company: b.transportadora || 'Frenet', number: normCod(b.codigo), url: b.url || `https://rastreio.frenet.com.br/LOG/${normCod(b.codigo)}` },
      notifyCustomer: true,
    } });
    const res = m.fulfillmentCreateV2;
    if (res.userErrors && res.userErrors.length) return new Response(JSON.stringify({ ...base, acao: 'pular', motivo: 'Shopify recusou: ' + res.userErrors.map(e => e.message).join('; ') }), { headers: H });
    // Remessa parcial enviada: a tag sai, e o resto do pedido volta à regra normal (sai inteiro quando ficar pronto)
    let tag = null;
    if (r.parte) {
      try {
        const t = await gql(env, 'mutation($id: ID!, $t: [String!]!) { tagsRemove(id: $id, tags: $t) { userErrors { message } } }', { id: o.id, t: [TAG_LIBERAR_PARCIAL] });
        tag = t.tagsRemove.userErrors.length ? 'não tirei a tag: ' + t.tagsRemove.userErrors[0].message : 'tag tirada';
      } catch (e) { tag = 'não tirei a tag: ' + e.message; }
    }
    return new Response(JSON.stringify({ ...base, acao: 'processado', fulfillment: res.fulfillment && res.fulfillment.id, ...(r.parte ? { parcial: true, tag } : {}) }), { headers: H });
  } catch (err) {
    return new Response(JSON.stringify({ numero, erro: err.message }), { status: 502, headers: H });
  }
}
