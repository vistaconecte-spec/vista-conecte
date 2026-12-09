/**
 * Devolução dentro dos 7 dias aberta pela Vi (/api/devolucao-vi, 09/12/2026, Vera #9556).
 * Trava: só com o telefone do pedido, só nos 7 dias da entrega real, sem duplicar, frete só no pedido inteiro,
 * e nunca adivinha qual peça volta.
 * Rodar: node tests/devolucao-vi.test.mjs
 */
import { readFileSync } from 'node:fs';
import * as D from '../functions/_devolucao.js';
import { onRequestPost } from '../functions/api/devolucao-vi.js';

let falhas = 0, total = 0;
const ok = (n, real, esp) => { total++; if (JSON.stringify(real) !== JSON.stringify(esp)) { falhas++; console.log(`  ✗ ${n}\n      esperado: ${JSON.stringify(esp)}\n      obtido:   ${JSON.stringify(real)}`); } else console.log(`  ✓ ${n}`); };
const li = (id, title, variantTitle, valor, quantity = 1) => ({ id, title, variantTitle, quantity, currentQuantity: quantity, variant: { id: 'v' + id }, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: String(valor) } } });
const pedido = (extra = {}) => ({ name: '#9556', phone: '+55 77 99902-4275', cancelledAt: null, displayFinancialStatus: 'PAID', shippingAddress: { name: 'Teste' },
  shippingLines: { nodes: [{ discountedPriceSet: { shopMoney: { amount: '25.55' } } }] },
  fulfillments: [{ createdAt: '2026-11-16T16:00:00Z', status: 'SUCCESS', trackingInfo: [{ number: '7AUONCP4' }] }], returns: { nodes: [] },
  lineItems: { nodes: [li('a', 'Macacão Amplo', 'Marsala / P', 175)] }, ...extra });
const duas = { lineItems: { nodes: [li('a', 'Macacão Amplo', 'Marsala / P', 175), li('b', 'Regata Oversized', 'Preto / P', 50)] } };
const m = (o = {}, p = {}) => D.montarDevolucao({ order: pedido(p), telefone: '557799024275', agora: new Date('2026-11-27T16:00:00Z'), ...o });

console.log('\nDevolução aberta pela Vi');
ok('pedido inteiro volta com o frete (Vera: 200,55)', [m().ok, m().valor, m().frete, m().itens[0].tipo], [true, 200.55, 25.55, 'devolucao']);
ok('telefone de outra pessoa não abre', m({ telefone: '5548999999999' }).motivo, 'telefone_nao_confere');
ok('pedido sem telefone também não abre', m({}, { phone: null }).motivo, 'telefone_nao_confere');
ok('depois dos 7 dias não abre', m({ agora: new Date('2026-12-20T12:00:00Z') }).motivo, 'fora_dos_7_dias');
ok('vale o dia real da entrega quando a Frenet sabe', D.montarDevolucao({ order: D.comEntregaReal(pedido(), { '7AUONCP4': { entregue_em: '2026-11-18T12:00:00Z' } }), telefone: '557799024275', agora: new Date('2026-11-27T16:00:00Z') }).motivo, 'fora_dos_7_dias');
ok('entrega sem data ("sim") usa a estimativa', D.comEntregaReal(pedido(), { '7AUONCP4': { entregue_em: 'sim' } }).fulfillments[0].deliveredAt, undefined);
ok('ainda não enviado não abre', m({}, { fulfillments: [] }).motivo, 'nao_enviado');
ok('pedido já estornado em parte fica com a equipe', m({}, { displayFinancialStatus: 'PARTIALLY_REFUNDED' }).motivo, 'pagamento_nao_confere');
ok('pedido de troca de R$ 0 não abre', m({}, { lineItems: { nodes: [li('a', 'X', 'P', 0)] } }).motivo, 'pedido_sem_valor');
ok('já está na aba Devoluções: não duplica', m({ abertas: [{ pecas: '1× Macacão — pedido #9556' }] }).motivo, 'ja_registrada');
ok('devolução antiga já concluída não trava', m({ abertas: [{ pecas: 'pedido #9556', etapa: 'concluido' }] }).ok, true);
ok('número parecido não confunde', m({ abertas: [{ pecas: 'pedido #19556' }] }).ok, true);
ok('já pedida pelo portal: não duplica', m({ docs: [{ itens: [{ line_id: 'a', qtd: 1 }] }] }).motivo, 'ja_registrada');
ok('duas peças e ela não disse qual: pergunta', m({}, duas).motivo, 'qual_peca');
ok('peça que não dá para reconhecer: pergunta', m({ pecas: ['vestido'] }, duas).motivo, 'qual_peca');
ok('uma de duas: sem o frete', (r => [r.valor, r.frete, r.itens.length])(m({ pecas: ['macacão marsala P'] }, duas)), [175, 0, 1]);
ok('tudo: soma as duas e o frete', (r => [r.valor, r.itens.length])(m({ pecas: ['tudo'] }, duas)), [250.55, 2]);
ok('citou as duas pelo nome: também leva o frete', m({ pecas: ['macacão', 'regata preta P', 'regata'].slice(0, 1).concat('regata') }, duas).valor, 250.55);
ok('duas unidades da mesma peça: pergunta quantas', m({ pecas: ['macacão'] }, { lineItems: { nodes: [li('a', 'Macacão Amplo', 'Marsala / P', 175, 2)] } }).motivo, 'qual_peca');

