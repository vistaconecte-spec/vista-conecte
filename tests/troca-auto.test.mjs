/**
 * Pedido de troca automático para card fora do portal (functions/_troca-auto.js e /api/troca-pedido, 09/12/2026).
 * Bárbara: "a Marcelly não cria mais nada, isso precisa ser automatizado" (Tatiane #7306).
 * Rodar:  node tests/troca-auto.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tamanhoNovo, pecasDoCard, acharLinha, resolverTroca, candidatos, assinatura, protocoloDoCard } from '../functions/_troca-auto.js';
import { montarRascunho } from '../functions/_pedido-troca.js';
import { onRequestPost } from '../functions/api/troca-pedido.js';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); } else console.log(`  ✓ ${nome}`);
}
const TATI = { id: 'ret1795096253148', pedido: '#7306', status: 'pendente', produtos: 'Vestido Frente Única Longo Preto (P)',
  obs: 'Troca P->PP, 2a tentativa (1a troca saiu P de novo por erro nosso). Codigo antigo AP723158037BR venceu sem postar.' };
const ALINE = { id: 'ret2', pedido: '#9530', status: 'pendente', produtos: '1× Vestido Frente Única Curto (Militar / M)', obs: '' };

console.log('\n1) Tamanho novo escrito no card (textos reais)');
ok('Tatiane P->PP', tamanhoNovo(TATI), 'PP');
ok('só o tamanho no campo', tamanhoNovo({ obs: 'GG', produtos: 'Calça (P)' }), 'GG');
ok('"→ troca por M"', tamanhoNovo({ obs: 'M', produtos: '1× Macaquinho Amplo Offwhite (PP) → troca por M · ficou curto.' }), 'M');
ok('"troca pelo M"', tamanhoNovo({ obs: '', produtos: 'Calça Pantalona Uva G, troca pelo M' }), 'M');
ok('Aline, sem tamanho: não chuta', tamanhoNovo(ALINE), null);
ok('dois tamanhos diferentes: não chuta', tamanhoNovo({ obs: 'troca por M ou troca por G', produtos: 'x' }), null);
ok('virou devolução: não cria', tamanhoNovo({ obs: 'virou devolução, era P->M', produtos: 'x' }), null);
ok('peça certa já saiu: não cria', tamanhoNovo({ obs: 'M->P. O P já saiu no pedido #9680', produtos: 'x' }), null);

console.log('\n2) Peça e variante');
const linha = { id: 'L1', titulo: 'Vestido Frente Única Longo Preto', variante: 'P', valor_unit: 178.1, opcoes_troca: [{ id: 'vPP', titulo: 'PP' }, { id: 'vM', titulo: 'M' }] };
const uni = { id: 'L2', titulo: 'Macaquinho Amplo', variante: 'Off White / G', valor_unit: 100, opcoes_troca: [{ id: 'oM', titulo: 'Off White / M' }, { id: 'pM', titulo: 'Preto / M' }] };
ok('Tatiane resolve sozinha no PP', resolverTroca(TATI, [linha, uni]).itens.map(i => [i.line_id, i.nova_variante_id, i.nova_variante]), [['L1', 'vPP', 'PP']]);
ok('mantém a cor', resolverTroca({ ...TATI, produtos: 'Macaquinho Amplo Offwhite (G)', obs: 'M' }, [linha, uni]).itens[0].nova_variante_id, 'oM');
ok('tamanho que não existe pede escolha', !!resolverTroca({ ...TATI, obs: 'GG' }, [linha]).motivo, true);
ok('duas peças no card pede escolha', resolverTroca({ obs: 'M', produtos: 'Macaquinho (Off White / G), Calça (Preto / G)' }, [uni]).motivo, 'o card tem mais de uma peça');
ok('separa peças sem quebrar o parêntese', pecasDoCard('2x Calça (Preto / G), Cropped (M)'), ['Calça (Preto / G)', 'Cropped (M)']);
ok('duas linhas iguais no pedido não decide', acharLinha('Calça Preto (M)', [{ titulo: 'Calça', variante: 'Preto / M' }, { titulo: 'Calça', variante: 'Preto / M' }]), null);

console.log('\n3) Quem entra na vez');
const agora = Date.now();
const entra = t => candidatos([t], agora).length;
ok('sem pedido entra; com pedido, fechado, recusado ou reenviado não', [TATI, { ...TATI, pedido_troca: '#1' }, { ...TATI, status: 'resolvido' }, { ...TATI, recusada_em: 'x' }, { ...TATI, codigo_reenvio: 'AA' }].map(entra), [1, 0, 0, 0, 0]);
ok('quem acabou de ser tentado espera', entra({ ...TATI, troca_tentativa_em: new Date(agora - 60000).toISOString() }), 0);
ok('esperando escolha só volta se o card mudar', [entra({ ...ALINE, troca_escolher_de: assinatura(ALINE) }), entra({ ...ALINE, obs: 'G', troca_escolher_de: assinatura(ALINE) })], [0, 1]);
ok('portal que falhou também é refeito', entra({ id: 'p', portal_id: 'troca-portal:1-a', status: 'pendente', erro_pedido_troca: 'x' }), 1);
ok('nota não diz que veio do portal', /pela aba TROCAS/.test(montarRascunho({ original: { name: '#7306' }, itens: [{ nova_variante_id: 'v' }], protocolo: 'C1', origem: 'painel' }).note), true);

console.log('\n4) Endpoint inteiro, com Shopify e Supabase falsos');
async function rodar(itens, { dela = [], disputa = false } = {}) {
  const est = { dados: { itens: structuredClone(itens) }, v: 1, criados: [] };
  const resp = o => ({ ok: true, status: 200, json: async () => structuredClone(o) });
  const orig = { id: 'gid://shopify/Order/1', name: '#7306', createdAt: '2026-04-06T00:00:00Z', email: 't@x.com', customer: { id: 'gid://shopify/Customer/7' }, shippingAddress: {}, fulfillments: [],
    lineItems: { nodes: [{ id: 'L1', title: 'Vestido Frente Única Longo Preto', variantTitle: 'P', quantity: 1, variant: { id: 'vP' }, product: { variants: { nodes: [{ id: 'vPP', title: 'PP' }, { id: 'vP', title: 'P' }, { id: 'vM', title: 'M' }] } } }] } };
  const antes = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) => {
    if (String(url).includes('supabase')) {
      if (o.method !== 'PATCH') return resp([{ dados: est.dados, updated_at: 'v' + est.v }]);
      if (disputa) { disputa = false; est.v++; }
      if (!String(url).includes('updated_at=eq.v' + est.v)) return resp([]);
      est.dados = JSON.parse(o.body).dados; est.v++;
      return resp([{ id: 'retorno' }]);
    }
    const { query: q, variables: v } = JSON.parse(o.body);
    const d = q.includes('draftOrderCreate') ? (est.criados.push(v.input), { draftOrderCreate: { draftOrder: { id: 'D' }, userErrors: [] } })
      : q.includes('draftOrderComplete') ? { draftOrderComplete: { draftOrder: { order: { id: 'gid://shopify/Order/99', name: '#10500' } }, userErrors: [] } }
      : q.includes('fulfillmentOrderHold(') ? { fulfillmentOrderHold: { userErrors: [] } }
      : q.includes('fulfillmentOrders') ? { order: { fulfillmentOrders: { nodes: [{ id: 'F', status: 'OPEN' }] } } }
      : String(v.q).startsWith('tag:') ? { orders: { nodes: [] } }
      : /customer_id|email:/.test(v.q) ? { orders: { nodes: dela } }
      : { orders: { nodes: [orig] } };
    return resp({ data: d });
  };
  try { est.j = await (await onRequestPost({ env: { SHOPIFY_STORE_DOMAIN: 'x' }, request: { json: async () => ({ acao: 'auto' }) } })).json(); } finally { globalThis.fetch = antes; }
  return est;
}
{
  const e = await rodar([TATI]);
  const t = e.dados.itens[0];
  ok('criou 1 pedido no PP, travado pela tag', [e.criados.length, e.criados[0].lineItems[0].variantId, e.criados[0].tags.includes('troca-aguardando'), e.criados[0].tags.includes('tp-' + protocoloDoCard(TATI).toLowerCase())], [1, 'vPP', true, true]);
  ok('card gravado e com botão conferido (não é manual)', [t.pedido_troca, t.pedido_troca_manual, t.pedido_troca_ausente], ['#10500', false, false]);
  const de = await rodar(e.dados.itens);
  ok('rodar de novo não cria outro', de.criados.length, 0);
}
{
  const e = await rodar([TATI], { disputa: true });
  ok('lista mudou no meio: relê e não perde nem duplica', [e.criados.length, e.dados.itens[0].pedido_troca], [1, '#10500']);
}
{
  const man = { id: 'gid://shopify/Order/50', name: '#8000', createdAt: '2026-05-01T00:00:00Z', email: 't@x.com', customer: { id: 'gid://shopify/Customer/7' }, note: 'TROCA', tags: [], currentTotalPriceSet: { shopMoney: { amount: '0.0' } } };
  ok('já existe um feito à mão: usa ele', await rodar([TATI], { dela: [man] }).then(e => [e.criados.length, e.dados.itens[0].pedido_troca, e.dados.itens[0].pedido_troca_manual]), [0, '#8000', true]);
  ok('troca de OUTRO pedido da cliente não conta', await rodar([TATI], { dela: [{ ...man, tags: ['troca', 'troca-de-9999'] }] }).then(e => e.criados.length), 1);
}
{
  const e = await rodar([{ ...TATI, obs: '' }]);
  ok('sem tamanho: não cria e pede a escolha', [e.criados.length, e.dados.itens[0].troca_escolher], [0, 'o card não diz qual é o tamanho novo']);
}
{
  const main = readFileSync(join(raiz, 'main.js'), 'utf8');
  ok('a tela não manda mais a Marcelly criar', /Marcelly precisa criar/.test(main), false);
  ok('abrir a aba TROCAS dispara a criação', /await trcAutoPedidos\(\)/.test(main), true);
  ok('de hora em hora sem painel aberto', /"acao":"auto"/.test(readFileSync(join(raiz, '.github/workflows/vigia.yml'), 'utf8')), true);
}
console.log(`\n${total - falhas}/${total} verificações passaram`);
process.exit(falhas ? 1 : 0);
