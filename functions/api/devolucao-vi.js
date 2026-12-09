/**
 * Cloudflare Pages Function: /api/devolucao-vi
 *
 * POST { k, pedido, telefone, pecas: ['macacão amplo marsala p'] | ['tudo'], motivo }
 *
 * A Vi abre a devolução por arrependimento dentro dos 7 dias, sem virar caso (regras em functions/_devolucao.js).
 * Só cria a linha `troca-portal:<pedido>-<ts>`: não devolve dinheiro, não mexe no pedido e não fala com a cliente.
 * Passa pelo cadeado com a mesma chave das consultas da Vi (PREVISAO_KEY), e ainda confere se o telefone da
 * conversa é o do pedido. Nome do valor e do telefone nunca voltam para quem chama.
 */
import { normalizarPedido, idDoc, protocolo, PREFIXO_DOC } from '../_trocas.js';
import { montarDevolucao, comEntregaReal } from '../_devolucao.js';

const API_VERSION = '2026-04';
const SB_URL = 'https://hckzsblwyabmhzbjdjgx.supabase.co';
const SB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhja3pzYmx3eWFibWh6Ympkamd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTEyOTIsImV4cCI6MjA5NDcyNzI5Mn0.guif8jtidWmfqykhgDgPJiaRbWLoEEDMp1usTlAs1dQ';

const QUERY = `query($q: String!) {
  orders(first: 1, query: $q) {
    nodes {
      name phone cancelledAt displayFinancialStatus
      customer { firstName phone }
      shippingAddress { firstName name phone }
      billingAddress { phone }
      shippingLines(first: 5) { nodes { discountedPriceSet { shopMoney { amount } } } }
      fulfillments(first: 10) { createdAt deliveredAt status trackingInfo { number } }
      returns(first: 10) { nodes { status returnLineItems(first: 30) { nodes { ... on ReturnLineItem { quantity fulfillmentLineItem { lineItem { id } } } } } } }
      lineItems(first: 30) {
        nodes { id title variantTitle quantity currentQuantity discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } variant { id } }
      }
    }
  }
}`;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function onRequestPost({ env, request }) {
  let b;
  try { b = await request.json(); } catch { return json({ erro: 'corpo inválido' }, 400); }
  if (!env.PREVISAO_KEY || !b || b.k !== env.PREVISAO_KEY) return json({ erro: 'não autorizado' }, 401);
  const numero = normalizarPedido(b.pedido);
  if (!numero) return json({ erro: 'informe o pedido' }, 400);
  const key = env.SUPABASE_ANON_KEY || SB_ANON;
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const ler = async q => { const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?${q}`, { headers: H }); if (!r.ok) throw new Error('Supabase ' + r.status); return r.json(); };
  try {
    const r = await fetch(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { q: `name:#${numero}` } }),
    });
    const j = await r.json();
    if (!r.ok || j.errors) throw new Error('Shopify ' + (j.errors ? JSON.stringify(j.errors).slice(0, 150) : r.status));
    const order = ((j.data.orders || {}).nodes || [])[0];
    if (!order || order.name !== '#' + numero) return json({ ok: false, motivo: 'pedido_nao_encontrado' });
    const [docs, listas] = await Promise.all([
      ler(`id=like.${encodeURIComponent(`${PREFIXO_DOC}${numero}-*`)}&select=dados`),
      ler('id=in.(retorno,estorno,hist:entregas-frenet)&select=id,dados'),
    ]);
    const doc = id => ((listas.find(x => x.id === id) || {}).dados) || {};
    const agora = new Date();
    const m = montarDevolucao({ order: comEntregaReal(order, doc('hist:entregas-frenet').itens), docs: docs.map(x => x.dados),
      abertas: [...(doc('retorno').itens || []), ...(doc('estorno').itens || [])], telefone: b.telefone, pecas: b.pecas, motivo: b.motivo, agora });
    if (!m.ok || b.simular) return json(m);
    const id = idDoc(numero, agora);
    const dados = { id, protocolo: protocolo(id), origem: 'vi', pedido: order.name, cliente: (order.shippingAddress && order.shippingAddress.name) || '',
      criado_em: agora.toISOString(), itens: m.itens, ...(m.frete ? { frete_devolver: m.frete } : {}) };
    const g = await fetch(`${SB_URL}/rest/v1/vc_modelos`, { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ id, dados }) });
    if (!g.ok) throw new Error('Supabase ' + g.status);
    return json({ ok: true, protocolo: dados.protocolo, pecas: m.itens.map(i => `${i.qtd}x ${i.titulo}${i.variante ? ' (' + i.variante + ')' : ''}`) });
  } catch (e) {
    console.error('[devolucao-vi]', e && e.message);
    return json({ erro: 'falha ao registrar a devolução' }, 502);
  }
}
