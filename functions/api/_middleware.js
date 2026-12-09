// Cadeado único de /api/*. O Cloudflare Pages roda este middleware antes de
// QUALQUER function em functions/api/, então os 85 endpoints ficam cobertos sem
// editar nenhum deles — e um endpoint novo já nasce protegido.
import { lerSessao, assinarSessao, horasDoPerfil } from '../_sessao.js';

// Sessão DESLIZANTE: o cookie vale 12h, mas quem está usando o app não pode ser posto para
// fora no meio do dia. Quando falta menos que isto para vencer, a resposta já sai com um
// cookie novo — 12h a partir de agora. Quem some por 12h continua tendo de digitar a senha.
const RENOVA_QUANDO_FALTAR_MS = 6 * 3600e3;

// Rotas que precisam responder sem sessão:
//   login/logout/sessao  → são o próprio jeito de obter a sessão.
//   shopify-callback     → quem chama é o redirect da Shopify depois do OAuth,
//                          uma navegação de OUTRO site; com SameSite=Strict o
//                          cookie não vai junto e a troca de token morreria em
//                          401. Sem o `code` assinado pela Shopify o endpoint
//                          não faz nada, e o token que ele devolve é o da loja
//                          de quem autorizou — não vaza o nosso.
//   webhook-*            → quem chama é a Shopify, o Pagar.me e o Mercado Pago (resgate do
//                          cartão barrado, 11/09/2026). Cada um confere a própria assinatura
//                          ou a chave ?k=WEBHOOK_KEY e trata o corpo como aviso: relê o
//                          pedido/pagamento na API antes de fazer qualquer coisa.
//   cartao-barrado       → painel desse resgate; aceita a mesma chave `k` (pra rotina de
//                          fora) OU sessão da dona, conferida dentro dele.
//   previsao-pedido      → quem chama é a Vi (worker do Wati), com a chave ?k=PREVISAO_KEY
//                          conferida dentro dele. Só leitura de UM pedido (05/10/2026).
//   pronta-entrega       → idem, a Vi pergunta o que tem pronto de um produto (21/10/2026).
//   devolucao-vi         → a Vi abre a devolução dentro dos 7 dias (09/12/2026), com a mesma PREVISAO_KEY no corpo
//                          e conferindo o telefone do pedido. Só registra a devolução: não devolve dinheiro.
//   bling-callback       → volta do "permitir acesso" do Bling, mesma situação do
//                          shopify-callback. Só troca o `code` se o `state` tiver sido
//                          assinado pelo /api/bling-auth (que exige sessão) há menos de 15 min.
//   trocas-portal        → a página /trocas da cliente (19/10/2026). Só responde a quem
//                          acerta número do pedido E e-mail da compra, não devolve endereço
//                          nem telefone, e relê tudo da Shopify antes de gravar.
const PUBLICO = new Set(['/api/login', '/api/logout', '/api/sessao', '/api/shopify-callback',
  '/api/webhook-shopify-pedido', '/api/webhook-pagarme', '/api/webhook-mp', '/api/cartao-barrado',
  '/api/previsao-pedido', '/api/pronta-entrega', '/api/devolucao-vi', '/api/bling-callback', '/api/trocas-portal',
  // Webhook do WhatsApp oficial direto da Meta (19/10/2026); confere ?k=WEBHOOK_KEY sozinho.
  '/api/webhook-whatsapp',
  // Checkout da Shopify pedindo a tarifa de frete grátis (04/11/2026). Só calcula em cima do
  // carrinho que recebe: não lê nem devolve dado da loja, e a Shopify só chama a URL cadastrada.
  '/api/frete-gratis-tarifas']);

// Os perfis de oficina ('corte' e 'costura') abrem UMA aba cada — CORTE e COSTURA —,
// montadas com o que já veio do Supabase. O que eles alcançam é uma ALLOWLIST, e não uma
// lista do que não podem: com denylist, todo endpoint novo nasceria liberado pra oficina
// sem ninguém notar. Cada entrada diz também QUAIS MÉTODOS — sem isso, abrir uma rota de
// leitura abriria junto o POST que ela por acaso também atende.
//
// Só o molde está aqui (29/08/2026): a modelista mandava o molde atualizado no WhatsApp
// peça por peça, e agora o cortador pega o arquivo e imprime direto da aba CORTE.
//   /api/molde             → recorte só-leitura da MODELAGEM, SEM o valor pago à modelista
//   /api/modelagem-storage → baixa o arquivo/imagem cuja chave veio do /api/molde
// Pedido, cliente e preço continuam fora do alcance dos dois perfis.
const OFICINA_LIBERA = new Map([
  ['/api/molde', new Set(['GET'])],
  // Leitura reserva de estoque/levas quando o aparelho não alcança o Supabase (17/09/2026).
  // Só GET, e é o mesmo dado que o navegador já lê direto com a chave pública.
  ['/api/modelos', new Set(['GET'])],
  ['/api/modelagem-storage', new Set(['GET', 'HEAD'])],
]);

