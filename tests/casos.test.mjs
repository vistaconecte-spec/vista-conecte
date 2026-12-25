/**
 * Testes da aba CASOS (assistente da Marcelly, 19/10/2026).
 *
 * POR QUE ISTO EXISTE: em 19/10/2026 havia casos fechados como "resolvido" sem a ação ter
 * acontecido (652, 654/680, 531, 621). A aba nova só deixa fechar com ação registrada, segura
 * dinheiro para a Bárbara, barra texto fora do tom da loja e, no primeiro dia, não grava nada.
 *
 * Rodar:  node tests/casos.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(raiz, 'main.js'), 'utf8');
const html = readFileSync(join(raiz, 'index.html'), 'utf8');
const mid = readFileSync(join(raiz, 'functions', 'api', '_middleware.js'), 'utf8');
const C = await import(pathToFileURL(join(raiz, 'functions', '_casos.js')).href);
const api = await import(pathToFileURL(join(raiz, 'functions', 'api', 'casos.js')).href);

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  X ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ok ${nome}`);
}

console.log('\n1) Tom da mensagem à cliente');
ok('texto limpo passa', C.problemasDoTexto('Oi Ana, seu pedido sai amanhã com prioridade, te mando o rastreio assim que gerar'), []);
ok('travessão', C.problemasDoTexto('Oi — tudo bem').includes('tem travessão'), true);
ok('hífen solto vira travessão', C.problemasDoTexto('Oi - tudo bem').includes('tem travessão'), true);
ok('palavra com hífen não é travessão', C.problemasDoTexto('Oi, segue o guarda-roupa novo'), []);
ok('dois-pontos', C.problemasDoTexto('Seu pedido: 9186').includes('tem dois-pontos'), true);
ok('link não conta como dois-pontos', C.problemasDoTexto('Segue o link https://vistaconecte.com.br/x'), []);
ok('cancelar', C.problemasDoTexto('Se quiser podemos cancelar').includes('usa a palavra cancelar'), true);
ok('desculpas', C.problemasDoTexto('Pedimos desculpas pela demora').includes('pede desculpas'), true);
ok('etapa da produção', C.problemasDoTexto('Sua peça está na costura').includes('conta etapa da produção'), true);
ok('frase de robô', C.problemasDoTexto('Boa notícia, chegou').includes('frase de robô'), true);
ok('vazio', C.problemasDoTexto('  '), ['texto vazio']);
ok('promete estorno', C.prometeDinheiro('Vou fazer o estorno hoje'), true);
ok('promete frete grátis', C.prometeDinheiro('a troca vai com frete grátis'), true);
ok('não promete dinheiro', C.prometeDinheiro('Seu pedido saiu hoje'), false);

console.log('\n2) Janela de 24h e cliente sem resposta');
const agora = Date.parse('2026-10-19T15:00:00Z');
const h = n => new Date(agora - n * 3600e3).toISOString();
ok('janela aberta', C.janelaAberta([{ role: 'user', created_at: h(3) }], agora).aberta, true);
ok('janela fechada', C.janelaAberta([{ role: 'user', created_at: h(30) }, { role: 'assistant', created_at: h(1) }], agora).aberta, false);
ok('sem mensagem da cliente = fechada', C.janelaAberta([{ role: 'assistant', created_at: h(1) }], agora).aberta, false);
const msgs = [
  { wa_id: '1', role: 'user', texto: 'cadê meu pedido?', created_at: h(5) },
  { wa_id: '2', role: 'user', texto: 'oi', created_at: h(6) }, { wa_id: '2', role: 'assistant', texto: 'Oi!', created_at: h(5) },
  { wa_id: '3', role: 'user', texto: 'Muito obrigada 🙏🏼', created_at: h(5) },
  { wa_id: '4', role: 'user', texto: 'e o rastreio?', created_at: h(0.5) },
  { wa_id: '5', role: 'user', texto: 'quero trocar', created_at: h(4) }, { wa_id: '5', role: 'assistant', texto: '[contexto interno] x', created_at: h(3) },
  { wa_id: '6', role: 'user', texto: '❤️', created_at: h(9) },
];
ok('só quem espera de verdade', C.semResposta(msgs, { agora }).map(x => x.wa_id), ['1', '5']);
// Caso real de 19/10/2026 (Karina, #8893): a Marcelly respondeu e a cliente mandou mais uma 30 s depois.
const karina = [
  { wa_id: 'k', role: 'user', texto: 'Tô merecendo brindes viu???', created_at: '2026-10-19T16:23:44Z' },
  { wa_id: 'k', role: 'operador', texto: 'pode deixar que vou pedir rs', created_at: '2026-10-19T16:24:07Z' },
  { wa_id: 'k', role: 'user', texto: 'pra não ficar com avaliação negativa no Reclame aqui!', created_at: '2026-10-19T16:24:35Z' },
];
const kk = C.semResposta(karina, { agora: Date.parse('2026-10-19T19:30:00Z') })[0];
ok('Karina aparece como conversa em andamento, não sem resposta', kk.situacao.startsWith('conversa em andamento'), true);
ok('diz que foi a equipe e a hora em Brasília', [kk.loja_falou_antes.quem, kk.loja_falou_antes.em_brt, kk.ultima_cliente_brt, kk.equipe_falou_nas_ultimas_24h], ['equipe (atendente humana)', '19/10 13:24', '19/10 13:24', true]);
ok('sem fala da loja continua sem resposta', C.semResposta([{ wa_id: 'z', role: 'user', texto: 'cadê?', created_at: h(5) }], { agora })[0].situacao, 'sem resposta da loja');
ok('conversa vai em horário de Brasília', C.conversaParaAssistente(karina)[1], { quem: 'equipe', em_brt: '19/10 13:24', texto: 'pode deixar que vou pedir rs' });
ok('promessa da Marcelly à Karina é achada com o pedido dela', C.promessasDaEquipe(karina, { agora: Date.parse('2026-10-19T19:30:00Z') }),
  [{ em_brt: '19/10 13:24', equipe_disse: 'pode deixar que vou pedir rs', cliente_tinha_pedido: 'Tô merecendo brindes viu???' }]);
ok('fala da Vi não conta como promessa da equipe', C.promessasDaEquipe([{ role: 'assistant', texto: 'vou verificar', created_at: '2026-10-19T16:00:00Z' }], { agora: Date.parse('2026-10-19T19:30:00Z') }), []);
ok('promessa velha (mais de 7 dias) sai', C.promessasDaEquipe([{ role: 'operador', texto: 'vou ver', created_at: '2026-10-01T16:00:00Z' }], { agora: Date.parse('2026-10-19T19:30:00Z') }), []);
const respKarina = [{ type: 'tool_use', name: 'responder', id: 't1', input: { texto: 'x', acoes: [
  { tipo: 'pedir_aprovacao', texto: 'brinde: pedido' },
  { tipo: 'mensagem', texto: 'Karina, entendo a sua frustração, o pedido está como prioridade' }] } }];
ok('mensagem com frase de robô volta para revisão antes da tela', C.revisarResposta(respKarina), [{ indice: 1, problemas: ['frase de robô'] }]);
ok('só a mensagem à cliente é revisada', C.revisarResposta([{ type: 'tool_use', name: 'responder', id: 't', input: { texto: 'x', acoes: [{ tipo: 'anotar', texto: 'nota: x' }] } }]), []);
ok('tela devolve uma vez e depois mostra o aviso', main.includes('&& !revisou') && main.includes('Ajuste antes de enviar, o texto'), true);
ok('instrução manda tratar promessa da equipe como pendência', /Promessa da equipe é pendência/.test(C.SISTEMA), true);
// Conversa vem da Wati: a etiqueta em PDF da Luiza (#9123) não estava no histórico da Vi.
const wati = [
  { eventType: 'ticket', created: '2026-10-19T19:26:00Z' },
  { eventType: 'message', type: 'document', owner: true, operatorName: 'Vi da Vista Conecte', text: '/data/documents/x.pdf', created: '2026-10-19T14:48:00Z' },
  { eventType: 'message', type: 'text', owner: false, operatorName: 'Vi da Vista Conecte', text: 'entrego nos correios com essa etiqueta?', created: '2026-10-19T14:49:00Z' },
  { eventType: 'message', type: 'text', owner: true, operatorName: 'API Token 1061955', text: 'Pra uva, você quer o M?', created: '2026-10-19T16:16:18Z' },
  { eventType: 'message', type: 'image', owner: false, text: 'Mas o pacote está no meu nome.', created: '2026-10-19T14:33:00Z' },
];
ok('documento da equipe entra na conversa', C.watiParaMsg(wati[1]), { role: 'operador', texto: '[a loja enviou um documento (PDF, etiqueta, comprovante)]', created_at: '2026-10-19T14:48:00Z' });
ok('mensagem pela API é da Vi, pela caixa da Wati é da equipe', [C.watiParaMsg(wati[3]).role, C.watiParaMsg(wati[1]).role, C.watiParaMsg(wati[2]).role], ['assistant', 'operador', 'user']);
ok('imagem da cliente leva a legenda', C.watiParaMsg(wati[4]).texto, '[a cliente enviou uma imagem] Mas o pacote está no meu nome.');
ok('evento de ticket fica de fora', C.watiParaMsg(wati[0]), null);
ok('abrir caso lê o WhatsApp antes do histórico da Vi sozinho', /const doZap = wa \? await conversaWhatsapp/.test(readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8')), true);
// Desde 26/10/2026 a conversa vem do painel (Meta + histórico da Vi, já juntos pelo mesclar do _whatsapp.js).
ok('foto da cliente pela Meta leva a legenda', C.metaParaMsg({ quando: '2026-10-26T14:33:00Z', lado: 'cliente', tipo: 'image', texto: 'Mas o pacote está no meu nome.' }),
  { role: 'user', texto: '[a cliente enviou uma imagem] Mas o pacote está no meu nome.', created_at: '2026-10-26T14:33:00Z' });
ok('documento da equipe pelo painel é da equipe', C.metaParaMsg({ quando: '2026-10-26T14:48:00Z', lado: 'equipe', tipo: 'document', texto: null }),
  { role: 'operador', texto: '[a loja enviou um documento (PDF, etiqueta, comprovante)]', created_at: '2026-10-26T14:48:00Z' });
ok('Vi e template são da loja automática', [C.metaParaMsg({ quando: 'x', lado: 'vi', tipo: 'text', texto: 'Pra uva, você quer o M?' }).role, C.metaParaMsg({ quando: 'x', lado: 'auto', tipo: 'template', texto: '' }).texto],
  ['assistant', '[a loja enviou um template automático]']);
ok('status sem texto fica de fora', C.metaParaMsg({ quando: 'x', lado: 'equipe', tipo: null, texto: null }), null);
ok('agradecimento não é pendência', [C.ehSoAgradecimento('ok obrigada!'), C.ehSoAgradecimento('🙏🏻'), C.ehSoAgradecimento('Eu que agradeço'), C.ehSoAgradecimento('Sim, pode ser o M'), C.ehSoAgradecimento('obrigada, e o rastreio?')], [true, true, true, false, false]);

console.log('\n3) Pedidos citados e prazo de 10 dias úteis');
ok('campo pedido solto + # no resumo', C.numerosDePedido('9142', 'cliente cita #9186 e pedido 9201'), ['9142', '9186', '9201']);
ok('CEP e valor não viram pedido', C.numerosDePedido(null, 'CEP 88010-000, paguei 20190 reais em 12345'), []);
const p = C.prazoDoPedido('2026-10-01T12:00:00-03:00', Date.parse('2026-10-19T12:00:00-03:00'));
ok('dias úteis contam sem feriado de 12/10', p.dias_uteis_desde_pagamento, 11);
ok('passou do prazo', p.passou_do_prazo, true);
const e = C.prazoDoPedido('2026-09-22T17:25:37-03:00', Date.now(), '2026-10-02T10:00:00-03:00');
ok('enviado conta até a etiqueta', [e.dias_uteis_ate_envio, e.saiu_no_prazo], [8, true]);

console.log('\n3b) Voucher no valor pago (regra da Bárbara, 19/10/2026)');
ok('desconto rateado na linha sai do valor (pedido #9250 real)', C.pagoPorItem({ title: 'Calça Pantalona', variant_title: 'Uva / G', price: '169.00', quantity: 1, discount_allocations: [{ amount: '33.05' }] }),
  { item: '1x Calça Pantalona (Uva / G)', preco_cheio: 169, desconto: 33.05, pago: 135.95, pago_por_peca: 135.95 });
ok('duas unidades dividem o pago por peça', C.pagoPorItem({ title: 'Top', price: '59.90', quantity: 2, discount_allocations: [{ amount: '10.00' }, { amount: '1.80' }] }).pago_por_peca, 54);
ok('sem desconto paga o cheio', C.pagoPorItem({ title: 'Saia', price: '159.00', quantity: 1 }).pago, 159);
ok('mensagem de voucher no valor pago não é barrada', C.prometeDinheiro('Lais, seu voucher fica em R$ 135,95, que é o valor que você pagou com o desconto'), false);
ok('estorno continua barrado mesmo falando de voucher', C.prometeDinheiro('em vez do voucher faço o estorno'), true);
ok('desconto sem voucher continua barrado', C.prometeDinheiro('te dou 10% de desconto na próxima'), true);
ok('voucher no valor pago é da Marcelly, acima vai para a Bárbara', /Voucher no valor pago a Marcelly faz sozinha/.test(C.SISTEMA) && /voucher acima do valor pago/.test(C.SISTEMA), true);
ok('instrução manda voucher no valor pago', /Voucher de troca ou devolução é sempre no valor que a cliente PAGOU/.test(C.SISTEMA), true);
ok('instrução manda anotar e fechar o que foi resolvido por fora', /Resolvido por fora/.test(C.SISTEMA), true);

console.log('\n4) Só fecha com ação feita, e dinheiro espera a Bárbara');
const log = { acoes: [], aprovacoes: [] };
ok('sem ação não fecha', C.podeFechar(652, log).ok, false);
log.acoes.push({ caso_id: 652, tipo: 'fechar' });
ok('fechar não conta como ação', C.podeFechar(652, log).ok, false);
log.acoes.push({ caso_id: 652, tipo: 'mensagem' });
ok('com mensagem enviada fecha', C.podeFechar(652, log).ok, true);
log.aprovacoes.push({ caso_id: 652, status: 'pendente' });
ok('dinheiro pendente segura', C.podeFechar(652, log), { ok: false, motivo: 'tem pedido esperando a decisão da Bárbara' });
log.aprovacoes[0].status = 'aprovado';
ok('aprovado e não feito segura', C.podeFechar(652, log).ok, false);
ok('aprovado libera mensagem com dinheiro', C.aprovacaoLiberada(652, log), true);
log.aprovacoes[0].status = 'feito';
ok('feito libera', C.podeFechar(652, log).ok, true);
ok('outro caso não herda', C.aprovacaoLiberada(531, log), false);

console.log('\n5) Ferramentas no formato estrito');
const semFolga = o => o.type !== 'object' || (o.additionalProperties === false
  && JSON.stringify(Object.keys(o.properties).sort()) === JSON.stringify([...(o.required || [])].sort())
  && Object.values(o.properties).every(v => semFolga(v.items || v)));
ok('todo objeto fecha e exige todos os campos', C.FERRAMENTAS.every(f => f.strict && semFolga(f.input_schema)), true);
ok('responder existe', C.FERRAMENTAS.some(f => f.name === 'responder'), true);
ok('servidor e tela cobrem as ferramentas', [...C.FERRAMENTAS_SERVIDOR, ...C.FERRAMENTAS_TELA, 'responder'].sort(), C.FERRAMENTAS.map(f => f.name).sort());
ok('modelo escolhido pela Bárbara', C.MODELO, 'claude-haiku-5-5');
ok('prompt sem frase pronta para a cliente', /Oi,? [A-Z]|Olá,? [A-Z]/.test(C.SISTEMA), false);

console.log('\n6) Modo só leitura não envia nem grava nada');
ok('botões liberados pela Bárbara em 19/10/2026', C.SO_LEITURA, false);
ok('trava de emergência pela variável CASOS_SO_LEITURA', [C.soLeitura({ CASOS_SO_LEITURA: '1' }), C.soLeitura({ CASOS_SO_LEITURA: 'sim' }), C.soLeitura({}), C.soLeitura(undefined)], [true, true, false, false]);
const chamadas = [];
globalThis.fetch = async (url, init = {}) => {
  const m = (init.method || 'GET').toUpperCase();
  chamadas.push(m + ' ' + String(url).split('?')[0]);
  const j = o => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (/wati_sac_casos/.test(url)) return j([{ id: 658, wa_id: '5511999990000', nome: 'Priscilla C', pedido: '9142', resumo: 'x', status: 'aberto' }]);
  if (/wati_ia_mensagens/.test(url)) return j([{ role: 'user', created_at: new Date(Date.now() - 3600e3).toISOString() }]);
  if (/vc_modelos/.test(url)) return j([{ dados: { acoes: [{ caso_id: 658, tipo: 'mensagem' }], aprovacoes: [] }, updated_at: '2026-10-19T10:00:00Z' }]);
  return j({});
};
const env = { SUPABASE_SERVICE_ROLE_KEY: 'x', META_ACCESS_TOKEN: 'x', SHOPIFY_STORE_DOMAIN: 'x', SHOPIFY_ADMIN_TOKEN: 'x', CASOS_AVISO_WA: '5548000000000', CASOS_SO_LEITURA: '1' };
const r1 = await api._interno.executar(env, { tipo: 'mensagem', caso_id: 658, texto: 'Oi Priscilla, seu pedido já saiu e te mando o rastreio' });
ok('mensagem só simula', [r1.ok, r1.so_leitura, /janela de 24h aberta/.test(r1.simulacao)], [false, true, true]);
const r2 = await api._interno.executar(env, { tipo: 'mensagem', caso_id: 658, texto: 'Pedimos desculpas: vamos cancelar' });
ok('texto fora do tom é barrado antes', /desculpas/.test(r2.erro) && /dois-pontos/.test(r2.erro) && /cancelar/.test(r2.erro), true);
const r3 = await api._interno.executar(env, { tipo: 'mensagem', caso_id: 658, texto: 'Vou fazer o estorno hoje' });
ok('promessa de dinheiro sem aprovação é barrada', /aprovação da Bárbara/.test(r3.erro), true);
const r4 = await api._interno.executar(env, { tipo: 'fechar', caso_id: 658 });
ok('fechar com ação feita só simula', [r4.ok, r4.so_leitura], [false, true]);
const r5 = await api._interno.executar(env, { tipo: 'pedir_aprovacao', caso_id: 658, categoria: 'estorno', valor: 303.99, texto: 'cliente desistiu' });
ok('pedido de dinheiro só simula e mostra o aviso', [r5.so_leitura, /R\$ 303,99/.test(r5.aviso)], [true, true]);
ok('aviso à Bárbara sem dois-pontos', r5.aviso.includes(':'), false);
await api._interno.executar(env, { tipo: 'urgente', caso_id: 658, pedido: '9142' });
await api._interno.executar(env, { tipo: 'anotar', caso_id: 658, pedido: '9142', texto: 'NÃO ESTORNAR' });
ok('nenhuma escrita saiu em só leitura', chamadas.filter(c => !c.startsWith('GET')), []);

console.log('\n6b) Liberado: cada botão faz só o que diz');
const vivas = [];
const enviosMeta = [];
let logAtual = { acoes: [], aprovacoes: [] };
globalThis.fetch = async (url, init = {}) => {
  const m = (init.method || 'GET').toUpperCase(), u = String(url);
  vivas.push(m + ' ' + u.split('?')[0].replace(/^https:\/\/[^/]+/, '') + (/vc_modelos|wati_sac_casos/.test(u) && m !== 'GET' ? ' ' + String(init.body || '').slice(0, 60) : ''));
  const j = o => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (/graph\.facebook\.com\/.*\/messages$/.test(u.split('?')[0])) { enviosMeta.push(JSON.parse(init.body)); return j({ messages: [{ id: 'wamid.T' + enviosMeta.length }] }); }
  if (/graph\.facebook\.com\/.*\/media$/.test(u.split('?')[0])) return j({ id: '771' });
  if (/message_templates/.test(u)) return j({ data: [
    { name: 'continuidade_solicitacao_v1', language: 'pt_BR', status: 'APPROVED', components: [{ type: 'BODY', text: 'Olá, {{1}}! Estamos dando continuidade à sua solicitação: {{2}}.' }] },
    { name: 'alerta_interno_vi', language: 'pt_BR', status: 'APPROVED', components: [{ type: 'BODY', text: 'Alerta do sistema Vi (Vista Conecte): {{1}}' }] }] });
  if (/wa_mensagens/.test(u) && m === 'GET') return j([]);
  if (/wati_sac_casos/.test(u) && m === 'GET') return j([{ id: 658, wa_id: '5511999990000', nome: 'Priscilla C', pedido: '9142', resumo: 'x', status: 'aberto' }]);
  if (/wati_ia_mensagens/.test(u) && m === 'GET') return j([{ role: 'user', created_at: new Date(Date.now() - 3600e3).toISOString() }]);
  if (/vc_modelos/.test(u) && m === 'GET') return j([{ dados: JSON.parse(JSON.stringify(logAtual)), updated_at: '2026-10-19T10:00:00Z' }]);
  if (/vc_modelos/.test(u) && m === 'PATCH') { logAtual = JSON.parse(init.body).dados; return j([{ id: 'casos-log' }]); }
  return new Response('', { status: 201 });
};
const envVivo = { ...env, CASOS_SO_LEITURA: '' };
const f0 = await api._interno.executar(envVivo, { tipo: 'fechar', caso_id: 658 });
ok('fechar sem ação continua barrado', [f0.ok, vivas.some(c => !c.startsWith('GET'))], [false, false]);
vivas.length = 0;
const v1 = await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: 'Oi Priscilla, seu pedido já saiu e te mando o rastreio' });
ok('mensagem enviada na janela aberta', [v1.ok, v1.feito], [true, 'mensagem enviada']);
ok('envio, histórico da Vi e registro, nessa ordem', vivas.filter(c => !c.startsWith('GET')).map(c => c.split(' ').slice(0, 2).join(' ')),
  ['POST /v23.0/910542668806764/messages', 'POST /rest/v1/wati_ia_mensagens', 'PATCH /rest/v1/vc_modelos']);
ok('sai pela Meta, para a cliente, pela conta 925', [enviosMeta[0].to, enviosMeta[0].type, enviosMeta[0].messaging_account_id], ['5511999990000', 'text', '925433550103556']);
ok('registro guarda a mensagem do caso', logAtual.acoes.map(a => [a.caso_id, a.tipo, a.via]), [[658, 'mensagem', 'sessao']]);
vivas.length = 0;
const v2 = await api._interno.executar(envVivo, { tipo: 'fechar', caso_id: 658 });
ok('com a mensagem registrada o caso fecha', v2.ok, true);
ok('fechar grava status resolvido', vivas.some(c => c.startsWith('PATCH /rest/v1/wati_sac_casos {"status":"resolvido"')), true);
vivas.length = 0;
const v3 = await api._interno.executar(envVivo, { tipo: 'pedir_aprovacao', caso_id: 658, categoria: 'estorno', valor: 303.99, texto: 'cliente desistiu' });
ok('pedido de dinheiro entra na fila', [v3.ok, logAtual.aprovacoes.length, logAtual.aprovacoes[0] && logAtual.aprovacoes[0].status], [true, 1, 'pendente']);
const aviso = enviosMeta[enviosMeta.length - 1];
ok('e avisa a Bárbara pelo template da Meta', [/avisada no WhatsApp/.test(v3.feito), aviso.to, aviso.template && aviso.template.name], [true, '5548000000000', 'alerta_interno_vi']);
ok('com dinheiro pendente o caso não fecha', (await api._interno.executar(envVivo, { tipo: 'fechar', caso_id: 658 })).ok, false);

console.log('\n6c) Etiqueta em PDF pelo cartão (pedido da Marcelly, 19/10/2026)');
const pdf = new File(['%PDF-1.1 teste'], 'etiqueta-9250.pdf', { type: 'application/pdf' });
vivas.length = 0;
const a1 = await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: 'Segue a etiqueta, Priscilla', arquivo: pdf });
const doc = enviosMeta[enviosMeta.length - 1];
ok('arquivo vai pela Meta com a legenda', [a1.ok, a1.feito, vivas.some(c => c.startsWith('POST /v23.0/910542668806764/media')), doc.type, doc.document && doc.document.id, doc.document && doc.document.caption],
  [true, 'arquivo enviado', true, 'document', '771', 'Segue a etiqueta, Priscilla']);
ok('registro diz que foi arquivo', logAtual.acoes[logAtual.acoes.length - 1].via, 'arquivo');
const a2 = await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: '', arquivo: pdf });
ok('arquivo sem texto também vai', a2.ok, true);
const grande = { size: 6 * 1024 * 1024, name: 'grande.pdf' };
ok('arquivo acima de 5 MB é recusado', /grande demais/.test((await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: 'x', arquivo: grande })).erro), true);
const fetchAntes = globalThis.fetch;
globalThis.fetch = async (url, init) => /wati_ia_mensagens/.test(String(url)) && (!init || !init.method || init.method === 'GET')
  ? new Response(JSON.stringify([{ role: 'user', created_at: '2026-10-10T10:00:00Z' }]), { status: 200 }) : fetchAntes(url, init);
const a3 = await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: 'segue', assunto: 'etiqueta', arquivo: pdf });
ok('janela fechada: arquivo não vai e explica o caminho', /janela de 24h fechou e arquivo não vai por template/.test(a3.erro), true);
const a4 = await api._interno.executar(envVivo, { tipo: 'mensagem', caso_id: 658, texto: 'segue', assunto: 'a troca do pedido 9142' });
const tpl = enviosMeta[enviosMeta.length - 1].template || {};
ok('janela fechada: vai o template de continuidade pela Meta', [a4.feito, tpl.name, (tpl.components || [])[0] && tpl.components[0].parameters.map(p => p.text)],
  ['template de continuidade enviado', 'continuidade_solicitacao_v1', ['Priscilla', 'a troca do pedido 9142']]);
ok('o histórico da Vi recebe o texto do template', /continuidade à sua solicitação: a troca do pedido 9142/.test(logAtual.acoes[logAtual.acoes.length - 1].texto), true);
globalThis.fetch = fetchAntes;
const fd = new FormData();
fd.append('acao', 'executar'); fd.append('tipo', 'mensagem'); fd.append('caso_id', '658'); fd.append('texto', 'Segue a etiqueta'); fd.append('arquivo', pdf, 'etiqueta-9250.pdf');
const rq = await api.onRequestPost({ request: new Request('https://x/api/casos', { method: 'POST', body: fd }), env: { ...env, CASOS_SO_LEITURA: '1' } });
const rqj = await rq.json();
ok('cartão com arquivo chega como multipart e é entendido', [rqj.so_leitura, /etiqueta-9250\.pdf/.test(rqj.simulacao || '')], [true, true]);
ok('tela manda o arquivo junto do cartão', main.includes("fd.append('arquivo', arq, arq.name)") && main.includes('data-c="arquivo" type="file"'), true);
ok('instrução diz que dá para anexar a etiqueta e que a primeira troca é gratuita', /anexar arquivo/.test(C.SISTEMA) && /primeira troca da cliente é gratuita em até 7 dias/.test(C.SISTEMA), true);

console.log('\n7) Tela abre vazia e a rota nasce protegida');
ok('pílula Casos no Atendimento', html.includes(`atdShowSub('casos')`) && html.includes('id="atd-sub-casos"'), true);
const abrir = main.slice(main.indexOf('async function csAbrir'), main.indexOf('function csRenderTopo'));
ok('abrir a aba não chama a IA', /assistente|ferramenta/.test(abrir.replace(/\/\/.*$/gm, '')), false);
ok('abrir a aba só pede o estado', abrir.includes("/api/casos?estado=1"), true);
ok('blocos da IA voltam sem edição', main.includes("csMsgs.push({ role: 'assistant', content: d.content })"), true);
const csEsc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const csMd = new Function('csEsc', main.slice(main.indexOf('function csMd'), main.indexOf('function csBolha')) + '; return csMd;')(csEsc);
ok('negrito e tópicos viram formatação', csMd('**Fazer agora**\n- **Karina**, #8893 parado\n- outra'),
  '<div><b>Fazer agora</b></div><ul style="margin:2px 0 8px;padding-left:20px"><li style="margin:3px 0"><b>Karina</b>, #8893 parado</li><li style="margin:3px 0">outra</li></ul>');
ok('passos numerados viram lista', /<ol[^>]*><li[^>]*>abrir<\/li><li[^>]*>mandar<\/li><\/ol>/.test(csMd('1. abrir\n2. mandar')), true);
ok('texto da cliente não vira HTML', csMd('- <img src=x onerror=alert(1)> **oi**').includes('<img'), false);
ok('bolha do assistente usa a formatação', main.includes("div.innerHTML = csCartaoStatus(status, ultimo) + csMd(texto)"), true);
ok('instrução pede tópicos e próximo passo', /sempre em tópicos/.test(C.SISTEMA) && /próximo passo concreto/.test(C.SISTEMA), true);
console.log('\n7b) Conversa não some quando a página recarrega');
ok('abrir a aba redesenha a conversa salva antes de mostrar vazio', main.includes("!chat.children.length && !csRestaurar()"), true);
ok('cada fala e cada botão salvam no aparelho', main.includes('csSalvar();\n}\n\n// Guarda o resultado de um botão') && main.includes('guardar(true)'), true);
ok('vale para o dia (no seguinte começa limpa)', main.includes("g.dia !== csHoje()"), true);
ok('Nova conversa apaga o que estava salvo', /csBolhas = \[\];\n  try \{ localStorage\.removeItem\(CS_GUARDA\)/.test(main), true);
const sanear = new Function('msgs', 'pend', `let csMsgs = msgs, csPendentes = pend;\n${main.slice(main.indexOf('function csSanear()'), main.indexOf('function csRestaurar()'))}\ncsSanear(); return csPendentes;`);
const interrompida = [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }, { role: 'assistant', content: [
  { type: 'thinking', thinking: '' }, { type: 'tool_use', id: 'a', name: 'abrir_caso', input: {} }, { type: 'tool_use', id: 'b', name: 'responder', input: {} }] }];
ok('recarga no meio da volta fecha os pedidos de ferramenta', sanear(interrompida, []).map(r => [r.tool_use_id, !!r.is_error]), [['a', true], ['b', false]]);
ok('conversa em ordem não é mexida', sanear([{ role: 'user', content: [] }], []), []);
ok('pendentes já guardados ficam como estão', sanear(interrompida, [{ type: 'tool_result', tool_use_id: 'b', content: 'mostrado à Marcelly' }]).length, 1);

console.log('\n8) Status da peça e troca de etiqueta (mesmo cálculo do card LIBERAR TROCANDO A ETIQUETA)');
const fn = nome => { const i = main.indexOf(`function ${nome}(`); return main.slice(i, main.indexOf('\n}\n', i) + 2); };
const fabrica = new Function('window', 'MODELOS', 'sacGetConfig', 'producaoDaPeca', 'tamanhosDe', 'diasDesde', 'SEM_TROCA_ETIQUETA',
  ['modeloAceitaTrocaEtiqueta', 'planejarTrocaEtiqueta', 'csOutrasCores', 'csSituacaoProducao', 'csProducaoCurta', 'csEnriquecer'].map(fn).join('\n')
  + '\nreturn { csSituacaoProducao, csProducaoCurta, csEnriquecer };');
const MOD = { 'vestido-amplo': { nome: 'Vestido Amplo', tamanhos: ['PP', 'P', 'M', 'G', 'GG'], aberto: { Marrom: [0, 0, 1, 0, 0] } },
  'macaquinho-amplo': { nome: 'Macaquinho Amplo', tamanhos: ['PP', 'P', 'M', 'G', 'GG'], aberto: { Preto: [0, 1, 0, 0, 0] } } };
const ped = (numero, key, cor, tam) => ({ numero, data: '2026-10-01', faltas: [{ key, cor, tam, qtd: 1, falta: 1 }], reqs: [{ key, cor, tam, qtd: 1 }] });
const win = {
  _prontosEnvio: [{ numero: '#9300' }],
  _pedidosPendentes: [ped('#9210', 'vestido-amplo', 'Marrom', 2), ped('#9194', 'macaquinho-amplo', 'Preto', 1)],
  _estoqueLivre: { 'vestido-amplo': { Marrom: [0, 0, 0, 1, 0] }, 'macaquinho-amplo': { Preto: [0, 0, 1, 0, 0] } },
  _estoqueBruto: { 'vestido-amplo': { Marrom: [0, 0, 0, 1, 0] }, 'macaquinho-amplo': { Preto: [0, 0, 1, 0, 0] } },
};
const T = fabrica(win, MOD, () => ({ tickets: [{ pedido: '9210', status: 'pendente', urgente: false }] }),
  (key) => key === 'vestido-amplo' ? { qtd: 2, etapa: 'Em costura' } : { qtd: 0, etapa: null },
  def => def.tamanhos, () => 18, new Set(['macaquinho-amplo']));
const s9210 = T.csSituacaoProducao('9210');
ok('falta M e sobra G sem dono: sai trocando a etiqueta', [s9210.situacao, s9210.troca_de_etiqueta && s9210.troca_de_etiqueta.o_que_fazer],
  ['esperando peça, mas sai hoje trocando a etiqueta', ['Vestido Amplo Marrom, pegar 1 peça do G e trocar a etiqueta para M']]);
ok('diz a etapa da peça que falta', s9210.faltas[0].etapa_interna, 'Em costura');
ok('já sabe que está no SAC sem urgente', [s9210.no_sac, s9210.urgente_no_sac], [true, false]);
const s9194 = T.csSituacaoProducao('9194');
ok('Macaquinho Amplo nunca troca etiqueta', [s9194.troca_de_etiqueta, s9194.faltas[0].etapa_interna], [null, 'NÃO ESTÁ NA PRODUÇÃO']);
ok('linha curta da lista do dia', [T.csProducaoCurta('9300'), T.csProducaoCurta('9194'), T.csProducaoCurta('9999')],
  ['pronto para envio', 'falta Macaquinho Amplo Preto P (NÃO ESTÁ NA PRODUÇÃO)', 'não está nos pagos em aberto (enviado, não pago ou cancelado)']);
const lista = T.csEnriquecer('pendencias_do_dia', { casos_abertos: [{ caso_id: 725, pedido: '#9210' }, { caso_id: 1, pedido: null }] });
ok('lista do dia chega ao assistente com o status da peça', [/^sai hoje trocando a etiqueta/.test(lista.casos_abertos[0].producao), lista.casos_abertos[1].producao], [true, undefined]);
// Quadro de trocas: o que está lá vale mais que o resumo do CRM (06/11/2026)
const fabTroca = new Function('loadLocal', 'retGetConfig', 'estGetConfig', 'trcNoQuadro', 'trcRastreio', 'revCodigoAtual', 'revStatus', 'revNumeroPedido', 'estConcluida', fn('csSituacaoTroca') + '\nreturn csSituacaoTroca;');
const cartoes = [{ id: 'a', pedido: '#100', pedido_troca: '#200' }, { id: 'b', pedido: '#101', pedido_troca: '#201' }, { id: 'c', pedido: '#102' }, { id: 'd', pedido: '#103', chegou_reversa: true }, { id: 'e', pedido: '#104', status: 'resolvido', codigo_reenvio: 'XY1' }, { id: 'f', pedido: '#105' }];
const codigos = { a: '111', b: '222', c: '333' };
const sitTroca = fabTroca(() => ({ itens: { 'retorno:c': { whatsapp_texto: 'oi' } } }), () => ({ itens: cartoes }), () => ({ itens: [{ id: 'x', forma: 'credito', pecas: '1× Calça — pedido #106', chegou_em: '2026-11-01' }] }), () => true,
  t => (t.id === 'a' ? { postado: true } : t.id === 'b' ? { vence_em: '2026-11-13T12:00:00Z' } : null), (l, t) => codigos[t.id] || '', () => ({ txt: '' }), (l, t) => (/#(\d+)/.exec(t.pecas) || [])[1] || '', () => false);
ok('quadro: postou, não falta etiqueta', /já postou \(código 111\)/.test(sitTroca('100')), true);
ok('quadro: acha também pelo pedido da troca', sitTroca('200') === sitTroca('100'), true);
ok('quadro: código com a cliente e validade', /código 222 já com a cliente.*vence em/.test(sitTroca('101')), true);
ok('quadro: janela fechada pede modelo', /Mandar modelo/.test(sitTroca('102')), true);
ok('quadro: chegou sem pedido de troca', /falta criar o pedido de troca/.test(sitTroca('103')), true);
ok('quadro: concluída', /peça nova enviada \(rastreio XY1\)/.test(sitTroca('104')), true);
ok('quadro: sem código pede a reversa', /botão do caminhão/.test(sitTroca('105')), true);
ok('quadro: crédito que chegou', /lançar o crédito/.test(sitTroca('106')), true);
ok('quadro: pedido sem cartão não diz nada', sitTroca('999'), null);
ok('instrução manda seguir o quadro', /Campo troca/.test(C.SISTEMA), true);
// Ida (#9243): Carneirinho Cropped Preto M fora da produção, Off White M sem dono na arara.
const MOD2 = { 'carneirinho-cropped': { nome: 'Carneirinho Cropped', tamanhos: ['PP', 'P', 'M', 'G', 'GG'],
  aberto: { Preto: [0, 0, 1, 0, 0], 'Off White': [0, 0, 1, 0, 0], Bege: [0, 0, 0, 0, 0] } } };
const win2 = {
  _prontosEnvio: [], _pedidosPendentes: [ped('#9243', 'carneirinho-cropped', 'Preto', 2)],
  _estoqueLivre: { 'carneirinho-cropped': { Preto: [0, 0, 0, 0, 0], 'Off White': [0, 0, 3, 0, 0], Bege: [0, 0, 0, 1, 0] } },
  _estoqueBruto: { 'carneirinho-cropped': { Preto: [0, 0, 0, 0, 0], 'Off White': [0, 0, 3, 0, 0], Bege: [0, 0, 0, 1, 0] } },
};
const T2 = fabrica(win2, MOD2, () => ({ tickets: [] }), () => ({ qtd: 0, etapa: null }), def => def.tamanhos, () => 12, new Set());
const s9243 = T2.csSituacaoProducao('9243');
ok('Ida: Preto M fora da produção e Off White M sem dono (3 menos 1 em aberto)', [s9243.faltas[0].etapa_interna, s9243.faltas[0].alternativas_em_estoque],
  ['NÃO ESTÁ NA PRODUÇÃO', [{ cor: 'Off White', sem_dono: 2 }]]);
ok('cor com estoque só em outro tamanho não entra', s9243.faltas[0].alternativas_em_estoque.some(a => a.cor === 'Bege'), false);
ok('linha da lista do dia já diz a cor em estoque', /tem em estoque na cor Off White/.test(T2.csProducaoCurta('9243')), true);
ok('fora da produção não manda avisar a Bárbara, oferece outra cor', /não mande avisar a Bárbara/.test(C.SISTEMA) && /alternativas_em_estoque/.test(C.SISTEMA) && !/para a Marcelly avisar a Bárbara/.test(C.SISTEMA), true);
ok('brinde é da equipe e não vai para aprovação', [C.CATEGORIAS_DINHEIRO.includes('brinde'), C.prometeDinheiro('vou mandar um brinde no seu pacote'), /autonomia para mandar brinde/.test(C.SISTEMA)], [false, false, true]);
ok('lista do dia: todo pedido sai com o status da peça (print da Bárbara, 19/10/2026)', /SEMPRE o status da peça tirado do campo producao/.test(C.SISTEMA) && !/só com cliente e pedido/.test(C.SISTEMA), true);
ok('instrução manda sugerir a troca e dizer o status', /Troca de etiqueta/.test(C.SISTEMA) && /Em todo pedido atrasado ou cobrado diga o status/.test(C.SISTEMA), true);

console.log('\nResolvida no Vi - atendimento fecha o caso pelo clique (30/10/2026, 51 abertos depois de ela resolver vários)');
ok('troca de tamanho fecha sem ação registrada', C.podeFecharPelaConversa({ id: 778, tipo: 'troca de tamanho, retorno nao confirmado' }, C.logVazio()).ok, true);
ok('estorno não fecha', C.podeFecharPelaConversa({ id: 795, tipo: 'reembolso/cancelamento' }, C.logVazio()).ok, false);
ok('"cobrança" sozinha não é dinheiro, cobrança indevida é', [C.casoDeDinheiro({ tipo: 'cliente cobrando prazo · cobrança' }), C.casoDeDinheiro({ tipo: 'Cobrança indevida' })], [false, true]);
ok('pedido de dinheiro com a Bárbara segura', C.podeFecharPelaConversa({ id: 744, tipo: 'pedido atrasado' }, { acoes: [], aprovacoes: [{ caso_id: 744, status: 'pendente' }] }).ok, false);
const wa = readFileSync(join(raiz, 'whatsapp.html'), 'utf8');
ok('tela mostra os casos depois do Resolvida e fecha pelo fechar_conversa', /desenharCasos\(d\.casos/.test(wa) && /tipo: 'fechar_conversa'/.test(wa), true);

console.log('\nBotão "Casos em aberto" no topo do Assistente (30/10/2026)');
const apiTxt = readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8');
ok('rota ?abertos=1 lê o CRM sem IA e marca dinheiro', /searchParams\.get\('abertos'\)/.test(apiTxt) && /dinheiro: casoDeDinheiro\(c\), pode_fechar: podeFecharPelaConversa\(c, log\)\.ok/.test(apiTxt), true);
ok('botão no topo ao lado do Aguardando Bárbara', /id="cs-btn-abertos"[^>]*onclick="csAbrirAbertos\(\)"/.test(html) && html.indexOf('id="cs-btn-abertos"') < html.indexOf('id="cs-btn-apv"'), true);
ok('Fechar só aparece quando pode fechar', /\$\{c\.pode_fechar \? `<button[^`]*csFecharDaLista/.test(main), true);
ok('a contagem já vem no estado e aparece no botão ao abrir', /casos_abertos: casosAbertos/.test(apiTxt) && /csRotuloAbertos\(e\.casos_abertos\)/.test(main), true);
ok('Abrir manda o caso para o chat', /function csAbrirCaso\(id\) \{[\s\S]{0,160}'Abre o caso ' \+ id;[\s\S]{0,20}csEnviar\(\);/.test(main), true);

console.log('\nCaso aberto sempre diz se o pedido foi processado e a etapa da peça (Bárbara, 30/10/2026, caso 661)');
ok('status vai num cartão fixo e a IA não repete', /cartão fixo da tela acima da sua resposta: NÃO escreva status/.test(C.SISTEMA), true);
// 13/11/2026, fila da equipe: 3 horas úteis (seg a sex, 9h às 17h de Brasília)
{
  ok('horas úteis: sexta 16h até segunda 10h = 2h', C.horasUteis('2026-11-13T19:00:00Z', '2026-11-16T13:00:00Z'), 2);
  ok('horas úteis: feriado 20/11 não conta', C.horasUteis('2026-11-19T19:00:00Z', '2026-11-23T13:00:00Z'), 2);
  ok('horas úteis: noite inteira não conta', C.horasUteis('2026-11-12T23:00:00Z', '2026-11-13T12:00:00Z'), 0);
  const agora = Date.parse('2026-11-13T17:00:00Z'); // sexta 14h
  const e = C.esperaDaEquipe([{ role: 'operador', texto: 'oi', created_at: '2026-11-12T13:00:00Z' }, { role: 'user', texto: 'E a etiqueta?', created_at: '2026-11-12T14:00:00Z' }, { role: 'user', texto: 'obrigada', created_at: '2026-11-12T14:05:00Z' }], agora);
  ok('espera: cliente perguntou depois da equipe (qui 11h a sex 14h = 6h + 5h)', e && e.horas, 11);
  ok('espera: passou de 3 horas = vencido', e && e.vencido, true);
  ok('espera: só despedida depois da equipe não espera', C.esperaDaEquipe([{ role: 'operador', texto: 'segue o código', created_at: '2026-11-12T13:00:00Z' }, { role: 'user', texto: 'Obrigada!! ❤️', created_at: '2026-11-12T13:01:00Z' }], agora), null);
  ok('espera: equipe respondeu depois, nada pendente', C.esperaDaEquipe([{ role: 'user', texto: 'cadê?', created_at: '2026-11-12T13:00:00Z' }, { role: 'operador', texto: 'já te mando', created_at: '2026-11-12T14:00:00Z' }], agora), null);
  ok('espera: resposta da Vi não conta', !!C.esperaDaEquipe([{ role: 'user', texto: 'cadê meu reembolso?', created_at: '2026-11-12T13:00:00Z' }, { role: 'assistant', texto: 'Já passei sua conversa pra nossa equipe', created_at: '2026-11-12T13:01:00Z' }], agora), true);
  ok('não espera: Blza, Magina, Tudo bem, Chegou aqui obrigada, Irei aguardar', ['Blza', 'Magina', 'Tudo bem', 'Chegou aqui, obrigada 😊', 'Irei aguardar as minhas encomendas', '[unsupported]', '[mensagem citada pela cliente: "Por nada"] Jóia! 🫶'].every(C.naoEspera), true);
  ok('espera: pergunta e cobrança continuam', ['Até hoje não foi enviado ?', 'Tô esperando o valor de volta', 'Queria saber sobre meu pedido', 'ok, e quando chega?'].some(C.naoEspera), false);
  // Fila pela leitura da conversa (Bárbara: "não ler a última palavra agradecimento e concluir")
  const conv = [
    { role: 'operador', texto: 'vou solicitar a etiqueta e te envio segunda', created_at: '2026-11-10T13:00:00Z' },
    { role: 'user', texto: 'Obrigada!', created_at: '2026-11-10T13:01:00Z' },
    { role: 'assistant', texto: 'Imagina! [contexto interno: não repetir]', created_at: '2026-11-10T13:02:00Z' }];
  const b = C.esperaBruta(conv, agora);
  ok('candidata: agradeceu uma promessa da equipe, entra para a IA ler (não some pela palavra)', [!!b, b && b.ultima_em], [true, '2026-11-10T13:02:00Z']);
  ok('candidata: equipe falou por último, não entra', C.esperaBruta([{ role: 'user', texto: 'cadê?', created_at: '2026-11-12T13:00:00Z' }, { role: 'operador', texto: 'segue', created_at: '2026-11-12T14:00:00Z' }], agora), null);
  const pj = C.conversaParaJuiz(conv, { tipo: 'troca (tamanho)', pedido: '8981' });
  ok('a IA lê quem falou o quê, com o caso, sem o contexto interno', [/EQUIPE: vou solicitar a etiqueta/.test(pj), /CLIENTE: Obrigada!/.test(pj), /contexto interno/.test(pj), /pedido 8981/.test(pj)], [true, true, false, true]);
  ok('leitura da IA: JSON válido', C.lerJuizo('{"espera": true, "falta": "mandar a etiqueta da troca", "motivo": "a equipe prometeu e não mandou"}'), { espera: true, falta: 'mandar a etiqueta da troca', motivo: 'a equipe prometeu e não mandou' });
  ok('peça para conferir: leitura da conversa', C.lerConferir('ok {"falta": "", "sabe": "peça chegou e troca virou o #9679"}'), { falta: '', sabe: 'peça chegou e troca virou o #9679' });
  ok('peça para conferir: resposta estranha não vale', [C.lerConferir('nada'), C.lerConferir('{"falta": 3}')], [null, null]);
  ok('peça para conferir: juiz fala da troca em andamento', /troca dela já está em andamento/.test(C.JUIZ_CONFERIR), true);
  ok('leitura da IA: resposta estranha não vale (fica na fila)', [C.lerJuizo('acho que sim'), C.lerJuizo('{"espera": "talvez"}')], [null, null]);
  ok('a instrução manda ler o contexto e, na dúvida, esperar', [/Leia a conversa inteira/.test(C.JUIZ_FILA), /Na dúvida, espera/.test(C.JUIZ_FILA), /—/.test(C.JUIZ_FILA)], [true, true, false]);
  const fat = C.fatosDoSistema('9269', {
    retorno: [{ id: 'p0', pedido: '9269', status: 'pendente', pedido_troca: '#9453' }, { id: 'x', pedido: '92690', status: 'pendente' }],
    rastreio: { 'retorno:p0': { postado: true, postado_visto_em: '2026-11-06T19:51:01Z', entregue: false } },
    reversas: { 'retorno:p0': { codigo: '4769744757', status: 'codigo', whatsapp_em: null } } });
  ok('situação no sistema: troca com pedido de troca, código e devolução postada (Crischélida)', fat, ['Troca aberta com pedido de troca #9453, código de postagem 4769744757 ainda não enviado no WhatsApp, a cliente postou a devolução 06/11 e está a caminho.']);
  ok('situação no sistema vai junto da conversa para a IA', /Situação no sistema agora: Troca aberta/.test(C.conversaParaJuiz(conv, { tipo: 'troca', pedido: '9269' }, fat)), true);
  ok('a instrução manda usar a situação do sistema', /Situação no sistema/.test(C.JUIZ_FILA), true);
  // Roberta #9118 (16/11/2026): respondida com "vou ver" continua na fila enquanto a IA disser que ela espera
  const rob = [{ role: 'user', texto: 'e o vestido?', created_at: '2026-11-12T13:00:00Z' }, { role: 'operador', texto: 'vou ver e te falo', created_at: '2026-11-12T14:00:00Z' }];
  const er = C.esperaRespondida(rob, { espera: true, falta: 'enviar o vestido', desde: '2026-11-12T13:00:00Z' }, agora);
  ok('respondida: espera de ação continua, com o início original', [!!er, er && er.respondida, er && er.desde, er && er.ultima, er && er.ultima_em], [true, true, '2026-11-12T13:00:00Z', 'e o vestido?', '2026-11-12T14:00:00Z']);
  ok('respondida: última leitura disse que não espera, sai', C.esperaRespondida(rob, { espera: false }, agora), null);
  ok('respondida: sem leitura anterior, sai (como antes)', C.esperaRespondida(rob, null, agora), null);
  ok('respondida: cliente falou por último, fica com a regra de sempre', C.esperaRespondida([...rob, { role: 'user', texto: 'ok', created_at: '2026-11-12T15:00:00Z' }], { espera: true }, agora), null);
  ok('juiz: "vou ver" sem fazer continua espera, e sabe a hora de agora', [/vai ver/.test(C.JUIZ_FILA), /Agora: /.test(C.conversaParaJuiz(rob, null, [], agora)), /Agora: /.test(C.conversaParaJuiz(rob, null, []))], [true, true, false]);
  // 17/11/2026, Bárbara: "quero que fique na lista o que está pendente de ação da equipe"
  ok('juiz: só ação da equipe, terceiros e assunto antigo não contam', [/que a EQUIPE precisa fazer/.test(C.JUIZ_FILA), /Não é pendência da equipe/.test(C.JUIZ_FILA), /Assunto antigo/.test(C.JUIZ_FILA)], [true, true, true]);
  ok('fila: critério novo relê todas as conversas (chave f4)', /x\.chave = 'f4\|'/.test(apiTxt), true);
  ok('fila: respondida usa a leitura anterior da IA', /esperaRespondida\(porWa\[c\.wa_id\], juizos\[c\.wa_id\], agora\)/.test(apiTxt), true);
  ok('fila: sem leitura da IA a cliente fica (nunca some por engano)', /if \(j && !j\.espera\) continue;/.test(apiTxt), true);
  // Poliana #9230 (18/11/2026): crédito lançado pela DEVOLUÇÃO tira o card duplicado da TROCAS da lista de conferir
  const devPol = [{ id: 'p', pecas: '1× Calça Pantalona (Preto / P) — pedido #9230', forma: 'credito', valor: 137.71, etapa: 'concluido', conferido_em: '2026-11-17T11:12:36Z', credito_lancado_em: '2026-11-17T11:12:36Z', credito_valor: 137.71 }];
  const retPol = [{ id: 'r', cliente: 'POLIANA DOS SANTOS', pedido: '9230', status: 'pendente', data_chegada_reversa: '2026-11-12' }];
  ok('conferir: devolução já creditada não volta pela troca', C.pecasParaConferir(retPol, {}, Date.parse('2026-11-18T15:00:00Z'), devPol).length, 0);
  ok('conferir: sem devolução creditada, o card da troca continua', C.pecasParaConferir(retPol, {}, Date.parse('2026-11-18T15:00:00Z'), []).length, 1);
  ok('fatos: crédito lançado vai para a IA e a troca duplicada não aparece', C.fatosDoSistema('9230', { retorno: retPol, estorno: devPol }), ['Crédito na loja de R$ 137.71 já lançado na conta dela em 17/11, depois da peça conferida.']);
  const conf = C.pecasParaConferir([
    { id: 'a', cliente: 'Cris Silva', pedido: '9126', status: 'pendente', data_chegada_reversa: '2026-11-12', pedido_troca: '#9411' },
    { id: 'b', cliente: 'Ana', pedido: '9000', status: 'pendente', data_chegada_reversa: '2026-11-12', conferido_em: '2026-11-12T15:00:00Z' },
    { id: 'c', cliente: 'Bia', pedido: '9001', status: 'pendente' },
    { id: 'd', cliente: 'Duda', pedido: '9002', status: 'pendente' },
    { id: 'e', cliente: 'Eva', pedido: '9003', status: 'resolvido', data_chegada_reversa: '2026-11-01' },
  ], { 'retorno:d': { entregue: true, entregue_em: '2026-11-13T13:00:00Z' } }, agora);
  ok('conferir: peça voltou e ninguém conferiu entra na fila; conferida, sem chegada e resolvida ficam fora', conf.map(x => x.card_id), ['a', 'd']);
  ok('conferir: 1 dia útil de prazo (chegou qui, sex 14h já passou)', [conf[0].vencido, conf[1].vencido], [true, false]);
  ok('conferir: diz o que falta', conf[0].ultima, 'a peça voltou dia 12/11, falta conferir e liberar o #9411');
  ok('rota ?fila=1 e faixa sem botão de ocultar', /searchParams\.get\('fila'\)\) return J\(await filaEquipe\(env\)\)/.test(apiTxt) && /id = 'faixa-fila'/.test(main) && !/faixa-fila'\)\.remove\(\)" style/.test(main), true);
}
// 11/11/2026, caso 727: a cliente já postou a peça errada? a peça nova foi lançada na Shopify?
{
  const cods = C.codigosNaConversa([{ texto: 'O código de postagem é 4754440062' }, { texto: 'meu telefone 4899912345' }, { texto: 'rastreio AP619409544BR' }]);
  ok('códigos da conversa: Correios e reversa, telefone fica de fora', cods, ['4754440062', 'AP619409544BR']);
  const rev = C.reversasDoPedido(
    { itens: { 'retorno:x': { numero: '#9123', codigo: '4754440062', status: 'codigo', codigo_em: '2026-10-20T19:59:42Z' }, 'retorno:y': { numero: '#1111', codigo: '1' } } },
    { itens: { 'retorno:x': { codigo: '4754440062', postado: true, postado_visto_em: '2026-10-21T10:00:00Z', entregue: false } } },
    ['#9123'], ['4754440062', 'AP619409544BR']);
  ok('reversa do pedido com o andamento, código só da conversa marcado', rev.map(r => [r.codigo, r.postado, r.origem || 'painel']), [['4754440062', true, 'painel'], ['AP619409544BR', null, 'citado na conversa']]);
  ok('prompt: troca diz se postou e se o pedido de troca foi lançado', /\(a\) A cliente já postou a peça\?/.test(C.SISTEMA) && /Peça nova despachada sem pedido de troca na Shopify é erro/.test(C.SISTEMA), true);
  ok('abrir_caso lê reversas e pedidos de troca', /reversasDoPedido\(doc\('reversas-resultado'\), doc\('rastreio-trocas'\)/.test(apiTxt) && /tag:troca-de-\$\{n\}/.test(apiTxt) && /pedidos_de_troca_na_shopify: trocasShopify/.test(apiTxt), true);
}
// 11/11/2026, caso 708: pedido citado de outra cliente, os outros pedidos dela e a devolução que o painel já sabe
{
  const josy = { email: 'cliente@exemplo.com', phone: '+5575988250018', customer: { first_name: 'Joseane' } };
  ok('dona: telefone com e sem o 9', C.pedidoEhDaCliente(josy, { wa: '557588250018' }), true);
  ok('dona: e-mail que ela digitou', C.pedidoEhDaCliente({ email: 'Cliente@Exemplo.com' }, { wa: '5511999990000', emails: ['cliente@exemplo.com'] }), true);
  ok('pedido de outra cliente (#9338 da Elisa)', C.pedidoEhDaCliente({ email: 'outra@x.com', phone: '+5511912345678', customer: { first_name: 'Elisa' } }, { wa: '557588250018', emails: ['cliente@exemplo.com'] }), false);
  ok('e-mail achado no texto da cliente', C.emailsDoTexto('meu email é Josy.Petala3@Hotmail.com ok'), ['josy.petala3@hotmail.com']);
  const dev = C.devolucoesDoPainel(
    { itens: [{ pedido: '9037', status: 'resolvido', produtos: 'Macaquinho Amplo (Preto / G)', chegou_reversa: true, data_chegada_reversa: '2026-10-22', obs: 'x' }, { pedido: '9999', status: 'aberto' }] },
    { itens: [{ pecas: 'Calça, pedido #9037', valor: 100, forma: 'pix', etapa: 'concluido' }, { pecas: 'outra, pedido #8986', valor: 1 }] },
    ['#9037', '9327']);
  ok('devolução do painel: só os pedidos dela, com a chegada', dev.map(d => [d.lista, d.pedido, d.chegou_em || d.valor]), [['troca ou devolução', '#9037', '2026-10-22'], ['estorno ou crédito', '#9037', 100]]);
  ok('prompt: pedido de outra cliente e reembolso pendente pela devolução do painel', /de_outra_cliente não é dela: diga em uma linha/.test(C.SISTEMA) && /Peça que chegou sem estorno nem crédito é reembolso pendente/.test(C.SISTEMA), true);
  ok('prompt: promessa dita e não feita é o erro', /disse que fez algo \(ajustei, corrigi, troquei, estornei, enviei\)/.test(C.SISTEMA), true);
  ok('abrir_caso confere a dona, busca os outros pedidos e lê retorno/estorno', /buscarPedido\(env, n, agora, ctx\)/.test(apiTxt) && /outrosPedidos\(env, emails/.test(apiTxt) && /vc_modelos\?id=in\.\(retorno,estorno,reversas-resultado,rastreio-trocas\)/.test(apiTxt) && /delete p\._email/.test(apiTxt), true);
}
// 11/11/2026 (caso 708 "não entendi nada do contexto"): resumo do caso inteiro, o erro e a próxima ação
ok('caso aberto: Resumo do caso, O que deu errado e Próxima ação', /\*\*Resumo do caso\*\*/.test(C.SISTEMA) && /\*\*O que deu errado\*\*/.test(C.SISTEMA) && /\*\*Próxima ação\*\*: [^\n]*no máximo 3 passos/.test(C.SISTEMA), true);
ok('abrir_caso lê o caso inteiro (150 mensagens e resumo de 3000)', /conversaWhatsapp\(env, wa, 150\)/.test(apiTxt) && /conversaParaAssistente\(msgs, 150\)/.test(apiTxt) && /resumo: String\(caso\.resumo \|\| ''\)\.slice\(0, 3000\)/.test(apiTxt), true);
ok('a resposta desenha o cartão e guarda para recarregar', /div\.innerHTML = csCartaoStatus\(status, ultimo\) \+ csMd\(texto\)/.test(main) && /csBolha\(b\.quem, b\.texto, b\.acoes, b\.res, b\.status, b\.ultimo\)/.test(main), true);
{
  const ini = main.indexOf('function csStatusPedido(');
  const fim = main.indexOf('function csCartaoStatus(');
  const { statusPedido, statusCurto } = new Function(main.slice(ini, fim) + 'return { statusPedido: csStatusPedido, statusCurto: csStatusCurto };')();
  ok('enviado', statusPedido({ numero: '#9269', pagamento: 'paid', envio: 'fulfilled', etiquetas: [{ em: '2026-10-22T15:00:00Z', transportadora: 'Outra', rastreio: 'AE058992551BR' }] }),
    { numero: '#9269', rotulo: 'ENVIADO', cor: 'verde', detalhe: '22/10 · Outra · AE058992551BR', pecas: [], nf: 'sem nota fiscal no sistema' });
  ok('chave da nota no cartão (a Frenet exige na etiqueta, 06/11/2026)', statusPedido({ numero: '#9525', pagamento: 'paid', envio: 'não enviado', nota_fiscal: { numero: '007773', chave: '42261100000000000000550010000077731000000000' } }, { situacao: 'pronto para envio' }).nf,
    'NF 007773 · chave 42261100000000000000550010000077731000000000');
  ok('pronto e não enviado', statusCurto({ numero: '#9400', pagamento: 'paid', envio: 'não enviado' }, { situacao: 'pronto para envio' }),
    '#9400: não enviado, pronto para envio, todas as peças no estoque.');
  ok('esperando peça com a etapa de cada peça', statusPedido({ numero: '#9177', pagamento: 'paid', envio: 'não enviado' },
    { situacao: 'esperando peça', faltas: [{ peca: 'Macacão Amplo Off White P', faltam: 1, em_producao: true, etapa_interna: 'COSTURA' }, { peca: 'Vestido Amplo Preto P', faltam: 2, em_producao: false }] }).pecas,
    ['Macacão Amplo Off White P: COSTURA', 'Vestido Amplo Preto P x2: não está na produção', 'demais peças no estoque']);
  ok('cancelado', statusCurto({ numero: '#9001', cancelado_em: '2026-10-10T12:00:00Z', envio: 'não enviado' }), '#9001: cancelado, em 10/10.');
}

