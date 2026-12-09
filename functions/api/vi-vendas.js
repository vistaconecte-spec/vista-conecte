// /api/vi-vendas?dias=30: pílula "Vendas da Vi" do ATENDIMENTO (pedido da Bárbara, 09/12/2026).
//
// Quem conversou para comprar, quem comprou e o que travou as outras. A leitura das conversas é da Vi
// (cron /cron/oportunidades do vista-wati-ia, a cada 10 min), que grava em vi_oportunidades. Aqui só lê.
// Sessão: só a dona (o perfil 'atendimento' não está liberado no _middleware.js).
const SB_URL = 'https://hckzsblwyabmhzbjdjgx.supabase.co';
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Venda da Vi = fechada por ela na conversa ou pelo link com cupom dela. Rascunho montado pela equipe e
// compra no site de quem conversou antes entram separados: ajudou, mas não foi ela quem fechou.
export const ehVendaDaVi = l => !!l.pedido && (l.origem === 'conversa' || l.origem === 'link');

export function resumir(linhas) {
  const soma = (a, campo) => Math.round(a.reduce((s, l) => s + (Number(l[campo]) || 0), 0) * 100) / 100;
  const vi = linhas.filter(ehVendaDaVi);
  const outras = linhas.filter(l => l.pedido && !ehVendaDaVi(l));
  const abertas = linhas.filter(l => l.tipo === 'venda' && !l.pedido);
  const conversas = linhas.filter(l => l.tipo === 'venda' || l.pedido).length;
  const obj = {};
  for (const l of linhas.filter(x => x.tipo === 'venda')) {
    // sem motivo dito e "sumiu" são a mesma coisa para quem lê: ela parou sem explicar
    const ks = l.pedido ? (l.objecoes || []).filter(k => k !== 'sumiu') : (l.objecoes || []).length ? l.objecoes : ['sumiu'];
    for (const k of new Set(ks)) {
      const o = (obj[k] ||= { objecao: k, perdidas: 0, valor: 0, compraram: 0 });
      if (l.pedido) o.compraram++; else { o.perdidas++; o.valor += Number(l.valor) || 0; }
    }
  }
  return {
    vi: { n: vi.length, total: soma(vi, 'pedido_valor') },
    outras: { n: outras.length, total: soma(outras, 'pedido_valor') },
    abertas: { n: abertas.length, total: soma(abertas, 'valor') },
    conversas,
    conversao: conversas ? Math.round((vi.length + outras.length) / conversas * 100) : 0,
    objecoes: Object.values(obj).map(o => ({ ...o, valor: Math.round(o.valor * 100) / 100 })).sort((a, b) => b.perdidas - a.perdidas || b.valor - a.valor),
  };
}

export async function onRequestGet({ request, env }) {
  const k = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) return J({ erro: 'falta a chave do banco' }, 500);
  const dias = Math.min(90, Math.max(1, Number(new URL(request.url).searchParams.get('dias')) || 30));
  const desde = new Date(Date.now() - dias * 864e5).toISOString();
  const campos = 'id,wa_id,nome,inicio,ultima_cliente_em,tipo,pecas,valor,objecoes,detalhe,frase,pedido,pedido_valor,pedido_em,origem';
  const linhas = [];
  for (let de = 0; de < 4000; de += 1000) { // o Supabase corta em 1000 linhas sem avisar
    const r = await fetch(`${SB_URL}/rest/v1/vi_oportunidades?select=${campos}&ultima_cliente_em=gte.${desde}&or=(tipo.eq.venda,pedido.not.is.null)&order=ultima_cliente_em.desc,id.desc&limit=1000&offset=${de}`,
      { headers: { apikey: k, Authorization: 'Bearer ' + k } });
    if (!r.ok) return J({ erro: 'banco respondeu ' + r.status }, 502);
    const lote = await r.json();
    linhas.push(...lote);
    if (lote.length < 1000) break;
  }
  return J({ resumo: resumir(linhas), linhas: linhas.map(l => ({ ...l, da_vi: ehVendaDaVi(l) })) });
}
