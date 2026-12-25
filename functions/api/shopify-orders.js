/**
 * Cloudflare Pages Function: /api/shopify-orders
 * Busca pedidos em aberto da Shopify e retorna agrupados por modelo/cor/tamanho
 *
 * Formato Shopify desta loja:
 *   title         = "Macacão Amplo Preto"   (nome do produto + cor)
 *   variant_title = "PP"                     (só o tamanho)
 */

// G1 entra depois do GG (índice 5). Modelo que não tem G1 na grade recebe a peça no maior
// tamanho (regra da Bárbara, 29/07/2026) — o main.js já faz isso ao distribuir. Sem o G1 aqui
// o item era recusado como "variante inválida" e o pedido sob medida sumia da produção (#8520).
const SIZES      = ['PP', 'P', 'M', 'G', 'GG', 'G1'];
const SHOE_SIZES = ['34', '35', '36', '37', '38', '39', '40']; // calçados 34-40

// Mapa: prefixo exato do título Shopify → chave do modelo no sistema
const PRODUCT_MAP = {
  'Canguru Longo Moletom': 'canguru-amplo',
  'Calça Boho': 'calca-boho',
  'Blusa Boho': 'blusa-boho',
  // Macacões
  'Macacão Amplo':                                          'macacao-amplo',
  'Macacão Manga Longa':                                    'macacao-manga-longa',
  // Macaquinhos
  'Macaquinho Amplo':                                       'macaquinho-amplo',
  'Macaquinho Ruel':                                        'macaquinho-ruel',
  // Vestidos
  'Vestido Frente Única Longo':                             'vestido-frente-unica-longo',
  'Vestido Frente Única Curto':                             'vestido-frente-unica-curto',
  'Vestido Amplo':                                          'vestido-amplo',
  // Conjuntos existentes
  'Conjunto Peace':                                         'conjunto-peace',
  'Conjunto Wide':                                          'conjunto-wide',
  'Conjunto Boho':                                          'conjunto-boho',
  'Conjunto Canelado':                                      'conjunto-canelado',
  // Conjuntos novos
  'Conjunto Calça flare com Moletom gola alta':             'conjunto-calca-flare-moletom',
  'Conjunto Calça Flare + Camiseta Oversized':      'conjunto-calca-flare-camiseta',
  'Conjunto calça flare com moletom gola alta':             'conjunto-calca-flare-moletom',
  'Conjunto calça flare com Moletom gola alta':             'conjunto-calca-flare-moletom',
  'Conjunto Calça Pantalona com Moletom Gola Alta':         'conjunto-calca-pantalona-moletom',
  'Conjunto Calça Pantalona com Cropped moletom':           'conjunto-calca-pantalona-cropped',
  // "Conjunto Cropped Moletom" (Preto/Vermelho) leva a calça BÁSICA de moletom, o #8980 (21/09/2026)
  // estava indo para a pantalona. O produto antigo "... Moletom Pantalona Cinza" fica na pantalona
  // (prefixo mais longo ganha).
  'Conjunto Cropped Moletom Pantalona':                     'conjunto-calca-pantalona-cropped',
  'Conjunto Cropped Moletom':                               'conjunto-cropped-basica',
  'Conjunto Cropped':                                       'conjunto-cropped-basica',
  'Conjunto Moletom gola alta com Saia midi fenda frontal': 'conjunto-moletom-saia-midi',
  // Mesmo conjunto com o nome novo da loja (moletom gola alta + saia midi com fenda, marrom e preta). Sem esta
  // linha o #9371 (19/10/2026) ficou 25 dias fora da produção: o aviso "produto não mapeado" foi marcado
  // como conferido no dia seguinte e sumiu. O #9328 já tinha passado pelo mesmo em 14/10.
  'Conjunto Urban Slit':                                    'conjunto-moletom-saia-midi',
  'Conjunto Pantalona com Blusa Canelada':                  'conjunto-pantalona-blusa',
  'Conjunto Regata oversized com Mini saia canelada':       'conjunto-regata-mini-saia',
  'Conjunto Camiseta oversized com Mini saia canelada':     'conjunto-camiseta-mini-saia',
  'Conjunto Camiseta Oversized Verde Militar + Mini Saia Canelada Preta': 'conjunto-camiseta-mini-saia',
  'Conjunto Oversized Verde Militar + Mini Saia Canelada':  'conjunto-camiseta-mini-saia',
  'Conjunto Canguru Longo':                                 'conjunto-canguru-longo',
  'Conjunto Cozy':                                          'conjunto-cozy',
  'Conjunto Mood':                                          'conjunto-mood',
  'Conjunto Good':                                          'conjunto-good',
  'Canguru Longo':                                          'conjunto-canguru-longo',
  'Conjunto Saia Midi Fenda Frontal + Oversized':           'conjunto-saia-midi-oversized',
  'Conjunto Calça Bolso Frontal Offwhite com Camiseta Oversized': 'conjunto-calca-bolso-camiseta',
  // Nomes novos da loja (21-22/09/2026): o produto foi renomeado, o handle continuou o mesmo
  'Conjunto Lazy':                                          'conjunto-moletom-short-bolso',
  'Conjunto Dream':                                         'conjunto-calca-pantalona-moletom',
  'Conjunto Chill':                                         'conjunto-canguru-longo',
  // Calças
  'Bermuda Moletom':                                        'bermuda-moletom',
  'Top Laço':                                               'top-laco',
  'Top Basic':                                              'top-basico',
  'Calça Moletom Pantalona':                                'calca-pantalona',
  'Calça Pantalona Moletom':                                'calca-pantalona',
  'Calça Pantalona':                                        'calca-pantalona-viscolycra',
  'Calça Flare Canelada':                                   'calca-flare',
  'Calça Peace':                                            'calca-peace',
  'Calça Bolso Frontal':                                    'calca-bolso-frontal',
  // Casacos
  'Casaco Sherpa com Capuz':                                'casaco-sherpa-capuz',
  'Casaco Sherpa':                                          'casaco-sherpa',
  'Casaco Pele Persa Xadrez':                               'casaco-pele-persa',
  'Casaco Xadrez':                                          'casaco-pele-persa',
  'Casaco Bear':                                            'sherpa-ziper-bolsos',
  'Carneirinho Cropped':                                    'carneirinho-cropped',
  'Casaco Carneirinho Cropped Feminino':                    'carneirinho-cropped',
  // Tops
  'Cropped Peace':                                          'cropped-peace',
  'Cropped Frente Única':                                   'cropped-frente-unica',
  'Cropped Frente Unica':                                   'cropped-frente-unica',
  'Camiseta Oversized':                                     'camiseta-oversized',
  'Blusa Canelada punho dedindo':                           'blusa-canelada',
  'Blusa Canelada punho dedinho':                           'blusa-canelada',
  'Regata Oversized':                                       'regata-oversized',
  'Regata Canelada':                                        'blusa-canelada-simples',
  'Cropped com Mini saia Canelada':                         'cropped-mini-saia',
  'Cropped Moletom':                                        'cropped-moletom',
  // Sapatos
  'Flat':                                                   'flat',
  'Sandália Gladiadora':                                    'sandalia-gladiadora',
  'Sandalia Gladiadora':                                    'sandalia-gladiadora',
  'Sandália Plataforma':                                    'sandalia-gladiadora',
  'Sandalia Plataforma':                                    'sandalia-gladiadora',
  // Saias
  // "Fenda Frontal" faz parte do NOME do modelo — sem esta entrada o prefixo casa só
  // "Saia Midi" e o resto do título vira a cor "Fenda Frontal Preto" (pedido #8602, 07/2026).
  // O casamento usa o prefixo MAIS LONGO, então esta entrada vence a de baixo.
  'Saia Midi Fenda Frontal':                                'saia-midi',
  'Saia Midi com fenda Frontal':                            'saia-midi',
  'Saia Midi':                                              'saia-midi',
  'Mini Saia Canelada':                                     'mini-saia-canelada',
  // Outros
  'Moletom Gola Alta':                                      'moletom-gola-alta',
  'Moletom Zíper com Bolsos':                               'moletom-ziper-bolsos',
  'Moletom Ziper com Bolsos':                               'moletom-ziper-bolsos',
  'Moletom Cozy':                                           'moletom-ziper-bolsos',
  'Moletom Mood':                                           'moletom-ziper-bolsos',
  'Sherpa Zíper com Bolsos':                                'sherpa-ziper-bolsos',
  'Sherpa Ziper com Bolsos':                                'sherpa-ziper-bolsos',
  'Calça Básica Moletom':                                   'calca-basica-moletom',
  'Calca Basica Moletom':                                   'calca-basica-moletom',
  'Cropped Canelado':                                       'cropped-canelado',
  // Blusa Canelada simples (sem punho dedinho) — entradas mais longas têm prioridade
  'Blusa Canelada':                                         'blusa-canelada-simples',
};

