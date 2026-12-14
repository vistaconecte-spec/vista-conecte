/**
 * Pedido URGENTE passa na frente na divisão das peças prontas (main.js, prioridade da alocação).
 *
 * POR QUE ISTO EXISTE: em 08/12/2026 a Daiane (#10208) precisava do Macacão Amplo Off White
 * até 10/12. O pedido estava marcado URGENTE, mas o selo era só desenho: quando a peça
 * chegava, ia para quem comprou antes. Regra da Bárbara: cliente com data passa na frente,
 * sem avisar nada, e a peça sai assim que chega.
 *
 * Rodar:  node tests/urgente-fila.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(raiz, 'main.js'), 'utf8');

let falhas = 0, total = 0;
function ok(nome, cond) { total++; if (!cond) { falhas++; console.log('  ✗ ' + nome); } else console.log('  ✓ ' + nome); }

// Recorta o bloco real da fila (de GRANDE_MIN até a linha da prioridade) e roda com um mundo de mentira
const i = main.indexOf('  const GRANDE_MIN = 5;');
const f = main.indexOf('\n', main.indexOf('  const prioridade = p =>', i));
ok('bloco da prioridade encontrado', i > 0 && f > i);
const bloco = main.slice(i, f);
ok('a prioridade lê os urgentes do SAC', /sacUrgentes\(\)/.test(bloco) && /urgenteDoPedido\(urgPrio, p\.numero\)/.test(bloco));

const urgenteDoPedido = (urg, numero) => urg.get(String(numero || '').replace(/\D/g, ''));
function ordenar(pedidos, urgentes) {
  const fn = new Function('sacUrgentes', 'urgenteDoPedido', 'diasDesde', 'PARADO_CRITICO', 'PARADO_ATENCAO', 'lista',
    `${bloco}\nreturn lista.slice().sort((a, b) => (prioridade(b) - prioridade(a)) || (new Date(a.data || 0) - new Date(b.data || 0))).map(p => p.numero);`);
  const hoje = new Date('2026-12-08T12:00:00Z');
  const diasDesde = d => Math.floor((hoje - new Date(d)) / 86400000);
  return fn(() => new Map(urgentes.map(n => [n, { urgente: true }])), urgenteDoPedido, diasDesde, 30, 15, pedidos);
}
const ped = (numero, data, extra = {}) => ({ numero, data, itens: [{ qtd: 1 }], ...extra });
const lista = [
  ped('#9500', '2026-10-20T10:00:00Z'),            // atrasado 30+ dias
  ped('#9800', '2026-11-20T10:00:00Z'),            // comum, mais antigo
  ped('#10208', '2026-12-02T22:26:00Z'),           // urgente, novo
  ped('#10300', '2026-12-05T10:00:00Z', { troca: true }), // troca
];

const sem = ordenar(lista, []);
ok('sem urgente: a ordem antiga continua (troca, atrasado, antigo, novo)', JSON.stringify(sem) === JSON.stringify(['#10300', '#9500', '#9800', '#10208']));
const com = ordenar(lista, ['10208']);
ok('urgente passa na frente do atrasado e do mais antigo', JSON.stringify(com) === JSON.stringify(['#10300', '#10208', '#9500', '#9800']));
ok('a troca continua em primeiro', com[0] === '#10300');

// 14/12/2026 (#10286): troca esperando a peça antiga soltou o Macacão para a próxima cliente: vai para o fim da fila
const fim = ordenar([...lista, ped('#10286', '2026-12-04T10:00:00Z', { troca: true, fim_da_fila: true })], ['10208']);
ok('fim-da-fila fica atrás de todos, mesmo sendo troca e mais antigo', fim[fim.length - 1] === '#10286');
ok('fim-da-fila não muda a ordem dos outros', JSON.stringify(fim.slice(0, -1)) === JSON.stringify(com));

console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
