/**
 * Aba RECLAME AQUI (main.js): em que coluna cada reclamação cai, o que cada botão muda e o que o cartão mostra.
 *
 * POR QUE ISTO EXISTE: em 26/12/2026 havia 3 clientes que responderam no site (a mais antiga de agosto) esperando
 * a loja, e nenhum lugar dizendo quem já tinha recebido brinde ou avaliado.
 *
 * Rodar:  node tests/reclame-aqui.test.mjs
 */
import { readFileSync } from 'node:fs';
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
let falhas = 0, total = 0;
function ok(nome, real, esperado) {
  total++;
  if (JSON.stringify(real) === JSON.stringify(esperado)) return console.log(`  ✓ ${nome}`);
  falhas++; console.log(`  ✗ ${nome}\n      esperado: ${JSON.stringify(esperado)}\n      obtido:   ${JSON.stringify(real)}`);
}
const i = main.indexOf('const RCL_ETAPAS'), f = main.indexOf('function rclRender()');
if (i < 0 || f < 0) throw new Error('trecho da aba não encontrado');
const { rclEtapa, rclAplicar, rclNota, rclCartaoHtml } = new Function(main.slice(i, f) + '; return { rclEtapa, rclAplicar, rclNota, rclCartaoHtml };')();
const T = '2026-12-26T15:00:00Z';
const novo = (extra = {}) => ({ id: '111111111', cliente: 'Ana', pedido: '10001', cidade: 'Osasco', titulo: 'Atraso', reclamada_em: '2026-12-20T12:00:00-03:00', notas: [], ...extra });

console.log('1) O caminho de uma reclamação');
const t = novo(), passos = [rclEtapa(t)];
for (const [a, d] of [['respondida', {}], ['replica', {}], ['respondida', {}], ['mimo', { mimo: 'ecobag' }], ['avaliada', { nota: 9, resolvida: true }]]) { rclAplicar(t, a, d, T); passos.push(rclEtapa(t)); }
ok('responder, brinde, réplica, brinde, avaliação, fim', passos, ['responder', 'mimo', 'replica', 'mimo', 'avaliar', 'fim']);
ok('sem brinde também vai para a espera', rclEtapa(novo({ respondida: true, sem_mimo: true })), 'avaliar');
ok('brinde antes da resposta não tira da fila de responder', rclEtapa(novo({ mimo_em: T })), 'responder');
ok('desativada sai do quadro mesmo sem resposta', rclEtapa(novo({ desativada_em: T })), 'fim');
ok('nota zero conta como avaliada', rclEtapa(novo({ respondida: true, avaliada_em: T, nota: 0 })), 'fim');

console.log('2) Desfazer');
const u = novo({ respondida: true }); rclAplicar(u, 'desativada', {}, T); rclAplicar(u, 'nota', { texto: 'oi' }, T); rclAplicar(u, 'desfazer', {}, T);
ok('volta como estava e mantém a anotação', [rclEtapa(u), 'desativada_em' in u, u.notas.length, u.id], ['mimo', false, 1, '111111111']);
ok('sem nada para desfazer, não mexe', rclAplicar(novo(), 'desfazer', {}, T), false);
ok('ação desconhecida não mexe', rclAplicar(novo(), 'xyz', {}, T), false);

console.log('3) A nota');
ok('aceita de 0 a 10, com vírgula', ['0', '10', '8,5', ' 7 '].map(rclNota), [0, 10, 8.5, 7]);
ok('recusa o que não é nota', ['', '11', '-1', 'dez', null].map(rclNota), [null, null, null, null, null]);

console.log('4) O cartão');
const h = rclCartaoHtml(t);
ok('mostra pedido, brinde e nota', ['#10001', 'enviado: ecobag', 'avaliou, nota 9', 'marcou como resolvida'].map(v => h.includes(v)), [true, true, true, true]);
ok('nome com código não vira código', rclCartaoHtml(novo({ cliente: '<img src=x>', cod: '"><script>' })).match(/<img|<script/), null);
ok('nada de estorno na tela', /estorn/i.test(h), false);

console.log('5) A gravação');
ok('mescla em vez de sobrescrever', main.includes("salvarListaCompartilhada('reclame-aqui', 'itens', cfg)"), true);

console.log(falhas ? `\n✗ ${falhas} de ${total} falharam` : `\n✓ ${total}/${total}`);
if (falhas) process.exit(1);