// Títulos exatos da Shopify onde a cor está no nome do produto (sem variante de cor separada)
// ou pedidos antigos sem cor no título — mapeados manualmente para modelo + cor fixos
const EXACT_TITLE_MAP = {
  'Macacão Manga Longa':                                                       { modelKey: 'macacao-manga-longa',      color: 'Marrom'        },
  // Coturno só tem numeração na loja (sem opção de cor) e é preto
  'Coturno Maxi':                                                              { modelKey: 'coturno',                  color: 'Preto'         },
  'Calça Peace':                                                               { modelKey: 'calca-peace',              color: 'Marsala'       },
  'Casaco Carneirinho Cropped Feminino':                                       { modelKey: 'carneirinho-cropped',      color: 'Off White'     },
  'Conjunto Camiseta Oversized Verde Militar + Mini Saia Canelada Preta':      { modelKey: 'conjunto-camiseta-mini-saia', color: 'Militar' },
  'Conjunto Oversized Verde Militar + Mini Saia Canelada':                     { modelKey: 'conjunto-camiseta-mini-saia', color: 'Militar' },
  // Pedidos antigos com título sem "com Capuz" → redireciona para casaco-sherpa-capuz
  'Casaco Sherpa Vermelho':                                                    { modelKey: 'casaco-sherpa-capuz',      color: 'Vermelho'      },
  // Pedido antigo sem cor no título
  'Conjunto Peace':                                                            { modelKey: 'conjunto-peace',           color: 'Off White'     },
  // Cor "Preto" no meio do título (em ambas as peças) → cor fixa
  'Conjunto Moletom Gola Alta Preto + Short Bolso Frontal Preto':              { modelKey: 'conjunto-moletom-short-bolso', color: 'Preto'     },
  // Mesmo produto renomeado em 22/09/2026; só existe em preto e a variante traz só o tamanho
  'Conjunto Lazy':                                                             { modelKey: 'conjunto-moletom-short-bolso', color: 'Preto'     },
};

// Cores que precisam de normalização (shopify → sistema)
const COLOR_NORM = {
  'offwhite':  'Off White',
  'Offwhite':  'Off White',
  'off':       'Off White',
  'Off':       'Off White',
  'petroleo':  'Petróleo',
  'Petroleo':  'Petróleo',
  'fucsia':    'Fúcsia',
  'Fucsia':    'Fúcsia',
  'marrom':    'Marrom',
  'militar':   'Militar',
  'verde militar': 'Militar',
  'Verde Militar': 'Militar',
  'preto':     'Preto',
  'preta':     'Preto',
  'Preta':     'Preto',
  'black':     'Preto',
  'vermelho':  'Vermelho',
  'red':       'Vermelho',
  // Branco NÃO é Off White — são cores diferentes na produção e existem produtos ativos
  // separados ("Mini Saia Canelada Branca" x variante Off White). Unificar as duas fazia
  // o pedido de branco entrar no balde do off white e sumir. Canônico no masculino, como Preta→Preto.
  'branca':    'Branco',
  'Branca':    'Branco',
  'branco':    'Branco',
  'Branco':    'Branco',
};

function normalizeColor(c) {
  return COLOR_NORM[c] || COLOR_NORM[c.toLowerCase()] || c;
}

// Remove sufixos que Shopify adiciona em pedidos manuais
function cleanTitle(title) {
  return title
    .replace(/\s+preço unitário\s*/i, '')
    .replace(/\s+unit price\s*/i, '')
    // Peça sob medida: o atendimento anota a medida no fim do título
    // ("... G1 quadril 1,20"). Sem tirar isso, o tamanho não é lido e a peça
    // some da produção — era o caso dos 4 itens do pedido #8520.
    .replace(/\s+(quadril|cintura|busto|altura)\s*:?\s*[\d]+([.,][\d]+)?\s*(m|cm)?\s*$/i, '')
    .trim();
}

/**
 * Tenta extrair modelo + cor do título do produto.
 * Estratégia:
 *   1. Prefix match: "Macacão Amplo Preto" → key "Macacão Amplo", cor "Preto"
 *   2. Color-in-middle: "Vestido Frente Única Offwhite Longo" →
 *      remove "Offwhite" → "Vestido Frente Única Longo" → key encontrado
 */
