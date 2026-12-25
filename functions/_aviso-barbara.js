/**
 * Avisos pra Bárbara em ÁUDIO (09/12/2026, "todos os avisos em áudio agora").
 *
 * O número da loja não consegue mandar áudio: fora da janela de 24 h a Meta só aceita modelo, e modelo
 * não leva áudio. Então o aviso entra na fila avisos_voz e o robô do cofrinho, no notebook, busca, gera a
 * voz e manda pelo WhatsApp Business dela. AVISO NUNCA PODE SUMIR, por isso:
 *   - notebook sem pulso recente, ou fila fora do ar → texto na hora, pelo número da loja, como sempre foi
 *   - ficou na fila e ninguém falou em ATRASO_MIN → o vigia (de hora em hora) manda em texto
 */
import { SB_URL } from './_bling.js';
import { enviarModeloDaLoja } from './_whatsapp.js';
import { TEMPLATE_ALERTA } from './_casos.js';
import { PULSO_ID } from './_vigia.js';

export const PULSO_MIN = 25;    // o notebook bate de 15 em 15 min
export const ATRASO_MIN = 10;   // o robô busca a cada 30 s
const MAX_VOZ = 1500, MAX_TEXTO = 900;

export const limpar = (t, max = MAX_VOZ) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, max);
export function notebookVivo(pulsoEm, agora = Date.now()) {
  const t = Date.parse(pulsoEm || '');
  return !Number.isNaN(t) && agora - t <= PULSO_MIN * 60e3;
}

const cab = (k, mais = {}) => ({ apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json', ...mais });
async function fila(env, metodo, caminho, corpo) {
  const r = await fetch(`${SB_URL}/rest/v1/avisos_voz${caminho}`, {
    method: metodo, headers: cab(env.SUPABASE_SERVICE_ROLE_KEY || '', { Prefer: metodo === 'POST' ? 'return=minimal' : 'return=representation' }),
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  if (!r.ok) throw new Error('fila de avisos ' + r.status);
  return metodo === 'POST' ? null : r.json();
}
async function pulsoEm(env) {
  const r = await fetch(`${SB_URL}/rest/v1/vc_modelos?id=eq.${encodeURIComponent(PULSO_ID)}&select=em:dados->>em`, { headers: cab(env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '') });
  if (!r.ok) return null;
  return ((await r.json())[0] || {}).em || null;
}
const mandarTexto = (env, tel, texto) => enviarModeloDaLoja(env, tel, TEMPLATE_ALERTA, [limpar(texto, MAX_TEXTO)]);

/**
 * { via: 'audio' } quando entrou na fila; senão o retorno do envio em texto ({ erro } se falhou).
 * soTexto: pula o áudio (25/12/2026, Bárbara: a escalada da Vi, cliente xingando ou pedindo pessoa de novo, ela quer em texto).
 */
export async function avisarBarbara(env, tel, texto, { soTexto = false } = {}) {
  if (soTexto) return { ...(await mandarTexto(env, tel, texto)), via: 'texto' };
  try {
    if (notebookVivo(await pulsoEm(env))) { await fila(env, 'POST', '', { texto: limpar(texto) }); return { via: 'audio' }; }
  } catch (e) { console.log('aviso em áudio falhou, vai em texto:', e.message); }
  return { ...(await mandarTexto(env, tel, texto)), via: 'texto' };
}

const ABERTOS = 'falado_em=is.null&texto_em=is.null';
export const pendentes = env => fila(env, 'GET', `?${ABERTOS}&select=id,texto,criado_em&order=id.asc&limit=10`);
export const marcarFalado = (env, id) => fila(env, 'PATCH', `?id=eq.${Number(id)}`, { falado_em: new Date().toISOString() });

/** Ninguém falou a tempo: manda em texto. Marca antes de enviar e desmarca se a Meta recusar. */
export async function socorrerAtrasados(env, tel, agora = Date.now()) {
  const limite = encodeURIComponent(new Date(agora - ATRASO_MIN * 60e3).toISOString());
  const lista = await fila(env, 'GET', `?${ABERTOS}&criado_em=lt.${limite}&select=id,texto&order=id.asc&limit=5`);
  let saiu = 0;
  for (const a of lista) {
    const meu = await fila(env, 'PATCH', `?id=eq.${a.id}&${ABERTOS}`, { texto_em: new Date(agora).toISOString() });
    if (!meu.length) continue;   // o robô falou neste meio tempo
    const s = await mandarTexto(env, tel, a.texto).catch(e => ({ erro: e.message }));
    if (s.erro) await fila(env, 'PATCH', `?id=eq.${a.id}`, { texto_em: null }); else saiu++;
  }
  return saiu;
}