// A modelista (perfil 'modelagem', 31/08/2026) entra pela mesma porta e cai direto na aba
// MODELAGEM: ela cria o modelo, sobe croqui/.adsx/foto, preenche medidas e consumo e anota
// alterações e pendências. É a MESMA allowlist por método — o que está fora daqui (pedido,
// estoque, cliente, financeiro, Shopify) responde 403 pra ela como responde pra oficina.
const MODELAGEM_LIBERA = new Map([
  ['/api/modelagem-list', new Set(['GET'])],
  ['/api/modelagem-projeto', new Set(['GET', 'POST'])],
  ['/api/modelagem-upload', new Set(['POST'])],
  ['/api/modelagem-storage', new Set(['GET', 'HEAD'])],
  ['/api/molde', new Set(['GET'])],
]);

// App de atendimento (perfil 'atendimento', 16/11/2026): a Bárbara e a Marcelly conversam com
// as clientes pelo celular em /whatsapp.html. Alcança as conversas (/api/whatsapp) e os casos
// (/api/casos: abrir caso, assistente, mensagem, anotar, fechar, pedir aprovação). Pedido,
// estoque, financeiro e Shopify direto continuam fora, e aprovar dinheiro é da dona
// (ATENDIMENTO_NEGA_ACOES).
const ATENDIMENTO_LIBERA = new Map([
  ['/api/whatsapp', new Set(['GET', 'POST'])],
  ['/api/casos', new Set(['GET', 'POST'])],
]);
const ATENDIMENTO_NEGA_ACOES = new Set(['decidir']);

// Perfis que só enxergam um pedaço do sistema. Quem não está aqui (hoje só a dona) passa direto.
const RESTRITOS = new Map([
  ['corte', OFICINA_LIBERA],
  ['costura', OFICINA_LIBERA],
  ['modelagem', MODELAGEM_LIBERA],
  ['atendimento', ATENDIMENTO_LIBERA],
]);

// `/api/modelagem-projeto` é um endpoint só com várias ações no corpo, e uma delas apaga o
// modelo inteiro (tabelas filhas + arquivos do Storage). Liberar o POST liberaria junto o
// apagar, então a ação destrutiva fica de fora na mão: excluir modelo é da dona.
const MODELAGEM_NEGA_ACOES = new Set(['projeto-excluir']);

const nega = (erro, status) => new Response(JSON.stringify({ erro }), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

// Comparação em tempo constante: sem isto dá para descobrir o token byte a byte
// medindo quanto o servidor demora para dizer não.
function igual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const { pathname } = new URL(request.url);

  if (request.method === 'OPTIONS') return next();
  if (PUBLICO.has(pathname)) return next();

  // Falha fechada de propósito: sem o segredo, ninguém entra. O contrário
  // deixaria a API aberta em silêncio se o secret sumisse do projeto.
  if (!env.SESSION_SECRET) return nega('SESSION_SECRET ausente no projeto Cloudflare', 500);

  // Rotinas automáticas (vigia da campanha, alerta de conversão, lembrete de
  // extrato) chamam a API por curl, fora do navegador — não têm cookie. Elas
  // entram por este header. O token é secret do Cloudflare, nunca do repo.
  if (env.API_TOKEN && igual(request.headers.get('X-VC-Token') || '', env.API_TOKEN)) return next();

  const sessao = await lerSessao(request, env.SESSION_SECRET);
  if (!sessao) return nega('Sessão ausente ou expirada', 401);
  const libera = RESTRITOS.get(sessao.perfil);
  if (libera) {
    const metodos = libera.get(pathname);
    if (!metodos || !metodos.has(request.method)) return nega('Perfil sem acesso a esta rota', 403);
    if (sessao.perfil === 'modelagem' && pathname === '/api/modelagem-projeto' && request.method === 'POST') {
      // clone() porque o corpo só pode ser lido uma vez — a function precisa dele inteiro depois.
      const acao = await request.clone().json().then(b => b && b.acao).catch(() => null);
      if (MODELAGEM_NEGA_ACOES.has(acao)) return nega('Perfil sem acesso a esta ação', 403);
    }
    if (sessao.perfil === 'atendimento' && pathname === '/api/casos' && request.method === 'POST'
        && /json/i.test(request.headers.get('content-type') || '')) {
      const acao = await request.clone().json().then(b => b && b.acao).catch(() => null);
      if (ATENDIMENTO_NEGA_ACOES.has(acao)) return nega('Só a dona aprova ou recusa pedido de dinheiro', 403);
    }
  }
  return renovarSeperto(await next(), sessao, env);
}

// Anexa o cookie renovado à resposta que a function já produziu. O `no-store` vai junto de
// propósito: resposta com Set-Cookie não pode acabar num cache compartilhado.
async function renovarSeperto(resp, sessao, env) {
  // Sessão longa (app de atendimento, 30 dias) renova na metade; a de 12 h, faltando 6 h.
  const renovaEm = Math.max(RENOVA_QUANDO_FALTAR_MS, horasDoPerfil(sessao && sessao.perfil) * 3600e3 / 2);
  if (!sessao || (sessao.exp - Date.now()) > renovaEm) return resp;
  try {
    const token = await assinarSessao(sessao.perfil, env.SESSION_SECRET);
    const nova = new Response(resp.body, resp);
    nova.headers.append('Set-Cookie',
      `vc_sessao=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${horasDoPerfil(sessao.perfil) * 3600}`);
    nova.headers.set('Cache-Control', 'no-store');
    return nova;
  } catch (_) { return resp; }   // renovar é conforto, não pode derrubar a resposta
}
