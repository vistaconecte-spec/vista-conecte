/**
 * Liberação PARCIAL do pedido (21/12/2026, Bárbara: "a Vi tem que resolver sozinha").
 *
 * Prazo vencido com parte do pedido pronta: a cliente aceita receber em duas remessas, a Vi põe a tag
 * `liberar-parcial` no pedido. O painel (main.js, parteLiberavel) manda para PRONTOS só as linhas com peça
 * pronta e, ao gerar a etiqueta, grava quais linhas saem na linha `liberacao-parcial` do vc_modelos:
 *   { itens: { '#9266': { linhas: { <id da linha na Shopify>: qtd }, lote, em } } }
 *
 * Quem lê:
 *   /api/etiquetas-dados  → peso, saco, peças e declaração só da parte (o robô monta a etiqueta com isso)
 *   /api/shopify-processar → envia na Shopify só essas linhas e tira a tag. Sem as linhas gravadas, o pedido
 *                            com a tag NÃO é processado: a Shopify daria o pedido inteiro como enviado e as peças
 *                            que faltam sumiriam da produção.
 *
 * A tag é a autorização (só a Vi, com o token da loja, põe); a linha do Supabase só diz QUAIS linhas.
 */
import { SB_URL } from './_bling.js';

export const TAG_LIBERAR_PARCIAL = 'liberar-parcial';
export const LIBERACAO_ID = 'liberacao-parcial';
// Chave anon pública do painel (a mesma do main.js e do previsao-pedido.js)
const SB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhja3pzYmx3eWFibWh6Ympkamd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTEyOTIsImV4cCI6MjA5NDcyNzI5Mn0.guif8jtidWmfqykhgDgPJiaRbWLoEEDMp1usTlAs1dQ';

export const temTagParcial = tags => (Array.isArray(tags) ? tags : String(tags || '').split(','))
  .map(t => String(t).trim()).includes(TAG_LIBERAR_PARCIAL);

/** "gid://shopify/LineItem/123" ou 123 → "123". Pura. */
export const idNum = v => String(v == null ? '' : v).split('/').pop();

/** { <id>: qtd } limpo (ids numéricos, qtd inteira > 0), ou null. Pura. */
export function limparLinhas(linhas) {
  if (!linhas || typeof linhas !== 'object') return null;
  const out = {};
  for (const [id, q] of Object.entries(linhas)) {
    const n = Math.floor(Number(q));
    if (/^\d{5,20}$/.test(idNum(id)) && n > 0 && n < 1000) out[idNum(id)] = n;
  }
  return Object.keys(out).length ? out : null;
}

/** ?parciais={"9266":{"123":1}} do painel → { '9266': { '123': 1 } }. Pura. */
export function lerParciaisParam(texto) {
  let j; try { j = JSON.parse(texto || '{}'); } catch { return {}; }
  const out = {};
  for (const [n, linhas] of Object.entries(j || {})) {
    const num = String(n).replace(/\D/g, ''), l = limparLinhas(linhas);
    if (num && l) out[num] = l;
  }
  return out;
}

/** Linhas gravadas de UM pedido na linha do Supabase, ou null. Pura. */
export function linhasGravadas(dados, numero) {
  const it = dados && dados.itens && dados.itens['#' + String(numero).replace(/\D/g, '')];
  return it ? limparLinhas(it.linhas) : null;
}

export async function lerLiberacao(env) {
  const k = env.SUPABASE_ANON_KEY || SB_ANON;
  const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.${LIBERACAO_ID}&select=dados`, { headers: { apikey: k, Authorization: 'Bearer ' + k } });
  if (!r.ok) throw new Error('Supabase ' + r.status);
  return ((await r.json())[0] || {}).dados || {};
}

/**
 * O que mandar ao fulfillmentCreateV2 para enviar SÓ as linhas liberadas. `abertos` = fulfillment orders OPEN/
 * IN_PROGRESS com lineItems { id, remainingQuantity, lineItem { id } }. Nunca passa do que ainda falta enviar.
 * → { porFo: [{ fulfillmentOrderId, fulfillmentOrderLineItems: [{ id, quantity }] }], itens } Pura (testes).
 */
export function itensDaParte(abertos, linhas) {
  const falta = { ...linhas };
  const porFo = [];
  let itens = 0;
  for (const fo of abertos || []) {
    const sel = [];
    for (const e of (fo.lineItems && fo.lineItems.edges) || []) {
      const n = e.node || {}, id = idNum(n.lineItem && n.lineItem.id);
      const q = Math.min(n.remainingQuantity || 0, falta[id] || 0);
      if (q > 0) { sel.push({ id: n.id, quantity: q }); falta[id] -= q; itens += q; }
    }
    if (sel.length) porFo.push({ fulfillmentOrderId: fo.id, fulfillmentOrderLineItems: sel });
  }
  return { porFo, itens };
}