// Nomes do PRODUCT_MAP já em minúsculas, do mais longo ao mais curto (o primeiro que casa
// é o prefixo mais longo; a ordenação é estável, então o empate continua com quem vem antes
// no mapa). Antes cada item de cada pedido refazia o toLowerCase() dos ~100 nomes: só isso
// eram ~3,4 ms por leitura, num limite de 10 ms de CPU por chamada (plano gratuito da
// Cloudflare). E os mesmos ~60 títulos se repetem em centenas de itens, então o resultado
// fica guardado por título (o objeto devolvido é só lido, nunca alterado).
const PRODUCT_ENTRIES = Object.entries(PRODUCT_MAP)
  .map(([name, modelKey]) => ({ name, modelKey, nameL: name.toLowerCase() }))
  .sort((a, b) => b.name.length - a.name.length);
const PRODUCT_BY_LOWER = new Map();
for (const e of PRODUCT_ENTRIES) if (!PRODUCT_BY_LOWER.has(e.nameL)) PRODUCT_BY_LOWER.set(e.nameL, e);
const _modeloPorTitulo = new Map();

function findModelAndColor(title) {
  if (_modeloPorTitulo.has(title)) return _modeloPorTitulo.get(title);
  const achado = _findModelAndColor(title);
  if (_modeloPorTitulo.size >= 2000) _modeloPorTitulo.clear();
  _modeloPorTitulo.set(title, achado);
  return achado;
}

function _findModelAndColor(title) {
  const titleL = title.toLowerCase();

  // 1. Tentar prefixo mais longo (case-insensitive)
  for (const { name, modelKey, nameL } of PRODUCT_ENTRIES) {
    if (titleL === nameL || titleL.startsWith(nameL + ' ')) {
      // Extrai cor usando o comprimento original do nome (ambos têm mesmo número de chars)
      return { name, modelKey, color: title.slice(name.length).trim() };
    }
  }

  // 2. Cor no meio do título: tentar remover 1 ou 2 palavras consecutivas (case-insensitive)
  const words = title.split(' ');
  for (let len = 1; len <= 2; len++) {
    for (let i = 0; i <= words.length - len; i++) {
      const colorCandidate = words.slice(i, i + len).join(' ');
      const remaining = [...words.slice(0, i), ...words.slice(i + len)].join(' ').toLowerCase();
      const e = PRODUCT_BY_LOWER.get(remaining);
      if (e) return { name: e.name, modelKey: e.modelKey, color: colorCandidate };
    }
  }

  return null;
}

function nomeCliente(order) {
  const s = order.shipping_address;
  if (s) {
    if (s.name) return s.name;
    if (s.first_name || s.last_name) return `${s.first_name || ''} ${s.last_name || ''}`.trim();
  }
  return 'Cliente';
}

async function fetchAllOrders(store, token) {
  const orders = [];
  // total_price: sem ele o valor do pedido chegava sempre 0 e o card PEDIDOS GRANDES não mostrava
  const fields = 'id,name,created_at,financial_status,fulfillment_status,line_items,shipping_address,total_price,tags';
  // fulfillment_status=unfulfilled → pedidos NÃO enviados (null) OU PARCIALMENTE enviados (partial).
  // (a Shopify não aceita lista "unshipped,partial" — ela tratava só como unshipped, perdendo os parciais)
  // status=open  → pedidos ativos | status=closed → pedidos ARQUIVADOS (que ainda têm itens pendentes,
  // ex.: pedido parcialmente processado e arquivado). Cancelados (status=cancelled) ficam de fora.
  const paginar = async (url) => {
    const lista = [];
    while (url) {
      const res = await fetch(url, { headers: { 'X-Shopify-Access-Token': token } });
      if (!res.ok) throw new Error(`Shopify API error: ${res.status}`);
      const data = await res.json();
      lista.push(...(data.orders || []));
      const link = res.headers.get('Link') || '';
      const next = link.match(/<([^>]+)>;\s*rel="next"/);
      url = next ? next[1] : null;
    }
    return lista;
  };
  orders.push(...await paginar(`https://${store}/admin/api/2024-04/orders.json?status=open&fulfillment_status=unfulfilled&limit=250&fields=${fields}`));

  // Arquivados sem envio: a Shopify devolve aqui também os CANCELADOS (53 de 71 em
  // 11/09/2026). Eles não contam (fulfillable_quantity vem 0), mas custavam 120 KB de JSON
  // interpretado a cada leitura, e é o JSON.parse que consome o limite de 10 ms de CPU do
  // plano gratuito da Cloudflare (erro 1102, tela com "servidor respondeu 503"). Por isso
  // primeiro só id + cancelled_at (4 KB) e depois o corpo inteiro só dos que estão vivos.
  const arquivados = await paginar(`https://${store}/admin/api/2024-04/orders.json?status=closed&fulfillment_status=unfulfilled&limit=250&fields=id,cancelled_at`);
  const vivos = arquivados.filter(o => !o.cancelled_at).map(o => o.id);
  for (let i = 0; i < vivos.length; i += 250) {
    orders.push(...await paginar(`https://${store}/admin/api/2024-04/orders.json?status=any&ids=${vivos.slice(i, i + 250).join(',')}&limit=250&fields=${fields}`));
  }
  // Só pedido PAGO vira demanda de produção. Pedido com Pix vencido ou cartão barrado fica
  // `pending` aberto na Shopify e, antes disto (15/09/2026), contava como peça a cortar até
  // alguém cancelar à mão: em 90 dias foram 71 pendentes, 70 cancelados pela equipe só para
  // tirá-los da lista. Agora o pendente pode ficar aberto (o resgate do cartão barrado precisa
  // dele aberto para o link ser pago e o `orderMarkAsPaid` funcionar) sem entrar na produção;
  // quando é pago, entra sozinho. Reembolsado (`refunded`) também fica de fora.
  return orders.filter(o => STATUS_PAGO_PRODUCAO.has(o.financial_status));
}
const STATUS_PAGO_PRODUCAO = new Set(['paid', 'partially_refunded']);

/**
 * Pedidos JÁ PROCESSADOS (enviados) desde uma data — alimenta a baixa automática de estoque.
 *
 * POR QUE PELA SHOPIFY: o processamento é feito lá, não no app. Perguntar direto "o que foi
 * enviado" é a fonte da verdade; deduzir por sumiço da lista de não-enviados confunde envio
 * com cancelamento (o cancelado some igual, e a peça dele continua na arara).
 */
