/**
 * Cloudflare Pages Function: /api/etiquetas-dados (somente leitura)
 *
 * Dados de entrega dos pedidos para o robô que monta as etiquetas no carrinho da Frenet
 * (pedido da Bárbara em 08/10/2026: a Manu digitava cada etiqueta à mão no painel da Frenet,
 * com Saco P em pacote de 700 g e uma Loggi a mais paga no pedido da Mariane #9219).
 *
 *   GET /api/etiquetas-dados?numeros=9266,9265
 *   → { pedidos: [{ numero, id, nome, cpf, email, telefone, cep, rua, numero_end, complemento,
 *        bairro, cidade, uf, metodo, servico_cliente, cobrado, valor, peso_g, pecas, saco,
 *        regra, enviado, pago, itens: [{ nome, qtd, preco }] }], faltando: ['#9999'] }
 *
 * `itens` vira a DECLARAÇÃO DE CONTEÚDO da etiqueta: sem nota fiscal, a Frenet exige a lista
 * do que vai no pacote e responde erro 500 se ela vier vazia (2º teste do #8943, 08/10/2026).
 *
 * O robô chama com o X-VC-Token, do notebook. Nada disto vai para o Supabase: a linha da
 * fila só leva número do pedido, saco e serviço, porque o vc_modelos é lido com a chave
 * anon que está no JavaScript público e CPF de cliente não pode ficar lá.
 *
 * Endereço: o checkout da Shopify grava "Rua, ⁠Número complemento" em address1 e
 * "complemento, ⁠Bairro" em address2, com um WORD JOINER (U+2060) depois da vírgula que
 * separa as partes. Conferido em 25 pedidos de 06-07/10/2026.
 */
import { bling, SB_URL } from '../_bling.js';
import { temTagParcial, lerParciaisParam, lerLiberacao, linhasGravadas, idNum } from '../_liberacao-parcial.js';

const API_VERSION = '2024-04';
const WJ = '⁠';

const num = v => Math.round((parseFloat(v) || 0) * 100) / 100;

