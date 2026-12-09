/**
 * Devolução por arrependimento que a Vi abre sozinha (09/12/2026, Vera #9556).
 *
 * O portal /trocas só tem troca e crédito (27/10/2026) e a Vi não tinha como abrir a devolução: todo pedido de
 * dinheiro de volta virava caso e o código demorava dias. Agora, dentro dos 7 dias, ela registra a mesma linha
 * `troca-portal:` do portal, com tipo 'devolucao': a peça entra na aba Devoluções e o robô gera o código.
 * Nada aqui devolve dinheiro. O estorno continua sendo feito por uma pessoa, depois que a peça chega.
 */
import { pedidoPublico, prazos } from './_trocas.js';

const norm = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const so8 = t => String(t || '').replace(/\D/g, '').slice(-8);
const cent = v => Math.round((Number(v) || 0) * 100) / 100;

// Um número da conversa tem que ser de alguém do pedido; sem telefone nenhum no pedido também não passa.
export function telefoneDoPedido(order, telefone) {
  const t = so8(telefone);
  return t.length === 8 && [order.phone, order.customer && order.customer.phone, order.shippingAddress && order.shippingAddress.phone,
    order.billingAddress && order.billingAddress.phone].some(x => so8(x) === t);
}

// Dia real da entrega, lido da Frenet pelo robô (hist:entregas-frenet). A Shopify quase nunca sabe.
export function comEntregaReal(order, entregas = {}) {
  return { ...order, fulfillments: (order.fulfillments || []).map(f => {
    if (f.deliveredAt) return f;
    const datas = (f.trackingInfo || []).map(t => (entregas[norm(t && t.number).replace(/ /g, '').toUpperCase()] || {}).entregue_em)
      .filter(d => d && !isNaN(new Date(d).getTime()));
    return datas.length ? { ...f, deliveredAt: new Date(datas.sort().pop()).toISOString() } : f;
  }) };
}

// "macacão marsala p" → a linha do pedido. null = nenhuma ou mais de uma.
export function acharPeca(itens, texto) {
  const alvo = norm(texto).split(' ').filter(p => p && !['de', 'do', 'da', 'o', 'a', 'tamanho', 'cor', '1x', '1'].includes(p));
  if (!alvo.length) return null;
  const bate = itens.filter(i => { const tem = new Set(norm(`${i.titulo} ${i.variante}`).split(' ')); return alvo.every(p => tem.has(p)); });
  return bate.length === 1 ? bate[0] : null;
}

const recusa = (motivo, extra = {}) => ({ ok: false, motivo, ...extra });

// order = pedido da Shopify; docs = linhas do portal deste pedido; abertas = itens das abas Trocas e Devoluções
export function montarDevolucao({ order, docs = [], abertas = [], telefone, pecas = [], motivo = '', agora = new Date() }) {
  if (!telefoneDoPedido(order, telefone)) return recusa('telefone_nao_confere');
  if (order.cancelledAt) return recusa('pedido_desfeito');
  const num = String(order.name || '').replace(/\D/g, '');
  const citada = new RegExp(`(^|\\D)${num}(\\D|$)`);
  if (abertas.some(t => t && t.status !== 'resolvido' && t.etapa !== 'concluido' && citada.test(`${t.pedido || ''} ${t.pecas || ''}`))) return recusa('ja_registrada');
  if (order.displayFinancialStatus !== 'PAID') return recusa('pagamento_nao_confere');
  const p = prazos(order, agora);
  if (!p.enviado) return recusa('nao_enviado');
  if (!p.pode_devolver) return recusa('fora_dos_7_dias', { recebido_em: p.recebido_em });

  const pub = pedidoPublico(order, docs, agora);
  const livres = pub.itens.filter(i => i.qtd_disponivel > 0);
  if (!livres.length) return recusa('ja_registrada');
  const nomes = livres.map(i => `${i.titulo}${i.variante ? ' (' + i.variante + ')' : ''}`);
  const pedidas = (Array.isArray(pecas) ? pecas : [pecas]).map(x => String(x || '').trim()).filter(Boolean);
  let escolhidas;
  if (pedidas.some(x => /^(tudo|todas?|todos|pedido (inteiro|todo|completo))$/.test(norm(x)))) escolhidas = livres;
  else if (!pedidas.length) {
    if (livres.length > 1) return recusa('qual_peca', { pecas: nomes });
    escolhidas = livres;
  } else {
    const achadas = pedidas.map(x => acharPeca(livres, x));
    if (achadas.some(x => !x)) return recusa('qual_peca', { pecas: nomes });
    escolhidas = [...new Set(achadas)];
  }
  // Duas unidades da mesma peça e ela citou só o nome: quantas voltam é com ela
  if (escolhidas !== livres && escolhidas.some(i => i.qtd_disponivel > 1)) return recusa('qual_peca', { pecas: nomes });

  const itens = escolhidas.map(i => ({ line_id: i.id, titulo: i.titulo, variante: i.variante, qtd: i.qtd_disponivel, valor_unit: i.valor_unit,
    tipo: 'devolucao', nova_variante_id: null, nova_variante: null, motivo: 'Desistiu dentro dos 7 dias', obs: String(motivo || '').replace(/\s+/g, ' ').trim().slice(0, 200) }));
  const valorPecas = cent(itens.reduce((s, i) => s + i.valor_unit * i.qtd, 0));
  if (!valorPecas) return recusa('pedido_sem_valor'); // pedido de troca de R$ 0
  // Pedido inteiro de volta dentro dos 7 dias: o frete da compra volta junto (CDC, art. 49)
  const inteiro = pub.itens.every(i => itens.some(x => x.line_id === i.id && x.qtd === i.qtd));
  const frete = inteiro ? cent(((order.shippingLines && order.shippingLines.nodes) || []).reduce((s, l) => s + (Number(l?.discountedPriceSet?.shopMoney?.amount) || 0), 0)) : 0;
  return { ok: true, itens, frete, valor: cent(valorPecas + frete), recebido_em: p.recebido_em, prazo_ate: p.devolucao_ate };
}
