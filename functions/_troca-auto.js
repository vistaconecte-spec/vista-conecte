/**
 * Pedido de troca automático para card da aba TROCAS que não nasceu no portal (09/12/2026).
 *
 * Bárbara, pela terceira vez: "a Marcelly não cria mais nada, isso precisa ser automatizado"
 * (Tatiane #7306, P→PP, 20 dias com o aviso "a Marcelly precisa criar"). O portal já criava o
 * pedido sozinho; o card aberto à mão ou por um caso ficava esperando alguém criar na Shopify.
 *
 * Aqui só as regras, sem rede, para o teste rodar em Node. Quem grava é /api/troca-pedido.
 * Regra de ouro: NUNCA chutar. Sem tamanho novo claro (a Aline #9530 estava na lista de troca,
 * mas queria o dinheiro de volta) nada é criado e o card oferece a escolha da peça nova.
 */
const TAM = '(PP|GG|P|M|G)';
const FIM = '(?![\\wÀ-ÿ])';
const semAcento = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const digitos = v => String(v || '').replace(/\D/g, '');

// Tamanho novo escrito no card. null = não está claro (nenhum, ou dois diferentes).
export function tamanhoNovo(t) {
  const obs = String((t && t.obs) || '').trim(), produtos = String((t && t.produtos) || '');
  if (/virou devolu|cr[eé]dito|estorno|reembolso|dinheiro de volta|j[aá] saiu/i.test(obs + ' ' + produtos)) return null;
  if (new RegExp(`^${TAM}$`).test(obs)) return obs;
  const achados = new Set();
  for (const txt of [obs, produtos]) {
    for (const re of [
      new RegExp(`(?:^|[^\\wÀ-ÿ])${TAM}\\s*(?:->|=>|→|➜)\\s*${TAM}${FIM}`, 'g'),
      new RegExp(`[Dd]o\\s+${TAM}\\s+(?:para|pra|pro|pelo|por)\\s+(?:o\\s+)?${TAM}${FIM}`, 'g'),
      new RegExp(`[Tt]roca(?:r)?\\s+(?:por|pelo|pela|para|pra|pro)\\s+(?:o\\s+)?(?:tamanho\\s+)?${TAM}${FIM}`, 'g'),
    ]) for (const m of txt.matchAll(re)) achados.add(m[m.length - 1]);
  }
  return achados.size === 1 ? [...achados][0] : null;
}

// Peças do card: vírgula fora de parênteses separa. "1× " e o que vem depois da seta saem.
export function pecasDoCard(produtos) {
  return String(produtos || '').split(/\s*(?:→|->)\s*/)[0].split(/,(?![^(]*\))/)
    .map(p => p.replace(/^\s*\d+\s*[×x]\s*/i, '').trim()).filter(Boolean);
}

// Qual linha do pedido original é a peça do card. `itens` é o formato do pedidoPublico (_trocas.js).
export function acharLinha(peca, itens) {
  const p = semAcento(peca).replace(/[()/,]/g, ' ').replace(/off white/g, 'offwhite').split(/\s+/).filter(Boolean);
  const cand = (itens || []).filter(i => {
    const palavras = semAcento(i.titulo + ' ' + (i.variante || '')).replace(/[()/,]/g, ' ').replace(/off white/g, 'offwhite').split(/\s+/).filter(Boolean);
    return palavras.every(w => p.includes(w));
  });
  return cand.length === 1 ? cand[0] : null;
}

// Mesma peça, mesma cor, só o tamanho novo. Exige UMA opção.
export function variantePorTamanho(linha, tam) {
  const atual = String(linha.variante || '').split(' / ').map(s => s.trim());
  const alvo = semAcento(atual.map(x => (new RegExp(`^${TAM}$`).test(x) ? tam : x)).join(' / '));
  const trocou = atual.some(x => new RegExp(`^${TAM}$`).test(x));
  const ops = linha.opcoes_troca || [];
  const achou = trocou
    ? ops.filter(o => semAcento(o.titulo) === alvo)
    : ops.filter(o => String(o.id).startsWith('avulso:') && String(o.titulo).split(' / ').pop() === tam);
  return achou.length === 1 ? achou[0] : null;
}

// { itens } prontos para o criarPedidoTroca, ou { motivo } quando precisa da escolha da pessoa.
export function resolverTroca(t, itensPedido) {
  const tam = tamanhoNovo(t);
  if (!tam) return { motivo: 'o card não diz qual é o tamanho novo' };
  const pecas = pecasDoCard(t.produtos);
  if (pecas.length !== 1) return { motivo: 'o card tem mais de uma peça' };
  const linha = acharLinha(pecas[0], itensPedido);
  if (!linha) return { motivo: 'não achei a peça no pedido original' };
  const nova = variantePorTamanho(linha, tam);
  if (!nova) return { motivo: `não achei ${linha.titulo} no tamanho ${tam}` };
  return { itens: [itemDeTroca(linha, nova)] };
}

export const itemDeTroca = (linha, nova) => ({
  tipo: 'troca', line_id: linha.id, titulo: linha.titulo, variante: linha.variante || '', qtd: 1,
  valor_unit: linha.valor_unit || 0, nova_variante_id: nova.id, nova_variante: nova.titulo,
});

// Protocolo fixo por card: a tag dele na Shopify impede um segundo pedido para a mesma troca
export const protocoloDoCard = t => `C${digitos(t.pedido)}-${String(t.id || '').replace(/[^a-z0-9]/gi, '').slice(-8)}`;

export const assinatura = t => [t.pedido, t.produtos, t.obs].map(x => String(x || '').trim()).join('|').slice(0, 400);
const TENTATIVA_MS = 10 * 60000, ERRO_MS = 50 * 60000;

// Cards que precisam de pedido agora. Quem já foi lido e não dava para decidir só volta se mudar.
export function candidatos(itens, agora = Date.now()) {
  return (itens || []).filter(t => {
    if (!t || t.status === 'resolvido' || t.pedido_troca || t.recusada_em || String(t.codigo_reenvio || '').trim()) return false;
    if (!t.portal_id && !digitos(t.pedido)) return false;
    const tent = Date.parse(t.troca_tentativa_em || '') || 0;
    if (agora - tent < (t.erro_pedido_troca ? ERRO_MS : TENTATIVA_MS)) return false;
    return t.portal_id || t.troca_escolher_de !== assinatura(t);
  });
}