console.log('\nCaso 661 (30/10/2026): enviado fecha até a cliente voltar, e o cartão mostra a última conversa');
ok('prompt: enviado em caso de prazo propõe anotar e fechar, sem mensagem', /PEDIDO JÁ ENVIADO \(envio fulfilled\)[\s\S]{0,200}resolvido até a cliente voltar/.test(C.SISTEMA) && /Proponha só anotar[\s\S]{0,120}e fechar, nessa ordem/.test(C.SISTEMA), true);
{
  const ini = main.indexOf('function csUltimoAssunto(');
  const ultimo = new Function(main.slice(ini, main.indexOf('function csCartaoStatus(')) + 'return csUltimoAssunto;')();
  ok('última da cliente e a resposta da loja depois', ultimo([
    { quem: 'loja (Vi)', em_brt: '07/10 10:00', texto: 'oi' },
    { quem: 'cliente', em_brt: '08/10 14:02', texto: 'vai chegar   antes do dia 20?' },
    { quem: 'equipe', em_brt: '08/10 15:00', texto: 'vou ver' },
    { quem: 'loja (Vi)', em_brt: '26/10 09:00', texto: 'template de continuidade' },
  ]), [{ quem: 'Cliente', em: '08/10 14:02', texto: 'vai chegar antes do dia 20?' }, { quem: 'Vi', em: '26/10 09:00', texto: 'template de continuidade' }]);
  ok('cliente sem resposta depois', ultimo([{ quem: 'equipe', em_brt: '07/10 10:00', texto: 'oi' }, { quem: 'cliente', em_brt: '08/10 14:02', texto: 'e aí?' }])[1].texto, 'ainda não respondeu depois disso');
  ok('a bolha guarda a última conversa para recarregar', /csBolha\(b\.quem, b\.texto, b\.acoes, b\.res, b\.status, b\.ultimo\)/.test(main) && /csCartaoStatus\(status, ultimo\)/.test(main), true);
}