async function fetchProcessados(store, token, desdeISO) {
  const orders = [];
  const vistos = new Set();
  // Sem `line_items` do pedido: as peças enviadas saem de `fulfillments[].line_items`, e o
  // outro era uma cópia de 170 KB que só pesava no JSON.parse (ver fetchAllOrders).
  const fields = 'id,name,created_at,updated_at,cancelled_at,fulfillment_status,fulfillments';
  // shipped = pedido 100% enviado | partial = parte já saiu e o resto está pendente.
  // A Shopify não aceita os dois numa lista só, então são duas buscas. SEM o partial, a
  // parte já enviada de um pedido misto nunca teria baixa — e ela já saiu de "pedidos em
  // aberto" (que conta fulfillable_quantity), que é justamente o furo que se quer fechar.
  for (const st of ['shipped', 'partial']) {
    let url = `https://${store}/admin/api/2024-04/orders.json?status=any&fulfillment_status=${st}`
      + `&updated_at_min=${encodeURIComponent(desdeISO)}&limit=250&fields=${fields}`;
    while (url) {
      const res = await fetch(url, { headers: { 'X-Shopify-Access-Token': token } });
      if (!res.ok) throw new Error(`Shopify API error (processados ${st}): ${res.status}`);
      const data = await res.json();
      for (const o of data.orders || []) {
        if (vistos.has(o.id)) continue; // um pedido pode cair nas duas buscas
        vistos.add(o.id);
        orders.push(o);
      }
      const link = res.headers.get('Link') || '';
      const next = link.match(/<([^>]+)>;\s*rel="next"/);
      url = next ? next[1] : null;
    }
  }
  // Cancelado nunca dá baixa: a peça voltou (ou nem saiu) — subtrair aqui sumiria com estoque real.
  return orders.filter(o => !o.cancelled_at);
}

/**
 * ITENS MONTADOS À MÃO NO PEDIDO.
 *
 * Às vezes a venda é fechada com um item digitado direto no pedido, sem produto na Shopify
 * (por isso `variant_title` vem null e o tamanho fica embutido no título). Quando esse item
 * é um conjunto, ele pode pedir TAMANHO DIFERENTE por peça — coisa que um conjunto normal
 * não expressa, porque lá o tamanho escolhido vale para todas as peças.
 *
 * Aqui cada peça é declarada com o SEU modelo, a SUA cor e o SEU tamanho. Sem isto o item
 * cai em "produto não mapeado", o pedido some da produção e ninguém corta a peça.
 *
 * A chave é o título normalizado (maiúsculas, espaços colapsados).
 */
const ITENS_MANUAIS = {
  // #8719 — confirmado com a Bárbara em 10/08/2026: é a Pantalona VISCOLYCRA (não a de
  // moletom nem a Bolso Frontal) com o Cropped CANELADO, cada uma no seu tamanho.
  'CONJUNTO CALÇA PANTALONA BOLSO FRONTAL CINZA GG E CROPPED M': [
    { modelKey: 'calca-pantalona-viscolycra', color: 'Cinza', size: 'GG' },
    { modelKey: 'cropped-canelado',           color: 'Cinza', size: 'M'  },
  ],
  // #8864 — confirmado com a Bárbara em 20/08/2026: Conjunto Canelado MARROM com a CALÇA
  // no G e a BLUSA no P. O título veio sem variante, então o leitor pegava só o último
  // termo como tamanho (P para as duas peças) e transformava todo o resto em cor —
  // criando a cor inexistente "MARROM CALÇA G E BLUSA" no conjunto e, por tabela, nas
  // duas peças dele no painel.
  'CONJUNTO CANELADO MARROM CALÇA G E BLUSA P': [
    { modelKey: 'calca-flare',    color: 'Marrom', size: 'G' },
    { modelKey: 'blusa-canelada', color: 'Marrom', size: 'P' },
  ],
  // #9008 — pedido de rascunho (#D2745, 04/09/2026) com o item digitado à mão: sem produto,
  // sem variante e SEM TAMANHO no título, então não havia o que inferir. Confirmado com a
  // Bárbara em 09/09/2026: Pantalona VISCOLYCRA (não a de moletom) com o Cropped CANELADO,
  // as duas Marrom no M. Marrom foi cadastrado na viscolycra por causa deste pedido.
  'CONJUNTO PANTALONA + CROPPED CANELADO MARROM': [
    { modelKey: 'calca-pantalona-viscolycra', color: 'Marrom', size: 'M' },
    { modelKey: 'cropped-canelado',           color: 'Marrom', size: 'M' },
  ],
};

const normalizarTitulo = t => String(t || '').toUpperCase().replace(/\s+/g, ' ').trim();

/**
 * CONJUNTOS VENDIDOS COM TÍTULO PRÓPRIO cujas peças não batem com nenhum conjunto cadastrado.
 *
 * O casamento por prefixo do PRODUCT_MAP é ganancioso: "Conjunto Cropped Canelado + Calça
 * Pantalona Cinza" (#8748) casou com o Conjunto Calça Pantalona + Cropped MOLETOM e todo o
 * resto do título virou "cor" — daí os avisos de cor inexistente e, pior, a peça errada indo
 * para a produção (moletom no lugar de canelado).
 *
 * A chave é o título SEM a cor (o que sobra vira a cor). As duas peças herdam a cor e o
 * tamanho do item, como em qualquer conjunto.
 */
const CONJUNTOS_POR_TITULO = {
  'CONJUNTO CROPPED CANELADO + CALÇA PANTALONA': ['cropped-canelado', 'calca-pantalona-viscolycra'],
  'CONJUNTO CROPPED CANELADO + SAIA MIDI':       ['cropped-canelado', 'saia-midi'],
};

/**
 * Peças de cada conjunto, só para ler item digitado com tamanho por peça (pecasPorTamanho).
 * CÓPIA do CONJUNTO_PECAS do main.js (que é quem distribui os conjuntos no painel); o teste
 * shopify-orders confere que as duas listas batem.
 */
