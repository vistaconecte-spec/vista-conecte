/**
 * Avisos da Bárbara em áudio (functions/_aviso-barbara.js). POR QUE ISTO EXISTE: o áudio depende do
 * notebook, e aviso não pode sumir quando ele está desligado nem sair duas vezes.
 * Rodar:  node tests/aviso-voz.test.mjs
 */
const { avisarBarbara, socorrerAtrasados, notebookVivo, limpar } = await import('../functions/_aviso-barbara.js');
let falhas = 0, total = 0;
const ok = (nome, real, esp) => { total++; const b = JSON.stringify(real) === JSON.stringify(esp); if (!b) falhas++; console.log(`  ${b ? '✓' : '✗'} ${nome}${b ? '' : ` esperado ${JSON.stringify(esp)} obtido ${JSON.stringify(real)}`}`); };

const env = { SUPABASE_SERVICE_ROLE_KEY: 's', SUPABASE_ANON_KEY: 'a', META_ACCESS_TOKEN: 'm' };
let mundo, chamadas;
const resp = (o, status = 200) => new Response(JSON.stringify(o), { status });
globalThis.fetch = async (url, o = {}) => {
  url = String(url); const m = o.method || 'GET';
  if (url.includes('vc_modelos')) return resp(mundo.pulso ? [{ em: mundo.pulso }] : []);
  if (url.includes('avisos_voz')) {
    if (mundo.filaFora) return resp({}, 500);
    if (m === 'POST') { chamadas.push('fila'); return new Response(null, { status: 201 }); }
    if (m === 'GET') return resp(mundo.atrasados || []);
    const c = JSON.parse(o.body); chamadas.push(c.texto_em === null ? 'desmarca' : 'marca');
    return resp(mundo.jaFalado ? [] : [{ id: 1 }]);
  }
  if (m === 'POST') { chamadas.push('texto'); return mundo.metaRecusa ? resp({ error: { message: 'x', code: 1 } }, 400) : resp({ messages: [{ id: 'wamid.1' }] }); }
  return resp({ data: [{ name: 'alerta_interno_vi', status: 'APPROVED', language: 'pt_BR', components: [{ type: 'BODY', text: 'Alerta {{1}}' }] }] });
};
const rodar = async (m, f) => { mundo = m; chamadas = []; const r = await f(); return [r, chamadas]; };
const agora = new Date().toISOString(), velho = new Date(Date.now() - 60 * 60e3).toISOString();
const avisar = () => avisarBarbara(env, '5548999999999', 'teste').then(r => [r.via, !!r.erro]);

ok('notebook ligado: vai pra fila de áudio', await rodar({ pulso: agora }, avisar), [['audio', false], ['fila']]);
ok('notebook sem pulso: texto na hora', await rodar({ pulso: velho }, avisar), [['texto', false], ['texto']]);
ok('fila fora do ar: texto na hora', await rodar({ pulso: agora, filaFora: true }, avisar), [['texto', false], ['texto']]);
ok('Meta recusou: devolve erro', await rodar({ pulso: null, metaRecusa: true }, avisar), [['texto', true], ['texto']]);
const socorro = () => socorrerAtrasados(env, '5548999999999');
ok('ninguém falou: sai em texto uma vez', await rodar({ atrasados: [{ id: 1, texto: 'a' }] }, socorro), [1, ['marca', 'texto']]);
ok('robô falou no meio: não repete', await rodar({ atrasados: [{ id: 1, texto: 'a' }], jaFalado: true }, socorro), [0, ['marca']]);
ok('texto recusado volta pra fila', await rodar({ atrasados: [{ id: 1, texto: 'a' }], metaRecusa: true }, socorro), [0, ['marca', 'texto', 'desmarca']]);
ok('pulso ilegível não é notebook vivo', notebookVivo('x'), false);
ok('limpa quebra de linha', limpar(' a\n b '), 'a b');
console.log(`\n${total - falhas}/${total} ok`);
if (falhas) process.exit(1);
