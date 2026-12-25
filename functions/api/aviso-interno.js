/**
 * /api/aviso-interno (exige sessão da dona ou X-VC-Token, como todo /api)
 *
 * Porta única dos avisos pra Bárbara. Desde 09/12/2026 ela recebe em ÁUDIO (functions/_aviso-barbara.js):
 *   POST { texto }        → aviso novo; { enviado, via: 'audio' | 'texto' }
 *   POST { texto, so_texto: true } → sempre em texto, pelo número da loja (escalada da Vi, 25/12/2026)
 *   GET                   → o que o robô do notebook ainda tem que falar
 *   POST { falado: id }   → o robô mandou
 * Quem chama: robô de etiquetas da Frenet, resumo do celular e as rotinas do Claude.
 */
import { json } from '../_bling.js';
import { avisarBarbara, pendentes, marcarFalado, limpar } from '../_aviso-barbara.js';

export async function onRequestGet({ env }) {
  try { return json({ avisos: await pendentes(env) }); } catch (e) { return json({ erro: e.message }, 502); }
}

export async function onRequestPost({ env, request }) {
  let b = {};
  try { b = await request.json(); } catch { return json({ erro: 'corpo inválido' }, 400); }
  try {
    if (b.falado) { await marcarFalado(env, b.falado); return json({ ok: true }); }
    const texto = limpar(b.texto);
    if (!texto) return json({ erro: 'texto vazio' }, 400);
    if (!env.VIGIA_AVISO_WA) return json({ erro: 'VIGIA_AVISO_WA ausente' }, 500);
    const s = await avisarBarbara(env, env.VIGIA_AVISO_WA, texto, { soTexto: b.so_texto === true });
    if (s.erro) return json({ enviado: false, erro: s.erro, detalhe: s.detalhe }, 502);
    return json({ enviado: true, via: s.via });
  } catch (e) {
    return json({ enviado: false, erro: e.message }, 502);
  }
}
