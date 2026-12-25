/**
 * Aba PACOTES PARADOS (main.js): em que coluna cada pacote cai e o que o cartão mostra.
 *
 * POR QUE ISTO EXISTE: em 25/12/2026 havia pacote sem movimento desde 08/12 com acareação aberta por telefone
 * e nenhum lugar dizendo o protocolo, o prazo da resposta ou quem cobrar (Géli #10108). Pacote que some do
 * quadro sozinho é cliente esquecida; pacote que fica no quadro depois de entregue é trabalho à toa.
 *
 * Rodar:  node tests/pacotes-parados.test.mjs
 */
import { readFileSync } from 'node:fs';
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  if (JSON.stringify(real) === JSON.stringify(esperado)) return console.log(`  ✓ ${nome}`);
  falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`);
}
const i = main.indexOf('const PAC_ETAPAS'), f = main.indexOf('function pacRender()');
if (i < 0 || f < 0) throw new Error('trecho da aba não encontrado');
const { pacEtapa, pacSomaUteis, pacJuntar, pacCartaoHtml, pacTextoChamado } = new Function(main.slice(i, f) + '; return { pacEtapa, pacSomaUteis, pacJuntar, pacCartaoHtml, pacTextoChamado };')();
const p = (extra = {}) => ({ codigo: 'AP111111111BR', pedido: '10108', cliente: 'Ana', cidade: 'Osasco SP', transportadora: 'Correios', etiqueta_em: '2026-12-01T12:00:00Z',
  pecas: ['1x Vestido Teste'], valor: 169.4, estado: 'parado', desde: '2026-12-08T10:00:00-03:00', texto: 'Objeto em transferência', dias: 13, ...extra });
const aberta = { id: 'AP111111111BR', aberta_em: '2026-12-18T12:00:00Z' };

console.log('1) A coluna sai da leitura e do que foi anotado');
ok('parou e ninguém mexeu: abrir', pacEtapa(p(), null), 'abrir');
ok('etiqueta que nunca foi lida: abrir', pacEtapa(p({ estado: 'sem_leitura' }), null), 'abrir');
ok('acareação anotada: aberta', pacEtapa(p(), aberta), 'aberta');
ok('a transportadora registrou a perda: perda, com ou sem acareação', [pacEtapa(p({ estado: 'perda' }), null), pacEtapa(p({ estado: 'perda' }), aberta)], ['perda', 'perda']);
ok('perda confirmada por telefone', pacEtapa(p(), { ...aberta, perda_em: 'x' }), 'perda');
ok('andou depois da acareação', pacEtapa(p({ estado: 'andando', desde: '2026-12-22T10:00:00-03:00' }), aberta), 'andou');
ok('andando com leitura de antes da acareação não conta', pacEtapa(p({ estado: 'andando', desde: '2026-12-16T10:00:00-03:00' }), aberta), 'aberta');
ok('chegou: sai sozinho, mesmo dado como perdido', [pacEtapa(p({ estado: 'entregue' }), aberta), pacEtapa(p({ estado: 'entregue' }), { ...aberta, perda_em: 'x' }), pacEtapa(p({ estado: 'entregue' }), null)], ['resolvido', 'resolvido', null]);
ok('voltando para a loja tem coluna própria', [pacEtapa(p({ estado: 'volta' }), null), pacEtapa(p({ estado: 'volta' }), aberta)], ['volta', 'volta']);
ok('chegou de volta na loja não some: a cliente segue sem a peça', pacEtapa(p({ estado: 'voltou' }), null), 'volta');
ok('andando sem acareação não aparece', pacEtapa(p({ estado: 'andando' }), null), null);

console.log('2) Leitura do robô e anotação juntas');
ok('robô parou de listar: o cartão continua com a foto do dia', pacJuntar({ itens: [] }, { itens: [{ ...aberta, foto: p() }] }).map(x => [x.pedido, x.etapa]), [['10108', 'aberta']]);
ok('leitura nova vale mais que a foto', pacJuntar({ itens: [p({ dias: 20 })] }, { itens: [{ ...aberta, foto: p() }] })[0].dias, 20);
ok('leitura que falhou não apaga o que foi anotado', pacJuntar({ erro: true }, { itens: [{ ...aberta, foto: p() }] }).length, 1);

console.log('3) Prazo de resposta');
const br = d => d.toISOString().slice(0, 10);
ok('três dias úteis pulam o fim de semana', br(pacSomaUteis('2026-12-04T12:00:00Z', 3)), '2026-12-09');
ok('Natal e fim de semana não contam', br(pacSomaUteis('2026-12-23T12:00:00Z', 3)), '2026-12-29');

console.log('4) O cartão');
const x = pacJuntar({ itens: [p({ cobrando: true })] }, { itens: [{ ...aberta, protocolo: 'CI123', prazo_em: '2026-12-23T12:00:00Z', notas: [{ em: '2026-12-20T12:00:00Z', texto: 'sem retorno' }] }] })[0];
const h = pacCartaoHtml(x);
ok('mostra pedido, protocolo, prazo vencido, resposta e o caso da cliente', ['#10108', 'CI123', 'resposta venceu em 23/12', 'sem retorno', 'caso aberto no atendimento'].map(t => h.includes(t)), [true, true, true, true, true]);
ok('nada de estorno na tela', /estornar|devolver o dinheiro/i.test(h), false);
ok('nome com código não vira código', pacCartaoHtml({ ...x, cliente: '<img src=x>' }).includes('<img'), false);
const t = pacTextoChamado(x);
ok('texto do chamado leva código, última leitura e valor', ['AP111111111BR', '08/12/2026', 'R$ 169,40', 'Vestido Teste'].map(v => t.includes(v)), [true, true, true, true]);
ok('sem leitura diz isso, sem inventar data', /nenhuma leitura/.test(pacTextoChamado({ ...x, estado: 'sem_leitura' })), true);

console.log('5) A gravação');
ok('mescla em vez de sobrescrever', main.includes("salvarListaCompartilhada('pacotes-acomp', 'itens', cfg)"), true);
ok('a tela nunca grava a linha do robô', /salvarNuvem\w*\('hist:pacotes-parados'/.test(main), false);

console.log(falhas ? `\n✗ ${falhas} de ${total} falharam` : `\n✓ ${total}/${total}`);
if (falhas) process.exit(1);