// Endpoint: chave, simulação e gravação
const env = { PREVISAO_KEY: 'chave', SHOPIFY_STORE_DOMAIN: 'x', SHOPIFY_ADMIN_TOKEN: 't' };
const gravadas = [];
const agora = Date.now();
globalThis.fetch = async (url, o = {}) => {
  const r = b => new Response(JSON.stringify(b), { status: 200 });
  if (String(url).includes('graphql')) return r({ data: { orders: { nodes: [pedido({ fulfillments: [{ createdAt: new Date(agora - 5 * 864e5).toISOString(), status: 'SUCCESS' }] })] } } });
  if (o.method === 'POST') { gravadas.push(JSON.parse(o.body)); return new Response(null, { status: 201 }); }
  return r([]);
};
const chamar = async b => { const r = await onRequestPost({ env, request: new Request('https://x/', { method: 'POST', body: JSON.stringify(b) }) }); return [r.status, await r.json()]; };
ok('sem a chave não passa', (await chamar({ pedido: '9556', telefone: '557799024275' }))[0], 401);
ok('simular não grava', [(await chamar({ k: 'chave', pedido: '9556', telefone: '557799024275', simular: true }))[1].ok, gravadas.length], [true, 0]);
const [, feito] = await chamar({ k: 'chave', pedido: '#9556', telefone: '557799024275', motivo: 'não deu certo' });
ok('grava uma linha do portal, com o frete e sem telefone', [feito.ok, 'valor' in feito, gravadas.length, gravadas[0].dados.frete_devolver, gravadas[0].dados.origem, /4275/.test(JSON.stringify(gravadas[0]))], [true, false, 1, 25.55, 'vi', false]);

// O painel soma o frete uma vez só
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const a = main.indexOf("const PORTAL_PREFIXO = 'troca-portal:'"), b = main.indexOf('// Pedido de troca de R$ 0 que o portal criou');
const { portalParaListas } = new Function(`const RET_TAMANHOS = [];\nfunction portalPedidoTroca(){return {};}\n${main.slice(a, b)}\nreturn { portalParaListas };`)();
const est = portalParaListas([{ ...gravadas[0].dados, itens: m({ pecas: ['tudo'] }, duas).itens }]).est;
ok('painel: frete só na primeira peça', [est.map(x => x.valor), est[0].forma, /com o frete de R\$ 25,55/.test(est[0].motivo), /frete/.test(est[1].motivo)], [[200.55, 50], 'devolucao', true, false]);

console.log(`\n${total - falhas}/${total} passaram`);
process.exit(falhas ? 1 : 0);
