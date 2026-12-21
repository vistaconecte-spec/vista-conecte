/**
 * Testes da aba VENDAS (rascunhos da Shopify) e da PRIORIDADE DE LIBERACAO do SAC.
 *
 * POR QUE ISTO EXISTE: pedidos da dona no grupo Sac/Expedicao em 11/09/2026:
 *   - "criar uma aba vendas da Marcelly, puxar os pedidos criados em rascunho; nao puxar os
 *     pedidos com valor R$ 0 (sao trocas)";
 *   - "criar uma prioridade no sac de liberacao dos pedidos com ocorrencia de clientes,
 *     casos mais urgentes de envio" (a planilha antiga escrevia "URGENTE//" no motivo).
 *
 * Rodar:  node tests/vendas-prioridade.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(raiz, 'main.js'), 'utf8');
const html = readFileSync(join(raiz, 'index.html'), 'utf8');
const api  = await import(pathToFileURL(join(raiz, 'functions', 'api', 'shopify-rascunhos.js')).href);

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  X ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ok ${nome}`);
}

console.log('\n1) Rascunho de R$ 0 e troca: fica fora da conta, mas a tela sabe que existe');
{
  const drafts = [
    { id: 1, name: '#D2750', created_at: '2026-09-10T14:05:00-03:00', status: 'completed', total_price: '548.75', order_id: 901, customer: { first_name: 'Isabelle', last_name: 'Ferreira' }, line_items: [{ quantity: 1, title: 'Macaquinho Amplo', variant_title: 'Preto / M' }] },
    { id: 2, name: '#D2748', created_at: '2026-09-10T10:30:00-03:00', status: 'completed', total_price: '0.00',   order_id: 902, customer: { first_name: 'Leticia' }, line_items: [] },
    { id: 3, name: '#D2752', created_at: '2026-09-11T09:00:00-03:00', status: 'open',      total_price: '199.00', order_id: null, customer: null, shipping_address: { name: 'Ana' }, line_items: [] },
    { id: 4, name: '#D2600', created_at: '2026-08-30T09:00:00-03:00', status: 'completed', total_price: '300.00', order_id: 903, customer: { first_name: 'Fora' }, line_items: [] },
  ];
  const pedidos = { '901': { name: '#9048', financial_status: 'paid', fulfillment_status: null, cancelled_at: null } };
  const r = api.montarLista(drafts, pedidos, '2026-09-01', '2026-09-30');
  ok('so os do periodo e com valor entram', r.rascunhos.map(x => x.numero), ['#D2752', '#D2750']);
  ok('a troca de R$ 0 e contada a parte', r.ocultos_zero, 1);
  ok('total soma so o que vale', r.total, 747.75);
  ok('o rascunho concluido traz o pedido gerado', r.rascunhos[1].pedido, { id: 901, numero: '#9048', pago: true, enviado: false, cancelado: false });
  ok('o aberto nao tem pedido', r.rascunhos[0].pedido, null);
  ok('cliente sai do endereco quando nao ha cadastro', r.rascunhos[0].cliente, 'Ana');
  ok('mais novo primeiro', r.rascunhos[0].criado_em > r.rascunhos[1].criado_em, true);
  // pedido que a Vi fechou no WhatsApp (tag vi-whatsapp, 03/12/2026) nao e venda da Marcelly
  const comVi = [...drafts, { id: 5, name: '#D2900', created_at: '2026-09-12T09:00:00-03:00', status: 'completed', total_price: '180.00', order_id: 904, tags: 'vi-whatsapp', line_items: [] }];
  ok('pedido da Vi fica fora da comissao', api.montarLista(comVi, pedidos, '2026-09-01', '2026-09-30').total, 747.75);
  ok('tag parecida nao some', api.ehPedidoDaVi({ tags: 'vi-whatsapp-teste, outra' }), false);
}

console.log('\n2) A leitura da Shopify segue a paginacao e usa updated_at_min');
{
  const chamadas = [];
  const fetchFalso = async (url) => {
    chamadas.push(url);
    const pag2 = url.includes('page_info=xyz');
    return {
      ok: true,
      json: async () => ({ draft_orders: [{ id: pag2 ? 2 : 1 }] }),
      headers: { get: h => (h === 'link' && !pag2) ? '<https://loja/admin/api/2024-04/draft_orders.json?limit=250&page_info=xyz>; rel="next"' : null },
    };
  };
  const lista = await api.listarRascunhos('loja', 'tok', '2026-09-01T00:00:00-03:00', fetchFalso);
  ok('duas paginas viraram uma lista', lista.map(x => x.id), [1, 2]);
  ok('a primeira chamada filtra por updated_at_min', /updated_at_min=2026-09-01/.test(chamadas[0]), true);
  ok('a segunda segue o Link', /page_info=xyz/.test(chamadas[1]), true);
}

console.log('\n3) A tela VENDAS existe e e so leitura');
// 21/12/2026: a Marcelly saiu e a pílula Vendas (comissão dela) foi tirada do ATENDIMENTO. As funções vnd* seguem no main.js.
ok('pill Vendas saiu do ATENDIMENTO', /atd-pill-vendas/.test(html), false);
// 'retorno' saiu da lista em 19/10/2026 e 'estorno' em 20/10/2026: troca e devolução ganharam a aba TROCAS E DEVOLUÇÕES
ok('atdShowSub não abre mais vendas', /\['vendas'/.test(main), false);
ok('nada chama a aba que saiu', /sub === 'vendas'/.test(main), false);
ok('a aba le /api/shopify-rascunhos', /fetch\(`\/api\/shopify-rascunhos\?desde=\$\{desde\}&ate=\$\{ate\}`/.test(main), true);
{
  const ini = main.indexOf('function vndPeriodo'), fim = main.indexOf('function retGetConfig');
  ok('nada da aba grava no Supabase', /salvarNuvem|saveLocal/.test(main.slice(ini, fim)), false);
}
ok('a nota explica as trocas de R$ 0 ocultas', /nao entra|não entra/.test(main), true);

console.log('\n3b) Comissao da Marcelly: 5% do total, calculada no sistema');
ok('a taxa e 5%', /const VND_COMISSAO = 0\.05;/.test(main), true);
ok('a métrica da comissão saiu da tela', /id="vnd-comissao"/.test(html), false);
{
  // 01/10/2026: setembro pagou comissao sobre links que a cliente nunca pagou
  const drafts = [
    { id: 1, name: '#D1', created_at: '2026-09-02T10:00:00-03:00', status: 'completed', total_price: '100.00', order_id: 11, line_items: [] },
    { id: 2, name: '#D2', created_at: '2026-09-03T10:00:00-03:00', status: 'open',      total_price: '200.00', order_id: null, line_items: [] },
    { id: 3, name: '#D3', created_at: '2026-09-04T10:00:00-03:00', status: 'completed', total_price: '300.00', order_id: 13, line_items: [] },
    { id: 4, name: '#D4', created_at: '2026-09-05T10:00:00-03:00', status: 'completed', total_price: '400.00', order_id: 14, line_items: [] },
    { id: 5, name: '#D5', created_at: '2026-09-06T10:00:00-03:00', status: 'completed', total_price: '50.00',  order_id: 15, line_items: [] },
  ];
  const pedidos = {
    '11': { name: '#1', financial_status: 'paid', cancelled_at: null },
    '13': { name: '#3', financial_status: 'pending', cancelled_at: null },
    '14': { name: '#4', financial_status: 'paid', cancelled_at: '2026-09-07T00:00:00Z' },
    '15': { name: '#5', financial_status: 'partially_refunded', cancelled_at: null },
  };
  const r = api.montarLista(drafts, pedidos, '2026-09-01', '2026-09-30');
  ok('so venda paga entra no total_pago (aberto, pendente e cancelado ficam fora)', r.total_pago, 150);
  ok('estorno parcial conta como pago', r.rascunhos.find(x => x.numero === '#D5').pedido.pago, true);
  ok('a tela soma so as pagas', /const totalContam = pagas\.reduce/.test(main), true);
}
ok('e sai do total que conta (sem as trocas de R$ 0 e sem o que a dona tirou)', /set\('vnd-comissao', fmtBRL\(totalContam \* VND_COMISSAO\)\);/.test(main), true);

console.log('\n3c) A dona marca o rascunho que nao e venda da Marcelly, e a comissao recalcula');
{
  // Em 11/09/2026 a Marcelly apontou 3 rascunhos de setembro que nao fez. A Shopify nao diz
  // quem criou, entao a excecao e marcada a mao e fica na nuvem (chave vendas-comissao).
  const ini = main.indexOf('const VND_EXCL_KEY'), fim = main.indexOf('function vndPeriodo');
  const trecho = main.slice(ini, fim);
  ok('a lista de excluidos mora na chave vendas-comissao', /const VND_EXCL_KEY = 'vendas-comissao';/.test(main), true);
  ok('marcar grava pela mesclagem (varios aparelhos)', /salvarListaCompartilhada\(VND_EXCL_KEY, 'excluidos', cfg\)/.test(trecho), true);
  ok('desmarcar registra o id em removidos (senao a mesclagem traz de volta)', /cfg\.removidos = \[\.\.\.\(cfg\.removidos \|\| \[\]\), \{ id: String\(id\)/.test(trecho), true);
  ok('a comissao sai so do que conta', /set\('vnd-comissao', fmtBRL\(totalContam \* VND_COMISSAO\)\);/.test(main), true);
  ok('as vendas e o total tambem', /set\('vnd-qtd', pagas\.length\);[\s\S]{0,80}set\('vnd-total', fmtBRL\(totalContam\)\);/.test(main), true);
  ok('a nota diz quais ficaram de fora (sem metrica a mais, a dona nao quis)', /não \$\{fora\.length > 1 \? 'são' : 'é'\} venda da Marcelly/.test(main) && !/id="vnd-fora"/.test(html), true);
  ok('a marcacao e pelo numero do rascunho, com confirmacao (e dinheiro)', /onclick="vndClicouRascunho\('\$\{r\.id\}'\)"/.test(main) && /if \(confirm\(msg\)\) vndToggleComissao\(id\);/.test(main), true);
  ok('sem botao em toda linha', /não é da Marcelly<\/button>/.test(main), false);
}

console.log('\n4) Prioridade: a tela do SAC e o CRM saíram em 30/10/2026 (Bárbara), o URGENTE aparece na Expedição');
ok('sem a pílula e sem a tela do SAC', /atd-pill-sac|atd-sub-sac|id="sac-urgente"|sac-prioridade-card/.test(html), false);
ok('sem o CRM (Kanban)', /atd-pill-kanban|atd-sub-kanban|kb-board/.test(html) || /function kbRender\(/.test(main), false);
ok('atdShowSub sem sac e sem kanban', /'kanban', |'sac', 'vendas'/.test(main), false);
ok('PRONTOS PARA ENVIO mostra o selo URGENTE', /\+ seloUrgente\(p\.urgente\) \+ badgeAtrasado/.test(main), true);
ok('PEDIDOS PARADOS: urgente entra antes dos 15 dias e vai para o topo',
  /\.filter\(p => p\.dias >= PARADO_ATENCAO \|\| p\.urgente\)/.test(main) && /\.sort\(\(a, b\) => \(!!b\.urgente - !!a\.urgente\) \|\| \(b\.dias - a\.dias\)\)/.test(main), true);
ok('urgente resolvido não aparece', /if \(n && t\.urgente && t\.status !== 'resolvido'\) m\.set\(n, t\)/.test(main), true);
{
  const urgFn = new Function('sacGetConfig', main.slice(main.indexOf('function sacUrgentes()'), main.indexOf('const seloUrgente')) + 'return { sacUrgentes, urgenteDoPedido };');
  const { sacUrgentes, urgenteDoPedido } = urgFn(() => ({ tickets: [
    { pedido: '#9127', urgente: true, status: 'pendente', caso: 'ENVIAR SEDEX' },
    { pedido: '9197', urgente: true, status: 'resolvido' },
    { pedido: '9329', urgente: false, status: 'pendente' },
  ] }));
  const urg = sacUrgentes();
  ok('pedido casa com ou sem #', [!!urgenteDoPedido(urg, '9127'), !!urgenteDoPedido(urg, '#9197'), !!urgenteDoPedido(urg, '#9329')], [true, false, false]);
}

console.log(falhas ? `\nX ${falhas} de ${total} falharam\n` : `\n${total}/${total} passaram\n`);
process.exit(falhas ? 1 : 0);