const PECAS_DO_CONJUNTO = {
  'conjunto-calca-pantalona-moletom': ['calca-pantalona', 'moletom-gola-alta'],
  'conjunto-calca-pantalona-cropped': ['calca-pantalona', 'cropped-moletom'],
  'conjunto-cropped-basica':          ['calca-basica-moletom', 'cropped-moletom'],
  'conjunto-cozy':                    ['calca-pantalona', 'moletom-ziper-bolsos'],
  'conjunto-mood':                    ['calca-basica-moletom', 'moletom-ziper-bolsos'],
  'conjunto-wide':                    ['calca-pantalona', 'moletom-gola-alta'],
  'conjunto-canelado':                ['blusa-canelada', 'calca-flare'],
  'conjunto-boho':                    ['calca-boho', 'blusa-boho'],
  'conjunto-pantalona-blusa':         ['calca-pantalona-viscolycra', 'blusa-canelada-simples'],
  'conjunto-peace':                   ['calca-peace', 'cropped-peace'],
  'conjunto-calca-flare-moletom':     ['calca-flare', 'moletom-gola-alta'],
  'conjunto-calca-flare-camiseta':    ['calca-flare', 'camiseta-oversized'],
  'conjunto-moletom-saia-midi':       ['moletom-gola-alta', 'saia-midi'],
  'conjunto-moletom-short-bolso':     ['moletom-gola-alta', 'calca-bolso-frontal'],
  'conjunto-saia-midi-oversized':     ['camiseta-oversized', 'saia-midi'],
  'conjunto-regata-mini-saia':        ['regata-oversized', 'mini-saia-canelada'],
  'conjunto-camiseta-mini-saia':      ['camiseta-oversized', 'mini-saia-canelada'],
  'cropped-mini-saia':                ['cropped-canelado', 'mini-saia-canelada'],
};
const PECA_DE_BAIXO = key => /^(calca|saia|mini-saia|short|bermuda)/.test(key);
const PALAVRA_DE_BAIXO = /^(CALÇA|CALCA|SAIA|SHORT|BERMUDA|PANTALONA)$/;

function pecasPorTamanho(item, orderName, usarQuantidadeTotal) {
  const tk = normalizarTitulo(item.title).split(' ');
  const pares = [];
  for (let i = 1; i < tk.length; i++) {
    if (SIZES.includes(tk[i]) && !SIZES.includes(tk[i - 1]) && !/^(E|\+)$/.test(tk[i - 1])) {
      pares.push({ i, tam: tk[i], baixo: PALAVRA_DE_BAIXO.test(tk[i - 1]) });
    }
  }
  if (pares.length !== 2 || pares[0].baixo === pares[1].baixo) return null;
  const fora = new Set(pares.flatMap(p => [p.i - 1, p.i]));
  const resto = tk.filter((t, i) => !fora.has(i) && !/^(E|\+)$/.test(t)).join(' ');
  const cima = pares.find(p => !p.baixo), baixo = pares.find(p => p.baixo);
  const pc = parseLineItem({ ...item, title: resto, variant_title: cima.tam }, orderName, [], usarQuantidadeTotal);
  if (!pc) return null;
  const pecas = (pc.multi && pc.multi.length === 2) ? pc.multi : PECAS_DO_CONJUNTO[pc.modelKey];
  if (!Array.isArray(pecas) || pecas.length !== 2 || pecas.some(k => typeof k !== 'string')) return null;
  if (PECA_DE_BAIXO(pecas[0]) === PECA_DE_BAIXO(pecas[1])) return null;
  // título todo em maiúsculas: "MARSALA" → "Marsala", como está no cadastro
  const cor = pc.color === pc.color.toUpperCase()
    ? normalizeColor(pc.color.toLowerCase().replace(/(^|\s)\S/g, s => s.toUpperCase()))
    : pc.color;
  return pecas.map(key => ({
    modelKey: key, color: cor,
    sizeIdx: SIZES.indexOf(PECA_DE_BAIXO(key) ? baixo.tam : cima.tam),
    qty: pc.qty, via: 'conjunto-tamanho-por-peca',
  }));
}

/**
 * Item SEGURADO na Shopify (fulfillment order em espera) vem com fulfillable_quantity 0, igual a
 * item removido do pedido, e por isso sumia da produção. A Saia Midi Preta M da Paula (#9371),
 * segurada em 13/11/2026 "até ficar pronta", nunca entrou numa leva: as pretas M que ficaram
 * prontas foram para pedidos mais novos (#9467, #9600). Também afetava a troca segurada até a
 * peça antiga voltar, que devia entrar na produção (aguarda_troca). O que separa os dois casos é
 * current_quantity: item removido tem 0, item segurado continua com a quantidade.
 * Só vale para linha sem nenhum envio (fulfillment_status vazio); linha parcial segue no fulfillable.
 */
function comItemSegurado(item) {
  if (!item || item.fulfillment_status) return item;
  const atual = Number(item.current_quantity);
  const livre = Number(item.fulfillable_quantity) || 0;
  if (!Number.isFinite(atual) || atual <= livre) return item;
  return { ...item, fulfillable_quantity: atual };
}

// Pedido que a loja vai entregar com UMA peça do conjunto em outro tamanho (decisão da dona).
// A linha do conjunto vira as peças soltas, cada uma no tamanho que vai de fato, e por morar em
// parseLineItemMulti vale igual para produção, separação, previsão da Vi e baixa de estoque.
// Chave: pedido → modelo → { tamanho comprado: peças entregues }. Tirar a linha quando o pedido
// sair e a baixa passar (janela de 7 dias).
const TROCA_TAMANHO = {
  // 25/12/2026, Bárbara: Mini Saia Nude GG sem estoque e sem leva, vai a G no lugar
  '#10441': { 'conjunto-camiseta-mini-saia': { GG: [
    { modelKey: 'camiseta-oversized', color: 'Marsala', size: 'GG' },
    { modelKey: 'mini-saia-canelada', color: 'Nude',    size: 'G'  },
  ] } },
};
function comTrocaTamanho(orderName, pecas) {
  const doPedido = TROCA_TAMANHO[orderName];
  if (!doPedido) return pecas;
  return pecas.flatMap(p => {
    const novas = (doPedido[p.modelKey] || {})[SIZES[p.sizeIdx]];
    if (!novas) return [p];
    return novas.map(n => ({ modelKey: n.modelKey, color: n.color, sizeIdx: SIZES.indexOf(n.size), qty: p.qty, via: 'troca-tamanho' }));
  });
}

/**
 * Expande um line_item nas peças que a produção precisa fazer.
 * Devolve SEMPRE uma lista (vazia = item ignorado). Existe para dar conta dos itens
 * manuais com tamanho por peça; o resto continua passando pelo parseLineItem de sempre.
 */
function parseLineItemMulti(item, orderName, ignorados, usarQuantidadeTotal) {
  return comTrocaTamanho(orderName, pecasDoLineItem(item, orderName, ignorados, usarQuantidadeTotal));
}

