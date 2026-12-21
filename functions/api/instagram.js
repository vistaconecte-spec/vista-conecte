/**
 * Cloudflare Pages Function: /api/instagram  (exige sessão, como toda /api)
 * Acompanhamento do Direct do @vistaconecte (pedido da Bárbara em 21/12/2026: "começar a acompanhar
 * o trabalho que é feito por ali"). Só LÊ: responder pelo painel depende do Advanced Access de
 * instagram_manage_messages, que ainda passa pela revisão da Meta.
 *
 * GET ?acao=conversas[&apos=<cursor>]   uma página (50) de conversas, cada uma com as 20 últimas mensagens
 * GET ?acao=conversa&id=<conversa>       até 60 mensagens de uma conversa, com anexos
 *
 * A resposta é o JSON da Graph API repassado quase cru: parsear ~150 KB aqui estoura o limite de CPU
 * da Cloudflare (10 ms, erro 1102). Quem monta lista e números é a tela (/instagram.html).
 * O token da página vai na URL da Graph e volta dentro de paging.next: é apagado antes de sair.
 *
 * Env: META_ACCESS_TOKEN (System User api-vista, task MESSAGING na página Conecte), IG_PAGE_ID opcional.
 */
const G = 'https://graph.facebook.com/v21.0';
const PAGINA_PADRAO = '112014130183134'; // página Facebook "Conecte", ligada ao @vistaconecte
const CURSOR = /^[A-Za-z0-9_\-=]{1,600}$/;
const ID_CONVERSA = /^[A-Za-z0-9_\-=]{10,300}$/;

let cache = { token: null, ate: 0 };

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function tokenDaPagina(env, pagina) {
  if (cache.token && Date.now() < cache.ate) return cache.token;
  const r = await fetch(`${G}/${pagina}?fields=access_token&access_token=${encodeURIComponent(env.META_ACCESS_TOKEN)}`);
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) throw new Error('não consegui o token da página: ' + (d.error?.message || r.status));
  cache = { token: d.access_token, ate: Date.now() + 60 * 60 * 1000 };
  return cache.token;
}

async function repassar(url) {
  const r = await fetch(url);
  const txt = (await r.text()).replace(/access_token=[^&"\\]+/g, 'access_token=x');
  if (!r.ok) cache = { token: null, ate: 0 }; // token pode ter caído: busca outro na próxima
  return new Response(txt, { status: r.ok ? 200 : 502, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function onRequestGet({ request, env }) {
  if (!env.META_ACCESS_TOKEN) return json({ erro: 'META_ACCESS_TOKEN ausente' }, 500);
  const pagina = env.IG_PAGE_ID || PAGINA_PADRAO;
  const q = new URL(request.url).searchParams;
  try {
    const pt = encodeURIComponent(await tokenDaPagina(env, pagina));
    const acao = q.get('acao');
    if (acao === 'conversas') {
      const apos = q.get('apos');
      const campos = 'updated_time,participants,messages.limit(20){from,message,created_time,attachments{mime_type},story}';
      let url = `${G}/${pagina}/conversations?platform=instagram&limit=50&fields=${encodeURIComponent(campos)}&access_token=${pt}`;
      if (apos && CURSOR.test(apos)) url += `&after=${encodeURIComponent(apos)}`;
      return repassar(url);
    }
    if (acao === 'conversa') {
      const id = q.get('id') || '';
      if (!ID_CONVERSA.test(id)) return json({ erro: 'id inválido' }, 400);
      const campos = 'participants,messages.limit(60){from,message,created_time,attachments{mime_type,name,image_data,video_data,file_url},story,shares{link}}';
      return repassar(`${G}/${encodeURIComponent(id)}?fields=${encodeURIComponent(campos)}&access_token=${pt}`);
    }
    return json({ erro: 'acao desconhecida' }, 400);
  } catch (e) {
    return json({ erro: e.message }, 502);
  }
}
