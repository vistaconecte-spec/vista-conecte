/**
 * Cloudflare Pages Function: /api/troca-pedido (exige sessão, como todo /api)
 *
 * Pedido de troca de R$ 0 (functions/_pedido-troca.js), pela aba TROCAS:
 *   POST { acao: 'liberar', order_id }  → botão "conferido": solta o envio na Shopify e troca a
 *                                          tag troca-aguardando por troca-liberada
 *   POST { acao: 'criar', doc_id }      → cria o pedido de uma solicitação do portal em que a
 *                                          Shopify falhou na hora (lê a linha troca-portal:...)
 *   POST { acao: 'auto' }               → cria sozinho o pedido de todo card aberto que ainda não
 *                                          tem (09/12/2026, regras em functions/_troca-auto.js).
 *                                          Chamado pela aba TROCAS e de hora em hora pelo vigia.yml
 *   POST { acao: 'opcoes', pedido }     → peças do pedido e tamanhos/cores, para a escolha no card
 *   POST { acao: 'escolher', item_id, itens: [{ line_id, nova_variante_id }] } → cria com o que foi escolhido
 */
import { criarPedidoTroca, liberarPedidoTroca, gqlDe } from '../_pedido-troca.js';
import { candidatos, resolverTroca, itemDeTroca, protocoloDoCard, assinatura } from '../_troca-auto.js';
import { pedidoPublico } from '../_trocas.js';
import { lerPedidoComOpcoes } from './trocas-portal.js';
import { casarPedidosDeTroca } from './troca-busca.js';

const SB_URL = 'https://hckzsblwyabmhzbjdjgx.supabase.co';
const SB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhja3pzYmx3eWFibWh6Ympkamd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTEyOTIsImV4cCI6MjA5NDcyNzI5Mn0.guif8jtidWmfqykhgDgPJiaRbWLoEEDMp1usTlAs1dQ';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const sb = (env, extra = {}) => { const k = env.SUPABASE_ANON_KEY || SB_ANON; return { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json', ...extra }; };

// Lê a lista, muda e grava só se ninguém gravou no meio (updated_at); senão relê e tenta de novo.
async function alterarLista(env, mudar) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.retorno&select=dados,updated_at`, { headers: sb(env) });
    if (!r.ok) throw new Error('Supabase ' + r.status);
    const row = (await r.json())[0];
    if (!row || !row.dados || !Array.isArray(row.dados.itens)) throw new Error('lista de trocas não encontrada');
    const saida = mudar(row.dados.itens);
    if (saida === null) return null; // nada a gravar
    const g = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.retorno&updated_at=eq.${encodeURIComponent(row.updated_at)}&select=id`, {
      method: 'PATCH', headers: sb(env, { Prefer: 'return=representation' }), body: JSON.stringify({ dados: row.dados }),
    });
    if (!g.ok) throw new Error('Supabase ao gravar ' + g.status);
    if ((await g.json()).length) return saida;
  }
  throw new Error('a lista de trocas mudou no meio, tente de novo');
}