console.log('\nFila 18/11/2026: o juiz vê o pedido na Shopify (Marcelly: "várias são esperando a peça")');
{
  const agora = Date.parse('2026-11-18T19:00:00Z');
  const paula = { name: '#9371', createdAt: '2026-10-19T19:49:27Z', cancelledAt: null,
    lineItems: { nodes: [{ title: 'Conjunto Urban Slit', variantTitle: 'Preta / M', unfulfilledQuantity: 0 }, { title: 'Saia Midi Fenda Frontal', variantTitle: 'Preto / M', unfulfilledQuantity: 1 }] },
    fulfillments: [{ createdAt: '2026-11-14T01:44:36Z', status: 'SUCCESS', displayStatus: 'FULFILLED', trackingInfo: [{ number: 'LDI7XXFE' }] }] };
  ok('parte despachada e saia que falta, com prazo vencido', C.fatoDoPedido(paula, agora),
    'Pedido #9371: despachado em 13/11 com rastreio LDI7XXFE; falta despachar: Saia Midi Fenda Frontal Preto / M, pedido feito em 19/10, prazo de envio até 03/11 (prazo já passou). O código de rastreio vai sozinho para a cliente pelo WhatsApp quando o envio é registrado.');
  const fadia = { name: '#9673', createdAt: '2026-11-13T12:00:00Z', lineItems: { nodes: [{ title: 'Vestido', variantTitle: 'P', unfulfilledQuantity: 1 }] }, fulfillments: [] };
  ok('em produção dentro do prazo', C.fatoDoPedido(fadia, agora), 'Pedido #9673: ainda em produção: Vestido P, pedido feito em 13/11, prazo de envio até 30/11. O código de rastreio vai sozinho para a cliente pelo WhatsApp quando o envio é registrado.');
  ok('cancelado', C.fatoDoPedido({ name: '#9001', createdAt: '2026-11-01T12:00:00Z', cancelledAt: '2026-11-05T15:00:00Z' }, agora), 'Pedido #9001 cancelado em 05/11.');
  ok('envio cancelado não conta como despacho', C.fatoDoPedido({ name: '#9201', createdAt: '2026-09-30T19:00:00Z', lineItems: { nodes: [] },
    fulfillments: [{ createdAt: '2026-10-16T18:29:12Z', status: 'CANCELLED', displayStatus: 'CANCELED', trackingInfo: [{ number: 'AP1BR' }] }, { createdAt: '2026-11-04T12:24:32Z', status: 'SUCCESS', displayStatus: 'FULFILLED', trackingInfo: [{ number: 'MJJ7UN56' }] }] }, agora),
    'Pedido #9201: despachado em 04/11 com rastreio MJJ7UN56. O código de rastreio vai sozinho para a cliente pelo WhatsApp quando o envio é registrado.');
  ok('fatosDoSistema põe o pedido primeiro', C.fatosDoSistema('#9673', { pedidos: { '9673': fadia } }, agora)[0].startsWith('Pedido #9673: ainda em produção'), true);
  ok('juiz: esperar a peça dentro do prazo não é pendência', /esperar a peça ficar pronta dentro do prazo NÃO é pendência/.test(C.JUIZ_FILA), true);
  const fonte = readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8');
  ok('fila consulta a Shopify e usa a chave f3', /sistema\.pedidos = await pedidosDaFila/.test(fonte) && /x\.chave = 'f4\|'/.test(fonte), true);
}