// Endereço a corrigir segura a etiqueta (11/12/2026, Hellen #10059). A Vi põe a tag com a assinatura do endereço
// que estava no pedido; se o endereço mudou na loja, a assinatura não bate mais e o pedido está livre.
// MESMA função em vista-wati-ia/worker.js: mudou aqui, mude lá.
export const TAG_ENDERECO = 'endereco-pendente-';
export function assinaturaEndereco(a) {
  const t = [a && a.address1, a && a.address2, a && a.city, a && a.zip].map((x) => String(x || "")).join(" ")
    .normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");
  let h = 7;
  for (const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}
export const enderecoPendente = (tags, endereco) => (tags || []).includes(TAG_ENDERECO + assinaturaEndereco(endereco));

/** Separa rua, número, complemento e bairro do endereço do checkout brasileiro da Shopify. */
export function separarEndereco(address1, address2) {
  const a1 = String(address1 || '').trim(), a2 = String(address2 || '').trim();
  let rua = a1, resto = '';
  const i1 = a1.lastIndexOf(WJ);
  if (i1 >= 0) { rua = a1.slice(0, i1).replace(/,\s*$/, '').trim(); resto = a1.slice(i1 + 1).trim(); }
  else {
    // Sem o separador (pedido manual, endereço antigo): "Rua X, 123 ap 4" ou "Rua X 123"
    const m = /^(.*?)[,\s]+(\d+[A-Za-z]?|s\/?n)\b(.*)$/i.exec(a1);
    if (m) { rua = m[1].trim(); resto = (m[2] + m[3]).trim(); }
  }
  const mn = /^(\d+[A-Za-z]?|s\/?n)\b[\s,.-]*(.*)$/i.exec(resto);
  const numero = mn ? mn[1].toUpperCase().replace('S/N', 'SN') : (resto ? '' : 'SN');
  let compl = mn ? mn[2].trim() : resto;
  let bairro = '';
  const i2 = a2.lastIndexOf(WJ);
  if (i2 >= 0) {
    bairro = a2.slice(i2 + 1).trim();
    const antes = a2.slice(0, i2).replace(/,\s*$/, '').trim();
    if (antes) compl = [compl, antes].filter(Boolean).join(' ');
  } else if (a2) {
    bairro = a2;
  }
  return { rua, numero: numero || 'SN', complemento: compl.replace(/\s+/g, ' ').slice(0, 60), bairro };
}

/**
 * Saco pelo peso do pedido (os quatro cadastrados na Frenet em 19/09/2026). O peso que vai
 * na etiqueta é o do pedido mais 50 g de embalagem, nunca menos de 100 g.
 */
export const SACOS = {
  P:  { id: 72838, nome: 'Saco P',  alt: 10, larg: 15, comp: 24, ate: 0.35 },
  M:  { id: 72839, nome: 'Saco M',  alt: 8,  larg: 25, comp: 30, ate: 0.8 },
  G:  { id: 72840, nome: 'Saco G',  alt: 10, larg: 30, comp: 40, ate: 1.5 },
  GG: { id: 72841, nome: 'Saco GG', alt: 12, larg: 35, comp: 45, ate: Infinity },
};
export function sacoPorPeso(pesoG) {
  const kg = (Number(pesoG) || 0) / 1000;
  return Object.keys(SACOS).find(k => kg <= SACOS[k].ate);
}
/**
 * Saco do pedido (decisão da Bárbara, 09/11/2026): UMA peça leve sozinha (até 700 g cadastrados:
 * Macacão Amplo, Vestido Amplo, Vestido FU Longo) vai no Saco P. O peso da Shopify é o cubado da
 * fatura da Loggi, não o da peça, e por ele o Macacão sozinho caía no Saco M. Duas peças ou mais
 * seguem pelo peso.
 */
export function sacoDoPedido(pesoG, pecas) {
  if (pecas === 1 && (Number(pesoG) || 0) <= 700) return 'P';
  return sacoPorPeso(pesoG);
}
export function pesoEtiquetaKg(pesoG) {
  // Em gramas inteiros: 0,7 × 20 em ponto flutuante dá 14,000000000000002 e subiria para 0,75.
  const g = Math.round(Number(pesoG) || 0) + 50;
  return Math.max(0.1, Math.ceil(g / 50) * 50 / 1000);
}

/**
 * Regra do serviço (decidida pela Bárbara em 08/10/2026):
 *  - a cliente escolheu e pagou um serviço → compra esse (o prazo que ela viu);
 *  - frete grátis (R$0) ou fixo de R$24,90 → a loja paga, vai o mais barato entre Loggi e
 *    Correios ("sempre o mais barato"); Sedex nunca entra sozinho.
 * Devolve o código Frenet do serviço da cliente e se a regra é "mais barato".
 */
export function servicoCliente(titulo, codigo) {
  const t = String(titulo || '').toLowerCase();
  // 14/12/2026: no checkout a Mandaê aparece só como "econômico" / "rápido"; quem diz que é ela é o código (MDE_ECO_WS / MDE_RAP_WS)
  const cod = String(codigo || '').toUpperCase();
  if (cod.startsWith('MDE_RAP')) return 'MDE_RAP';
  if (cod.startsWith('MDE_ECO')) return 'MDE_ECO';
  if (/manda[eê]/.test(t)) return /r[aá]pido/.test(t) ? 'MDE_RAP' : 'MDE_ECO'; // 09/12/2026: o robô gera na API da Mandaê
  if (/loggi/.test(t)) return 'LOG_DRPOFF';
  if (/sedex/.test(t)) return '03220';
  if (/pac/.test(t)) return '03298';
  return null;
}
export function regraDoPedido(cobrado, titulo, codigo) {
  const c = num(cobrado);
  if (c === 0 || Math.abs(c - 24.9) < 0.01) return 'mais_barato';
  return servicoCliente(titulo, codigo) ? 'cliente' : 'mais_barato';
}

export const sedexForcado = o => (o.tags || []).some(t => String(t).toLowerCase() === 'enviar-sedex');

const fmtCep = z => { const d = String(z || '').replace(/\D/g, ''); return d.length === 8 ? d.slice(0, 5) + '-' + d.slice(5) : d; };
const fmtCpf = c => { const d = String(c || '').replace(/\D/g, ''); return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : d; };
const fmtTel = t => {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
};

// `linhas` (21/12/2026): pedido com a tag liberar-parcial manda só a parte liberada { <id da linha>: qtd }.
export function normalizar(o, linhas = null) {
  const a = o.shippingAddress || {};
  const end = separarEndereco(a.address1, a.address2);
  const cpfExt = ((o.localizationExtensions && o.localizationExtensions.edges) || [])
    .map(e => e.node).find(n => n.purpose === 'TAX' || /CPF|TAX_CREDENTIAL/i.test(n.key || ''));
  const sl = o.shippingLine || {};
  const cobrado = num(sl.discountedPriceSet && sl.discountedPriceSet.shopMoney && sl.discountedPriceSet.shopMoney.amount);
  // Pedido PARCIAL (09/11/2026): o totalWeight é do pedido inteiro, inclusive o que já saiu. A Caroline
  // #8956 tinha só um Conjunto Canelado (750 g) a enviar e ia no Saco GG pelos 2.100 g do pedido todo.
  // Pesa só o que falta enviar quando todo item pendente tem peso cadastrado.
  const linhasPed = ((o.lineItems && o.lineItems.edges) || []).map(e => e.node);
  const pendenteTotal = n => Math.min(n.currentQuantity ?? n.quantity, n.unfulfilledQuantity ?? (n.currentQuantity ?? n.quantity));
  // Liberação parcial: peso, saco, peças e declaração só das linhas desta remessa
  const parte = linhas && temTagParcial(o.tags) ? linhas : null;
  const pendente = parte ? n => Math.min(pendenteTotal(n), parte[idNum(n.id)] || 0) : pendenteTotal;
  const gramas = n => { const w = n.variant && n.variant.inventoryItem && n.variant.inventoryItem.measurement && n.variant.inventoryItem.measurement.weight;
    if (!w || w.value == null) return null; return w.unit === 'KILOGRAMS' ? w.value * 1000 : w.unit === 'POUNDS' ? w.value * 453.6 : w.unit === 'OUNCES' ? w.value * 28.35 : w.value; };
  const aEnviar = linhasPed.filter(n => pendente(n) > 0);
  const temPeso = aEnviar.length && aEnviar.every(n => gramas(n) != null);
  const peso = Math.round(temPeso ? aEnviar.reduce((t, n) => t + pendente(n) * gramas(n), 0) : (o.totalWeight || 0));
  const pecasAEnviar = parte || linhasPed.some(n => n.unfulfilledQuantity != null) ? aEnviar.reduce((t, n) => t + pendente(n), 0) : (o.currentSubtotalLineItemsQuantity || 0);
  return {
    numero: o.name,
    id: String(o.legacyResourceId || ''),
    nome: a.name || [a.firstName, a.lastName].filter(Boolean).join(' ') || null,
    cpf: cpfExt ? fmtCpf(cpfExt.value) : null,
    email: o.email || null,
    telefone: fmtTel(a.phone || o.phone),
    cep: fmtCep(a.zip),
    rua: end.rua, numero_end: end.numero, complemento: end.complemento, bairro: end.bairro,
    cidade: a.city || null, uf: a.provinceCode || null,
    metodo: sl.title || null,
    // Tag enviar-sedex (08/12/2026, Rodrigo #9884): a Bárbara decidiu Sedex pra cliente com data. O robô no
    // "Automático" compra Sedex sem ninguém lembrar de trocar o serviço na hora de gerar a etiqueta.
    servico_cliente: sedexForcado(o) ? '03220' : servicoCliente(sl.title, sl.code),
    cobrado,
    valor: num(o.currentTotalPriceSet && o.currentTotalPriceSet.shopMoney && o.currentTotalPriceSet.shopMoney.amount),
    peso_g: peso,
    peso_kg: pesoEtiquetaKg(peso),
    pecas: pecasAEnviar,
    saco: sacoDoPedido(peso, pecasAEnviar),
    regra: sedexForcado(o) ? 'cliente' : regraDoPedido(cobrado, sl.title, sl.code),
    pago: ['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus) && !o.cancelledAt,
    itens: aEnviar
      .map(n => ({
        nome: String(n.name || '').slice(0, 60),
        qtd: pendente(n),
        preco: num(n.discountedUnitPriceAfterAllDiscountsSet && n.discountedUnitPriceAfterAllDiscountsSet.shopMoney && n.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount),
        // Troca de R$ 0 (26/10/2026): declaração com preço zero a Frenet recusa (400); o robô declara o preço de tabela
        preco_original: num(n.originalUnitPriceSet && n.originalUnitPriceSet.shopMoney && n.originalUnitPriceSet.shopMoney.amount),
      })),
    enviado: o.displayFulfillmentStatus === 'FULFILLED',
    // só a parte pronta do pedido vai nesta remessa (a cópia e a etiqueta dizem isso)
    ...(parte ? { liberado_parcial: true } : {}),
    // Pedido de troca esperando a peça antiga (19/10/2026): o robô não monta etiqueta dele
    travado_troca: (o.tags || []).includes('troca-aguardando'),
    endereco_pendente: enderecoPendente(o.tags, o.shippingAddress),
    // Pedido de troca (20/10/2026): a etiqueta do pedido original, de poucos dias antes, não pode
    // contar como "etiqueta repetida" para a mesma cliente (Manuela #9384 foi barrada pela do #9120)
    troca: (o.tags || []).includes('troca'),
    // Compra original da troca (tag troca-de-9126 do portal): a etiqueta da troca usa a nota dela (09/11/2026,
    // decisão da Bárbara; a Frenet exige nota desde 30/10 e troca de R$ 0 não tem nota de venda)
    troca_de: (m => m ? '#' + m[1] : null)((o.tags || []).map(t => /^troca-de-(\d+)$/.exec(t)).find(Boolean)),
    // Observação que a cliente escreveu no checkout (22/10/2026): vai na cópia do pedido que a
    // embalagem recebe junto com a etiqueta ("é presente", "sem nota dentro")
    obs: String(o.note || '').trim().slice(0, 300) || null,
    // Códigos de rastreio já usados em remessas deste pedido e dos últimos pedidos da cliente (09/11/2026):
    // o robô não trata como "etiqueta repetida" uma etiqueta que já saiu com outra remessa.
    rastreios: [...new Set([...(o.fulfillments || []), ...(((o.customer && o.customer.orders && o.customer.orders.edges) || []).flatMap(e => e.node.fulfillments || []))]
      .flatMap(f => f.trackingInfo || []).map(t => t.number).filter(Boolean))],
  };
}

const QUERY = `query($q: String) {
  orders(first: 50, query: $q) {
    edges { node {
      name legacyResourceId email phone note cancelledAt displayFinancialStatus displayFulfillmentStatus tags
      fulfillments(first: 10) { trackingInfo(first: 3) { number } }
      customer { orders(first: 6, sortKey: CREATED_AT, reverse: true) { edges { node { fulfillments(first: 3) { trackingInfo(first: 2) { number } } } } } }
      totalWeight currentSubtotalLineItemsQuantity
      currentTotalPriceSet { shopMoney { amount } }
      shippingLine { title code discountedPriceSet { shopMoney { amount } } }
      shippingAddress { name firstName lastName address1 address2 city provinceCode zip phone }
      localizationExtensions(first: 5) { edges { node { key purpose value } } }
      lineItems(first: 30) { edges { node { id name quantity currentQuantity unfulfilledQuantity variant { inventoryItem { measurement { weight { value unit } } } } discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } originalUnitPriceSet { shopMoney { amount } } } } }
    } }
  }
}`;

// CPF da nota autorizada deste pedido (linha bling-nfe:<id> no Supabase, só o id da nota; o CPF vem do Bling)
async function cpfDaNota(env, numero) {
  const k = env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '';
  const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=like.${encodeURIComponent('bling-nfe:*')}&dados->>shopify=eq.${encodeURIComponent(numero)}&select=dados`, { headers: { apikey: k, Authorization: 'Bearer ' + k } });
  if (!r.ok) return null;
  const nota = (await r.json()).map(x => x.dados).find(d => d && d.status === 'enviada' && d.nota);
  if (!nota) return null;
  const n = (await bling(env, `/nfe/${nota.nota}`)).data;
  const doc = String((n && n.contato && n.contato.numeroDocumento) || '').replace(/\D/g, '');
  return doc.length === 11 ? fmtCpf(doc) : null;
}

export function lerNumeros(param) {
  return [...new Set(String(param || '').split(/[,\s]+/).map(s => s.replace(/\D/g, '')).filter(Boolean))].slice(0, 50);
}

// Botão "endereço conferido" da janela de etiquetas: a cliente confirmou o endereço que já estava no pedido
export async function onRequestPost({ env, request }) {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const b = await request.json().catch(() => ({}));
  const n = lerNumeros(b.numero)[0];
  if (b.acao !== 'endereco_ok' || !n) return json({ erro: 'ação inválida' }, 400);
  const gql = async (query, variables) => {
    const r = await fetch(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    const j = await r.json();
    if (!r.ok || j.errors) throw new Error('Shopify: ' + JSON.stringify(j.errors || r.status).slice(0, 200));
    return j.data;
  };
  try {
    const o = (await gql('query($q: String!) { orders(first: 5, query: $q) { nodes { id name tags } } }', { q: `name:#${n}` })).orders.nodes.find(x => x.name === '#' + n);
    if (!o) return json({ erro: 'pedido não encontrado' }, 404);
    const tags = o.tags.filter(t => t.startsWith(TAG_ENDERECO));
    if (tags.length) {
      const d = await gql('mutation($id: ID!, $t: [String!]!) { tagsRemove(id: $id, tags: $t) { userErrors { message } } }', { id: o.id, t: tags });
      if (d.tagsRemove.userErrors.length) return json({ erro: d.tagsRemove.userErrors[0].message }, 502);
    }
    return json({ ok: true, liberado: tags.length > 0 });
  } catch (e) { return json({ erro: e.message }, 502); }
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const store = env.SHOPIFY_STORE_DOMAIN, token = env.SHOPIFY_ADMIN_TOKEN;
  if (!store || !token) return new Response(JSON.stringify({ erro: 'env não configurado' }), { status: 500, headers });
  const numeros = lerNumeros(new URL(request.url).searchParams.get('numeros'));
  if (!numeros.length) return new Response(JSON.stringify({ erro: 'informe ?numeros=9266,9265' }), { status: 400, headers });
  try {
    const q = numeros.map(n => `name:#${n}`).join(' OR ');
    const r = await fetch(`https://${store}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { q } }),
    });
    if (!r.ok) throw new Error(`Shopify GraphQL: HTTP ${r.status}`);
    const j = await r.json();
    if (j.errors) throw new Error('GraphQL: ' + JSON.stringify(j.errors));
    // Liberação parcial: as linhas vêm do painel (?parciais=, janela antes de gerar) ou da linha gravada ao gerar
    // (o robô, depois). Só vale para pedido com a tag.
    const nodes = j.data.orders.edges.map(e => e.node);
    const parciais = lerParciaisParam(new URL(request.url).searchParams.get('parciais'));
    let gravadas = null;
    if (nodes.some(o => temTagParcial(o.tags) && !parciais[o.name.replace(/\D/g, '')])) {
      try { gravadas = await lerLiberacao(env); } catch { gravadas = {}; }
    }
    const pedidos = nodes.map(o => {
      const n = o.name.replace(/\D/g, '');
      return normalizar(o, temTagParcial(o.tags) ? (parciais[n] || linhasGravadas(gravadas, n)) : null);
    }).filter(p => numeros.includes(p.numero.replace(/\D/g, '')));
    // Pedido lançado à mão sem CPF na Shopify (25/11/2026, #9526 da Zevania, pago pelo link do Mercado Pago):
    // a nota já saiu com o CPF do cadastro do Bling, então o CPF da etiqueta vem da própria nota.
    for (const p of pedidos.filter(x => !x.cpf).slice(0, 5)) {
      try { p.cpf = await cpfDaNota(env, p.numero); } catch { /* sem CPF: o robô recusa como antes */ }
    }
    const achados = new Set(pedidos.map(p => p.numero.replace(/\D/g, '')));
    return new Response(JSON.stringify({ pedidos, faltando: numeros.filter(n => !achados.has(n)).map(n => '#' + n) }), { headers });
  } catch (err) {
    return new Response(JSON.stringify({ erro: err.message }), { status: 502, headers });
  }
}