function pecasDoLineItem(item, orderName, ignorados, usarQuantidadeTotal) {
  const qty = usarQuantidadeTotal ? (item.quantity ?? 0) : (item.fulfillable_quantity ?? 0);
  if (qty <= 0) return [];

  const manual = ITENS_MANUAIS[normalizarTitulo(item.title)];
  if (manual) {
    return manual.map(p => ({
      modelKey: p.modelKey,
      color:    p.color,
      sizeIdx:  SIZES.indexOf(p.size),
      qty,
      via:      'item-manual',
    })).filter(p => p.sizeIdx >= 0);
  }

  // Item digitado à mão com tamanho por peça: "Conjunto Cropped Canelado M + Calça Pantalona
  // Nude P" (#9657, 16/11/2026). Tira os dois tamanhos, lê o título limpo como conjunto e dá
  // a cada peça o seu tamanho. Só vale se o título limpo virar um conjunto de duas peças.
  const vt = String(item.variant_title || '').trim();
  if (!vt || vt.toUpperCase() === 'NULL') {
    const sz = SIZES.join('|');
    const m = normalizarTitulo(item.title).match(new RegExp(`^(.+?) (${sz}) ?\\+ ?(.+) (${sz})$`));
    if (m) {
      const limpo = { ...item, title: `${m[1]} + ${m[3]}`, variant_title: m[2] };
      const pc = parseLineItem(limpo, orderName, [], usarQuantidadeTotal);
      if (pc && pc.multi && pc.multi.length === 2) {
        return pc.multi.map((key, i) => ({
          modelKey: key, color: pc.color, sizeIdx: SIZES.indexOf(i === 0 ? m[2] : m[4]),
          qty: pc.qty, via: 'conjunto-tamanho-por-peca',
        }));
      }
    }
  }

  // Conjunto digitado à mão com "peça TAMANHO" para as duas peças, em qualquer ordem:
  // "CONJUNTO PEACE PRETO CALÇA PP E CROPPED M" (#9748), "CONJUNTO COZY MOLETOM PP E CALÇA P
  // MARSALA" (#9741). Tira os pares peça+tamanho, lê o resto como conjunto e manda cada
  // tamanho para a peça certa (calça/saia/short = parte de baixo, o resto = parte de cima).
  if (!vt || vt.toUpperCase() === 'NULL') {
    const pp = pecasPorTamanho(item, orderName, usarQuantidadeTotal);
    if (pp) return pp;
  }

  const p = parseLineItem(item, orderName, ignorados, usarQuantidadeTotal);
  if (!p) return [];
  // Conjunto com título próprio: uma linha do pedido vira as duas peças, mesma cor e tamanho
  if (p.multi) {
    return p.multi.map(key => ({ modelKey: key, color: p.color, sizeIdx: p.sizeIdx, qty: p.qty, via: 'conjunto-por-titulo' }));
  }
  return [p];
}

/**
 * Faz o parsing de um único line_item → { modelKey, color, sizeIdx, qty }.
 * Retorna null se o item deve ser ignorado (e registra o motivo em `ignorados`).
 */
function parseLineItem(item, orderName, ignorados, usarQuantidadeTotal) {
  // Em pedido JÁ PROCESSADO a Shopify zera fulfillable_quantity — ali o que vale é a
  // quantidade enviada. Nos pedidos em aberto continua valendo o fulfillable (item
  // removido/reembolsado tem fulfillable 0 e precisa ser ignorado).
  const qty = usarQuantidadeTotal ? (item.quantity ?? 0) : (item.fulfillable_quantity ?? 0);
  if (qty <= 0) return null;

  // Correção manual — pedido #8406 "Conjunto cozy marrom" chegou sem variant_title (null) no
  // Shopify, sem como inferir o tamanho automaticamente. Confirmado com a Bárbara: tamanho P.
  // Cor fixa "Marsala" (única cor cadastrada do conjunto-cozy) para casar com CONJUNTO_PECAS.
  if (orderName === '#8406' && /conjunto cozy marrom/i.test(item.title)) {
    return { modelKey: 'conjunto-cozy', color: 'Marsala', sizeIdx: SIZES.indexOf('P'), qty };
  }

  // Ignora linhas customizadas com "Preço unitário" no título (anotações manuais)
  if (/preço unitário/i.test(item.title)) {
    ignorados.push(`${orderName} | "${item.title}" | linha customizada ignorada`);
    return null;
  }

  let variantRaw = (item.variant_title || '').trim();
  let titleForParsing = cleanTitle(item.title);
  let colorFromVariant = null;

  // Suporte ao formato "Cor / Tamanho" ou "Tamanho / Cor" no variant_title
  if (variantRaw && variantRaw.toUpperCase() !== 'NULL' && variantRaw.includes(' / ')) {
    const parts = variantRaw.split(' / ').map(p => p.trim());
    for (let i = 0; i < parts.length; i++) {
      const isClothing = SIZES.includes(parts[i].toUpperCase());
      const isShoe     = SHOE_SIZES.includes(parts[i]);
      if (isClothing || isShoe) {
        variantRaw     = isClothing ? parts[i].toUpperCase() : parts[i];
        colorFromVariant = parts.filter((_, j) => j !== i).join(' / ');
        break;
      }
    }
    if (!colorFromVariant) variantRaw = variantRaw.toUpperCase();
  } else {
    variantRaw = variantRaw.toUpperCase();
  }

  // Se não houver variant_title, tenta extrair o tamanho do final do título
  if (!variantRaw || variantRaw === 'NULL') {
    for (const size of SIZES) {
      if (titleForParsing.toUpperCase().endsWith(' ' + size)) {
        variantRaw = size;
        titleForParsing = titleForParsing.slice(0, -(size.length + 1)).trim();
        break;
      }
    }
  }

  let sizeIdx = SIZES.indexOf(variantRaw);
  if (sizeIdx < 0) sizeIdx = SHOE_SIZES.indexOf(variantRaw);
  if (sizeIdx < 0) {
    ignorados.push(`${orderName} | "${item.title}" | variante inválida: "${item.variant_title}"`);
    return null;
  }

  // A cor escolhida na variante manda: é o que a cliente comprou de fato.
  // Depois da unificação de produtos por cor, o título perdeu a cor ("Conjunto Peace") e ela
  // passou a vir na variante ("Preto / M") — título e EXACT_TITLE_MAP só valem como fallback,
  // senão um pedido Preto era lido como Off White (e reservava/produzia a cor errada).

  // 0. Conjunto com título próprio → duas peças. Tem que vir ANTES do casamento por
  //    prefixo, que é ganancioso e casaria com o conjunto errado (ver CONJUNTOS_POR_TITULO).
  const tNorm = normalizarTitulo(titleForParsing);
  for (const [prefixo, pecas] of Object.entries(CONJUNTOS_POR_TITULO)) {
    if (!tNorm.startsWith(prefixo)) continue;
    // O resto vem do título já em CAIXA ALTA; sem devolver ao formato do cadastro a cor
    // viraria "CINZA" e abriria um balde separado de "Cinza" nas telas.
    const resto = tNorm.slice(prefixo.length).trim()
      .toLowerCase().replace(/(^|\s)\p{L}/gu, m => m.toUpperCase());
    const cor = colorFromVariant || resto;
    if (!cor) {
      ignorados.push(`${orderName} | "${item.title}" | conjunto sem cor no título nem na variante`);
      return null;
    }
    return { multi: pecas, color: normalizeColor(cor), sizeIdx, qty };
  }

  // 1. Mapa de títulos exatos (pedidos sem cor separada)
  const exact = EXACT_TITLE_MAP[titleForParsing];
  if (exact) {
    const color = colorFromVariant ? normalizeColor(colorFromVariant) : exact.color;
    return { modelKey: exact.modelKey, color, sizeIdx, qty };
  }

  // 2. Modelo + cor extraídos do título por prefix matching
  const found = findModelAndColor(titleForParsing);
  const rawColor = colorFromVariant || (found && found.color) || null;
  if (!found || !rawColor) {
    ignorados.push(`${orderName} | "${item.title}" | produto não mapeado`);
    return null;
  }

  return { modelKey: found.modelKey, color: normalizeColor(rawColor), sizeIdx, qty };
}

