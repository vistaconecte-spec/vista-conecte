/**
 * Cloudflare Pages Function: /api/instagram-vendas?desde=<unix>&ate=<unix>  (exige sessão, só leitura)
 * Quanto o Instagram vende SEM anúncio (pedido da Bárbara em 21/12/2026: "saber o quanto de vendas a
 * gente está conseguindo gerar pelo Instagram de forma orgânica, sem ser pelo tráfego pago").
 *
 * Lê os pedidos da Shopify do período (todas as páginas, até 2.000) e separa pela origem gravada no pedido:
 *   ig_bio      link da bio: o próprio Instagram marca utm_content=link_in_bio
 *   ig_direct   link que a Vi manda no Direct (utm_medium=direct, a partir de 21/12/2026)
 *   ig_organico veio do instagram.com SEM marcação de anúncio (link de story, post, Direct da equipe)
 *   meta_pago   anúncio da Meta: utm_source facebook/FB/fa/IGShopping, utm_content Facebook_UA ou campanha
 *   google      veio do Google
 *   direto      sem origem nenhuma (digitou o site, app de mensagem que não passa referência)
 *   outros      resto (pedido manual, outros apps, outros sites)
 * Todo anúncio da loja hoje sai com UTM, por isso instagram.com sem UTM conta como orgânico.
 * Conta só pedido não cancelado; valor = total do pedido (com frete).
 * Devolve só os totais (por canal e por dia): a lista crua passaria do limite de CPU da Cloudflare.
 */
const API_VERSION = '2024-10';
const DIA = 86400;
const UNIX = /^\d{10}$/;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

const param = (s, k) => {
  const m = (s || '').match(new RegExp('[?&]' + k + '=([^&#]*)', 'i'));
  if (!m) return '';
  try { return decodeURIComponent(m[1].replace(/\+/g, ' ')).toLowerCase(); } catch { return m[1].toLowerCase(); }
};

export function classificar(o) {
  const ls = o.landing_site || '';
  const ref = (o.referring_site || '').toLowerCase();
  const src = param(ls, 'utm_source'), med = param(ls, 'utm_medium'), cont = param(ls, 'utm_content'), camp = param(ls, 'utm_campaign');
  const daInsta = /(^|\.|\/\/)(l\.)?instagram\.com/.test(ref) || src === 'instagram' || src === 'ig';
  if ((src === 'instagram' || src === 'ig') && med === 'direct') return 'ig_direct';
  if (cont === 'link_in_bio') return 'ig_bio';
  if (/^(facebook|fb|fa|igshopping|meta|an|msg)$/.test(src) || cont.includes('facebook_ua') || /paid|cpc|ads?$/.test(med) || (camp && /\|\d{10,}/.test(camp)) || /[?&]ad_id=\d/.test(ls)) return 'meta_pago';
  if (daInsta) return 'ig_organico';
  if (/google\./.test(ref) || src === 'google') return 'google';
  if (o.source_name && o.source_name !== 'web') return 'outros';
  if (!ref && !src) return 'direto';
  return 'outros';
}

async function pedidos(env, desdeIso, ateIso) {
  const store = env.SHOPIFY_STORE_DOMAIN;
  const token = env.SHOPIFY_ADMIN_TOKEN || env.SHOPIFY_PRODUCTS_TOKEN;
  if (!store || !token) throw new Error('Shopify não configurada');
  const campos = 'id,created_at,total_price,cancelled_at,landing_site,referring_site,source_name';
  let url = `https://${store}/admin/api/${API_VERSION}/orders.json?status=any&limit=250&created_at_min=${encodeURIComponent(desdeIso)}&created_at_max=${encodeURIComponent(ateIso)}&fields=${campos}`;
  const todos = [];
  for (let pag = 0; url && pag < 8; pag++) {
    const r = await fetch(url, { headers: { 'X-Shopify-Access-Token': token } });
    if (!r.ok) throw new Error('Shopify ' + r.status);
    const d = await r.json();
    for (const o of d.orders || []) todos.push(o);
    const link = r.headers.get('link') || '';
    const prox = link.split(',').find((p) => p.includes('rel="next"'));
    url = prox ? (prox.match(/<([^>]+)>/) || [])[1] : null;
  }
  return todos;
}

export async function onRequestGet({ request, env }) {
  const q = new URL(request.url).searchParams;
  const desde = q.get('desde') || '', ate = q.get('ate') || '';
  if (!UNIX.test(desde) || !UNIX.test(ate) || +ate <= +desde || +ate - +desde > 92 * DIA) return json({ erro: 'período inválido' }, 400);
  try {
    const lista = await pedidos(env, new Date(desde * 1000).toISOString(), new Date(ate * 1000).toISOString());
    const canais = {};
    const dias = {};
    for (const o of lista) {
      if (o.cancelled_at) continue;
      const c = classificar(o);
      const v = Math.round(parseFloat(o.total_price || 0) * 100);
      (canais[c] ||= { pedidos: 0, centavos: 0 });
      canais[c].pedidos++; canais[c].centavos += v;
      // dia no horário de Brasília (UTC-3)
      const dia = new Date(Date.parse(o.created_at) - 3 * 3600e3).toISOString().slice(0, 10);
      (dias[dia] ||= {});
      (dias[dia][c] ||= { pedidos: 0, centavos: 0 });
      dias[dia][c].pedidos++; dias[dia][c].centavos += v;
    }
    return json({ desde: +desde, ate: +ate, lidos: lista.length, cortado: lista.length >= 2000, canais, dias });
  } catch (e) {
    return json({ erro: e.message }, 502);
  }
}