console.log('\nFila 19/11/2026: template sem resposta, conferência da Bárbara e pedido de reenvio');
{
  const prev = { espera: true, desde: '2026-11-13T19:11:00Z', falta: 'orientar a devolução' };
  const tpl = [{ role: 'user', texto: 'Mas não tem telefone', created_at: '2026-11-13T19:11:00Z' },
    { role: 'operador', texto: 'Olá, Laís! Estamos dando continuidade à sua solicitação: entrega.  Para seguirmos com o atendimento, é só responder esta mensagem.', created_at: '2026-11-18T14:50:00Z' }];
  ok('template de continuidade sem resposta sai da fila', C.esperaRespondida(tpl, prev, Date.parse('2026-11-19T15:00:00Z')), null);
  ok('cliente respondeu ao template: volta para a fila', C.esperaBruta([...tpl, { role: 'user', texto: 'sim', created_at: '2026-11-19T12:00:00Z' }], Date.parse('2026-11-19T15:00:00Z')) !== null, true);
  ok('resposta comum da equipe continua na fila', C.esperaRespondida([tpl[0], { role: 'operador', texto: 'vou ver e te falo', created_at: '2026-11-18T14:50:00Z' }], prev, Date.parse('2026-11-19T15:00:00Z')) !== null, true);
  const fonteApi = readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8');
  ok('peça para conferir sai como da Bárbara', /itens\.push\(\{ \.\.\.p, responsavel: 'Bárbara'/.test(fonteApi), true);
  const fadia2 = { name: '#9741', createdAt: '2026-11-16T12:00:00Z', lineItems: { nodes: [{ title: 'Cozy', variantTitle: 'PP', unfulfilledQuantity: 1 }] }, fulfillments: [] };
  const f = C.fatosDoSistema('9201 9741', { pedidos: { '9741': fadia2 }, estorno: [{ id: 'x', pecas: '1× Blusa — pedido #9201', credito_lancado_em: '2026-11-17T11:00:00Z', valor: 50 }] }, Date.parse('2026-11-19T15:00:00Z'));
  const conv = C.conversaParaJuiz([{ role: 'assistant', texto: '[contexto interno: enviei a confirmação automática do pedido #9741 (pago), com o endereço para conferência.]', created_at: '2026-11-16T12:25:00Z' }, { role: 'user', texto: 'Endereço certinho', created_at: '2026-11-16T12:59:00Z' }], null, []);
  ok('juiz vê a confirmação automática do pedido de reenvio', [/SISTEMA: a cliente recebeu a confirmação automática do pedido #9741/.test(conv), /contexto interno/.test(conv)], [true, false]);
  ok('caso com pedido de reenvio: Shopify do reenvio e fatos do pedido original', [f.some(x => x.startsWith('Pedido #9741: ainda em produção')), f.some(x => /Crédito na loja de R\$ 50/.test(x))], [true, true]);
}

console.log('\nCaso 708 (30/10/2026): cartão sai mesmo quando a IA reaproveita o caso aberto antes');
ok('prompt manda reabrir o caso', /chame abrir_caso de novo mesmo que ele já tenha sido aberto antes/.test(C.SISTEMA), true);
ok('sem busca na vez, a tela busca o caso para o cartão antes de desenhar', /await csCartaoSemBusca\(inp\.acoes\);\s*csBolha\('assistente'/.test(main)
  && /if \(csStatusTurno\.size \|\| csUltimoTurno\) return;/.test(main) && /csEnriquecer\('abrir_caso', await csFerramentaServidor\('abrir_caso', \{ caso_id: Number\(id\) \}\)\)/.test(main), true);

console.log('\nCaso 719 (30/10/2026): acento escrito como código pela IA volta a ser letra');
ok('servidor converte antes de gravar', C.semEscapeUnicode('Atraso de produ\\u00e7\\u00e3o pela alta'), 'Atraso de produção pela alta');
ok('servidor usa no executar', /const texto = semEscapeUnicode\(b\.texto\)\.trim\(\);/.test(readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8')), true);
ok('tela converte texto e ações antes de mostrar', /const semEsc = s => typeof s === 'string'/.test(main) && /acoes: \(inp0\.acoes \|\| \[\]\)\.map/.test(main), true);

ok('rota fora do PUBLICO (exige sessão)', /PUBLICO = new Set\([^)]*casos/.test(mid), false);

console.log('\nFila: alerta de processo/Procon/urgente vai para o topo (Carol #9905, 24/11/2026)');
{
  const u = t => ({ role: 'user', texto: t });
  ok('ameaça de processo', C.alertaDaConversa([u('vocês precisam avisar antes. vou processar vocês')]), 'ameaça de processo');
  ok('Procon', C.alertaDaConversa([u('vou abrir reclamação no PROCON')]), 'Procon');
  ok('Reclame Aqui', C.alertaDaConversa([u('vou colocar no reclameaqui')]), 'Reclame Aqui');
  ok('advogado', C.alertaDaConversa([u('meu advogado vai entrar em contato')]), 'ameaça de processo');
  ok('fala da Vi não conta', C.alertaDaConversa([{ role: 'assistant', texto: 'não precisa ir ao Procon' }]), null);
  ok('processo de troca não é ameaça', C.alertaDaConversa([u('como funciona o processo de troca?')]), null);
  ok('pedido em processamento não é ameaça', C.alertaDaConversa([u('meu pedido está em processamento?')]), null);
  ok('caso registrado como urgente', C.alertaDaConversa([u('cadê meu pedido')], 'urgente · prazo'), 'urgente');
  ok('conversa comum', C.alertaDaConversa([u('qual o prazo?')], 'prazo de troca'), null);
  const apiTxt2 = readFileSync(join(raiz, 'functions', 'api', 'casos.js'), 'utf8');
  ok('fila: ameaça antes de urgente, urgente antes do resto', apiTxt2.includes("const peso = i => !i.alerta ? 0 : i.alerta === 'urgente' ? 1 : 2;") && apiTxt2.includes('itens.sort((a, b) => peso(b) - peso(a) || b.horas - a.horas)'), true);
  ok('faixa mostra o selo do alerta', main.includes('${i.alerta ? `<span') && main.includes('nAlerta'), true);
}

console.log('\nCancelamento tem aba própria e não vira "devolução não postada" (Renata #9832, 25/11/2026)');
{
  const canc = { id: 'canc1', forma: 'cancelamento', pecas: 'Cancelamento do pedido #9832', valor: 185.68, prometido: '02/12' };
  const f1 = C.fatosDoSistema('9832', { estorno: [canc] });
  ok('cancelamento aberto aparece como cancelamento', f1.some(x => /^Cancelamento aberto \(R\$ 185\.68\): falta cancelar/.test(x) && /até 02\/12/.test(x)), true);
  ok('cancelamento não vira devolução', f1.some(x => /Devolução aberta/.test(x)), false);
  const f2 = C.fatosDoSistema('9832', { estorno: [{ ...canc, cancelado_em: '2026-11-25T12:00:00Z' }] });
  ok('cancelado na Shopify: estorno pendente', f2.some(x => /pedido já cancelado, estorno pendente/.test(x)), true);
  ok('quadro de devoluções ignora cancelamento', main.includes("t.forma !== 'cancelamento'; // cancelamento tem aba própria"), true);
  ok('aba Cancelamentos com as duas etapas', main.includes("['cancelar', 'Cancelar na Shopify'") && main.includes("['estornar', 'Fazer o estorno'") && html.includes('id="trc-pill-canc"'), true);
}

console.log('\nTriagem automática dos casos abertos (09/12/2026)');
{
  ok('lê a triagem', C.lerTriagem('ok {"situacao":"resolvido","certeza":"alta","prova":"entregue 20/11","falta":"","valor":null,"data_da_cliente":null}'),
    { situacao: 'resolvido', certeza: 'alta', prova: 'entregue 20/11', falta: '', valor: null, data_da_cliente: null });
  ok('situação inventada é descartada', C.lerTriagem('{"situacao":"fechar já"}'), null);
  ok('certeza fora do combinado vira baixa', C.lerTriagem('{"situacao":"equipe","certeza":"total"}').certeza, 'baixa');
  ok('data mal escrita vira null', C.lerTriagem('{"situacao":"equipe","data_da_cliente":"sábado"}').data_da_cliente, null);
  ok('entrega casada pelo código, com espaço no meio', Object.keys(C.entregasDoCaso({ pedidos: [{ etiquetas: [{ rastreio: 'AE 058 992 551 BR' }, { rastreio: 'LDI7XXFE' }] }] },
    { AE058992551BR: { entregue_em: '2026-11-02T12:00:00Z', postado: true }, LDI7XXFE: { postado: true, entregue_em: null } })), ['AE058992551BR', 'LDI7XXFE']);
  ok('peça removida do pedido não aparece', C.itensAtuais([{ title: 'PP', quantity: 1, current_quantity: 0 }, { title: 'P', quantity: 2, current_quantity: 1 }, { title: 'M', quantity: 1 }]).map(i => i.quantity + i.title), ['1P', '1M']);
  ok('troca em aberto segura o caso (Aline #9530)', C.travasDoCaso({ devolucoes_no_painel: [{ lista: 'troca ou devolução', status: 'pendente' }] }), ['troca ou devolução em aberto no painel']);
  {
    const dev = x => ({ lista: 'estorno ou crédito', pedido: '#9556', valor: 200.55, codigo: '48', ...x });
    const trava = (x, r) => C.travasDoCaso({ devolucoes_no_painel: C.marcarEncaminhadas([dev(x)], [{ codigo: '48', ...r }]) }).length;
    ok('devolução com o código na mão da cliente não segura o caso (Vera #9556)', [trava({}, { cliente_recebeu_codigo: true }), trava({}, { postado: true })], [0, 0]);
    ok('peça que chegou, código não entregue ou sem valor continuam segurando', [trava({}, { postado: true, chegou_na_loja: true }), trava({ chegou_em: '2026-12-09' }, { postado: true }),
      trava({}, {}), trava({ valor: 0 }, { postado: true }), trava({ codigo: null }, { postado: true })], [1, 1, 1, 1, 1]);
  }
  {
    // 25/12/2026: troca com a reversa enviada também não segura o caso
    const agora = Date.parse('2026-12-25T16:00:00Z');
    const troca = x => ({ lista: 'troca ou devolução', pedido: '#10051', status: 'pendente', codigo: '77', criado_em: '2026-12-18T10:00:00Z', ...x });
    const trava = (x, r, m) => C.travasDoCaso({ devolucoes_no_painel: C.marcarEncaminhadas([troca(x)], [{ codigo: '77', gerado_em: '2026-12-25T15:26:00Z', ...r }], m, agora) }).length;
    const aviso = (em, n = '10051') => [{ role: 'assistant', created_at: em, texto: `Oii, a autorização de postagem nos Correios da sua solicitação do pedido nº ${n} está pronta.` }];
    ok('troca com código entregue, postada ou avisada pelo botão não segura', [trava({}, { cliente_recebeu_codigo: true }), trava({}, { postado: true }), trava({}, {}, aviso('2026-12-25T15:30:00Z'))], [0, 0, 0]);
    ok('aviso de código antigo ou de outro pedido não vale', [trava({}, {}, aviso('2026-12-20T15:30:00Z')), trava({}, {}, aviso('2026-12-25T15:30:00Z', '100510'))], [1, 1]);
    ok('troca sem código, recusada, que chegou ou com código vencido segura', [trava({ codigo: null }, { postado: true }), trava({ recusada: true }, { postado: true }), trava({ chegou_na_loja: true }, { postado: true }),
      trava({}, { cliente_recebeu_codigo: true, codigo_vence_em: '2026-12-20T00:00:00Z' })], [1, 1, 1, 1]);
    ok('vencido mas já postado não segura', trava({}, { postado: true, codigo_vence_em: '2026-12-20T00:00:00Z' }), 0);
    const apv = x => ({ id: 'p', automatica: true, status: 'pendente', categoria: 'estorno', pedido: '10051', valor: 90, criado_em: '2026-12-24T10:00:00Z', ...x });
    const sup = (a, dev) => C.aprovacoesSuperadas({ aprovacoes: [apv(a)], devolucoes_no_painel: [dev] }).length;
    const dv = x => ({ lista: 'estorno ou crédito', pedido: '#10051', valor: 90, encaminhada: true, criado_em: '2026-12-10T10:00:00Z', ...x });
    ok('pergunta automática respondida pela devolução ou pelo pedido de troca sai', [sup({}, dv({})), sup({ valor: 200 }, dv({ criado_em: '2026-12-24T12:00:00Z' })),
      sup({}, troca({ encaminhada: true, pedido_de_troca: '#10994', atualizado_em: '2026-12-25T14:50:00Z' }))], [1, 1, 1]);
    const aprov = (v, e = true) => C.travasDoCaso({ aprovacoes: [apv({ status: 'aprovado', automatica: false, pedido: '9519', valor: v })], devolucoes_no_painel: [dv({ encaminhada: e })] }).length;
    ok('estorno já aprovado esperando a peça não segura; valor diferente ou peça na loja segura', [aprov(90), aprov(70), aprov(90, false)], [0, 1, 2]);
    ok('devolução lançada pela troca que cita o pedido original', [sup({ pedido: '9519' }, dv({ motivo: 'Pago no pedido #9519 (troca)' })), sup({ pedido: '951' }, dv({ motivo: 'Pago no pedido #9519' }))], [1, 0]);
    ok('pedido de pessoa, valor diferente, troca antiga, peça que chegou e outro pedido ficam', [sup({ automatica: false }, dv({})), sup({ valor: 200 }, dv({})),
      sup({}, troca({ encaminhada: true, pedido_de_troca: '#10620', atualizado_em: '2026-12-14T00:00:00Z' })), sup({}, dv({ encaminhada: undefined })), sup({ pedido: '9' }, dv({})), sup({ status: 'aprovado' }, dv({}))], [0, 0, 0, 0, 0, 0]);
    const ent = (a, em) => C.aprovacoesDaEntrega({ aprovacoes: [apv(a)] }, em).length;
    ok('pergunta automática de antes da entrega sai; de depois, de pessoa, já aprovada ou sem data de entrega fica', [ent({}, '2026-12-24T18:00:00Z'), ent({}, '2026-12-23T18:00:00Z'),
      ent({ automatica: false }, '2026-12-24T18:00:00Z'), ent({ status: 'aprovado' }, '2026-12-24T18:00:00Z'), ent({}, null)], [1, 0, 0, 0, 0]);
  }
  ok('prazo vencido sem envio segura', C.travasDoCaso({ pedidos: [{ numero: '#1', da_cliente: true, envio: 'não enviado', prazo: { passou_do_prazo: true } }] }).length, 1);
  ok('tudo resolvido não segura', C.travasDoCaso({ aprovacoes: [{ status: 'feito' }], devolucoes_no_painel: [{ lista: 'estorno ou crédito', etapa: 'concluido' }, { lista: 'troca ou devolução', status: 'resolvido' }], pedidos: [{ da_cliente: true, envio: 'fulfilled' }] }), []);
}

console.log('\nObservação do pedido no teto da Shopify (09/12/2026)');
{
  const sac = n => `[SAC 0${n}/12 10:00] nota ${n} ` + 'x'.repeat(1210);
  const velha = ['[11/11] nota da equipe', sac(1), sac(2), sac(3), sac(4)].join('\n');
  const r = C.notaNoPedido('[09/12] não enviar o preto', velha);
  const l = r.split('\n');
  ok('cabe no teto', r.length <= 4900, true);
  ok('a nova vai inteira no topo', l[0], '[09/12] não enviar o preto');
  ok('encolhe a mais velha', l[2].length, 140);
  ok('guarda a mais nova inteira', l[5], sac(4));
  ok('nenhuma nota some', l.length, 6);
  ok('observação curta não muda', C.notaNoPedido('a', 'b\nc'), 'a\nb\nc');
}

// Compra refeita e baixa de estorno já pago (10/12/2026, Claudia #10244 e Poliana #9230)
{
  const v = { numero: '#10244', da_cliente: true, pagamento: 'pending', total: '196.71', criado_em: '2026-12-03T17:04:26-03:00', cancelado_em: '2026-12-04T11:23:04-03:00' };
  const p = { numero: '#10246', pagamento: 'paid', total: '196.71', criado_em: '2026-12-03T17:10:24-03:00', cancelado_em: null };
  ok('acha o pedido pago da compra refeita', C.comprasRefeitas([v], [p])[0].pago_em_outro, '#10246');
  ok('leva o status do Mercado Pago', C.comprasRefeitas([v, { ...p, da_cliente: true, mercado_pago: { status: 'approved' } }], [])[0].mercado_pago, 'approved');
  ok('valor diferente não é a mesma compra', C.comprasRefeitas([v], [{ ...p, total: '300.00' }]), []);
  ok('pedido pago cancelado não conta', C.comprasRefeitas([v], [{ ...p, cancelado_em: '2026-12-05' }]), []);
  ok('pedido citado de outra cliente não conta', C.comprasRefeitas([{ ...v, da_cliente: false }], [p]), []);
  const est = (em, valor) => [{ numero: '#9230', da_cliente: true, envio: 'fulfilled', mercado_pago: { estornos: [{ em, valor, status: 'approved' }] } }];
  const ap = { id: 'a1', categoria: 'estorno', pedido: '9230', valor: 137.71, status: 'pendente', criado_em: '2026-12-09T10:00:00Z' };
  ok('estorno pago depois do pedido dá baixa', C.aprovacoesCumpridas({ aprovacoes: [ap], pedidos: est('2026-12-09T14:59:02-04:00', 137.71) }).length, 1);
  ok('e não segura mais o caso', C.travasDoCaso({ aprovacoes: [ap], pedidos: est('2026-12-09T14:59:02-04:00', 137.71) }), []);
  ok('estorno menor não dá baixa', C.aprovacoesCumpridas({ aprovacoes: [ap], pedidos: est('2026-12-09T14:59:02-04:00', 100) }).length, 0);
  ok('estorno antigo não dá baixa', C.aprovacoesCumpridas({ aprovacoes: [ap], pedidos: est('2026-11-09T14:59:02-04:00', 137.71) }).length, 0);
  ok('dois estornos abertos no mesmo pedido não dão baixa', C.aprovacoesCumpridas({ aprovacoes: [ap, { ...ap, id: 'a2' }], pedidos: est('2026-12-09T14:59:02-04:00', 137.71) }).length, 0);
  ok('crédito nunca dá baixa por estorno', C.aprovacoesCumpridas({ aprovacoes: [{ ...ap, categoria: 'outro' }], pedidos: est('2026-12-09T14:59:02-04:00', 137.71) }).length, 0);
}

console.log(`\n${total - falhas}/${total} passaram`);
if (falhas) process.exit(1);