/**
 * PEÇAS VENDIDAS POR MODELO numa janela de dias — quem consome é a prioridade da aba CORTE
 * ("o que sempre sai muito é o que se corta primeiro").
 *
 * Só pedidos PAGOS e não cancelados, pela data de CRIAÇÃO do pedido (é venda, não envio).
 * Quantidade é a do item (`quantity`), não a fulfillable: peça já enviada continua sendo
 * venda.
 */
async function fetchVendas(store, token, desdeISO) {
  const orders = [];
  const fields = 'id,name,created_at,financial_status,cancelled_at,line_items';
  let url = `https://${store}/admin/api/2024-04/orders.json?status=any&financial_status=paid`
    + `&created_at_min=${encodeURIComponent(desdeISO)}&limit=250&fields=${fields}`;
  while (url) {
    const res = await fetch(url, { headers: { 'X-Shopify-Access-Token': token } });
    if (!res.ok) throw new Error(`Shopify API error (vendas): ${res.status}`);
    const data = await res.json();
    orders.push(...(data.orders || []));
    const link = res.headers.get('Link') || '';
    const next = link.match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
  }
  return orders.filter(o => !o.cancelled_at);
}

// Pedido que a loja vai entregar em OUTRA cor (tecido da cor comprada faltou na fábrica e a
// dona decidiu trocar). A Shopify não tem variante da cor nova, então a troca mora aqui:
// produção, ficha de compra e baixa de estoque passam a ver a cor que vai de fato pra cliente.
// Chave: número do pedido → modelo → { cor do pedido: cor entregue }. Tirar a linha quando
// o pedido sair (05/10/2026: careca preto e mescla em falta, Boho/Good em marrom e mescla escuro).
const TROCA_COR = {
  '#8833': { 'conjunto-boho': { 'Preto': 'Marrom' } },
  '#8991': { 'conjunto-good': { 'Preto': 'Marrom' } },
  // 26/10/2026: careca mescla claro acabou na Costa Rica, os Boho mescla vão no cinza chumbo
  // (mescla escuro). O #9127 sai inteiro em chumbo, a calça M mescla do estoque fica livre.
  '#9127': { 'conjunto-boho': { 'Mescla': 'Cinza Chumbo Mescla' } },
  '#9334': { 'conjunto-boho': { 'Mescla': 'Cinza Chumbo Mescla' } },
  '#9386': { 'conjunto-boho': { 'Mescla': 'Cinza Chumbo Mescla' } },
};
const corEntregue = (pedido, modelKey, cor) => ((TROCA_COR[pedido] || {})[modelKey] || {})[cor] || cor;

