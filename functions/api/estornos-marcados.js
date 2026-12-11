/**
 * Cloudflare Pages Function: /api/estornos-marcados (exige sessão, como todo /api)
 *
 * GET                                  → { pendencias: [...], conferidos, erros } pedidos com estorno marcado na
 *                                        Shopify e dinheiro que não voltou no Mercado Pago (regras em functions/_estorno-marcado.js)
 * POST { acao: 'conferido', pedido }   → tag no pedido: a Bárbara devolveu por fora (Pix de outro banco), sai do aviso
 *
 * Não devolve dinheiro nenhum: quem devolve é ela, na página do Mercado Pago.
 * Env: SHOPIFY_STORE_DOMAIN, SHOPIFY_PRODUCTS_TOKEN | SHOPIFY_ADMIN_TOKEN, MP_ACCESS_TOKEN.
 */
import { TAG_CONFERIDO, estornoManual, acharPagamento, pendencia, janelas } from '../_estorno-marcado.js';

const API_VERSION = '2026-04';
const DIAS = 120;       // estorno mexido há mais tempo que isso não aparece
const MAX_PEDIDOS = 12; // por chamada, por causa do limite de CPU da função
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const Q = `query($q: String!, $after: String) {
  orders(first: 50, after: $after, query: $q, sortKey: UPDATED_AT, reverse: true) { pageInfo { hasNextPage endCursor } nodes {
    id name createdAt email tags shippingAddress { name } totalPriceSet { shopMoney { amount } }
    transactions(first: 20) { kind status gateway createdAt amountSet { shopMoney { amount } } }
  } }
}`;
const Q_ID = `query($q: String!) { orders(first: 1, query: $q) { nodes { id name } } }`;
const M_TAG = `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`;

const shopify = env => async (query, variables) => {
  const r = await fetch(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST', headers: { 'X-Shopify-Access-Token': env.SHOPIFY_PRODUCTS_TOKEN || env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error('Shopify: ' + JSON.stringify(j.errors).slice(0, 200));
  return j.data;
};

async function pagamentosMp(env, desde, ate) {
  const todos = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const u = `https://api.mercadopago.com/v1/payments/search?range=date_created&begin_date=${encodeURIComponent(desde)}&end_date=${encodeURIComponent(ate)}&sort=date_created&criteria=desc&limit=50&offset=${offset}`;
    const r = await fetch(u, { headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` } });
    if (!r.ok) throw new Error('Mercado Pago ' + r.status);
    const lista = (await r.json()).results || [];
    todos.push(...lista);
    if (lista.length < 50) break;
  }
  return todos;
}

export async function onRequestGet({ env }) {
  if (!env.MP_ACCESS_TOKEN) return json({ erro: 'MP_ACCESS_TOKEN ausente' }, 500);
  try {
    const gql = shopify(env);
    const desde = new Date(Date.now() - DIAS * 86400000).toISOString().slice(0, 10);
    const q = `updated_at:>=${desde} AND (financial_status:refunded OR financial_status:partially_refunded) AND -tag:${TAG_CONFERIDO}`;
    const pedidos = [];
    for (let after = null, p = 0; p < 4; p++) {
      const d = (await gql(Q, { q, after })).orders;
      pedidos.push(...d.nodes.filter(estornoManual));
      if (!d.pageInfo.hasNextPage) break;
      after = d.pageInfo.endCursor;
    }
    const pendencias = [], erros = [];
    for (const o of pedidos.slice(0, MAX_PEDIDOS)) {
      // falha ao ler o MP não pode virar "não devolvido" nem "está certo": vai para erros
      try {
        let pag = null;
        for (const [a, b] of janelas(o.createdAt)) if (!pag) pag = acharPagamento(o, await pagamentosMp(env, a, b));
        const p = pendencia(o, pag);
        if (p) pendencias.push(p);
      } catch (e) { erros.push({ pedido: o.name, erro: e.message }); }
    }
    for (const o of pedidos.slice(MAX_PEDIDOS)) erros.push({ pedido: o.name, erro: 'não deu tempo de conferir' });
    return json({ pendencias, conferidos: Math.min(pedidos.length, MAX_PEDIDOS) - erros.filter(e => e.erro !== 'não deu tempo de conferir').length, erros });
  } catch (e) {
    return json({ erro: e.message }, 502);
  }
}

export async function onRequestPost({ env, request }) {
  let b = {};
  try { b = await request.json(); } catch { return json({ erro: 'corpo inválido' }, 400); }
  const numero = String(b.pedido || '').replace(/\D/g, '');
  if (b.acao !== 'conferido' || !numero) return json({ erro: 'informe acao conferido e pedido' }, 400);
  try {
    const gql = shopify(env);
    const o = (await gql(Q_ID, { q: `name:#${numero}` })).orders.nodes[0];
    if (!o || o.name !== '#' + numero) return json({ erro: `pedido #${numero} não encontrado` }, 404);
    const e = (await gql(M_TAG, { id: o.id, tags: [TAG_CONFERIDO] })).tagsAdd.userErrors;
    if (e.length) return json({ erro: 'Shopify: ' + e.map(x => x.message).join('; ') }, 502);
    return json({ ok: true });
  } catch (e) {
    return json({ erro: e.message }, 502);
  }
}
