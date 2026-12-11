/**
 * Estorno que ficou só MARCADO na Shopify (11/12/2026, Evelin #9265).
 *
 * Pedido pago por link do Mercado Pago entra na Shopify como pagamento "manual". Estornar por lá só
 * anota: o dinheiro continua na conta da loja até alguém devolver na página do Mercado Pago. Os
 * R$ 498,35 da Evelin ficaram duas semanas assim, com ela cobrando e todo mundo achando que estava feito.
 *
 * Aqui só regras, sem rede: quanto a Shopify diz que voltou, qual pagamento do Mercado Pago é o do
 * pedido e quanto falta devolver. Quem lê as duas pontas é functions/api/estornos-marcados.js.
 */
export const TAG_CONFERIDO = 'estorno-conferido'; // "devolvi por fora": tira o pedido do aviso
const FOLGA = 0.05; // centavos de arredondamento

const num = v => Number(v) || 0;
const cent = v => Math.round(num(v) * 100) / 100;

// Soma dos estornos manuais que a Shopify deu como feitos. Estorno pelo gateway (MP Cartões, Pix) fica
// fora: esse a própria Shopify manda devolver, e quando falha aparece como falha.
export function estornoManual(pedido) {
  const ts = ((pedido && pedido.transactions) || []).filter(t => t.kind === 'REFUND' && t.status === 'SUCCESS'
    && t.gateway === 'manual' && num(t.amountSet?.shopMoney?.amount) > 0);
  if (!ts.length) return null;
  return { valor: cent(ts.reduce((s, t) => s + num(t.amountSet.shopMoney.amount), 0)), em: ts.map(t => t.createdAt).sort().pop() };
}

// O pagamento do MP que é deste pedido. O link não leva o número do pedido, então vale o valor exato e,
// de preferência, o mesmo e-mail. Dois com o mesmo valor e nenhum e-mail batendo: não escolhe (null).
export function acharPagamento(pedido, pagamentos) {
  const total = num(pedido.totalPriceSet?.shopMoney?.amount);
  const id = String(pedido.id || '').split('/').pop();
  const email = String(pedido.email || '').trim().toLowerCase();
  const vale = (pagamentos || []).filter(p => ['approved', 'refunded', 'charged_back'].includes(p.status));
  const porRef = vale.find(p => id && String(p.external_reference || '') === id);
  if (porRef) return porRef;
  const iguais = vale.filter(p => Math.abs(num(p.transaction_amount) - total) < 0.02);
  const doEmail = iguais.filter(p => email && String(p.payer?.email || '').trim().toLowerCase() === email);
  if (doEmail.length) return doEmail[0];
  return iguais.length === 1 ? iguais[0] : null;
}

// null = está tudo certo. Contestação (charged_back) também devolve o dinheiro à cliente.
export function pendencia(pedido, pagamento) {
  const e = estornoManual(pedido);
  if (!e || (pedido.tags || []).includes(TAG_CONFERIDO)) return null;
  const base = { pedido: pedido.name, cliente: pedido.shippingAddress?.name || '', marcado: e.valor, marcado_em: e.em };
  if (!pagamento) return { ...base, tipo: 'sem_pagamento', devolvido: null, falta: e.valor, pagamento: null };
  const devolvido = pagamento.status === 'charged_back' ? num(pagamento.transaction_amount) : num(pagamento.transaction_amount_refunded);
  const falta = cent(e.valor - devolvido);
  if (falta <= FOLGA) return null;
  return { ...base, tipo: 'falta_devolver', devolvido: cent(devolvido), falta, pagamento: String(pagamento.id) };
}

// Dias a procurar no MP em volta do pedido. Primeiro colado na data; só abre a janela se não achar
// (o link do cartão barrado pode ser pago dias depois).
export function janelas(criadoEm) {
  const t = new Date(criadoEm).getTime(), dia = 86400000;
  const iso = ms => new Date(ms).toISOString();
  return [[iso(t - dia), iso(t + dia)], [iso(t + dia), iso(t + 10 * dia)]];
}