async function criarDoPortal(env, gql, id) {
  const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.${encodeURIComponent(id)}&select=dados`, { headers: sb(env) });
  const doc = ((await r.json())[0] || {}).dados;
  if (!doc) return { status: 404, erro: 'solicitação não encontrada' };
  if (doc.pedido_troca && doc.pedido_troca.id) return { ja_existia: true, pedido_troca: doc.pedido_troca };
  const pt = await criarPedidoTroca(gql, { numeroOriginal: doc.pedido, itens: doc.itens, protocolo: doc.protocolo });
  if (!pt) return { status: 422, erro: 'esta solicitação não tem peça para trocar' };
  const pedido_troca = { id: pt.id, name: pt.name, travado: pt.travado !== false, criado_em: new Date().toISOString() };
  const { erro_pedido_troca, ...resto } = doc;
  await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: sb(env, { Prefer: 'return=minimal' }), body: JSON.stringify({ dados: { ...resto, pedido_troca } }),
  });
  return { pedido_troca };
}

// Alguém já criou o pedido desta troca na mão? Olha só os rascunhos da MESMA cliente.
const Q_ORIG = `query($q: String!) { orders(first: 1, query: $q) { nodes { name createdAt email customer { id } } } }`;
const Q_DELA = `query($q: String!) { orders(first: 50, query: $q, sortKey: CREATED_AT) { nodes { id name createdAt email customer { id } note tags
  displayFulfillmentStatus cancelledAt currentTotalPriceSet { shopMoney { amount } } fulfillments(first: 3) { createdAt trackingInfo { number } } } } }`;
export async function pedidoExistente(gql, pedido, deOutros = new Set()) {
  const num = String(pedido).replace(/\D/g, '');
  const o = ((await gql(Q_ORIG, { q: `name:#${num}` })).orders.nodes || [])[0];
  if (!o || o.name !== '#' + num) throw new Error(`pedido original #${num} não encontrado`);
  const dela = [];
  const desde = `source_name:shopify_draft_order AND created_at:>=${String(o.createdAt).slice(0, 10)}`;
  for (const quem of [o.customer && `customer_id:${o.customer.id.split('/').pop()}`, o.email && `email:"${o.email}"`].filter(Boolean)) {
    for (const x of (await gql(Q_DELA, { q: `${quem} AND ${desde}` })).orders.nodes || []) {
      const deOutra = (x.tags || []).some(t => /^troca-de-\d+$/.test(t) && t !== 'troca-de-' + num) || deOutros.has(x.name);
      if (!deOutra && !dela.some(y => y.name === x.name)) dela.push(x);
    }
  }
  const pt = casarPedidosDeTroca([o], dela)[o.name];
  return pt ? { ...pt, manual: !(dela.find(x => x.name === pt.name).tags || []).some(t => t.startsWith('troca-de-')) } : null;
}

const comPedido = (pt, manual) => ({ pedido_troca: pt.name, pedido_troca_id: pt.id, pedido_troca_manual: !!manual, pedido_troca_enviado: !!pt.enviado,
  pedido_troca_ausente: false, erro_pedido_troca: '', troca_escolher: '', troca_escolher_de: '' });

async function resolverCard(env, gql, t, lista) {
  if (t.portal_id) {
    const r = await criarDoPortal(env, gql, String(t.portal_id));
    if (r.erro) throw new Error(r.erro);
    return comPedido(r.pedido_troca, false);
  }
  const num = String(t.pedido).replace(/\D/g, '');
  const deOutros = new Set(lista.filter(x => x.pedido_troca && String(x.pedido || '').replace(/\D/g, '') !== num).map(x => x.pedido_troca));
  const ja = await pedidoExistente(gql, num, deOutros);
  if (ja) return comPedido(ja, ja.manual);
  const order = await lerPedidoComOpcoes(env, num);
  if (!order) throw new Error(`pedido original #${num} não encontrado`);
  const r = resolverTroca(t, pedidoPublico(order, []).itens);
  if (r.motivo) return { troca_escolher: r.motivo, troca_escolher_de: assinatura(t), pedido_troca_ausente: true, erro_pedido_troca: '' };
  const pt = await criarPedidoTroca(gql, { numeroOriginal: num, itens: r.itens, protocolo: protocoloDoCard(t), origem: 'painel' });
  return { ...comPedido(pt, false), nova_variante: r.itens[0].nova_variante };
}

async function rodarAuto(env, gql) {
  // Reserva antes de criar: painel aberto em dois aparelhos e o agendador não criam em dobro
  let lista = [];
  const agora = new Date().toISOString();
  const meus = await alterarLista(env, itens => {
    lista = itens;
    const c = candidatos(itens).slice(0, 3);
    if (!c.length) return null;
    c.forEach(t => { t.troca_tentativa_em = agora; });
    return c.map(t => ({ ...t }));
  });
  if (!meus) return { feitos: [] };
  const feitos = [];
  for (const t of meus) {
    let campos;
    try { campos = await resolverCard(env, gql, t, lista); }
    catch (e) { campos = { erro_pedido_troca: String((e && e.message) || e).slice(0, 300) }; }
    feitos.push({ id: t.id, campos });
  }
  await gravarCampos(env, feitos);
  return { feitos };
}

