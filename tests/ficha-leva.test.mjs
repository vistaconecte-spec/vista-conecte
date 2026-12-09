/**
 * Teste da FICHA: uma leva por folha (main.js, gerarFicha).
 *
 * POR QUE ISTO EXISTE (29/08/2026): a ficha desenhava a leva 1 e a 2ª leva na MESMA folha,
 * em duas seções, e somava as duas no "TOTAL GERAL". A produção se perdia — as duas levas
 * podem estar em ETAPAS diferentes (a leva 1 já em costura e a 2ª ainda no corte), então o
 * papel misturava o que é para cortar agora com o que não é, e o total não era o total de
 * nada. Hoje cada leva tem a sua folha.
 *
 * Este teste RODA a gerarFicha de verdade, com o DOM e a nuvem de mentira, e confere o HTML
 * que sairia na impressora — regex sobre o código não pegaria a soma errada.
 *
 * Rodar:  node tests/ficha-leva.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(raiz, 'main.js'), 'utf8');

let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  const bateu = JSON.stringify(real) === JSON.stringify(esperado);
  if (!bateu) { falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`); }
  else console.log(`  ✓ ${nome}`);
}

const i = main.indexOf('async function gerarFicha(');
const src = main.slice(i, main.indexOf('\n}', i) + 2);

const DEF = {
  nome: 'Calça Pantalona Moletom', tecido: 'Moletom', consumo: 1.3,
  componentes: '2 Frentes – 2 Costas', obs: '',
  cores: ['Preto', 'Nude'], aberto: {},
};
// Leva 1: 10 peças em duas cores. 2ª leva: 7 peças só no Preto.
// Somadas dariam 17 — o número que a folha NÃO pode mais mostrar.
const SALVO = {
  nome: 'Calça Pantalona Moletom',
  status: 'Em costura', prazo: '2026-09-01',
  status2: 'Em corte',  prazo2: '2026-09-20',
  prod:  { Preto: [1, 2, 3, 0, 0], Nude: [4, 0, 0, 0, 0] },
  prod2: { Preto: [0, 0, 0, 7, 0], Nude: [0, 0, 0, 0, 0] },
};

// Roda a ficha com o DOM de mentira e devolve o HTML que iria para a impressora.
async function ficha(leva, salvo = SALVO, piloto = false, def = DEF) {
  let saida = null;
  const fn = new Function(
    'MODELOS', 'loadLocal', 'coresDoModelo', 'tamanhosDe', 'document', 'urlToBase64', 'modeloAtual', 'window', 'ehPiloto', 'arqCroquisDoModelo',
    main.slice(main.indexOf('function crtEntradaNoCorte('), main.indexOf('function crtGruposDeLeva(')) + src + '; return gerarFicha;'
  )(
    { 'calca-pantalona': def },
    k => (k === 'vc:calca-pantalona' ? salvo : null),
    def => def.cores,
    () => ['PP', 'P', 'M', 'G', 'GG'],
    { getElementById: () => null, querySelectorAll: () => [] },
    async () => null,
    null,
    { open: () => ({ document: { write: h => { saida = h; }, close: () => {} } }) },
    () => piloto,
    async () => [] // croquis da pasta da MODELAGEM (7ebee5b): sem pasta no teste
  );
  await fn('calca-pantalona', leva);
  return saida;
}

const f1 = await ficha(1);
const f2 = await ficha(2);

console.log('\n1) Cada folha traz UMA leva — nunca as duas somadas');
ok('a folha da leva 1 conta só as peças dela', /10 peças/.test(f1), true);
ok('a folha da 2ª leva conta só as peças dela', /7 peças/.test(f2), true);
ok('nenhuma das duas mostra a soma das levas',
   /17 peças/.test(f1) || /17 peças/.test(f2), false);
ok('e a linha final não se chama mais TOTAL GERAL (não é o total do modelo)',
   /TOTAL GERAL/.test(f1) || /TOTAL GERAL/.test(f2), false);
ok('a folha não tem mais faixa de seção separando leva de leva',
   /section-hd/.test(f1) || /section-hd/.test(f2), false);
ok('o 7 da 2ª leva não aparece na folha da leva 1',
   />7</.test(f1), false);

console.log('\n2) A folha diz QUAL leva é (duas fichas do mesmo modelo ficariam idênticas)');
ok('leva 1 sai marcada como principal', /Leva principal/.test(f1), true);
ok('2ª leva sai marcada como 2ª', /2ª leva de produção/.test(f2), true);

console.log('\n3) Status e prazo são os DAQUELA leva');
ok('a leva 1 traz o status dela', /Status <strong>Em costura<\/strong>/.test(f1), true);
ok('a 2ª leva traz o status dela', /Status <strong>Em corte<\/strong>/.test(f2), true);
ok('e cada uma traz o prazo dela (a 2ª leva tem prazo2 próprio)',
   [/01\/09\/2026/.test(f1), /20\/09\/2026/.test(f2)], [true, true]);
ok('a folha não fala do status da outra leva', /Status 2ª leva/.test(f1), false);

console.log('\n4) Cor zerada na 2ª leva não vira linha (tecido que ninguém pediu)');
ok('o Nude está na folha da leva 1 (tem 4 peças)', /Nude/.test(f1), true);
ok('e some da folha da 2ª leva (tem 0)', /Nude<\/td>/.test(f2), false);
// A faixa "Cores" é o que ele lê antes de separar o rolo: prometer cor que não está na
// tabela abaixo manda buscar tecido à toa.
ok('e some também da faixa de cores do topo, não só da tabela',
   /<span class="cor-tag">Nude<\/span>/.test(f2), false);
ok('mas continua na faixa da leva 1', /<span class="cor-tag">Nude<\/span>/.test(f1), true);

console.log('\n5) Sem leva no argumento, vale a que está EM CORTE');
// A regra vem da Bárbara: a ficha é o papel do corte, então quem manda é o status "Em corte".
const auto = await ficha(undefined);
ok('escolheu a 2ª leva, que é a que está em corte', /2ª leva de produção/.test(auto), true);
ok('e com ela veio o número da 2ª leva', /7 peças/.test(auto), true);

const soLeva1 = await ficha(undefined, { ...SALVO, status: 'Em corte', status2: '' });
ok('leva 1 em corte e 2ª sem status → sai a leva 1', /Leva principal/.test(soLeva1), true);

const semStatus = await ficha(undefined, { ...SALVO, status: '', status2: '' });
ok('nenhuma com status → cai na leva 1', /Leva principal/.test(semStatus), true);

const so2 = await ficha(undefined, { ...SALVO, status: '', status2: 'Comprando tecido' });
ok('só a 2ª tem status → sai a 2ª', /2ª leva de produção/.test(so2), true);

console.log('\n6) Cada botão de ficha manda a leva do SEU card');
const corte   = main.slice(main.indexOf('function renderCorte()'), main.indexOf('// ─── ABA COSTURA'));
const costura = main.slice(main.indexOf('function renderCostura()'), main.indexOf('// ─── FATURAMENTO DA COSTURA'));
const html    = readFileSync(join(raiz, 'index.html'), 'utf8');
ok('a ficha da aba CORTE sai com a leva daquele card',
   /gerarFicha\('\$\{l\.key\}',\$\{l\.leva\}\)/.test(corte), true);
ok('a da aba COSTURA também', /gerarFicha\('\$\{l\.key\}',\$\{l\.leva\}\)/.test(costura), true);
ok('e a 2ª leva da tela do modelo tem botão próprio (o de cima é o da principal)',
   /onclick="gerarFicha\(modeloAtual,2\)"/.test(html), true);

console.log('\n7) Peça em pilotagem sai carimbada como PILOTO');
// "Peça em pilotagem não pode ser confundida com peça de produção na hora de mandar
// corte/compra" (comentário do grupo PILOTOS, no data.js). Piloto tem molde de UM tamanho e
// se corta UMA peça — cortar a grade inteira achando que é produção é rolo perdido.
const pil = await ficha(1, { ...SALVO, status: 'Em corte' }, true);
ok('a folha do piloto carimba no cabeçalho, não só na observação do rodapé',
   /class="ficha-piloto">Piloto — peça de prova</.test(pil), true);
// Piloto se corta UMA peça, então o singular é o caso comum justamente nesta folha.
const uma = await ficha(1, { ...SALVO, prod: { Preto: [0, 0, 1, 0, 0] }, prod2: {} }, true);
ok('uma peça só sai no singular, não "1 peças"', /1 peça</.test(uma), true);
ok('e a peça de produção não ganha carimbo nenhum', /class="ficha-piloto"/.test(f1), false);
ok('o carimbo é moldura, não tarja pintada (a folha é de pouca tinta)',
   /\.ficha-piloto \{[^}]*border: 2px solid #000/.test(pil)
   && !/\.ficha-piloto \{[^}]*background/.test(pil), true);

// No piloto, tecido e consumo ficam vazios DE PROPÓSITO (data.js): número chutado aqui vira
// metragem errada na compra. "0m" seria um número — e o cortador separa rolo por ele.
const PILOTO_DEF = { ...DEF, tecido: '', consumo: 0 };
const semDados = await ficha(1, { ...SALVO, tecido: '', consumo: 0 }, true, PILOTO_DEF);
// Sem regex: o valor impresso ao lado do rotulo, lido na unha. A folha traz um comentario
// HTML que cita "0m" ao explicar a regra, e um /0m/ solto casaria com ele em vez do numero.
const valorDe = (html, rotulo) => {
  const marca = '<div class="item-label">' + rotulo + '</div>';
  const i = html.indexOf(marca);
  if (i < 0) return null;
  const abre = '<div class="item-val">';
  const j = html.indexOf(abre, i);
  if (j < 0) return null;
  const ini = j + abre.length;
  return html.slice(ini, html.indexOf('<', ini));
};
ok('sem consumo definido a folha diz travessão, não "0m"', valorDe(semDados, 'Consumo / Peça'), '—');
ok('e o tecido em branco também vira travessão', valorDe(semDados, 'Tecido'), '—');
ok('mas a peça de produção continua mostrando os números dela',
   [valorDe(f1, 'Tecido'), valorDe(f1, 'Consumo / Peça')], ['Moletom', '1.3m']);


console.log('\n7b) Cor com peça na leva e fora do cadastro também sai na folha');
// 28/10/2026: Cropped Frente Única com 2 peças Off White na leva e Off White fora do cadastro
// saiu com a ficha em branco para o cortador.
const foraCadastro = await ficha(1, { ...SALVO, prod: { Preto: [0, 0, 0, 0, 0], 'Off White': [0, 0, 1, 1, 0] } });
ok('a linha da cor fora do cadastro aparece', /Off White/.test(foraCadastro), true);
ok('e o total conta as 2 peças', /2 peças/.test(foraCadastro), true);
const zerada = await ficha(1, { ...SALVO, prod: { Preto: [1, 0, 0, 0, 0], Uva: [0, 0, 0, 0, 0] } });
ok('cor fora do cadastro sem peça não vira linha', /Uva/.test(zerada), false);
console.log('\n8) Quem decide se é piloto é o grupo PILOTOS da barra lateral');
// Sem flag nova no modelo: quando o piloto é aprovado a chave muda de grupo e o carimbo
// some sozinho. Uma flag separada dependeria de alguém lembrar de apagá-la.
const dataJs = readFileSync(join(raiz, 'data.js'), 'utf8');
// O bloco inteiro de pilotagem: ehPiloto sozinho não roda, ele pergunta às outras duas.
const blocoPiloto = main.slice(main.indexOf('function noGrupoPilotos('),
                               main.indexOf('async function gravarAprovacaoPiloto('));
const ESTRUTURA = new Function(dataJs + '; return SIDEBAR_ESTRUTURA;')();
// `aprovados` é o que estaria salvo na linha do Supabase
const comBanco = (estrutura, aprovados = {}) => new Function(
  'SIDEBAR_ESTRUTURA', 'loadLocal', 'PILOTO_KEY',
  blocoPiloto + '; return { ehPiloto, noGrupoPilotos, pilotoAprovado };'
)(estrutura, () => ({ aprovados }), 'pilotos-aprovados');

const eh = comBanco(ESTRUTURA).ehPiloto;
ok('a coleção nova de 28/08 é piloto', [eh('vestido-sereia'), eh('top-laco')], [true, true]);
ok('peça de produção não é', [eh('calca-pantalona'), eh('macacao-amplo')], [false, false]);
ok('chave que não existe não quebra', eh('nao-existe'), false);
ok('aprovado o piloto, a chave muda de grupo e o carimbo some sozinho',
   comBanco(ESTRUTURA.map(g => g.titulo === 'PILOTOS'
     ? { ...g, modelos: g.modelos.filter(k => k !== 'top-laco') } : g)).ehPiloto('top-laco'), false);
ok('e sem o grupo PILOTOS nada é piloto (não explode)',
   comBanco(ESTRUTURA.filter(g => g.titulo !== 'PILOTOS')).ehPiloto('top-laco'), false);

console.log('\n9) O botão "Peça aprovada" tira o PILOTO antes do commit');
// Mover a chave de grupo é commit, não clique — e ela aprova a peça na prova, no meio da
// semana. A aprovação fica numa linha do Supabase e vale na hora; a folha para de carimbar
// PILOTO no mesmo minuto, senão a oficina corta UMA peça quando já era para cortar a grade.
const aprovada = comBanco(ESTRUTURA, { 'top-laco': '2026-08-29T12:00:00.000Z' });
ok('aprovada, deixa de ser piloto sem esperar deploy', aprovada.ehPiloto('top-laco'), false);
ok('mas a chave continua no grupo PILOTOS do data.js (é de lá que sai o selo APROVADA)',
   aprovada.noGrupoPilotos('top-laco'), true);
ok('e a irmã não aprovada segue piloto', aprovada.ehPiloto('vestido-sereia'), true);
ok('aprovar peça que nunca foi piloto não a torna nada',
   comBanco(ESTRUTURA, { 'calca-pantalona': 'x' }).ehPiloto('calca-pantalona'), false);
ok('linha da nuvem vazia ou estranha não quebra a leitura',
   new Function('SIDEBAR_ESTRUTURA', 'loadLocal', 'PILOTO_KEY',
     blocoPiloto + '; return ehPiloto;')(ESTRUTURA, () => null, 'k')('top-laco'), true);

console.log('\n10) Botão "Aprovar piloto" escolhe o grupo e a peça muda de grupo sem commit');
// 07/10/2026: o grupo escolhido fica em `grupos` na mesma linha e estruturaEfetiva aplica
// por cima do data.js. A chave do modelo não muda (pedidos/estoque continuam ligados).
const comGrupos = (aprovados, grupos) => new Function(
  'SIDEBAR_ESTRUTURA', 'loadLocal', 'PILOTO_KEY',
  blocoPiloto + '; return { ehPiloto, noGrupoPilotos, estruturaEfetiva, grupoAprovadoDe };'
)(ESTRUTURA, () => ({ aprovados, grupos }), 'pilotos-aprovados');
const movida = comGrupos({ 'top-laco': 'x' }, { 'top-laco': 'TOPS' });
const est = movida.estruturaEfetiva();
ok('sai de PILOTOS', est.find(g => g.titulo === 'PILOTOS').modelos.includes('top-laco'), false);
ok('entra em TOPS', est.find(g => g.titulo === 'TOPS').modelos.includes('top-laco'), true);
ok('deixa de ser piloto e de mostrar o selo APROVADA',
   [movida.ehPiloto('top-laco'), movida.noGrupoPilotos('top-laco')], [false, false]);
ok('não mexe no SIDEBAR_ESTRUTURA original',
   ESTRUTURA.find(g => g.titulo === 'PILOTOS').modelos.includes('top-laco'), true);
ok('a irmã continua em PILOTOS', movida.ehPiloto('vestido-sereia'), true);
ok('grupo que não existe deixa a peça em PILOTOS em vez de sumir',
   comGrupos({ 'top-laco': 'x' }, { 'top-laco': 'NAO-EXISTE' }).noGrupoPilotos('top-laco'), true);
ok('o grupo NOVA COLEÇÃO existe no data.js (destino do Aprovar piloto)',
   ESTRUTURA.some(g => g.titulo === 'NOVA COLEÇÃO'), true);
const novaCol = comGrupos({ bata: 'x' }, { bata: 'NOVA COLEÇÃO' }).estruturaEfetiva();
ok('aprovada, a peça vai para NOVA COLEÇÃO',
   novaCol.find(g => g.titulo === 'NOVA COLEÇÃO').modelos.includes('bata'), true);
ok('linha antiga só com aprovados continua funcionando',
   comGrupos({ 'top-laco': 'x' }, undefined).noGrupoPilotos('top-laco'), true);

console.log(`\n${falhas ? '✗' : '✓'} ${total - falhas}/${total} passaram\n`);
process.exit(falhas ? 1 : 0);