export async function onRequest(context) {
  const { env, request } = context;
  const store = env.SHOPIFY_STORE_DOMAIN;
  const token = env.SHOPIFY_ADMIN_TOKEN;

  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  };

  if (!store || !token) {
    return new Response(JSON.stringify({ erro: 'Variáveis de ambiente não configuradas' }), { headers });
  }

  // ── ?vendas=N → devolve SÓ o volume de vendas por modelo dos últimos N dias ──
  // Mora neste arquivo de propósito, e não num endpoint separado: o casamento
  // título→modelo (PRODUCT_MAP, EXACT_TITLE_MAP, parseLineItemMulti) é o MESMO que
  // distribui os pedidos da produção e já é coberto por tests/shopify-orders.test.mjs.
  // Um arquivo separado precisaria de uma cópia dele — e a cópia ia divergir na primeira
  // cor ou título novo, com o ranking de prioridade errando em silêncio.
  // A busca é mais pesada que a do dia a dia (meses de pedidos), então quem chama pede
  // no máximo 1x por dia — nunca no ciclo de 1 minuto.
  const diasPedidos = parseInt(new URL(request.url).searchParams.get('vendas') || '0', 10);
  if (diasPedidos > 0) {
    try {
      const dias  = Math.min(diasPedidos, 365);
      const desde = new Date(Date.now() - dias * 86400000).toISOString();
      const naoMapeados = [];
      const porModelo   = {};
      for (const o of await fetchVendas(store, token, desde)) {
        for (const item of o.line_items || []) {
          for (const p of parseLineItemMulti(item, o.name, naoMapeados, true)) {
            porModelo[p.modelKey] = (porModelo[p.modelKey] || 0) + p.qty;
          }
        }
      }
      return new Response(JSON.stringify({
        dias, desde,
        por_modelo: porModelo,
        total_unidades: Object.values(porModelo).reduce((a, b) => a + b, 0),
        nao_mapeados: naoMapeados.slice(0, 30),
      }), { headers });
    } catch (err) {
      return new Response(JSON.stringify({ erro: err.message }), { headers });
    }
  }

  // ── ?parte=abertos | processados ─────────────────────────────────────────────
  // O ciclo de 1 minuto do main.js pede as duas partes em chamadas SEPARADAS. Cada chamada
  // da função tem os seus próprios 10 ms de CPU (plano gratuito da Cloudflare), e o
  // JSON.parse das respostas da Shopify (~450 KB de abertos + ~215 KB de processados) não
  // cabia nos 10 ms de uma chamada só: em 11/09/2026 mais da metade das leituras voltava
  // com o erro 1102 (tela: "servidor respondeu 503"). Sem `parte` devolve tudo, como antes,
  // para um main.js antigo ainda em cache no celular.
  const parte = new URL(request.url).searchParams.get('parte') || 'tudo';

  try {
    const orders = parte === 'processados' ? [] : await fetchAllOrders(store, token);
    const result = {};
    const ignorados = [];
    const pulados = []; // itens com qty=0 (debug)
    const detalhados = []; // dados por pedido (número, cliente, data, itens) p/ card "Prontos para envio"

    for (const order of orders) {
      const itensPedido = [];
      for (const item0 of order.line_items || []) {
        const item = comItemSegurado(item0);
        // Multi: um item pode render mais de uma peça, cada uma no seu tamanho (item manual)
        for (const parsed of parseLineItemMulti(item, order.name, ignorados)) {
        const { modelKey, sizeIdx, qty } = parsed;
        const color = corEntregue(order.name, modelKey, parsed.color);

        // Agregação por modelo/cor/tamanho (comportamento existente)
        if (!result[modelKey]) result[modelKey] = {};
        if (!result[modelKey][color]) result[modelKey][color] = new Array(Math.max(SIZES.length, SHOE_SIZES.length)).fill(0);
        result[modelKey][color][sizeIdx] = (result[modelKey][color][sizeIdx] || 0) + qty;

        // Detalhe por pedido
        // linha: id da linha na Shopify (21/12/2026). A liberação parcial manda para PRONTOS só as linhas com peça
        // pronta, e a etiqueta, a cópia e o processamento na Shopify precisam saber quais são.
        itensPedido.push({ modelKey, cor: color, tam: sizeIdx, qtd: qty, linha: item0.id != null ? String(item0.id) : null });
        }
      }

      if (itensPedido.length > 0) {
        detalhados.push({
          id:      order.id,
          numero:  order.name,
          cliente: nomeCliente(order),
          data:    order.created_at,
          itens:   itensPedido,
          url:     `https://${store}/admin/orders/${order.id}`,
          financial_status: order.financial_status || null,
          parcial: order.fulfillment_status === 'partial',
          // Valor do pedido: o card PEDIDOS GRANDES mostra quanto a cliente confiou à loja
          valor:   Number(order.total_price) || 0,
          // Pedido de troca de R$ 0 que nasceu antes da peça antiga voltar (19/10/2026): entra na
          // produção, mas não sai até o "conferido" da aba TROCAS (ver functions/_pedido-troca.js)
          aguarda_troca: String(order.tags || '').split(',').map(t => t.trim()).includes('troca-aguardando'),
          // pedido de troca (16/11/2026): a cliente espera desde a compra original, então fura a fila do estoque
          troca: String(order.tags || '').split(',').map(t => t.trim()).includes('troca'),
          // fim da fila (14/12/2026, Bárbara, #10286): troca que espera a peça antiga e soltou a peça separada para outra
          // cliente. Continua na produção, mas só pega peça depois de todos os outros pedidos.
          fim_da_fila: String(order.tags || '').split(',').map(t => t.trim()).includes('fim-da-fila'),
          // liberar parcial (21/12/2026, Bárbara: a Vi resolve sozinha): a cliente aceitou receber em duas remessas. A
          // alocação do main.js manda para PRONTOS só as peças prontas; o resto continua na produção.
          liberar_parcial: String(order.tags || '').split(',').map(t => t.trim()).includes('liberar-parcial'),
        });
      }
    }

    // Pedidos PROCESSADOS na Shopify — é daqui que sai a baixa automática de estoque do app.
    // Janela de 7 dias: o app tem registro próprio do que já baixou, então uma janela folgada
    // só serve para não perder envio nenhum se ficar dias sem ninguém abrir o sistema.
    // Uma entrada por ENVIO (fulfillment), não por pedido. Um pedido pode ser enviado em
    // duas remessas: a primeira dá baixa nas peças dela, a segunda nas outras. Se a chave
    // fosse o pedido, a segunda remessa seria vista como "já baixado" e ficaria de fora.
    // As peças vêm do próprio fulfillment (o que REALMENTE saiu), não dos itens do pedido.
    let processados = [];
    if (parte !== 'abertos') try {
      const desde = new Date(Date.now() - 7 * 86400000).toISOString();
      for (const o of await fetchProcessados(store, token, desde)) {
        for (const f of o.fulfillments || []) {
          // Remessa cancelada/falhada não tirou peça da arara
          if (f.status && f.status !== 'success') continue;
          // A busca filtra por updated_at do PEDIDO: mexer num pedido de agosto (nota, tag,
          // NF-e) trazia de volta as remessas dele. O app poda do registro o que passa de 60
          // dias, então essas remessas pareciam novas e baixavam de novo a cada minuto
          // (16/10/2026: comeu 8 peças que a costura tinha acabado de entregar). Só a remessa
          // criada dentro da janela entra.
          if (f.created_at && Date.parse(f.created_at) < Date.parse(desde)) continue;
          const itens = [];
          for (const item of f.line_items || []) {
            for (const parsed of parseLineItemMulti(item, o.name, [], true)) {
              itens.push({ modelKey: parsed.modelKey, cor: corEntregue(o.name, parsed.modelKey, parsed.color), tam: parsed.sizeIdx, qtd: parsed.qty });
            }
          }
          if (itens.length === 0) continue;
          processados.push({
            id: String(f.id), pedido_id: String(o.id), numero: o.name,
            enviado_em: f.created_at || o.updated_at, itens,
          });
        }
      }
    } catch (e) {
      // Falhar aqui não pode derrubar a lista de pedidos em aberto — a tela inteira vive dela.
      processados = [];
    }

    if (parte === 'processados') return new Response(JSON.stringify({ processados }), { headers });
    // Inclui log de ignorados para diagnóstico
    return new Response(JSON.stringify({ pedidos: result, detalhados, processados, ignorados, pulados, total_pedidos: orders.length }), { headers });

  } catch (err) {
    return new Response(JSON.stringify({ erro: err.message }), { headers });
  }
}

// Usado por /api/previsao-pedido (posição do pedido para a Vi): o mesmo casamento título→modelo da produção.
// /api/pronta-entrega (Vi responde pronta entrega pelo estoque real menos o que já é de pedido em aberto).
export { parseLineItemMulti, findModelAndColor, fetchAllOrders, PRODUCT_MAP, comItemSegurado };