const gravarCampos = (env, feitos) => alterarLista(env, itens => {
  let n = 0;
  for (const f of feitos) {
    const t = itens.find(x => x.id === f.id);
    if (!t) continue;
    Object.assign(t, f.campos, { atualizado_em: new Date().toISOString() });
    n++;
  }
  return n || null;
});

async function lerCard(env, id) {
  const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.retorno&select=dados`, { headers: sb(env) });
  return ((((await r.json())[0] || {}).dados || {}).itens || []).find(x => x.id === id) || null;
}

async function escolher(env, gql, b) {
  const t = await lerCard(env, String(b.item_id || ''));
  if (!t) return { status: 404, erro: 'card não encontrado' };
  if (t.pedido_troca) return { campos: { pedido_troca: t.pedido_troca, pedido_troca_id: t.pedido_troca_id }, ja_existia: true };
  const order = await lerPedidoComOpcoes(env, String(t.pedido || '').replace(/\D/g, ''));
  if (!order) return { status: 404, erro: 'pedido original não encontrado' };
  const pub = pedidoPublico(order, []).itens;
  const itens = (Array.isArray(b.itens) ? b.itens : []).map(e => {
    const linha = pub.find(i => i.id === e.line_id), nova = linha && [...linha.opcoes_troca, ...(linha.mesma_peca ? [linha.mesma_peca] : [])].find(o => o.id === e.nova_variante_id);
    return nova ? itemDeTroca(linha, nova) : null;
  });
  if (!itens.length || itens.includes(null)) return { status: 422, erro: 'escolha a peça e o tamanho novo' };
  const pt = await criarPedidoTroca(gql, { numeroOriginal: t.pedido, itens, protocolo: protocoloDoCard(t), origem: 'painel' });
  const campos = { ...comPedido(pt, false), nova_variante: itens.map(i => i.nova_variante).join(', ') };
  await gravarCampos(env, [{ id: t.id, campos }]);
  return { campos };
}

export async function onRequestPost({ env, request }) {
  let b = {};
  try { b = await request.json(); } catch { return json({ erro: 'corpo inválido' }, 400); }
  const gql = gqlDe(env);
  try {
    if (b.acao === 'liberar') {
      if (!b.order_id) return json({ erro: 'informe order_id' }, 400);
      return json({ ok: true, ...(await liberarPedidoTroca(gql, b.order_id)) });
    }
    if (b.acao === 'criar') {
      const id = String(b.doc_id || '');
      if (!id.startsWith('troca-portal:')) return json({ erro: 'doc_id inválido' }, 400);
      const r = await criarDoPortal(env, gql, id);
      if (r.erro) return json({ erro: r.erro }, r.status);
      return json({ ok: true, ...r });
    }
    if (b.acao === 'auto') return json({ ok: true, ...(await rodarAuto(env, gql)) });
    if (b.acao === 'opcoes') {
      const order = await lerPedidoComOpcoes(env, String(b.pedido || '').replace(/\D/g, ''));
      if (!order) return json({ erro: 'pedido não encontrado' }, 404);
      return json({ ok: true, itens: pedidoPublico(order, []).itens.map(i => ({ id: i.id, titulo: i.titulo, variante: i.variante, opcoes: [...i.opcoes_troca, ...(i.mesma_peca ? [{ ...i.mesma_peca, titulo: i.mesma_peca.titulo + ' (a mesma)' }] : [])] })) });
    }
    if (b.acao === 'escolher') {
      const r = await escolher(env, gql, b);
      if (r.erro) return json({ erro: r.erro }, r.status);
      return json({ ok: true, ...r });
    }
    return json({ erro: 'ação desconhecida' }, 400);
  } catch (e) {
    return json({ erro: e.message }, 502);
  }
}
