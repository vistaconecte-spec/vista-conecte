/**
 * Crédito na loja de quem devolveu a peça e preferiu ficar com o valor (22/10/2026).
 * Substitui o cupom de uso único do _vale.js: a Bárbara quer que a cliente ganhe SALDO, que ela
 * gasta em quantas compras quiser até acabar, sem perder o troco.
 *
 * Na Shopify é o "crédito na loja" (storeCreditAccountCredit), preso ao cadastro da cliente. Quem
 * comprou como visitante ganha o cadastro com o e-mail do pedido. Regras de sempre: sai quando a
 * peça chega E a equipe confere (botão "conferido, lançar crédito"), vale 90 dias, no valor que
 * ela PAGOU (sem bônus). A Shopify manda o e-mail do crédito; o WhatsApp sai pela conversa.
 */

export const CREDITO_DIAS = 90;

// Marca no pedido original (tag) para o mesmo item nunca virar crédito duas vezes
export function tagCredito(itemId) {
  let h = 2166136261;
  for (const c of String(itemId || '')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 'credito-' + h.toString(36);
}

export function validadeCredito(agora = new Date()) {
  return new Date(agora.getTime() + CREDITO_DIAS * 86400000);
}

const reais = v => 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Estilo da loja: sem dois-pontos, sem lista, sem travessão, sem "amor", direto ao fato.
export function mensagemCredito({ nome, pedido, valor, ate }) {
  const primeiro = String(nome || '').trim().split(/\s+/)[0] || '';
  const data = new Date(ate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return `Oi${primeiro ? ' ' + primeiro : ''}, sua peça do pedido ${pedido} chegou e já conferimos. ` +
    `O crédito de ${reais(valor)} está na sua conta da Vista Conecte e vale até ${data}. ` +
    `Pra usar, entra no site e clica no ícone de pessoa lá em cima, coloca o e-mail da compra e digita o código que chega no seu e-mail. ` +
    `Depois é só escolher as peças, o saldo aparece no pagamento e dá pra usar em mais de uma compra até acabar.`;
}

// Fora das 24 h da conversa o WhatsApp só aceita modelo aprovado (11/11/2026: o da Bianca #9065 ficou
// parado no "copiar msg"). Mesmo conteúdo da mensagem acima, no texto que a Meta aprovou.
export const TEMPLATE_CREDITO = 'credito_loja_conferido_v1';
// Variáveis do modelo, na ordem: primeiro nome, pedido, valor sem o "R$" (o modelo já tem), validade
export function camposModeloCredito({ nome, pedido, valor, ate }) {
  const primeiro = String(nome || '').trim().split(/\s+/)[0] || 'cliente';
  const v = Number(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const data = new Date(ate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return [primeiro, String(pedido), v, data];
}

// Nome do cadastro novo a partir do pedido (visitante): primeiro nome e o resto como sobrenome
export function nomeCadastro(nome) {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  return { firstName: partes[0] || '', lastName: partes.slice(1).join(' ') };
}

// Peças que o pedido já estornou por inteiro (11/12/2026, Evelin #9265): o estorno de R$ 498,35 foi
// registrado na Shopify em 27/11 e em 11/12 o painel ainda lançou R$ 154,25 de crédito pela calça,
// que estava nesse estorno. Peça paga de volta em dinheiro não pode virar crédito também.
// pecas é o texto do card ("1× Calça Pantalona (Preto / M) — pedido #9265"); estorno de R$ 0 não conta.
const normal = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export function estornoDaPeca(pecas, linhas, estornos) {
  const texto = normal(pecas);
  if (!texto) return null;
  const doTexto = l => l && texto.includes(normal(l.variantTitle ? `${l.title} (${l.variantTitle})` : l.title));
  const vendidas = (linhas || []).filter(doTexto).reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  if (!vendidas) return null;
  let devolvidas = 0, ultimo = null;
  for (const e of estornos || []) {
    const valor = Number(e.totalRefundedSet?.shopMoney?.amount) || 0;
    if (!(valor > 0)) continue;
    const q = (e.refundLineItems?.nodes || []).filter(r => doTexto(r.lineItem)).reduce((s, r) => s + (Number(r.quantity) || 0), 0);
    if (q) { devolvidas += q; ultimo = { valor, em: e.createdAt }; }
  }
  return devolvidas >= vendidas ? ultimo : null;
}
export function erroJaEstornada({ valor, em }) {
  const data = new Date(em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return `esta peça já está no estorno de ${reais(valor)} registrado na Shopify em ${data}. Lançar crédito pagaria a cliente duas vezes. Se o dinheiro ainda não caiu para ela, o que falta é o estorno no Mercado Pago, não o crédito.`;
}
