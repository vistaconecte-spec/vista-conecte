let modeloAtual = 'macacao-amplo';
let saveTimer = null;

// ── Supabase ──────────────────────────────────────────────────────────────────
const SUPABASE_URL  = 'https://hckzsblwyabmhzbjdjgx.supabase.co';
const SUPABASE_KEY  = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhja3pzYmx3eWFibWh6Ympkamd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTEyOTIsImV4cCI6MjA5NDcyNzI5Mn0.guif8jtidWmfqykhgDgPJiaRbWLoEEDMp1usTlAs1dQ';
// NÃO chamar de `supabase`: a biblioteca do CDN declara `var supabase` no escopo global e
// `var` não pode redeclarar um `let` que já existe. O script do CDN morria com
// "Identifier 'supabase' has already been declared", window.supabase nunca aparecia e o
// Realtime NUNCA subiu — os aparelhos só se falavam pela varredura de 15s, que não roda
// em celular dormindo. Foi o pano de fundo da bagunça de estoque de 11/08/2026.
let   supabaseCli   = null;

function initSupabase() {
  try {
    if (window.supabase && SUPABASE_KEY !== '__SUPABASE_ANON_KEY__') {
      supabaseCli = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
      iniciarRealtime();
      // CDN carregou → Realtime já ativo, carregarTodosNuvem já sincronizou tudo
      // Não chamar renderModeloNuvem aqui pois sobrescreveria edições locais não salvas
    }
  } catch(e) { console.warn('Supabase não disponível:', e.message); }
}

async function renderModeloNuvem(key) {
  const dadosNuvem = await carregarNuvem(key);
  // Guard: se o usuário navegou para outro modelo enquanto esperava, descarta
  if (key !== modeloAtual) return;
  if (dadosNuvem) {
    const dadosLocal = loadLocal('vc:' + key);
    const localAt  = dadosLocal?.updated_at || dadosLocal?.est_at || '';
    const nuvemAt  = dadosNuvem?.updated_at || dadosNuvem?.est_at || '';
    // Só sobrescreve o local se a nuvem for ESTRITAMENTE mais recente (ou local vazio)
    if (!dadosLocal || nuvemAt > localAt) {
      saveLocal('vc:' + key, dadosNuvem);
    }
  }
  renderModelo(key);
}

// ─── HISTÓRICO: TODA GRAVAÇÃO VIRA UMA VERSÃO QUE DÁ PRA VOLTAR ──────────────
// salvarNuvem é o funil de TUDO (modelos, financeiro, fluxo de caixa, precificação,
// atendimento…), então gravar a versão aqui cobre o sistema inteiro de uma vez.
//
// Em 11/08/2026 a dona desfez sem querer várias trocas de etiqueta e só deu para
// reconstruir porque havia cópias soltas do estoque tiradas por acaso naquela noite.
// Isso não pode depender de sorte.
//
// A versão fica numa linha `hist:<id>` da MESMA tabela (igual precificacao e
// baixas-estoque já fazem) — sem tabela nova, sem migração.
const HIST_PREFIXO = 'hist:';
const HIST_MAX = 25; // versões guardadas por chave

// ─── CADEADO DE ENTRADA (três perfis) ────────────────────────────────────────
// Até 11/08/2026 o INÍCIO e toda a CONFECÇÃO ficavam abertos: quem tivesse o link via
// pedidos, nomes de clientes, estoque e produção sem digitar nada. Só Financeiro, Fluxo,
// Precificação, Tráfego, Atendimento e Modelagem pediam senha.
//
//   dona    → senha que já valia nas abas protegidas; abre o app inteiro
//   corte   → senha do cortador; abre SÓ a aba CORTE
//   costura → senha da costureira; abre SÓ a aba COSTURA
//
// Desde 14/08/2026 quem confere a senha é o SERVIDOR: /api/login compara com um hash
// que mora em secret do Cloudflare e devolve um cookie HttpOnly assinado, e o
// middleware de functions/api/ exige esse cookie em toda rota. Antes o hash da senha
// vinha versionado aqui e a conferência rodava no navegador — escondia a tela, não o
// dado: quem chamasse /api/shopify-orders direto na URL via os pedidos sem senha.
// O cookie é HttpOnly, então este arquivo não consegue lê-lo; o navegador o manda
// sozinho em todo fetch de mesma origem.
const PERFIL_KEY   = 'vc:perfil';
// As abas que já eram protegidas usam a MESMA senha da dona. Entrar como dona libera
// todas de uma vez e o desbloqueio fica guardado no aparelho — antes era sessionStorage
// com uma chave por aba, então era redigitar em cada uma e a cada vez que reabria o app.
const ABAS_DA_DONA = ['fin-ok', 'flx-ok', 'prc-ok', 'traf-ok', 'atd-ok', 'conf-ok'];

function perfilAtual() {
  try { return localStorage.getItem(PERFIL_KEY) || null; } catch (e) { return null; }
}

function ehPerfilCorte() { return perfilAtual() === 'corte'; }
function ehPerfilCostura() { return perfilAtual() === 'costura'; }
// A modelista entra pela mesma tela de senha e vê só a aba MODELAGEM. Não é oficina: ela
// ESCREVE (cria modelo, sobe croqui/.adsx, medidas, consumo) — o que ela não alcança é o
// resto do sistema, barrado no servidor pelo _middleware.js.
function ehPerfilModelagem() { return perfilAtual() === 'modelagem'; }

// Corte e costura são os perfis de OFICINA: veem uma aba só, montada com o que já veio do
// Supabase, e não chamam /api nenhuma vez (o middleware devolve 403 pros dois). Tudo que
// só a dona pode fazer — baixa de estoque, avisos de status, buscar pedido na Shopify —
// pergunta por aqui, e não por ehPerfilCorte(), senão a costureira daria baixa em estoque.
function ehPerfilOficina() { return ehPerfilCorte() || ehPerfilCostura(); }

// Perfis que abrem UMA aba e não respondem pelo estoque: oficina + modelagem. Serve para as
// rotinas de boot (baixa de estoque, avisos, pedidos da Shopify) que só a dona deve rodar —
// sem isto a modelista daria baixa em estoque só por abrir o app.
function ehPerfilDeUmaAba() { return ehPerfilOficina() || ehPerfilModelagem(); }

// Manda a senha pro servidor e devolve o perfil ('dona' | 'corte' | 'costura'), null se a senha
// estiver errada, ou false se nem deu para perguntar (sem rede / servidor fora) — sem
// essa distinção, celular sem sinal acusaria "senha incorreta" e ela ficaria caçando
// uma senha que está certa.
// Também é o que renova o cookie de sessão: por isso os cadeados das abas chamam isto
// em vez de conferir hash local — acertar a senha da aba revalida a sessão que fazia as
// chamadas de API morrerem em 401.
async function conferirSenha(senha) {
  let r;
  try {
    r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senha })
    });
  } catch (e) { return false; }
  if (r.status >= 500) return false; // ex.: secret de login faltando no Cloudflare
  if (!r.ok) return null;
  return (await r.json().catch(() => ({}))).perfil || null;
}

function aplicarPerfil(perfil) {
  // A senha do atendimento só abre o app de conversas (16/11/2026); o painel não serve para ela.
  if (perfil === 'atendimento') { location.replace('/whatsapp?app=1'); return; }
  if (perfil === 'dona') ABAS_DA_DONA.forEach(k => sessionStorage.setItem(k, '1'));
  // A senha de entrada da modelista é a mesma da aba MODELAGEM: pedir de novo na porta
  // seguinte seria digitar duas vezes o mesmo segredo.
  if (perfil === 'modelagem') sessionStorage.setItem('mdl-ok', '1');
  const gate = document.getElementById('app-gate');
  if (gate) gate.style.display = 'none';
}

async function appEntrar() {
  const campo = document.getElementById('app-gate-senha');
  const erro  = document.getElementById('app-gate-erro');
  erro.textContent = 'Entrando…';
  const perfil = await conferirSenha(campo.value);
  if (perfil === false) { erro.textContent = 'Servidor não respondeu — tente de novo'; return; }
  if (!perfil) { erro.textContent = 'Senha incorreta'; campo.select(); return; }
  try { localStorage.setItem(PERFIL_KEY, perfil); } catch (e) {}
  campo.value = ''; erro.textContent = '';
  aplicarPerfil(perfil);
  iniciarApp();
}

async function appSair() {
  if (!confirm('Sair e pedir a senha de novo?')) return;
  // Derruba o cookie no servidor: só limpar o localStorage deixaria a sessão
  // valendo por 12h para quem pegasse o aparelho.
  try { await fetch('/api/logout', { method: 'POST' }); } catch (e) {}
  try { localStorage.removeItem(PERFIL_KEY); } catch (e) {}
  ABAS_DA_DONA.forEach(k => sessionStorage.removeItem(k));
  sessionStorage.removeItem('mdl-ok');
  location.reload();
}

// Declarado aqui em cima, e não junto de checarVersaoNova lá embaixo, porque a baixa de
// estoque consulta esta trava e roda antes daquele trecho do arquivo.
let _versaoAvisada = false;
let _versaoChecadaEm = 0; // última conferência de versão (checarVersaoNova), para a baixa saber se o aparelho dormiu

function ehChaveHistorico(key) {
  return String(key || '').startsWith(HIST_PREFIXO);
}

// Nunca deixa o histórico atrapalhar o salvamento de verdade: roda solto e engole erro.
// A lista só é regravada se a linha ainda for a que foi lida (PATCH com updated_at=eq.<lido>,
// o mesmo da baixa). Em 16/10/2026 o aparelho com a tela de 14/10 lia a lista velha e o upsert
// a trocava inteira: o hist: do Macacão Amplo e da Pantalona Viscolycra perdeu as versões de
// 13 a 16/10, justo a trilha para entender e desfazer aquele estrago. Se a linha mudou, lê de
// novo e refaz; leitura que continua velha depois de 3 voltas perde ESTA versão, não a lista.
async function registrarVersao(key, dados) {
  if (ehChaveHistorico(key)) return;
  try {
    const hk = HIST_PREFIXO + key;
    const novo = JSON.stringify(dados);
    for (let volta = 0; volta < 3; volta++) {
      const atual = await carregarNuvem(hk);
      // Leitura falhou (undefined): NÃO grava. Gravar aqui trocaria a lista inteira por
      // uma versão só — foi o que apagou 9 versões do Macacão Amplo em 11/08/2026.
      if (atual === undefined) return;
      const v = (atual && Array.isArray(atual.v)) ? atual.v : [];
      if (v.length && JSON.stringify(v[0].d) === novo) return; // nada mudou
      v.unshift({ t: new Date().toISOString(), d: JSON.parse(novo) });
      const lista = { v: v.slice(0, HIST_MAX) };
      let g;
      if (atual === null) {
        g = await criarLinhaNova(hk, lista); // primeira versão desta chave
      } else {
        const lidoEm = lidoEmDe(atual);
        if (!lidoEm) return; // sem o carimbo do servidor não há como provar a leitura
        g = await gravarSeNaoMudou(hk, lista, lidoEm);
      }
      if (g !== 'mudou') return; // gravou, ou rede/trava: histórico não insiste
      console.warn('[hist] ' + hk + ': a lista mudou desde a leitura, lendo de novo');
    }
  } catch (_) {}
}

// POST que só cria (sem merge-duplicates): se a linha apareceu entre a leitura e a gravação,
// o PostgREST responde 409 e nada é trocado. Devolve true, 'mudou' (já existe) ou false.
async function criarLinhaNova(key, dados) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/vc_modelos`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({ id: key, dados })
    });
    if (res.ok) return true;
    if (res.status === 409) return 'mudou';
  } catch (e) {}
  return false;
}

async function salvarNuvem(key, dados, opts) {
  const r = await salvarNuvemREST(key, dados, opts);
  // Versão recusada pela trava não entra no histórico: ela nunca existiu na nuvem, e
  // restaurá-la traria de volta o dado velho que a trava barrou.
  if (r === 'recusada') return r;
  registrarVersao(key, dados); // sem await: histórico nunca segura a tela
  return r;
}

// Resumo do que mudou de uma versão para a outra, em português — sem isso a lista de
// versões vira um monte de horário igual e não dá para escolher para onde voltar.
function resumirDiferenca(velho, novo, key) {
  // A mais antiga da lista não tem com o que comparar: descrever "tudo que existe" ali
  // seria um despejo inútil de dezenas de linhas.
  if (!velho) return 'primeira versão guardada — ponto de partida';
  const def = MODELOS[key];
  const SZ = (def && def.tamanhos) || ['PP','P','M','G','GG'];
  const rot = i => (def && def.tamanhoUnico) ? 'Único' : (SZ[i] || '?');
  const partes = [];
  for (const campo of ['est', 'prod', 'prod2', 'prod3']) {
    const a = (velho && velho[campo]) || {}, b = (novo && novo[campo]) || {};
    const nome = { est: 'estoque', prod: 'leva 1', prod2: 'leva 2', prod3: 'leva 3' }[campo];
    for (const cor of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const va = a[cor] || [], vb = b[cor] || [];
      const n = Math.max(va.length, vb.length, SZ.length);
      for (let i = 0; i < n; i++) {
        const d = (vb[i] || 0) - (va[i] || 0);
        if (d) partes.push(`${nome} ${cor} ${rot(i)} ${d > 0 ? '+' : ''}${d}`);
      }
    }
  }
  for (const campo of ['nome', 'tecido', 'consumo', 'preco', 'status', 'status2', 'status3', 'prazo', 'obs', 'componentes']) {
    const a = velho ? velho[campo] : undefined, b = novo ? novo[campo] : undefined;
    if (JSON.stringify(a) !== JSON.stringify(b)) partes.push(`${campo}: ${JSON.stringify(a) ?? '—'} → ${JSON.stringify(b) ?? '—'}`);
  }
  const ca = JSON.stringify((velho && velho.cores) || []), cb = JSON.stringify((novo && novo.cores) || []);
  if (ca !== cb) partes.push('lista de cores mudou');
  if (!partes.length) return 'outros campos';
  return partes.slice(0, 6).join(' · ') + (partes.length > 6 ? ` · +${partes.length - 6}` : '');
}

// Abre o histórico de QUALQUER chave do sistema (modelo, financeiro, fluxo, precificação…)
async function abrirHistorico(key, titulo) {
  const modal = document.getElementById('modal-historico');
  const corpo = document.getElementById('hist-corpo');
  const tit   = document.getElementById('hist-titulo');
  if (!modal) return;
  window._histKey = key;
  tit.textContent = 'Histórico — ' + (titulo || key);
  corpo.innerHTML = '<div style="padding:14px;color:var(--text-ter);font-size:12px">carregando…</div>';
  modal.style.display = 'flex';

  const h = await carregarNuvem(HIST_PREFIXO + key);
  if (h === undefined) {
    corpo.innerHTML = '<div style="padding:14px;color:#dc2626;font-size:12px">'
      + 'Não deu para falar com a nuvem agora. Tente de novo em instantes — o histórico está lá, só não foi possível ler.</div>';
    window._histVersoes = [];
    return;
  }
  const v = (h && Array.isArray(h.v)) ? h.v : [];
  window._histVersoes = v;

  if (!v.length) {
    corpo.innerHTML = '<div style="padding:14px;color:var(--text-ter);font-size:12px">'
      + 'Ainda não há versões guardadas para esta tela. A partir de agora, cada gravação vira uma versão aqui.</div>';
    return;
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const fmt = t => { const d = new Date(t); return d.toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit' })
    + ' às ' + d.toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' }); };

  corpo.innerHTML = `
    <div style="font-size:11px;color:var(--text-sec);padding:0 2px 10px">
      Cada linha é como esta tela estava depois de uma gravação, da mais recente para a mais antiga.
      <b>Restaurar</b> devolve exatamente aquele estado — e a versão de agora continua guardada,
      então dá para voltar de novo.
    </div>
    <table style="width:100%">
      <thead><tr>
        <th style="text-align:left">Quando</th>
        <th style="text-align:left">O que mudou nessa gravação</th>
        <th style="text-align:center;width:90px"></th>
      </tr></thead>
      <tbody>
        ${v.map((ver, i) => {
          const anterior = v[i + 1] ? v[i + 1].d : null;
          return `<tr>
            <td style="white-space:nowrap;font-weight:600">${esc(fmt(ver.t))}${i === 0 ? ' <span style="font-size:9px;background:rgba(22,163,74,.15);color:#16a34a;border-radius:3px;padding:1px 5px;font-weight:700">ATUAL</span>' : ''}</td>
            <td style="font-size:11px;color:var(--text-sec);line-height:1.6">${esc(resumirDiferenca(anterior, ver.d, key))}</td>
            <td style="text-align:center">${i === 0 ? '' :
              `<button class="btn-primary" style="font-size:10px;padding:5px 10px" onclick="restaurarVersao(${i}, this)">restaurar</button>`}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

function fecharHistorico() {
  const m = document.getElementById('modal-historico');
  if (m) m.style.display = 'none';
}

async function restaurarVersao(i, btn) {
  const key = window._histKey;
  const ver = (window._histVersoes || [])[i];
  if (!key || !ver) return;
  const quando = new Date(ver.t).toLocaleString('pt-BR');
  if (!confirm(`Restaurar como estava em ${quando}?\n\nO estado de agora continua guardado no histórico, então dá para voltar depois.`)) return;
  if (btn) { btn.disabled = true; btn.textContent = '…'; }

  // Restaurar é uma escolha de agora: carimba as grades com a hora atual, senão a trava do
  // banco (trg_vc_modelos_grade_velha) recusa a grade antiga como se fosse tela velha.
  const agoraIso = new Date().toISOString();
  ['est_at', 'prod_at', 'prod2_at', 'prod3_at'].forEach(c => { if (ver.d && c in ver.d) ver.d[c] = agoraIso; });
  if (ver.d && typeof ver.d === 'object' && MODELOS[key]) {
    ver.d.updated_at = agoraIso;
    // Restaurar é decisão dela sobre a linha de AGORA: prova que leu a linha atual, senão a
    // trava (v4) trataria a versão antiga como tela velha e recusaria.
    declararLeitura(ver.d, await carregarNuvem(key));
  }
  saveLocal('vc:' + key, ver.d);
  await salvarNuvem(key, ver.d); // entra no histórico como versão nova: nada se perde
  fecharHistorico();

  if (MODELOS[key]) { modeloAtual = key; renderModelo(key); }
  else location.reload(); // telas fora do fluxo de modelo (financeiro, fluxo, precificação…)
}

// Devolve os dados da nuvem, ou `undefined` se NÃO deu para falar com a nuvem.
// A diferença importa: quem grava por cima precisa saber que leu de verdade. Sem isso,
// uma leitura que falhou vira "não existe" e o gravador escreve em cima do que está lá.
async function carregarNuvem(key) {
  const rows = await lerModelosNuvem({ id: key });
  if (rows === undefined) return undefined;
  const row = rows[0];
  if (!row || !row.dados) return null;
  // O updated_at da LINHA (carimbo do servidor) vai junto, escondido: é a prova de qual versão
  // foi lida. Quem grava em cima desta leitura manda essa prova (ver lidoEmDe), e a gravação só
  // vale se a linha ainda for essa. Não enumerável: não sobe no JSON nem passa no `{ ...nuvem }`.
  if (row.updated_at && typeof row.dados === 'object') {
    Object.defineProperty(row.dados, '_lidoEm', { value: row.updated_at, enumerable: false, configurable: true });
  }
  return row.dados;
}
function lidoEmDe(dados) { return (dados && typeof dados === 'object' && dados._lidoEm) || null; }

// Carimba no objeto que vai subir QUAL versão da linha ele partiu (`lido_at`). A trava do banco
// (sql/trava-escrita-atrasada-v4.sql) deixa passar tudo de quem prova ter lido a linha atual e
// aperta quem não prova: aba velha, script, ou leitura que já mudou na nuvem. O banco tira o
// campo antes de gravar. Sem prova, sai sem o campo (um lido_at antigo guardado não vale nada).
function declararLeitura(dados, nuvem) {
  const lido = lidoEmDe(nuvem);
  if (lido) dados.lido_at = lido; else delete dados.lido_at;
  return dados;
}

// ─── LEITURA DA NUVEM COM CAMINHO RESERVA ────────────────────────────────────
// Toda leitura de vc_modelos passa por aqui. Primeiro tenta o Supabase direto (como sempre
// foi); se a chamada falha ou vem sem 2xx, tenta /api/modelos, que é o próprio sistema
// repassando a mesma consulta. Por que existe: em 17/09/2026 o celular da dona passou o
// dia com levas e estoque velhos enquanto os pedidos (que já vêm por /api) atualizavam.
// A chamada a supabase.co não chegava naquele aparelho e tudo aqui engolia o erro em
// silêncio: carregarTodosNuvem, sincronizarNuvem e carregarNuvem devolviam "nada mudou".
// Agora, além da reserva, a falha vira faixa na tela (verificarLeituraNuvem).
//
// Devolve as linhas [{ id, dados, updated_at }] ou `undefined` quando NENHUM dos dois
// caminhos respondeu — e só nesse caso; quem grava depende dessa diferença.
let _nuvemLidaEm = 0;        // último instante em que a leitura deu certo (por qualquer caminho)
let _nuvemFalhaDesde = 0;    // primeiro instante da sequência de falhas em curso (0 = sem falha)
let _nuvemUltimoErro = '';   // texto curto do último erro, pro diagnóstico
let _nuvemPelaReserva = false; // a última leitura boa veio por /api/modelos, não direto
async function lerModelosNuvem({ id, desde } = {}) {
  // no-store: sem isso o navegador pode servir uma resposta de minutos atrás. Era o
  // que truncava o histórico de versões (a lista velha voltava e as novas sumiam).
  const opts = { headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY }, cache: 'no-store' };
  // O Supabase devolve no MÁXIMO 1000 linhas por resposta, sem avisar. Em 04/12/2026 a
  // tabela passou disso (820 linhas `bling-nfe:*`, registro das notas, que o painel nunca
  // usa) e modelos inteiros sumiam da leitura: Macacão Amplo e Mini Saia apareciam sem
  // nenhuma leva. Agora as notas ficam de fora e a leitura vem em páginas de 1000.
  const PAGINA = 1000;
  const direto = id
    ? `${SUPABASE_URL}/rest/v1/vc_modelos?id=eq.${encodeURIComponent(id)}&select=id,dados,updated_at`
    : `${SUPABASE_URL}/rest/v1/vc_modelos?select=id,dados,updated_at&id=not.like.${encodeURIComponent(HIST_PREFIXO + '*')}`
      + `&id=not.like.${encodeURIComponent('bling-nfe:*')}&order=id.asc`
      + (desde ? `&updated_at=gt.${encodeURIComponent(desde)}` : '');
  const reserva = '/api/modelos' + (id ? `?id=${encodeURIComponent(id)}` : (desde ? `?desde=${encodeURIComponent(desde)}` : ''));
  const tentar = async (url, o) => {
    const todas = [];
    for (let offset = 0; ; offset += PAGINA) {
      const u = id ? url : url + (url.includes('?') ? '&' : '?') + `limit=${PAGINA}&offset=${offset}`;
      const res = await fetch(u, o);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const rows = await res.json();
      if (!Array.isArray(rows)) throw new Error('resposta sem lista');
      todas.push(...rows);
      if (id || rows.length < PAGINA) return todas;
    }
  };
  let erroDireto = '';
  try {
    const rows = await tentar(direto, opts);
    _nuvemLidaEm = Date.now(); _nuvemFalhaDesde = 0; _nuvemPelaReserva = false;
    return rows;
  } catch (e) { erroDireto = (e && e.message) || String(e); }
  try {
    const rows = await tentar(reserva, { cache: 'no-store' });
    _nuvemLidaEm = Date.now(); _nuvemFalhaDesde = 0; _nuvemPelaReserva = true;
    console.warn('[nuvem] Supabase direto falhou (' + erroDireto + '); lido por /api/modelos');
    return rows;
  } catch (e) {
    _nuvemUltimoErro = 'direto: ' + erroDireto + ' · reserva: ' + ((e && e.message) || String(e));
    if (!_nuvemFalhaDesde) _nuvemFalhaDesde = Date.now();
    console.warn('[nuvem] leitura falhou nos dois caminhos — ' + _nuvemUltimoErro);
    return undefined;
  }
}

// Faixa "produção sem atualizar": aparece quando a leitura da nuvem está falhando há mais
// de um ciclo e meio (ou nunca deu certo neste aparelho) e some sozinha na próxima leitura
// boa. Dado velho calado é pior que dado velho avisado: foi assim que o celular mostrou
// "NÃO ESTÁ NA PRODUÇÃO" em peça que estava em costura desde a véspera.
const NUVEM_AVISO_MS = 40 * 1000;
function verificarLeituraNuvem() {
  if (typeof document === 'undefined') return; // laboratório dos testes roda sem DOM
  const falhando = _nuvemFalhaDesde && (Date.now() - _nuvemFalhaDesde) >= NUVEM_AVISO_MS;
  const el = document.getElementById('faixa-nuvem');
  if (!falhando) { el?.remove(); return; }
  const hora = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const desde = _nuvemLidaEm
    ? 'Estoque e levas são da última leitura boa, às ' + hora(_nuvemLidaEm) + '.'
    : 'Estoque e levas ainda não foram lidos nenhuma vez neste aparelho.';
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const html =
    '<span><i class="ti ti-cloud-off"></i> <b>Produção e estoque não estão atualizando neste aparelho</b> desde ' +
    hora(_nuvemFalhaDesde) + '. ' + desde + ' O que aparece em levas, A Produzir e pedidos parados pode estar ' +
    'diferente do computador. <small style="opacity:.85">(' + esc(_nuvemUltimoErro) + ')</small></span>' +
    '<button id="btn-nuvem-retry" style="background:#fff;color:#dc2626;border:0;border-radius:6px;' +
    'padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer">Tentar agora</button>';
  if (el) { el.innerHTML = html; }
  else {
    const div = document.createElement('div');
    div.id = 'faixa-nuvem';
    div.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9998;background:#dc2626;color:#fff;' +
      'padding:12px 16px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;' +
      'font-size:14px;font-weight:600;box-shadow:0 2px 12px rgba(0,0,0,.3)';
    div.innerHTML = html;
    document.body.appendChild(div);
  }
  document.getElementById('btn-nuvem-retry').onclick = async () => {
    const b = document.getElementById('btn-nuvem-retry'); if (b) b.textContent = 'Lendo…';
    await carregarTodosNuvem();
    verificarLeituraNuvem();
    if (!_nuvemFalhaDesde) { if (modeloAtual === '__dashboard__') renderDashboard(); else renderModeloSeOcioso(); }
  };
}

// Carrega TODOS os modelos da nuvem — só atualiza se local estiver vazio ou nuvem for ESTRITAMENTE mais recente
async function carregarTodosNuvem() {
  try {
    // not.like hist:* — o histórico mora na mesma tabela e é pesado; só é buscado
    // quando a dona abre a tela de versões, nunca no carregamento da página.
    const rows = await lerModelosNuvem();
    if (rows === undefined) return; // nenhum caminho respondeu: a faixa avisa (verificarLeituraNuvem)
    rows.forEach(row => {
      if (!row.id || !row.dados) return;
      if (ehChaveHistorico(row.id)) return;
      // Nunca sobrescreve se o usuário tem edições pendentes no modelo aberto, nem o que
      // ainda está subindo para a nuvem
      if (protegidoDeSobrescrita(row.id)) return;
      // Na carga da página, a NUVEM é a fonte da verdade (evita problema de relógio
      // dessincronizado entre dispositivos — celular vs computador). Sempre puxa a
      // versão da nuvem, exceto o modelo aberto com edição pendente (guard acima).
      saveLocal('vc:' + row.id, row.dados);
    });
  } catch(e) {}
}

async function salvarNuvemREST(key, dados, opts = {}) {
  // Upsert com retry (3 tentativas) e alerta visual em caso de falha
  const MAX_TRIES = 3;
  // Entra na fila ANTES da primeira tentativa: a partir daqui a chave está protegida de
  // ser sobrescrita pela versão que ainda está na nuvem.
  _gravacoesPendentes.set(key, { dados, emVoo: true });
  // Só o dono da gravação mais recente mexe na fila — um save posterior não pode ter a
  // proteção cancelada pelo fim de um save anterior.
  const souOAtual = () => { const p = _gravacoesPendentes.get(key); return p && p.dados === dados; };
  for (let i = 0; i < MAX_TRIES; i++) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/vc_modelos`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': 'Bearer ' + SUPABASE_KEY,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        },
        body: JSON.stringify({ id: key, dados })
      });
      if (res.ok || res.status === 201 || res.status === 200) {
        if (souOAtual()) _gravacoesPendentes.delete(key);
        // Gravação de fundo não acende o aviso. Em 09/09/2026 a dona digitou o estoque do
        // Cropped Canelado, viu "Salvo" e trocou de tela achando que tinha gravado: aquele
        // "Salvo" era do ciclo do corte, que grava sozinho de minuto em minuto.
        if (!opts.silencioso) showCloudOk();
        else if (!_gravacoesPendentes.size) limparErroNuvem(); // o vermelho de uma falha silenciosa não pode ficar para sempre
        return true; // sucesso
      }
      // Recusa da trava do banco (sql/trava-escrita-atrasada-v3.sql, código 23514): o dado
      // deste aparelho é velho. Tentar de novo nunca vai passar. Até 08/10/2026 isso caía no
      // caminho de queda de rede: a gravação velha ficava na fila, era reenviada a cada 15 s
      // e o "Erro ao salvar na nuvem" não saía mais da tela.
      if (res.status === 400) {
        const corpo = await res.json().catch(() => null);
        if (corpo && corpo.code === '23514') {
          if (souOAtual()) _gravacoesPendentes.delete(key);
          console.warn('[nuvem] gravação recusada pela trava', key, corpo.message);
          // Quem vai refazer sobre uma leitura nova (gravarModeloNaNuvem, subirModeloMesclado)
          // cuida sozinho; o aviso fica para quando não há o que refazer.
          if (!opts.vaiRefazer) await trazerVersaoRecusada(key);
          return 'recusada';
        }
      }
    } catch(e) {}
    if (i < MAX_TRIES - 1) await new Promise(r => setTimeout(r, 1000 * (i + 1)));
  }
  // Todas as tentativas falharam — o dado FICA na fila (segue protegido e será reenviado
  // no próximo ciclo); sem isso a nuvem antiga voltaria por cima do que foi digitado.
  if (souOAtual()) _gravacoesPendentes.set(key, { dados, emVoo: false });
  showCloudError();
  return false;
}

// A trava recusou: este aparelho trabalhava em cima de uma versão velha (em 08/10/2026, um
// Macacão Amplo de 29/09 com "Comprando tecido" por cima do "Em corte" de 06/10). Troca o
// local pela versão da nuvem, para a próxima gravação partir do dado certo, e diz qual foi.
async function trazerVersaoRecusada(key) {
  const nuvem = await carregarNuvem(key);
  if (nuvem) {
    saveLocal('vc:' + key, nuvem);
    if (modeloAtual === key) renderModeloSeOcioso();
  }
  const nome = (MODELOS[key] && MODELOS[key].nome) || key;
  showCloudError(nome + ' estava desatualizado neste aparelho e a nuvem recusou a gravação. A versão certa foi trazida da nuvem.');
}

function showCloudOk() {
  const ind = document.getElementById('save-ind');
  if (!ind) return;
  ind.innerHTML = '<i class="ti ti-cloud-check"></i> Salvo';
  ind.style.color = '';
  ind.classList.add('show');
  setTimeout(() => ind.classList.remove('show'), 2000);
}

// Uma gravação silenciosa (o corte grava sozinho de minuto em minuto) que falhava acendia o
// vermelho, e a seguinte, que dava certo, não apagava: em 29/09/2026 o aviso ficou na tela
// da CONFECÇÃO com a nuvem gravando normal. Só apaga o aviso genérico, e só sem fila pendente.
function limparErroNuvem() {
  const ind = document.getElementById('save-ind');
  // Só o aviso genérico: "outro aparelho gravou depois, confira o modelo" tem de ficar.
  if (!ind || !ind.classList.contains('show') || !ind.textContent.includes('Erro ao salvar na nuvem')) return;
  ind.classList.remove('show');
  ind.style.color = '';
}

function showCloudError(msg) {
  const ind = document.getElementById('save-ind');
  if (!ind) return;
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  ind.innerHTML = '<i class="ti ti-cloud-off"></i> ' + (msg ? esc(msg) : 'Erro ao salvar na nuvem — dados locais preservados');
  ind.style.color = '#dc2626';
  ind.classList.add('show');
  // Mantém visível até o usuário salvar com sucesso
}

function iniciarRealtime() {
  if (!supabaseCli) return;
  supabaseCli
    .channel('vc_modelos_changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vc_modelos' }, payload => {
      const row = payload.new;
      if (!row || !row.id || !row.dados) return;
      if (ehChaveHistorico(row.id)) return; // versão de histórico não é dado de tela
      // Nunca sobrescreve edição pendente, salvamento recente nem gravação que a nuvem
      // ainda não confirmou
      if (protegidoDeSobrescrita(row.id)) return;
      // Atualiza o localStorage do modelo alterado (qualquer modelo)
      saveLocal('vc:' + row.id, row.dados);
      // Re-renderiza a tela atual para refletir a mudança vinda de outro dispositivo
      if (modeloAtual === '__dashboard__') renderDashboard();
      else renderModeloSeOcioso();
    })
    .subscribe();
}

// Rede de segurança: re-puxa a nuvem periodicamente e re-renderiza se algo mudou.
// Garante sincronização entre dispositivos mesmo se o realtime não estiver ativo.
//
// Em 08/09/2026 o Supabase bloqueou o projeto por estourar a cota de egress do plano
// Free, e a Vi (WhatsApp) e este painel pararam juntos. O culpado era este ciclo: a cada
// 15 s baixava a tabela INTEIRA (~5,8 MB, 95% linhas `hist:*`) por aba aberta.
// Agora: nunca traz histórico, e depois da primeira leitura só pede o que mudou desde a
// última linha vista (`updated_at`, carimbado por trigger no banco a cada gravação).
let _syncDesde = null; // updated_at (do servidor) da linha mais nova já aplicada aqui
async function sincronizarNuvem() {
  try {
    // Primeiro sobe o que ficou pendente; só depois vale a pena ler a nuvem.
    await reenviarPendentes().catch(() => {}); // pendência que não sobe não pode calar a leitura
    const rows = await lerModelosNuvem({ desde: _syncDesde });
    verificarLeituraNuvem();
    if (rows === undefined) return;
    let mudou = false, pulou = false, maisNova = _syncDesde;
    rows.forEach(row => {
      if (!row.id || !row.dados) return;
      // Protege edição pendente, salvamento recente (carência) e o que ainda não subiu
      if (protegidoDeSobrescrita(row.id)) { pulou = true; return; }
      if (row.updated_at && (!maisNova || row.updated_at > maisNova)) maisNova = row.updated_at;
      const atual = JSON.stringify(loadLocal('vc:' + row.id));
      const novo  = JSON.stringify(row.dados);
      if (atual !== novo) {
        saveLocal('vc:' + row.id, row.dados); mudou = true;
        if (row.id === 'reversas-resultado' || row.id === 'reversas-pedido' || row.id === 'rastreio-trocas') {
          try { revAplicarCodigos(); revAplicarRastreio(); atdSyncViews(); } catch (e) {}
        }
      }
    });
    // Se alguma linha ficou de fora por proteção, a marca d'água não avança: ela volta no
    // próximo ciclo (payload pequeno) e é aplicada quando a proteção acabar.
    if (!pulou) _syncDesde = maisNova;
    if (mudou) {
      if (modeloAtual === '__dashboard__') renderDashboard();
      else renderModeloSeOcioso();
    }
  } catch (e) {}
}
// ─────────────────────────────────────────────────────────────────────────────

const fmt = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Cópia em memória do que o navegador RECUSOU guardar. Em 01/10/2026 o computador do
// cortador mostrava a aba CORTE sem Vestido Bata, Blusa e Calça Ampla, com os três "Em
// corte" na nuvem e na tela da dona, e recarregar não resolvia: a carga da página lia a
// nuvem certinho, mas o setItem falhava (espaço do site cheio) e o erro era engolido, então
// a tela seguia lendo a versão velha guardada. Agora o que não coube fica aqui e é o que
// loadLocal devolve; o aparelho mostra a nuvem mesmo sem conseguir guardar.
const _localMemoria = new Map();
let _localRecusado = 0;
function saveLocal(key, val) {
  const txt = JSON.stringify(val);
  try {
    localStorage.setItem(key, txt);
    _localMemoria.delete(key);
  } catch(e) {
    _localMemoria.set(key, txt);
    // O valor velho que ficou guardado não pode voltar por cima no próximo carregamento
    try { localStorage.removeItem(key); } catch(e2) {}
    if (!_localRecusado++) console.warn('[local] navegador recusou guardar', key, '—', (e && e.name) || e);
  }
}

function loadLocal(key) {
  if (_localMemoria.has(key)) { try { return JSON.parse(_localMemoria.get(key)); } catch(e) { return null; } }
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch(e) { return null; }
}

function showSaved() {
  const i = document.getElementById('save-ind');
  // Não sobrescreve mensagem de erro de nuvem
  if (i && i.style.color === 'rgb(220, 38, 38)') return;
  if (i) {
    i.innerHTML = '<i class="ti ti-device-floppy"></i> Salvando…';
    i.style.color = '';
    i.classList.add('show');
  }
}

function autoSave(ms = 800) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(salvarModelo, ms);
}

let estEditado  = false;
let prodEditado = false;
let prod2Editado = false; // 2ª leva de produção
let prod3Editado = false; // 3ª leva de produção (07/12/2026)
let cfgEditado  = false;
let coresTocadas = false; // mexeu nas etiquetas de cor (só então a lista da tela manda na nuvem)
// Ela mexeu no dropdown de status agora? É o que autoriza salvarModelo a tirar a etapa da
// leva do <select> — sem isso, vale sempre o que está salvo (ver TRAVA DO STATUS).
let statusTocado = false;
// Marca o último salvamento LOCAL (relógio local). Durante a carência logo após,
// a sincronização não sobrescreve o modelo aberto (evita corrida com o envio à nuvem).
let _ultimoSaveTs = 0;
const SYNC_CARENCIA_MS = 6000;
function modeloAbertoProtegido(id) {
  return id === modeloAtual &&
    (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado || (Date.now() - _ultimoSaveTs < SYNC_CARENCIA_MS));
}

// Gravações que a nuvem ainda NÃO confirmou (em voo ou que falharam nas 3 tentativas).
//
// POR QUE ISTO EXISTE: a carência de 6 segundos acima supõe que o POST termina rápido.
// Num celular em rede ruim, ou quando os 3 retries entram (1s + 2s de espera entre eles),
// ele passa disso — a carência vence, o ciclo de 15s lê a nuvem com o valor ANTIGO e grava
// por cima do localStorage. Era isso que fazia a quantidade digitada em estoque/produção
// "voltar sozinha" com a tela aberta. Enquanto a chave estiver nesta fila, nenhuma
// sincronização (realtime, ciclo de 15s ou carga da página) pode trazer a versão da nuvem
// por cima dela.
const _gravacoesPendentes = new Map(); // key -> { dados, emVoo }
const _gravacoesDescartadas = []; // pacotes velhos que não subiram porque a nuvem já tinha coisa mais nova
// Mesclagens que ficaram esperando a nuvem responder: a tela e o retrato do que foi tocado.
// Enquanto a chave estiver aqui, nenhuma sincronização traz a nuvem por cima do local.
const _mesclagensPendentes = new Map(); // key -> { dom, tocado, desde }
function juntarTocados(a, b) {
  return {
    est: new Set([...a.est, ...b.est]), prod: new Set([...a.prod, ...b.prod]), prod2: new Set([...a.prod2, ...b.prod2]),
    prod3: new Set([...(a.prod3 || []), ...(b.prod3 || [])]),
    cfg: !!(a.cfg || b.cfg), status: !!(a.status || b.status), cores: !!(a.cores || b.cores),
  };
}
const temGravacaoPendente = key => _gravacoesPendentes.has(key);

// Vale para QUALQUER chave, não só o modelo aberto: a baixa de estoque, o corte e o
// financeiro gravam chaves que não estão na tela, e elas voltavam do mesmo jeito.
function protegidoDeSobrescrita(id) {
  return temGravacaoPendente(id) || modeloAbertoProtegido(id) || _mesclagensPendentes.has(id);
}

// Sobe de novo o que ficou para trás quando a rede voltar. Sem isto a chave ficaria
// protegida para sempre depois de uma falha, e este aparelho pararia de receber o que os
// outros gravassem nela.
let _reenviando = false;
async function reenviarPendentes() {
  if (_reenviando || (!_gravacoesPendentes.size && !_mesclagensPendentes.size)) return;
  _reenviando = true;
  try {
    for (const [key, item] of [..._gravacoesPendentes]) {
      if (item.emVoo) continue; // já tem uma tentativa correndo
      // Gravação que ficou horas na fila não pode subir como está: o Vestido Amplo teve um
      // "Mandar tudo p/ produção" das 22:27 de 14/09 reenviado às 10:37 do dia seguinte, com
      // o modelo INTEIRO daquela hora, por cima de tudo que mudou de madrugada. Se a nuvem
      // já tem algo mais novo que este pacote, o pacote é descartado (e avisado), nunca
      // gravado por cima. Sem conseguir ler, fica para o próximo ciclo.
      const nuvem = await carregarNuvem(key);
      if (nuvem === undefined) continue;
      const feitoEm = (item.dados && item.dados.updated_at) || '';
      const nuvemEm = (nuvem && nuvem.updated_at) || '';
      if (feitoEm && nuvemEm && nuvemEm > feitoEm) {
        _gravacoesPendentes.delete(key);
        _gravacoesDescartadas.push({ key, feitoEm, nuvemEm, dados: item.dados });
        console.warn('[nuvem] gravação pendente descartada: outro aparelho gravou depois', key, feitoEm, '<', nuvemEm);
        showCloudError('Uma alteração de ' + new Date(feitoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' não subiu: outro aparelho gravou depois. Confira o modelo.');
        continue;
      }
      await salvarNuvemREST(key, item.dados);
    }
    // Mesclagens que esperavam a nuvem responder: tenta de novo (some da fila se conseguir)
    for (const [key, m] of [..._mesclagensPendentes]) {
      await subirModeloMesclado(key, m.dom, m.tocado, m.desde || 1).catch(() => {}); // sem `desde` = veio de antes da validade: vencida
    }
  } finally { _reenviando = false; }
}

// ─── GRAVAR UM MODELO A PARTIR DA NUVEM ──────────────────────────────────────
// Os botões que mexem em um modelo sem passar pela tela (mandar para o corte, para a
// produção, para o estoque, 2ª leva, transferir tamanho) liam o localStorage, mudavam um
// campo e devolviam o objeto INTEIRO para a nuvem. Com o local desatualizado, isso gravava
// a versão velha de tudo por cima do que os outros aparelhos tinham feito (o mesmo aviso
// que já estava em baixarEstoqueDoPedido desde 11/08). Agora: lê a nuvem, aplica a
// mudança, grava. Sem leitura, sem gravação: `mutar` devolvendo false também não grava.
async function gravarModeloNaNuvem(key, mutar, opts = {}) {
  // Duas voltas: se a trava recusar (outro aparelho gravou entre a leitura e a gravação),
  // lê de novo e aplica a mesma mudança em cima do que chegou.
  for (let volta = 0; volta < 2; volta++) {
    const nuvem = await carregarNuvemComRetry(key);
    if (nuvem === undefined) {
      if (!opts.silencioso) alert('Não deu para ler a nuvem agora, então nada foi gravado (gravar às cegas era o que apagava o trabalho dos outros aparelhos). Tente de novo em instantes.');
      return null;
    }
    const saved = nuvem || loadLocal('vc:' + key) || {};
    if (mutar(saved) === false) return null;
    saved.updated_at = new Date().toISOString();
    declararLeitura(saved, nuvem);
    saveLocal('vc:' + key, saved);
    _ultimoSaveTs = Date.now();
    const r = await salvarNuvem(key, saved, { vaiRefazer: volta === 0 && !!nuvem });
    if (r === 'recusada' && volta === 0 && nuvem) continue;
    return r === 'recusada' ? null : saved;
  }
  return null;
}

// Salva estado atual no localStorage IMEDIATAMENTE (sem esperar o debounce)
// Garante que refresh de página não perde edições em andamento
// O "Atualizado em ..." dos cards de estoque e produção.
//
// Mora fora do desenho das tabelas de propósito: salvar NÃO pode redesenhar a tabela
// (apagaria o que está sendo digitado), mas o carimbo precisa acompanhar mesmo assim.
// Sem isso ele ficava parado na hora em que a tela foi aberta — a dona contou a arara do
// Cropped Canelado em 09/09/2026, os números subiram para a nuvem e o cabeçalho continuou
// dizendo 13:33, dando a entender que nada tinha sido gravado.
function renderCarimbosAtualizacao(d) {
  if (!d) return;
  const por = (id, valor, vazio) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (!valor) { el.textContent = vazio; return; }
    const dt = new Date(valor);
    const data = dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
    const hora = dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    el.textContent = `Atualizado em ${data} às ${hora}`;
  };
  por('est-updated',   d.est_at,                 'Edite direto');
  por('prod-updated',  d.prod_at || d.updated_at, '');
  por('prod2-updated', d.prod2_at,               '');
}

function salvarLocalImediato() {
  if (modeloAtual === '__dashboard__') return;
  const tu = MODELOS[modeloAtual] && MODELOS[modeloAtual].tamanhoUnico;
  const est = {}, prod = {};
  document.querySelectorAll('#est-tbody tr').forEach(r => {
    if (tu) { est[r.dataset.cor] = [parseInt(r.querySelector('input')?.value) || 0, 0, 0, 0, 0]; }
    else     { est[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0); }
  });
  document.querySelectorAll('#prod-tbody tr').forEach(r => {
    if (tu) { prod[r.dataset.cor] = [parseInt(r.querySelector('input')?.value) || 0, 0, 0, 0, 0]; }
    else     { prod[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0); }
  });
  // 2ª leva: só coleta se a tabela está renderizada (leva ativa); senão preserva o que existe
  const prod2 = {};
  document.querySelectorAll('#prod2-tbody tr').forEach(r => {
    if (tu) { prod2[r.dataset.cor] = [parseInt(r.querySelector('input')?.value) || 0, 0, 0, 0, 0]; }
    else     { prod2[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0); }
  });
  // 3ª leva: mesma regra da 2ª
  const prod3 = {};
  document.querySelectorAll('#prod3-tbody tr').forEach(r => {
    if (tu) { prod3[r.dataset.cor] = [parseInt(r.querySelector('input')?.value) || 0, 0, 0, 0, 0]; }
    else     { prod3[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0); }
  });
  const existente = loadLocal('vc:' + modeloAtual) || {};
  const agora = new Date().toISOString();
  saveLocal('vc:' + modeloAtual, {
    ...existente,
    est, prod,
    ...(Object.keys(prod2).length ? { prod2 } : {}),
    ...(Object.keys(prod3).length ? { prod3 } : {}),
    est_at:     estEditado   ? agora : (existente.est_at   || null),
    prod_at:    prodEditado  ? agora : (existente.prod_at  || null),
    prod2_at:   prod2Editado ? agora : (existente.prod2_at || null),
    prod3_at:   prod3Editado ? agora : (existente.prod3_at || null),
    updated_at: agora,
  });
  _ultimoSaveTs = Date.now();
}

function mostrarBtnSalvar() {
  const btn = document.getElementById('btn-salvar');
  if (btn) btn.style.display = '';
}
function esconderBtnSalvar() {
  const btn = document.getElementById('btn-salvar');
  if (btn) btn.style.display = 'none';
}
function salvarManual() {
  clearTimeout(saveTimer);
  salvarModelo();
  esconderBtnSalvar();
}

// Estoque e produção passam a subir sozinhos (09/09/2026). Antes só o botão Salvar
// mandava para a nuvem: quem digitava e trocava de tela perdia a contagem, e o aviso
// "Salvo" das gravações automáticas fazia parecer que tinha ido. São 2s em vez dos 800ms
// das configurações porque contar arara é digitar vários campos seguidos — um save por
// tecla encheria o histórico de versaões pela metade. O botão continua aí para gravar já.
// ─── O QUE FOI TOCADO NESTE APARELHO ─────────────────────────────────────────
// POR QUE ISTO EXISTE: o salvamento mandava o modelo INTEIRO a partir da tela. Com dois
// aparelhos no mesmo modelo (a Manu no PC e no celular, a dona e o marido), a tela
// desatualizada de um gravava por cima da contagem, do status e do prazo que o outro
// tinha acabado de mudar. Em 09 e 10/09/2026 o Cropped Canelado voltou ao valor velho 10
// segundos depois de cada contagem, e o status do Macacão Amplo voltou de "Comprando
// tecido". Agora cada aparelho sobe só o que a pessoa tocou nele (ver mesclarModelo).
const _celulasTocadas = { est: new Set(), prod: new Set(), prod2: new Set(), prod3: new Set() };
function marcarCelulaTocada(grupo, inp) {
  const tr = (inp && inp.closest) ? inp.closest('tr') : null;
  if (!tr || !tr.dataset.cor) { _celulasTocadas[grupo].add('*'); return; } // sem célula: a grade toda
  const idx = Array.from(tr.querySelectorAll('input')).indexOf(inp);
  _celulasTocadas[grupo].add(tr.dataset.cor + '|' + (idx < 0 ? '*' : idx));
}
function limparTocados() { _celulasTocadas.est.clear(); _celulasTocadas.prod.clear(); _celulasTocadas.prod2.clear(); _celulasTocadas.prod3.clear(); }

function marcarEstEditado(inp)  { estEditado  = true; marcarCelulaTocada('est', inp); recalc(); salvarLocalImediato(); mostrarBtnSalvar(); autoSave(2000); }
function marcarProdEditado(inp) { prodEditado = true; marcarCelulaTocada('prod', inp); salvarLocalImediato(); renderResumoProducao(); mostrarBtnSalvar(); autoSave(2000); }
function marcarProd2Editado(inp){ prod2Editado = true; marcarCelulaTocada('prod2', inp); salvarLocalImediato(); renderResumoProducao(); mostrarBtnSalvar(); autoSave(2000); }
function marcarProd3Editado(inp){ prod3Editado = true; marcarCelulaTocada('prod3', inp); salvarLocalImediato(); renderResumoProducao(); mostrarBtnSalvar(); autoSave(2000); }
function marcarCfgEditado()  { cfgEditado  = true; mostrarBtnSalvar(); autoSave(); }

// Status da leva (dropdown "Em corte"/"Em costura"): grava NA HORA, sem a espera de 800ms do
// autoSave. Escolher etapa é um clique só — não há o que agrupar como acontece na digitação
// dos campos de texto — e durante essa espera o valor existia apenas no DOM: qualquer
// redesenho da tela o devolvia ao valor antigo e a leva "voltava para o corte". Salvando já,
// o carimbo status_at/status2_at sai pelo caminho normal de salvarModelo (é ele que separa
// uma rodada da outra no faturamento do corte e da costura).
function marcarStatusEditado() {
  // Só statusTocado: ligar cfgEditado aqui fazia a mesclagem subir a grade e a configuração
  // inteiras da tela junto com o status, por cima do que outro aparelho tinha gravado.
  statusTocado = true;
  clearTimeout(saveTimer);
  salvarModelo();
}

// Redesenho AUTOMÁTICO da tela do modelo (timer, realtime, baixa de envio): só pode acontecer
// com a tela ociosa. É uma função ÚNICA de propósito — a guarda já divergiu uma vez: o ciclo
// de 1 minuto ficou sem `prod2Editado`/`cfgEditado` e repintava no meio da edição, devolvendo
// o status escolhido ao valor antigo (01/09/2026). Quem redesenha sozinho chama ISTO. Render
// direto só para o que vem de um clique dela, onde redesenhar é o efeito esperado.
function renderModeloSeOcioso() {
  if (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado) return;
  if (!MODELOS[modeloAtual]) return;
  renderModelo(modeloAtual);
}

// Junta o que este aparelho tocou (`dom`, lido da tela) com o que a nuvem tem. Célula
// não tocada, status não escolhido e configuração não editada vêm da nuvem: é assim que
// a tela velha de um aparelho deixa de apagar o que o outro acabou de gravar.
function mesclarModelo(nuvem, dom, tocado) {
  if (!nuvem) return dom;
  const r = { ...nuvem };
  // A lista de cores só manda quando a pessoa MEXEU nas etiquetas de cor neste aparelho
  // (tocado.cores). Até 15/09/2026 bastava a lista da tela ser diferente da nuvem, com
  // qualquer campo de configuração editado, para a grade INTEIRA da tela subir por cima:
  // um aparelho com a tela velha, sem a cor que o outro tinha cadastrado, devolveu a leva
  // da Pantalona Viscolycra de 41 para 24 peças com o cortador já na mesa. Agora cor
  // removida some por linha e o resto da grade continua célula a célula.
  const coresDom    = Array.isArray(dom.cores) ? dom.cores : null;
  const coresMandam = !!tocado.cores && !!coresDom;
  // Linha de estoque/produção só sai junto com uma cor que ela TIROU: estava cadastrada (na
  // nuvem ou no catálogo, que vem em coresRemovidas) e não está mais nas etiquetas. Até
  // 09/11/2026 bastava a linha não estar nas etiquetas: na Calça Boho a linha "Preto", com
  // 1 peça no M e que nunca foi etiqueta, sumiu quando ela cadastrou "Preta".
  const kc = c => String(c || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const naTela = new Set((coresDom || []).map(kc));
  const cadastradas = new Set([...(nuvem.cores || []), ...(dom.coresRemovidas || [])].map(kc));
  const corSaiu = cor => cadastradas.has(kc(cor)) && !naTela.has(kc(cor));
  const grade = (campo, set) => {
    if (dom[campo] === undefined) return;
    // A tela manda na grade inteira só quando o botão preencheu tudo ('*').
    if (set.has('*')) { r[campo] = dom[campo]; return; }
    const out = {};
    Object.keys(nuvem[campo] || {}).forEach(cor => {
      if (coresMandam && corSaiu(cor)) return; // cor removida nas etiquetas
      out[cor] = [...nuvem[campo][cor]];
    });
    Object.keys(dom[campo] || {}).forEach(cor => {
      const d = dom[campo][cor] || [];
      const tocouCor = [...set].some(k => k.startsWith(cor + '|'));
      // cor que só a tela tem: entra se foi tocada ou se acabou de ser cadastrada
      if (!out[cor]) { if (tocouCor || (coresMandam && coresDom.includes(cor))) out[cor] = d; return; }
      const n = out[cor];
      const len = Math.max(n.length, d.length);
      out[cor] = Array.from({ length: len }, (_, i) =>
        (set.has(cor + '|' + i) || set.has(cor + '|*')) ? (d[i] || 0) : (n[i] || 0));
    });
    r[campo] = out;
  };
  grade('est', tocado.est);
  grade('prod', tocado.prod);
  grade('prod2', tocado.prod2);
  grade('prod3', tocado.prod3 || new Set());
  // `cores` e `leva2` ficam de fora de propósito: a lista de cores tem a regra acima, e a
  // 2ª leva é ligada/desligada por adicionarLeva2/removerLeva2, direto na nuvem.
  const cfgCampos = ['nome', 'tecido', 'consumo', 'componentes', 'obs', 'preco', 'prazo', 'prazo2', 'prazo3'];
  const stCampos  = ['status', 'status_at', 'status2', 'status2_at', 'status3', 'status3_at'];
  if (tocado.cfg) cfgCampos.forEach(c => { if (c in dom) r[c] = dom[c]; });
  if (coresMandam) {
    r.cores = coresDom;
    if (Array.isArray(dom.coresRemovidas)) r.coresRemovidas = dom.coresRemovidas;
  }
  // Etapa só sobe quando a pessoa ESCOLHEU no dropdown. Com qualquer edição de configuração
  // subindo o status junto, a tela velha devolvia "Em corte" da véspera por cima do de hoje.
  if (tocado.status) stCampos.forEach(c => { if (c in dom) r[c] = dom[c]; });
  if (tocado.est.size)   r.est_at   = dom.est_at;
  if (tocado.prod.size)  r.prod_at  = dom.prod_at;
  if (tocado.prod2.size) r.prod2_at = dom.prod2_at;
  if (tocado.prod3 && tocado.prod3.size) r.prod3_at = dom.prod3_at;
  r.updated_at = dom.updated_at || new Date().toISOString();
  return r;
}

// Leitura com nova tentativa: a leitura não tinha retry e a gravação tinha três (mais a
// fila de pendentes). Num celular acordando, a leitura falhava e a gravação passava.
async function carregarNuvemComRetry(key, tentativas = 3) {
  for (let i = 0; i < tentativas; i++) {
    const r = await carregarNuvem(key);
    if (r !== undefined) return r;
    await new Promise(res => setTimeout(res, 400 * (i + 1)));
  }
  return undefined;
}

// Sobe o modelo mesclado com a nuvem. SEM LEITURA NÃO HÁ GRAVAÇÃO (15/09/2026): até aqui,
// quando a leitura falhava, a tela inteira subia "para não perder a digitação". Só que a
// gravação tem retry e fila, e a leitura não tinha: num aparelho com a rede ruim a leitura
// falhava, a gravação passava e a tela VELHA inteira apagava o que os outros tinham feito.
// Foi assim que a Pantalona Viscolycra voltou de 41 para 24 peças com o cortador na mesa.
// Agora a digitação fica guardada (local + fila de mesclagem) e sobe mesclada quando a
// nuvem responder.
//
// VALIDADE DA FILA (30/09/2026): a mesclagem que esperava a nuvem não tinha prazo. Um aparelho
// que ficou dias com a tela aberta (celular dormindo) subiu em 29/09 a grade do Macacão Amplo
// de 28/09 e, uma hora depois, a de 23/09, por cima da leva certa: peça a mais num tamanho,
// faltando em outro, e as 3 peças aprovadas na compra sumiram. Agora a mesclagem da fila
// (`desde` = quando foi digitada) é descartada, com aviso, se passou da validade, ou se era
// a grade inteira (botão Recalcular) e a nuvem mudou depois dela.
const MESCLA_VALIDADE_MS = 10 * 60 * 1000;
function mesclagemVencida(desde, tocado, nuvem, agora = Date.now()) {
  if (!desde) return false; // gravação da hora, não da fila
  if (agora - desde > MESCLA_VALIDADE_MS) return true;
  const gradeInteira = ['est', 'prod', 'prod2', 'prod3'].some(c => tocado[c] && tocado[c].has('*'));
  const nuvemEm = Date.parse((nuvem && nuvem.updated_at) || '') || 0;
  return gradeInteira && nuvemEm > desde;
}
async function subirModeloMesclado(key, dom, tocado, desde) {
  const nuvem = await carregarNuvemComRetry(key);
  if (nuvem === undefined) {
    const ant = _mesclagensPendentes.get(key);
    _mesclagensPendentes.set(key, { dom, tocado: ant ? juntarTocados(ant.tocado, tocado) : tocado, desde: (ant && ant.desde) || desde || Date.now() });
    return dom;
  }
  _mesclagensPendentes.delete(key);
  if (nuvem && mesclagemVencida(desde, tocado, nuvem)) {
    const feitoEm = new Date(desde).toISOString();
    _gravacoesDescartadas.push({ key, feitoEm, nuvemEm: nuvem.updated_at, dados: dom });
    console.warn('[nuvem] mesclagem velha descartada', key, feitoEm, '<', nuvem.updated_at);
    showCloudError('Uma alteração de ' + new Date(desde).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' não subiu: ficou tempo demais sem conexão e a nuvem já mudou. Confira o modelo.');
    saveLocal('vc:' + key, nuvem);
    if (modeloAtual === key) renderModeloSeOcioso();
    return nuvem;
  }
  if (!nuvem) { await salvarNuvem(key, dom); return dom; } // linha não existe ainda: modelo novo
  let final = declararLeitura(mesclarModelo(nuvem, dom, tocado), nuvem);
  saveLocal('vc:' + key, final);
  // Recusa da trava = outro aparelho gravou entre a leitura e a gravação: mescla de novo o que
  // foi tocado aqui em cima da versão que chegou, uma vez.
  if (await salvarNuvem(key, final, { vaiRefazer: true }) === 'recusada') {
    const nova = await carregarNuvemComRetry(key);
    if (nova) {
      final = declararLeitura(mesclarModelo(nova, dom, tocado), nova);
      saveLocal('vc:' + key, final);
      await salvarNuvem(key, final);
    } else await trazerVersaoRecusada(key);
  }
  if (modeloAtual === key) renderModeloSeOcioso(); // a tela recebe o que veio da nuvem
  return final;
}

function salvarModelo() {
  const est = {}, prod = {};
  const tu = MODELOS[modeloAtual] && MODELOS[modeloAtual].tamanhoUnico;
  document.querySelectorAll('#est-tbody tr').forEach(r => {
    if (tu) {
      const v = parseInt(r.querySelector('input').value) || 0;
      est[r.dataset.cor] = [v, 0, 0, 0, 0];
    } else {
      est[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
    }
  });
  document.querySelectorAll('#prod-tbody tr').forEach(r => {
    if (tu) {
      const v = parseInt(r.querySelector('input').value) || 0;
      prod[r.dataset.cor] = [v, 0, 0, 0, 0];
    } else {
      prod[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
    }
  });
  // 2ª leva: coleta do DOM se renderizada; senão preserva o que já estava salvo
  const prod2 = {};
  document.querySelectorAll('#prod2-tbody tr').forEach(r => {
    if (tu) {
      const v = parseInt(r.querySelector('input').value) || 0;
      prod2[r.dataset.cor] = [v, 0, 0, 0, 0];
    } else {
      prod2[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
    }
  });
  // 3ª leva: mesma regra da 2ª
  const prod3 = {};
  document.querySelectorAll('#prod3-tbody tr').forEach(r => {
    if (tu) {
      const v = parseInt(r.querySelector('input').value) || 0;
      prod3[r.dataset.cor] = [v, 0, 0, 0, 0];
    } else {
      prod3[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
    }
  });
  const existente  = loadLocal('vc:' + modeloAtual) || {};
  // ── TRAVA DO STATUS ────────────────────────────────────────────────────────────────────
  // O status é o único campo desta tela que muda a ETAPA da leva, e o único que um redesenho
  // consegue reverter sozinho: vem de um <select>, que qualquer render repinta com o valor
  // salvo. Em 01/09/2026 foi assim que levas mandadas para a costura voltaram para o corte.
  // Por isso ele só é aceito do DOM quando ela ACABOU de mexer no dropdown (statusTocado) ou
  // quando o DOM já concorda com o que está salvo. Nos demais casos vale o salvo — inclusive
  // quando o <select> nem está na tela, onde antes virava string vazia e apagava a etapa.
  // Efeito: mesmo que um redesenho automático novo apareça sem as travas de edição, ele não
  // consegue mais mandar uma leva de volta para a etapa anterior.
  const statusDoDOM = (idSel, salvo) => {
    const sel = document.getElementById(idSel);
    const atual = salvo || '';
    if (!sel) return atual;
    return (statusTocado || sel.value === atual) ? sel.value : atual;
  };
  const statusVal  = statusDoDOM('prod-status',  existente.status);
  const statusVal2 = statusDoDOM('prod2-status', existente.status2);
  const prod2Final = Object.keys(prod2).length ? prod2 : (existente.prod2 || null);
  const statusVal3 = statusDoDOM('prod3-status', existente.status3);
  const prod3Final = Object.keys(prod3).length ? prod3 : (existente.prod3 || null);
  const data = {
    est, prod,
    // ── 2ª leva (salva sempre que existir, para não perder no rebuild do JSON) ──
    ...(existente.leva2 || prod2Final ? {
      leva2:      !!existente.leva2,
      ...(prod2Final ? { prod2: prod2Final } : {}),
      status2:    statusVal2,
      prazo2:     document.getElementById('prod2-prazo')?.value || '',
      prod2_at:   prod2Editado ? new Date().toISOString() : (existente.prod2_at || null),
      status2_at: ['Comprando tecido', 'Em corte', 'Em costura', 'Prova piloto'].includes(statusVal2)
        ? (existente.status2 === statusVal2 && existente.status2_at ? existente.status2_at : new Date().toISOString())
        : null,
    } : {}),
    // ── 3ª leva (07/12/2026), mesma regra da 2ª ──
    ...(existente.leva3 || prod3Final ? {
      leva3:      !!existente.leva3,
      ...(prod3Final ? { prod3: prod3Final } : {}),
      status3:    statusVal3,
      prazo3:     document.getElementById('prod3-prazo')?.value || '',
      prod3_at:   prod3Editado ? new Date().toISOString() : (existente.prod3_at || null),
      status3_at: ['Comprando tecido', 'Em corte', 'Em costura', 'Prova piloto'].includes(statusVal3)
        ? (existente.status3 === statusVal3 && existente.status3_at ? existente.status3_at : new Date().toISOString())
        : null,
    } : {}),
    // Campos que esta tela não edita: salvar não pode apagá-los do local (a nuvem já não
    // perdia, porque a mesclagem parte da linha da nuvem).
    ...(existente.aprov3 ? { aprov3: existente.aprov3 } : {}),
    ...(existente.entrega3 ? { entrega3: existente.entrega3, entrega3_ref: existente.entrega3_ref } : {}),
    preco:       parseFloat(document.getElementById('preco-m').value) || 0,
    status:      statusVal,
    prazo:       document.getElementById('prod-prazo').value,
    nome:        document.getElementById('cfg-nome').value,
    tecido:      document.getElementById('cfg-tecido').value,
    consumo:     parseFloat(document.getElementById('cfg-consumo').value) || 0,
    componentes: document.getElementById('cfg-componentes').value,
    obs:         document.getElementById('cfg-obs').value,
    cores:       getCoresTags(),
    // só recalcula quando ela mexeu nas etiquetas; senão fica o que estava salvo
    coresRemovidas: coresTocadas ? coresRemovidasDaTela(MODELOS[modeloAtual]) : (existente.coresRemovidas || []),
    est_at:     estEditado  ? new Date().toISOString() : (existente.est_at  || null),
    prod_at:     prodEditado ? new Date().toISOString() : (existente.prod_at || null),
    updated_at:  new Date().toISOString(),
    // Registra timestamp ao entrar em status monitorado. A lista tem que ser a MESMA de
    // confirmarStatus (linha ~3548): eram duas e 'Em costura' ficava sem carimbo quando a
    // troca vinha por aqui — o faturamento usa esse carimbo para separar uma rodada da
    // outra, e sem ele a segunda passagem da leva sumia.
    status_at: ['Comprando tecido', 'Em corte', 'Em costura', 'Prova piloto'].includes(statusVal)
      ? (existente.status === statusVal && existente.status_at ? existente.status_at : new Date().toISOString())
      : null,
  };
  // Retrato do que foi tocado ANTES de zerar: é o que mesclarModelo usa para decidir o que
  // vem da tela e o que vem da nuvem.
  const tocado = {
    est: new Set(_celulasTocadas.est), prod: new Set(_celulasTocadas.prod), prod2: new Set(_celulasTocadas.prod2),
    prod3: new Set(_celulasTocadas.prod3),
    cfg: cfgEditado, status: statusTocado, cores: coresTocadas,
  };
  limparTocados();
  estEditado  = false;
  coresTocadas = false;
  prodEditado = false;
  prod2Editado = false; prod3Editado = false;
  cfgEditado  = false;
  statusTocado = false; // a autorização vale para ESTE save, não para os próximos
  esconderBtnSalvar();
  saveLocal('vc:' + modeloAtual, data);
  _ultimoSaveTs = Date.now();   // inicia carência: protege o modelo aberto até a nuvem confirmar
  renderCarimbosAtualizacao(data); // o cabeçalho acompanha o save, sem redesenhar a tabela
  subirModeloMesclado(modeloAtual, data, tocado).catch(() => {});
  showSaved();
  buildSidebar(); // atualiza badge de status no menu lateral

  // Atualiza topbar imediatamente ao editar nas configurações
  if (data.nome)    document.getElementById('model-title').textContent = data.nome;
  if (data.tecido)  document.getElementById('model-sub').textContent =
    `TECIDO: ${data.tecido.toUpperCase()} • CONSUMO: ${data.consumo}M/PEÇA`;

  // Atualiza nome no menu lateral
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(el => {
    if (el.classList.contains('active')) el.textContent = data.nome || el.textContent;
  });
}

// Só as cores FIXAS são gravadas. Cor provisória (veio de um pedido, não cadastrada) fica
// de fora de propósito — ver renderCoresTags.
function getCoresTags() {
  return Array.from(document.querySelectorAll('#cores-tags .cor-tag[data-fixa="1"] span')).map(s => s.textContent);
}

// Cores do data.js que não estão mais entre as etiquetas fixas da tela = ela tirou com o ×.
// Gravadas em `coresRemovidas` para o data.js não devolver a cor (ver coresCatalogo).
function coresRemovidasDaTela(def) {
  const naTela = new Set(getCoresTags().map(chaveCor));
  return ((def && def.cores) || []).filter(c => !naTela.has(chaveCor(c)));
}

function buildSidebar() {
  const nav = document.getElementById('sidebar-nav');
  nav.innerHTML = '';

  // Perfil do corte: o menu tem CORTE e mais nada. Sem INÍCIO, sem modelos — ele não
  // chega perto de pedido, cliente, estoque nem financeiro.
  if (ehPerfilCorte()) {
    const item = document.createElement('div');
    item.className = 'nav-item nav-dashboard active';
    item.innerHTML = '<i class="ti ti-scissors"></i> CORTE';
    item.onclick = () => abrirCorte(item);
    nav.appendChild(item);

    const sair = document.createElement('div');
    sair.className = 'nav-item nav-dashboard';
    sair.innerHTML = '<i class="ti ti-logout"></i> SAIR';
    sair.onclick = appSair;
    nav.appendChild(sair);
    return;
  }

  // Mesma ideia para a costureira: o menu tem COSTURA e SAIR, e mais nada. O faturamento
  // dela mora DENTRO dessa aba (decisão da Bárbara, 15/08) — uma tela só para uma pessoa que
  // consulta em pé, no celular, sem menu para caçar.
  if (ehPerfilCostura()) {
    const item = document.createElement('div');
    item.className = 'nav-item nav-dashboard active';
    item.innerHTML = '<i class="ti ti-needle-thread"></i> COSTURA';
    item.onclick = () => abrirCostura(item);
    nav.appendChild(item);

    const sair = document.createElement('div');
    sair.className = 'nav-item nav-dashboard';
    sair.innerHTML = '<i class="ti ti-logout"></i> SAIR';
    sair.onclick = appSair;
    nav.appendChild(sair);
    return;
  }

  // Modelista: o menu tem MODELAGEM e SAIR. Ela cria o modelo, sobe croqui/.adsx/foto e
  // preenche medidas e consumo — e não chega perto de pedido, estoque nem financeiro.
  if (ehPerfilModelagem()) {
    const item = document.createElement('div');
    item.className = 'nav-item nav-dashboard active';
    item.innerHTML = '<i class="ti ti-ruler-measure"></i> MODELAGEM';
    item.onclick = () => abrirModelagem(item);
    nav.appendChild(item);

    const sair = document.createElement('div');
    sair.className = 'nav-item nav-dashboard';
    sair.innerHTML = '<i class="ti ti-logout"></i> SAIR';
    sair.onclick = appSair;
    nav.appendChild(sair);
    return;
  }

  // Botão Dashboard no topo
  const dashItem = document.createElement('div');
  dashItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__dashboard__' ? ' active' : '');
  dashItem.innerHTML = '<i class="ti ti-layout-dashboard"></i> INÍCIO';
  dashItem.onclick = () => {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    dashItem.classList.add('active');
    // Salva edições pendentes antes de ir ao dashboard. `MODELOS[modeloAtual]` é obrigatório
    // (mesma guarda de abrirCorte/abrirCostura): sem ela, uma flag esquecida numa tela que não
    // é modelo faria salvarModelo gravar dado de modelo em cima de vc:__corte__ / __financeiro__.
    if (MODELOS[modeloAtual] && (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado)) {
      clearTimeout(saveTimer);
      salvarModelo();
    }
    estEditado = false; prodEditado = false; prod2Editado = false; prod3Editado = false; cfgEditado = false;
    esconderBtnSalvar();
    modeloAtual = '__dashboard__';
    location.hash = ''; // limpa hash ao voltar ao início
    document.getElementById('model-sub').textContent = '';
    document.getElementById('tabs-modelo').style.display = 'none';
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    document.getElementById('panel-dashboard').classList.add('active');
    document.body.classList.remove('precos-mode');
    renderDashboard();
    closeSidebar();
  };
  nav.appendChild(dashItem);

  // ── CONFECÇÃO logo abaixo de INÍCIO: abre o CATÁLOGO de modelos (aba própria).
  // A lista de modelos saiu da lateral (pedido do Álvaro 03/08) — o menu fica só
  // com as áreas; os modelos vivem dentro da aba Confecção.
  const confItem = document.createElement('div');
  confItem.id = 'nav-confeccao';
  confItem.className = 'nav-item nav-dashboard' + ((modeloAtual === '__confeccao__' || MODELOS[modeloAtual]) ? ' active' : '');
  confItem.innerHTML = `<i class="ti ${confLiberada() ? 'ti-needle-thread' : 'ti-lock'}"></i> CONFECÇÃO`;
  confItem.onclick = () => abrirConfeccao(confItem);
  nav.appendChild(confItem);

  // Botão Financeiro (protegido por senha)
  const finItem = document.createElement('div');
  finItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__financeiro__' ? ' active' : '');
  finItem.innerHTML = '<i class="ti ti-report-money"></i> FINANCEIRO';
  finItem.onclick = () => abrirFinanceiro(finItem);
  nav.appendChild(finItem);

  // Botão Fluxo de Caixa (mesma senha do Financeiro)
  const flxItem = document.createElement('div');
  flxItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__fluxo__' ? ' active' : '');
  flxItem.innerHTML = '<i class="ti ti-cash-banknote"></i> FLUXO DE CAIXA';
  flxItem.onclick = () => abrirFluxo(flxItem);
  nav.appendChild(flxItem);

  // Botão Precificação (mesma senha do Financeiro)
  const prcItem = document.createElement('div');
  prcItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__precos__' ? ' active' : '');
  prcItem.innerHTML = '<i class="ti ti-tag"></i> PRECIFICAÇÃO';
  prcItem.onclick = () => abrirPrecos(prcItem);
  nav.appendChild(prcItem);

  // Botão Tráfego & Conversão (mesma senha do Financeiro)
  const trfItem = document.createElement('div');
  trfItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__trafego__' ? ' active' : '');
  trfItem.innerHTML = '<i class="ti ti-chart-line"></i> TRÁFEGO';
  trfItem.onclick = () => abrirTrafego(trfItem);
  nav.appendChild(trfItem);

  // Botão Notas fiscais: emissão automática pelo Bling (mesma senha do Financeiro)
  const nfeItem = document.createElement('div');
  nfeItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__notas__' ? ' active' : '');
  nfeItem.innerHTML = '<i class="ti ti-file-invoice"></i> NOTAS FISCAIS';
  nfeItem.onclick = () => abrirNotas(nfeItem);
  nav.appendChild(nfeItem);

  // Botão Atendimento — SAC/Troca/Devolução/Vendas (mesma senha do Financeiro)
  const atdItem = document.createElement('div');
  atdItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__atendimento__' ? ' active' : '');
  atdItem.id = 'nav-atendimento';
  atdItem.innerHTML = '<i class="ti ti-headset"></i> ATENDIMENTO';
  atdItem.onclick = () => abrirAtendimento(atdItem);
  nav.appendChild(atdItem);
  try { waAvisoMostrar(); } catch (e) {} // o menu é refeito várias vezes: põe de volta o número de clientes esperando

  // Botão Trocas — quadro por etapa da troca (19/10/2026, mesma senha do Atendimento)
  const trcItem = document.createElement('div');
  trcItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__trocas__' ? ' active' : '');
  trcItem.innerHTML = '<i class="ti ti-replace"></i> TROCAS E DEVOLUÇÕES';
  trcItem.onclick = () => abrirTrocas(trcItem);
  nav.appendChild(trcItem);

  // Botão Frete — consulta, cobrado x custo real, regras vigentes (mesma senha do Financeiro)
  const frtItem = document.createElement('div');
  frtItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__frete__' ? ' active' : '');
  frtItem.innerHTML = '<i class="ti ti-truck"></i> FRETE';
  frtItem.onclick = () => abrirFrete(frtItem);
  nav.appendChild(frtItem);

  // Botão Modelagem (arquivos Audaces, croquis, consumo e alterações por modelo)
  const mdlItem = document.createElement('div');
  mdlItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__modelagem__' ? ' active' : '');
  mdlItem.innerHTML = '<i class="ti ti-shirt"></i> MODELAGEM';
  mdlItem.onclick = () => abrirModelagem(mdlItem);
  nav.appendChild(mdlItem);

  // Botão Corte — a mesma tela que o cortador vê, para conferir o que está na mão dele
  const crtItem = document.createElement('div');
  crtItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__corte__' ? ' active' : '');
  crtItem.innerHTML = '<i class="ti ti-scissors"></i> CORTE';
  crtItem.onclick = () => abrirCorte(crtItem);
  nav.appendChild(crtItem);

  // Botão Costura — a mesma tela que a costureira vê
  const cstItem = document.createElement('div');
  cstItem.className = 'nav-item nav-dashboard' + (modeloAtual === '__costura__' ? ' active' : '');
  cstItem.innerHTML = '<i class="ti ti-needle-thread"></i> COSTURA';
  cstItem.onclick = () => abrirCostura(cstItem);
  nav.appendChild(cstItem);

  // Sair — limpa o perfil deste aparelho e volta a pedir senha
  const sairItem = document.createElement('div');
  sairItem.className = 'nav-item nav-dashboard';
  sairItem.innerHTML = '<i class="ti ti-logout"></i> SAIR';
  sairItem.onclick = appSair;
  nav.appendChild(sairItem);

}

// Rótulo de um modelo (nome + selos de etapa das duas levas) — usado pelos cards
// do catálogo da aba Confecção (antes era o item da lateral).
function modeloLabelHtml(key) {
      const def = MODELOS[key];
      if (!def) return '';
      const saved  = loadLocal('vc:' + key) || {};
      const status = saved.status || '';
      const item   = { innerHTML: '' }; // acumula o HTML no mesmo formato do antigo item da lateral
      const nome      = saved.nome || def.nome;
      const statusAt  = saved.status_at ? new Date(saved.status_at).getTime() : null;
      const horas     = statusAt ? Math.floor((Date.now() - statusAt) / 3600000) : 0;
      if (status === 'Comprando tecido') {
        const vencido = statusAt && horas >= 24;
        if (vencido) {
          item.innerHTML = `<span style="color:#f59e0b;font-weight:600">${nome}</span>&nbsp;<span style="font-size:9px;background:rgba(245,158,11,0.18);color:#f59e0b;border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">⚠ ${horas}h</span>`;
        } else {
          item.innerHTML = `<span style="color:var(--gold);font-weight:600">${nome}</span>&nbsp;<span style="font-size:9px;background:rgba(196,168,130,0.18);color:var(--gold);border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">TECIDO</span>`;
        }
      } else if (status === 'Prova piloto') {
        item.innerHTML = `<span style="color:#b45309;font-weight:600">${nome}</span>&nbsp;<span style="font-size:9px;background:rgba(180,83,9,0.12);color:#b45309;border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">PROVA PILOTO</span>`;
      } else if (status === 'Em corte') {
        const vencido = statusAt && horas >= 48;
        const urgente = statusAt && horas >= 60;
        const cor = urgente ? '#dc2626' : '#7C3AED';
        const bg  = urgente ? 'rgba(220,38,38,0.12)' : 'rgba(124,58,237,0.12)';
        const badge = vencido
          ? `<span style="font-size:9px;background:${bg};color:${cor};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">CORTE ✂</span>&nbsp;<span style="font-size:9px;background:rgba(220,38,38,0.12);color:#dc2626;border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">⚠ ${horas}h</span>`
          : `<span style="font-size:9px;background:${bg};color:${cor};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">CORTE ✂</span>`;
        item.innerHTML = `<span style="color:${cor};font-weight:600">${nome}</span>&nbsp;${badge}`;
      } else if (status === 'Em costura') {
        const vencido = statusAt && horas >= 48;
        const urgente = statusAt && horas >= 60;
        const cor = urgente ? '#dc2626' : '#0891b2';
        const bg  = urgente ? 'rgba(220,38,38,0.12)' : 'rgba(8,145,178,0.12)';
        const badge = vencido
          ? `<span style="font-size:9px;background:${bg};color:${cor};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">COSTURA 🧵</span>&nbsp;<span style="font-size:9px;background:rgba(220,38,38,0.12);color:#dc2626;border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">⚠ ${horas}h</span>`
          : `<span style="font-size:9px;background:${bg};color:${cor};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">COSTURA 🧵</span>`;
        item.innerHTML = `<span style="color:${cor};font-weight:600">${nome}</span>&nbsp;${badge}`;
      } else {
        item.innerHTML = nome;
      }
      // Badge da 2ª leva (status próprio, independente da leva principal)
      const status2 = saved.status2 || '';
      const BADGE2 = {
        'Comprando tecido': ['var(--gold)', 'rgba(196,168,130,0.18)', '2ª TECIDO'],
        'Em corte':         ['#7C3AED', 'rgba(124,58,237,0.12)', '2ª CORTE ✂'],
        'Em costura':       ['#0891b2', 'rgba(8,145,178,0.12)', '2ª COSTURA 🧵'],
      };
      if (BADGE2[status2]) {
        const [c2, bg2, lb2] = BADGE2[status2];
        item.innerHTML += `&nbsp;<span style="font-size:9px;background:${bg2};color:${c2};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">${lb2}</span>`;
      }
      // Badge da 3ª leva (07/12/2026): mesmas cores, com "3ª"
      const status3 = saved.status3 || '';
      if (BADGE2[status3]) {
        const [c3, bg3, lb3] = BADGE2[status3];
        item.innerHTML += `&nbsp;<span style="font-size:9px;background:${bg3};color:${c3};border-radius:3px;padding:1px 5px;letter-spacing:0.04em;vertical-align:middle">${lb3.replace('2ª', '3ª')}</span>`;
      }
      return item.innerHTML;
}

// Abre um modelo pelo NOME exibido — substitui o antigo "clique no item da lateral"
// usado pelas tabelas do dashboard (a lateral não lista mais os modelos).
function abrirModeloPorNome(nome) {
  const alvo = String(nome || '').trim();
  if (!alvo) return;
  for (const [key, def] of Object.entries(MODELOS)) {
    const n = String(((loadLocal('vc:' + key) || {}).nome || def.nome)).trim();
    if (n === alvo || alvo.startsWith(n)) { selectModel(null, key); return; }
  }
}

// ─── ABA FINANCEIRA ──────────────────────────────────────────────────────────
// A senha da dona não mora mais aqui: os cadeados destas abas chamam conferirSenha(),
// que pergunta ao /api/login. Só a da Modelagem continua sendo conferida no navegador
// (é uma senha à parte, sem secret correspondente no Cloudflare).
const MDL_HASH = 'a01b9981184c6b9627fb38968441bc17686288e37a8e81e8dec2b6c926b6dca7'; // senha da aba Modelagem (SHA-256)
const CUSTO_DEFS = [
  ['trafego', 'Tráfego (anúncios)', '#D85A30'],
  ['tecido', 'Tecido', '#1D9E75'],
  ['faccao', 'Corte & Costura (facção)', '#65a30d'],
  ['logistica', 'Logística / frete', '#0891b2'],
  ['salarios', 'Salários', '#7C3AED'],
  ['fixos', 'Fixos / serviços', '#C4A882'],
  ['plataformas', 'Plataformas a revisar', '#888780'],
  ['naoessencial', 'Não-essencial', '#b45309'],
  ['outros', 'Outros', '#6b7280'],
  ['retirada', 'Retirada de sócio', '#9a3412'],
];
const finBRL = v => 'R$ ' + (v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Subcategorias por mês (extraídas dos extratos Stone e Mercado Pago "(MP)"). Cada item: [descrição, valor].
const FIN_SUBS_DEFAULT = {
  '2026-05': {
    trafego: [['Meta Ads (Facebook)', 35273.49]],
    tecido: [['Costa Rica Malhas (tecido)', 10711.30], ['Costa Rica Malhas (MP)', 4474.33]],
    faccao: [['Maria Elizete (facção)', 12437.30], ['Anselmo Costa (facção)', 1771.10], ['Sanmaq (máquinas)', 794.95], ['Sancris Linhas e Fios', 372.06]],
    logistica: [['L4B Logística', 11268.86], ['São João Transportes', 546.45]],
    salarios: [['Marcelly', 2520.00], ['Emanuela', 2025.00]],
    fixos: [['Lithium Software', 1943.67], ['Shopify', 1384.47], ['Amil (plano de saúde)', 999.61], ['Trindade Gráfica', 832.50], ['Confseg (contabilidade)', 760.00], ['Letícia (advocacia)', 760.00], ['Angelo de Lemos', 500.00], ['LWSA (hospedagem)', 220.00], ['NIC.br (domínio)', 76.00], ['DARE SC (imposto)', 72.24], ['Microsoft', 51.00], ['RKZ Combustíveis', 47.47], ['Multidisplay', 40.00], ['Safe2Pay', 35.90], ['Ebanx', 35.00]],
    plataformas: [['PagueVeloz (MP)', 3663.24], ['Nu Pagamentos', 1792.63], ['Mercado Pago', 1069.15], ['Moda Mundial Pagamentos (MP)', 1040.36], ['PIX Marketplace', 963.77], ['Lithium Software (MP)', 383.11], ['Pagar.me', 246.98], ['Safe2Pay (MP)', 227.83], ['Nubank (MP)', 190.44], ['Shopee Pay (MP)', 136.73]],
    naoessencial: [['Alimentação/restaurantes (MP)', 1573.76], ['Compras online (MP)', 1253.86], ['Mercado/farmácia (MP)', 1186.02], ['SDB Alimentos', 643.81], ['Airbnb (MP)', 615.17], ['Decoração Bali Guarda (MP)', 468.00], ['Hiper Select (mercado)', 178.48], ['iFood', 134.62], ['Uber', 109.30], ['ELS Alimentos', 61.50], ['Travel Café', 52.00], ['Combustível/estacionamento (MP)', 49.96], ['Armazém Açores', 44.90], ['Inbox Alimentos', 37.97], ['Bionnutri', 20.00]],
    outros: [['Pix diversos (MP)', 2202.51], ['Alvaro Alves (MP)', 2000.00], ['Fernanda Hanemann (MP)', 1000.00], ['Eunice', 800.00], ['Aline Fernandes (MP)', 539.00], ['Eventos (MP)', 400.00], ['E A Manoel (MP)', 345.20], ['Paola Bandeira', 300.00], ['Leandro Macario (MP)', 256.30], ['Paola Bandeira (MP)', 200.00], ['Joana Bandeira (MP)', 200.00], ['Marcio Eduardo (MP)', 200.00], ['Aline Chaves (MP)', 136.10], ['Adriano Borges (MP)', 126.00], ['Amanda Madeira', 82.00], ['Andrea Alcirene', 72.00], ['Laurinara', 70.00], ['Ivan (MP)', 50.00], ['Luis Gustavo', 30.00], ['Schmitt dos Santos (MP)', 30.00], ['Ubaldino (MP)', 16.00], ['Transferência interna', 6.45]],
    retirada: [['Barbara', 2781.00]],
  },
  '2026-06': {
    trafego: [['Meta Ads (Facebook)', 39270.92]],
    tecido: [['Costa Rica Malhas (tecido) — estimado ~50% proporção maio, ajustar c/ extrato', 22771.27], ['Alvaro Alves (tecidos, parcelado no cartão)', 3982.46]],
    faccao: [['Maria Elizete+Anselmo+Sanmaq (facção) — estimado ~50% proporção maio, ajustar c/ extrato', 22497.93], ['Aviamentos/Etiquetas (Makro+YBR+RGB)', 3551.88], ['PIX Marketplace (embalagem/aviamentos)', 1298.71], ['Natalia Urbanetto (modelista)', 100.00]],
    logistica: [['L4B+São João Transportes', 10695.23], ['Correios - Sedex/PAC/logística reversa (Lithium Software)', 5353.29], ['Denise de Araujo Moreira', 150.00]],
    salarios: [['Marcelly (inclui atraso de maio, pago 01/06)', 5282.00], ['Emanuela', 2065.00]],
    fixos: [['Confseg (contabilidade)', 286.05], ['Obvio Brasil (Reclame Aqui)', 1573.50], ['LWSA (hospedagem)', 240.00], ['Adobe', 95.00], ['Wati.io', 55.36], ['Microsoft (PPRO)', 51.00], ['Multidisplay', 40.00], ['Eunice - limpeza', 900.00], ['Leticia (advocacia)', 450.00], ['Obra da empresa (Renato Chaves+Duarte Sul+Elias Bassani)', 788.00], ['Claude/Anthropic', 1394.65], ['Manus AI', 109.87], ['Google Brasil', 9.99]],
    plataformas: [['Mercado Pago Instituição', 578.93], ['Ebanx', 35.00], ['Shopify', 1817.26], ['SHPP Brasil', 262.20]],
    naoessencial: [['Uber', 148.50], ['INBOX Comércio Alimentos', 24.99], ['Mercado Livre', 858.92]],
    outros: [['DC Comercio Besen Ltda (não identificado)', 136.04], ['EBANX Ltda MP (não identificado)', 23.90], ['Andrea Alcirene Pires (não identificado)', 103.75], ['Christofer Venancio de Camargo (não identificado)', 25.00], ['Alexandre Francisco Bazzo (não identificado)', 100.00], ['Daniela Leivas Di Bari (não identificado)', 5.00], ['Transferências sem identificação (3x)', 295.56]],
    retirada: [['Barbara (Stone)', 3390.00], ['Barbara (MP)', 8443.72], ['Jose Claudio Barbosa - auto-escola', 250.00], ['JD Comercio Garden - floricultura', 646.95], ['RL Sorvetes', 98.80], ['SDB Comercio Alimentos - mercado', 874.95], ['Surf Bar - restaurante', 235.00], ['DP Gastronomia', 62.00], ['Savas Armazem', 32.50], ['Raia Drogasil', 84.46], ['iFood', 39.30], ['Celesc - energia', 1124.23]],
  },
};
const FIN_SUBS_VERSION = 4; // v3: fechamento completo de jun/2026 (Stone+MP linha a linha)
const finSubsSum = arr => (arr || []).reduce((s, i) => s + (parseFloat(i[1]) || 0), 0);

function finGetSubs(cfg, mes) {
  // Defaults novos (versão maior) têm precedência sobre subs salvos com versão antiga
  const salvo = cfg.subs && cfg.subs[mes];
  const ver = (cfg.subsV && cfg.subsV[mes]) || 0;
  const desatualizado = FIN_SUBS_DEFAULT[mes] && ver < FIN_SUBS_VERSION;
  const base = (salvo && !desatualizado) ? salvo : (FIN_SUBS_DEFAULT[mes] || salvo || {});
  const out = JSON.parse(JSON.stringify(base));
  if (out.producao) { out.faccao = (out.faccao || []).concat(out.producao); delete out.producao; }
  return out;
}

function finGetConfig() {
  return loadLocal('vc:financeiro') || { taxas: { credito: 4.8, pix: 0, dinheiro: 0 }, meses: {} };
}
function finDefaults(mes) {
  if (mes === '2026-05') return { trafego: 35273.49, tecido: 15185.63, faccao: 15375.41, logistica: 11815.31, salarios: 4545, fixos: 7757.86, plataformas: 9714.24, naoessencial: 6429.35, outros: 9061.56, retirada: 2781 };
  return { trafego: 0, tecido: 0, faccao: 0, logistica: 0, salarios: 0, fixos: 0, plataformas: 0, naoessencial: 0, outros: 0, retirada: 0 };
}

function abrirFinanceiro(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (modeloAtual !== '__dashboard__' && modeloAtual !== '__financeiro__' && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__financeiro__';
  location.hash = 'financeiro';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">FINANCEIRO</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-financeiro').classList.add('active');
  document.body.classList.remove('precos-mode');
  finPopularMeses();
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('fin-gate').style.display = ok ? 'none' : '';
  document.getElementById('fin-content').style.display = ok ? '' : 'none';
  if (ok) renderFinanceiro(); else setTimeout(() => document.getElementById('fin-senha')?.focus(), 60);
  closeSidebar();
}

async function finUnlock() {
  const v = document.getElementById('fin-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('fin-erro').textContent = '';
    document.getElementById('fin-senha').value = '';
    document.getElementById('fin-gate').style.display = 'none';
    document.getElementById('fin-content').style.display = '';
    renderFinanceiro();
  } else {
    document.getElementById('fin-erro').textContent = 'Senha incorreta';
  }
}
// ── Confecção (mesma senha do Financeiro) ────────────────────────────────────
// O catálogo de modelos abre estoque, produção e pedidos de cada peça, então passou a
// ter cadeado como as outras áreas. Entrando como dona ele já vem aberto (ABAS_DA_DONA);
// a tela abaixo só aparece se alguém trancar de propósito ou entrar por outro perfil.
function confLiberada() { return sessionStorage.getItem('conf-ok') === '1'; }

function abrirConfeccao(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  ((item) || document.getElementById('nav-confeccao'))?.classList.add('active');
  if (MODELOS[modeloAtual] && (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; prod2Editado = false; prod3Editado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__confeccao__';
  location.hash = 'confeccao';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">CONFECÇÃO</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-confeccao').classList.add('active');
  document.body.classList.remove('precos-mode');
  const ok = confLiberada();
  document.getElementById('conf-gate').style.display = ok ? 'none' : '';
  document.getElementById('conf-content').style.display = ok ? '' : 'none';
  if (ok) renderConfeccao(); else setTimeout(() => document.getElementById('conf-senha')?.focus(), 60);
  closeSidebar();
}

async function confUnlock() {
  const v = document.getElementById('conf-senha').value;
  if (await conferirSenha(v) !== 'dona') {
    document.getElementById('conf-erro').textContent = 'Senha incorreta';
    return;
  }
  sessionStorage.setItem('conf-ok', '1');
  document.getElementById('conf-senha').value = '';
  document.getElementById('conf-erro').textContent = '';
  buildSidebar(); // troca o cadeado pela agulha no item CONFECÇÃO
  document.getElementById('nav-confeccao')?.classList.add('active');
  document.getElementById('conf-gate').style.display = 'none';
  document.getElementById('conf-content').style.display = '';
  renderConfeccao();
}

// Catálogo de modelos dentro da aba Confecção (grupos de SIDEBAR_ESTRUTURA, com busca)
function renderConfeccao() {
  const el = document.getElementById('conf-catalogo');
  if (!el) return;
  const busca = (document.getElementById('conf-busca')?.value || '').trim().toLowerCase();
  const html = estruturaEfetiva().map(grupo => {
    const cards = grupo.modelos
      .filter(k => MODELOS[k])
      .filter(k => !busca || String(((loadLocal('vc:' + k) || {}).nome || MODELOS[k].nome)).toLowerCase().includes(busca))
      .map(k => `<div class="conf-card" onclick="selectModel(null,'${k}')">${modeloLabelHtml(k)}</div>`)
      .join('');
    // NOVA COLEÇÃO aparece mesmo vazia: é o destino do "Aprovar piloto" e ela quer ver o lugar
    if (!cards && !(grupo.titulo === PILOTO_GRUPO_APROVADO && !busca)) return '';
    return `<div class="card conf-grupo-card" style="margin-bottom:14px">
      <div class="conf-grupo-titulo">${grupo.titulo}</div>
      ${cards ? '' : '<div style="font-size:12px;color:var(--text-ter)">Nenhuma peça aprovada ainda. O botão "Aprovar piloto" traz a peça para cá.</div>'}
      <div class="conf-grid">${cards}</div>
    </div>`;
  }).join('');
  el.innerHTML = html || '<div style="color:var(--text-ter);font-size:13px;text-align:center;padding:24px">Nenhum modelo encontrado.</div>';
}

function finLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('fin-gate').style.display = '';
  document.getElementById('fin-content').style.display = 'none';
}

// ── Tráfego & Conversão (mesma senha do Financeiro) ──────────────────────────
function trafCarregarFrame() {
  const f = document.getElementById('traf-frame');
  if (f && !(f.getAttribute('src') || '').includes('trafego.html')) f.setAttribute('src', '/trafego.html?embed=1&v=2026062301');
}
function abrirTrafego(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__trafego__';
  location.hash = 'trafego';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">TRÁFEGO</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-trafego').classList.add('active');
  document.body.classList.remove('precos-mode');
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('traf-gate').style.display = ok ? 'none' : '';
  document.getElementById('traf-content').style.display = ok ? '' : 'none';
  if (ok) trafCarregarFrame(); else setTimeout(() => document.getElementById('traf-senha')?.focus(), 60);
  closeSidebar();
}
async function trafUnlock() {
  const v = document.getElementById('traf-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('traf-erro').textContent = '';
    document.getElementById('traf-senha').value = '';
    document.getElementById('traf-gate').style.display = 'none';
    document.getElementById('traf-content').style.display = '';
    trafCarregarFrame();
  } else {
    document.getElementById('traf-erro').textContent = 'Senha incorreta';
  }
}
function trafLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('traf-gate').style.display = '';
  document.getElementById('traf-content').style.display = 'none';
}

// ── Notas fiscais: resumo da emissão automática pelo Bling (mesma senha do Financeiro) ──
// A emissão roda sozinha no GitHub (9h e 14h, seg-sex); aqui só se vê o que saiu e o que
// ficou de fora. A página é a /notas.html, a mesma que abre fora do painel.
function notasCarregarFrame(recarregar) {
  const f = document.getElementById('nfe-frame');
  if (f && (recarregar || !(f.getAttribute('src') || '').includes('notas.html'))) f.setAttribute('src', '/notas.html?embed=1&t=' + Date.now());
}
function abrirNotas(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__fluxo__', '__atendimento__', '__trocas__', '__frete__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__notas__';
  location.hash = 'notas';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">NOTAS FISCAIS</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-notas').classList.add('active');
  document.body.classList.remove('precos-mode');
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('nfe-gate').style.display = ok ? 'none' : '';
  document.getElementById('nfe-content').style.display = ok ? '' : 'none';
  if (ok) notasCarregarFrame(true); else setTimeout(() => document.getElementById('nfe-senha')?.focus(), 60);
  closeSidebar();
}
async function notasUnlock() {
  const v = document.getElementById('nfe-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('nfe-erro').textContent = '';
    document.getElementById('nfe-senha').value = '';
    document.getElementById('nfe-gate').style.display = 'none';
    document.getElementById('nfe-content').style.display = '';
    notasCarregarFrame(true);
  } else {
    document.getElementById('nfe-erro').textContent = 'Senha incorreta';
  }
}
function notasLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('nfe-gate').style.display = '';
  document.getElementById('nfe-content').style.display = 'none';
}

// ── Trocas — aba própria com o quadro por etapa (19/10/2026, pedido da Bárbara) ──
// A etapa NÃO é arrastada: sai dos dados da própria troca (código da reversa, chegada,
// reenvio), então o quadro nunca diz uma coisa e a lista outra. Cada cartão mostra só o
// próximo passo. A lista completa e o formulário de sempre ficam embaixo.
const TRC_ETAPAS = [
  ['pedido',    'Pedido feito',      'pedir a reversa',             '#5b8def'],
  ['pagar',     'Reversa pra pagar', 'pagar no carrinho da Frenet', '#e0892b'],
  ['esperando', 'Esperando a peça',  'cliente posta com o código',  '#8a63d2'],
  ['chegou',    'Chegou',            'mandar a peça nova',          '#c99a3c'],
  ['enviada',   'Peça nova enviada', 'concluir',                    '#3aa76d'],
];
const TRC_CONCLUIDA_DIAS = 15; // concluída some do quadro depois disso (continua na lista)
function trcEtapa(t) {
  if (t.status === 'resolvido' || String(t.codigo_reenvio || '').trim()) return 'enviada';
  if (t.chegou_reversa || t.data_chegada_reversa) return 'chegou';
  if (revCodigoAtual('retorno', t)) return 'esperando';
  const st = revStatus('retorno', t);
  if (st.txt && !st.pode) return 'pagar'; // no carrinho ou na fila do robô
  return 'pedido';
}
function trcNoQuadro(t) {
  if (t.status !== 'resolvido') return true;
  const em = new Date(t.resolvido_em || t.atualizado_em || 0).getTime();
  return Date.now() - em < TRC_CONCLUIDA_DIAS * 86400000;
}
// Onde está a peça nova do pedido de troca (29/10/2026, Bárbara: "o status já deveria constar no
// card"). Mesma conta do Assistente (csSituacaoProducao): pronta, separada esperando a antiga, ou
// qual peça falta e em que etapa da produção. Some quando a troca já foi enviada.
function trcProducaoHtml(t) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const n = String(t.pedido_troca || '').replace(/\D/g, '');
  if (!n || t.status === 'resolvido' || t.pedido_troca_enviado || String(t.codigo_reenvio || '').trim()) return '';
  if (!window._pedidosPendentes && !window._prontosEnvio) return '<div class="trc-dica">o status da peça nova aparece quando os pedidos carregarem</div>';
  const linha = (cor, ico, txt) => `<div class="trc-pt" style="color:${cor}"><i class="ti ${ico}"></i> ${txt}</div>`;
  if ((window._aguardandoTroca || []).some(p => String(p.numero || '').replace(/\D/g, '') === n))
    return linha('#3aa76d', 'ti-package', 'peça nova separada, sai depois do conferido');
  let sp; try { sp = csSituacaoProducao(n); } catch (_) { return ''; }
  if (!sp || sp.aviso) return '';
  if (/pronto para envio/.test(sp.situacao || '')) return linha('#3aa76d', 'ti-truck', 'peça nova pronta, esperando a etiqueta');
  if (sp.faltas && sp.faltas.length)
    return sp.faltas.map(f => f.em_producao
      ? linha('#5a3e9e', 'ti-scissors', `${esc(f.peca)} em produção, ${esc(f.etapa_interna)}`)
      : linha('#dc2626', 'ti-alert-triangle', `${esc(f.peca)} não está na produção`)).join('');
  return '';
}
// 11/11/2026 (Bárbara: "1 card pra cada modelo não faz sentido"): as peças da mesma solicitação que
// estão na mesma etapa viram UM cartão. Os dados continuam por peça (robô, pedido de troca, rastreio);
// os botões do cartão valem para todas as peças dele (trcLote).
function trcGrupoChave(t) {
  if (t.portal_id) return t.portal_id;
  const n = String(t.pedido || '').replace(/\D/g, '');
  return n ? 'manual:' + n + ':' + String(t.cliente || '').trim().toLowerCase() : 'item:' + t.id;
}
function trcCartaoHtml(t0, etapa) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const ts = Array.isArray(t0) ? t0 : [t0], t = ts[0], ids = ts.map(x => x.id).join(','), varias = ts.length > 1;
  const unicos = f => [...new Set(ts.map(f).filter(Boolean))];
  const dias = Math.max(...ts.map(retDiasNaFila));
  const bucket = retBucket(dias);
  const fechada = t.status === 'resolvido';
  const selo = (!fechada && dias >= 2) ? `<span class="trc-dias" style="background:${bucket.bar}">${dias}d</span>` : '';
  const st = revStatus('retorno', t);
  const inp = (campo, ph) => `<input class="trc-inp" placeholder="${ph}" onchange="trcCampo('${ids}','${campo}',this.value)">`;
  const btn = (fn, ico, txt) => `<button class="trc-btn" onclick="${fn}"><i class="ti ${ico}"></i> ${txt}</button>`;
  let acao = '';
  if (etapa === 'pedido') {
    acao = (st.txt ? `<div class="trc-aviso" style="color:${st.cor || 'var(--text-ter)'}">${esc(st.txt)}</div>` : '')
      + (revNumeroPedido('retorno', t) ? btn(`trcLote('reversa','${ids}',this)`, 'ti-truck-return', 'pedir reversa') : '<div class="trc-aviso">sem número de pedido</div>')
      + inp('codigo_logistica_reversa', 'ou cole o código da reversa')
      + `<div class="trc-dica"><i class="ti ti-bell-off"></i> a cliente ainda não recebeu o código da devolução</div>`;
  } else if (etapa === 'pagar') {
    acao = `<div class="trc-aviso" style="color:${st.cor || 'var(--text-ter)'}">${esc(st.txt)}</div>`
      + `<a class="trc-link" href="https://painel.frenet.com.br/shoppingcart/index" target="_blank" rel="noopener"><i class="ti ti-external-link"></i> abrir carrinho da Frenet</a>`
      + `<div class="trc-dica">o robô paga sozinho com o saldo da Frenet e o código aparece aqui; se faltar saldo, a Bárbara recebe aviso</div>`
      + `<div class="trc-dica"><i class="ti ti-bell-off"></i> a cliente ainda não recebeu o código da devolução</div>`;
  } else if (etapa === 'esperando') {
    const rs = trcRastreio(t), venc = trcVencimento(t);
    acao = `<div class="trc-cod">reversa <b>${unicos(x => x.codigo_logistica_reversa).map(esc).join(', ')}</b></div>`
      + (rs && rs.postado ? `<div class="trc-aviso" style="color:#5a3e9e"><i class="ti ti-truck"></i> postada${rs.postado_visto_em ? ' (vista em ' + new Date(rs.postado_visto_em).toLocaleDateString('pt-BR') + ')' : ''}, a caminho${rs.ocorrencia ? ' · ' + esc(rs.ocorrencia) : ''}</div>` : '')
      + (venc ? `<div class="trc-aviso" style="color:${venc.cor}"><i class="ti ti-clock-exclamation"></i> ${esc(venc.txt)}</div>` : '')
      + trcAvisoHtml(t)
      + btn(`trcLote('chegou','${ids}',this)`, 'ti-package-import', varias ? 'chegou tudo' : 'chegou');
  } else if (etapa === 'chegou') {
    const quando = t.data_chegada_reversa ? t.data_chegada_reversa.split('-').reverse().join('/') : '';
    acao = t.chegada_por_rastreio
      ? `<div class="trc-aviso" style="color:#c99a3c"><i class="ti ti-package"></i> entregue pelos Correios em ${esc(quando)}, abra e confira</div>`
      : `<div class="trc-cod">chegou ${esc(quando)}</div>`;
    if (t.pedido_troca_id && !t.pedido_troca_manual && !t.conferido_em && !t.recusada_em) {
      acao += `<div class="trc-dica">abra o pacote: sem uso e com etiqueta?</div>`
        + btn(`trcLote('conferido','${ids}',this)`, 'ti-circle-check', 'conferido')
        + `<button class="trc-btn trc-btn-sec" onclick="trcLote('recusar','${ids}',this)"><i class="ti ti-circle-x"></i> recusar</button>`;
    } else if (t.recusada_em) {
      acao += `<div class="trc-aviso" style="color:#dc2626">peça recusada: a Marcelly fala com a cliente</div>`
        + `<button class="trc-btn trc-btn-sec" onclick="trcLote('desfazer','${ids}',this)"><i class="ti ti-arrow-back-up"></i> desfazer</button>`;
    } else {
      acao += (t.conferido_em ? `<div class="trc-dica">conferida, ${esc(t.pedido_troca || 'pedido de troca')} liberado para envio</div>` : '')
        + inp('codigo_reenvio', 'código do reenvio da peça nova');
    }
  } else {
    const reenvio = unicos(x => x.codigo_reenvio);
    acao = (reenvio.length ? `<div class="trc-cod">reenvio <b>${reenvio.map(esc).join(', ')}</b></div>` : '')
      + (fechada ? `<div class="trc-dica">concluída ${t.resolvido_em ? new Date(t.resolvido_em).toLocaleDateString('pt-BR') : ''}</div>` : btn(`trcLote('concluir','${ids}',this)`, 'ti-check', 'concluir'));
  }
  const vencCor = etapa === 'esperando' ? (trcVencimento(t) || {}).cor : null;
  return `<div class="trc-card${fechada ? ' trc-fechada' : ''}${vencCor ? ' trc-alerta' : ''}" style="border-left-color:${vencCor || bucket.bar}${vencCor ? ';background:' + (vencCor === '#dc2626' ? 'rgba(220,38,38,.07)' : 'rgba(224,137,43,.09)') : ''}">
    <div class="trc-topo"><b title="${esc(t.cliente)}">${esc(t.cliente) || '(sem nome)'}</b>${selo}<button class="trc-x" title="${varias ? 'excluir as ' + ts.length + ' peças desta troca' : 'excluir esta troca'}" onclick="trcLote('excluir','${ids}',this)">×</button></div>
    <div class="trc-ped">${esc(t.pedido || '')}${!varias && t.obs ? ` · troca por <b>${esc(t.obs)}</b>` : ''}${varias ? ` · <b>${ts.length} peças</b>` : ''}${t.portal_id ? ' · <span class="trc-tag">portal</span>' : ''}</div>
    ${varias
      ? `<div class="trc-prods">${ts.map(x => `<div class="trc-prod trc-prod-linha" title="${esc(x.produtos)}">${esc(x.produtos)}<button class="trc-x" title="tirar só esta peça" onclick="retDel('${x.id}')">×</button></div>`).join('')}</div>`
      : `<div class="trc-prod" title="${esc(t.produtos)}">${esc(t.produtos)}</div>`}
    ${unicos(x => x.pedido_troca && !x.pedido_troca_manual ? `<div class="trc-pt"><i class="ti ${x.conferido_em ? 'ti-lock-open' : 'ti-lock'}"></i> pedido de troca <b>${esc(x.pedido_troca)}</b> criado na Shopify, ${x.conferido_em ? 'liberado para envio' : 'travado até a peça antiga chegar'}${x.pedido_troca_envio ? ', ' + esc(x.pedido_troca_envio) : ''}</div>` : '').join('')}
    ${unicos(x => x.pedido_troca_manual ? `<div class="trc-pt" style="color:${x.pedido_troca_enviado ? '#3aa76d' : '#5a3e9e'}"><i class="ti ti-file-check"></i> pedido de troca <b>${esc(x.pedido_troca)}</b> ${x.pedido_troca_enviado ? 'enviado' : (x.pedido_troca_envio ? esc(x.pedido_troca_envio) : 'criado, ainda não enviado')}</div>` : '').join('')}
    ${unicos(x => trcProducaoHtml(x)).join('')}
    ${ts.some(x => x.portal_id && !x.pedido_troca && !x.erro_pedido_troca) ? `<div class="trc-pt" style="color:#dc2626"><i class="ti ti-alert-triangle"></i> pedido de troca ainda não criado na Shopify</div>` : ''}
    ${ts.some(x => !x.portal_id && x.pedido_troca_ausente && !x.pedido_troca) ? `<div class="trc-pt" style="color:#dc2626"><i class="ti ti-alert-triangle"></i> sem pedido de troca na Shopify: a Marcelly precisa criar</div>` : ''}
    ${ts.some(x => !x.pedido_troca && x.erro_pedido_troca) ? `<div class="trc-pt" style="color:#dc2626" title="${esc(t.erro_pedido_troca)}"><i class="ti ti-alert-triangle"></i> pedido de troca não foi criado ${btn(`trcLote('criar','${ts.filter(x => !x.pedido_troca && x.erro_pedido_troca).map(x => x.id).join(',')}',this)`, 'ti-plus', 'criar agora')}</div>` : ''}
    <div class="trc-acao">${acao}</div>
  </div>`;
}
function trcRender() {
  const board = document.getElementById('trc-board');
  if (!board) return;
  const itens = retGetConfig().itens.filter(trcNoQuadro).map(t => ({ t, etapa: trcEtapa(t), dias: retDiasNaFila(t) }));
  const cols = TRC_ETAPAS.map(([k, rotulo, passo, cor]) => {
    const da = itens.filter(x => x.etapa === k).sort((a, b) => (a.t.status === 'resolvido') - (b.t.status === 'resolvido') || b.dias - a.dias);
    const grupos = new Map();
    for (const x of da) {
      const g = trcGrupoChave(x.t) + '|' + (x.t.status === 'resolvido');
      if (!grupos.has(g)) grupos.set(g, []);
      grupos.get(g).push(x.t);
    }
    return `<div class="trc-col">
      <div class="trc-col-topo" style="border-top-color:${cor}"><span>${rotulo}</span><b>${grupos.size}</b></div>
      <div class="trc-col-passo">${passo}</div>
      ${[...grupos.values()].map(ts => trcCartaoHtml(ts, k)).join('') || '<div class="trc-vazio">nada aqui</div>'}
    </div>`;
  }).join('');
  board.innerHTML = cols;
  const abertas = itens.filter(x => x.t.status !== 'resolvido');
  // contagem por solicitação, igual aos cartões
  const nGrupos = lista => new Set(lista.map(x => trcGrupoChave(x.t))).size;
  const pagar = nGrupos(abertas.filter(x => x.etapa === 'pagar')), chegou = nGrupos(abertas.filter(x => x.etapa === 'chegou'));
  const el = document.getElementById('trc-resumo');
  if (el) el.textContent = `${nGrupos(abertas)} em aberto` + (pagar ? ` · ${pagar} reversa${pagar > 1 ? 's' : ''} pra pagar` : '') + (chegou ? ` · ${chegou} esperando a peça nova` : '');
}
function trcCampo(ids, campo, valor) {
  const v = String(valor || '').trim();
  if (!v) return;
  String(ids).split(',').filter(Boolean).forEach(id => retEdit(id, campo, v));
  atdSyncViews();
}
// Botões do cartão agrupado: a mesma ação em todas as peças, uma confirmação só
async function trcLote(acao, ids, btn) {
  const lista = String(ids || '').split(',').filter(Boolean);
  if (!lista.length) return;
  if (acao === 'excluir' && !confirm(lista.length > 1 ? `Excluir as ${lista.length} peças desta troca?` : 'Excluir esse registro de troca?')) return;
  if (acao === 'recusar' && !confirm('Recusar a peça devolvida? O pedido de troca continua travado e o caso fica para a Marcelly falar com a cliente.')) return;
  if (btn && btn.tagName === 'BUTTON' && acao !== 'excluir') btn.disabled = true;
  const liberados = new Set(); // o pedido de troca é um só para as peças da solicitação: libera uma vez
  for (const id of lista) {
    const t = retGetConfig().itens.find(x => x.id === id);
    if (!t) continue;
    if (acao === 'reversa') await revPedir('retorno', id);
    else if (acao === 'chegou') trcChegou(id);
    else if (acao === 'concluir') retToggle(id);
    else if (acao === 'recusar') retEdit(id, 'recusada_em', new Date().toISOString());
    else if (acao === 'desfazer') retEdit(id, 'recusada_em', '');
    else if (acao === 'criar') await trcCriarPedido(id, btn);
    else if (acao === 'conferido') {
      if (t.pedido_troca_id && liberados.has(t.pedido_troca_id)) { retEdit(id, 'conferido_em', new Date().toISOString()); continue; }
      await trcConferido(id, btn);
      if (t.pedido_troca_id && retGetConfig().itens.find(x => x.id === id)?.conferido_em) liberados.add(t.pedido_troca_id);
    } else if (acao === 'excluir') retDel(id, true);
  }
  atdSyncViews();
}
function trcPedirReversa(id) { revPedir('retorno', id); }
// WhatsApp com o código (20/10/2026): o robô pede ao /api/troca-aviso depois de gerar o código.
// Fora das 24 h do WhatsApp (sem o modelo aprovado) a mensagem fica aqui para a Marcelly mandar.
function trcAvisoInfo(t, lista = 'retorno') {
  const r = ((loadLocal('vc:reversas-resultado') || {}).itens || {})[lista + ':' + t.id];
  return r && r.codigo ? r : null;
}
function trcAvisoHtml(t, lista = 'retorno') {
  const r = trcAvisoInfo(t, lista);
  if (!r) return '';
  // etiqueta comum (11/11/2026): o robô não manda, a equipe baixa o PDF e manda no chat da cliente
  if (r.comum) return `<div class="trc-dica"><i class="ti ti-file-type-pdf"></i> etiqueta comum: o PDF vai pela equipe no chat da cliente</div>`;
  if (r.whatsapp_em) return `<div class="trc-dica"><i class="ti ti-brand-whatsapp"></i> código enviado no WhatsApp em ${new Date(r.whatsapp_em).toLocaleDateString('pt-BR')}</div>`;
  const fora = r.whatsapp_motivo === 'fora_da_janela';
  if (r.whatsapp_texto) return `<div class="trc-aviso" style="color:#b45309"><i class="ti ti-brand-whatsapp"></i> ${!fora ? 'o WhatsApp com o código não saiu'
      : r.conversa_aberta_em ? `a cliente ainda não recebeu o código: está fora das 24 h do WhatsApp, mandamos em ${new Date(r.conversa_aberta_em).toLocaleDateString('pt-BR')} uma mensagem pra ela responder e o código vai sozinho quando ela responder`
      : 'a cliente ainda não recebeu o código: está fora das 24 h do WhatsApp, a mensagem pra ela responder sai na próxima tentativa'}</div>`
    + `<button class="trc-btn trc-btn-sec" onclick="trcCopiarAviso('${t.id}', this, '${lista}')"><i class="ti ti-copy"></i> copiar mensagem</button>`;
  return `<div class="trc-dica"><i class="ti ti-brand-whatsapp"></i> WhatsApp com o código sai entre 8h e 21h</div>`;
}
async function trcCopiarAviso(id, btn, lista = 'retorno') {
  const t = (lista === 'estorno' ? estGetConfig() : retGetConfig()).itens.find(x => x.id === id); const r = t && trcAvisoInfo(t, lista);
  if (!r || !r.whatsapp_texto) return;
  try { await navigator.clipboard.writeText(r.whatsapp_texto); if (btn) btn.innerHTML = '<i class="ti ti-check"></i> copiada'; }
  catch (e) { prompt('Copie a mensagem:', r.whatsapp_texto); }
}
// "conferido": solta o pedido de troca na Shopify (sai da espera e perde a tag troca-aguardando)
async function trcConferido(id, btn) {
  const t = retGetConfig().itens.find(x => x.id === id); if (!t || !t.pedido_troca_id) return;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> liberando...'; }
  try {
    const r = await fetch('/api/troca-pedido', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'liberar', order_id: t.pedido_troca_id }) });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.erro || 'HTTP ' + r.status);
    const cfg = retGetConfig(); const x = cfg.itens.find(i => i.id === id);
    if (x) { carimbarItem(x); x.conferido_em = new Date().toISOString(); retSalvar(cfg); }
    atdSyncViews();
    try { carregarPedidosShopify(); } catch (e) {} // o card PRONTOS PARA ENVIO já mostra o pedido
  } catch (e) { alert('Não consegui liberar o pedido de troca: ' + e.message); atdSyncViews(); }
}
function trcRecusar(id) {
  if (!confirm('Recusar a peça devolvida? O pedido de troca continua travado e o caso fica para a Marcelly falar com a cliente.')) return;
  retEdit(id, 'recusada_em', new Date().toISOString()); atdSyncViews();
}
function trcDesfazerRecusa(id) { retEdit(id, 'recusada_em', ''); atdSyncViews(); }
async function trcCriarPedido(id, btn) {
  const t = retGetConfig().itens.find(x => x.id === id); if (!t || !t.portal_id) return;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> criando...'; }
  try {
    const r = await fetch('/api/troca-pedido', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'criar', doc_id: t.portal_id }) });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.erro || 'HTTP ' + r.status);
    const cfg = retGetConfig(); const x = cfg.itens.find(i => i.id === id);
    if (x) { carimbarItem(x); x.pedido_troca = j.pedido_troca.name; x.pedido_troca_id = j.pedido_troca.id; x.erro_pedido_troca = ''; retSalvar(cfg); }
    atdSyncViews();
  } catch (e) { alert('Não consegui criar o pedido de troca: ' + e.message); atdSyncViews(); }
}
function trcChegou(id) {
  const hoje = new Date();
  const iso = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
  retDataReversa(id, iso);
}
// Troca lançada à mão: confere na Shopify se a Marcelly já criou o pedido de troca (rascunho de
// R$ 0 ou com "troca" na nota, da mesma cliente, depois do pedido original). Pedido de troca já
// enviado põe o rastreio no reenvio e FECHA a troca (regra dela: fecha quando a peça nova é
// despachada). Sem pedido, o cartão avisa em vermelho.
async function trcConferirShopify() {
  const cfg = retGetConfig();
  const abertos = cfg.itens.filter(t => t.status !== 'resolvido');
  // Lançada à mão e ainda sem pedido de troca achado: procura o rascunho que a Marcelly criou
  const semPedido = abertos.filter(t => !t.portal_id && !t.pedido_troca && String(t.pedido || '').replace(/\D/g, ''));
  // Com pedido de troca (do portal ou já achado): em que pé está o envio da peça nova (20/10/2026)
  const comPedido = abertos.filter(t => t.pedido_troca);
  if (!semPedido.length && !comPedido.length) return 0;
  const achados = {}, envio = {};
  for (let i = 0; i < Math.max(semPedido.length, comPedido.length); i += 50) {
    const r = await fetch('/api/troca-busca', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pedidos: semPedido.slice(i, i + 50).map(t => t.pedido), troca_status: comPedido.slice(i, i + 50).map(t => t.pedido_troca) }) });
    const j = await r.json();
    if (!r.ok || j.erro) throw new Error(j.erro || 'HTTP ' + r.status);
    Object.assign(achados, j.pedidos || {});
    Object.assign(envio, j.troca_status || {});
  }
  const agora = new Date().toISOString();
  const fechar = (t, rastreios) => {
    if (!String(t.codigo_reenvio || '').trim() && rastreios && rastreios.length) t.codigo_reenvio = rastreios.join(', ');
    t.status = 'resolvido'; t.resolvido_em = agora; t.etapa = 'concluido';
  };
  const foto = t => JSON.stringify([t.pedido_troca, t.pedido_troca_enviado, t.pedido_troca_ausente, t.pedido_troca_envio, t.codigo_reenvio, t.status]);
  let n = 0;
  for (const t of semPedido) {
    const num = '#' + String(t.pedido).replace(/\D/g, '');
    if (!(num in achados)) continue;
    const pt = achados[num], antes = foto(t);
    if (pt) {
      Object.assign(t, { pedido_troca: pt.name, pedido_troca_id: pt.id, pedido_troca_manual: true, pedido_troca_enviado: !!pt.enviado, pedido_troca_ausente: false });
      if (pt.enviado) fechar(t, pt.rastreio ? [pt.rastreio] : []);
    } else {
      t.pedido_troca_ausente = true;
    }
    if (foto(t) !== antes) { carimbarItem(t); n++; }
  }
  for (const t of comPedido) {
    const st = envio[t.pedido_troca];
    if (!st) continue;
    const antes = foto(t);
    t.pedido_troca_enviado = !!st.enviado;
    t.pedido_troca_envio = st.pecas > 1 && !st.enviado && st.enviadas > 0 ? `${st.enviadas} de ${st.pecas} peças enviadas` : '';
    // Regra da Bárbara: só fecha quando TODAS as peças saírem
    if (st.enviado && !st.cancelado) fechar(t, st.rastreios);
    if (foto(t) !== antes) { carimbarItem(t); n++; }
  }
  if (n) { retSalvar(cfg); atdSyncViews(); }
  return n;
}
async function trcAtualizar() {
  trcRender(); retRender();
  const st = document.getElementById('trc-sync');
  if (st) st.textContent = 'buscando pedidos novos...';
  try { await retSincronizarShopify(); } catch (e) {}
  try { await estSincronizarShopify(); } catch (e) {}
  if (st) st.textContent = 'conferindo os pedidos de troca na Shopify...';
  try { await trcConferirShopify(); } catch (e) { console.warn('[trocas] conferência na Shopify falhou', e); }
  trcRender(); devRender(); cancRender();
  if (st) st.textContent = 'atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
// ── Quadro da Devolução (20/10/2026, pedido da Bárbara) ──────────────────────────
// Crédito na loja e dinheiro de volta, no mesmo molde do quadro da Troca: a etapa sai dos dados
// (código, chegada, vale, estorno). Na chegada: crédito gera o vale (botões de sempre), dinheiro
// fica "estorno pendente com a Bárbara" até ela apertar "estorno feito" (regra dela: o dinheiro
// é com ela, e o fechamento é pelo botão). Concluída some depois de 15 dias.
const DEV_ETAPAS = [
  ['pedido',    'Pedido feito',      'pedir a reversa',               '#5b8def'],
  ['pagar',     'Reversa pra pagar', 'pagar no carrinho da Frenet',   '#e0892b'],
  ['esperando', 'Esperando a peça',  'cliente posta com o código',    '#8a63d2'],
  // 29/10/2026 (Bárbara): crédito e dinheiro em colunas separadas, porque o que a equipe faz é diferente
  ['chegou_credito',  'Chegou, crédito',            'conferir e lançar o saldo', '#2f9e8f'],
  ['chegou_dinheiro', 'Chegou, dinheiro de volta',  'conferir e fazer o estorno', '#c99a3c'],
];
let _trcSecao = 'trocas';
function trcSecao(secao) {
  _trcSecao = ['dev', 'canc'].includes(secao) ? secao : 'trocas';
  for (const s of ['trocas', 'dev', 'canc']) {
    const el = document.getElementById('trc-sec-' + s);
    if (el) el.style.display = _trcSecao === s ? '' : 'none';
    document.getElementById('trc-pill-' + s)?.classList.toggle('active', _trcSecao === s);
  }
  const resumo = document.getElementById('trc-resumo'); // contagem das trocas, ao lado do título
  if (resumo) resumo.style.display = _trcSecao === 'trocas' ? '' : 'none';
  if (_trcSecao === 'dev') devRender(); else if (_trcSecao === 'canc') cancRender(); else trcRender();
}

// ── Cancelamentos (Bárbara, 25/11/2026: "temos que ter uma aba de cancelamentos em estornos") ──────
// Pedido que a cliente desistiu ANTES de sair (Renata #9832): não tem peça voltando, então não cabe no quadro
// de devoluções. Mora na mesma lista "estorno" com forma 'cancelamento' (mesma mesclagem e tombstones), e o
// quadro de devoluções ignora esses itens. Duas etapas: cancelar o pedido na Shopify e fazer o estorno.
const CANC_ETAPAS = [
  ['cancelar', 'Cancelar na Shopify', 'cancelar o pedido e tirar da expedição', '#b91c1c'],
  ['estornar', 'Fazer o estorno', 'devolver o valor na forma combinada', '#c99a3c'],
];
function cancEhCancelamento(t) { return !!t && t.forma === 'cancelamento'; }
function cancEtapa(t) { return estConcluida(t) ? 'feito' : t.cancelado_em ? 'estornar' : 'cancelar'; }
// "02/12" ou "02/12/2026" -> meio-dia BRT desse dia; vazio ou inválido -> null
function cancPrazoMs(txt, agora = Date.now()) {
  const m = String(txt || '').trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (!m) return null;
  let ano = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : new Date(agora).getFullYear();
  let ms = Date.parse(`${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T12:00:00-03:00`);
  if (!m[3] && ms < agora - 180 * 86400000) ms = Date.parse(`${ano + 1}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T12:00:00-03:00`);
  return Number.isFinite(ms) ? ms : null;
}
function cancCartaoHtml(t) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const etapa = cancEtapa(t), prazo = cancPrazoMs(t.prometido);
  const dias = prazo == null ? null : Math.ceil((prazo - Date.now()) / 86400000);
  const venceu = etapa !== 'feito' && dias != null && dias <= 1;
  const prazoTxt = t.prometido ? `estorno combinado até <b>${esc(t.prometido)}</b>${etapa !== 'feito' && dias != null ? (dias < 0 ? ' · <b style="color:#b91c1c">passou do prazo</b>' : dias <= 1 ? ' · <b style="color:#b91c1c">vence amanhã</b>' : ` · faltam ${dias} dias`) : ''}` : 'sem data combinada com a cliente';
  const btn = (fn, ico, txt) => `<button class="trc-btn" onclick="${fn}"><i class="ti ${ico}"></i> ${txt}</button>`;
  const acao = etapa === 'cancelar' ? btn(`cancMarcar('${t.id}','cancelado_em')`, 'ti-circle-x', 'cancelei na Shopify')
    : etapa === 'estornar' ? btn(`cancMarcar('${t.id}','estorno_feito_em')`, 'ti-cash', 'estorno feito')
    : `<div class="trc-aviso">estorno feito em ${esc(new Date(t.estorno_feito_em || t.etapa_em || Date.now()).toLocaleDateString('pt-BR'))}</div>`;
  return `<div class="trc-card${etapa === 'feito' ? ' trc-fechada' : ''}${venceu ? ' trc-alerta' : ''}" style="border-left-color:${venceu ? '#dc2626' : etapa === 'estornar' ? '#c99a3c' : '#b91c1c'}">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><b>${esc(t.cliente)}</b><span>${t.pedido ? '#' + esc(String(t.pedido).replace('#', '')) : ''}</span></div>
    <div style="font-size:12px;margin:4px 0">${reais(t.valor)}${t.pagamento ? ' · ' + esc(t.pagamento) : ''}</div>
    <div style="font-size:11.5px;color:var(--text-sec);margin-bottom:4px">${prazoTxt}</div>
    ${t.motivo ? `<div style="font-size:11.5px;color:var(--text-sec);margin-bottom:6px">${esc(t.motivo)}</div>` : ''}
    ${acao}
    ${etapa !== 'feito' ? `<button class="trc-btn trc-btn-sec" onclick="cancExcluir('${t.id}')"><i class="ti ti-trash"></i> excluir</button>` : ''}
  </div>`;
}
function cancRender() {
  const board = document.getElementById('canc-board');
  if (!board) return;
  const todos = estGetConfig().itens.filter(t => cancEhCancelamento(t) && !t.arquivada);
  const abertos = todos.filter(t => cancEtapa(t) !== 'feito');
  board.innerHTML = CANC_ETAPAS.map(([k, rotulo, passo, cor]) => {
    const da = abertos.filter(t => cancEtapa(t) === k).sort((a, b) => (cancPrazoMs(a.prometido) || Infinity) - (cancPrazoMs(b.prometido) || Infinity));
    return `<div class="trc-col">
      <div class="trc-col-topo" style="border-top-color:${cor}"><span>${rotulo}</span><b>${da.length}</b></div>
      <div class="trc-col-passo">${passo}</div>
      ${da.map(cancCartaoHtml).join('') || '<div class="trc-vazio">nada aqui</div>'}
    </div>`;
  }).join('');
  const feitos = todos.filter(t => cancEtapa(t) === 'feito').sort((a, b) => String(b.estorno_feito_em || '').localeCompare(String(a.estorno_feito_em || '')));
  const box = document.getElementById('canc-feitos');
  if (box) {
    box.style.display = feitos.length ? '' : 'none';
    box.innerHTML = `<summary>Estornados (${feitos.length})</summary><div class="trc-board" style="margin-top:8px">${feitos.slice(0, 30).map(cancCartaoHtml).join('')}</div>`;
  }
  const total = abertos.reduce((s, t) => s + (Number(t.valor) || 0), 0);
  const el = document.getElementById('canc-resumo');
  if (el) el.textContent = abertos.length ? `${abertos.length} em aberto · ${total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} para estornar` : 'nenhum cancelamento em aberto';
}
function cancAdd() {
  const v = id => (document.getElementById(id).value || '').trim();
  const pedido = v('canc-pedido').replace(/\D/g, ''), cliente = v('canc-cliente');
  if (!pedido || !cliente) { alert('Preencha ao menos o pedido e a cliente.'); return; }
  const valor = parseFloat(v('canc-valor').replace(',', '.')) || 0;
  const cfg = estGetConfig();
  const hoje = new Date().toLocaleDateString('pt-BR');
  cfg.itens.push(carimbarItem({ id: 'canc' + Date.now(), forma: 'cancelamento', pedido, cliente, valor, pagamento: v('canc-pagamento'),
    prometido: v('canc-prometido'), motivo: v('canc-motivo'), pecas: 'Cancelamento do pedido #' + pedido, data: hoje, criado_em: new Date().toISOString() }));
  estSalvar(cfg);
  ['canc-pedido', 'canc-cliente', 'canc-valor', 'canc-pagamento', 'canc-prometido', 'canc-motivo'].forEach(id => document.getElementById(id).value = '');
  cancRender();
}
function cancMarcar(id, campo) {
  const cfg = estGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  if (campo === 'estorno_feito_em' && !confirm(`Confirmar que o estorno de ${(Number(t.valor) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} para ${t.cliente} já foi feito?`)) return;
  const agora = new Date().toISOString();
  t[campo] = agora;
  if (campo === 'estorno_feito_em') { t.etapa = 'concluido'; t.etapa_em = agora; }
  carimbarItem(t);
  estSalvar(cfg);
  cancRender();
}
function cancExcluir(id) {
  if (!confirm('Excluir esse cancelamento da lista?')) return;
  estDel(id, true);
  cancRender();
}
function devEtapa(t) {
  if (estConcluida(t)) return 'concluida';
  if (t.chegou_em || t.data_chegada_reversa) return valeEhCredito(t) ? 'chegou_credito' : 'chegou_dinheiro';
  if (revCodigoAtual('estorno', t)) return 'esperando';
  const st = revStatus('estorno', t);
  if (st.txt && !st.pode) return 'pagar';
  return 'pedido';
}
// Arquivada = fechada na limpeza de 20/10/2026 (73 pedidos de devolução da Shopify de dez/2025 a ago/2026
// que ninguém fechou: estorno já feito, virou troca ou antiga sem registro). Sai do quadro e fica na lista de baixo.
// 29/10/2026 (Bárbara): concluída não ocupa coluna, fica atrás do botão "concluídas", junto das arquivadas
function devNoQuadro(t) {
  return !t.arquivada && !estConcluida(t) && t.forma !== 'cancelamento'; // cancelamento tem aba própria (25/11/2026)
}
// 11/11/2026: igual às trocas, as peças da mesma solicitação na mesma etapa viram um cartão só; no
// crédito, um saldo só com a soma (valeCredito) e um aviso só para a cliente.
function devGrupoChave(t, etapa) {
  return [trcGrupoChave(t), valeEhCredito(t) ? 'credito' : 'dinheiro', etapa, valeEhCredito(t) ? valeEtapa(t) : ''].join('|');
}
function devCartaoHtml(t0, etapa) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const ts = Array.isArray(t0) ? t0 : [t0], t = ts[0], ids = ts.map(x => x.id).join(','), varias = ts.length > 1;
  const unicos = f => [...new Set(ts.map(f).filter(Boolean))];
  const total = Math.round(ts.reduce((s, x) => s + (Number(x.valor) || 0), 0) * 100) / 100;
  const dias = Math.max(...ts.map(estDiasNaFila));
  const bucket = retBucket(dias);
  const fechada = estConcluida(t);
  const credito = valeEhCredito(t);
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const selo = (!fechada && dias >= 2) ? `<span class="trc-dias" style="background:${bucket.bar}">${dias}d</span>` : '';
  const st = revStatus('estorno', t);
  const btn = (fn, ico, txt) => `<button class="trc-btn" onclick="${fn}"><i class="ti ${ico}"></i> ${txt}</button>`;
  const inp = (ph) => `<input class="trc-inp" placeholder="${ph}" onchange="devCodigo('${ids}', this.value)">`;
  const pedido = revNumeroPedido('estorno', t);
  let acao = '';
  if (etapa === 'pedido') {
    acao = (st.txt ? `<div class="trc-aviso" style="color:${st.cor || 'var(--text-ter)'}">${esc(st.txt)}</div>` : '')
      + (pedido ? btn(`devPedirReversa('${ids}')`, 'ti-truck-return', 'pedir reversa') : '<div class="trc-aviso">sem número de pedido</div>')
      + inp('ou cole o código da reversa')
      + `<button class="trc-btn trc-btn-sec" onclick="valeChegou('${ids}')"><i class="ti ti-package-import"></i> ${varias ? 'chegou tudo' : 'chegou'}</button>`
      + `<div class="trc-dica"><i class="ti ti-bell-off"></i> a cliente ainda não recebeu o código da devolução</div>`;
  } else if (etapa === 'pagar') {
    acao = `<div class="trc-aviso" style="color:${st.cor || 'var(--text-ter)'}">${esc(st.txt)}</div>`
      + `<a class="trc-link" href="https://painel.frenet.com.br/shoppingcart/index" target="_blank" rel="noopener"><i class="ti ti-external-link"></i> abrir carrinho da Frenet</a>`
      + `<div class="trc-dica">o robô paga sozinho com o saldo da Frenet e o código aparece aqui; se faltar saldo, a Bárbara recebe aviso</div>`
      + `<div class="trc-dica"><i class="ti ti-bell-off"></i> a cliente ainda não recebeu o código da devolução</div>`;
  } else if (etapa === 'esperando') {
    const rs = trcRastreio(t, 'estorno'), venc = trcVencimento(t, Date.now(), 'estorno');
    acao = `<div class="trc-cod">reversa <b>${unicos(x => x.codigo_devolucao).map(esc).join(', ')}</b></div>`
      + (rs && rs.postado ? `<div class="trc-aviso" style="color:#5a3e9e"><i class="ti ti-truck"></i> postada, a caminho${rs.ocorrencia ? ' · ' + esc(rs.ocorrencia) : ''}</div>` : '')
      + (venc ? `<div class="trc-aviso" style="color:${venc.cor}"><i class="ti ti-clock-exclamation"></i> ${esc(venc.txt)}</div>` : '')
      + trcAvisoHtml(t, 'estorno')
      + btn(`valeChegou('${ids}')`, 'ti-package-import', varias ? 'chegou tudo' : 'chegou');
  } else if (etapa === 'chegou_credito' || etapa === 'chegou_dinheiro') {
    const quando = t.chegou_em ? new Date(t.chegou_em).toLocaleDateString('pt-BR') : '';
    acao = t.chegada_por_rastreio
      ? `<div class="trc-aviso" style="color:#c99a3c"><i class="ti ti-package"></i> entregue pelos Correios em ${esc(quando)}, abra e confira</div>`
      : `<div class="trc-cod">chegou ${esc(quando)}</div>`;
    if (credito) {
      acao += devCreditoInfoHtml(t) + `<div style="display:flex;gap:4px;flex-wrap:wrap">${valeAcaoHtml(t, ids, total)}</div>`;
    } else {
      acao += `<div class="trc-aviso" style="color:#b45309"><i class="ti ti-cash"></i> estorno de ${reais(total)} pendente com a Bárbara</div>`
        + btn(`devEstornoFeito('${ids}')`, 'ti-check', 'estorno feito');
    }
  } else {
    acao = credito
      ? `<div class="trc-dica">${t.credito_lancado_em ? 'crédito de ' + reais(t.credito_valor || t.valor) + ' na conta' + (t.credito_ate ? ', até ' + new Date(t.credito_ate).toLocaleDateString('pt-BR') : '') : t.vale_codigo ? 'vale ' + esc(t.vale_codigo) + ' enviado' : 'concluída'}${!t.credito_lancado_em && t.vale_enviado_em ? ' em ' + new Date(t.vale_enviado_em).toLocaleDateString('pt-BR') : ''}</div>` + devCreditoInfoHtml(t)
      : `<div class="trc-dica">estorno feito${t.estorno_feito_em ? ' em ' + new Date(t.estorno_feito_em).toLocaleDateString('pt-BR') : ''}</div>`;
  }
  const vencCor = etapa === 'esperando' ? (trcVencimento(t, Date.now(), 'estorno') || {}).cor : null;
  return `<div class="trc-card${fechada ? ' trc-fechada' : ''}" style="border-left-color:${vencCor || bucket.bar}${vencCor ? ';background:' + (vencCor === '#dc2626' ? 'rgba(220,38,38,.07)' : 'rgba(224,137,43,.09)') : ''}">
    <div class="trc-topo"><b title="${esc(t.cliente)}">${esc(t.cliente) || '(sem nome)'}</b>${selo}<button class="trc-x" title="${varias ? 'excluir as ' + ts.length + ' peças desta devolução' : 'excluir esta devolução'}" onclick="devExcluir('${ids}')">×</button></div>
    <div class="trc-ped">${esc(pedido)}${pedido ? ' · ' : ''}<span class="trc-tag" style="${credito ? '' : 'color:#b45309;background:rgba(224,137,43,.12)'}">${credito ? 'crédito' : 'dinheiro'}</span> · <b>${reais(total)}</b>${varias ? ` · <b>${ts.length} peças</b>` : ''}${t.portal_id ? ' · <span class="trc-tag">portal</span>' : ''}</div>
    ${varias
      ? `<div class="trc-prods">${ts.map(x => `<div class="trc-prod trc-prod-linha" title="${esc(x.pecas)}">${esc(x.pecas)} · ${reais(x.valor)}<button class="trc-x" title="tirar só esta peça" onclick="estDel('${x.id}')">×</button></div>`).join('')}</div>`
      : `<div class="trc-prod" title="${esc(t.pecas)}">${esc(t.pecas)}</div>`}
    ${unicos(x => x.motivo).map(m => `<div class="trc-dica" title="${esc(m)}">${esc(String(m).slice(0, 70))}</div>`).join('')}
    <div class="trc-acao">${acao}</div>
  </div>`;
}
// 11/11/2026 (Bárbara: "no card precisa ter se a cliente recebeu a notificação... se o crédito já foi
// usado"). E-mail: a Shopify manda quando o crédito é lançado (notify). WhatsApp: credito_whatsapp_em
// quando saiu pelo sistema, vale_enviado_em quando a equipe marcou "enviado". Uso: /api/credito-uso.
window._creditoUso = window._creditoUso || {};
let _creditoUsoEm = 0, _creditoUsoCarregando = false;
function devCreditoUsoTexto(t) {
  if (!t.credito_lancado_em) return '';
  const u = window._creditoUso[revNumeroPedido('estorno', t)];
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  if (u === undefined) return 'conferindo se ela já usou o crédito...';
  if (u === null) return 'não achei a conta de crédito dela na Shopify';
  if (u.usado > 0) return `já usou ${reais(u.usado)} do crédito${u.ultimo_uso ? ' (última compra em ' + new Date(u.ultimo_uso).toLocaleDateString('pt-BR') + ')' : ''}, sobra ${reais(u.saldo)}`;
  if (u.expirado > 0 && !(u.saldo > 0)) return `o crédito venceu sem uso (${reais(u.expirado)})`;
  return `ainda não usou o crédito, ${reais(u.saldo)} na conta`;
}
function devCreditoInfoHtml(t) {
  if (!t.credito_lancado_em) return '';
  const dia = v => new Date(v).toLocaleDateString('pt-BR');
  const zap = t.credito_whatsapp_em || (!t.credito_msg && t.vale_enviado_em);
  const usou = window._creditoUso[revNumeroPedido('estorno', t)];
  return `<div class="trc-dica"><i class="ti ti-mail"></i> e-mail da Shopify com o crédito em ${dia(t.credito_lancado_em)}</div>`
    + (zap ? `<div class="trc-dica"><i class="ti ti-brand-whatsapp"></i> aviso do crédito no WhatsApp em ${dia(zap)}${t.credito_whatsapp_em ? '' : ' (marcado pela equipe)'}</div>`
      : `<div class="trc-aviso" style="color:#b45309"><i class="ti ti-brand-whatsapp"></i> o aviso do crédito ainda não foi no WhatsApp</div>`)
    + `<div class="trc-dica" style="${usou && usou.usado > 0 ? 'color:#3aa76d;font-weight:600' : ''}"><i class="ti ti-wallet"></i> ${devCreditoUsoTexto(t)}</div>`;
}
async function devCarregarUso(forcar) {
  if (_creditoUsoCarregando || (!forcar && Date.now() - _creditoUsoEm < 5 * 60000)) return;
  const pedidos = [...new Set(estGetConfig().itens.filter(t => t.credito_lancado_em).map(t => revNumeroPedido('estorno', t)).filter(Boolean))];
  if (!pedidos.length) return;
  _creditoUsoCarregando = true; _creditoUsoEm = Date.now();
  try {
    for (let i = 0; i < pedidos.length; i += 50) {
      const r = await fetch('/api/credito-uso', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pedidos: pedidos.slice(i, i + 50) }) });
      const j = await r.json();
      if (r.ok && j.uso) Object.assign(window._creditoUso, j.uso);
    }
  } catch (e) {} finally { _creditoUsoCarregando = false; }
  if (_trcSecao === 'dev') devRender();
}
function devRender() {
  const board = document.getElementById('dev-board');
  if (!board) return;
  const itens = estGetConfig().itens.filter(devNoQuadro).map(t => ({ t, etapa: devEtapa(t), dias: estDiasNaFila(t) }));
  board.innerHTML = DEV_ETAPAS.map(([k, rotulo, passo, cor]) => {
    const da = itens.filter(x => x.etapa === k).sort((a, b) => estConcluida(a.t) - estConcluida(b.t) || b.dias - a.dias);
    const grupos = new Map();
    for (const x of da) { const g = devGrupoChave(x.t, k); if (!grupos.has(g)) grupos.set(g, []); grupos.get(g).push(x.t); }
    return `<div class="trc-col">
      <div class="trc-col-topo" style="border-top-color:${cor}"><span>${rotulo}</span><b>${grupos.size}</b></div>
      <div class="trc-col-passo">${passo}</div>
      ${[...grupos.values()].map(ts => devCartaoHtml(ts, k)).join('') || '<div class="trc-vazio">nada aqui</div>'}
    </div>`;
  }).join('');
  devRenderArquivadas();
  devCarregarUso();
  const abertas = itens.filter(x => !estConcluida(x.t));
  const pend = abertas.filter(x => x.etapa === 'chegou_dinheiro');
  const nGrupos = lista => new Set(lista.map(x => devGrupoChave(x.t, x.etapa))).size, nPend = nGrupos(pend);
  const el = document.getElementById('dev-resumo');
  if (el) el.textContent = `${nGrupos(abertas)} em aberto` + (nPend ? ` · ${nPend} estorno${nPend > 1 ? 's' : ''} pendente${nPend > 1 ? 's' : ''} com a Bárbara (${pend.reduce((s, x) => s + (Number(x.t.valor) || 0), 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })})` : '');
}
function devCodigo(ids, valor) {
  const v = String(valor || '').trim();
  if (!v) return;
  valeIds(ids).forEach(id => estEdit(id, 'codigo_devolucao', v));
  atdSyncViews();
}
async function devPedirReversa(ids) { for (const id of valeIds(ids)) await revPedir('estorno', id); }
function devExcluir(ids) {
  const lista = valeIds(ids);
  if (!confirm(lista.length > 1 ? `Excluir as ${lista.length} peças desta devolução?` : 'Excluir esse registro de devolução?')) return;
  lista.forEach(id => estDel(id, true));
}
function devRenderArquivadas() {
  const box = document.getElementById('dev-arquivadas');
  if (!box) return;
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const dataFim = t => new Date(t.credito_lancado_em || t.estorno_feito_em || t.vale_enviado_em || t.etapa_em || t.atualizado_em || 0).getTime();
  const arq = estGetConfig().itens.filter(t => t.arquivada || estConcluida(t)).sort((a, b) => dataFim(b) - dataFim(a));
  const aberto = box.open;
  const dia = v => v ? new Date(v).toLocaleDateString('pt-BR') : '';
  const como = t => t.motivo_fechamento || (t.credito_lancado_em ? `crédito lançado em ${dia(t.credito_lancado_em)}${t.credito_ate ? ', vale até ' + dia(t.credito_ate) : ''}`
    : t.estorno_feito_em ? `estorno feito em ${dia(t.estorno_feito_em)}` : t.vale_codigo ? `vale ${t.vale_codigo} enviado` : 'concluída');
  box.style.display = arq.length ? '' : 'none';
  box.innerHTML = `<summary><i class="ti ti-archive"></i> concluídas · ${arq.length}</summary>` + arq.map(t => `<div class="dev-arq-linha">
      <div><b>${esc(t.cliente) || '(sem nome)'}</b> · ${esc(revNumeroPedido('estorno', t))} · ${valeEhCredito(t) ? 'crédito' : 'dinheiro'} R$ ${(Number(t.credito_valor || t.valor) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
        <div class="trc-dica">${esc(como(t))}</div>${t.credito_lancado_em ? `<div class="trc-dica"><i class="ti ti-wallet"></i> ${esc(devCreditoUsoTexto(t))}</div>` : ''}</div>
      <button class="trc-btn trc-btn-sec" onclick="devReabrir('${t.id}')">reabrir</button>
    </div>`).join('');
  box.open = aberto;
}
function devReabrir(id) {
  if (!confirm('Reabrir esta devolução e voltar com ela para o quadro?')) return;
  valeAlterar(id, x => { delete x.arquivada; delete x.motivo_fechamento; delete x.status; delete x.etapa; delete x.estorno_feito_em; });
}
function devEstornoFeito(ids) {
  const ts = valeIds(ids).map(id => estGetConfig().itens.find(x => x.id === id)).filter(Boolean);
  const t = ts[0]; if (!t) return;
  const total = ts.reduce((s, x) => s + (Number(x.valor) || 0), 0);
  if (!confirm(`Confirma que o estorno de ${total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} para ${t.cliente || 'a cliente'} já foi feito?`)) return;
  for (const x0 of ts) valeAlterar(x0.id, x => { x.estorno_feito_em = new Date().toISOString(); x.etapa = 'concluido'; x.etapa_em = x.estorno_feito_em; });
}
function abrirTrocas(item, secao) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__fluxo__', '__atendimento__', '__trocas__', '__frete__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__trocas__';
  location.hash = 'trocas';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">TROCAS E DEVOLUÇÕES</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-trocas').classList.add('active');
  document.body.classList.add('precos-mode');
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('trc-gate').style.display = ok ? 'none' : '';
  document.getElementById('trc-content').style.display = ok ? '' : 'none';
  trcSecao(secao || _trcSecao);
  if (ok) trcAtualizar(); else setTimeout(() => document.getElementById('trc-senha')?.focus(), 60);
  closeSidebar();
}
function trcLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('trc-gate').style.display = '';
  document.getElementById('trc-content').style.display = 'none';
}
async function trcUnlock() {
  const v = document.getElementById('trc-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('trc-erro').textContent = '';
    document.getElementById('trc-senha').value = '';
    document.getElementById('trc-gate').style.display = 'none';
    document.getElementById('trc-content').style.display = '';
    trcAtualizar();
  } else {
    document.getElementById('trc-erro').textContent = 'Senha incorreta';
  }
}

// ── Atendimento — SAC / Troca / Devolução / Vendas (mesma senha do Financeiro) ──
// Pílula que abre ao entrar no ATENDIMENTO. Era o SAC; desde 19/10/2026 é a "Vi - atendimento"
// (caixa do WhatsApp oficial), a pedido da Bárbara.
const ATD_SUB_INICIAL = 'whats';
function abrirAtendimento(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__fluxo__', '__atendimento__', '__trocas__', '__frete__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__atendimento__';
  location.hash = 'atendimento';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">ATENDIMENTO</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-atendimento').classList.add('active');
  document.body.classList.add('precos-mode'); // esconde menu lateral p/ tela ampliada, igual Precificação
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('atd-gate').style.display = ok ? 'none' : '';
  document.getElementById('atd-content').style.display = ok ? '' : 'none';
  document.getElementById('topbar-atd').classList.toggle('trancado', !ok); // pílulas no topo só destravado
  if (ok) atdShowSub(ATD_SUB_INICIAL); else setTimeout(() => document.getElementById('atd-senha')?.focus(), 60);
  closeSidebar();
}
async function atdUnlock() {
  const v = document.getElementById('atd-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('atd-erro').textContent = '';
    document.getElementById('atd-senha').value = '';
    document.getElementById('atd-gate').style.display = 'none';
    document.getElementById('atd-content').style.display = '';
    document.getElementById('topbar-atd').classList.remove('trancado');
    atdShowSub(ATD_SUB_INICIAL);
  } else {
    document.getElementById('atd-erro').textContent = 'Senha incorreta';
  }
}
function atdLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('atd-gate').style.display = '';
  document.getElementById('atd-content').style.display = 'none';
  document.getElementById('topbar-atd').classList.add('trancado');
}

// ── Frete — consulta, cobrado x custo real e regras vigentes (mesma senha do Financeiro) ──
// Aba própria a pedido da Bárbara (19/09/2026): antes era uma pílula dentro do Atendimento.
function abrirFrete(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__fluxo__', '__atendimento__', '__trocas__', '__frete__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__frete__';
  location.hash = 'frete';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">FRETE</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-frete').classList.add('active');
  document.body.classList.remove('precos-mode');
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('frt-gate').style.display = ok ? 'none' : '';
  document.getElementById('frt-content').style.display = ok ? '' : 'none';
  if (ok) frtCarregarMes(); else setTimeout(() => document.getElementById('frt-senha')?.focus(), 60);
  closeSidebar();
}
async function frtUnlock() {
  const v = document.getElementById('frt-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('frt-erro').textContent = '';
    document.getElementById('frt-senha').value = '';
    document.getElementById('frt-gate').style.display = 'none';
    document.getElementById('frt-content').style.display = '';
    frtCarregarMes();
  } else {
    document.getElementById('frt-erro').textContent = 'Senha incorreta';
  }
}
function frtLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('frt-gate').style.display = '';
  document.getElementById('frt-content').style.display = 'none';
}

// Alterna entre as 4 sub-seções (pílulas) dentro do painel Atendimento
function atdShowSub(sub) {
  if (sub === 'retorno') { abrirTrocas(null); return; } // a troca mora na aba TROCAS desde 19/10/2026
  if (sub === 'estorno') { abrirTrocas(null, 'dev'); return; } // a devolução também, desde 20/10/2026
  ['vendas', 'casos', 'whats'].forEach(s => {
    const el = document.getElementById('atd-sub-' + s);
    if (el) el.style.display = (s === sub) ? '' : 'none';
    const pill = document.getElementById('atd-pill-' + s);
    if (pill) pill.classList.toggle('active', s === sub);
  });
  // Nas conversas o topo diz VI - ATENDIMENTO (pedido da Bárbara em 21/10/2026: o título saiu de dentro da lista)
  const titulo = document.querySelector('#model-title span');
  if (titulo && modeloAtual === '__atendimento__') titulo.textContent = sub === 'whats' ? 'VI - ATENDIMENTO' : 'ATENDIMENTO';
  if (sub === 'vendas') vndCarregar();
  else if (sub === 'casos') csAbrir();
  else if (sub === 'whats') {
    // Caixa do WhatsApp oficial (/whatsapp.html). Carrega uma vez só; depois ela se atualiza
    // sozinha, e para de buscar enquanto a pílula está escondida.
    const f = document.getElementById('whats-frame');
    if (f && !f.getAttribute('src')) f.setAttribute('src', WHATS_FRAME_SRC);
  }
}
const WHATS_FRAME_SRC = '/whatsapp.html?embed=1&v=2026111603';

// ── Aviso de cliente esperando a equipe (Vi - atendimento) ──────────────────
// Passo 1 da equipe sair da caixa do Wati (pedido da Bárbara em 21/10/2026): lá a mensagem nova só era vista
// por quem estivesse olhando. Conta as conversas em que a cliente escreveu por último e está esperando gente:
// a Vi está pausada (alguém da equipe assumiu e ela não responde mais) ou já passaram 3 min sem resposta (a Vi
// passou para humano ou falhou; ela costuma responder em menos de 1 min). Só as últimas 24 h, o tempo em que
// dá para responder sem template. O número vai no menu ATENDIMENTO, na pílula e no título da aba do navegador,
// e toca um som quando entra conversa na conta ou chega mensagem nova numa que já estava.
// Busca leve (só as "aguardando" das últimas 24 h): a cada 20 s com a aba à vista, a cada 60 s escondida.
// Despedida não espera resposta: na semana de 14 a 21/10, 22 das 23 conversas que a Vi deixou sem responder
// terminavam em ❤️, 👍 ou "obrigada", e contar essas faria a equipe ignorar o número.
const WA_AVISO_ESPERA_MS = 3 * 60e3;
const WA_AVISO_JANELA_MS = 24 * 3600e3;
const WA_SO_EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️\s!.]+$/u;
const WA_DESPEDIDA = /^(ok|okay|certo|blz|beleza|show|perfeito|combinado|t[áa] bom|top|amei|entendi|sim)\b[^?]{0,20}$|obrigad|agrade[cç]|valeu|\bobg\b/i;
const waAviso = { vistos: null, n: 0, ultimaBusca: 0, titulo: null, audio: null };
function waEhDespedida(c) {
  const t = String(c.ultimo_texto || '').trim();
  if (c.ultimo_tipo === 'reaction' || (t && WA_SO_EMOJI.test(t))) return true;
  return t.length <= 40 && !t.includes('?') && WA_DESPEDIDA.test(t);
}
function waPrecisaEquipe(c, agora) {
  if (!c || c.ultima_direcao !== 'entrada' || waEhDespedida(c)) return false;
  if (c.pausada_ate && Date.parse(c.pausada_ate) > agora) return true;
  return agora - Date.parse(c.ultima_em) > WA_AVISO_ESPERA_MS;
}
function waAvisoAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!waAviso.audio && AC) waAviso.audio = new AC();
  if (waAviso.audio && waAviso.audio.state === 'suspended') waAviso.audio.resume().catch(() => {});
  return waAviso.audio;
}
function waAvisoSom() {
  try {
    const ctx = waAvisoAudio();
    if (!ctx) return;
    [[880, 0], [1320, 0.16]].forEach(([freq, t]) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + t;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);
      o.connect(g).connect(ctx.destination);
      o.start(t0); o.stop(t0 + 0.16);
    });
  } catch (e) {}
}
function waAvisoMostrar() {
  const n = waAviso.n;
  if (waAviso.titulo === null) waAviso.titulo = document.title.replace(/^\(\d+\+?\) /, '');
  document.title = n ? `(${n}) ${waAviso.titulo}` : waAviso.titulo;
  for (const el of [document.getElementById('nav-atendimento'), document.getElementById('atd-pill-whats')]) {
    if (!el) continue;
    const velho = el.querySelector('.wa-espera');
    if (velho) velho.remove();
    if (n) el.insertAdjacentHTML('beforeend', `<span class="wa-espera" title="Clientes esperando resposta da equipe no WhatsApp">${n > 99 ? '99+' : n}</span>`);
  }
}
async function waAvisoChecar() {
  const agora = Date.now();
  waAviso.ultimaBusca = agora;
  const p = new URLSearchParams({ acao: 'conversas', filtro: 'aguardando', desde: new Date(agora - WA_AVISO_JANELA_MS).toISOString(), limite: '100' });
  const r = await fetch('/api/whatsapp?' + p, { credentials: 'same-origin' });
  if (!r.ok) return;
  const esperando = ((await r.json()).conversas || []).filter(c => waPrecisaEquipe(c, agora));
  const atual = new Map(esperando.map(c => [c.chave, c.ultima_em]));
  const novidade = waAviso.vistos && [...atual].some(([k, em]) => waAviso.vistos.get(k) !== em);
  waAviso.vistos = atual;
  waAviso.n = atual.size;
  waAvisoMostrar();
  if (novidade) waAvisoSom();
}
function waAvisoIniciar() {
  if (ehPerfilDeUmaAba()) return; // corte, costura e modelagem não atendem cliente
  // o navegador só deixa tocar som depois de um clique na página
  document.addEventListener('pointerdown', () => { try { waAvisoAudio(); } catch (e) {} }, { passive: true });
  const tique = () => {
    const intervalo = document.visibilityState === 'visible' ? 20e3 : 60e3;
    if (Date.now() - waAviso.ultimaBusca >= intervalo - 1000) waAvisoChecar().catch(() => {});
  };
  tique();
  setInterval(tique, 20e3);
  document.addEventListener('visibilitychange', tique);
}

// ── CASOS — assistente da Marcelly ───────────────────────────────────────────
// Pedido da Bárbara em 19/10/2026: a Marcelly resolve os casos do Wati conversando com um
// assistente, e só o que é dinheiro passa por ela (regras e porquê em functions/_casos.js).
// A tela abre VAZIA de propósito: nada é lido nem resumido ao entrar, quem começa é a
// Marcelly. O laço do assistente roda aqui: cada ida ao servidor faz UMA chamada à IA ou UMA
// ferramenta (limite de CPU da Cloudflare), e a ferramenta de produção usa o estoque real que
// esta tela já carregou (_prontosEnvio / _pedidosPendentes).
let csMsgs = [];       // conversa no formato da API (blocos de pensamento e ferramenta vão de volta SEM editar)
let csPendentes = [];  // tool_result do "responder", que segue junto da próxima pergunta
let csNotas = [];      // o que os botões fizeram, para o assistente saber na próxima volta
let csOcupado = false;
let csEstado = null;
let csCartao = 0;
let csBolhas = [];     // o que está na tela (falas e botões), para redesenhar depois de recarregar

// A conversa fica guardada NESTE aparelho até o fim do dia. Antes ela só vivia na memória da
// página e sumia a cada recarga, e a faixa "versão nova" recarrega a página sempre que sai uma
// publicação (print da Bárbara em 19/10/2026, "a conversa fica sumindo"). No dia seguinte
// começa limpa: a rotina é diária, e conversa comprida encarece cada pergunta.
const CS_GUARDA = 'vc:cs-conversa';
const csHoje = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

function csSalvar() {
  const tudo = { dia: csHoje(), msgs: csMsgs, pendentes: csPendentes, notas: csNotas, bolhas: csBolhas };
  try { localStorage.setItem(CS_GUARDA, JSON.stringify(tudo)); }
  catch (e) {
    // Sem espaço no aparelho: guarda só o que aparece na tela; o assistente recomeça o contexto.
    try { localStorage.setItem(CS_GUARDA, JSON.stringify({ ...tudo, msgs: [], pendentes: [], notas: [] })); } catch (_) {}
  }
}

// A página recarregou no meio de uma volta: a última fala do assistente pode ter pedido uma
// ferramenta que não chegou a responder, e a API recusa a conversa assim. Fecha cada pedido
// pendente (o responder como mostrado, o resto como interrompido).
function csSanear() {
  const ult = csMsgs[csMsgs.length - 1];
  if (!ult || ult.role !== 'assistant' || csPendentes.length) return;
  csPendentes = (ult.content || []).filter(b => b.type === 'tool_use').map(u => u.name === 'responder'
    ? { type: 'tool_result', tool_use_id: u.id, content: 'mostrado à Marcelly' }
    : { type: 'tool_result', tool_use_id: u.id, content: 'a tela recarregou antes desta busca terminar; busque de novo se precisar', is_error: true });
}

function csRestaurar() {
  let g = null;
  try { g = JSON.parse(localStorage.getItem(CS_GUARDA) || 'null'); } catch (_) {}
  if (!g || g.dia !== csHoje() || !(g.bolhas || []).length) return false;
  csMsgs = g.msgs || []; csPendentes = g.pendentes || []; csNotas = g.notas || [];
  csSanear();
  csBolhas = [];
  document.getElementById('cs-chat').innerHTML = '';
  g.bolhas.forEach(b => csBolha(b.quem, b.texto, b.acoes, b.res, b.status, b.ultimo));
  return true;
}

const CS_ROTULO = {
  pendencias_do_dia: 'levantando as pendências do dia...',
  abrir_caso: 'abrindo o caso...',
  buscar_pedido: 'buscando o pedido...',
  situacao_producao: 'olhando o estoque e a produção...',
};
const csEsc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function csAbrir() {
  // Só o estado barato (modo e contador da fila), sem IA nenhuma.
  try {
    const r = await fetch('/api/casos?estado=1');
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    csEstado = await r.json();
  } catch (e) { csEstado = null; }
  csRenderTopo();
  const chat = document.getElementById('cs-chat');
  if (chat && !chat.children.length && !csRestaurar()) csVazio();
}

function csRenderTopo() {
  const modo = document.getElementById('cs-modo');
  const aviso = document.getElementById('cs-aviso');
  const btn = document.getElementById('cs-btn-apv');
  const e = csEstado || {};
  if (modo) {
    modo.hidden = !e.so_leitura;
    modo.textContent = 'MODO SÓ LEITURA, os botões só simulam';
    modo.style.cssText += ';background:rgba(180,83,9,.12);color:#b45309';
  }
  if (aviso) {
    aviso.hidden = e.tem_chave !== false;
    aviso.textContent = 'Falta a chave da API do assistente no Cloudflare (ANTHROPIC_API_KEY). Sem ela o assistente não responde.';
  }
  if (btn) {
    const n = (e.aprovacoes_pendentes || 0), f = (e.aprovadas_a_fazer || 0);
    const atr = (_fila && _fila.vencidos) || 0; // fila da equipe: passou de 3 horas úteis sem resposta (13/11/2026)
    const est = ((_fila && _fila.com_barbara) || []).length; // estornos no nome dela (13/11/2026)
    btn.innerHTML = `<i class="ti ti-hourglass"></i> Aguardando Bárbara${n ? ` <b style="color:#dc2626">(${n})</b>` : ''}${est ? ` · <b style="color:#dc2626">${est} estorno${est > 1 ? 's' : ''}</b>` : ''}${f ? ` · ${f} aprovada${f > 1 ? 's' : ''} a fazer` : ''}${atr ? ` · ${atr} atrasado${atr > 1 ? 's' : ''} da equipe` : ''}`;
  }
  csRotuloAbertos(e.casos_abertos);
}

function csRotuloAbertos(n) {
  const btn = document.getElementById('cs-btn-abertos');
  if (btn) btn.innerHTML = `<i class="ti ti-list-details"></i> Casos em aberto${n != null ? ` <b>(${n})</b>` : ''}`;
}

function csVazio() {
  const chat = document.getElementById('cs-chat');
  chat.innerHTML = `<div id="cs-vazio" style="margin:auto;text-align:center;color:var(--text-ter);font-size:13px;max-width:420px;line-height:1.5">
    Comece perguntando. O assistente só vai buscar caso, conversa, pedido e estoque quando você pedir.<br>
    Mensagem, anotação, urgente e fechar caso você confirma no botão. Dinheiro vai para a Bárbara.</div>`;
}

function csNovaConversa() {
  if (csOcupado) return;
  csMsgs = []; csPendentes = []; csNotas = []; csBolhas = [];
  try { localStorage.removeItem(CS_GUARDA); } catch (_) {}
  csVazio();
  document.getElementById('cs-apv').hidden = true;
}

function csStatus(t) { const el = document.getElementById('cs-status'); if (el) el.textContent = t || ''; }

function csRolar() { const c = document.getElementById('cs-chat'); if (c) c.scrollTop = c.scrollHeight; }

// O assistente escreve em tópicos com **negrito**; sem isto a Marcelly via os asteriscos
// e um paredão de texto (print dela, 19/10/2026). Escapa ANTES de formatar: nada do que vem
// da conversa da cliente vira HTML.
function csMd(t) {
  const inl = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const out = [];
  let tipo = null, itens = [];
  const fecha = () => {
    if (itens.length) out.push(`<${tipo} style="margin:2px 0 8px;padding-left:20px">${itens.map(i => `<li style="margin:3px 0">${i}</li>`).join('')}</${tipo}>`);
    itens = []; tipo = null;
  };
  for (const l of csEsc(t).split('\n')) {
    let m;
    if ((m = l.match(/^\s*[-•*]\s+(.*)$/))) { if (tipo !== 'ul') fecha(); tipo = 'ul'; itens.push(inl(m[1])); continue; }
    if ((m = l.match(/^\s*\d+[.)]\s+(.*)$/))) { if (tipo !== 'ol') fecha(); tipo = 'ol'; itens.push(inl(m[1])); continue; }
    fecha();
    if ((m = l.match(/^#{1,4}\s+(.*)$/))) { out.push(`<div style="font-weight:700;margin:10px 0 4px">${inl(m[1])}</div>`); continue; }
    if (!l.trim()) { out.push('<div style="height:6px"></div>'); continue; }
    out.push(`<div>${inl(l)}</div>`);
  }
  fecha();
  return out.join('');
}

// `res` = o que cada botão desta fala já fez (vem do aparelho quando a conversa é redesenhada).
function csBolha(quem, texto, acoes, res, status, ultimo) {
  const bi = csBolhas.length;
  csBolhas.push({ quem, texto, acoes: acoes || [], res: res || {}, status: status || [], ultimo: ultimo || [] });
  const chat = document.getElementById('cs-chat');
  const v = document.getElementById('cs-vazio'); if (v) v.remove();
  const div = document.createElement('div');
  const estilo = {
    marcelly: 'align-self:flex-end;background:#1E1B2B;color:#fff',
    assistente: 'align-self:flex-start;background:rgba(255,255,255,.75);border:1px solid var(--border)',
    erro: 'align-self:flex-start;background:rgba(220,38,38,.08);color:#b91c1c;border:1px solid rgba(220,38,38,.25)',
  }[quem];
  div.style.cssText = `max-width:88%;padding:10px 13px;border-radius:14px;font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;${estilo}`;
  if (quem === 'assistente') { div.style.whiteSpace = 'normal'; div.innerHTML = csCartaoStatus(status, ultimo) + csMd(texto); }
  else div.innerHTML = csEsc(texto);
  (acoes || []).forEach((a, ai) => {
    const box = csCartaoAcao(a, bi, ai);
    const r = (res || {})[ai];
    if (r) {
      const span = box.querySelector('[data-c="res"]');
      span.style.color = r.cor; span.textContent = r.texto;
      const ta = box.querySelector('[data-c="texto"]'); if (ta && r.texto_usado != null) ta.value = r.texto_usado;
      if (r.ok) box.querySelector('button').disabled = true;
    }
    div.appendChild(box);
  });
  chat.appendChild(div);
  csRolar();
  csSalvar();
}

// Guarda o resultado de um botão, para ele continuar marcado como feito depois de recarregar.
function csGuardarRes(bi, ai, r) {
  const b = csBolhas[bi]; if (!b) return;
  b.res = b.res || {};
  b.res[ai] = r;
  csSalvar();
}

const CS_TITULO = {
  mensagem: 'Mensagem para a cliente',
  anotar: 'Anotar no caso e no pedido',
  urgente: 'Marcar urgente no SAC',
  fechar: 'Fechar o caso',
  pedir_aprovacao: 'Pedir à Bárbara',
};

function csCartaoAcao(a, bi, ai) {
  const id = 'csa' + (++csCartao);
  const box = document.createElement('div');
  box.id = id;
  box.style.cssText = 'white-space:normal;margin-top:10px;padding:10px 12px;border-radius:10px;background:rgba(30,27,43,.04);border:1px solid var(--border)';
  const ref = [a.caso_id ? 'caso ' + a.caso_id : '', a.pedido ? 'pedido #' + String(a.pedido).replace(/\D/g, '') : ''].filter(Boolean).join(' · ');
  const din = a.tipo === 'pedir_aprovacao'
    ? `${csEsc(a.categoria || 'outro')} <input data-c="valor" type="number" step="0.01" value="${a.valor ?? ''}" placeholder="valor R$" style="width:110px;padding:4px 6px;border:1px solid var(--border);border-radius:6px;font-size:12px">` : '';
  const comTexto = a.tipo !== 'fechar';
  box.innerHTML = `
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--text-sec);margin-bottom:6px">${CS_TITULO[a.tipo] || csEsc(a.tipo)}${ref ? ' · ' + csEsc(ref) : ''} ${din}</div>
    ${comTexto ? `<textarea data-c="texto" rows="${a.tipo === 'mensagem' ? 4 : 2}" style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--border);border-radius:8px;font-size:13px;font-family:inherit">${csEsc(a.texto)}</textarea>` : `<div style="font-size:12.5px">${csEsc(a.texto)}</div>`}
    ${a.tipo === 'mensagem' ? `<div style="font-size:11px;color:var(--text-ter);margin-top:4px">Se a janela de 24h tiver fechado, vai o template de continuidade com este assunto <input data-c="assunto" value="${csEsc(a.assunto || '')}" style="width:220px;max-width:100%;padding:3px 6px;border:1px solid var(--border);border-radius:6px;font-size:12px"></div>
    <label style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--text-sec);margin-top:6px"><i class="ti ti-paperclip"></i> Anexar etiqueta ou arquivo (PDF ou foto, opcional) <input data-c="arquivo" type="file" accept=".pdf,image/*" style="font-size:11.5px;max-width:100%"></label>` : ''}
    <div style="display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap">
      <button class="btn-primary" style="font-size:12px;padding:6px 14px">${csEstado && csEstado.so_leitura ? 'Simular (só leitura)' : 'Confirmar'}</button>
      <span data-c="res" style="font-size:12px;color:#b45309">${a._avisos ? 'Ajuste antes de enviar, o texto ' + csEsc(a._avisos.join(', ')) : ''}</span>
    </div>`;
  box.querySelector('button').onclick = () => csExecutar(box, a, bi, ai);
  return box;
}

async function csExecutar(box, a, bi, ai) {
  const btn = box.querySelector('button');
  const res = box.querySelector('[data-c="res"]');
  const campo = c => { const el = box.querySelector(`[data-c="${c}"]`); return el ? el.value : undefined; };
  const corpo = {
    acao: 'executar', tipo: a.tipo, caso_id: a.caso_id, wa_id: a.wa_id, pedido: a.pedido,
    texto: campo('texto') ?? a.texto, assunto: campo('assunto') ?? a.assunto,
    categoria: a.categoria, valor: campo('valor') ?? a.valor,
  };
  const arq = (box.querySelector('[data-c="arquivo"]') || {}).files?.[0] || null;
  if (arq && arq.size > 5 * 1024 * 1024) { res.style.color = '#b91c1c'; res.textContent = 'Arquivo grande demais (máximo 5 MB).'; return; }
  if (a.tipo === 'mensagem' && !(csEstado && csEstado.so_leitura)
    && !confirm(arq ? `Enviar o arquivo ${arq.name} e a mensagem para a cliente no WhatsApp?` : 'Enviar esta mensagem para a cliente no WhatsApp?')) return;
  btn.disabled = true; res.style.color = 'var(--text-sec)'; res.textContent = 'enviando...';
  try {
    // Com arquivo vai como multipart (a função repassa para a Wati); sem arquivo, JSON como antes.
    let init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) };
    if (arq) {
      const fd = new FormData();
      Object.entries(corpo).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, String(v)); });
      fd.append('arquivo', arq, arq.name);
      init = { method: 'POST', body: fd };
    }
    const r = await fetch('/api/casos', init);
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    const d = await r.json().catch(() => ({ erro: 'resposta inválida do servidor' }));
    const guardar = ok => csGuardarRes(bi, ai, { ok, cor: res.style.color, texto: res.textContent, texto_usado: corpo.texto });
    if (d.ok) {
      res.style.color = '#16a34a'; res.textContent = '✓ ' + (d.feito || 'feito');
      csNotas.push(`${CS_TITULO[a.tipo] || a.tipo}${a.caso_id ? ' no caso ' + a.caso_id : ''} confirmado pela Marcelly: ${d.feito || 'feito'}`);
      guardar(true);
      csAbrir();
      return;
    }
    btn.disabled = false;
    if (d.so_leitura) {
      res.style.color = '#b45309';
      res.textContent = 'Modo só leitura, nada foi enviado nem gravado. Na versão liberada ' + (d.simulacao || '') + '.';
      if (d.aviso) res.textContent += ' Aviso que a Bárbara receberia: ' + d.aviso;
      guardar(false);
      return;
    }
    res.style.color = '#b91c1c'; res.textContent = d.erro || 'não deu certo';
    guardar(false);
  } catch (e) {
    btn.disabled = false; res.style.color = '#b91c1c'; res.textContent = 'falhou: ' + e.message;
  }
}

async function csEnviar() {
  if (csOcupado) return;
  const el = document.getElementById('cs-input');
  const texto = (el.value || '').trim();
  if (!texto) return;
  el.value = '';
  const conteudo = csPendentes.slice();
  csPendentes = [];
  const partes = [];
  if (!csMsgs.length) partes.push(`(hoje é ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })})`);
  if (csNotas.length) { partes.push('(no painel: ' + csNotas.join('; ') + ')'); csNotas = []; }
  partes.push(texto);
  conteudo.push({ type: 'text', text: partes.join('\n') });
  csMsgs.push({ role: 'user', content: conteudo });
  csBolha('marcelly', texto);
  await csRodar();
}

// Status da peça em uma linha, para a lista do dia (pedido da Bárbara, 19/10/2026: o assistente
// listava "pedido atrasado" sem dizer se a peça estava pronta, em produção ou sem produção).
function csProducaoCurta(numero) {
  const s = csSituacaoProducao(numero);
  if (!s.situacao) return s.aviso || null;
  if (s.situacao === 'pronto para envio') return 'pronto para envio';
  if (s.faltas) {
    const falta = 'falta ' + s.faltas.map(x => `${x.peca} (${x.etapa_interna})`
      + (x.alternativas_em_estoque && x.alternativas_em_estoque.length ? `, tem em estoque na cor ${x.alternativas_em_estoque.map(a => a.cor).join(' ou ')}` : '')).join('; ');
    return s.troca_de_etiqueta ? `sai hoje trocando a etiqueta (${s.troca_de_etiqueta.o_que_fazer.join('; ')}); ${falta}` : falta;
  }
  return 'não está nos pagos em aberto (enviado, não pago ou cancelado)';
}

// Status do pedido: processado (enviado) ou não e, se não, a etapa de cada peça que falta.
// Pedido da Bárbara (30/10/2026, casos 661 e 708): todo caso mostra isso SEMPRE e resumido. Sai daqui, do dado
// da Shopify + estoque real, e vira o cartão fixo STATUS DO PEDIDO no topo da resposta (csCartaoStatus); a IA
// não escreve nem repete (no meio do texto dela a linha se perdia).
function csStatusPedido(p, sit) {
  const dm = iso => iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';
  const envios = (p.etiquetas || []).filter(e => e.rastreio || e.em)
    .map(e => [dm(e.em), e.transportadora, e.rastreio].filter(Boolean).join(' · ')).join(' | ');
  const pecas = s => (s && s.faltas || []).map(f => `${f.peca}${f.faltam > 1 ? ' x' + f.faltam : ''}: ${f.em_producao ? f.etapa_interna : 'não está na produção'}`);
  const nf = p.nota_fiscal ? `NF ${p.nota_fiscal.numero || ''} · chave ${p.nota_fiscal.chave}`.replace('NF  ·', 'NF ·') : 'sem nota fiscal no sistema';
  const st = (rotulo, cor, detalhe, lista) => ({ numero: p.numero, rotulo, cor, detalhe: detalhe || '', pecas: lista || [], nf });
  if (p.cancelado_em) return st('CANCELADO', 'cinza', 'em ' + dm(p.cancelado_em));
  if (p.pagamento && !['paid', 'partially_refunded'].includes(p.pagamento)) return st('NÃO PAGO', 'cinza', p.pagamento);
  if (p.envio === 'fulfilled') return st('ENVIADO', 'verde', envios || 'sem rastreio na Shopify');
  if (p.envio === 'partial') { const l = pecas(sit); return st('ENVIADO EM PARTE', 'laranja', envios || 'sem rastreio', l.length ? [...l, 'o resto já saiu'] : []); }
  if (!sit || !sit.situacao) return st('NÃO ENVIADO', 'laranja', 'etapa das peças indisponível nesta tela');
  if (sit.situacao === 'pronto para envio') return st('NÃO ENVIADO', 'verde', 'pronto para envio, todas as peças no estoque');
  if (sit.faltas) return st('NÃO ENVIADO', 'vermelho', 'esperando peça' + (sit.troca_de_etiqueta ? ', sai hoje trocando a etiqueta' : ''),
    [...pecas(sit), 'demais peças no estoque']);
  return st('NÃO ENVIADO', 'laranja', '');
}
function csStatusCurto(p, sit) {
  const s = csStatusPedido(p, sit);
  return `${s.numero}: ${s.rotulo.toLowerCase()}${s.detalhe ? ', ' + s.detalhe : ''}.${s.pecas.length ? ' ' + s.pecas.join('; ') + '.' : ''}`;
}
// Último assunto com a cliente (Bárbara, 30/10/2026, caso 661): a última fala dela e a última da loja depois
// disso, como vieram na conversa do abrir_caso. Sem fala da loja depois dela = está esperando resposta.
function csUltimoAssunto(conversa) {
  const c = conversa || [];
  let i = c.length - 1;
  while (i >= 0 && c[i].quem !== 'cliente') i--;
  const linha = (m, quem) => ({ quem, em: m.em_brt || '', texto: String(m.texto || '').replace(/\s+/g, ' ').trim().slice(0, 180) });
  const out = [];
  if (i >= 0) out.push(linha(c[i], 'Cliente'));
  const loja = c.slice(i + 1).filter(m => m.quem !== 'cliente').pop();
  if (loja) out.push(linha(loja, loja.quem === 'equipe' ? 'Equipe' : 'Vi'));
  else if (i >= 0) out.push({ quem: 'Loja', em: '', texto: 'ainda não respondeu depois disso' });
  return out;
}

function csCartaoStatus(lista, ultimo) {
  lista = lista || []; ultimo = ultimo || [];
  if (!lista.length && !ultimo.length) return '';
  const cor = { verde: '#16a34a', laranja: '#b45309', vermelho: '#dc2626', cinza: '#6b7280' };
  const titulo = (t, topo) => `<div style="font-size:10px;font-weight:800;letter-spacing:.08em;color:var(--text-ter);margin:${topo ? '8px' : '0'} 0 4px">${t}</div>`;
  return `<div style="border:1px solid var(--border);border-radius:10px;padding:8px 11px;margin-bottom:10px;background:rgba(255,255,255,.9)">`
    + (lista.length ? titulo('STATUS DO PEDIDO')
      + lista.map(s => `<div style="padding:2px 0"><b>${csEsc(s.numero)}</b> <span style="font-weight:800;color:${cor[s.cor] || 'inherit'}">${csEsc(s.rotulo)}</span>`
        + `${s.detalhe ? ` <span style="color:var(--text-sec)">· ${csEsc(s.detalhe)}</span>` : ''}`
        + s.pecas.map(x => `<div style="padding-left:14px;color:var(--text-sec)">${csEsc(x)}</div>`).join('')
        + (s.nf ? `<div style="padding-left:14px;color:var(--text-sec);font-size:12px;word-break:break-all">${csEsc(s.nf)}</div>` : '') + '</div>').join('') : '')
    + (ultimo.length ? titulo('ÚLTIMA CONVERSA', lista.length)
      + ultimo.map(u => `<div style="padding:2px 0"><b>${csEsc(u.quem)}</b>${u.em ? ` <span style="color:var(--text-ter)">${csEsc(u.em)}</span>` : ''} <span style="color:var(--text-sec)">${csEsc(u.texto)}</span></div>`).join('') : '')
    + '</div>';
}

// As ferramentas do servidor não enxergam o estoque real; a tela junta o status da peça
// antes de devolver ao assistente. Sem chamada a mais à IA.
function csEnriquecer(nome, out) {
  try {
    const num = v => (String(v || '').match(/\d{4,5}/) || [])[0];
    const juntar = p => {
      const n = num(p.numero); if (!n) return;
      p.producao = csSituacaoProducao(n);
      p.status_curto = csStatusCurto(p, p.producao);
      csStatusTurno.set(n, csStatusPedido(p, p.producao)); // vira o cartão STATUS DO PEDIDO desta resposta
    };
    if (nome === 'pendencias_do_dia' && out && out.casos_abertos)
      out.casos_abertos.forEach(c => { const n = num(c.pedido); if (n) c.producao = csProducaoCurta(n); });
    if (nome === 'abrir_caso' && out && out.pedidos)
      out.pedidos.forEach(p => { if (p.encontrado) juntar(p); });
    if (nome === 'abrir_caso' && out && out.conversa) csUltimoTurno = csUltimoAssunto(out.conversa); // vira a ÚLTIMA CONVERSA do cartão
    if (nome === 'buscar_pedido' && out && out.encontrado) juntar(out);
  } catch (_) {}
  try {
    const troca = v => { const m = String(v || '').match(/\d{4,5}/); return m ? csSituacaoTroca(m[0]) : null; };
    if (nome === 'pendencias_do_dia' && out && out.casos_abertos) out.casos_abertos.forEach(c => { const t = troca(c.pedido); if (t) c.troca = t; });
    if (nome === 'abrir_caso' && out && out.pedidos) out.pedidos.forEach(p => { const t = p.encontrado && troca(p.numero); if (t) p.troca = t; });
    if (nome === 'buscar_pedido' && out && out.encontrado) { const t = troca(out.numero); if (t) out.troca = t; }
  } catch (_) {}
  return out;
}

// O que o quadro TROCAS E DEVOLUÇÕES sabe do pedido. O resumo do CRM é escrito pela Vi e fica velho: dizia
// "emitir e enviar a etiqueta" em troca com código já mandado e peça a caminho (06/11/2026, pergunta da Marcelly).
function csSituacaoTroca(numero) {
  const n = String(numero || '').replace(/\D/g, '');
  const dig = v => String(v || '').replace(/\D/g, '');
  const dia = v => new Date(v).toLocaleDateString('pt-BR');
  const res = (loadLocal('vc:reversas-resultado') || {}).itens || {};
  const aCaminho = (lista, t, cod) => {
    const ras = trcRastreio(t, lista) || {}, r = res[lista + ':' + t.id] || {};
    if (ras.postado) return `cliente já postou (código ${cod}), peça a caminho da loja: nada a fazer até chegar`;
    if (r.whatsapp_texto && !r.whatsapp_em) return `código ${cod} pronto, mas não chegou no WhatsApp da cliente (janela fechada): chamar pelo Mandar modelo e passar o código quando ela responder`;
    return `código ${cod} já com a cliente, ainda não postou${ras.vence_em ? `, vence em ${dia(ras.vence_em)}` : ''}`;
  };
  const semCodigo = (lista, t) => { const st = revStatus(lista, t); return st.txt || 'reversa ainda não pedida: botão do caminhão no cartão'; };
  const trocas = (retGetConfig().itens || []).filter(t => trcNoQuadro(t) && (dig(t.pedido) === n || dig(t.pedido_troca) === n)).map(t => {
    if (t.status === 'resolvido' || String(t.codigo_reenvio || '').trim()) return `troca concluída, peça nova enviada${t.codigo_reenvio ? ` (rastreio ${t.codigo_reenvio})` : ''}`;
    if (t.chegou_reversa || t.data_chegada_reversa) return `peça antiga chegou: conferir e liberar a peça nova${t.pedido_troca ? ` (${t.pedido_troca})` : ', falta criar o pedido de troca'}`;
    const cod = revCodigoAtual('retorno', t);
    return cod ? aCaminho('retorno', t, cod) : semCodigo('retorno', t);
  });
  const devolucoes = (estGetConfig().itens || []).filter(t => !t.arquivada && !estConcluida(t) && dig(revNumeroPedido('estorno', t)) === n).map(t => {
    if (t.chegou_em) return t.forma === 'credito' ? 'peça chegou: conferir e lançar o crédito' : 'peça chegou: estorno com a Bárbara';
    const cod = revCodigoAtual('estorno', t);
    return cod ? aCaminho('estorno', t, cod) : semCodigo('estorno', t);
  });
  const tudo = [...new Set([...trocas, ...devolucoes])];
  return tudo.length ? tudo.join('; ') : null;
}

async function csFerramentaServidor(nome, input) {
  const r = await fetch('/api/casos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'ferramenta', nome, input }) });
  if (r.status === 401 || r.status === 403) { sessaoExpirou(); throw new Error('sessão vencida'); }
  const d = await r.json().catch(() => ({ erro: 'resposta inválida' }));
  if (!r.ok || d.erro) throw new Error(d.erro || ('erro ' + r.status));
  return d.resultado;
}

// Outra cor do MESMO modelo e tamanho que sai na hora, para oferecer à cliente quando a dela
// não está na produção. Pedido da Bárbara em 19/10/2026 (Ida #9243, Carneirinho Cropped Preto M
// fora da produção: oferecer o Off White que tem em estoque). Só conta peça sem dono: o que
// sobrou depois dos prontos, limitado a ESTOQUE − PEDIDOS EM ABERTO daquela cor/tamanho, a mesma
// trava do card de troca de etiqueta.
function csOutrasCores(f) {
  const def = MODELOS[f.key] || {};
  const i = def.tamanhoUnico ? 0 : f.tam;
  const livre = (window._estoqueLivre || {})[f.key] || {};
  const bruto = (window._estoqueBruto || {})[f.key] || {};
  const aberto = def.aberto || {};
  const out = [];
  for (const cor of Object.keys(livre)) {
    if (cor === f.cor) continue;
    const disp = Math.min((livre[cor] || [])[i] || 0, ((bruto[cor] || [])[i] || 0) - ((aberto[cor] || [])[i] || 0));
    if (disp >= (f.falta || 1)) out.push({ cor, sem_dono: disp });
  }
  return out.sort((a, b) => b.sem_dono - a.sem_dono).slice(0, 4);
}

// Ferramenta que roda NA TELA: o estoque real e a fila de prioridade já estão aqui.
function csSituacaoProducao(numero) {
  const n = String(numero || '').replace(/\D/g, '');
  const igual = p => String(p.numero || '').replace(/\D/g, '') === n;
  const sac = (sacGetConfig().tickets || []).find(t => String(t.pedido || '').replace(/\D/g, '') === n && t.status !== 'resolvido');
  const noSac = sac ? { no_sac: true, urgente_no_sac: !!sac.urgente } : { no_sac: false };
  if (!window._prontosEnvio && !window._pedidosPendentes)
    return { numero: n, aviso: 'os pedidos da Shopify ainda não carregaram nesta tela, tente de novo em um minuto' };
  if ((window._prontosEnvio || []).find(igual))
    return { numero: n, situacao: 'pronto para envio', detalhe: 'as peças deste pedido já estão garantidas no estoque pela fila de prioridade', ...noSac };
  const pend = (window._pedidosPendentes || []).find(igual);
  if (pend) {
    const nomeTam = (key, i) => { const def = MODELOS[key] || {}; return def.tamanhoUnico ? 'Único' : (tamanhosDe(def)[i] || '?'); };
    const faltas = (pend.faltas || []).map(f => {
      const def = MODELOS[f.key] || {};
      const pr = producaoDaPeca(f.key, f.cor, f.tam);
      return { peca: `${def.nome || f.key} ${f.cor} ${nomeTam(f.key, f.tam)}`, faltam: f.falta,
        em_producao: pr.qtd > 0, etapa_interna: pr.qtd > 0 ? pr.etapa : 'NÃO ESTÁ NA PRODUÇÃO', qtd_em_producao: pr.qtd,
        alternativas_em_estoque: csOutrasCores(f) };
    });
    // Peça de tamanho VIZINHO sem dono na arara: o mesmo cálculo do card LIBERAR TROCANDO A
    // ETIQUETA (só ±1, nunca Macaquinho Amplo, só se resolve o pedido inteiro, sem prometer a
    // mesma peça a dois). Pedido da Bárbara em 19/10/2026: o assistente sugerir a troca.
    let troca = null;
    try {
      const plano = planejarTrocaEtiqueta(window._pedidosPendentes || [], window._estoqueLivre || {}, MODELOS,
        SEM_TROCA_ETIQUETA, diasDesde, window._estoqueBruto || {});
      const lib = (plano.liberaveis || []).find(igual);
      if (lib) troca = {
        da_para_liberar: true,
        o_que_fazer: lib.planos.flatMap(pl => pl.trocas.map(t =>
          `${(MODELOS[pl.key] || {}).nome || pl.key} ${pl.cor}, pegar ${t.qtd} peça${t.qtd > 1 ? 's' : ''} do ${nomeTam(pl.key, t.de)} e trocar a etiqueta para ${nomeTam(pl.key, t.para)}`)),
        disputa_com_pedidos: lib.simultaneo ? [] : (lib.disputaCom || []),
        como_registrar: 'a expedição confere a peça na arara, troca a etiqueta e clica em "já troquei" no card LIBERAR TROCANDO A ETIQUETA do painel; aí o pedido vai para PRONTOS PARA ENVIO',
      };
    } catch (_) {}
    return { numero: n, situacao: troca ? 'esperando peça, mas sai hoje trocando a etiqueta' : 'esperando peça', faltas,
      troca_de_etiqueta: troca, dias_corridos_desde_o_pedido: diasDesde(pend.data),
      lembrete: 'etapa_interna e troca de etiqueta são só para a Marcelly e a expedição, não vão na mensagem à cliente', ...noSac };
  }
  return { numero: n, situacao: 'não está entre os pedidos pagos ainda não enviados (já enviado, não pago ou cancelado); use buscar_pedido', ...noSac };
}

// A IA reaproveita o caso que já abriu antes na conversa do dia e não busca de novo; aí o cartão ficava vazio
// (caso 708, Bárbara, 30/10/2026). Se a resposta é de um caso e nada foi buscado nesta vez, a tela busca o caso
// direto no servidor (sem IA) só para montar o cartão com o dado de agora.
async function csCartaoSemBusca(acoes) {
  if (csStatusTurno.size || csUltimoTurno) return;
  const pergunta = [...csMsgs].reverse().find(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(c => c.type === 'text'));
  const txt = pergunta ? pergunta.content.filter(c => c.type === 'text').map(c => c.text).join(' ') : '';
  const id = (txt.match(/caso\s*#?\s*(\d{2,5})/i) || [])[1] || ((acoes || []).find(a => a.caso_id) || {}).caso_id;
  if (!id) return;
  try {
    csStatus('montando o status do pedido...');
    csEnriquecer('abrir_caso', await csFerramentaServidor('abrir_caso', { caso_id: Number(id) }));
  } catch (_) {}
}

let csStatusTurno = new Map(), csUltimoTurno = null;
async function csRodar() {
  csOcupado = true;
  csStatusTurno = new Map(); csUltimoTurno = null;
  csStatus('pensando...');
  try {
    let revisou = false;
    for (let volta = 0; volta < 8; volta++) {
      const r = await fetch('/api/casos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'assistente', messages: csMsgs }) });
      if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
      const d = await r.json().catch(() => ({ erro: 'resposta inválida do servidor' }));
      if (!r.ok || d.erro) { csBolha('erro', d.erro || ('erro ' + r.status)); return; }
      csMsgs.push({ role: 'assistant', content: d.content });
      const blocos = d.content || [];
      const textos = blocos.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (d.stop_reason === 'refusal') { csBolha('erro', 'O assistente não respondeu essa. Tente perguntar de outro jeito.'); return; }
      const usos = blocos.filter(b => b.type === 'tool_use');
      if (!usos.length) { if (textos) csBolha('assistente', textos); return; }
      const resultados = [];
      let resposta = null;
      for (const u of usos) {
        if (u.name === 'responder') { resposta = u; continue; }
        csStatus(CS_ROTULO[u.name] || 'buscando...');
        try {
          const out = u.name === 'situacao_producao' ? csSituacaoProducao((u.input || {}).numero)
            : csEnriquecer(u.name, await csFerramentaServidor(u.name, u.input));
          resultados.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) });
        } catch (e) {
          resultados.push({ type: 'tool_result', tool_use_id: u.id, content: 'erro: ' + e.message, is_error: true });
        }
      }
      // Mensagem à cliente fora do tom volta UMA vez para o assistente reescrever, antes de
      // a Marcelly ver (o servidor confere com as mesmas regras que barram o envio).
      if (resposta && (d.revisao || []).length && !revisou) {
        revisou = true;
        const quais = d.revisao.map(r => `ação ${r.indice + 1} (${r.problemas.join(', ')})`).join('; ');
        csMsgs.push({ role: 'user', content: [...resultados, { type: 'tool_result', tool_use_id: resposta.id, is_error: true,
          content: `Ainda não mostrei. A mensagem para a cliente quebra as regras de tom em ${quais}. Reescreva só essas mensagens e chame responder de novo com o resto igual.` }] });
        csStatus('ajustando o texto da mensagem...');
        continue;
      }
      if (resposta) {
        csPendentes = [...resultados, { type: 'tool_result', tool_use_id: resposta.id, content: 'mostrado à Marcelly' }];
        // acento escrito como código pela IA ("produção", caso 719 em 30/10/2026) volta a ser letra
        const semEsc = s => typeof s === 'string' ? s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : s;
        const inp0 = resposta.input || {};
        const inp = { ...inp0, texto: semEsc(inp0.texto),
          acoes: (inp0.acoes || []).map(a => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, semEsc(v)]))) };
        const avisos = {};
        (d.revisao || []).forEach(r => { avisos[r.indice] = r.problemas; });
        await csCartaoSemBusca(inp.acoes);
        csBolha('assistente', inp.texto || textos || '', (inp.acoes || []).map((a, i) => avisos[i] ? { ...a, _avisos: avisos[i] } : a), null, [...csStatusTurno.values()], csUltimoTurno);
        return;
      }
      csMsgs.push({ role: 'user', content: resultados });
      csStatus('pensando...');
    }
    csBolha('erro', 'O assistente deu voltas demais sem responder. Pergunte de novo, mais direto.');
  } catch (e) {
    csBolha('erro', 'falhou: ' + e.message);
  } finally {
    csOcupado = false;
    csStatus('');
    csSalvar();
  }
}

// Botão "Casos em aberto" (Bárbara, 30/10/2026): a lista inteira do CRM da Vi, do mais antigo para o mais novo,
// direto do servidor e sem IA. Abrir manda o caso para o chat; Fechar vale para o que acabou (dinheiro fica com a Bárbara).
async function csAbrirAbertos() {
  const box = document.getElementById('cs-abertos');
  if (!box.hidden) { box.hidden = true; return; }
  document.getElementById('cs-apv').hidden = true;
  box.hidden = false;
  box.innerHTML = '<div style="font-size:12px;color:var(--text-sec)">carregando...</div>';
  try {
    const r = await fetch('/api/casos?abertos=1');
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    const d = await r.json();
    if (d.erro) throw new Error(d.erro);
    const casos = d.casos || [];
    csRotuloAbertos(casos.length);
    if (!casos.length) { box.innerHTML = '<div style="font-size:12px;color:var(--text-ter)">Nenhum caso aberto.</div>'; return; }
    box.innerHTML = `<div style="max-height:46vh;overflow-y:auto;padding-right:4px">` + casos.map(c => `
      <div id="cs-ab-${c.caso_id}" style="padding:9px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:6px;font-size:12.5px;background:rgba(255,255,255,.6)">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:baseline">
          <b>#${c.caso_id} ${csEsc(c.cliente)}</b>
          ${c.pedido ? `<span>pedido ${csEsc(c.pedido)}</span>` : ''}
          <span style="color:var(--text-sec)">${csEsc(c.tipo)}</span>
          <span style="color:${c.aberto_ha_dias >= 7 ? '#dc2626' : 'var(--text-ter)'};font-weight:600">${c.aberto_ha_dias === 0 ? 'hoje' : `há ${c.aberto_ha_dias} dia${c.aberto_ha_dias > 1 ? 's' : ''}`}</span>
          ${c.dinheiro ? '<span style="font-size:10px;font-weight:700;color:#b45309">DINHEIRO</span>' : ''}
          ${c.responsavel ? `<span style="font-size:10px;font-weight:700;color:${c.responsavel === 'Bárbara' ? '#b91c1c' : 'var(--text-sec)'}">COM ${csEsc(String(c.responsavel).toUpperCase())}</span>` : ''}
          <span style="margin-left:auto;display:flex;gap:6px">
            ${c.wa_id ? `<button class="btn-outline" style="font-size:11px;padding:3px 10px" onclick="csAbrirConversa('${String(c.wa_id).replace(/\D/g, '')}')">Abrir conversa</button>` : ''}
            <button class="btn-outline" style="font-size:11px;padding:3px 10px" onclick="csAbrirCaso(${c.caso_id})">Abrir no assistente</button>
            ${c.responsavel !== 'Bárbara' ? `<button class="btn-outline" style="font-size:11px;padding:3px 10px;color:#b91c1c;border-color:#fca5a5" onclick="csEstornoForm(${c.caso_id})">Estorno sem reversão</button>` : ''}
            ${c.pode_fechar ? `<button class="btn-outline" style="font-size:11px;padding:3px 10px" onclick="csFecharDaLista(${c.caso_id})">Fechar</button>` : ''}
          </span>
        </div>
        <div style="margin-top:3px;color:var(--text-sec)">${csEsc(c.resumo)}</div>
        <div id="cs-est-${c.caso_id}" hidden></div>
      </div>`).join('') + '</div>';
  } catch (e) { box.innerHTML = `<div style="font-size:12px;color:#b91c1c">falhou: ${csEsc(e.message)}</div>`; }
}

// Botão "Abrir conversa" (Bárbara, 11/11/2026): troca para a pílula da Vi - atendimento e abre o chat da cliente.
// Se a caixa ainda não carregou, o pedido vai na URL (?abrir=); se já está aberta, por postMessage.
function csAbrirConversa(tel) {
  const f = document.getElementById('whats-frame');
  if (!f) return;
  const novo = !f.getAttribute('src');
  if (novo) f.setAttribute('src', WHATS_FRAME_SRC + '&abrir=' + encodeURIComponent(tel));
  atdShowSub('whats');
  if (!novo && f.contentWindow) f.contentWindow.postMessage({ tipo: 'abrir-conversa', tel }, location.origin);
}

function csAbrirCaso(id) {
  document.getElementById('cs-abertos').hidden = true;
  const el = document.getElementById('cs-input');
  el.value = 'Abre o caso ' + id;
  csEnviar();
}

// "Estorno sem reversão" (Bárbara, 13/11/2026: "a Marcelly tenta contornar e ela dá o comando que não tem reversão"):
// botão direto em cada caso, sem depender do Assistente sugerir. Vira um pedido de aprovação de estorno e o caso passa
// para o nome da Bárbara (aparece em Aguardando Bárbara).
function csEstornoForm(id) {
  const box = document.getElementById('cs-est-' + id);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<div style="margin-top:8px;font-size:12px;color:var(--text-sec)">calculando o valor...</div>';
  // Valor automático (Bárbara, 13/11/2026): vem do sistema e a Marcelly não digita; o motivo é sempre ela que escreve
  fetch('/api/casos?valor_estorno=' + id).then(r => r.json()).catch(() => ({})).then(v => {
    const valor = Number(v && v.valor) > 0 ? Number(v.valor) : null;
    box.dataset.valor = valor || '';
    box.innerHTML = `<div style="margin-top:8px;padding:8px 10px;border:1px solid #fecaca;border-radius:8px;background:#fef2f2">
      <div style="font-weight:600;color:#991b1b;margin-bottom:6px">A cliente não aceitou reverter. Passar o estorno pra Bárbara</div>
      <div style="font-size:12px;margin-bottom:6px">Valor: <b>${valor ? 'R$ ' + valor.toFixed(2).replace('.', ',') : 'a Bárbara confere'}</b> <span style="color:var(--text-sec)">(${csEsc((v && v.origem) || 'sem cálculo')})</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input id="cs-est-motivo-${id}" type="text" placeholder="motivo, obrigatório: por que a cliente não aceitou reverter" style="flex:1;min-width:240px;font-size:12px;padding:4px 6px">
        <button class="btn-primary" style="font-size:11px;padding:4px 12px" onclick="csEstornoEnviar(${id})">Passar pra Bárbara</button>
      </div>
    </div>`;
    document.getElementById('cs-est-motivo-' + id).focus();
  });
}
async function csEstornoEnviar(id) {
  const caixa = document.getElementById('cs-est-' + id);
  const valor = Number(caixa && caixa.dataset.valor) || null;
  const motivo = String(document.getElementById('cs-est-motivo-' + id).value || '').trim();
  if (motivo.length < 5) { alert('Escreva o motivo: por que a cliente não aceitou reverter. Sem motivo não vai.'); return; }
  try {
    const r = await fetch('/api/casos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'executar', tipo: 'pedir_aprovacao', caso_id: id, categoria: 'estorno', valor, texto: 'Estorno sem reversão: ' + motivo }) });
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    const d = await r.json().catch(() => ({}));
    if (d.so_leitura) { alert('Modo só leitura: nada foi gravado.'); return; }
    if (!d.ok) { alert(d.erro || 'não deu certo'); return; }
    const box = document.getElementById('cs-est-' + id);
    if (box) box.innerHTML = `<div style="margin-top:8px;font-weight:600;color:#991b1b">Passado pra Bárbara: estorno${valor ? ' de R$ ' + valor.toFixed(2).replace('.', ',') : ''}. O caso agora está com ela.</div>`;
    filaVerificar(true);
  } catch (e) { alert('falhou: ' + e.message); }
}
async function csFecharDaLista(id) {
  if (!confirm('Fechar o caso ' + id + '? Só feche se não falta mais nada para essa cliente.')) return;
  try {
    const r = await fetch('/api/casos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'executar', tipo: 'fechar_conversa', caso_id: id, texto: 'Fechado pela lista de casos em aberto do Assistente' }) });
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    const d = await r.json().catch(() => ({}));
    if (d.so_leitura) { alert('Modo só leitura: nada foi gravado.'); return; }
    if (!d.ok) { alert(d.erro || 'não deu certo'); return; }
    const linha = document.getElementById('cs-ab-' + id);
    if (linha) linha.remove();
    csRotuloAbertos(document.querySelectorAll('#cs-abertos [id^="cs-ab-"]').length);
  } catch (e) { alert('falhou: ' + e.message); }
}

// Fila "Aguardando Bárbara": ela aprova ou recusa; aprovado volta para a Marcelly fazer e marcar feito.
async function csAbrirAprovacoes() {
  const box = document.getElementById('cs-apv');
  if (!box.hidden) { box.hidden = true; return; }
  document.getElementById('cs-abertos').hidden = true;
  box.hidden = false;
  box.innerHTML = '<div style="font-size:12px;color:var(--text-sec)">carregando...</div>';
  try {
    const r = await fetch('/api/casos?aprovacoes=1');
    if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
    const d = await r.json();
    const lista = (d.aprovacoes || []).filter(a => a.status !== 'feito' && a.status !== 'recusado')
      .concat((d.aprovacoes || []).filter(a => a.status === 'feito' || a.status === 'recusado').slice(0, 8));
    // Escalada da fila (13/11/2026): cliente sem resposta da equipe há mais de 3 horas úteis aparece aqui também
    await filaVerificar(true);
    const atrasados = ((_fila && _fila.itens) || []).filter(i => i.vencido);
    // Estornos no nome dela (13/11/2026): primeiro, porque só ela resolve
    // o que já está como pedido de aprovação pendente aparece lá embaixo, com aprovar e recusar: não repete aqui
    const comPedido = new Set(lista.filter(a => a.status === 'pendente' || a.status === 'aprovado').map(a => String(a.caso_id)));
    // Detalhe completo (13/11/2026: resumo, forma de estorno, se a peça já voltou): lido só ao abrir este bloco
    let detalhe = {};
    try { const rd = await fetch('/api/casos?estornos=1'); if (rd.ok) for (const e of ((await rd.json()).estornos || [])) detalhe[e.caso_id] = e; } catch (_) {}
    const estornos = ((_fila && _fila.com_barbara) || []).filter(i => !comPedido.has(String(i.caso_id))).map(i => ({ ...i, ...(detalhe[i.caso_id] || {}) }));
    const reais = v => 'R$ ' + Number(v).toFixed(2).replace('.', ',');
    const blocoEst = estornos.length ? `<div style="padding:10px 12px;border:1px solid #fecaca;border-radius:10px;margin-bottom:10px;font-size:12.5px;background:#fff">
        <b style="color:#b91c1c">Estornos com você (${estornos.length})</b>
        ${estornos.map(i => `<div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid #fde2e2">
          <div style="flex:1;line-height:1.5">
            <div><b>${csEsc(i.cliente)}</b>${i.pedido ? ' · ' + csEsc(String(i.pedido)) : ''} · caso ${i.caso_id}${i.tipo ? ` · <span style="color:var(--text-sec)">${csEsc(i.tipo)}</span>` : ''}</div>
            <div style="color:var(--text-sec)">${csEsc(i.resumo || i.decidir || '')}</div>
            <div><b>Valor:</b> ${i.valor ? reais(i.valor) : 'conferir'} <span style="color:var(--text-ter)">${csEsc(i.valor_origem || '')}</span></div>
            <div><b>Como estornar:</b> ${csEsc(i.forma || 'carregando...')} <span style="color:var(--text-ter)">${csEsc(i.porque || '')}${i.pagamento ? ' · ' + csEsc(i.pagamento) : ''}</span></div>
            <div style="${i.peca && i.peca_ok === false ? 'color:#b91c1c;font-weight:600' : ''}"><b>Peça:</b> ${i.peca && i.peca_ok === false ? '⚠ ' : ''}${csEsc(i.peca || 'carregando...')}${i.peca && i.peca_ok === false ? '. Não estornar antes de a peça chegar' : ''}</div>
            ${(i.frenet || []).length ? `<div><b>Frenet:</b> ${i.frenet.map(csEsc).join(' · ')}</div>` : ''}
          </div>
          <button class="btn-outline" style="font-size:11px;padding:3px 10px;flex-shrink:0" onclick="csAbrirConversa('${String(i.wa_id || '').replace(/\D/g, '')}')">Abrir conversa</button></div>`).join('')}
      </div>` : '';
    const blocoAtr = atrasados.length ? `<div style="padding:10px 12px;border:1px solid #fecaca;border-radius:10px;margin-bottom:10px;font-size:12.5px;background:rgba(254,226,226,.6)">
        <b style="color:#b91c1c">A equipe passou do prazo (${atrasados.length})</b>
        ${atrasados.map(i => i.tipo === 'conferir' ? `<div style="display:flex;gap:8px;align-items:center;padding:4px 0">
          <span style="flex:1">${csEsc(i.cliente)}${i.pedido ? ' · #' + csEsc(String(i.pedido).replace('#', '')) : ''} · ${filaHoras(i.horas)} úteis · com ${csEsc(i.responsavel)}<br><span style="color:var(--text-sec)">${csEsc(i.ultima || '')}</span></span>
          <button class="btn-outline" style="font-size:11px;padding:3px 10px" onclick="abrirTrocas(null)">Abrir trocas</button></div>` : `<div style="display:flex;gap:8px;align-items:center;padding:4px 0">
          <span style="flex:1">${csEsc(i.cliente)}${i.pedido ? ' · #' + csEsc(String(i.pedido).replace('#', '')) : ''} · caso ${i.caso_id} · ${filaHoras(i.horas)} úteis sem resposta · com ${csEsc(i.responsavel)}<br><span style="color:var(--text-sec)">"${csEsc(String(i.ultima || '').slice(0, 120))}"</span></span>
          <button class="btn-outline" style="font-size:11px;padding:3px 10px" onclick="csAbrirConversa('${String(i.wa_id).replace(/\D/g, '')}')">Abrir conversa</button></div>`).join('')}
      </div>` : '';
    if (!lista.length) { box.innerHTML = (blocoEst + blocoAtr) || '<div style="font-size:12px;color:var(--text-ter)">Nada esperando a Bárbara.</div>'; return; }
    const cor = { pendente: '#dc2626', aprovado: '#0891b2', recusado: 'var(--text-ter)', feito: '#16a34a' };
    box.innerHTML = blocoEst + blocoAtr + lista.map(a => `
      <div style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;font-size:12.5px;background:rgba(255,255,255,.6)">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:baseline">
          <b>${csEsc(a.categoria)}${a.valor != null ? ' R$ ' + Number(a.valor).toFixed(2).replace('.', ',') : ''}</b>
          <span>${csEsc(a.cliente || '')}${a.pedido ? ' · #' + csEsc(a.pedido) : ''}${a.caso_id ? ' · caso ' + a.caso_id : ''}</span>
          <span style="color:${cor[a.status] || 'inherit'};font-weight:700">${csEsc(a.status)}</span>
          <span style="color:var(--text-ter)">${csEsc((a.criado_em || '').slice(0, 10))}</span>
        </div>
        <div style="margin-top:4px">${csEsc(a.motivo)}</div>
        ${a.nota ? `<div style="margin-top:4px;color:var(--text-sec)">Bárbara: ${csEsc(a.nota)}</div>` : ''}
        ${a.status === 'pendente' ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">
          <input id="nota-${a.id}" placeholder="nota (opcional)" style="flex:1;min-width:140px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;font-size:12px">
          <button class="btn-primary" style="font-size:11px;padding:4px 12px" onclick="csDecidir('${a.id}','aprovado')">Aprovar</button>
          <button class="btn-outline" style="font-size:11px;padding:4px 12px" onclick="csDecidir('${a.id}','recusado')">Recusar</button></div>` : ''}
        ${a.status === 'aprovado' ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">
          <input id="nota-${a.id}" placeholder="o que foi feito (ex. estorno no MP)" style="flex:1;min-width:140px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;font-size:12px">
          <button class="btn-primary" style="font-size:11px;padding:4px 12px" onclick="csMarcarFeito('${a.id}')">Marcar como feito</button></div>` : ''}
      </div>`).join('');
  } catch (e) { box.innerHTML = `<div style="font-size:12px;color:#b91c1c">falhou: ${csEsc(e.message)}</div>`; }
}

async function csPostAprovacao(corpo) {
  const r = await fetch('/api/casos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  if (r.status === 401 || r.status === 403) { sessaoExpirou(); return; }
  const d = await r.json().catch(() => ({}));
  if (d.so_leitura) alert('Modo só leitura: nada foi gravado. Na versão liberada ' + (d.simulacao || '') + '.');
  else if (!d.ok) alert(d.erro || 'não deu certo');
  document.getElementById('cs-apv').hidden = true;
  await csAbrir();
  csAbrirAprovacoes();
}

function csDecidir(id, decisao) {
  if (!confirm(decisao === 'aprovado' ? 'Aprovar este pedido?' : 'Recusar este pedido?')) return;
  const nota = (document.getElementById('nota-' + id) || {}).value || '';
  csPostAprovacao({ acao: 'decidir', id, decisao, nota });
}

function csMarcarFeito(id) {
  const nota = (document.getElementById('nota-' + id) || {}).value || '';
  if (!nota.trim()) { alert('Escreva o que foi feito (ex. estorno no Mercado Pago de R$ 120).'); return; }
  csPostAprovacao({ acao: 'feito', id, nota });
}

// ── SAC ──────────────────────────────────────────────────────────────────────
// ─── LISTAS COMPARTILHADAS (SAC, TROCAS, DEVOLUÇÕES) ─────────────────────────
//
// POR QUE ISTO EXISTE: sac, retorno e estorno são listas que o SAC e a Expedição
// preenchem AO MESMO TEMPO, cada uma no seu aparelho. Cada alteração gravava o array
// INTEIRO na mesma chave: quem salvasse por último apagava o item que a outra tinha
// acabado de incluir. A equipe relatou nos dias 08 e 09/09/2026 ("estou tentando por os
// pedidos do sac e da wati na lista mas não está indo") e voltou a usar a lista de papel.
//
// Agora a gravação mescla por id: o que veio da nuvem, o que está neste aparelho e o
// que a pessoa acabou de digitar viram uma lista só. Item excluído entra em `removidos`
// para não ressuscitar pela nuvem, e edição do MESMO item é resolvida pelo carimbo
// `atualizado_em` — a mais recente vence.
const LISTA_REMOVIDO_DIAS = 90; // tempo que um id excluído fica barrado

function carimbarItem(t) {
  if (t) t.atualizado_em = new Date().toISOString();
  return t;
}

function mesclarListas(campo, ...fontes) {
  const quando = it => it.atualizado_em || it.criado_em || '';
  const removidos = new Map();
  const porId = new Map();
  fontes.forEach(f => {
    if (!f) return;
    (f.removidos || []).forEach(r => {
      if (!r || !r.id) return;
      if (!removidos.has(r.id) || String(r.em) > String(removidos.get(r.id))) removidos.set(r.id, r.em);
    });
    (Array.isArray(f[campo]) ? f[campo] : []).forEach(it => {
      if (!it || !it.id) return;
      const atual = porId.get(it.id);
      if (!atual || quando(it) >= quando(atual)) porId.set(it.id, it);
    });
  });
  const corte = new Date(Date.now() - LISTA_REMOVIDO_DIAS * 86400000).toISOString();
  const listaRemovidos = [...removidos]
    .filter(([, em]) => String(em) > corte)   // poda: id velho não precisa mais ser barrado
    .map(([id, em]) => ({ id, em }));
  const barrado = new Set(listaRemovidos.map(r => r.id));
  const base = fontes[fontes.length - 1] || {};
  return {
    ...base,
    [campo]: [...porId.values()].filter(it => !barrado.has(it.id)),
    removidos: listaRemovidos,
    updated_at: new Date().toISOString(),
  };
}

// Grava mesclando com a nuvem. Devolve a lista final, ou null se não deu para mesclar.
async function salvarListaCompartilhada(chave, campo, cfgDigitado) {
  const daNuvem = await carregarNuvem(chave);
  const local = loadLocal('vc:' + chave);
  // Leitura falhou (undefined): grava o que a pessoa digitou em vez de perder o trabalho.
  // A fila de pendentes segura a chave até a nuvem confirmar.
  if (daNuvem === undefined) { await salvarNuvem(chave, cfgDigitado); return null; }
  const final = mesclarListas(campo, daNuvem, local, cfgDigitado);
  saveLocal('vc:' + chave, final);
  await salvarNuvem(chave, final);
  return final;
}

function sacGetConfig() {
  return loadLocal('vc:sac') || { tickets: [], updated_at: null };
}

// Pedidos marcados como urgentes (pelo Assistente, ou os antigos da tela do SAC) que ainda não foram resolvidos.
// A tela do SAC e o CRM saíram em 30/10/2026 (Bárbara): o selo URGENTE agora aparece nos cards PRONTOS PARA ENVIO
// e PEDIDOS PARADOS, onde a expedição já olha, e some sozinho quando o pedido é enviado.
function sacUrgentes() {
  const m = new Map();
  for (const t of sacGetConfig().tickets || []) {
    const n = String(t.pedido || '').replace(/\D/g, '');
    if (n && t.urgente && t.status !== 'resolvido') m.set(n, t);
  }
  return m;
}
const urgenteDoPedido = (urg, numero) => urg.get(String(numero || '').replace(/\D/g, ''));
// O escape é próprio: não existe `esc` global (cada tela declara o seu dentro da função), e
// o selo chamava um que não estava no escopo. Em 02/11/2026 o primeiro pedido urgente parado
// (#8956) derrubava renderPedidosParados no meio e o card PRONTOS PARA ENVIO ficava em branco.
const escSelo = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
const seloUrgente = t => t
  ? `&nbsp;<span title="${escSelo(t.caso || 'cliente com ocorrência')}" style="font-size:9px;font-weight:700;background:#b91c1c;color:#fff;border-radius:3px;padding:1px 6px;letter-spacing:0.03em;vertical-align:middle">URGENTE</span>`
  : '';
// ── Vendas pelo WhatsApp (rascunhos da Shopify) ───────────────────────────────
// Pedido da dona no grupo Sac/Expedição (11/09/2026): "criar uma aba vendas da Marcelly,
// puxar os pedidos criados em rascunho; não puxar os de R$ 0 (são trocas)". Só leitura:
// nada aqui grava no Supabase, a fonte é /api/shopify-rascunhos.
const fmtBRL = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Comissão da Marcelly sobre as vendas por WhatsApp: 5% do total do mês, sem as trocas de
// R$ 0 (definido pela dona em 11/09/2026). Calculado aqui, não na planilha.
// Só entra venda PAGA (01/10/2026): link aberto e pedido aguardando pagamento ficam de fora,
// porque setembro pagou comissão sobre 4 links que as clientes nunca pagaram.
const VND_COMISSAO = 0.05;
// Rascunhos que NÃO são venda da Marcelly (a dona marca na aba). Em 11/09/2026 a Marcelly
// apontou 3 de setembro que não fez (#D2737, #D2738, #D2745); a Shopify não diz quem criou o
// rascunho, então a exceção é marcada à mão e fica guardada na nuvem (chave vendas-comissao).
const VND_EXCL_KEY = 'vendas-comissao';
function vndExcluidos() {
  const cfg = loadLocal('vc:' + VND_EXCL_KEY) || { excluidos: [] };
  return Array.isArray(cfg.excluidos) ? cfg.excluidos : [];
}
function vndEstaFora(id) { return vndExcluidos().some(e => String(e.id) === String(id)); }
function vndClicouRascunho(id) {
  const r = ((window._vndUltimo || {}).rascunhos || []).find(x => String(x.id) === String(id));
  if (!r) return;
  const fora = vndEstaFora(id);
  const msg = fora
    ? `${r.numero} (${r.cliente}) está fora da comissão da Marcelly.\n\nVoltar a contar?`
    : `Tirar ${r.numero} (${r.cliente}, ${fmtBRL(r.valor)}) da comissão da Marcelly?\n\nUse só quando a venda não foi dela.`;
  if (confirm(msg)) vndToggleComissao(id);
}
function vndToggleComissao(id) {
  const cfg = loadLocal('vc:' + VND_EXCL_KEY) || { excluidos: [] };
  if (!Array.isArray(cfg.excluidos)) cfg.excluidos = [];
  const i = cfg.excluidos.findIndex(e => String(e.id) === String(id));
  if (i >= 0) {
    cfg.excluidos.splice(i, 1);
    cfg.removidos = [...(cfg.removidos || []), { id: String(id), em: new Date().toISOString() }]; // senão a mesclagem traz de volta
  } else {
    const r = ((window._vndUltimo || {}).rascunhos || []).find(x => String(x.id) === String(id)) || {};
    cfg.excluidos.push({ id: String(id), numero: r.numero || '', cliente: r.cliente || '', valor: r.valor || 0,
                         criado_em: r.criado_em || '', atualizado_em: new Date().toISOString() });
  }
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:' + VND_EXCL_KEY, cfg);
  salvarListaCompartilhada(VND_EXCL_KEY, 'excluidos', cfg).then(() => { if (window._vndUltimo) vndRender(window._vndUltimo); }).catch(() => {});
  if (window._vndUltimo) vndRender(window._vndUltimo);
}
function vndPeriodo() {
  const el = document.getElementById('vnd-mes');
  const hoje = new Date();
  const mes = (el && /^\d{4}-\d{2}$/.test(el.value)) ? el.value : `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
  if (el && !el.value) el.value = mes;
  const [y, m] = mes.split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  return { desde: `${mes}-01`, ate: `${mes}-${String(ultimo).padStart(2, '0')}` };
}
async function vndCarregar() {
  const st = document.getElementById('vnd-status');
  const { desde, ate } = vndPeriodo();
  if (st) st.textContent = 'buscando na Shopify...';
  try {
    const r = await fetch(`/api/shopify-rascunhos?desde=${desde}&ate=${ate}`, { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok || d.erro) throw new Error(d.erro || ('HTTP ' + r.status));
    vndRender(d);
    if (st) st.textContent = 'atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    if (st) st.textContent = 'não deu para ler a Shopify agora (' + (e.message || 'erro') + ')';
  }
}
function vndRender(d) {
  window._vndUltimo = d;
  const esc = v => String(v || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lista = d.rascunhos || [];
  const contam = lista.filter(r => !vndEstaFora(r.id));
  const fora   = lista.filter(r =>  vndEstaFora(r.id));
  const vndPaga = r => !!(r.pedido && r.pedido.pago && !r.pedido.cancelado);
  const pagas      = contam.filter(vndPaga);
  const naoPagas   = contam.filter(r => !vndPaga(r));
  const totalContam = pagas.reduce((s, r) => s + (r.valor || 0), 0);
  const totalAberto = naoPagas.reduce((s, r) => s + (r.valor || 0), 0);
  const totalFora   = fora.reduce((s, r) => s + (r.valor || 0), 0);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('vnd-qtd', pagas.length);
  set('vnd-total', fmtBRL(totalContam));
  set('vnd-medio', fmtBRL(pagas.length ? totalContam / pagas.length : 0));
  set('vnd-abertos', naoPagas.length);
  set('vnd-comissao', fmtBRL(totalContam * VND_COMISSAO));
  const notas = [];
  if (d.ocultos_zero) notas.push(`${d.ocultos_zero} rascunho${d.ocultos_zero > 1 ? 's' : ''} de R$ 0 (troca${d.ocultos_zero > 1 ? 's' : ''}) não entra${d.ocultos_zero > 1 ? 'm' : ''} na conta.`);
  if (naoPagas.length) notas.push(`${naoPagas.length} ${naoPagas.length > 1 ? 'links ainda não foram pagos' : 'link ainda não foi pago'} (${fmtBRL(totalAberto)}) e não ${naoPagas.length > 1 ? 'entram' : 'entra'} no total nem na comissão até a cliente pagar.`);
  if (fora.length) notas.push(`${fora.length} não ${fora.length > 1 ? 'são' : 'é'} venda da Marcelly e ${fora.length > 1 ? 'ficam' : 'fica'} fora (${fmtBRL(totalFora)}): ${fora.map(r => r.numero).join(', ')}.`);
  set('vnd-nota', notas.join(' '));
  const situacao = r => {
    if (r.status === 'aberto') return '<span style="color:#b45309;font-weight:700">Rascunho aberto</span>';
    if (!r.pedido) return 'Concluído';
    const p = r.pedido;
    if (p.cancelado) return `<span style="color:#b91c1c">Pedido ${esc(p.numero || '')} cancelado</span>`;
    const partes = [`Pedido <strong>${esc(p.numero || '')}</strong>`];
    partes.push(p.pago ? '<span style="color:#15803d">pago</span>' : '<span style="color:#b45309">aguardando pagamento</span>');
    if (p.enviado) partes.push('<span style="color:#15803d">enviado</span>');
    return partes.join(' · ');
  };
  const rows = lista.map(r => { const ehFora = vndEstaFora(r.id); return `<tr style="${ehFora ? 'opacity:.5' : ''}">
      <td style="padding:5px 4px;white-space:nowrap">${new Date(r.criado_em).toLocaleDateString('pt-BR')}</td>
      <td style="padding:5px 4px;font-weight:700;white-space:nowrap;cursor:pointer" onclick="vndClicouRascunho('${r.id}')" title="${ehFora ? 'fora da comissão da Marcelly (clique para voltar a contar)' : 'clique para tirar da comissão da Marcelly'}">${esc(r.numero)}${ehFora ? ' <span style="font-size:10px;font-weight:600;color:#b91c1c">não é dela</span>' : ''}</td>
      <td style="padding:5px 4px">${esc(r.cliente || '(sem nome)')}</td>
      <td style="padding:5px 4px;color:var(--text-sec)">${esc((r.itens || []).map(i => `${i.qtd}× ${i.titulo}${i.variante ? ' (' + i.variante + ')' : ''}`).join(', '))}</td>
      <td style="padding:5px 4px;text-align:right;white-space:nowrap;font-weight:700">${fmtBRL(r.valor)}</td>
      <td style="padding:5px 4px;white-space:nowrap">${situacao(r)}</td>
    </tr>`; }).join('');
  const tb = document.getElementById('vnd-tbody');
  if (tb) tb.innerHTML = rows || '<tr><td colspan="6" style="text-align:center;color:var(--text-ter);padding:14px">Nenhuma venda em rascunho neste mês.</td></tr>';
}

// ── Retorno (Troca) ───────────────────────────────────────────────────────────
function retGetConfig() {
  return loadLocal('vc:retorno') || { itens: [], updated_at: null };
}
function retSalvar(cfg) {
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:retorno', cfg);
  clearTimeout(window._retSaveTimer);
  window._retSaveTimer = setTimeout(() => {
    salvarListaCompartilhada('retorno', 'itens', cfg)
      .then(final => { if (final) retRender(); })
      .catch(() => {});
  }, 900);
}
// Busca o pedido na Shopify (debounced) e mostra os itens com checkbox pra marcar o(s) que está(ão) na troca.
function retBuscarPedido() {
  const numero = (document.getElementById('ret-pedido').value || '').trim();
  const preview = document.getElementById('ret-pedido-preview');
  clearTimeout(window._retBuscaTimer);
  if (!numero) { preview.style.display = 'none'; preview.innerHTML = ''; return; }
  window._retBuscaTimer = setTimeout(async () => {
    preview.style.display = '';
    preview.innerHTML = 'buscando pedido...';
    try {
      const res = await fetch(`/api/shopify-pedido-lookup?numero=${encodeURIComponent(numero)}`);
      const d = await res.json();
      if (document.getElementById('ret-pedido').value.trim() !== numero) return;
      if (!d.encontrado) { preview.innerHTML = '<span style="color:var(--text-ter)">Pedido não encontrado.</span>'; return; }
      window._retItensAtuais = d.itens || [];
      const itensHtml = (d.itens || []).map((i, idx) => `
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;padding:2px 0">
          <input type="checkbox" onchange="retTrocaToggle()" data-ret-troca="${idx}">
          ${i.qtd}× ${i.titulo}${i.variante ? ' (' + i.variante + ')' : ''}
        </label>`).join('');
      preview.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:6px 16px;align-items:baseline">
          <strong>${d.numero}</strong>
          <span>${d.cliente || '(sem nome)'}</span>
        </div>
        <div style="margin-top:4px">${itensHtml || '<span style="color:var(--text-ter)">(sem itens)</span>'}</div>
        ${(d.itens || []).length ? '<div style="font-size:11px;color:var(--text-ter);margin-top:2px">marque a(s) peça(s) que fazem parte da troca</div>' : ''}`;
      const clienteEl = document.getElementById('ret-cliente');
      if (d.cliente && clienteEl && !clienteEl.value) clienteEl.value = d.cliente;
    } catch (e) {
      preview.innerHTML = '<span style="color:#dc2626">Erro ao buscar pedido.</span>';
    }
  }, 500);
}
// Monta "Produtos" a partir das peças marcadas na prévia do pedido.
function retTrocaToggle() {
  const marcados = Array.from(document.querySelectorAll('[data-ret-troca]:checked'))
    .map(el => window._retItensAtuais[parseInt(el.dataset.retTroca)])
    .filter(Boolean);
  const produtosEl = document.getElementById('ret-produtos');
  if (!produtosEl) return;
  if (marcados.length === 0) { produtosEl.value = ''; return; }
  produtosEl.value = marcados.map(i => `${i.titulo}${i.variante ? ' (' + i.variante + ')' : ''}`).join(', ');
}
function retAdd() {
  const pedido      = (document.getElementById('ret-pedido').value || '').trim();
  const cliente     = (document.getElementById('ret-cliente').value || '').trim();
  const produtos    = (document.getElementById('ret-produtos').value || '').trim();
  const obs         = (document.getElementById('ret-obs').value || '').trim();
  const codigo      = (document.getElementById('ret-codigo').value || '').trim();
  const logReversa  = (document.getElementById('ret-logistica-reversa').value || '').trim();
  if (!cliente || !produtos) { alert('Preencha ao menos o cliente e os produtos.'); return; }
  const cfg = retGetConfig();
  cfg.itens.push({ id: 'ret' + Date.now(), pedido, cliente, produtos, obs, codigo_reenvio: codigo, codigo_logistica_reversa: logReversa, chegou_reversa: false, data_chegada_reversa: '', status: 'pendente', criado_em: new Date().toISOString() });
  retSalvar(cfg);
  retRender();
  ['ret-pedido', 'ret-cliente', 'ret-produtos', 'ret-obs', 'ret-codigo', 'ret-logistica-reversa'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('ret-pedido-preview').style.display = 'none';
  document.getElementById('ret-pedido').focus();
}
function retChegouReversaToggle(id) {
  const cfg = retGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  carimbarItem(t);
  t.chegou_reversa = !t.chegou_reversa;
  retSalvar(cfg);
}
// Data em que a peça chegou dos Correios (logística reversa). Preencher a data marca "chegou"; limpar desmarca.
function retDataReversa(id, value) {
  const cfg = retGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  carimbarItem(t);
  t.data_chegada_reversa = value || '';
  t.chegou_reversa = !!value;
  retSalvar(cfg);
  atdSyncViews();
}
function retToggle(id) {
  const cfg = retGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  carimbarItem(t);
  t.status = (t.status === 'resolvido') ? 'pendente' : 'resolvido';
  t.resolvido_em = (t.status === 'resolvido') ? new Date().toISOString() : null;
  retSalvar(cfg);
  atdSyncViews();
}
function retEdit(id, campo, val) {
  const cfg = retGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  carimbarItem(t);
  t[campo] = val;
  retSalvar(cfg);
}
function retDel(id, confirmado) {
  if (!confirmado && !confirm('Excluir esse registro de troca?')) return;
  const cfg = retGetConfig();
  cfg.itens = cfg.itens.filter(x => x.id !== id);
  // sem isto a mesclagem traria o item de volta pela nuvem
  cfg.removidos = [...(cfg.removidos || []), { id, em: new Date().toISOString() }];
  retSalvar(cfg);
  atdSyncViews();
}

// Puxa da Shopify as trocas solicitadas (devolução com exchangeLineItems — cliente pediu
// outra peça em vez do dinheiro) e adiciona as que ainda não estão na lista.
async function retSincronizarShopify() {
  await atdImportarPortal();
  const statusEl = document.getElementById('atd-ret-sync-status');
  if (statusEl) statusEl.textContent = 'buscando trocas na Shopify...';
  try {
    const res = await fetch('/api/shopify-devolucoes-pendentes');
    const d = await res.json();
    if (!d.trocas) { if (statusEl) statusEl.textContent = 'erro ao buscar trocas da Shopify'; return; }
    const cfg = retGetConfig();
    const existentes = new Set(cfg.itens.map(t => t.shopify_id).filter(Boolean));
    let novos = 0;
    d.trocas.forEach(tr => {
      if (existentes.has(tr.id)) return; // já importado antes — não duplica nem sobrescreve
      cfg.itens.push({
        id: 'ret' + Date.now() + Math.random().toString(36).slice(2, 6),
        shopify_id: tr.id,
        cliente: tr.cliente || '',
        data: tr.data ? new Date(tr.data).toLocaleDateString('pt-BR') : '',
        produtos: `${tr.produtos} → troca por ${tr.troca_por}`,
        obs: `Pedido ${tr.pedido}${tr.motivo ? ' — ' + tr.motivo : ''}`,
        codigo_reenvio: '',
        status: 'pendente',
        criado_em: new Date().toISOString(),
      });
      novos++;
    });
    if (novos > 0) { retSalvar(cfg); retRender(); }
    if (statusEl) statusEl.textContent = novos > 0 ? `${novos} troca${novos > 1 ? 's' : ''} nova${novos > 1 ? 's' : ''} importada${novos > 1 ? 's' : ''} da Shopify` : 'sincronizado — nenhuma troca nova';
  } catch (e) {
    if (statusEl) statusEl.textContent = 'erro ao buscar trocas da Shopify';
  }
}
const RET_TAMANHOS = ['PP', 'P', 'M', 'G', 'GG'];
// Faixas de envelhecimento (tempo na fila aguardando resolução) — quanto mais tempo, tom mais forte.
// bg = fundo da LINHA nas listas (fundo branco liso). cardBg = fundo do CARD no Kanban, mais
// forte (o card é vidro fosco, então tint fraco some) — mesma cor, alpha maior.
const RET_BUCKETS = [
  { min: 14, label: '🔴 Crítico · 14+ dias na fila', bg: 'rgba(255,59,48,.30)', cardBg: 'rgba(255,59,48,.26)',  bar: '#ff3b30', bold: true },
  { min: 7,  label: '🔴 Atrasado · 7 a 13 dias',      bg: 'rgba(255,59,48,.15)', cardBg: 'rgba(255,59,48,.16)',  bar: '#ff3b30', bold: false },
  { min: 4,  label: '🟠 Atenção · 4 a 6 dias',        bg: 'rgba(255,149,0,.14)', cardBg: 'rgba(255,149,0,.20)',  bar: '#ff9500', bold: false },
  { min: 2,  label: '🟡 Recente · 2 a 3 dias',        bg: 'rgba(255,204,0,.10)', cardBg: 'rgba(255,204,0,.20)',  bar: '#ffcc00', bold: false },
  { min: 0,  label: '⚪ Novo · hoje / ontem',          bg: '',                    cardBg: '',                     bar: 'var(--border)', bold: false },
];
function retDiasNaFila(t) {
  // Prefere a data real da solicitação/pedido (campo `data`, DD/MM/YYYY) — o criado_em costuma
  // ser a data do cadastro em massa no sistema, que não reflete o tempo real de espera.
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t.data || '');
  if (m) {
    const ms = Date.now() - new Date(+m[3], +m[2] - 1, +m[1]).getTime();
    if (!isNaN(ms)) return Math.max(0, Math.floor(ms / 86400000));
  }
  if (!t.criado_em) return 0;
  const ms = Date.now() - new Date(t.criado_em).getTime();
  return isNaN(ms) ? 0 : Math.max(0, Math.floor(ms / 86400000));
}
function retBucket(dias) {
  return RET_BUCKETS.find(b => dias >= b.min) || RET_BUCKETS[RET_BUCKETS.length - 1];
}
function retRowHtml(t, esc, bg, bold, dias) {
  const resolvido = t.status === 'resolvido';
  const obsVal = t.obs || '';
  const obsCustom = (obsVal && !RET_TAMANHOS.includes(obsVal)) ? `<option value="${esc(obsVal)}" selected>${esc(obsVal)}</option>` : '';
  const obsOptions = RET_TAMANHOS.map(s => `<option value="${s}" ${obsVal === s ? 'selected' : ''}>${s}</option>`).join('');
  const badge = (!resolvido && dias >= 2) ? `<div><span style="display:inline-block;margin-top:2px;font-size:10px;font-weight:700;color:#fff;background:${retBucket(dias).bar};border-radius:4px;padding:1px 5px">${dias} dias na fila</span></div>` : '';
  const trStyle = resolvido ? 'opacity:0.5' : (bg ? `background:${bg};${bold ? 'font-weight:600;' : ''}` : '');
  return `
    <tr style="${trStyle}">
      <td style="padding:4px;text-align:center;vertical-align:middle"><input type="checkbox" ${resolvido ? 'checked' : ''} onchange="retToggle('${t.id}')" title="marcar como resolvido"></td>
      <td style="padding:4px;vertical-align:middle"><input value="${esc(t.cliente)}" oninput="retEdit('${t.id}','cliente',this.value)" style="width:100%;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px;${resolvido ? 'text-decoration:line-through' : ''}">${t.pedido ? `<div style="font-size:10px;color:var(--text-ter);margin-top:2px">pedido ${esc(t.pedido)}</div>` : ''}${badge}</td>
      <td style="padding:4px;vertical-align:middle"><input value="${esc(t.produtos)}" oninput="retEdit('${t.id}','produtos',this.value)" style="width:100%;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px"></td>
      <td style="padding:4px;vertical-align:middle"><select onchange="retEdit('${t.id}','obs',this.value)" style="width:100%;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px">
        <option value="" ${!obsVal ? 'selected' : ''}>—</option>
        ${obsCustom}
        ${obsOptions}
      </select></td>
      <td style="padding:4px;vertical-align:middle">${revCampoHtml('retorno', t, `<input value="${esc(t.codigo_logistica_reversa)}" oninput="retEdit('${t.id}','codigo_logistica_reversa',this.value)" placeholder="${esc(revStatus('retorno', t).txt)}" title="${esc(revStatus('retorno', t).txt)}" style="width:100%;min-width:0;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px">`)}</td>
      <td style="padding:4px;text-align:center;vertical-align:middle"><input type="date" value="${t.data_chegada_reversa || ''}" onchange="retDataReversa('${t.id}',this.value)" onclick="try{this.showPicker()}catch(e){}" title="clique para abrir o calendário — data em que a peça chegou dos Correios (logística reversa)" style="cursor:pointer;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px;${t.chegou_reversa ? 'background:rgba(52,199,89,.12)' : ''}"></td>
      <td style="padding:4px;vertical-align:middle"><input value="${esc(t.codigo_reenvio)}" oninput="retEdit('${t.id}','codigo_reenvio',this.value)" style="width:100%;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px"></td>
      <td style="padding:4px;text-align:center;vertical-align:middle"><button onclick="retDel('${t.id}')" title="excluir" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:15px">×</button></td>
    </tr>`;
}
function retRender() {
  if (!document.getElementById('ret-tbody')) return; // a lista saiu da aba TROCAS em 19/10/2026 (o quadro mostra tudo)
  const cfg = retGetConfig();
  const mostrarResolvidos = document.getElementById('ret-mostrar-resolvidos')?.checked;
  const esc = v => (v || '').replace(/"/g, '&quot;');
  // Pendentes: agrupados por tempo na fila, mais antigos (tom mais forte) primeiro.
  const pendentes = cfg.itens
    .filter(t => t.status !== 'resolvido')
    .map(t => ({ t, dias: retDiasNaFila(t) }))
    .sort((a, b) => b.dias - a.dias);
  let html = '';
  let lastBucket = null;
  pendentes.forEach(({ t, dias }) => {
    const b = retBucket(dias);
    if (b.label !== lastBucket) {
      lastBucket = b.label;
      const n = pendentes.filter(x => retBucket(x.dias).label === b.label).length;
      html += `<tr><td colspan="8" style="padding:9px 6px 4px;border-left:3px solid ${b.bar};background:${b.bg || 'transparent'}"><span style="font-size:11px;font-weight:700;color:var(--text-sec);text-transform:uppercase;letter-spacing:.3px">${b.label} · ${n}</span></td></tr>`;
    }
    html += retRowHtml(t, esc, b.bg, b.bold, dias);
  });
  if (mostrarResolvidos) {
    const resolvidos = cfg.itens
      .filter(t => t.status === 'resolvido')
      .sort((a, b) => (b.criado_em || '').localeCompare(a.criado_em || ''));
    if (resolvidos.length) {
      html += `<tr><td colspan="8" style="padding:9px 6px 4px"><span style="font-size:11px;font-weight:700;color:var(--text-ter);text-transform:uppercase;letter-spacing:.3px">✅ Resolvidos · ${resolvidos.length}</span></td></tr>`;
      resolvidos.forEach(t => { html += retRowHtml(t, esc, '', false, retDiasNaFila(t)); });
    }
  }
  document.getElementById('ret-tbody').innerHTML = html ||
    '<tr><td colspan="8" style="text-align:center;color:var(--text-ter);font-size:12px;padding:12px">Nenhum registro ' + (mostrarResolvidos ? '' : 'pendente') + '.</td></tr>';
  const total = cfg.itens.filter(t => t.status !== 'resolvido').length;
  const totalEl = document.getElementById('ret-total-pendentes');
  if (totalEl) totalEl.textContent = total + ' pendente' + (total === 1 ? '' : 's');
}

// ── Estorno (Devolução) ───────────────────────────────────────────────────────
function estGetConfig() {
  return loadLocal('vc:estorno') || { itens: [], updated_at: null };
}
function estSalvar(cfg) {
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:estorno', cfg);
  clearTimeout(window._estSaveTimer);
  window._estSaveTimer = setTimeout(() => {
    salvarListaCompartilhada('estorno', 'itens', cfg)
      .then(final => { if (final) { estRender(); if (document.getElementById('canc-board')) cancRender(); } })
      .catch(() => {});
  }, 900);
}
function estAdd() {
  const cliente = (document.getElementById('atd-est-cliente').value || '').trim();
  const pecas   = (document.getElementById('atd-est-pecas').value || '').trim();
  const valor   = parseFloat((document.getElementById('atd-est-valor').value || '0').replace(',', '.')) || 0;
  const codigo  = (document.getElementById('atd-est-codigo').value || '').trim();
  const data    = (document.getElementById('atd-est-data').value || '').trim();
  const motivo  = (document.getElementById('atd-est-motivo').value || '').trim();
  if (!cliente || !pecas) { alert('Preencha ao menos o cliente e as peças.'); return; }
  const cfg = estGetConfig();
  cfg.itens.push({ id: 'est' + Date.now(), cliente, pecas, valor, codigo_devolucao: codigo, data, motivo, criado_em: new Date().toISOString() });
  estSalvar(cfg);
  estRender();
  ['atd-est-cliente', 'atd-est-pecas', 'atd-est-valor', 'atd-est-codigo', 'atd-est-data', 'atd-est-motivo'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('atd-est-cliente').focus();
}
function estEdit(id, campo, val) {
  const cfg = estGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return;
  carimbarItem(t);
  t[campo] = (campo === 'valor') ? (parseFloat(String(val).replace(',', '.')) || 0) : val;
  estSalvar(cfg);
  // Sem re-render a cada tecla (mataria o foco do input e, com ordenação ativa, a linha
  // trocaria de posição no meio da digitação) — mesmo padrão do retEdit. Só o total atualiza.
  if (campo === 'valor') {
    const total = cfg.itens.reduce((s, x) => s + (x.valor || 0), 0);
    const totalEl = document.getElementById('atd-est-total-valor');
    if (totalEl) totalEl.textContent = 'R$ ' + total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}
function estDel(id, confirmado) {
  if (!confirmado && !confirm('Excluir esse registro de devolução?')) return;
  const cfg = estGetConfig();
  cfg.itens = cfg.itens.filter(x => x.id !== id);
  // sem isto a mesclagem traria o item de volta pela nuvem
  cfg.removidos = [...(cfg.removidos || []), { id, em: new Date().toISOString() }];
  estSalvar(cfg);
  atdSyncViews();
}

// Puxa da Shopify as devoluções solicitadas (ainda não processadas) e adiciona as que
// ainda não estão na lista (não sobrescreve o que já foi editado manualmente).
async function estSincronizarShopify() {
  await atdImportarPortal();
  const statusEl = document.getElementById('atd-est-sync-status');
  if (statusEl) statusEl.textContent = 'buscando devoluções na Shopify...';
  try {
    const res = await fetch('/api/shopify-devolucoes-pendentes');
    const d = await res.json();
    if (!d.devolucoes) { if (statusEl) statusEl.textContent = 'erro ao buscar devoluções da Shopify'; return; }
    const cfg = estGetConfig();
    const existentes = new Set(cfg.itens.map(t => t.shopify_id).filter(Boolean));
    let novos = 0;
    d.devolucoes.forEach(dv => {
      if (existentes.has(dv.id)) return; // já importado antes — não duplica nem sobrescreve
      cfg.itens.push({
        id: 'est' + Date.now() + Math.random().toString(36).slice(2, 6),
        shopify_id: dv.id,
        cliente: dv.cliente || '',
        pecas: `${dv.peca} — pedido ${dv.pedido}`,
        valor: dv.valor || 0,
        codigo_devolucao: dv.codigo_devolucao || '',
        data: dv.data ? new Date(dv.data).toLocaleDateString('pt-BR') : '',
        motivo: dv.motivo + (dv.motivo_nota ? ' — ' + dv.motivo_nota : ''),
        criado_em: new Date().toISOString(),
      });
      novos++;
    });
    if (novos > 0) { estSalvar(cfg); estRender(); }
    if (statusEl) statusEl.textContent = novos > 0 ? `${novos} devolução${novos > 1 ? 'ões' : ''} nova${novos > 1 ? 's' : ''} importada${novos > 1 ? 's' : ''} da Shopify` : 'sincronizado — nenhuma devolução nova';
  } catch (e) {
    if (statusEl) statusEl.textContent = 'erro ao buscar devoluções da Shopify';
  }
}
// ── Reversa pela Frenet (robô do notebook, 19/10/2026) ────────────────────────
// "pedir reversa" grava o item em `reversas-pedido`; o robô (frete-frenet/robo-etiquetas.mjs) monta
// a reversa a partir da etiqueta de ida e deixa no carrinho da Frenet (NÃO paga). Depois que a
// equipe paga, o robô gera o código (os Correios mandam o e-mail à cliente) e grava em
// `reversas-resultado`; aqui o código entra sozinho no campo da linha.
// Código que começa com # é o nome da devolução na Shopify (#9250-R1), não código dos Correios.
const REV_SERVICO_PADRAO = '03301'; // PAC Reverso
function revNumeroPedido(lista, t) {
  if (lista === 'retorno') return String(t.pedido || '').trim();
  const m = /pedido\s+(#?\d+)/i.exec(t.pecas || '');
  return m ? m[1] : '';
}
function revCodigoAtual(lista, t) {
  const c = String((lista === 'retorno' ? t.codigo_logistica_reversa : t.codigo_devolucao) || '').trim();
  return c && !c.startsWith('#') ? c : '';
}
function revPecas(lista, t) {
  const txt = String((lista === 'retorno' ? t.produtos : t.pecas) || '').split(/ → | — /)[0];
  return txt.split(/,\s*(?=\d+×)/).map(x => {
    const m = /^(\d+)×\s*(.+)$/.exec(x.trim());
    const qtd = m ? +m[1] : 1;
    return { nome: (m ? m[2] : x).trim().slice(0, 60), qtd, preco: lista === 'estorno' && t.valor ? Math.round(t.valor / qtd * 100) / 100 : null };
  }).filter(x => x.nome);
}
function revStatus(lista, t) {
  {
    // Robô cuidando sozinho do código vencido e da reversa travada (13/11/2026): o cartão mostra o que está acontecendo
    const r0 = ((loadLocal('vc:reversas-resultado') || {}).itens || {})[lista + ':' + t.id];
    if (r0 && r0.status === 'renovar') return { txt: 'robô: o código venceu sem postagem, cancelou a etiqueta e está gerando outro', pode: false, cor: '#b45309' };
    if (r0 && r0.desistiu) return { txt: 'robô: ' + r0.desistiu, pode: false, cor: '#dc2626' };
    if (r0 && r0.comum && r0.travada && r0.status === 'carrinho') return { txt: 'robô: a Frenet travou a reversa, montou etiqueta comum e paga com o saldo', pode: false, cor: '#b45309' };
  }
  if (!revNumeroPedido(lista, t) || revCodigoAtual(lista, t)) return { txt: '', pode: false };
  // Peça que já voltou ou caso resolvido não precisa de reversa: o botão ali faria a equipe pagar
  // uma reversa à toa (visto no print de 19/10/2026: Aline #8672 com "chegou" 04/09 e o caminhão).
  if (t.chegou_reversa || t.data_chegada_reversa || t.status === 'resolvido' || (lista === 'estorno' && estConcluida(t))) return { txt: '', pode: false };
  const id = lista + ':' + t.id;
  const res = loadLocal('vc:reversas-resultado') || {};
  const r = (res.itens || {})[id];
  const ped = ((loadLocal('vc:reversas-pedido') || {}).itens || []).find(x => x.id === id);
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  // Sem etiqueta de ida na Frenet o robô monta etiqueta comum (06/11/2026): depois de paga, o PDF vai no chat da cliente
  if (r && r.status === 'carrinho' && r.comum) return { txt: `etiqueta comum ${r.servico || ''} ${reais(r.preco)} no carrinho da Frenet: pagar, baixar o PDF e mandar no chat da cliente`, pode: false, cor: '#b45309' };
  if (r && r.status === 'carrinho') return { txt: `${r.servico || 'reversa'} ${reais(r.preco)} no carrinho da Frenet: falta pagar`, pode: false, cor: '#b45309' };
  // A Frenet só libera a reversa depois de registrar a entrega da ida; o robô tenta de novo a cada 30 min (28/10/2026)
  if (r && r.status === 'aguardando') return { txt: 'robô: esperando a Frenet liberar a reversa (registra a entrega primeiro), tenta de novo sozinho', pode: false, cor: '#b45309' };
  if (r && r.status === 'erro' && !(ped && String(ped.pedido_em) > String(r.em))) return { txt: 'robô: ' + r.erro, pode: true, cor: '#dc2626' };
  if (ped && Date.now() - new Date(ped.pedido_em).getTime() < 72 * 3600000) return { txt: res.aviso ? 'robô: ' + res.aviso : 'reversa na fila do robô', pode: false, cor: 'var(--text-ter)' };
  return { txt: '', pode: true };
}
function revCampoHtml(lista, t, inputHtml) {
  const st = revStatus(lista, t);
  const botao = st.pode
    ? `<button onclick="revPedir('${lista}','${t.id}')" title="Pedir reversa na Frenet: o robô monta a reversa a partir da etiqueta de envio e deixa no carrinho para pagar" style="flex:0 0 auto;background:none;border:1px solid var(--border);border-radius:5px;cursor:pointer;color:var(--gold-dark);padding:0 6px;height:28px"><i class="ti ti-truck-return"></i></button>`
    : '';
  const marca = st.cor ? `<i class="ti ti-point-filled" title="${(st.txt || '').replace(/"/g, '&quot;')}" style="color:${st.cor};flex:0 0 auto"></i>` : '';
  return `<div style="display:flex;align-items:center;gap:4px">${inputHtml}${marca}${botao}</div>`;
}
async function revPedir(lista, itemId) {
  const t = (lista === 'retorno' ? retGetConfig() : estGetConfig()).itens.find(x => x.id === itemId);
  if (!t) return;
  const numero = revNumeroPedido(lista, t);
  if (!numero) { alert('Esta linha não tem número de pedido.'); return; }
  const agora = new Date().toISOString();
  const cfg = loadLocal('vc:reversas-pedido') || { itens: [], removidos: [] };
  const id = lista + ':' + itemId;
  cfg.itens = (cfg.itens || []).filter(x => x.id !== id);
  cfg.itens.push({ id, lista, item_id: itemId, numero, pecas: revPecas(lista, t), servico: REV_SERVICO_PADRAO, pedido_em: agora, atualizado_em: agora });
  saveLocal('vc:reversas-pedido', cfg);
  atdSyncViews();
  try { await salvarListaCompartilhada('reversas-pedido', 'itens', cfg); } catch (e) {}
}
// Código que o robô trouxe entra no campo da linha (só se o campo ainda não tiver código dos Correios)
function revAplicarCodigos() {
  const itens = (loadLocal('vc:reversas-resultado') || {}).itens || {};
  const prontos = Object.entries(itens).filter(([, r]) => r && r.status === 'codigo' && r.codigo);
  if (!prontos.length) return 0;
  const cfgRet = retGetConfig(), cfgEst = estGetConfig();
  let nRet = 0, nEst = 0;
  prontos.forEach(([id, r]) => {
    const lista = id.slice(0, id.indexOf(':')), itemId = id.slice(id.indexOf(':') + 1);
    const cfg = lista === 'retorno' ? cfgRet : lista === 'estorno' ? cfgEst : null;
    const t = cfg && cfg.itens.find(x => x.id === itemId);
    // Código renovado pelo robô (o anterior venceu sem postagem, 13/11/2026): troca o velho pelo novo
    if (!t || (revCodigoAtual(lista, t) && !(r.anterior_codigo && revCodigoAtual(lista, t) === r.anterior_codigo))) return;
    carimbarItem(t);
    if (lista === 'retorno') { t.codigo_logistica_reversa = r.codigo; nRet++; } else { t.codigo_devolucao = r.codigo; nEst++; }
  });
  if (nRet) { retSalvar(cfgRet); retRender(); }
  if (nEst) { estSalvar(cfgEst); estRender(); }
  return nRet + nEst;
}

// ── Vale-troca: crédito na loja (19/10/2026) ──────────────────────────────────
// Quem escolheu crédito na loja cai na DEVOLUÇÃO. Regras da Bárbara: o vale sai quando a peça
// CHEGA, vale 90 dias, é no valor pago e a Marcelly manda no WhatsApp. A linha anda por
// botões, um de cada vez: chegou → gerar vale (cupom na Shopify, /api/vale-troca) →
// copiar mensagem → enviado (fecha a linha). Dinheiro de volta segue como antes.
function valeEhCredito(t) { return t.forma === 'credito' || /^cr[ée]dito na loja/i.test(String(t.motivo || '')); }
function valeEtapa(t) {
  if (t.vale_enviado_em) return 'enviado';
  if (t.credito_lancado_em) return t.credito_msg ? 'gerado' : 'enviado'; // crédito lançado; WhatsApp pendente = copiar
  if (t.vale_codigo) return 'gerado';
  if (t.chegou_em) return 'chegou';
  return 'esperando';
}
function valeAcaoHtml(t, ids = t.id, total = t.valor) {
  if (!valeEhCredito(t)) return '';
  const e = valeEtapa(t);
  const css = 'flex:0 0 auto;white-space:nowrap;font-size:11px;font-weight:600;background:#fff;border:1px solid var(--border);border-radius:5px;cursor:pointer;color:var(--gold-dark);padding:0 7px;height:28px';
  const b = (fn, ico, txt, tit) => `<button onclick="${fn}('${ids}', this)" title="${tit}" style="${css}"><i class="ti ${ico}"></i> ${txt}</button>`;
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  if (e === 'esperando') return b('valeChegou', 'ti-package-import', 'chegou', 'A peça chegou aqui: libera o vale');
  // 22/10/2026: o crédito é SALDO na conta da cliente (não mais cupom de uso único). A equipe
  // confere a peça e um clique lança o saldo, cria o cadastro se preciso e avisa a cliente.
  if (e === 'chegou') return b('valeCredito', 'ti-coin', 'conferido, lançar crédito', `Depois de conferir a peça: lança ${reais(total)} de saldo na conta da cliente, válido por 90 dias`);
  if (e === 'gerado') return (t.credito_lancado_em ? b('valeCreditoAviso', 'ti-brand-whatsapp', 'mandar', 'Manda o aviso do crédito pelo WhatsApp da loja (fora das 24 h vai pelo modelo aprovado)') : '')
    + b('valeCopiar', 'ti-copy', 'copiar msg', t.credito_lancado_em ? 'O WhatsApp não saiu sozinho: copia a mensagem do crédito para mandar' : `Copia a mensagem com o vale ${t.vale_codigo} para mandar no WhatsApp`)
    + b('valeEnviado', 'ti-check', 'enviado', 'Marcar que o vale já foi mandado para a cliente');
  const ate = t.vale_ate ? new Date(t.vale_ate).toLocaleDateString('pt-BR') : '';
  return `<span title="vale enviado em ${new Date(t.vale_enviado_em).toLocaleDateString('pt-BR')}, válido até ${ate}" style="flex:0 0 auto;font-size:11px;font-weight:600;color:#3aa76d;white-space:nowrap"><i class="ti ti-ticket"></i> ${t.vale_codigo}</span>`;
}
function valeAlterar(id, fn) {
  const cfg = estGetConfig();
  const t = cfg.itens.find(x => x.id === id); if (!t) return null;
  carimbarItem(t);
  fn(t);
  estSalvar(cfg);
  atdSyncViews();
  return t;
}
// ids: uma peça ou as peças do card agrupado, separadas por vírgula (11/11/2026)
const valeIds = ids => String(ids || '').split(',').filter(Boolean);
function valeChegou(ids) {
  for (const id of valeIds(ids)) valeAlterar(id, t => { t.chegou_em = new Date().toISOString(); if (!t.etapa || t.etapa === 'novo') { t.etapa = 'andamento'; t.etapa_em = t.chegou_em; } });
}
async function valeGerar(id, btn) {
  const t = estGetConfig().itens.find(x => x.id === id); if (!t) return;
  const pedido = revNumeroPedido('estorno', t);
  if (!pedido) { alert('Esta linha não tem número de pedido: o vale precisa do pedido para saber quem é a cliente.'); return; }
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> gerando...'; }
  try {
    const r = await fetch('/api/vale-troca', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pedido, item_id: id, valor: t.valor, cliente: t.cliente }) });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.erro || 'HTTP ' + r.status);
    valeAlterar(id, x => { Object.assign(x, { vale_codigo: j.codigo, vale_valor: j.valor, vale_ate: j.ate, vale_msg: j.mensagem, vale_gerado_em: new Date().toISOString() }); });
  } catch (e) {
    alert('Não consegui gerar o vale: ' + e.message);
    atdSyncViews();
  }
}
// Peças da mesma solicitação (card agrupado): UM crédito com a soma e um aviso só para a cliente
async function valeCredito(ids, btn) {
  const ts = valeIds(ids).map(id => estGetConfig().itens.find(x => x.id === id)).filter(Boolean);
  const t = ts[0]; if (!t) return;
  const pedido = revNumeroPedido('estorno', t);
  if (!pedido) { alert('Esta linha não tem número de pedido: o crédito precisa do pedido para saber quem é a cliente.'); return; }
  const reais = v => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const total = Math.round(ts.reduce((s, x) => s + (Number(x.valor) || 0), 0) * 100) / 100;
  if (!confirm(`${ts.length > 1 ? 'As ' + ts.length + ' peças já foram conferidas' : 'A peça já foi conferida'} (sem uso, sem lavagem, com etiqueta)?

Vai entrar ${reais(total)} de saldo na conta de ${t.cliente || 'a cliente'}, válido por 90 dias.`)) return;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> lançando...'; }
  try {
    const r = await fetch('/api/vale-troca', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'credito', pedido, item_id: t.id, valor: total, cliente: t.cliente, pecas: t.pecas,
      itens: ts.map(x => ({ item_id: x.id, valor: x.valor, pecas: x.pecas })) }) });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.erro || 'HTTP ' + r.status);
    const agora = new Date().toISOString();
    for (const x0 of ts) valeAlterar(x0.id, x => {
      Object.assign(x, { credito_lancado_em: x.credito_lancado_em || agora, credito_valor: ts.length > 1 ? x.valor : (j.valor || x.valor), credito_ate: j.ate || x.credito_ate || null, conferido_em: x.conferido_em || agora });
      if (j.whatsapp && j.whatsapp.enviado) x.credito_whatsapp_em = agora;
      if (j.ja_existia || (j.whatsapp && j.whatsapp.enviado)) { delete x.credito_msg; x.vale_enviado_em = x.vale_enviado_em || agora; x.etapa = 'concluido'; x.etapa_em = agora; }
      else x.credito_msg = j.mensagem; // WhatsApp fora das 24 h: a Marcelly copia e manda
    });
  } catch (e) {
    alert('Não consegui lançar o crédito: ' + e.message);
    atdSyncViews();
  }
}
// 11/11/2026: o crédito da Bianca #9065 ficou no "copiar msg" porque ela estava fora das 24 h. Com o
// modelo credito_loja_conferido_v1 aprovado, o aviso sai por aqui sem lançar o crédito de novo.
async function valeCreditoAviso(ids, btn) {
  const ts = valeIds(ids).map(id => estGetConfig().itens.find(x => x.id === id)).filter(x => x && x.credito_lancado_em);
  const t = ts[0]; if (!t) return;
  const total = Math.round(ts.reduce((s, x) => s + (Number(x.credito_valor || x.valor) || 0), 0) * 100) / 100;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> mandando...'; }
  try {
    const r = await fetch('/api/vale-troca', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'credito_aviso', pedido: revNumeroPedido('estorno', t), item_id: t.id, valor: total, ate: t.credito_ate, cliente: t.cliente, pecas: ts.map(x => x.pecas).filter(Boolean).join('; ') }) });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.erro || 'HTTP ' + r.status);
    if (!(j.whatsapp && j.whatsapp.enviado)) throw new Error(j.whatsapp && j.whatsapp.motivo === 'fora_da_janela' ? 'o modelo do crédito ainda não foi aprovado pela Meta, copie a mensagem' : 'a Meta recusou, copie a mensagem');
    const quando = new Date().toISOString();
    for (const x0 of ts) valeAlterar(x0.id, x => { x.credito_whatsapp_em = quando; });
    valeEnviado(ids);
  } catch (e) {
    alert('O aviso não saiu: ' + e.message);
    atdSyncViews();
  }
}
async function valeCopiar(ids, btn) {
  const t0 = estGetConfig().itens.find(x => x.id === valeIds(ids)[0]); if (!t0) return;
  const t = { ...t0, vale_msg: t0.credito_msg || t0.vale_msg }; if (!t.vale_msg) return;
  try { await navigator.clipboard.writeText(t.vale_msg); if (btn) btn.innerHTML = '<i class="ti ti-check"></i> copiada'; }
  catch (e) { prompt('Copie a mensagem:', t.vale_msg); }
}
function valeEnviado(ids) {
  for (const id of valeIds(ids)) valeAlterar(id, t => { t.vale_enviado_em = new Date().toISOString(); delete t.credito_msg; t.etapa = 'concluido'; t.etapa_em = t.vale_enviado_em; });
}

// ── Rastreio da devolução da troca (20/10/2026) ───────────────────────────────
// O robô do notebook confere de hora em hora (8h às 20h) os códigos das trocas em aberto na Frenet
// e grava `rastreio-trocas`. Regras da Bárbara: entregue → o cartão vai sozinho para "Chegou"
// (a equipe ainda confere); 2 dias antes do código vencer sem postagem, laranja; vencido,
// vermelho. Nada vai para a cliente. Chegada marcada à mão nunca é mexida.
function trcRastreio(t, lista = 'retorno') {
  const r = loadLocal('vc:rastreio-trocas');
  return (r && r.itens && r.itens[lista + ':' + t.id]) || null;
}
function trcVencimento(t, agora = Date.now(), lista = 'retorno') {
  const r = trcRastreio(t, lista);
  if (!r || r.postado || !r.vence_em) return null;
  const falta = new Date(r.vence_em).getTime() - agora;
  const dia = new Date(r.vence_em).toLocaleDateString('pt-BR');
  if (falta < 0) return { cor: '#dc2626', txt: `código venceu em ${dia} sem postagem` };
  if (falta <= 2 * 86400000) return { cor: '#e0892b', txt: `código vence em ${dia} e ainda não foi postado` };
  return null;
}
function revAplicarRastreio() {
  const r = loadLocal('vc:rastreio-trocas');
  if (!r || !r.itens) return 0;
  const cfg = retGetConfig();
  let n = 0;
  cfg.itens.forEach(t => {
    const x = r.itens['retorno:' + t.id];
    if (!x || !x.entregue || t.data_chegada_reversa || t.status === 'resolvido') return;
    const d = new Date(x.entregue_em || Date.now());
    carimbarItem(t);
    t.data_chegada_reversa = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    t.chegou_reversa = true;
    t.chegada_por_rastreio = true;
    n++;
  });
  if (n) { retSalvar(cfg); atdSyncViews(); }
  // Devolução (20/10/2026): o robô grava a chave 'estorno:<id>'; entregue marca chegou_em, a equipe confere
  const cfgE = estGetConfig();
  let nE = 0;
  cfgE.itens.forEach(t => {
    const x = r.itens['estorno:' + t.id];
    if (!x || !x.entregue || t.chegou_em || estConcluida(t)) return;
    carimbarItem(t);
    t.chegou_em = x.entregue_em || new Date().toISOString();
    t.chegada_por_rastreio = true;
    if (!t.etapa || t.etapa === 'novo') { t.etapa = 'andamento'; t.etapa_em = t.chegou_em; }
    nE++;
  });
  if (nE) { estSalvar(cfgE); atdSyncViews(); }
  return n + nE;
}

// ── Portal de trocas da cliente (/trocas, 19/10/2026) ─────────────────────────
// A cliente pede sozinha, sem login, e cada pedido vira uma linha `troca-portal:<pedido>-<ts>`
// no vc_modelos (quem grava é /api/trocas-portal). Aqui essas linhas viram itens das listas:
// troca por tamanho/cor → TROCA; crédito na loja e dinheiro de volta → DEVOLUÇÃO.
// O id do item é derivado da linha (portal-<pedido>-<ts>-<n>), então importar de novo não
// duplica, e o que a equipe excluir fica nos `removidos` e não volta.
const PORTAL_PREFIXO = 'troca-portal:';
function portalParaListas(docs) {
  const ret = [], est = [];
  const dataBR = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('pt-BR'); };
  (docs || []).forEach(doc => {
    if (!doc || !doc.id || !String(doc.id).startsWith(PORTAL_PREFIXO)) return;
    (doc.itens || []).forEach((it, n) => {
      const id = 'portal-' + doc.id.slice(PORTAL_PREFIXO.length) + '-' + n;
      const peca = `${it.qtd}× ${it.titulo}${it.variante ? ' (' + it.variante + ')' : ''}`;
      const motivo = it.motivo + (it.obs ? ' · ' + it.obs : '');
      const base = { id, portal_id: doc.id, protocolo: doc.protocolo || '', cliente: doc.cliente || '', data: dataBR(doc.criado_em), criado_em: doc.criado_em };
      if (it.tipo === 'troca') {
        const tam = String(it.nova_variante || '').split('/').pop().trim();
        ret.push({
          ...base,
          ...portalPedidoTroca(doc),
          pedido: doc.pedido || '',
          produtos: `${peca} → troca por ${it.nova_variante} · motivo: ${motivo}`,
          obs: RET_TAMANHOS.includes(tam) ? tam : '',
          codigo_reenvio: '', codigo_logistica_reversa: '', chegou_reversa: false, data_chegada_reversa: '',
          status: 'pendente',
        });
      } else {
        est.push({
          ...base,
          forma: it.tipo, // 'credito' | 'devolucao'
          pecas: `${peca} — pedido ${doc.pedido || ''}`,
          valor: Math.round((Number(it.valor_unit) || 0) * (Number(it.qtd) || 1) * 100) / 100,
          codigo_devolucao: '',
          motivo: (it.tipo === 'credito' ? 'Crédito na loja' : 'Dinheiro de volta') + ' · ' + motivo,
        });
      }
    });
  });
  return { ret, est };
}
// Pedido de troca de R$ 0 que o portal criou na Shopify (ou o erro, se ela falhou na hora)
function portalPedidoTroca(doc) {
  const pt = doc && doc.pedido_troca;
  return {
    pedido_troca: pt && pt.name ? pt.name : '',
    pedido_troca_id: pt && pt.id ? pt.id : '',
    erro_pedido_troca: !pt && doc && doc.erro_pedido_troca ? doc.erro_pedido_troca : '',
  };
}
// Linha já importada recebe o pedido de troca que nasceu depois (o "criar" da aba TROCAS)
function portalAtualizarPedidoTroca(cfg, novos) {
  const porId = new Map(novos.map(it => [it.id, it]));
  let n = 0;
  (cfg.itens || []).forEach(t => {
    const novo = porId.get(t.id);
    if (!novo || !novo.pedido_troca_id || t.pedido_troca_id) return;
    t.pedido_troca = novo.pedido_troca; t.pedido_troca_id = novo.pedido_troca_id; t.erro_pedido_troca = '';
    t.atualizado_em = new Date().toISOString();
    n++;
  });
  return n;
}
// Acrescenta só o que ainda não está na lista nem foi excluído. Devolve quantos entraram.
function portalAcrescentar(cfg, novos) {
  const tem = new Set([...(cfg.itens || []).map(t => t.id), ...(cfg.removidos || []).map(r => r && r.id)]);
  let n = 0;
  novos.forEach(it => { if (!tem.has(it.id)) { cfg.itens.push(it); n++; } });
  return n;
}
let _portalImportando = null;
function atdImportarPortal() {
  if (_portalImportando) return _portalImportando;
  _portalImportando = (async () => {
    const url = `${SUPABASE_URL}/rest/v1/vc_modelos?id=like.${encodeURIComponent(PORTAL_PREFIXO + '*')}&select=dados&order=updated_at.desc&limit=300`;
    // (o pedido de troca é gravado na mesma linha logo depois do envio; por isso a ordem é por updated_at)
    const res = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, cache: 'no-store' });
    if (!res.ok) return 0;
    const docs = (await res.json()).map(r => r.dados);
    const { ret, est } = portalParaListas(docs);
    const cfgRet = retGetConfig(), cfgEst = estGetConfig();
    const nRet = portalAcrescentar(cfgRet, ret) + portalAtualizarPedidoTroca(cfgRet, ret), nEst = portalAcrescentar(cfgEst, est);
    if (nRet) { retSalvar(cfgRet); retRender(); }
    if (nEst) { estSalvar(cfgEst); estRender(); }
    try { const d = await carregarNuvem('reversas-resultado'); if (d) saveLocal('vc:reversas-resultado', d); revAplicarCodigos(); } catch (e) {}
    try { const d = await carregarNuvem('rastreio-trocas'); if (d) saveLocal('vc:rastreio-trocas', d); revAplicarRastreio(); } catch (e) {}
    return nRet + nEst;
  })().catch(() => 0).finally(() => { _portalImportando = null; });
  return _portalImportando;
}
function estConcluida(t) { return t.status === 'resolvido' || t.etapa === 'concluido'; }
// Tempo na fila da DEVOLUÇÃO: usa a data real da solicitação (campo `data`, DD/MM/YYYY) —
// o `criado_em` é a data do import em massa (13/07), que zeraria o tempo de espera real.
// Lê a data digitada. Aceita "DD/MM/AAAA" (formato do import da Shopify) e também
// "DD/MM" — que é o formato que o próprio placeholder do campo sugere ("ex.: 03/08") e
// era lido como data vazia: o registro manual perdia o tempo de fila e caía no fim da
// ordenação por data. Sem ano, assume o ano corrente; se cair no futuro, o anterior.
function estDataMs(valor) {
  const s = String(valor || '').trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]).getTime();
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) {
    const ano = new Date().getFullYear();
    const ts = new Date(ano, +m[2] - 1, +m[1]).getTime();
    return ts > Date.now() + 86400000 ? new Date(ano - 1, +m[2] - 1, +m[1]).getTime() : ts;
  }
  return null;
}
function estDiasNaFila(t) {
  const ms = estDataMs(t.data);
  if (ms !== null && !isNaN(ms)) return Math.max(0, Math.floor((Date.now() - ms) / 86400000));
  return retDiasNaFila(t);
}
function estRowHtml(t, bg, bold, dias) {
  const esc = v => (v || '').replace(/"/g, '&quot;');
  const concl = estConcluida(t);
  // O selo de fila fica na coluna DATA, ao lado da data: embaixo do nome ele deixava a
  // linha com duas alturas e os campos das outras colunas desencontrados.
  const badge = (!concl && dias >= 2) ? `<span class="est-fila" style="background:${retBucket(dias).bar}">${dias} dias</span>` : '';
  // "10/07" (lançada à mão) e "19/10/2026" (Shopify) aparecem no mesmo formato.
  const ms = estDataMs(t.data);
  const dataTxt = (ms !== null && !isNaN(ms)) ? new Date(ms).toLocaleDateString('pt-BR') : (t.data || '');
  const trStyle = concl ? 'opacity:0.5' : (bg ? `background:${bg};${bold ? 'font-weight:600;' : ''}` : '');
  return `
    <tr style="${trStyle}">
      <td><input value="${esc(t.cliente)}" oninput="estEdit('${t.id}','cliente',this.value)"></td>
      <td><input value="${esc(t.pecas)}" title="${esc(t.pecas)}" oninput="estEdit('${t.id}','pecas',this.value)"></td>
      <td><input class="est-valor" type="number" step="0.01" value="${t.valor}" oninput="estEdit('${t.id}','valor',this.value)"></td>
      <td>${revCampoHtml('estorno', t, `<input value="${esc(t.codigo_devolucao)}" oninput="estEdit('${t.id}','codigo_devolucao',this.value)" placeholder="${esc(revStatus('estorno', t).txt)}" title="${esc(revStatus('estorno', t).txt)}">`)}</td>
      <td><div class="est-data"><span>${esc(dataTxt)}</span>${badge}</div></td>
      <td><div style="display:flex;align-items:center;gap:4px"><input value="${esc(t.motivo)}" title="${esc(t.motivo)}" oninput="estEdit('${t.id}','motivo',this.value)">${valeAcaoHtml(t)}</div></td>
      <td class="est-acao"><button onclick="estDel('${t.id}')" title="excluir">×</button></td>
    </tr>`;
}
// Ordenação por coluna (clique no cabeçalho): 1º clique asc, 2º desc, 3º volta à visão padrão (fila).
let estSort = null; // { campo, dir: 1 | -1 }
function estOrdenar(campo) {
  if (estSort && estSort.campo === campo) estSort = estSort.dir === 1 ? { campo, dir: -1 } : null;
  else estSort = { campo, dir: 1 };
  estRender();
}
function estChaveOrdenacao(t, campo) {
  if (campo === 'valor') return t.valor || 0;
  if (campo === 'data') {
    const ms = estDataMs(t.data);
    return ms === null ? '' : ms;
  }
  return String(t[campo] || '').trim().toLowerCase();
}
function estComparar(a, b) {
  const va = estChaveOrdenacao(a, estSort.campo), vb = estChaveOrdenacao(b, estSort.campo);
  // Vazios sempre no fim, independente da direção.
  if (va === '' && vb !== '') return 1;
  if (vb === '' && va !== '') return -1;
  const cmp = (typeof va === 'number' && typeof vb === 'number') ? va - vb : String(va).localeCompare(String(vb), 'pt-BR');
  return cmp * estSort.dir;
}
function estAtualizarSetas() {
  document.querySelectorAll('#atd-sub-estorno th[data-sort]').forEach(th => {
    const s = th.querySelector('.est-arrow');
    if (s) s.textContent = (estSort && estSort.campo === th.dataset.sort) ? (estSort.dir === 1 ? '▲' : '▼') : '';
  });
}
function estRender() {
  if (!document.getElementById('atd-est-tbody')) return; // a lista saiu em 20/10/2026: o quadro da Devolução mostra tudo
  const cfg = estGetConfig();
  const pendentes = cfg.itens
    .filter(t => !estConcluida(t))
    .map(t => ({ t, dias: estDiasNaFila(t) }));
  let html = '';
  if (estSort) {
    // Visão ordenada por coluna: lista corrida (sem faixas), mantendo a cor de urgência por linha.
    pendentes.sort((a, b) => estComparar(a.t, b.t));
    pendentes.forEach(({ t, dias }) => {
      const b = retBucket(dias);
      html += estRowHtml(t, b.bg, b.bold, dias);
    });
  } else {
    // Visão padrão: primeiro as lançadas À MÃO no atendimento (não têm `shopify_id`),
    // depois as importadas da Shopify; dentro de cada grupo, da data MAIS RECENTE para a
    // mais antiga. A cor de urgência e o selo "N dias na fila" continuam por linha, então
    // dá para ver o que está crítico sem depender do agrupamento por tempo de fila.
    const grupos = [
      { label: 'Pelo portal de trocas', itens: pendentes.filter(x => x.t.portal_id) },
      { label: 'Inseridas manualmente', itens: pendentes.filter(x => !x.t.shopify_id && !x.t.portal_id) },
      { label: 'Importadas da Shopify', itens: pendentes.filter(x =>  x.t.shopify_id) },
    ];
    grupos.forEach(g => {
      if (!g.itens.length) return;
      // Sem data preenchida vai para o fim do grupo (empate resolve pelo tempo de fila).
      g.itens.sort((a, b) => {
        const da = estChaveOrdenacao(a.t, 'data'), db = estChaveOrdenacao(b.t, 'data');
        if (da === '' && db === '') return b.dias - a.dias;
        if (da === '') return 1;
        if (db === '') return -1;
        return db - da;
      });
      html += `<tr><td colspan="7" style="padding:9px 6px 4px;border-left:3px solid var(--border)"><span style="font-size:11px;font-weight:700;color:var(--text-sec);text-transform:uppercase;letter-spacing:.3px">${g.label} · ${g.itens.length}</span></td></tr>`;
      g.itens.forEach(({ t, dias }) => {
        const b = retBucket(dias);
        html += estRowHtml(t, b.bg, b.bold, dias);
      });
    });
  }
  const concluidas = cfg.itens
    .filter(estConcluida)
    .sort(estSort ? estComparar : ((a, b) => (b.criado_em || '').localeCompare(a.criado_em || '')));
  if (concluidas.length) {
    html += `<tr><td colspan="7" style="padding:9px 6px 4px"><span style="font-size:11px;font-weight:700;color:var(--text-ter);text-transform:uppercase;letter-spacing:.3px">✅ Concluídas · ${concluidas.length}</span></td></tr>`;
    concluidas.forEach(t => { html += estRowHtml(t, '', false, estDiasNaFila(t)); });
  }
  document.getElementById('atd-est-tbody').innerHTML = html ||
    '<tr><td colspan="7" style="text-align:center;color:var(--text-ter);font-size:12px;padding:12px">Nenhum registro de devolução.</td></tr>';
  const total = cfg.itens.reduce((s, t) => s + (t.valor || 0), 0);
  const totalEl = document.getElementById('atd-est-total-valor');
  if (totalEl) totalEl.textContent = 'R$ ' + total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  estAtualizarSetas();
}

// Sincroniza as 3 listas (SAC, Trocas, Devolução) + o quadro Kanban de uma vez. Todas leem o
// mesmo storage (vc:sac / vc:retorno / vc:estorno), então qualquer ação — resolver, mover
// etapa, marcar chegada, excluir — reflete na hora em TODAS as abas, esteja qual estiver visível.
function atdSyncViews() {
  try { if (document.getElementById('ret-tbody')) retRender(); } catch (e) {}
  try { if (document.getElementById('trc-board')) trcRender(); } catch (e) {}
  try { if (document.getElementById('dev-board')) devRender(); } catch (e) {}
  try { if (document.getElementById('canc-board')) cancRender(); } catch (e) {}
  try { if (document.getElementById('atd-est-tbody')) estRender(); } catch (e) {}
}

function finPopularMeses() {
  const sel = document.getElementById('fin-mes');
  if (sel.options.length) return;
  const nomes = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const hoje = new Date();
  for (let i = 0; i < 8; i++) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
    const val = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const o = document.createElement('option');
    o.value = val; o.textContent = nomes[d.getMonth()] + '/' + d.getFullYear();
    sel.appendChild(o);
  }
  // padrão: mês ATUAL (primeira opção) — a saúde financeira abre sempre no mês corrente
}

function finBuildParams(cfg, custos) {
  const t = cfg.taxas || { credito: 4.8, pix: 0, dinheiro: 0 };
  const mes = document.getElementById('fin-mes').value;
  window._finSubs = finGetSubs(cfg, mes);
  const row = (id, label, val, suf) => `<div style="display:flex;align-items:center;gap:8px;padding:4px 0">
    <label style="flex:1;font-size:13px;color:var(--text-sec)">${label}</label>
    <input id="${id}" type="number" step="0.01" value="${val}" oninput="finSalvarParam()" style="width:130px;text-align:right;padding:6px 8px;border:1px solid var(--border);border-radius:6px">
    <span style="font-size:12px;color:var(--text-ter);width:14px">${suf || ''}</span></div>`;
  const catRow = ([k, l]) => {
    const subs = window._finSubs[k] || [];
    const tem = subs.length > 0;
    const val = tem ? finSubsSum(subs).toFixed(2) : (custos[k] || 0);
    return `<div style="border-bottom:1px solid #f0ede8">
      <div style="display:flex;align-items:center;gap:6px;padding:4px 0">
        <button id="fin-chev-${k}" onclick="finToggleSub('${k}')" style="background:none;border:none;cursor:pointer;padding:2px;color:var(--text-ter);font-size:11px;width:18px;transition:transform 0.15s">▸</button>
        <label style="flex:1;font-size:13px;color:var(--text-sec);cursor:pointer" onclick="finToggleSub('${k}')">${l}${tem ? ` <span style="font-size:10px;color:var(--text-ter)">(${subs.length})</span>` : ''}</label>
        <input id="fin-c-${k}" type="number" step="0.01" value="${val}" ${tem ? 'readonly' : ''} oninput="finSalvarParam()" style="width:130px;text-align:right;padding:6px 8px;border:1px solid ${tem ? 'transparent' : 'var(--border)'};border-radius:6px;${tem ? 'background:transparent;font-weight:600;' : ''}">
        <span style="font-size:12px;color:var(--text-ter);width:14px">R$</span>
      </div>
      <div id="fin-sub-${k}" style="display:none;padding:2px 0 8px 24px">${finSubsHTML(k)}</div>
    </div>`;
  };
  document.getElementById('fin-params').innerHTML =
    `<div style="font-size:11px;font-weight:700;color:var(--text-ter);letter-spacing:0.05em;margin:2px 0 4px">TAXAS DE PAGAMENTO</div>` +
    row('fin-taxa-credito', 'Cartão de crédito', t.credito, '%') +
    row('fin-taxa-pix', 'Pix', t.pix, '%') +
    row('fin-taxa-dinheiro', 'Dinheiro / manual', t.dinheiro, '%') +
    `<div style="font-size:11px;font-weight:700;color:var(--text-ter);letter-spacing:0.05em;margin:12px 0 4px">CUSTOS DO MÊS</div>` +
    CUSTO_DEFS.map(catRow).join('');
}

function finSubsHTML(k) {
  const subs = window._finSubs[k] || [];
  return subs.map((s, i) => `<div style="display:flex;align-items:center;gap:6px;padding:2px 0">
      <input value="${String(s[0]).replace(/"/g, '&quot;')}" oninput="finSubEdit('${k}',${i},0,this.value)" style="flex:1;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px;color:var(--text-sec);min-width:0">
      <input type="number" step="0.01" value="${s[1]}" oninput="finSubEdit('${k}',${i},1,this.value)" style="width:104px;text-align:right;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px">
      <button onclick="finSubDel('${k}',${i})" title="Remover item" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:14px;width:18px;padding:0">×</button>
    </div>`).join('') +
    `<button onclick="finSubAdd('${k}')" style="background:none;border:1px dashed var(--border);border-radius:5px;cursor:pointer;color:var(--text-ter);font-size:11px;padding:3px 8px;margin-top:4px">+ adicionar item</button>`;
}

function finToggleSub(k) {
  const el = document.getElementById('fin-sub-' + k);
  const aberto = el.style.display !== 'none';
  el.style.display = aberto ? 'none' : '';
  document.getElementById('fin-chev-' + k).style.transform = aberto ? '' : 'rotate(90deg)';
}

function finSubRefresh(k) {
  document.getElementById('fin-sub-' + k).innerHTML = finSubsHTML(k);
  const inp = document.getElementById('fin-c-' + k);
  const subs = window._finSubs[k] || [];
  if (subs.length) {
    inp.value = finSubsSum(subs).toFixed(2);
    inp.readOnly = true;
    inp.style.border = '1px solid transparent'; inp.style.background = 'transparent'; inp.style.fontWeight = '600';
  } else {
    inp.readOnly = false;
    inp.style.border = '1px solid var(--border)'; inp.style.background = ''; inp.style.fontWeight = '';
  }
}

function finSubEdit(k, i, campo, val) {
  const s = (window._finSubs[k] || [])[i]; if (!s) return;
  s[campo] = campo === 1 ? (parseFloat(val) || 0) : val;
  if (campo === 1) document.getElementById('fin-c-' + k).value = finSubsSum(window._finSubs[k]).toFixed(2);
  finSalvarParam();
}

function finSubAdd(k) {
  window._finSubs[k] = window._finSubs[k] || [];
  window._finSubs[k].push(['Novo item', 0]);
  finSubRefresh(k);
  const el = document.getElementById('fin-sub-' + k);
  if (el.style.display === 'none') finToggleSub(k);
  finSalvarParam();
}

function finSubDel(k, i) {
  (window._finSubs[k] || []).splice(i, 1);
  finSubRefresh(k);
  finSalvarParam();
}

function finSalvarParam() {
  const cfg = finGetConfig();
  cfg.taxas = {
    credito: parseFloat(document.getElementById('fin-taxa-credito').value) || 0,
    pix: parseFloat(document.getElementById('fin-taxa-pix').value) || 0,
    dinheiro: parseFloat(document.getElementById('fin-taxa-dinheiro').value) || 0,
  };
  const mes = document.getElementById('fin-mes').value;
  const subs = window._finSubs || {};
  const c = {};
  CUSTO_DEFS.forEach(([k]) => {
    c[k] = (subs[k] && subs[k].length)
      ? Math.round(finSubsSum(subs[k]) * 100) / 100
      : (parseFloat(document.getElementById('fin-c-' + k).value) || 0);
  });
  cfg.meses = cfg.meses || {}; cfg.meses[mes] = c;
  cfg.subs = cfg.subs || {}; cfg.subs[mes] = subs;
  cfg.subsV = (cfg.subsV && typeof cfg.subsV === 'object') ? cfg.subsV : {};
  cfg.subsV[mes] = FIN_SUBS_VERSION;
  cfg.meta = (cfg.meta && typeof cfg.meta === 'object') ? cfg.meta : {};
  cfg.meta[mes] = Object.assign({}, cfg.meta[mes], { atualizado: new Date().toISOString() });
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:financeiro', cfg);
  clearTimeout(window._finSaveTimer);
  window._finSaveTimer = setTimeout(() => salvarNuvem('financeiro', cfg), 900);
  finRecompute();
  finUpdateStatus();
}

async function renderFinanceiro() {
  const mes = document.getElementById('fin-mes').value;
  const cfg = finGetConfig();
  const custos = (cfg.meses && cfg.meses[mes]) || finDefaults(mes);
  finBuildParams(cfg, custos);
  const load = document.getElementById('fin-loading');
  load.textContent = 'carregando Shopify…';
  try {
    const res = await fetch('/api/shopify-faturamento?mes=' + mes + '&t=' + Date.now());
    window._finFat = await res.json();
    load.textContent = '';
  } catch (e) {
    window._finFat = { vendas_totais: 0, por_gateway: {} };
    load.textContent = 'falha ao carregar Shopify';
  }
  await finPullMeta(mes);
  finRecompute();
  finUpdateStatus();
  mpRenderCard('fin-mp', mes); // conferência Mercado Pago (entradas/saídas reais do mês)
  finAplicarVendas(mes); // custo de produção das vendidas entra como despesa (tecido + facção)
}

// Puxa o gasto de tráfego do Meta (Marketing API) e mantém o subitem "Meta Ads (Facebook)" atualizado.
// Só atua no mês corrente (parcial); meses fechados mantêm o valor reconciliado pelo extrato.
async function finPullMeta(mes) {
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  if (mes !== mesAtual) return;
  try {
    const desde = mes + '-01';
    const ate = hoje.toISOString().slice(0, 10);
    const r = await fetch('/api/meta-insights?nivel=account&desde=' + desde + '&ate=' + ate + '&t=' + Date.now());
    const d = await r.json();
    const gasto = (d && d.total && typeof d.total.gasto === 'number') ? d.total.gasto : null;
    if (gasto == null) return;

    // Grava direto no mês "mes" (capturado no momento da chamada), nunca no mês
    // que estiver selecionado no dropdown no momento em que o fetch resolver —
    // evita salvar o gasto de um mês dentro de outro se o usuário trocar o mês
    // enquanto o fetch está em andamento.
    const cfgFin = finGetConfig();
    const subs = (cfgFin.subs && cfgFin.subs[mes]) ? cfgFin.subs[mes] : (finGetSubs(cfgFin, mes));
    subs.trafego = subs.trafego || [];
    const idx = subs.trafego.findIndex(s => /^meta ads/i.test(s[0]));
    if (idx >= 0) subs.trafego[idx][1] = gasto;
    else subs.trafego.unshift(['Meta Ads (Facebook)', gasto]);
    // Impostos sobre o gasto Meta (PIS/COFINS/ISS): não aparecem no gerenciador, mas saem
    // do caixa — taxa configurada na caixa de tráfego do Fluxo (padrão 12,15%).
    const _flxCfg = loadLocal('vc:fluxo_caixa');
    const pctImp = (_flxCfg && _flxCfg.trafegoCfg && typeof _flxCfg.trafegoCfg.impostoPct === 'number')
      ? _flxCfg.trafegoCfg.impostoPct : FLX_TRAFEGO_DEFAULT.impostoPct;
    const idxImp = subs.trafego.findIndex(s => /^impostos s\/ meta ads/i.test(s[0]));
    if (pctImp > 0) {
      const rotImp = 'Impostos s/ Meta Ads (' + String(pctImp).replace('.', ',') + '%)';
      const vImp = Math.round(gasto * pctImp) / 100;
      if (idxImp >= 0) { subs.trafego[idxImp][0] = rotImp; subs.trafego[idxImp][1] = vImp; }
      else subs.trafego.splice((idx >= 0 ? idx : 0) + 1, 0, [rotImp, vImp]);
    } else if (idxImp >= 0) {
      subs.trafego.splice(idxImp, 1);
    }
    cfgFin.subs = cfgFin.subs || {};
    cfgFin.subs[mes] = subs;
    cfgFin.subsV = cfgFin.subsV || {};
    cfgFin.subsV[mes] = FIN_SUBS_VERSION;
    cfgFin.meses = cfgFin.meses || {};
    cfgFin.meses[mes] = Object.assign({}, cfgFin.meses[mes], { trafego: Math.round(finSubsSum(subs.trafego) * 100) / 100 });
    cfgFin.meta = cfgFin.meta || {};
    cfgFin.meta[mes] = Object.assign({}, cfgFin.meta[mes], { atualizado: new Date().toISOString() });
    cfgFin.updated_at = new Date().toISOString();
    saveLocal('vc:financeiro', cfgFin);
    salvarNuvem('financeiro', cfgFin);

    // Só mexe na UI/estado em memória se o mês ainda em tela for o mesmo que acabou de ser atualizado.
    const mesNaTela = document.getElementById('fin-mes') && document.getElementById('fin-mes').value;
    if (mesNaTela === mes) {
      window._finSubs = window._finSubs || {};
      window._finSubs.trafego = subs.trafego;
      finSubRefresh('trafego');
      finRecompute();
      finUpdateStatus();
    }
  } catch (e) { /* token expirado / sem rede: mantém o valor atual */ }
}

// Selo "parcial / atualizado em" — mês corrente é parcial (acompanhamento semanal); meses passados são fechados
function finUpdateStatus() {
  const el = document.getElementById('fin-status'); if (!el) return;
  const mes = document.getElementById('fin-mes').value;
  const cfg = finGetConfig();
  const atual = (cfg.meta && cfg.meta[mes] && cfg.meta[mes].atualizado) || null;
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  const fmt = iso => { const d = new Date(iso); return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0'); };
  if (mes === mesAtual) {
    el.style.color = '#d97706';
    el.innerHTML = '<i class="ti ti-clock-pause"></i> Parcial' + (atual ? ' · atualizado em ' + fmt(atual) : ' · aguardando extrato');
  } else if (atual) {
    el.style.color = 'var(--text-ter)';
    el.innerHTML = '<i class="ti ti-circle-check"></i> Fechado · atualizado em ' + fmt(atual);
  } else {
    el.innerHTML = '';
  }
}

function finRecompute() {
  const fat = window._finFat; if (!fat) return;
  const credito = parseFloat(document.getElementById('fin-taxa-credito').value) || 0;
  const pix = parseFloat(document.getElementById('fin-taxa-pix').value) || 0;
  const dinheiro = parseFloat(document.getElementById('fin-taxa-dinheiro').value) || 0;
  let credT = 0, pixT = 0, dinT = 0;
  for (const [g, v] of Object.entries(fat.por_gateway || {})) {
    const tt = v.total || 0;
    if (/pix/i.test(g)) pixT += tt;
    else if (/manual|sem_gateway/i.test(g)) dinT += tt;
    else credT += tt;
  }
  const taxas = credT * credito / 100 + pixT * pix / 100 + dinT * dinheiro / 100;
  const vendas = fat.vendas_totais || 0;
  const receitaLiq = vendas - taxas;
  const custos = {}; let custoTotal = 0, retirada = 0;
  CUSTO_DEFS.forEach(([k]) => {
    const v = parseFloat(document.getElementById('fin-c-' + k).value) || 0;
    custos[k] = v;
    if (k === 'retirada') retirada = v; else custoTotal += v;
  });
  const resOp = receitaLiq - custoTotal;
  const resultado = resOp - retirada;
  const corR = r => r >= 0 ? '#16a34a' : '#dc2626';

  document.getElementById('fin-metrics').innerHTML = `
    <div class="metric"><div class="label">VENDAS TOTAIS</div><div class="val val-areia" style="font-size:17px">${finBRL(vendas)}</div></div>
    <div class="metric"><div class="label">RECEITA LÍQUIDA</div><div class="val" style="font-size:17px">${finBRL(receitaLiq)}</div></div>
    <div class="metric"><div class="label">CUSTOS</div><div class="val val-escuro" style="font-size:17px">${finBRL(custoTotal)}</div></div>
    <div class="metric"><div class="label">RESULTADO</div><div class="val" style="font-size:17px;color:${corR(resultado)}">${finBRL(resultado)}</div></div>`;

  const lin = (lbl, val, o = {}) => `<tr style="${o.strong ? 'font-weight:700;' : ''}border-top:${o.top ? '1px solid var(--border)' : 'none'}">
    <td style="padding:6px 8px">${lbl}</td>
    <td style="text-align:right;padding:6px 8px;${o.color ? 'color:' + o.color : ''}">${o.neg ? '− ' : ''}${finBRL(val)}</td></tr>`;
  document.getElementById('fin-dre').innerHTML = `<table style="width:100%;font-size:13px">
    ${lin('Vendas totais (Shopify)', vendas, { strong: true })}
    ${lin('(−) Taxas de pagamento', taxas, { neg: true })}
    ${lin('= Receita líquida', receitaLiq, { strong: true, top: true })}
    ${lin('(−) Custos operacionais', custoTotal, { neg: true })}
    ${lin('= Resultado operacional', resOp, { strong: true, top: true, color: corR(resOp) })}
    ${lin('(−) Retirada de sócio', retirada, { neg: true })}
    ${lin('= Resultado do mês', resultado, { strong: true, top: true, color: corR(resultado) })}
  </table>`;

  const itens = CUSTO_DEFS.filter(([k]) => k !== 'retirada').map(([k, l, cor]) => [l, custos[k], cor, k]).filter(i => i[1] > 0).sort((a, b) => b[1] - a[1]);
  const maxv = Math.max(...itens.map(i => i[1]), 1);
  const chartRow = i => {
    const subs = (window._finSubs && window._finSubs[i[3]]) || [];
    const det = subs.length
      ? subs.slice().sort((a, b) => (parseFloat(b[1]) || 0) - (parseFloat(a[1]) || 0)).map(sub => `
          <div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0;font-size:12px;color:var(--text-sec)">
            <span>${String(sub[0])}</span><span style="white-space:nowrap">${finBRL(parseFloat(sub[1]) || 0)}</span>
          </div>`).join('')
      : '<div style="font-size:11px;color:var(--text-ter);padding:2px 0">valor lançado direto (sem subitens) — detalhe nos Parâmetros abaixo</div>';
    return `
    <div onclick="finChartToggle('${i[3]}')" title="clique para ver os custos detalhados" style="display:flex;align-items:center;gap:8px;margin:5px 0;font-size:12px;cursor:pointer">
      <span id="fin-chart-chev-${i[3]}" style="width:10px;color:var(--text-ter);font-size:10px;transition:transform 0.15s">▸</span>
      <span style="width:130px;color:var(--text-sec)">${i[0]}${subs.length ? ` <span style=\"font-size:10px;color:var(--text-ter)\">(${subs.length})</span>` : ''}</span>
      <div style="flex:1;background:#f0ede8;border-radius:4px;height:16px;overflow:hidden"><div style="height:100%;width:${Math.round(i[1] / maxv * 100)}%;background:${i[2]}"></div></div>
      <span style="width:95px;text-align:right;font-weight:600">${finBRL(i[1])}</span>
      <span style="width:42px;text-align:right;color:var(--text-ter)">${vendas ? Math.round(i[1] / vendas * 100) : 0}%</span>
    </div>
    <div id="fin-chart-det-${i[3]}" style="display:none;margin:0 0 8px 18px;padding:6px 10px;border-left:2px solid ${i[2]};background:rgba(0,0,0,0.02);border-radius:0 6px 6px 0">${det}</div>`;
  };
  const totalChart = itens.reduce((s, i) => s + i[1], 0);
  const linhaTotal = itens.length ? `
    <div style="display:flex;align-items:center;gap:8px;margin:8px 0 0;padding-top:8px;border-top:2px solid var(--border);font-size:13px;font-weight:700">
      <span style="width:10px"></span>
      <span style="width:130px">Total de custos</span>
      <div style="flex:1"></div>
      <span style="width:95px;text-align:right">${finBRL(totalChart)}</span>
      <span style="width:42px;text-align:right;color:var(--text-ter);font-weight:400">${vendas ? Math.round(totalChart / vendas * 100) : 0}%</span>
    </div>` : '';
  document.getElementById('fin-chart').innerHTML = (itens.map(chartRow).join('') + linhaTotal) || '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Preencha os custos do mês abaixo para ver a composição.</div>';
}

// Expande/recolhe os custos detalhados de uma categoria na Composição de Custos
function finChartToggle(k) {
  const el = document.getElementById('fin-chart-det-' + k); if (!el) return;
  const aberto = el.style.display !== 'none';
  el.style.display = aberto ? 'none' : '';
  const chev = document.getElementById('fin-chart-chev-' + k);
  if (chev) chev.style.transform = aberto ? '' : 'rotate(90deg)';
}

// ─── ABA FLUXO DE CAIXA (visão prospectiva de solvência) ─────────────────────
// Pergunta que responde: "com o dinheiro que já tenho nas contas, quanto aguento
// pagar dos compromissos que vencem no mês, sem contar vendas novas?"
// Saldos: Stone manual + MP/Pagar.me via API. Pagamentos: recorrentes semeados + pontuais.
// SEM projeção de entradas futuras (visão conservadora escolhida em 2026-07-05).

// Config padrão do tráfego (Meta cobra por LIMITE de faturamento, não valor fechado no fim do mês).
// impostoPct: a Meta Brasil cobra impostos POR CIMA do gasto do gerenciador (PIS 1,65% +
// COFINS 7,6% + ISS ~2,9% ≈ 12,15%). Não aparecem no gerenciador, mas saem do caixa —
// as provisões e o DRE precisam incluí-los. Ajustável na caixa de tráfego do Fluxo.
const FLX_TRAFEGO_DEFAULT = { estimativa: 39000, limite: 3000, impostoPct: 12.15 };

function flxDiasNoMes(mes) {
  const [Y, M] = mes.split('-').map(Number);
  return new Date(Y, M, 0).getDate();
}

// Tráfego é FRACIONADO: a Meta debita quando o GASTO DO GERENCIADOR acumulado bate o
// limite (ex.: R$3.000) — mas a COBRANÇA REAL sai com impostos por cima (limite × (1+imposto)).
// `estimativa` e `limite` são em valores do gerenciador (sem imposto); as provisões saem em
// valor de caixa (com imposto) — mesma unidade das cobranças reais do extrato MP.
function flxTrafegoCharges(estimativa, limite, diasNoMes, impostoPct) {
  estimativa = parseFloat(estimativa) || 0;
  limite = parseFloat(limite) || 3000;
  const fator = 1 + ((parseFloat(impostoPct) || 0) / 100);
  const out = [];
  if (estimativa <= 0 || limite <= 0) return out;
  const diario = estimativa / diasNoMes;
  const n = Math.floor(estimativa / limite);
  const resto = Math.round((estimativa - n * limite) * 100) / 100;
  const rotuloLim = limite.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sufImposto = fator > 1 ? ' + impostos' : '';
  for (let k = 1; k <= n; k++) {
    const dia = Math.min(diasNoMes, Math.max(1, Math.ceil(k * limite / diario)));
    out.push({ id: 'trf' + k, desc: 'Meta Ads — cobrança ' + k + ' (R$ ' + rotuloLim + sufImposto + ')', valor: Math.round(limite * fator * 100) / 100, dia, cat: 'trafego', rec: true, pago: false });
  }
  if (resto > 0) out.push({ id: 'trf' + (n + 1), desc: 'Meta Ads — saldo do mês' + sufImposto, valor: Math.round(resto * fator * 100) / 100, dia: diasNoMes, cat: 'trafego', rec: true, pago: false });
  return out;
}

// Template de contas recorrentes por mês. Fixos previsíveis vêm com valor real;
// variáveis (tecido/facção/logística) vêm como placeholder p/ a Bárbara ajustar.
// Tráfego é gerado fracionado (flxTrafegoCharges). cat = taxonomia do DRE (CUSTO_DEFS).
function flxRecorrentesTemplate(mes, trafegoCfg, vendasAuto) {
  let base = [
    ['Salário — Marcelly',           2065.00, 5,  'salarios'],
    ['Salário — Emanuela',           2065.00, 5,  'salarios'],
    ['Eunice (limpeza)',              900.00, 5,  'fixos'],
    ['Shopify',                      1817.00, 8,  'fixos'],
    ['Amil (plano de saúde)',        1000.00, 10, 'fixos'],
    ['Confseg (contabilidade)',       760.00, 10, 'fixos'],
    ['Letícia (advocacia)',           450.00, 10, 'fixos'],
    ['LWSA (hospedagem)',             240.00, 10, 'fixos'],
    ['Celesc (energia)',             1124.00, 15, 'fixos'],
    ['Tecido — Costa Rica Malhas (ajustar valor/dia)', 11000.00, 10, 'tecido'],
    ['Facção — Maria Elizete e cia (ajustar valor/dia)', 15000.00, 15, 'faccao'],
    ['Logística — L4B + Correios (ajustar valor/dia)',  8000.00, 20, 'logistica'],
  ];
  // Com vendas Shopify ligadas, tecido/facção/logística das vendidas entram automáticos → sem placeholder manual
  if (vendasAuto) base = base.filter(r => !['tecido', 'faccao', 'logistica'].includes(r[3]));
  const fixas = base.map((r, i) => ({ id: 'rec' + i, desc: r[0], valor: r[1], dia: r[2], cat: r[3], rec: true, pago: false }));
  const tc = trafegoCfg || FLX_TRAFEGO_DEFAULT;
  const dias = flxDiasNoMes(mes || (new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0')));
  return fixas.concat(flxTrafegoCharges(tc.estimativa, tc.limite, dias, tc.impostoPct));
}

function flxCatNome(k) {
  const d = CUSTO_DEFS.find(c => c[0] === k);
  return d ? d[1] : k;
}
function flxCatCor(k) {
  const d = CUSTO_DEFS.find(c => c[0] === k);
  return d ? d[2] : '#6b7280';
}

function flxGetConfig() {
  const cfg = loadLocal('vc:fluxo_caixa') || {
    saldos: { stone: { v: 0, at: null }, mp: { v: 0, at: null }, pagarme: { v: 0, at: null } },
    pag: {}, updated_at: null
  };
  if (!cfg.trafegoCfg) cfg.trafegoCfg = Object.assign({}, FLX_TRAFEGO_DEFAULT);
  if (cfg.trafegoCfg.impostoPct === undefined) cfg.trafegoCfg.impostoPct = FLX_TRAFEGO_DEFAULT.impostoPct;
  if (cfg.vendasAuto === undefined) cfg.vendasAuto = true; // custo das vendidas puxado da Shopify
  if (!cfg.ignorados || typeof cfg.ignorados !== 'object') cfg.ignorados = {}; // ids removidos pelo × (não voltam nos syncs)
  if (!cfg.rotulos || typeof cfg.rotulos !== 'object') cfg.rotulos = {}; // identificação manual por source_id (✎) — aplicada em todo lugar
  if (!cfg.vendasIncluir) cfg.vendasIncluir = { tecido: true, corte: true, costura: true, frete: true };
  return cfg;
}

// Garante que o mês tenha lista de pagamentos (semeia recorrentes na 1ª vez).
function flxSeedMes(cfg, mes) {
  cfg.pag = cfg.pag || {};
  if (!cfg.pag[mes]) cfg.pag[mes] = flxRecorrentesTemplate(mes, cfg.trafegoCfg, cfg.vendasAuto);
  return cfg.pag[mes];
}

function flxSaldoTotal(cfg) {
  const s = cfg.saldos || {};
  return (s.stone?.v || 0) + (s.mp?.v || 0) + (s.pagarme?.v || 0);
}

function flxPopularMeses() {
  const sel = document.getElementById('flx-mes');
  if (!sel || sel.options.length) return;
  const nomes = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const hoje = new Date();
  // 1 mês atrás → 2 meses à frente (fluxo é sobre agora e o que vem)
  for (let i = -1; i <= 2; i++) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth() + i, 1);
    const val = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const o = document.createElement('option');
    o.value = val; o.textContent = nomes[d.getMonth()] + '/' + d.getFullYear();
    sel.appendChild(o);
  }
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  sel.value = mesAtual;
}

function abrirFluxo(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (!['__dashboard__', '__financeiro__', '__precos__', '__trafego__', '__fluxo__', '__atendimento__', '__trocas__', '__frete__', '__notas__'].includes(modeloAtual) && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__fluxo__';
  location.hash = 'fluxo';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">FLUXO DE CAIXA</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-fluxo').classList.add('active');
  document.body.classList.remove('precos-mode');
  flxPopularMeses();
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('flx-gate').style.display = ok ? 'none' : '';
  document.getElementById('flx-content').style.display = ok ? '' : 'none';
  if (ok) renderFluxo(); else setTimeout(() => document.getElementById('flx-senha')?.focus(), 60);
  closeSidebar();
}

async function flxUnlock() {
  const v = document.getElementById('flx-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('flx-erro').textContent = '';
    document.getElementById('flx-senha').value = '';
    document.getElementById('flx-gate').style.display = 'none';
    document.getElementById('flx-content').style.display = '';
    renderFluxo();
  } else {
    document.getElementById('flx-erro').textContent = 'Senha incorreta';
  }
}
function flxLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('flx-gate').style.display = '';
  document.getElementById('flx-content').style.display = 'none';
}

// Versão de julho/2026, substituída em 24/11/2026 pela tela nova (cxDesenhar). Fica aqui porque
// flxCustoModelo/flxPrecoCfg e o card do Mercado Pago do Financeiro ainda usam funções vizinhas.
async function renderFluxoAntigo() {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  flxSeedMes(cfg, mes);
  saveLocal('vc:fluxo_caixa', cfg);
  flxRenderSaldos(cfg);
  flxRenderPagamentos(cfg, mes);
  flxProjFormInit(mes);
  flxRecompute();
  // Em background (não bloqueiam a UI; falha → mantém manual/placeholder):
  flxAtualizarSaldos(true);              // saldos MP/Pagar.me
  if (cfg.vendasAuto) flxSincronizarVendas(true); // custo das vendidas Shopify
  mpRenderCard('flx-mp', mes);           // movimentações reais do Mercado Pago
  flxAtualizarMetaSaldo(mes);            // saldo devedor real da Meta (cache 6h)
  flxIniciarPollSaldos();                // quase-tempo-real: saldo re-puxado a cada 3 min com a aba aberta
}

// ── Mercado Pago — movimentações REAIS da conta (entradas Pix, pagamentos, transferências) ──
// Fonte: /api/mp-movimentos (release_report da API MP). Usado no Fluxo (flx-mp) e no Financeiro (fin-mp).
async function mpRenderCard(elId, mes) {
  const el = document.getElementById(elId); if (!el) return;
  const [Y, M] = mes.split('-').map(Number);
  const desde = mes + '-01';
  const hoje = new Date();
  const ehMesAtual = (Y === hoje.getFullYear() && M === hoje.getMonth() + 1);
  const ate = ehMesAtual ? hoje.toISOString().slice(0, 10) : mes + '-' + String(new Date(Y, M, 0).getDate()).padStart(2, '0');
  el.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:6px 0">carregando Mercado Pago…</div>';
  try {
    const r = await fetch('/api/mp-movimentos?desde=' + desde + '&ate=' + ate + '&t=' + Date.now());
    const j = await r.json();
    if (!r.ok || j.erro) { el.innerHTML = '<div style="font-size:12px;color:var(--text-ter)">MP indisponível: ' + (j.erro || r.status) + '</div>'; return; }
    if (j.gerando && !window._mpCardRetry) {
      window._mpCardRetry = setTimeout(() => { window._mpCardRetry = null; const el2 = document.getElementById(elId); if (el2) mpRenderCard(elId, mes); }, 150000);
    }
    // no Fluxo, os pagamentos reais feitos pelo MP entram sozinhos na tabela de contas (como pagos)
    if (elId === 'flx-mp') {
      window._flxMP = { mes, dados: j };
      flxAplicarSaidasMP(j, mes);
      if (modeloAtual === '__fluxo__' && document.getElementById('flx-mes').value === mes) flxRecompute();
    }
    if (elId === 'fin-mp') finAplicarMP(j, mes); // DRE do mês corrente importa os pagamentos reais do MP
    const ddmm = iso => String(iso || '').slice(8, 10) + '/' + String(iso || '').slice(5, 7);
    const detHTML = (itens, sinal) => (itens && itens.length)
      ? itens.slice().sort((a, b) => String(a.dia).localeCompare(String(b.dia))).map(t => {
          const rot = flxRotulo(t.source_id);
          const nome = rot || t.descricao || t.origem || '';
          return `
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--text-sec);padding:1px 0;align-items:center">
            <span>${nome ? nome + ' · ' : ''}${ddmm(t.dia)}${t.hora ? ' ' + t.hora : ''}${t.autorizado ? ' (em liquidação)' : ''}${rot ? '' : ''}</span>
            <span style="white-space:nowrap;${sinal === '+' ? 'color:#16a34a' : ''}">${sinal === '+' ? '+' : '−'} ${finBRL(t.valor || 0)}
              ${t.source_id ? `<button onclick="flxRotular('${t.source_id}','${mes}')" title="identificar/renomear este movimento" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:11px;padding:0 0 0 3px">✎</button>` : ''}</span></div>`;
        }).join('')
      : '<div style="font-size:11px;color:var(--text-ter)">sem itens no período</div>';
    const linha = (lbl, val, cor, detId, detConteudo) => {
      const clic = detId ? ` onclick="(function(x){x.style.display=x.style.display==='none'?'':'none'})(document.getElementById('${detId}'))" style="cursor:pointer"` : '';
      return `<div${detId ? clic : ''}>
        <div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #f0ede8;font-size:13px${detId ? ';cursor:pointer' : ''}">
          <span style="color:var(--text-sec)">${detId ? '<span style=\"font-size:9px;color:var(--text-ter)\">▸</span> ' : ''}${lbl}</span>
          <span style="font-weight:600;color:${cor || 'inherit'}">${val}</span></div>
        ${detId ? `<div id="${detId}" style="display:none;margin:2px 0 6px 12px;padding:4px 8px;border-left:2px solid var(--border)">${detConteudo}</div>` : ''}
      </div>`;
    };
    const s = j.saidas || {};
    const tEnv = s.transferencias?.enviadas, tInt = s.transferencias?.internas;
    const tItens = (s.transferencias && s.transferencias.itens) || [];
    const entPorDia = (j.entradas && j.entradas.itens && j.entradas.itens.length)
      ? j.entradas.itens.map(t => ({ dia: t.dia, valor: t.valor, descricao: 'recebido' + (t.hora ? ' ' + t.hora : '') }))
      : Object.entries((j.entradas && j.entradas.por_dia) || {}).sort().map(([dia, v]) => ({ dia, valor: v }));
    el.innerHTML =
      linha('Entradas (recebimentos líquidos)', finBRL(j.entradas?.total_liquido || 0) + ' · ' + (j.entradas?.qtd || 0) + 'x', '#16a34a',
        elId + '-det-ent', detHTML(entPorDia, '+')) +
      linha('Pagamentos feitos pela conta', s.pagamentos?.total == null ? '—' : ('− ' + finBRL(s.pagamentos.total) + ' · ' + s.pagamentos.qtd + 'x'), '#b45309',
        elId + '-det-pag', detHTML(s.pagamentos?.itens)) +
      linha('Pix/transferências enviadas', tEnv == null ? '—' : ('− ' + finBRL(tEnv)), '#b45309',
        elId + '-det-env', detHTML(tItens.filter(t => !t.provavel_interna))) +
      linha('Varredura p/ banco próprio (interna)', tInt == null ? '—' : ('− ' + finBRL(tInt)), 'var(--text-ter)',
        elId + '-det-int', detHTML(tItens.filter(t => t.provavel_interna))) +
      (j.saldo_final != null ? linha('Saldo na conta (fim do extrato)', finBRL(j.saldo_final), 'var(--gold-dark)') : '') +
      `<div style="font-size:10px;color:var(--text-ter);margin-top:6px">${j.gerando ? '⏳ extrato completo sendo gerado (~2 min) — atualize em instantes' : 'extrato até ' + String(ate).split('-').reverse().slice(0, 2).join('/')} · fonte: ${j.fonte === 'release_report' ? 'extrato MP' : 'pagamentos (parcial)'}</div>`;
  } catch (e) {
    el.innerHTML = '<div style="font-size:12px;color:var(--text-ter)">falha ao consultar o Mercado Pago</div>';
  }
}

// Importa os pagamentos REAIS do MP para o DRE (subcategorias) do MÊS CORRENTE — assim a
// "Composição de custos" reflete o que de fato saiu das contas.
// Regras: (1) só mês corrente (mês fechado = reconciliação manual pelo extrato, não tocamos);
// (2) pagamentos ao Facebook/Meta ficam FORA (o gasto Meta do mês já entra inteiro via
//     /api/meta-insights no subitem "Meta Ads (Facebook)" — importar de novo duplicaria);
// (3) itens marcados "· MP auto" são substituídos a cada sync (idempotente) — os manuais ficam.
function finAplicarMP(j, mes) {
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  if (mes !== mesAtual) return;
  const pag = j && j.saidas && j.saidas.pagamentos;
  if (!pag || !Array.isArray(pag.itens)) return;
  const TAG = ' · MP auto';
  const catDe = d => {
    const t = (d || '').toLowerCase();
    if (/facebk|facebook|meta ads/.test(t)) return null; // coberto pelo gasto Meta via API
    if (/anthropic|wati|apple|claro|google|adobe|microsoft|manus|shopify|certifica/.test(t)) return 'fixos';
    if (/etiqueta|frete|loggi|correios|l4b|transporte/.test(t)) return 'logistica';
    return 'outros';
  };
  const cfg = finGetConfig();
  const subs = (cfg.subs && cfg.subs[mes]) ? cfg.subs[mes] : finGetSubs(cfg, mes);
  Object.keys(subs).forEach(k => { subs[k] = (subs[k] || []).filter(i => !String(i[0]).endsWith(TAG)); });
  let mudou = false;
  for (const it of pag.itens) {
    const c = catDe(it.descricao);
    if (!c || !(it.valor > 0)) continue;
    subs[c] = subs[c] || [];
    subs[c].push([(it.descricao || 'Pagamento via MP') + TAG, Math.round(it.valor * 100) / 100]);
    mudou = true;
  }
  const envItens = ((j.saidas.transferencias && j.saidas.transferencias.itens) || [])
    .filter(t => !t.provavel_interna && t.valor > 0 && t.dia && t.dia.startsWith(mes));
  if (envItens.length) {
    subs.outros = subs.outros || [];
    for (const t of envItens) {
      subs.outros.push(['Pix enviado ' + t.dia.slice(8, 10) + '/' + t.dia.slice(5, 7) + ' (destino a classificar)' + TAG, Math.round(t.valor * 100) / 100]);
    }
    mudou = true;
  } else {
    // fallback: só o total disponível (extrato sem itens) — agrega
    const env = j.saidas.transferencias && j.saidas.transferencias.enviadas;
    if (env > 0) { subs.outros = subs.outros || []; subs.outros.push(['Pix/transferências enviadas via MP (classificar)' + TAG, Math.round(env * 100) / 100]); mudou = true; }
  }
  if (!mudou && !Object.values(subs).some(a => (a || []).length)) return;
  cfg.subs = cfg.subs || {}; cfg.subs[mes] = subs;
  cfg.subsV = (cfg.subsV && typeof cfg.subsV === 'object') ? cfg.subsV : {}; cfg.subsV[mes] = FIN_SUBS_VERSION;
  cfg.meses = cfg.meses || {};
  const c2 = {};
  CUSTO_DEFS.forEach(([k]) => {
    c2[k] = (subs[k] && subs[k].length) ? Math.round(finSubsSum(subs[k]) * 100) / 100 : ((cfg.meses[mes] || {})[k] || 0);
  });
  cfg.meses[mes] = Object.assign({}, cfg.meses[mes], c2);
  cfg.meta = (cfg.meta && typeof cfg.meta === 'object') ? cfg.meta : {};
  cfg.meta[mes] = Object.assign({}, cfg.meta[mes], { atualizado: new Date().toISOString() });
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:financeiro', cfg);
  salvarNuvem('financeiro', cfg);
  if (modeloAtual === '__financeiro__' && document.getElementById('fin-mes') && document.getElementById('fin-mes').value === mes) {
    finBuildParams(cfg, cfg.meses[mes]);
    finRecompute();
    finUpdateStatus();
  }
}

// Importa o CUSTO DE PRODUÇÃO das peças vendidas (Shopify × Precificação) como despesa
// do DRE no MÊS CORRENTE: subitens '· vendas auto' em Tecido e Corte&Costura.
// Frete NÃO entra aqui — o frete real já chega via pagamentos do extrato (ex.: etiquetafrete
// · MP auto em Logística); somar o frete do pedido junto contaria em dobro.
async function finAplicarVendas(mes) {
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  if (mes !== mesAtual) return; // mês fechado = reconciliação manual
  const vendas = await flxCarregarVendas(mes);
  if (!vendas) return;
  const cfgFlx = flxGetConfig();
  const { pagamentos } = flxVendasParaPagamentos(vendas, cfgFlx.vendasIncluir);
  const soma = cat => Math.round(pagamentos.filter(p => p.cat === cat).reduce((s, p) => s + (p.valor || 0), 0) * 100) / 100;
  const tec = soma('tecido'), fac = soma('faccao');
  const TAG = ' · vendas auto';
  const cfg = finGetConfig();
  const subs = (cfg.subs && cfg.subs[mes]) ? cfg.subs[mes] : finGetSubs(cfg, mes);
  ['tecido', 'faccao'].forEach(k => { subs[k] = (subs[k] || []).filter(i => !String(i[0]).endsWith(TAG)); });
  if (tec > 0) { subs.tecido = subs.tecido || []; subs.tecido.push(['Tecido das peças vendidas (Shopify × Precificação)' + TAG, tec]); }
  if (fac > 0) { subs.faccao = subs.faccao || []; subs.faccao.push(['Corte+costura das peças vendidas (Shopify × Precificação)' + TAG, fac]); }
  if (!(tec > 0) && !(fac > 0)) return;
  cfg.subs = cfg.subs || {}; cfg.subs[mes] = subs;
  cfg.subsV = (cfg.subsV && typeof cfg.subsV === 'object') ? cfg.subsV : {}; cfg.subsV[mes] = FIN_SUBS_VERSION;
  cfg.meses = cfg.meses || {};
  const c2 = {};
  CUSTO_DEFS.forEach(([k]) => {
    c2[k] = (subs[k] && subs[k].length) ? Math.round(finSubsSum(subs[k]) * 100) / 100 : ((cfg.meses[mes] || {})[k] || 0);
  });
  cfg.meses[mes] = Object.assign({}, cfg.meses[mes], c2);
  cfg.meta = (cfg.meta && typeof cfg.meta === 'object') ? cfg.meta : {};
  cfg.meta[mes] = Object.assign({}, cfg.meta[mes], { atualizado: new Date().toISOString() });
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:financeiro', cfg);
  salvarNuvem('financeiro', cfg);
  if (modeloAtual === '__financeiro__' && document.getElementById('fin-mes') && document.getElementById('fin-mes').value === mes) {
    finBuildParams(cfg, cfg.meses[mes]);
    finRecompute();
    finUpdateStatus();
  }
}

// Gera as cobranças provisionadas de tráfego do mês JÁ ABATENDO o que a Meta cobrou de verdade
// (pagamentos reais via MP categorizados como 'trafego'). Consome as provisões em ordem de dia:
// remove inteiras enquanto couber e apara a próxima pelo resto — provisão restante = estimativa − real.
// Determinística (recalculável a cada sync, sem consumir duas vezes).
function flxTrafegoLiquido(cfg, mes) {
  const _ign = flxIgnorados(cfg, mes);
  const _filtra = arr => arr.filter(p => !_ign.has(p.id));
  const tc = cfg.trafegoCfg || FLX_TRAFEGO_DEFAULT;
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');

  // MÊS CORRENTE: nada de estimativa — entra o SALDO DEVEDOR REAL da conta Meta
  // (API /api/meta-conta-status, cache 6h em cfg.metaSaldo) + impostos. É o que a Meta
  // vai cobrar de fato; quando ela cobra (aparece o pagamento no MP), o saldo da API
  // cai junto — a reconciliação é automática, sem risco de dupla contagem.
  if (mes === mesAtual && cfg.metaSaldo && typeof cfg.metaSaldo.v === 'number') {
    if (cfg.metaSaldo.v <= 0) return [];
    const fator = 1 + ((parseFloat(tc.impostoPct) || 0) / 100);
    const at = cfg.metaSaldo.at ? new Date(cfg.metaSaldo.at) : null;
    const selo = at ? ' (API ' + String(at.getDate()).padStart(2, '0') + '/' + String(at.getMonth() + 1).padStart(2, '0') + ' ' + String(at.getHours()).padStart(2, '0') + 'h)' : '';
    return _filtra([{
      id: 'trfsaldo',
      desc: 'Meta Ads — saldo devedor atual + impostos' + selo,
      valor: Math.round(cfg.metaSaldo.v * fator * 100) / 100,
      dia: hoje.getDate(), cat: 'trafego', rec: true, pago: false
    }]);
  }

  // MESES FUTUROS (planejamento) ou fallback sem dado da API: cronograma estimado,
  // abatendo o que a Meta já cobrou de verdade no mês (pagamentos MP cat trafego).
  const gerados = flxTrafegoCharges(tc.estimativa, tc.limite, flxDiasNoMes(mes), tc.impostoPct);
  let real = ((cfg.pag && cfg.pag[mes]) || [])
    .filter(p => p.auto === 'mp' && p.cat === 'trafego')
    .reduce((s, p) => s + (p.valor || 0), 0);
  if (real <= 0) return _filtra(gerados);
  const out = [];
  for (const g of gerados) {
    if (real <= 0.005) { out.push(g); continue; }
    if (g.valor <= real + 0.005) { real -= g.valor; continue; } // provisão inteira consumida pela cobrança real
    out.push(Object.assign({}, g, {
      valor: Math.round((g.valor - real) * 100) / 100,
      desc: g.desc + ' (abatido o já cobrado)'
    }));
    real = 0;
  }
  return _filtra(out);
}

// Atualiza o saldo devedor da conta Meta (cache de 6h) e regenera o item de tráfego do mês corrente.
async function flxAtualizarMetaSaldo(mes, forcar) {
  const hoje = new Date();
  const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
  if (mes !== mesAtual) return;
  let cfg = flxGetConfig();
  const at = (cfg.metaSaldo && cfg.metaSaldo.at) ? new Date(cfg.metaSaldo.at).getTime() : 0;
  const fresco = (Date.now() - at) < 6 * 3600 * 1000;
  if (!fresco || forcar) {
    try {
      const r = await fetch('/api/meta-conta-status?t=' + Date.now());
      const d = await r.json();
      const bal = parseFloat(d && d.balance);
      if (!isNaN(bal)) {
        cfg = flxGetConfig(); // recarrega (outros syncs podem ter salvo nesse meio-tempo)
        cfg.metaSaldo = { v: Math.round(bal) / 100, at: new Date().toISOString() };
        saveLocal('vc:fluxo_caixa', cfg);
      }
    } catch (e) { /* API indisponível → mantém cache/estimativas */ }
  }
  // regenera o item de tráfego do mês corrente com o saldo (cache ou recém-buscado)
  cfg = flxGetConfig();
  if (!(cfg.metaSaldo && typeof cfg.metaSaldo.v === 'number')) return;
  cfg.pag = cfg.pag || {}; cfg.pag[mes] = cfg.pag[mes] || [];
  const outras = cfg.pag[mes].filter(p => !(p.cat === 'trafego' && p.rec && p.auto !== 'mp'));
  cfg.pag[mes] = outras.concat(flxTrafegoLiquido(cfg, mes));
  flxSalvarPag(cfg);
  if (modeloAtual === '__fluxo__' && document.getElementById('flx-mes') && document.getElementById('flx-mes').value === mes) {
    flxRenderPagamentos(cfg, mes);
    flxRecompute();
  }
}

// Injeta os PAGAMENTOS REAIS feitos pela conta MP na tabela de contas do mês (auto:'mp', já pagos).
// Cobranças da Meta (Facebk*/Facebook) entram como cat 'trafego' e CONSOMEM as provisionadas.
// Anti-duplicação: pula se já existe conta manual no mesmo dia com o mesmo valor (±1%).
function flxAplicarSaidasMP(j, mes) {
  const pagtos = j && j.saidas && j.saidas.pagamentos && Array.isArray(j.saidas.pagamentos.itens) ? j.saidas.pagamentos.itens : null;
  if (!pagtos) return; // extrato ainda gerando — mantém o que está
  // Transferências ENVIADAS (não-internas) também são dinheiro saindo — entram p/ classificação.
  const transf = (j.saidas.transferencias && Array.isArray(j.saidas.transferencias.itens))
    ? j.saidas.transferencias.itens.filter(t => !t.provavel_interna) : [];
  const cfg = flxGetConfig();
  cfg.pag = cfg.pag || {};
  const manuais = (cfg.pag[mes] || []).filter(p => p.auto !== 'mp');
  const novos = [];
  const addItem = (it, i, descBase) => {
    if (!it || !(it.valor > 0) || !it.dia || !it.dia.startsWith(mes)) return;
    const dia = parseInt(it.dia.slice(8, 10), 10);
    // já existe conta LANÇADA À MÃO equivalente (mesmo dia, valor ±1%)? então não duplica.
    // (itens auto:'vendas' são provisões de custo — natureza diferente, não contam como duplicata)
    const jaTem = manuais.some(p => !p.auto && p.dia === dia && Math.abs((p.valor || 0) - it.valor) <= it.valor * 0.01);
    if (jaTem) return;
    // cobrança da Meta detectada pela descrição → categoria Tráfego (e vai abater as provisionadas)
    const ehMeta = /facebk|facebook|meta ads/i.test(descBase);
    novos.push({
      id: 'mp-' + mes + '-' + (it.source_id || descBase + i),
      desc: descBase + (it.autorizado ? ' (em liquidação)' : '') + ' · MP auto',
      valor: Math.round(it.valor * 100) / 100,
      dia, cat: ehMeta ? 'trafego' : 'outros', rec: false, auto: 'mp',
      pago: true // o dinheiro JÁ saiu — conta no "já pago", não no "a pagar"
    });
  };
  pagtos.forEach((it, i) => addItem(it, i, flxRotulo(it.source_id) || it.descricao || 'Pagamento via conta MP'));
  transf.forEach((it, i) => addItem(it, i, flxRotulo(it.source_id) || 'Pix/transferência enviada (conferir destino)'));
  const ignM = flxIgnorados(cfg, mes);
  const novosFiltrados = novos.filter(p => !ignM.has(p.id));
  const antes = JSON.stringify((cfg.pag[mes] || []).filter(p => p.auto === 'mp'));
  if (antes === JSON.stringify(novosFiltrados)) return; // nada mudou — evita re-render/salvamento à toa
  cfg.pag[mes] = manuais.concat(novosFiltrados);
  // Reconciliação do tráfego: regenera as provisões abatendo o que a Meta já cobrou de verdade.
  // (preserva itens pontuais manuais de tráfego — só as provisionadas rec são regeradas)
  const semProvisaoTrafego = cfg.pag[mes].filter(p => !(p.rec && p.cat === 'trafego' && p.auto !== 'mp'));
  cfg.pag[mes] = semProvisaoTrafego.concat(flxTrafegoLiquido(cfg, mes));
  flxSalvarPag(cfg);
  if (modeloAtual === '__fluxo__' && document.getElementById('flx-mes').value === mes) {
    flxRenderPagamentos(cfg, mes);
    flxRecompute();
  }
}

// Polling de saldos enquanto a aba Fluxo estiver aberta e visível (quase-tempo-real).
// A cada 3 min: saldos MP/Pagar.me; a cada 2 ciclos (6 min): card MP + tabela (movimentações).
function flxIniciarPollSaldos() {
  if (window._flxPoll) return;
  let ciclo = 0;
  window._flxPoll = setInterval(() => {
    if (modeloAtual !== '__fluxo__' || document.hidden) return;
    ciclo++;
    flxAtualizarSaldos(true);
    if (ciclo % 2 === 0) {
      const mes = document.getElementById('flx-mes') && document.getElementById('flx-mes').value;
      if (mes) mpRenderCard('flx-mp', mes);
    }
  }, 180000);
}

// Busca saldos via API. silencioso=true evita status na carga inicial.
async function flxAtualizarSaldos(silencioso) {
  const cfg = flxGetConfig();
  cfg.saldos = cfg.saldos || { stone: { v: 0, at: null }, mp: { v: 0, at: null }, pagarme: { v: 0, at: null } };
  const st = document.getElementById('flx-saldo-status');
  if (st && !silencioso) st.textContent = 'atualizando saldos…';
  const pull = async (url, chave) => {
    try {
      const r = await fetch(url + '?t=' + Date.now());
      const d = await r.json();
      // extrato novo sendo gerado → re-puxa sozinho em ~2,5 min (uma vez) p/ trocar estimativa pelo exato
      if (d && d.gerando && !window._flxSaldoRetry) {
        window._flxSaldoRetry = setTimeout(() => { window._flxSaldoRetry = null; if (modeloAtual === '__fluxo__') flxAtualizarSaldos(true); }, 150000);
      }
      if (d && typeof d.disponivel === 'number') {
        cfg.saldos[chave] = { v: Math.round(d.disponivel * 100) / 100, at: new Date().toISOString(), auto: true };
        return true;
      }
    } catch (e) {}
    return false;
  };
  const [okMp, okPg] = await Promise.all([
    pull('/api/mp-saldo', 'mp'),
    pull('/api/pagarme-saldo', 'pagarme')
  ]);
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:fluxo_caixa', cfg);
  if (okMp || okPg) salvarNuvem('fluxo_caixa', cfg);
  if (st) st.textContent = (okMp || okPg)
    ? ('saldos atualizados ' + (okMp ? '' : '(MP falhou) ') + (okPg ? '' : '(Pagar.me falhou)')).trim()
    : (silencioso ? '' : 'API de saldo indisponível — use os valores manuais');
  // só re-renderiza se ainda estiver na aba
  if (modeloAtual === '__fluxo__') { flxRenderSaldos(cfg); flxRecompute(); }
}

function flxRenderSaldos(cfg) {
  const s = cfg.saldos || {};
  const fmtAt = at => { if (!at) return ''; const d = new Date(at); return '· ' + String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + 'h' + String(d.getMinutes()).padStart(2, '0'); };
  const linha = (chave, label, obj, auto) => `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #f0ede8">
      <label style="flex:1;font-size:13px;color:var(--text-sec)">${label}${auto ? ' <span style="font-size:10px;color:var(--text-ter)">auto ' + (obj.at ? fmtAt(obj.at) : '· pendente') + '</span>' : ' <span style="font-size:10px;color:var(--text-ter)">manual</span>'}</label>
      <span style="font-size:12px;color:var(--text-ter)">R$</span>
      <input id="flx-saldo-${chave}" type="number" step="0.01" value="${(obj && obj.v) || 0}" oninput="flxSaldoManual('${chave}')" style="width:130px;text-align:right;padding:6px 8px;border:1px solid var(--border);border-radius:6px">
    </div>`;
  document.getElementById('flx-saldos').innerHTML =
    linha('stone', 'Stone (banco)', s.stone || {}, false) +
    linha('mp', 'Mercado Pago', s.mp || {}, true) +
    linha('pagarme', 'Pagar.me', s.pagarme || {}, true) +
    `<div style="display:flex;align-items:center;gap:8px;padding:8px 0 0;font-weight:700">
      <span style="flex:1;font-size:13px">Saldo total disponível</span>
      <span id="flx-saldo-total" style="font-size:15px;color:var(--gold-dark)">${finBRL(flxSaldoTotal(cfg))}</span>
    </div>`;
}

function flxSaldoManual(chave) {
  const cfg = flxGetConfig();
  cfg.saldos = cfg.saldos || {};
  const v = parseFloat(document.getElementById('flx-saldo-' + chave).value) || 0;
  cfg.saldos[chave] = { v, at: new Date().toISOString(), auto: false };
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:fluxo_caixa', cfg);
  clearTimeout(window._flxSaveTimer);
  window._flxSaveTimer = setTimeout(() => salvarNuvem('fluxo_caixa', cfg), 900);
  const el = document.getElementById('flx-saldo-total');
  if (el) el.textContent = finBRL(flxSaldoTotal(cfg));
  flxRecompute();
}

function flxRenderPagamentos(cfg, mes) {
  const tc = cfg.trafegoCfg || FLX_TRAFEGO_DEFAULT;
  const estEl = document.getElementById('flx-trf-est'); if (estEl) estEl.value = tc.estimativa;
  const limEl = document.getElementById('flx-trf-lim'); if (limEl) limEl.value = tc.limite;
  const impEl = document.getElementById('flx-trf-imp'); if (impEl) impEl.value = (tc.impostoPct !== undefined ? tc.impostoPct : FLX_TRAFEGO_DEFAULT.impostoPct);
  const lista = (cfg.pag && cfg.pag[mes]) || [];
  const ordenada = lista.map((p, i) => ({ p, i })).sort((a, b) => (a.p.dia - b.p.dia) || (b.p.valor - a.p.valor));
  const opCats = CUSTO_DEFS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
  const rows = ordenada.map(({ p, i }) => `<tr style="${p.pago ? 'opacity:0.5' : ''}">
      <td style="padding:3px 4px;text-align:center"><input type="checkbox" ${p.pago ? 'checked' : ''} onchange="flxPagToggle(${i})" title="marcar como pago"></td>
      <td style="padding:3px 4px"><input value="${String(p.desc).replace(/"/g, '&quot;')}" oninput="flxPagEdit(${i},'desc',this.value)" style="width:100%;min-width:150px;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px;${p.pago ? 'text-decoration:line-through' : ''}"></td>
      <td style="padding:3px 4px"><select onchange="flxPagEdit(${i},'cat',this.value)" style="font-size:11px;padding:4px 6px;border:1px solid var(--border);border-radius:5px">${opCats.replace('value="' + p.cat + '"', 'value="' + p.cat + '" selected')}</select></td>
      <td style="padding:3px 4px"><input type="number" min="1" max="31" value="${p.dia}" oninput="flxPagEdit(${i},'dia',this.value)" style="width:52px;text-align:center;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px"></td>
      <td style="padding:3px 4px"><input type="number" step="0.01" value="${p.valor}" oninput="flxPagEdit(${i},'valor',this.value)" style="width:104px;text-align:right;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:5px"></td>
      <td style="padding:3px 4px;text-align:center"><button onclick="flxPagDel(${i})" title="remover" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:15px">×</button></td>
    </tr>`).join('');
  document.getElementById('flx-pag-tbody').innerHTML = rows ||
    '<tr><td colspan="6" style="text-align:center;color:var(--text-ter);font-size:12px;padding:12px">Sem contas cadastradas. Clique em “+ adicionar conta”.</td></tr>';
}

function flxPagEdit(i, campo, val) {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const p = (cfg.pag[mes] || [])[i]; if (!p) return;
  if (campo === 'valor') p.valor = parseFloat(val) || 0;
  else if (campo === 'dia') p.dia = Math.min(31, Math.max(1, parseInt(val) || 1));
  else p[campo] = val;
  flxSalvarPag(cfg);
  flxRecompute();
}
function flxPagToggle(i) {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const p = (cfg.pag[mes] || [])[i]; if (!p) return;
  p.pago = !p.pago;
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}
// Rótulo manual de um movimento MP (por source_id) — identificação que a API não fornece.
function flxRotulo(sid) {
  if (!sid) return null;
  const cfg = flxGetConfig();
  return (cfg.rotulos && cfg.rotulos[String(sid)]) || null;
}
function flxRotular(sid, mes) {
  if (!sid) return;
  const atual = flxRotulo(sid) || '';
  const nome = prompt('Identificação deste movimento (ex.: "Álvaro", "Maria Elizete facção"):', atual);
  if (nome === null) return;
  const cfg = flxGetConfig();
  cfg.rotulos = cfg.rotulos || {};
  if (nome.trim()) cfg.rotulos[String(sid)] = nome.trim(); else delete cfg.rotulos[String(sid)];
  flxSalvarPag(cfg);
  // re-aplica em tudo que deriva dos dados MP
  if (window._flxMP && window._flxMP.mes === mes) {
    flxAplicarSaidasMP(window._flxMP.dados, mes);
    flxRecompute();
  }
  mpRenderCard('flx-mp', mes);
  const fin = document.getElementById('fin-mp'); if (fin && fin.innerHTML) mpRenderCard('fin-mp', document.getElementById('fin-mes') ? document.getElementById('fin-mes').value : mes);
}

// Expande/recolhe os recebimentos individuais de um dia no card REALIZADO
function flxToggleEntGrupo(grp) {
  let aberto = false;
  document.querySelectorAll('tr[data-grp="' + grp + '"]').forEach(tr => {
    aberto = tr.style.display === 'none';
    tr.style.display = aberto ? '' : 'none';
  });
  const ch = document.getElementById('chev-' + grp);
  if (ch) ch.style.transform = aberto ? 'rotate(90deg)' : '';
}

function flxIgnorados(cfg, mes) {
  return new Set((cfg.ignorados && cfg.ignorados[mes]) || []);
}
// Remove um lançamento direto da projeção (×). O id vai para a lista de ignorados do mês —
// itens automáticos (vendas/MP/tráfego) NÃO voltam nos próximos syncs. Desfazer: botão "recorrentes".
function flxProjRemover(id) {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  cfg.ignorados = cfg.ignorados || {};
  cfg.ignorados[mes] = cfg.ignorados[mes] || [];
  if (!cfg.ignorados[mes].includes(id)) cfg.ignorados[mes].push(id);
  cfg.pag[mes] = (cfg.pag[mes] || []).filter(p => p.id !== id);
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}

function flxPagDel(i) {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const rem = (cfg.pag[mes] || [])[i];
  if (rem && rem.id) {
    cfg.ignorados = cfg.ignorados || {};
    cfg.ignorados[mes] = cfg.ignorados[mes] || [];
    if (!cfg.ignorados[mes].includes(rem.id)) cfg.ignorados[mes].push(rem.id);
  }
  (cfg.pag[mes] || []).splice(i, 1);
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}
// Lançamento rápido de pagamento previsto direto no card da Projeção Diária.
function flxProjFormInit(mes) {
  const sel = document.getElementById('flx-proj-cat');
  if (sel && !sel.options.length) {
    CUSTO_DEFS.forEach(([k, l]) => { const o = document.createElement('option'); o.value = k; o.textContent = l; sel.appendChild(o); });
    sel.value = 'outros';
  }
  const diaEl = document.getElementById('flx-proj-dia');
  if (diaEl && !diaEl.value) {
    const hoje = new Date();
    const mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
    diaEl.value = (mes === mesAtual) ? hoje.getDate() : 1;
  }
}

function flxProjAdd() {
  const msg = document.getElementById('flx-proj-add-msg');
  const desc = (document.getElementById('flx-proj-desc').value || '').trim();
  const valor = parseFloat(document.getElementById('flx-proj-valor').value) || 0;
  const dia = Math.min(31, Math.max(1, parseInt(document.getElementById('flx-proj-dia').value) || 0));
  const cat = document.getElementById('flx-proj-cat').value || 'outros';
  if (!desc || valor <= 0 || !dia) { if (msg) msg.textContent = 'preencha descrição, dia e valor'; return; }
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  cfg.pag = cfg.pag || {}; cfg.pag[mes] = cfg.pag[mes] || [];
  cfg.pag[mes].push({ id: 'p' + Date.now(), desc, valor: Math.round(valor * 100) / 100, dia, cat, rec: false, pago: false });
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
  document.getElementById('flx-proj-desc').value = '';
  document.getElementById('flx-proj-valor').value = '';
  if (msg) { msg.textContent = '✓ adicionado'; setTimeout(() => { if (msg.textContent === '✓ adicionado') msg.textContent = ''; }, 2500); }
  document.getElementById('flx-proj-desc').focus();
}

function flxPagAdd() {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  cfg.pag[mes] = cfg.pag[mes] || [];
  const hoje = new Date();
  const diaBase = (mes === hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0')) ? hoje.getDate() : 1;
  cfg.pag[mes].push({ id: 'p' + Date.now(), desc: 'Nova conta', valor: 0, dia: diaBase, cat: 'outros', rec: false, pago: false });
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}
function flxResetRecorrentes() {
  if (!confirm('Recarregar as contas recorrentes padrão neste mês? As contas pontuais que você adicionou são mantidas; as recorrentes voltam ao modelo.')) return;
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  // desfaz também as remoções individuais (×) do mês — restaura tudo ao padrão
  cfg.ignorados = cfg.ignorados || {}; cfg.ignorados[mes] = [];
  // mantém pontuais E as auto-vendas (que são regeneradas pela sincronização de vendas)
  const preservar = (cfg.pag[mes] || []).filter(p => !p.rec || p.auto === 'vendas');
  cfg.pag[mes] = flxRecorrentesTemplate(mes, cfg.trafegoCfg, cfg.vendasAuto).concat(preservar);
  flxSalvarPag(cfg);
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}

// Regenera só as cobranças de tráfego (fracionadas) a partir da estimativa do mês e do limite de cobrança.
function flxRecalcTrafego() {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const est = parseFloat(document.getElementById('flx-trf-est').value) || 0;
  const lim = parseFloat(document.getElementById('flx-trf-lim').value) || 3000;
  const impEl = document.getElementById('flx-trf-imp');
  const imp = impEl ? (parseFloat(impEl.value) || 0) : FLX_TRAFEGO_DEFAULT.impostoPct;
  cfg.trafegoCfg = { estimativa: est, limite: lim, impostoPct: imp };
  // remove só as cobranças de tráfego recorrentes (mantém tráfego pontual manual, itens MP reais e as demais contas)
  const outras = (cfg.pag[mes] || []).filter(p => !(p.cat === 'trafego' && p.rec && p.auto !== 'mp'));
  cfg.pag[mes] = outras;
  cfg.pag[mes] = outras.concat(flxTrafegoLiquido(cfg, mes)); // mês corrente = saldo real Meta; futuros = estimativa
  flxSalvarPag(cfg);
  flxAtualizarMetaSaldo(mes, true); // força refresh do saldo devedor (ignora cache de 6h)
  flxRenderPagamentos(cfg, mes);
  flxRecompute();
}

function flxSalvarPag(cfg) {
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:fluxo_caixa', cfg);
  clearTimeout(window._flxSaveTimer);
  window._flxSaveTimer = setTimeout(() => salvarNuvem('fluxo_caixa', cfg), 900);
}

// ── Integração com as VENDAS Shopify: cada peça vendida vira custo de produção ──
// "Vendeu → precisa ser produzido → já é um custo". O custo (tecido+corte+costura+frete)
// das peças vendidas na semana é injetado como obrigação futura aos DOMINGOS.
// Custo por modelo vem da aba Precificação (vc:precificacao); conjuntos = soma das peças.

function flxPrecoCfg() { return loadLocal('vc:precificacao') || { global: {}, modelos: {} }; }

// Custo de produção (tecido/corte/costura) de 1 peça de um modelo. Frete vem separado (do pedido Shopify).
function flxCustoModelo(pc, slug, _depth) {
  _depth = _depth || 0;
  const g = pc.global || {};
  const md = (typeof MODELOS !== 'undefined' && MODELOS[slug]) || {};
  const cfgM = (pc.modelos && pc.modelos[slug]) || {};
  if (_depth < 3 && typeof CONJUNTO_PECAS !== 'undefined' && CONJUNTO_PECAS[slug]) {
    let t = 0, c = 0, s = 0;
    for (const peca of CONJUNTO_PECAS[slug]) {
      const pk = (typeof peca === 'string') ? peca : peca.key;
      const r = flxCustoModelo(pc, pk, _depth + 1);
      t += r.tecido; c += r.corte; s += r.costura;
    }
    return { tecido: t, corte: c, costura: s };
  }
  const consumo = (cfgM.consumo != null ? cfgM.consumo : (md.consumo || 0));
  const preco = cfgM.preco || md.preco || g.custoMetro || 0;
  return { tecido: (consumo || 0) * (preco || 0), corte: cfgM.corte || 0, costura: cfgM.costura || 0 };
}

// Busca vendas por modelo/semana no intervalo do mês. Retorna null se o endpoint não existir.
// Contrato: { semanas: { 'YYYY-MM-DD'(domingo): { unidades, receita_liquida, frete, porModelo:{slug:qtd} } }, naoMapeados:[{titulo,qtd}] }
async function flxCarregarVendas(mes) {
  const [Y, M] = mes.split('-').map(Number);
  const desde = mes + '-01';
  const ate = mes + '-' + String(new Date(Y, M, 0).getDate()).padStart(2, '0');
  try {
    const r = await fetch('/api/shopify-vendas-modelo?desde=' + desde + '&ate=' + ate + '&t=' + Date.now());
    if (!r.ok) return null;
    const d = await r.json();
    return (d && d.semanas) ? d : null;
  } catch (e) { return null; }
}

// Converte as vendas da semana em contas a pagar (auto:'vendas') distribuídas nos domingos.
function flxVendasParaPagamentos(vendas, incluir) {
  incluir = incluir || { tecido: true, corte: true, costura: true, frete: true };
  const pc = flxPrecoCfg();
  const out = [];
  const naoMap = new Set();
  for (const [domingo, sem] of Object.entries(vendas.semanas || {})) {
    const dia = parseInt(domingo.split('-')[2], 10);
    const ddmm = String(dia).padStart(2, '0') + '/' + domingo.split('-')[1];
    let tecido = 0, faccao = 0;
    for (const [slug, qtd] of Object.entries(sem.porModelo || {})) {
      const cst = flxCustoModelo(pc, slug);
      if ((cst.tecido + cst.corte + cst.costura) === 0) naoMap.add(slug);
      if (incluir.tecido) tecido += (cst.tecido || 0) * qtd;
      if (incluir.corte) faccao += (cst.corte || 0) * qtd;
      if (incluir.costura) faccao += (cst.costura || 0) * qtd;
    }
    const frete = incluir.frete ? (sem.frete || 0) : 0;
    if (tecido > 0) out.push({ id: 'vnd-' + domingo + '-tec', desc: 'Tecido das vendidas (sem. ' + ddmm + ')', valor: Math.round(tecido * 100) / 100, dia, cat: 'tecido', rec: true, auto: 'vendas', pago: false });
    if (faccao > 0) out.push({ id: 'vnd-' + domingo + '-fac', desc: 'Corte+costura das vendidas (sem. ' + ddmm + ')', valor: Math.round(faccao * 100) / 100, dia, cat: 'faccao', rec: true, auto: 'vendas', pago: false });
    if (frete > 0) out.push({ id: 'vnd-' + domingo + '-fre', desc: 'Frete das vendidas (sem. ' + ddmm + ')', valor: Math.round(frete * 100) / 100, dia, cat: 'logistica', rec: true, auto: 'vendas', pago: false });
  }
  return { pagamentos: out, naoMapeados: [...naoMap] };
}

// Puxa vendas e injeta o custo das vendidas no mês (substitui as auto:'vendas' antigas).
async function flxSincronizarVendas(silencioso) {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const st = document.getElementById('flx-vendas-status');
  if (st && !silencioso) st.textContent = 'lendo vendas Shopify…';
  const vendas = await flxCarregarVendas(mes);
  if (!vendas) {
    window._flxVendas = null;
    if (st) st.textContent = silencioso ? '' : 'sem dados de vendas (endpoint /api/shopify-vendas-modelo indisponível) — usando placeholders manuais';
    return;
  }
  window._flxVendas = vendas;
  const { pagamentos, naoMapeados } = flxVendasParaPagamentos(vendas, cfg.vendasIncluir);
  cfg.pag = cfg.pag || {};
  const manuais = (cfg.pag[mes] || []).filter(p => p.auto !== 'vendas');
  const ignV = flxIgnorados(cfg, mes);
  cfg.pag[mes] = manuais.concat(pagamentos.filter(p => !ignV.has(p.id)));
  saveLocal('vc:fluxo_caixa', cfg);
  // não escreve na nuvem aqui (é derivado das vendas; recalcula sempre) — evita conflito de sync
  if (modeloAtual === '__fluxo__') { flxRenderPagamentos(cfg, mes); flxRecompute(); }
  const totReceita = Object.values(vendas.semanas || {}).reduce((s, w) => s + (w.receita_liquida || 0), 0);
  const totUn = Object.values(vendas.semanas || {}).reduce((s, w) => s + (w.unidades || 0), 0);
  if (st) st.textContent = `${totUn} un vendidas · receita líq. ${finBRL(totReceita)}` + (naoMapeados.length ? ` · ⚠ ${naoMapeados.length} modelo(s) sem custo (ficha zerada): ${naoMapeados.slice(0, 4).join(', ')}` : '');
}

function flxRecompute() {
  const cfg = flxGetConfig();
  const mes = document.getElementById('flx-mes').value;
  const lista = (cfg.pag && cfg.pag[mes]) || [];
  const saldoHoje = flxSaldoTotal(cfg);

  const [Y, M] = mes.split('-').map(Number);
  const hoje = new Date();
  const ehMesAtual = (Y === hoje.getFullYear() && M === hoje.getMonth() + 1);
  const ehPassado = (Y < hoje.getFullYear()) || (Y === hoje.getFullYear() && M < hoje.getMonth() + 1);
  const ultimoDia = new Date(Y, M, 0).getDate();
  const diaInicio = ehMesAtual ? hoje.getDate() : 1;

  // Pagamentos que ainda vão sair = TUDO que não foi pago. Conta VENCIDA (dia < hoje) e não
  // paga continua devida — entra como se vencesse HOJE, marcada "vencida" (ex.: custo de
  // produção das vendidas de semanas passadas). Sem isso ela sumia da projeção e subestimava
  // o que o caixa ainda deve.
  const pend = lista.filter(p => !p.pago && (p.valor || 0) > 0)
    .map(p => (p.dia < diaInicio) ? Object.assign({}, p, { diaEfetivo: diaInicio, vencida: true })
                                  : Object.assign({}, p, { diaEfetivo: p.dia }));
  const aPagar = pend.reduce((s, p) => s + (p.valor || 0), 0);
  const jaPago = lista.filter(p => p.pago).reduce((s, p) => s + (p.valor || 0), 0);
  const totalMes = lista.reduce((s, p) => s + (p.valor || 0), 0);

  // Projeção dia-a-dia (conservadora: nenhuma entrada nova)
  const dias = [];
  let saldo = saldoHoje, menor = saldoHoje, diaMenor = diaInicio;
  for (let d = diaInicio; d <= ultimoDia; d++) {
    const saidas = pend.filter(p => p.diaEfetivo === d).reduce((s, p) => s + (p.valor || 0), 0);
    saldo -= saidas;
    if (saldo < menor) { menor = saldo; diaMenor = d; }
    if (saidas > 0) dias.push({ d, saidas, saldo });
  }
  const saldoFim = saldo;
  const cobertura = aPagar > 0 ? saldoHoje / aPagar : Infinity;
  const dd = d => String(d).padStart(2, '0') + '/' + String(M).padStart(2, '0');
  const corR = v => v >= 0 ? '#16a34a' : '#dc2626';

  // ── Métricas
  document.getElementById('flx-metrics').innerHTML = `
    <div class="metric"><div class="label">SALDO HOJE</div><div class="val val-areia" style="font-size:17px">${finBRL(saldoHoje)}</div></div>
    <div class="metric"><div class="label">A PAGAR (RESTANTE)</div><div class="val val-escuro" style="font-size:17px">${finBRL(aPagar)}</div></div>
    <div class="metric"><div class="label">SALDO FIM DO MÊS</div><div class="val" style="font-size:17px;color:${corR(saldoFim)}">${finBRL(saldoFim)}</div></div>
    <div class="metric"><div class="label">MENOR SALDO ${ehPassado ? '' : 'PROJETADO'}</div><div class="val" style="font-size:17px;color:${corR(menor)}">${finBRL(menor)}</div></div>`;

  // ── Banner de saúde
  const banner = document.getElementById('flx-banner');
  if (ehPassado) {
    banner.style.display = 'none';
  } else {
    banner.style.display = '';
    let cor, bg, icon, txt;
    if (menor < 0) {
      cor = '#dc2626'; bg = 'rgba(220,38,38,0.10)'; icon = 'ti-alert-triangle-filled';
      txt = `<b>Caixa fica negativo em ${dd(diaMenor)}</b> — faltam ${finBRL(Math.abs(menor))} para cobrir as contas do mês. Antecipe recebíveis, renegocie prazos ou reduza saídas.`;
    } else if (cobertura < 1.2) {
      cor = '#d97706'; bg = 'rgba(217,119,6,0.10)'; icon = 'ti-alert-circle';
      txt = `<b>Folga apertada.</b> O saldo cobre as contas, mas sobra só ${finBRL(saldoFim)} (${Math.round((cobertura - 1) * 100)}% de folga). Ponto mais baixo: ${finBRL(menor)} em ${dd(diaMenor)}.`;
    } else {
      cor = '#16a34a'; bg = 'rgba(22,163,74,0.10)'; icon = 'ti-circle-check-filled';
      txt = `<b>Caixa saudável.</b> Cobre todas as contas do mês com o dinheiro em conta. Sobra projetada ao fim do mês: ${finBRL(saldoFim)}. Ponto mais baixo: ${finBRL(menor)} em ${dd(diaMenor)}.`;
    }
    banner.style.borderLeft = '3px solid ' + cor;
    banner.style.background = bg;
    banner.innerHTML = `<div style="display:flex;gap:10px;align-items:flex-start;padding:12px 14px">
      <i class="ti ${icon}" style="font-size:20px;color:${cor};margin-top:1px"></i>
      <div style="font-size:13px;color:var(--text-pri);line-height:1.5">${txt}</div></div>`;
  }

  // ── Tabela de projeção diária (só dias com movimento)
  const projHead = `<tr style="color:var(--text-ter);font-size:11px">
      <th style="text-align:left;padding:6px 8px">Dia</th>
      <th style="text-align:left;padding:6px 8px">Contas do dia</th>
      <th style="text-align:right;padding:6px 8px">Saídas</th>
      <th style="text-align:right;padding:6px 8px">Saldo ${ehPassado ? '' : 'projetado'}</th></tr>`;
  const projRows = dias.map(row => {
    // uma conta por linha, com o valor individual à direita; vencidas destacadas
    const contasDia = pend.filter(p => p.diaEfetivo === row.d)
      .sort((a, b) => (b.vencida ? 1 : 0) - (a.vencida ? 1 : 0) || (b.valor || 0) - (a.valor || 0))
      .map(p => `<div style="display:flex;justify-content:space-between;gap:8px;padding:1px 0;align-items:center">
        <span>${p.vencida ? '<span style="color:#dc2626;font-weight:600">⚠ vencida ' + dd(p.dia) + '</span> — ' : ''}${p.desc}</span>
        <span style="white-space:nowrap;color:var(--text-ter)">− ${finBRL(p.valor || 0)}
          <button onclick="event.stopPropagation();flxProjRemover('${p.id}')" title="remover este lançamento da projeção (não volta nos syncs)" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:13px;padding:0 0 0 4px;vertical-align:middle">×</button></span></div>`)
      .join('');
    const critico = row.d === diaMenor && menor < saldoHoje;
    return `<tr style="border-top:1px solid #f0ede8;${critico ? 'background:rgba(217,119,6,0.06)' : ''}">
      <td style="padding:6px 8px;font-weight:600;vertical-align:top">${dd(row.d)}</td>
      <td style="padding:6px 8px;font-size:12px;color:var(--text-sec)">${contasDia}</td>
      <td style="padding:6px 8px;text-align:right;color:#b45309;vertical-align:top;white-space:nowrap">− ${finBRL(row.saidas)}</td>
      <td style="padding:6px 8px;text-align:right;font-weight:600;vertical-align:top;white-space:nowrap;color:${corR(row.saldo)}">${finBRL(row.saldo)}${critico ? ' <span style="font-size:9px;color:#d97706">◄ mais baixo</span>' : ''}</td></tr>`;
  }).join('');
  const linhaInicial = `<tr><td style="padding:6px 8px;font-weight:600;color:var(--text-ter)">${ehMesAtual ? 'hoje' : (ehPassado ? 'início' : 'dia 1')}</td><td></td><td></td><td style="padding:6px 8px;text-align:right;font-weight:700">${finBRL(saldoHoje)}</td></tr>`;

  // ── Card REALIZADO (separado): contas já pagas do mês (incl. pagamentos MP auto).
  // Informativas: o dinheiro já saiu e o saldo atual já reflete — sem coluna de saldo
  // (evita dupla contagem). Uma linha por pagamento; dia na primeira do grupo.
  const pagos = lista.filter(p => p.pago && (p.valor || 0) > 0);
  // Entradas reais do MP por dia (do último sync) — dinheiro que ENTROU no caixa
  const mpDados = (window._flxMP && window._flxMP.mes === mes && window._flxMP.dados && window._flxMP.dados.entradas)
    ? window._flxMP.dados.entradas : null;
  const movPorDia = {};
  pagos.forEach(p => { movPorDia[p.dia] = movPorDia[p.dia] || { ent: 0, entItens: [], pagos: [] }; movPorDia[p.dia].pagos.push(p); });
  if (mpDados && Array.isArray(mpDados.itens) && mpDados.itens.length) {
    // uma linha por recebimento (hora + valor) — cada Pix/TED visível individualmente
    mpDados.itens.forEach(t => {
      if (!t.dia || !t.dia.startsWith(mes) || !(t.valor > 0)) return;
      const d = parseInt(t.dia.slice(8, 10), 10);
      movPorDia[d] = movPorDia[d] || { ent: 0, entItens: [], pagos: [] };
      movPorDia[d].ent += t.valor;
      movPorDia[d].entItens.push(t);
    });
  } else if (mpDados) {
    Object.entries(mpDados.por_dia || {}).forEach(([iso, v]) => {
      if (!iso.startsWith(mes) || !(v > 0)) return;
      const d = parseInt(iso.slice(8, 10), 10);
      movPorDia[d] = movPorDia[d] || { ent: 0, entItens: [], pagos: [] };
      movPorDia[d].ent += v;
    });
  }
  const totalEntradas = Object.values(movPorDia).reduce((s, m) => s + m.ent, 0);
  const diasMov = Object.keys(movPorDia).map(Number).sort((a, b) => a - b);
  const realizadoRows = diasMov.map(d => {
    const m = movPorDia[d];
    const linhas = [];
    if (m.entItens && m.entItens.length) {
      // agrupado: uma linha por dia com a soma; clique expande os recebimentos individuais
      const grp = 'entgrp-' + mes.replace(/-/g, '') + '-' + d;
      linhas.push(`<tr style="border-top:1px solid #f0ede8;cursor:pointer" onclick="flxToggleEntGrupo('${grp}')" title="clique para ver os recebimentos individuais">
      <td style="padding:4px 8px;font-weight:600;color:var(--text-ter)">${dd(d)}</td>
      <td style="padding:4px 8px;font-size:12px;color:var(--text-sec)"><span id="chev-${grp}" style="display:inline-block;font-size:9px;color:var(--text-ter);transition:transform 0.15s">▸</span> Recebimentos Pix/TED (conta MP) · ${m.entItens.length}x</td>
      <td style="padding:4px 8px;text-align:right;color:#16a34a;white-space:nowrap;font-weight:600">+ ${finBRL(m.ent)}</td>
      <td style="padding:4px 8px;text-align:right;font-size:10px;color:var(--text-ter)">recebido</td></tr>`);
      m.entItens.slice().sort((a, b) => String(a.hora || '').localeCompare(String(b.hora || ''))).forEach(t => {
        const rot = flxRotulo(t.source_id);
        const quem = rot || t.origem || '';
        linhas.push(`<tr data-grp="${grp}" style="display:none;background:rgba(22,163,74,0.04)">
      <td style="padding:3px 8px"></td>
      <td style="padding:3px 8px 3px 24px;font-size:11px;color:var(--text-ter)">↳ ${quem ? '<b style="color:var(--text-sec)">' + quem + '</b> · ' : ''}recebido${t.hora ? ' às ' + t.hora : ''}${t.source_id ? ` <button onclick="flxRotular('${t.source_id}','${mes}')" title="identificar" style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:11px;padding:0">✎</button>` : ''}</td>
      <td style="padding:3px 8px;text-align:right;color:#16a34a;white-space:nowrap;font-size:11px">+ ${finBRL(t.valor)}</td>
      <td></td></tr>`);
      });
    } else if (m.ent > 0) linhas.push(`<tr style="border-top:1px solid #f0ede8">
      <td style="padding:4px 8px;font-weight:600;color:var(--text-ter)">${dd(d)}</td>
      <td style="padding:4px 8px;font-size:12px;color:var(--text-sec)">↓ Recebimentos Pix/TED (conta MP)</td>
      <td style="padding:4px 8px;text-align:right;color:#16a34a;white-space:nowrap;font-weight:600">+ ${finBRL(m.ent)}</td>
      <td style="padding:4px 8px;text-align:right;font-size:10px;color:var(--text-ter)">recebido</td></tr>`);
    m.pagos.slice().sort((a, b) => (b.valor || 0) - (a.valor || 0)).forEach((p, i) => {
      const primeiraLinha = linhas.length === 0;
      linhas.push(`<tr style="${primeiraLinha ? 'border-top:1px solid #f0ede8;' : ''}">
      <td style="padding:4px 8px;font-weight:600;color:var(--text-ter)">${primeiraLinha ? dd(d) : ''}</td>
      <td style="padding:4px 8px;font-size:12px;color:var(--text-sec)">✓ ${p.desc}</td>
      <td style="padding:4px 8px;text-align:right;color:#b45309;white-space:nowrap">− ${finBRL(p.valor || 0)}</td>
      <td style="padding:4px 8px;text-align:right;font-size:10px;color:var(--text-ter)">pago</td></tr>`);
    });
    return linhas.join('');
  }).join('');
  const realEl = document.getElementById('flx-realizado');
  if (realEl) {
    realEl.innerHTML = realizadoRows
      ? `<table style="width:100%;font-size:13px;border-collapse:collapse">
          <tr style="color:var(--text-ter);font-size:11px"><th style="text-align:left;padding:6px 8px">Dia</th><th style="text-align:left;padding:6px 8px">Movimento</th><th style="text-align:right;padding:6px 8px">Valor</th><th></th></tr>
          ${realizadoRows}
          ${totalEntradas > 0 ? `<tr style="border-top:2px solid var(--border);font-weight:700"><td style="padding:6px 8px"></td><td style="padding:6px 8px">Total recebido no mês (MP)</td><td style="padding:6px 8px;text-align:right;color:#16a34a">+ ${finBRL(totalEntradas)}</td><td></td></tr>` : ''}
          <tr style="${totalEntradas > 0 ? '' : 'border-top:2px solid var(--border);'}font-weight:700"><td style="padding:6px 8px"></td><td style="padding:6px 8px">Total já pago no mês</td><td style="padding:6px 8px;text-align:right;color:#b45309">− ${finBRL(jaPago)}</td><td></td></tr>
        </table>`
      : '<div style="font-size:12px;color:var(--text-ter);padding:6px 0">Nenhum movimento realizado neste mês ainda.</div>';
  }
  const realTotEl = document.getElementById('flx-realizado-total');
  if (realTotEl) realTotEl.textContent = (totalEntradas > 0 || jaPago > 0) ? ('+ ' + finBRL(totalEntradas) + '  ·  − ' + finBRL(jaPago)) : '';

  // ── Card PROJETADO (a vencer)
  document.getElementById('flx-proj').innerHTML = dias.length
    ? `<table style="width:100%;font-size:13px;border-collapse:collapse">${projHead}${linhaInicial}${projRows}</table>`
    : '<div style="font-size:12px;color:var(--text-ter);padding:8px">Nenhuma conta a vencer nesta janela.</div>';

  // ── Composição das saídas restantes por categoria
  const porCat = {};
  pend.forEach(p => { porCat[p.cat] = (porCat[p.cat] || 0) + (p.valor || 0); });
  const itens = Object.entries(porCat).map(([k, v]) => [flxCatNome(k), v, flxCatCor(k)]).sort((a, b) => b[1] - a[1]);
  const maxv = Math.max(...itens.map(i => i[1]), 1);
  document.getElementById('flx-chart').innerHTML = itens.map(i => `
    <div style="display:flex;align-items:center;gap:8px;margin:5px 0;font-size:12px">
      <span style="width:150px;color:var(--text-sec)">${i[0]}</span>
      <div style="flex:1;background:#f0ede8;border-radius:4px;height:16px;overflow:hidden"><div style="height:100%;width:${Math.round(i[1] / maxv * 100)}%;background:${i[2]}"></div></div>
      <span style="width:100px;text-align:right;font-weight:600">${finBRL(i[1])}</span>
      <span style="width:42px;text-align:right;color:var(--text-ter)">${aPagar ? Math.round(i[1] / aPagar * 100) : 0}%</span>
    </div>`).join('') || '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Nada a pagar nesta janela.</div>';

  // ── Rodapé do card de contas
  const rodape = document.getElementById('flx-pag-rodape');
  if (rodape) rodape.innerHTML = `Já pago no mês: <b>${finBRL(jaPago)}</b> · A pagar: <b>${finBRL(aPagar)}</b> · Total do mês: <b>${finBRL(totalMes)}</b>`;

  // ── Card Vendas × Custo de produção (por semana)
  const vEl = document.getElementById('flx-vendas');
  if (vEl) {
    const v = window._flxVendas;
    if (!v || !v.semanas || !Object.keys(v.semanas).length) {
      vEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:6px 0">Sem dados de vendas Shopify para este mês (endpoint /api/shopify-vendas-modelo ainda não publicado). Enquanto isso, tecido/facção entram pelos placeholders manuais.</div>';
    } else {
      const pc = flxPrecoCfg();
      const inc = cfg.vendasIncluir || { tecido: true, corte: true, costura: true, frete: true };
      let sumU = 0, sumR = 0, sumC = 0;
      const rows = Object.entries(v.semanas).sort((a, b) => a[0] < b[0] ? -1 : 1).map(([dom, sem]) => {
        const ddmm = dom.split('-')[2] + '/' + dom.split('-')[1];
        let custo = 0;
        for (const [slug, qtd] of Object.entries(sem.porModelo || {})) {
          const c = flxCustoModelo(pc, slug);
          if (inc.tecido) custo += (c.tecido || 0) * qtd;
          if (inc.corte) custo += (c.corte || 0) * qtd;
          if (inc.costura) custo += (c.costura || 0) * qtd;
        }
        if (inc.frete) custo += (sem.frete || 0);
        const rec = sem.receita_liquida || 0;
        const marg = rec ? (rec - custo) / rec * 100 : 0;
        sumU += sem.unidades || 0; sumR += rec; sumC += custo;
        return `<tr style="border-top:1px solid #f0ede8">
          <td style="padding:6px 8px">sem. até ${ddmm}</td>
          <td style="padding:6px 8px;text-align:right">${sem.unidades || 0}</td>
          <td style="padding:6px 8px;text-align:right;color:#16a34a">${finBRL(rec)}</td>
          <td style="padding:6px 8px;text-align:right;color:#b45309">${finBRL(custo)}</td>
          <td style="padding:6px 8px;text-align:right;font-weight:600;color:${marg >= 0 ? '#16a34a' : '#dc2626'}">${Math.round(marg)}%</td></tr>`;
      }).join('');
      const margT = sumR ? (sumR - sumC) / sumR * 100 : 0;
      vEl.innerHTML = `<table style="width:100%;font-size:13px;border-collapse:collapse">
        <tr style="color:var(--text-ter);font-size:11px"><th style="text-align:left;padding:6px 8px">Semana</th><th style="text-align:right;padding:6px 8px">Un.</th><th style="text-align:right;padding:6px 8px">Receita líq.</th><th style="text-align:right;padding:6px 8px">Custo produção</th><th style="text-align:right;padding:6px 8px">Margem</th></tr>
        ${rows}
        <tr style="border-top:2px solid var(--border);font-weight:700"><td style="padding:6px 8px">Total do mês</td><td style="padding:6px 8px;text-align:right">${sumU}</td><td style="padding:6px 8px;text-align:right;color:#16a34a">${finBRL(sumR)}</td><td style="padding:6px 8px;text-align:right;color:#b45309">${finBRL(sumC)}</td><td style="padding:6px 8px;text-align:right;color:${margT >= 0 ? '#16a34a' : '#dc2626'}">${Math.round(margT)}%</td></tr>
      </table>`;
    }
  }
}

// ─── FLUXO DE CAIXA renovado (24/11/2026, pedido da Bárbara: "quero uma aba mais intuitiva") ───
// Pergunta que a tela responde de cara: "dá pra pagar tudo desta semana? Quanto sobra?"
// A versão de julho comparava o saldo com TUDO o que vencia no mês sem contar venda nenhuma,
// então sempre parecia faltar dinheiro e ninguém usava (última gravação 16/10/2026).
// Aqui a conta é de 7 dias e assume que a loja vende como nas últimas 2 semanas:
//   sobra = saldo MP + vendas previstas − Meta − frete − cofrinhos − pagamentos da semana − piso
// Dados na linha `caixa` do vc_modelos (a antiga `fluxo_caixa` ficou intacta).
//   regras:  { id → {id, desc, valor, cat, freq: unica|semanal|mensal, inicio, fim?, parcelas?,
//             grupo?, cofrinho?, estimado?, apagado?, alt} }
//   estado:  { "regraId@AAAA-MM-DD" → {pago, em, valor?, data?, desc?, apagado?, alt} }
//   dividas: { id → {id, nome, total?, parcelas?, pagasAntes?, valorParcela?, apagado?, alt} }
//   semanas: { segunda AAAA-MM-DD → {pessoal, detalhe, alt} } (gravado pela conferência de segunda)
//   ajustes: {piso, freteDia, cofrinhoDia, alt}
// Mescla por item (o `alt` mais novo ganha): marcar pago no celular e editar no PC não se apagam.
const CX_KEY = 'caixa';
const CX_FATOR_META = 1.13832; // imposto que a Meta põe por cima do gasto (medido nas faturas de nov/2026)
// dasPct: o cofrinho DAS guarda sozinho 10% de cada venda (desde 28/09/2026), então esse dinheiro
// nunca fica livre. outrosDia: devolução, Ju por dia, sistemas avulsos (~R$ 300/dia em nov/2026).
// taxaPct: o que o Mercado Pago tira de cada venda até o dinheiro entrar (taxa a embutir de 4,5%,
// medida em nov/2026). Converte a meta de ENTRADA no MP em meta de VENDA na loja.
// piso: margem pra imprevisto (estorno, etiqueta a mais). Era R$ 3.500 pra segurar a cobrança da Meta,
// mas desde 24/11 a Meta tem linha própria no livre hoje e a projeção já desconta a Meta dia a dia
// (antes de a cobrança sair), então os R$ 3.500 contavam a Meta duas vezes. Ela: "porque esse piso?".
const CX_AJUSTES_PADRAO = { piso: 1000, freteDia: 400, cofrinhoDia: 342, dasPct: 10, outrosDia: 300, taxaPct: 4.5, alt: '' };
const CX_CATS = {
  producao: { nome: 'Produção', cor: '#9A7A56', icone: 'ti-scissors' },
  equipe:   { nome: 'Equipe', cor: '#2563eb', icone: 'ti-users' },
  contas:   { nome: 'Contas e sistemas', cor: '#7c3aed', icone: 'ti-receipt' },
  divida:   { nome: 'Dívida', cor: '#c2453d', icone: 'ti-building-bank' },
  meta:     { nome: 'Anúncio', cor: '#0ea5e9', icone: 'ti-speakerphone' },
  pessoal:  { nome: 'Pessoal', cor: '#db2777', icone: 'ti-user' },
  outros:   { nome: 'Outros', cor: '#6b7280', icone: 'ti-dots' },
};

function cxIso(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function cxSomaDias(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return cxIso(new Date(y, m - 1, d + n));
}
function cxHoje() { return cxIso(new Date()); }
// Segunda-feira da semana de `iso` (semana de segunda a domingo, como a conferência).
function cxSegunda(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return cxSomaDias(iso, -((dow + 6) % 7));
}

// Datas em que uma regra cai entre `de` e `ate` (inclusive). Mensal no dia 31 cai no último dia
// de meses curtos. `n` = número da parcela (1, 2, …) quando a regra é mensal.
function cxOcorrencias(r, de, ate) {
  const out = [];
  if (!r || r.apagado) return out;
  const ini = r.inicio;
  if (!ini || !/^\d{4}-\d{2}-\d{2}$/.test(ini)) return out;
  const fim = r.fim || null;
  if (r.freq === 'semanal') {
    let d = ini, n = 1;
    while (d <= ate && n <= 800) {
      if (d >= de && (!fim || d <= fim)) out.push({ data: d, n });
      d = cxSomaDias(d, 7); n++;
    }
  } else if (r.freq === 'mensal') {
    const [y0, m0, d0] = ini.split('-').map(Number);
    const total = r.parcelas || 600;
    for (let k = 0; k < total; k++) {
      const ultimo = new Date(y0, m0 + k, 0).getDate();
      const iso = cxIso(new Date(y0, m0 - 1 + k, Math.min(d0, ultimo)));
      if (iso > ate || (fim && iso > fim)) break;
      if (iso >= de) out.push({ data: iso, n: k + 1 });
    }
  } else if (ini >= de && ini <= ate && (!fim || ini <= fim)) {
    out.push({ data: ini, n: 1 });
  }
  return out;
}

// Lista cada pagamento (instância) entre `de` e `ate`, já com o que foi marcado ou mudado.
function cxInstancias(cfg, de, ate) {
  const lst = [];
  const estado = (cfg && cfg.estado) || {};
  for (const r of Object.values((cfg && cfg.regras) || {})) {
    if (!r || r.apagado) continue;
    // Janela larga: uma ocorrência pode ter sido empurrada pra dentro (ou pra fora) do período.
    for (const o of cxOcorrencias(r, cxSomaDias(de, -45), cxSomaDias(ate, 45))) {
      const id = r.id + '@' + o.data;
      const e = estado[id] || {};
      if (e.apagado) continue;
      const data = e.data || o.data;
      if (data < de || data > ate) continue;
      const valorProprio = typeof e.valor === 'number';
      lst.push({
        id, regra: r.id, data, dataOriginal: o.data,
        desc: e.desc || r.desc || '(sem nome)',
        valor: valorProprio ? e.valor : (Number(r.valor) || 0),
        cat: CX_CATS[r.cat] ? r.cat : 'outros',
        estimado: !!r.estimado && !valorProprio,
        cofrinho: !!r.cofrinho,
        grupo: r.grupo || null,
        freq: r.freq || 'unica',
        parcela: r.freq === 'mensal' && r.parcelas ? o.n + '/' + r.parcelas : null,
        pago: !!e.pago,
        pagoEm: e.em || null,
        manual: !!e.manual,
      });
    }
  }
  return lst.sort((a, b) => a.data.localeCompare(b.data) || (b.valor - a.valor));
}

// A conta do topo, dia a dia: saldo de hoje + vendas − DAS automático − Meta − frete − cofrinhos −
// gastos miúdos, e cada pagamento no seu dia. A folga é o PIOR dia dos próximos `dias` menos o piso.
// A 1ª versão (24/11/2026) olhava só 7 dias: o Pix de R$ 6.500 ao Álvaro em 01/12 ficava fora da
// janela de terça e a tela mostrava "sobra R$ 20 mil". A Bárbara: "isso aqui não tá correto".
// `contas` = pagamentos não pagos e fora do cofrinho; os atrasados contam já no dia de hoje.
function cxProjecao(p) {
  const dias = p.dias || 30;
  const r = v => Math.round(v * 100) / 100;
  const ent = Number(p.entradaDia) || 0, das = (Number(p.dasPct) || 0) / 100;
  const liquidoDia = ent * (1 - das) - (Number(p.metaDia) || 0) - (Number(p.freteDia) || 0) - (Number(p.cofrinhoDia) || 0) - (Number(p.outrosDia) || 0);
  const contas = (p.contas || []).slice().sort((a, b) => a.data.localeCompare(b.data));
  let saldo = Number(p.saldo) || 0, ci = 0, pior = null;
  for (let d = 0; d <= dias; d++) {
    const data = cxSomaDias(p.hoje, d);
    if (d > 0) saldo += liquidoDia;
    while (ci < contas.length && contas[ci].data <= data) saldo -= Number(contas[ci++].valor) || 0;
    if (d < (p.aPartirDe || 0)) continue;
    if (!pior || saldo < pior.saldo - 0.005) pior = { data, saldo: r(saldo), dias: d };
  }
  const n = pior.dias;
  return {
    pior,
    folga: r(pior.saldo - (Number(p.piso) || 0)),
    ate: {
      entradas: r(ent * n), das: r(ent * n * das), meta: r((Number(p.metaDia) || 0) * n),
      frete: r((Number(p.freteDia) || 0) * n), cofrinhos: r((Number(p.cofrinhoDia) || 0) * n),
      outros: r((Number(p.outrosDia) || 0) * n),
      contas: r(contas.filter(c => c.data <= pior.data).reduce((t, c) => t + (Number(c.valor) || 0), 0)),
    },
  };
}

// Meta de venda do dia (24/11/2026: ela pediu "livre hoje + meta" no lugar da previsão negativa,
// "não faz sentido montar esse quadro negativo, pra dar essa ansiedade toda"). É o quanto precisa
// ENTRAR por dia no Mercado Pago (venda liberada, já sem taxa) pra pagar tudo da lista, a Meta, o
// frete, os cofrinhos, o DAS e os gastos miúdos dos próximos 30 dias sem o saldo furar o piso.
// Conta de amanhã em diante: o que vence hoje e já passa do saldo nenhuma venda futura resolve.
function cxMetaVenda(base) {
  const com = e => cxProjecao(Object.assign({}, base, { entradaDia: e, aPartirDe: 1 }));
  const zero = com(0);
  if (zero.folga >= 0) return { porDia: 0, ate: zero.pior.data };
  let lo = 0, hi = 100000;
  if (com(hi).folga < 0) return { porDia: null, ate: null };
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (com(m).folga >= 0) hi = m; else lo = m; }
  return { porDia: Math.ceil(hi / 10) * 10, ate: com(hi).pior.data };
}

// Livre hoje: o dinheiro que existe agora, tirando o piso e o que vence até depois de amanhã.
// Nunca negativo: no pior caso é zero ("hoje não tem sobra").
// A Meta cobra quando o gasto acumulado chega a R$ 3.000 (R$ 3.415 com o imposto), a cada ~2 dias.
// Dia previsto = hoje + o que falta pro limite ÷ ritmo de gasto por dia (sem imposto).
function cxProximaMeta(acumulado, ritmoDia, hoje, limite, fator) {
  if (typeof acumulado !== 'number' || !(ritmoDia > 0)) return null;
  const lim = limite || 3000;
  const dias = acumulado >= lim ? 0 : Math.ceil((lim - acumulado) / ritmoDia);
  return { data: cxSomaDias(hoje, dias), valor: Math.round(lim * (fator || 1) * 100) / 100 };
}

// Livre hoje: o dinheiro que existe agora, tirando o piso, o que vence até depois de amanhã e a
// cobrança da Meta se ela cair nesse prazo (24/11, ela: "você não colocou a meta no cálculo, pois
// daqui 2 dias vai bater os 3k"). Nunca negativo: no pior caso é zero ("hoje não tem sobra").
function cxLivreHoje(saldo, piso, contas, hoje, proxMeta) {
  const ate = cxSomaDias(hoje, 2);
  const vence = (contas || []).filter(i => i.data <= ate).reduce((t, i) => t + (Number(i.valor) || 0), 0);
  const meta = proxMeta && proxMeta.data <= ate ? Number(proxMeta.valor) || 0 : 0;
  return {
    livre: Math.max(0, Math.round(((Number(saldo) || 0) - (Number(piso) || 0) - vence - meta) * 100) / 100),
    vence: Math.round(vence * 100) / 100, meta, ate,
  };
}

// Quanto já foi e quanto falta de uma dívida, somando as parcelas marcadas como pagas.
function cxDivida(d, insts) {
  const doGrupo = (insts || []).filter(i => i.grupo === d.id);
  const pagas = doGrupo.filter(i => i.pago);
  const vp = Number(d.valorParcela) || 0;
  const total = Number(d.total) || (Number(d.parcelas) || 0) * vp;
  const pago = Math.round(((Number(d.pagoAntes) || 0) + (Number(d.pagasAntes) || 0) * vp + pagas.reduce((s, i) => s + i.valor, 0)) * 100) / 100;
  const falta = Math.max(0, Math.round((total - pago) * 100) / 100);
  const proxima = doGrupo.filter(i => !i.pago).sort((a, b) => a.data.localeCompare(b.data))[0] || null;
  return {
    total, pago, falta,
    pct: total > 0 ? Math.min(100, Math.round(pago / total * 100)) : 0,
    pagasN: (Number(d.pagasAntes) || 0) + pagas.length,
    parcelas: Number(d.parcelas) || null,
    proxima: proxima ? { data: proxima.data, valor: proxima.valor } : null,
  };
}

// Como cada pagamento aparece no Mercado Pago (nome de quem recebeu ou da loja), em minúsculas e
// sem acento. Regra criada na tela usa o campo "Como aparece no Mercado Pago" (regra.chaves).
const CX_CHAVES_PADRAO = {
  'alvaro-1': ['alvaro'], 'alvaro-2': ['alvaro'], 'alvaro-3': ['alvaro'],
  nubank: ['barbara schmitt'], madalena: ['madalena'], marcelly: ['marcelly'],
  tecido: ['costa rica', 'porto alegre', 'makro'], corte: ['anselmo'], costura: ['elizete'],
  shopify: ['shopify'], confseg: ['confseg'], anthropic: ['claude ai', 'anthropic'],
  'simples-p2': ['receita federal', 'simples nacional'],
};
function cxNorm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim(); }
function cxChaves(r) {
  const lst = Array.isArray(r && r.chaves) ? r.chaves : (CX_CHAVES_PADRAO[r && r.id] || CX_CHAVES_PADRAO[String(r && r.id).split('-')[0]] || []);
  return lst.map(cxNorm).filter(c => c.length >= 3);
}
function cxDiasEntre(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 864e5);
}

// Baixa automática (pedido de 24/11/2026: "isso precisa ser tudo intuitivo, automático").
// Cada saída do MP (nome + valor exato, lida do site pelo puxar-saidas-mp.js) procura o pagamento
// da lista com a mesma palavra-chave e a data mais perto (até 3 dias nos semanais, 10 nos outros).
// Valor fixo (sem "estimado") só casa se bater com folga de 5%: o Pix de R$ 2.500 do conserto do
// carro ao Álvaro não pode dar baixa na parte de R$ 5.000 da fatura, e o DAS de R$ 3.664,61 pago à
// Receita em 23/11 não pode virar a parcela 2 do Simples (R$ 3.308,50), que também vai pra Receita. Vários Pix na mesma ocorrência
// somam (tecido de 2 fornecedores). O que ela marcou ou desmarcou à mão (`manual`) não é tocado.
function cxCasarMp(insts, regras, itens) {
  const out = insts.map(i => Object.assign({}, i));
  const porInst = new Map(), usados = new Set();
  const lst = (itens || []).filter(it => it && it.id && it.d && it.v > 0).slice().sort((a, b) => String(a.d).localeCompare(String(b.d)));
  for (const it of lst) {
    const nome = cxNorm(it.n), data = cxIso(new Date(it.d));
    let melhor = null;
    for (const i of out) {
      if (i.manual) continue;
      const r = (regras || {})[i.regra];
      const ch = cxChaves(r);
      if (!ch.length || !ch.some(c => nome.includes(c))) continue;
      const dist = Math.abs(cxDiasEntre(i.data, data));
      if (dist > (i.freq === 'semanal' ? 3 : 10)) continue;
      if (!r.estimado && Math.abs(it.v - i.valor) > Math.max(i.valor * 0.05, 30)) continue;
      if (!melhor || dist < melhor.dist) melhor = { i, dist };
    }
    if (!melhor) {
      // Pix que paga várias semanas de uma vez (04/12/2026: R$ 360 pra Manu em 03/12 = 3 x R$ 120,
      // e as semanas dela ficavam "atrasadas"). Valor fixo, múltiplo exato (2 a 6 vezes) do valor da
      // regra: dá baixa nas k semanas mais antigas ainda em aberto, até 7 dias depois do Pix.
      for (const rid of new Set(out.map(i => i.regra))) {
        const r = (regras || {})[rid];
        if (!r || r.estimado || r.freq !== 'semanal' || rid === 'nubank') continue; // Pix grande pra ela é gasto, não Nubank adiantado
        const ch = cxChaves(r);
        if (!ch.length || !ch.some(c => nome.includes(c))) continue;
        const abertas = out.filter(i => i.regra === rid && !i.manual && !i.pago && !porInst.has(i.id) && i.valor > 0
          && cxDiasEntre(i.data, data) <= 42 && cxDiasEntre(data, i.data) <= 7).sort((a, b) => a.data.localeCompare(b.data));
        if (abertas.length < 2) continue;
        const k = Math.round(it.v / abertas[0].valor);
        if (k < 2 || k > 6 || k > abertas.length) continue;
        const soma = abertas.slice(0, k).reduce((t, i) => t + i.valor, 0);
        if (Math.abs(it.v - soma) > Math.max(soma * 0.05, 30)) continue;
        for (const i of abertas.slice(0, k)) porInst.set(i.id, [Object.assign({}, it, { v: Math.round(it.v / k * 100) / 100, n: it.n + ' (1 de ' + k + ' semanas)' })]);
        usados.add(it.id);
        break;
      }
      continue;
    }
    if (!porInst.has(melhor.i.id)) porInst.set(melhor.i.id, []);
    porInst.get(melhor.i.id).push(it);
    usados.add(it.id);
  }
  for (const i of out) {
    const m = porInst.get(i.id);
    if (!m) continue;
    i.pago = true; i.auto = true; i.estimado = false;
    i.valor = Math.round(m.reduce((t, x) => t + x.v, 0) * 100) / 100;
    i.pagoEm = cxIso(new Date(m[m.length - 1].d));
    i.mp = m.map(x => x.n + ' ' + x.v);
  }
  return { insts: out, usados };
}

// ── Cofrinho das parcelas (24/11/2026) ─────────────────────────────────────────
// Um cofrinho só pro acordo do MP e a parcela do Simples (o DAS segue no automático de 10%).
// Quem alimenta é o robô do WhatsApp do cofrinho (número Business): ele manda lembretes ao longo
// do dia e a RESPOSTA dela confirma que guardou ("quando eu responder é porque já reservei").
// movs: {id → {d, tipo: 'saldo'|'guardou'|'tirou', v}}. 'saldo' é o valor que ela informou que
// tinha no cofrinho naquela hora e zera a conta dali pra frente.
function cxSaldoCofrinho(cof) {
  const movs = Object.values((cof && cof.movs) || {}).filter(m => m && !m.apagado && m.d).sort((a, b) => String(a.d).localeCompare(String(b.d)));
  let saldo = 0, conhecido = false, ultimo = null;
  for (const m of movs) {
    const v = Number(m.v) || 0;
    if (m.tipo === 'saldo') { saldo = v; conhecido = true; }
    else if (m.tipo === 'guardou') saldo += v;
    else if (m.tipo === 'tirou') saldo -= v;
    ultimo = m.d;
  }
  return { saldo: Math.round(saldo * 100) / 100, conhecido, ultimo };
}

// Quanto guardar por dia pra cobrir cada saída do cofrinho até a véspera: o maior ritmo entre as
// datas (uma parcela perto pede mais que uma longe).
function cxRitmoCofrinho(saldo, saidas, hoje) {
  let acum = 0, ritmo = 0, aperto = null;
  for (const sd of (saidas || []).slice().sort((a, b) => a.data.localeCompare(b.data))) {
    acum += Number(sd.valor) || 0;
    const dias = Math.max(1, cxDiasEntre(hoje, sd.data));
    const r = Math.max(0, acum - (Number(saldo) || 0)) / dias;
    if (r > ritmo) { ritmo = r; aperto = sd; }
  }
  return { porDia: Math.ceil(ritmo / 10) * 10, aperto };
}

// Avisos do topo: o que precisa acontecer até depois de amanhã.
function cxAvisos(insts, cofSaldo, hoje) {
  const ate = cxSomaDias(hoje, 2);
  const out = [];
  const doCof = insts.filter(i => i.cofrinho && !i.pago && i.data <= ate).sort((a, b) => a.data.localeCompare(b.data));
  let resta = Number(cofSaldo) || 0;
  for (const i of doCof) {
    const quando = i.data < hoje ? 'Atrasado' : (i.data === hoje ? 'Hoje' : 'Até ' + cxRotDia(i.data));
    const falta = Math.max(0, i.valor - resta);
    resta = Math.max(0, resta - i.valor);
    out.push({ tipo: falta > 0 ? 'alerta' : 'acao', texto: quando + ': tirar ' + cxR(i.valor, true) + ' do cofrinho e pagar ' + i.desc + (falta > 0 ? '. Faltam ' + cxR(falta) + ' no cofrinho' : '') + '.' });
  }
  const dia = Number(hoje.slice(8, 10));
  if (dia >= 18 && dia <= 20) out.push({ tipo: 'acao', texto: 'Dia 20: tirar o valor da guia do DAS do cofrinho do DAS e pagar (fim de semana ou feriado passa pro dia útil seguinte).' });
  const atrasadas = insts.filter(i => !i.pago && !i.cofrinho && i.data < hoje);
  if (atrasadas.length) out.push({ tipo: 'alerta', texto: atrasadas.length + (atrasadas.length > 1 ? ' pagamentos atrasados' : ' pagamento atrasado') + ' na lista, somando ' + cxR(atrasadas.reduce((t, i) => t + i.valor, 0)) + '.' });
  return out;
}

// Junta versões (nuvem, este aparelho, …): em cada item ganha o `alt` mais novo.
function cxMesclar(...fontes) {
  const out = { versao: 2, regras: {}, estado: {}, dividas: {}, semanas: {}, ajustes: null };
  const junta = (alvo, mapa) => {
    for (const [k, v] of Object.entries(mapa || {})) {
      if (!v || typeof v !== 'object') continue;
      const a = alvo[k];
      if (!a || String(v.alt || '') > String(a.alt || '')) alvo[k] = v;
    }
  };
  for (const f of fontes) {
    if (!f || typeof f !== 'object') continue;
    junta(out.regras, f.regras); junta(out.estado, f.estado);
    junta(out.dividas, f.dividas); junta(out.semanas, f.semanas);
    if (f.ajustes && (!out.ajustes || String(f.ajustes.alt || '') > String(out.ajustes.alt || ''))) out.ajustes = f.ajustes;
    if (f.mp && (!out.mp || String(f.mp.at || '') > String(out.mp.at || ''))) out.mp = f.mp;
    if (f.cofrinho && typeof f.cofrinho === 'object') {
      const c = out.cofrinho || (out.cofrinho = { movs: {}, pedidos: {} });
      junta(c.movs, f.cofrinho.movs); junta(c.pedidos, f.cofrinho.pedidos);
      if (String(f.cofrinho.alt || '') >= String(c.alt || '')) { c.alt = f.cofrinho.alt; c.nome = f.cofrinho.nome; c.numero = f.cofrinho.numero; }
    }
  }
  out.ajustes = Object.assign({}, CX_AJUSTES_PADRAO, out.ajustes || {});
  return out;
}

// Primeira carga: o que estava combinado em 24/11/2026. Valores "estimado" são média de novembro.
function cxSemente() {
  const alt = '2026-11-24T00:00:00.000Z';
  const R = (id, desc, valor, cat, freq, inicio, extra) => [id, Object.assign({ id, desc, valor, cat, freq, inicio, alt }, extra || {})];
  const regras = Object.fromEntries([
    R('alvaro-1', 'Álvaro, fatura do Itaú (1ª parte)', 5000, 'divida', 'unica', '2026-11-24', { grupo: 'alvaro' }),
    R('alvaro-2', 'Álvaro, fatura do Itaú (2ª parte)', 6500, 'divida', 'unica', '2026-12-01', { grupo: 'alvaro' }),
    R('alvaro-3', 'Álvaro, fatura do Itaú (última parte)', 6491.20, 'divida', 'unica', '2026-12-11', { grupo: 'alvaro' }),
    R('simples-p2', 'Simples, parcela 2 (guia vale até 30/11)', 3308.50, 'divida', 'unica', '2026-11-30', { grupo: 'simples', cofrinho: true }),
    R('acordo-mp', 'Acordo Mercado Pago', 3797.79, 'divida', 'mensal', '2026-12-07', { grupo: 'acordo-mp', parcelas: 12, cofrinho: true }),
    R('nubank', 'Seu Pix pro Nubank', 500, 'pessoal', 'semanal', '2026-11-27'),
    R('tecido', 'Tecido da semana', 4400, 'producao', 'semanal', '2026-11-30', { estimado: true }),
    R('corte', 'Anselmo, corte', 1000, 'producao', 'semanal', '2026-12-01', { estimado: true }),
    R('costura', 'Elizete, costura', 2700, 'producao', 'semanal', '2026-11-29', { estimado: true }),
    R('marcelly', 'Marcelly, salário', 2000, 'equipe', 'mensal', '2026-12-05', { estimado: true }),
    R('madalena', 'Madalena', 1540, 'equipe', 'mensal', '2026-12-05', { estimado: true }),
    R('shopify', 'Shopify', 1156, 'contas', 'mensal', '2026-12-08', { estimado: true }),
    R('confseg', 'Confseg, contabilidade', 760, 'contas', 'mensal', '2026-12-10', { estimado: true }),
    R('anthropic', 'Anthropic (Claude)', 600, 'contas', 'mensal', '2026-12-20', { estimado: true }),
  ]);
  const dividas = {
    alvaro: { id: 'alvaro', nome: 'Fatura do Itaú do Álvaro', total: 17991.20, alt },
    'acordo-mp': { id: 'acordo-mp', nome: 'Acordo Mercado Pago (12x)', total: 45573.48, alt },
    simples: { id: 'simples', nome: 'Parcelamento do Simples (60x)', parcelas: 60, pagasAntes: 1, valorParcela: 3308.50, alt },
  };
  return { versao: 2, regras, estado: {}, dividas, semanas: {}, ajustes: Object.assign({}, CX_AJUSTES_PADRAO, { alt }) };
}

// ── Tela ──────────────────────────────────────────────────────────────────────
function cxR(v, centavos) {
  const n = Number(v) || 0;
  return 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: centavos ? 2 : 0, maximumFractionDigits: centavos ? 2 : 0 });
}
function cxEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function cxRotDia(iso) {
  const hoje = cxHoje();
  if (iso === hoje) return 'hoje';
  if (iso === cxSomaDias(hoje, 1)) return 'amanhã';
  if (iso === cxSomaDias(hoje, -1)) return 'ontem';
  const [y, m, d] = iso.split('-').map(Number);
  const sem = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][new Date(y, m - 1, d).getDay()];
  return sem + ' ' + String(d).padStart(2, '0') + '/' + String(m).padStart(2, '0');
}
function cxAgora() { return new Date().toISOString(); }

async function renderFluxo(forcar) {
  if (!window._cx) window._cx = { cfg: null, api: {}, verPagos: false };
  const cx = window._cx;
  if (!cx.cfg) {
    const local = loadLocal('vc:' + CX_KEY);
    if (local && local.regras) cx.cfg = cxMesclar(local);
  }
  cxDesenhar();
  const nuvem = await carregarNuvem(CX_KEY);
  if (nuvem === null) {
    // Linha ainda não existe: nasce com o combinado de 24/11 (e o que este aparelho tiver).
    cx.cfg = cxMesclar(cxSemente(), cx.cfg);
    cxGravar();
  } else if (nuvem) {
    cx.cfg = cxMesclar(nuvem, cx.cfg);
    saveLocal('vc:' + CX_KEY, cx.cfg);
    cx.nuvemFalhou = false;
  } else {
    cx.nuvemFalhou = true; // leitura falhou: segue com a cópia deste aparelho
    if (!cx.cfg) cx.cfg = cxMesclar(cxSemente());
  }
  cxDesenhar();
  cxPuxarDados(forcar);
}

// Grava já neste aparelho e, logo depois, mescla com a nuvem antes de subir (nunca às cegas).
function cxGravar() {
  const cx = window._cx;
  if (!cx || !cx.cfg) return;
  saveLocal('vc:' + CX_KEY, cx.cfg);
  clearTimeout(cx.timer);
  cx.timer = setTimeout(async () => {
    const nuvem = await carregarNuvem(CX_KEY);
    if (nuvem !== undefined) cx.cfg = cxMesclar(nuvem, cx.cfg);
    cx.cfg.updated_at = cxAgora();
    saveLocal('vc:' + CX_KEY, cx.cfg);
    await salvarNuvem(CX_KEY, cx.cfg);
    cxDesenhar();
  }, 500);
}

async function cxPuxarDados(forcar) {
  const cx = window._cx;
  if (!forcar && cx.api.em && Date.now() - cx.api.em < 3 * 60 * 1000) return;
  const hoje = cxHoje(), seg = cxSegunda(hoje);
  const pegar = async u => { try { const r = await fetch(u, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch (e) { return null; } };
  const [saldo, saidas, mov, meta, painel] = await Promise.all([
    pegar('/api/mp-saldo'),
    pegar('/api/mp-saidas?desde=' + cxSomaDias(hoje, -35) + '&ate=' + hoje),
    pegar('/api/mp-movimentos?desde=' + cxSomaDias(hoje, -28) + '&ate=' + hoje),
    pegar('/api/meta-cobrancas?dias=28'),
    pegar('/api/painel-diario?dias=8'),
  ]);
  const api = { em: Date.now() };
  if (saldo && typeof saldo.disponivel === 'number') { api.saldo = saldo.disponivel; api.saldoRef = saldo.referencia || null; }
  // Compras no cartão/conta (Shopify, Claude, Meta…) vêm direto da API do MP, sem depender de e-mail.
  if (saidas && Array.isArray(saidas.itens)) {
    api.cartao = saidas.itens.filter(x => x && x.valor > 0 && /approved|authorized/.test(String(x.status)))
      .map(x => ({ id: 'pag-' + x.id, d: x.data, n: x.descricao || '', v: Math.round(Number(x.valor) * 100) / 100, k: 'store' }));
  }
  // Vendas e Meta na MESMA janela (14 ou 28 dias), escolhendo a que deixa menos dinheiro por dia.
  // Misturar janelas exagera: em 24/11 a de 14 dias tinha a Meta da Black (R$ 1.773/dia) e a de
  // 28 as vendas fracas do começo do mês (R$ 4.608/dia), e a tela previa falta de R$ 9 mil.
  const pd = (mov && mov.entradas && mov.entradas.por_dia) || null;
  const cobr = (meta && Array.isArray(meta.cobrancas)) ? meta.cobrancas : null;
  // "Ontem vendeu" é venda da LOJA (Shopify, pedidos pagos), não o que o MP liberou no dia: em 24/11
  // a tela disse "ontem entrou R$ 9.456" (cartão de dias anteriores caindo) e ela: "ontem vendeu 4k".
  if (painel && Array.isArray(painel.linhas)) {
    const porDia = Object.fromEntries(painel.linhas.map(l => [l.dia, Number(l.receita) || 0]));
    const pedDia = Object.fromEntries(painel.linhas.map(l => [l.dia, Number(l.pedidos) || 0]));
    const ontemD = cxSomaDias(hoje, -1);
    if (ontemD in porDia) { api.ontem = porDia[ontemD]; api.ontemPedidos = pedDia[ontemD]; }
    if (hoje in porDia) { api.vendaHoje = porDia[hoje]; api.pedidosHoje = pedDia[hoje]; }
    let t7 = 0, n7 = 0; for (let i = 1; i <= 7; i++) { const d = cxSomaDias(hoje, -i); if (d in porDia) { t7 += porDia[d]; n7++; } }
    if (n7) api.media7 = Math.round(t7 / n7 * 100) / 100;
  }
  if (pd) api.semanaEntrou = Object.entries(pd).filter(([d]) => d >= seg && d <= hoje).reduce((s, [, v]) => s + (Number(v) || 0), 0);
  if (meta && typeof meta.saldo_acumulado_agora === 'number') api.metaAcum = meta.saldo_acumulado_agora;
  if (cobr) {
    // Ritmo pelo intervalo entre as cobranças da última semana (cada uma = R$ 3.000 de gasto).
    const sem = cobr.map(c => new Date(c.quando).getTime()).filter(t => Date.now() - t < 8 * 864e5).sort((a, b) => a - b);
    if (sem.length >= 2) api.metaRitmo = Math.round(3000 * (sem.length - 1) / ((sem[sem.length - 1] - sem[0]) / 864e5));
  }
  if (cobr) api.semanaMeta = cobr.filter(c => cxIso(new Date(c.quando)) >= seg).reduce((s, c) => s + (Number(c.valor) || 0) * CX_FATOR_META, 0);
  if (pd && cobr) {
    const das = (Object.assign({}, CX_AJUSTES_PADRAO, (cx.cfg && cx.cfg.ajustes) || {}).dasPct || 0) / 100;
    const janela = n => {
      let ent = 0; for (let i = 1; i <= n; i++) ent += Number(pd[cxSomaDias(hoje, -i)]) || 0;
      const lim = Date.now() - n * 864e5;
      const met = cobr.filter(c => new Date(c.quando).getTime() >= lim).reduce((s, c) => s + (Number(c.valor) || 0), 0) * CX_FATOR_META;
      return { n, entradaDia: Math.round(ent / n * 100) / 100, metaDia: Math.round(met / n * 100) / 100 };
    };
    const [j14, j28] = [janela(14), janela(28)];
    const liq = j => j.entradaDia * (1 - das) - j.metaDia;
    const esc = liq(j14) <= liq(j28) ? j14 : j28;
    api.entradaDia = esc.entradaDia; api.metaDia = esc.metaDia; api.janela = esc.n;
    try { localStorage.setItem('vc:caixa-medias', JSON.stringify({ entradaDia: api.entradaDia, metaDia: api.metaDia, janela: api.janela, em: Date.now() })); } catch (e) {}
  } else {
    // Vendas ou Meta não chegaram (MP gerando extrato, rede). Em 24/11 isso virou "vendas = 0" e a
    // tela mostrou falta de R$ 79 mil. Usa a última média boa (até 3 dias) e tenta de novo em 1 min.
    let ult = null;
    try { ult = JSON.parse(localStorage.getItem('vc:caixa-medias') || 'null'); } catch (e) {}
    if (ult && Date.now() - ult.em < 3 * 864e5) { api.entradaDia = ult.entradaDia; api.metaDia = ult.metaDia; api.janela = ult.janela; api.mediaVelha = ult.em; }
    else { delete cx.api.entradaDia; delete cx.api.metaDia; }
    clearTimeout(cx.retry);
    cx.retry = setTimeout(() => { if (document.getElementById('cx-hero')) cxPuxarDados(true); }, 60 * 1000);
  }
  if (pd && cobr) delete cx.api.mediaVelha;
  cx.api = Object.assign({}, cx.api, api);
  cxDesenhar();
}

// Lista do período já com a baixa automática do Mercado Pago aplicada.
function cxTodas(de, ate) {
  const cx = window._cx;
  const r = cxCasarMp(cxInstancias(cx.cfg, de, ate), cx.cfg.regras, cxJuntarSaidas((cx.cfg.mp && cx.cfg.mp.itens) || [], cx.api.cartao || []));
  return r;
}

// Saídas lidas dos e-mails/site + compras que a API do MP devolve. A mesma compra pode vir pelas
// duas (ids diferentes): a da API só entra se não houver outra com o mesmo valor no mesmo dia.
function cxJuntarSaidas(lidas, api) {
  const chave = i => Math.round(Number(i.v) * 100) + '|' + cxIso(new Date(i.d));
  const ja = new Set(lidas.map(chave));
  return lidas.concat(api.filter(i => !ja.has(chave(i))));
}

// O saldo estimado do /api/mp-saldo não vê Pix enviado depois do último extrato (payout não aparece
// no payments/search). Em 24/11 o Pix de R$ 5.000 ao Álvaro (13h05) ficou fora e a tela inflou.
// Desconta os Pix e transferências que o leitor do site viu depois da referência do extrato.
function cxSaldoCorrigido(saldo, ref, itens) {
  if (typeof saldo !== 'number') return saldo;
  if (!ref) return saldo;
  const t0 = new Date(ref).getTime();
  const pix = (itens || []).filter(i => i && (i.k === 'pix_trf_out' || /^(pix_transfer|transfer|payout)/.test(String(i.id))) && new Date(i.d).getTime() > t0);
  return Math.round((saldo - pix.reduce((t, i) => t + (Number(i.v) || 0), 0)) * 100) / 100;
}

function cxDesenhar() {
  const cx = window._cx;
  const hero = document.getElementById('cx-hero');
  if (!cx || !hero) return;
  if (!cx.cfg) { hero.className = 'cx-hero'; hero.innerHTML = '<div class="cx-hero-rot">Carregando…</div>'; return; }
  const hoje = cxHoje();
  const casadas = cxTodas(cxSomaDias(hoje, -60), cxSomaDias(hoje, 35));
  const insts = casadas.insts;
  cx.usados = casadas.usados;
  const aj = Object.assign({}, CX_AJUSTES_PADRAO, cx.cfg.ajustes || {});
  // Só mostra número com saldo, vendas e Meta na mão: dado que não chegou nunca vira zero.
  const temSaldo = typeof cx.api.saldo === 'number' && typeof cx.api.entradaDia === 'number' && typeof cx.api.metaDia === 'number';
  const saldoAgora = cxSaldoCorrigido(cx.api.saldo, cx.api.saldoRef, cx.cfg.mp && cx.cfg.mp.itens);
  const contas = insts.filter(i => !i.pago && !i.cofrinho && i.data <= cxSomaDias(hoje, 30));
  // O que vai pro cofrinho por dia: o ritmo que o robô pede (pelo saldo real), ou o ajuste fixo enquanto ela não informou o saldo.
  const cofAtual = cxSaldoCofrinho(cx.cfg.cofrinho);
  const cofDia = cofAtual.conhecido ? cxRitmoCofrinho(cofAtual.saldo, insts.filter(i => i.cofrinho && !i.pago && i.data >= hoje && i.data <= cxSomaDias(hoje, 40)), hoje).porDia : aj.cofrinhoDia;
  const base = {
    hoje, dias: 30, saldo: saldoAgora, piso: aj.piso, entradaDia: cx.api.entradaDia, dasPct: aj.dasPct,
    metaDia: cx.api.metaDia, freteDia: aj.freteDia, cofrinhoDia: cofDia, outrosDia: aj.outrosDia, contas,
  };
  // Topo (24/11/2026). Sem "livre hoje": ela, "não faz sentido esse saldo livre, sendo que semana que
  // vem tem outras mil contas". O saldo de hoje já tem destino (pagamentos dos próximos dias); o que
  // ela controla é a VENDA. Então o topo é a meta de venda do dia com o quanto já vendeu, e embaixo
  // quanto dos pagamentos da semana o saldo de hoje já cobre. Nada de número negativo.
  const meta = cxMetaVenda(base);
  const metaVenda = meta.porDia == null ? null : Math.ceil(meta.porDia / (1 - (Number(aj.taxaPct) || 0) / 100) / 10) * 10;
  const ontem = cx.api.ontem, media7 = cx.api.media7, vendaHoje = cx.api.vendaHoje;
  const bateuMedia = typeof media7 === 'number' && metaVenda != null && media7 >= metaVenda;
  const fim7 = cxSomaDias(hoje, 6);
  const lista7 = contas.filter(i => i.data <= fim7).reduce((t, i) => t + i.valor, 0);
  const meta7 = (cx.api.metaDia || 0) * 7;
  const diaADia7 = ((Number(aj.freteDia) || 0) + (Number(aj.cofrinhoDia) || 0) + (Number(aj.outrosDia) || 0)) * 7;
  const semana7 = lista7 + meta7 + diaADia7;
  const cobre = Math.max(0, (saldoAgora || 0) - aj.piso);
  const pctCobre = semana7 > 0 ? Math.min(100, Math.round(cobre / semana7 * 100)) : 100;
  // Gasto fora da lista só aparece se sobrar no pior dia dos 30, vendendo como o ritmo mais fraco.
  const folga = cxProjecao(base).folga;
  const L = (rot, v, sinal) => `<div><span>${rot}</span><b>${sinal || ''}${cxR(v)}</b></div>`;
  // Faixa de 3 números (24/11/2026): o card verde gigante só com a meta do dia "não faz sentido"
  // (ela). Agora é uma linha baixa e a lista de pagamentos fica em cima, à vista.
  const cofR = cxSaldoCofrinho(cx.cfg.cofrinho);
  const cofSaidas = insts.filter(i => i.cofrinho && !i.pago && i.data >= hoje && i.data <= cxSomaDias(hoje, 40)).sort((a, b) => a.data.localeCompare(b.data));
  const cofProx = cofSaidas[0];
  const T = (rot, valor, sub, cls) => `<div class="cx-tile${cls ? ' ' + cls : ''}"><div class="cx-tile-rot">${rot}</div><div class="cx-tile-valor">${valor}</div><div class="cx-tile-sub">${sub}</div></div>`;
  hero.className = 'cx-resumo';
  if (!temSaldo) {
    const frase = cx.api.em ? 'O Mercado Pago não respondeu. Tento de novo em 1 minuto.' : 'Puxando saldo, vendas e Meta…';
    hero.innerHTML = T('Vendas hoje', '…', frase) + T('Próximos 7 dias', '…', '') + T('Cofrinho', cofR.conhecido ? cxR(cofR.saldo) : '…', '');
  } else {
    const vendaTxt = typeof vendaHoje === 'number' ? cxR(vendaHoje) : '…';
    const metaTxt = metaVenda == null ? '' : (typeof vendaHoje === 'number' && vendaHoje >= metaVenda ? 'bateu a meta de ' + cxR(metaVenda) + ' por dia' : 'meta ' + cxR(metaVenda) + ' por dia');
    const semTxt = `saldo de hoje cobre ${pctCobre}%` + (folga >= 500 ? `, dá pra gastar até ${cxR(Math.floor(folga / 100) * 100)} fora da lista` : '');
    const cofTxt = !cofR.conhecido ? 'esperando o saldo no WhatsApp'
      : (cofProx ? (cofR.saldo >= cofProx.valor ? 'já tem a ' + cxEsc(cofProx.desc.split(',')[0]) + ' de ' + cxRotDia(cofProx.data) : 'falta ' + cxR(cofProx.valor - cofR.saldo) + ' pra ' + cxEsc(cofProx.desc.split(',')[0]) + ' de ' + cxRotDia(cofProx.data)) : 'nada vence nos próximos 40 dias');
    hero.innerHTML = `
      ${T('Vendas hoje', vendaTxt, metaTxt + (typeof ontem === 'number' ? ' · ontem ' + cxR(ontem) : ''), typeof vendaHoje === 'number' && metaVenda != null && vendaHoje >= metaVenda ? 'cx-tile-ok' : '')}
      ${T('Saem nos próximos 7 dias', cxR(semana7), semTxt)}
      ${T('Cofrinho das parcelas', cofR.conhecido ? cxR(cofR.saldo) : '…', cofTxt)}
      <details class="cx-como cx-como-resumo"><summary>Como calculei</summary>
        <div class="cx-hero-nota">Meta de venda: o que a loja precisa vender por dia (pedidos pagos na Shopify) pra, depois da taxa de ${String(aj.taxaPct).replace('.', ',')}% do Mercado Pago, pagar nos próximos 30 dias ${cxR(contas.reduce((t, i) => t + i.valor, 0))} da lista, a Meta (${cxR(cx.api.metaDia || 0)} por dia), frete, cofrinho, gastos miúdos e o DAS de ${aj.dasPct}%, sem mexer na margem de ${cxR(aj.piso)}. Próximos 7 dias: ${cxR(lista7)} da lista, ${cxR(meta7)} de Meta e ${cxR(diaADia7)} do dia a dia; o saldo de hoje (${cxR(saldoAgora || 0)}) menos a margem cobre ${pctCobre}%.${cx.api.mediaVelha ? ' Médias guardadas porque o Mercado Pago não respondeu agora.' : ''}</div>
      </details>`;
  }
  const at = document.getElementById('cx-atualizado');
  if (at) at.textContent = cx.api.em ? 'atualizado às ' + new Date(cx.api.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';

  cxDesenharAvisos(insts, hoje);
  cxDesenharCofrinho(insts, hoje);
  cxDesenharLista(insts, hoje);
  cxDesenharSemana(insts, hoje);
  cxDesenharDividas();
  cxDesenharAjustes(aj);
}

function cxLinha(i) {
  const cat = CX_CATS[i.cat] || CX_CATS.outros;
  const tags = [];
  tags.push(`<span>${cxRotDia(i.data)}</span>`);
  if (i.parcela) tags.push(`<span class="cx-tag">parcela ${i.parcela}</span>`);
  else if (i.freq === 'semanal') tags.push('<span class="cx-tag">toda semana</span>');
  else if (i.freq === 'mensal') tags.push('<span class="cx-tag">todo mês</span>');
  if (i.estimado) tags.push('<span class="cx-tag cx-tag-est">valor estimado</span>');
  if (i.cofrinho) tags.push('<span class="cx-tag cx-tag-cof">sai do cofrinho</span>');
  if (i.auto) tags.push(`<span class="cx-tag cx-tag-mp" title="${cxEsc((i.mp || []).join(' + '))}">visto no Mercado Pago</span>`);
  const id = cxEsc(i.id);
  return `<div class="cx-item${i.pago ? ' cx-pago' : ''}" onclick="cxAbrirForm('${id}')">
    <button class="cx-check" title="${i.pago ? 'Desmarcar' : 'Marcar como pago'}" onclick="event.stopPropagation();cxMarcarPago('${id}')">${i.pago ? '<i class="ti ti-check"></i>' : ''}</button>
    <div class="cx-icone" style="background:${cat.cor}1f;color:${cat.cor}"><i class="ti ${cat.icone}"></i></div>
    <div class="cx-item-meio"><div class="cx-item-desc">${cxEsc(i.desc)}</div><div class="cx-item-sub">${tags.join('')}</div></div>
    <div class="cx-item-valor">${cxR(i.valor, true)}</div>
  </div>`;
}

// Semana de segunda a domingo com tudo, pago ou não. `falta` = o que ainda não saiu.
function cxGruposSemana(insts, hoje) {
  const seg = cxSegunda(hoje);
  const dom = cxSomaDias(seg, 6);
  const lst = insts.filter(i => i.data >= seg && i.data <= dom).sort((a, b) => a.data.localeCompare(b.data) || (b.valor - a.valor));
  const total = lst.reduce((s, i) => s + i.valor, 0);
  const falta = lst.filter(i => !i.pago).reduce((s, i) => s + i.valor, 0);
  return { lst, total, falta };
}

function cxDesenharLista(insts, hoje) {
  const el = document.getElementById('cx-lista');
  if (!el) return;
  const cx = window._cx;
  const mpAt = cx.cfg.mp && cx.cfg.mp.at;
  const horas = mpAt ? (Date.now() - new Date(mpAt).getTime()) / 36e5 : null;
  const status = !mpAt
    ? '<div class="cx-mp-status cx-mp-velho">A baixa automática começa quando o leitor dos Pix (e-mails do Mercado Pago no Gmail) rodar pela primeira vez.</div>'
    : `<div class="cx-mp-status${horas > 4 ? ' cx-mp-velho' : ''}"><i class="ti ti-refresh-dot"></i> Pix conferidos nos e-mails do Mercado Pago ${cxRotDia(cxIso(new Date(mpAt)))} às ${new Date(mpAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${horas > 4 ? '. Faz tempo: o computador pode estar desligado ou o Gmail desconectou do Claude.' : ', baixa sozinha.'}</div>`;
  const domingo = cxSomaDias(cxSegunda(hoje), 6);
  const proxDomingo = cxSomaDias(domingo, 7);
  const fim = cxSomaDias(hoje, 30);
  const seg = cxSegunda(hoje);
  const abertos = insts.filter(i => !i.pago);
  // "Esta semana" = segunda a domingo inteira, pagos riscados junto (25/11/2026). Antes só mostrava
  // o que ainda ia vencer: Manu (segunda) e Ju (terça, já paga) sumiam e ela achou que faltavam.
  const semana = cxGruposSemana(insts, hoje);
  const grupos = [
    ['Atrasados', abertos.filter(i => i.data < seg), true],
    ['Esta semana · ' + seg.slice(8, 10) + '/' + seg.slice(5, 7) + ' a ' + domingo.slice(8, 10) + '/' + domingo.slice(5, 7), semana.lst, false, semana],
    ['Semana que vem', abertos.filter(i => i.data > domingo && i.data <= proxDomingo)],
    ['Até ' + cxRotDia(fim).split(' ').pop(), abertos.filter(i => i.data > proxDomingo && i.data <= fim)],
  ];
  let html = '';
  for (const [nome, lst, vermelho, sem] of grupos) {
    if (!lst.length) continue;
    const soma = lst.reduce((s, i) => s + i.valor, 0);
    const dir = sem ? (sem.falta > 0 ? 'falta ' + cxR(sem.falta) + ' de ' + cxR(sem.total) : 'tudo pago, ' + cxR(sem.total)) : cxR(soma);
    const linhas = lst.map(i => sem && !i.pago && i.data < hoje ? cxLinha(i).replace('class="cx-item"', 'class="cx-item cx-item-atrasado"') : cxLinha(i)).join('');
    html += `<div class="cx-grupo"><div class="cx-grupo-cab${vermelho ? ' cx-vermelho' : ''}"><span>${nome}</span><span>${dir}</span></div>${linhas}</div>`;
  }
  if (!html) html = '<div class="cx-vazio">Nenhum pagamento nos próximos 30 dias. Toque em <b>Novo</b> pra lançar.</div>';
  html = status + html;
  const pagos = insts.filter(i => i.pago && (i.pagoEm || i.data) >= cxSomaDias(hoje, -7)).sort((a, b) => String(b.pagoEm || b.data).localeCompare(String(a.pagoEm || a.data)));
  if (pagos.length) {
    html += `<button class="cx-ver-pagos" onclick="window._cx.verPagos=!window._cx.verPagos;cxDesenhar()">${cx.verPagos ? 'Esconder' : 'Ver'} os pagos dos últimos 7 dias (${pagos.length})</button>`;
    if (cx.verPagos) html += `<div class="cx-grupo">${pagos.map(cxLinha).join('')}</div>`;
  }
  el.innerHTML = html;
}

function cxDesenharSemana(insts, hoje) {
  const el = document.getElementById('cx-semana');
  if (!el) return;
  const cx = window._cx;
  const seg = cxSegunda(hoje);
  const segPassada = cxSomaDias(seg, -7);
  const pagosSemana = insts.filter(i => i.pago && (i.pagoEm || i.data) >= seg).reduce((s, i) => s + i.valor, 0);
  const sem = (cx.cfg.semanas || {})[segPassada];
  // Pix pra ela mesma que não foram o Pix fixo do Nubank (esses já casaram com a regra e estão em usados).
  const pixVoce = ((cx.cfg.mp && cx.cfg.mp.itens) || []).filter(i => cxNorm(i.n).includes('barbara schmitt') && !(cx.usados || new Set()).has(i.id) && cxIso(new Date(i.d)) >= seg);
  const pixVoceTot = pixVoce.reduce((t, i) => t + i.v, 0);
  const N = (rot, v, sub) => `<div class="cx-num"><span>${rot}${sub ? `<small>${sub}</small>` : ''}</span><b>${v}</b></div>`;
  el.innerHTML =
    N('Entrou de vendas', typeof cx.api.semanaEntrou === 'number' ? cxR(cx.api.semanaEntrou) : '…', 'desde segunda ' + seg.slice(8, 10) + '/' + seg.slice(5, 7)) +
    N('Meta cobrou', typeof cx.api.semanaMeta === 'number' ? cxR(cx.api.semanaMeta) : '…', 'com o imposto') +
    N('Pagamentos feitos', cxR(pagosSemana), 'baixados pelo Mercado Pago') +
    N('Pix pra você fora o Nubank', cx.cfg.mp ? cxR(pixVoceTot) : '—', cx.cfg.mp ? (pixVoce.length ? pixVoce.length + ' Pix esta semana (meta é zero)' : 'esta semana, meta é zero') : 'aparece quando o leitor do MP rodar') +
    N('Pessoal pela loja', sem ? cxR(sem.pessoal) : '—', sem ? 'semana passada, com mercado e farmácia' : 'sai na conferência de segunda');
}

function cxDesenharAvisos(insts, hoje) {
  const el = document.getElementById('cx-avisos');
  if (!el) return;
  const cof = cxSaldoCofrinho(window._cx.cfg.cofrinho);
  const lst = cxAvisos(insts, cof.saldo, hoje);
  el.innerHTML = lst.map(a => `<div class="cx-aviso${a.tipo === 'alerta' ? ' cx-aviso-alerta' : ''}"><i class="ti ${a.tipo === 'alerta' ? 'ti-alert-triangle' : 'ti-bell'}"></i><span>${cxEsc(a.texto)}</span></div>`).join('');
  el.style.display = lst.length ? '' : 'none';
}

function cxDesenharCofrinho(insts, hoje) {
  const el = document.getElementById('cx-cofrinho');
  if (!el) return;
  const cfg = window._cx.cfg;
  const cof = cxSaldoCofrinho(cfg.cofrinho);
  const saidas = insts.filter(i => i.cofrinho && !i.pago && i.data >= hoje && i.data <= cxSomaDias(hoje, 40)).sort((a, b) => a.data.localeCompare(b.data));
  if (!cfg.cofrinho || !cof.conhecido) {
    el.innerHTML = '<div class="cx-vazio" style="text-align:left;padding:8px 0">O robô do WhatsApp do cofrinho vai perguntar quanto tem hoje. Depois disso o saldo aparece aqui sozinho, a cada resposta sua.</div>' +
      saidas.map(i => `<div class="cx-num"><span>${cxEsc(i.desc)}<small>${cxRotDia(i.data)}</small></span><b>${cxR(i.valor)}</b></div>`).join('');
    return;
  }
  const r = cxRitmoCofrinho(cof.saldo, saidas, hoje);
  let resta = cof.saldo;
  const linhas = saidas.map(i => {
    const coberto = Math.min(i.valor, Math.max(0, resta)); resta -= i.valor;
    const pct = Math.round(coberto / i.valor * 100);
    return `<div class="cx-divida"><div class="cx-divida-cab"><span>${cxEsc(i.desc)}</span><span>${cxR(i.valor)}</span></div>
      <div class="cx-barra"><div style="width:${pct}%"></div></div><div class="cx-divida-sub">${cxRotDia(i.data)} · ${pct >= 100 ? 'já está no cofrinho' : 'falta ' + cxR(i.valor - coberto)}</div></div>`;
  }).join('');
  el.innerHTML = `<div class="cx-num"><span>Tem no cofrinho<small>pela sua última resposta no WhatsApp${cof.ultimo ? ', ' + cxRotDia(cxIso(new Date(cof.ultimo))) : ''}</small></span><b>${cxR(cof.saldo, true)}</b></div>
    ${r.porDia > 0 ? `<div class="cx-num"><span>Guardar por dia<small>até ${cxRotDia(r.aperto.data)}, pra ${cxEsc(r.aperto.desc)}</small></span><b>${cxR(r.porDia)}</b></div>` : '<div class="cx-num"><span>Guardar por dia<small>o que vence nos próximos 40 dias já está guardado</small></span><b>R$ 0</b></div>'}
    ${linhas}`;
}

function cxDesenharDividas() {
  const el = document.getElementById('cx-dividas');
  if (!el) return;
  const cx = window._cx;
  const todas = cxTodas('2000-01-01', '2100-12-31').insts;
  const lst = Object.values(cx.cfg.dividas || {}).filter(d => d && !d.apagado);
  if (!lst.length) { el.innerHTML = '<div class="cx-vazio">Nenhuma dívida lançada.</div>'; return; }
  el.innerHTML = lst.map(d => {
    const r = cxDivida(d, todas);
    const sub = [];
    if (r.parcelas) sub.push(`${r.pagasN} de ${r.parcelas} parcelas`);
    sub.push(`pago ${cxR(r.pago)} de ${cxR(r.total)}`);
    if (r.proxima) sub.push(`próxima ${cxR(r.proxima.valor)} ${cxRotDia(r.proxima.data)}`);
    return `<div class="cx-divida"><div class="cx-divida-cab"><span>${cxEsc(d.nome)}</span><span>falta ${cxR(r.falta)}</span></div>
      <div class="cx-barra"><div style="width:${r.pct}%"></div></div><div class="cx-divida-sub">${sub.join(' · ')}</div></div>`;
  }).join('');
}

function cxDesenharAjustes(aj) {
  const el = document.getElementById('cx-ajustes');
  if (!el || el.contains(document.activeElement)) return; // não troca o campo enquanto ela digita
  const C = (campo, rot) => `<div class="cx-ajuste"><span>${rot}</span><input type="number" step="1" min="0" value="${Number(aj[campo]) || 0}" onchange="cxMudarAjuste('${campo}', this.value)"></div>`;
  el.innerHTML = C('piso', 'Margem pra imprevisto') + C('freteDia', 'Frete por dia') + C('cofrinhoDia', 'Cofrinhos por dia (acordo + Simples)') + C('dasPct', 'DAS automático, % de cada venda') + C('outrosDia', 'Gastos miúdos por dia (devolução, Ju, sistemas)') + C('taxaPct', 'Taxa do Mercado Pago, % de cada venda') +
    '<div class="cx-ajuste-nota">A cobrança da Meta (R$ 3.000 + imposto) já é reservada na conta, no dia previsto: se o saldo não cobrir, ela cai no cartão do Álvaro. A margem é só pra imprevisto. Os pagamentos marcados "sai do cofrinho" não entram na sobra, porque o dinheiro já foi guardado aos poucos.</div>';
}

function cxMudarAjuste(campo, valor) {
  const cx = window._cx;
  cx.cfg.ajustes = Object.assign({}, cx.cfg.ajustes, { [campo]: Math.max(0, Number(valor) || 0), alt: cxAgora() });
  cxGravar(); cxDesenhar();
}

function cxAcharInstancia(id) {
  const [regraId, data] = String(id).split('@');
  const r = window._cx.cfg.regras[regraId];
  if (!r) return null;
  const e = (window._cx.cfg.estado || {})[id];
  const lst = cxTodas(cxSomaDias((e && e.data) || data, -15), cxSomaDias((e && e.data) || data, 15)).insts;
  return lst.find(i => i.id === id) || null;
}

function cxMudarEstado(id, mudanca) {
  const cx = window._cx;
  cx.cfg.estado = cx.cfg.estado || {};
  cx.cfg.estado[id] = Object.assign({}, cx.cfg.estado[id] || {}, mudanca, { alt: cxAgora() });
}

// Bolinha da lista. Desmarcar é direto; marcar como pago SEMPRE pergunta quanto saiu de verdade
// (pedido dela em 24/11/2026: "os valores precisam ser reais e não estimados quando eu clicar em
// pago"). O valor digitado fica na ocorrência e tira a etiqueta "valor estimado".
// Desde a baixa automática, a bolinha é só exceção (pagamento em dinheiro, ou baixa errada):
// desmarcar grava `manual` pra leitura do MP não marcar de novo aquela ocorrência.
function cxMarcarPago(id) {
  const inst = cxAcharInstancia(id);
  if (inst && inst.pago) {
    cxMudarEstado(id, { pago: false, em: null, valor: undefined, manual: true });
    cxGravar(); cxDesenhar();
    return;
  }
  cxAbrirPagar(id);
}

function cxAbrirPagar(id) {
  const inst = cxAcharInstancia(id);
  if (!inst) return;
  window._cx.form = { pagar: id };
  const repete = inst.freq !== 'unica';
  document.getElementById('cx-modal-caixa').innerHTML = `
    <div class="cx-form-tit"><span>Quanto você pagou?</span><button onclick="cxFecharForm()">×</button></div>
    <div class="cx-pagar-desc">${cxEsc(inst.desc)}</div>
    <div class="cx-pagar-prev">${inst.estimado ? 'Estimado em' : 'Previsto'} ${cxR(inst.valor, true)} pra ${cxRotDia(inst.data)}</div>
    <div class="cx-linha2">
      <div class="cx-campo"><label>VALOR PAGO (R$)</label><input id="cx-p-valor" type="number" step="0.01" inputmode="decimal" placeholder="${Number(inst.valor).toFixed(2)}" onkeydown="if(event.key==='Enter')cxConfirmarPagar()"></div>
      <div class="cx-campo"><label>DIA QUE PAGOU</label><input id="cx-p-data" type="date" value="${cxHoje()}"></div>
    </div>
    ${repete ? '<label class="cx-check-linha"><input type="checkbox" id="cx-p-prox"> Usar esse valor nas próximas também</label>' : ''}
    <div class="cx-ajuste-nota" id="cx-p-erro" style="color:#c2453d;min-height:14px"></div>
    <div class="cx-form-acoes"><button class="btn-primary" onclick="cxConfirmarPagar()"><i class="ti ti-check"></i> Confirmar pagamento</button></div>`;
  document.getElementById('cx-modal').style.display = '';
  const v = document.getElementById('cx-p-valor'); if (v) v.focus();
}

function cxConfirmarPagar() {
  const cx = window._cx;
  const id = cx.form && cx.form.pagar;
  const inst = id && cxAcharInstancia(id);
  if (!inst) { cxFecharForm(); return; }
  const bruto = String(document.getElementById('cx-p-valor').value || '').replace(',', '.');
  const valor = Math.round((parseFloat(bruto) || 0) * 100) / 100;
  if (!(valor > 0)) { document.getElementById('cx-p-erro').textContent = 'Digita o valor que saiu de verdade.'; return; }
  const data = document.getElementById('cx-p-data').value || cxHoje();
  cxMudarEstado(id, { pago: true, em: data, valor, manual: true });
  const prox = document.getElementById('cx-p-prox');
  if (prox && prox.checked) {
    const r = cx.cfg.regras[inst.regra];
    cx.cfg.regras[r.id] = Object.assign({}, r, { valor, estimado: false, alt: cxAgora() });
  }
  cxFecharForm(); cxGravar(); cxDesenhar();
}

// ── Formulário (novo / editar) ────────────────────────────────────────────────
function cxAbrirForm(id) {
  const cx = window._cx;
  const inst = id ? cxAcharInstancia(id) : null;
  const r = inst ? cx.cfg.regras[inst.regra] : null;
  cx.form = {
    id: inst ? inst.id : null,
    desc: inst ? inst.desc : '', valor: inst ? inst.valor : '', data: inst ? inst.data : cxHoje(),
    freq: r ? (r.freq === 'mensal' && r.parcelas ? 'parcelado' : (r.freq || 'unica')) : 'unica',
    parcelas: r && r.parcelas ? r.parcelas : 3,
    cat: inst ? inst.cat : 'producao', cofrinho: r ? !!r.cofrinho : false, estimado: r ? !!r.estimado : false,
    chaves: r ? cxChaves(r).join(', ') : '',
  };
  cxDesenharForm();
  document.getElementById('cx-modal').style.display = '';
  const fDesc = document.getElementById('cx-f-desc'); if (fDesc && !inst) fDesc.focus();
}
function cxFecharForm() {
  document.getElementById('cx-modal').style.display = 'none';
  window._cx.form = null;
}
function cxLerForm() {
  const f = window._cx.form;
  const v = id => (document.getElementById(id) || {}).value;
  f.desc = (v('cx-f-desc') || '').trim();
  if (document.getElementById('cx-f-chaves')) f.chaves = v('cx-f-chaves') || '';
  f.valor = v('cx-f-valor');
  f.data = v('cx-f-data') || f.data;
  if (document.getElementById('cx-f-parcelas')) f.parcelas = Math.max(2, parseInt(v('cx-f-parcelas'), 10) || 2);
  const cof = document.getElementById('cx-f-cof'); if (cof) f.cofrinho = cof.checked;
  const est = document.getElementById('cx-f-est'); if (est) f.estimado = est.checked;
  return f;
}
function cxFormEscolher(campo, valor) { cxLerForm(); window._cx.form[campo] = valor; cxDesenharForm(); }

function cxDesenharForm() {
  const f = window._cx.form;
  const inst = f.id ? cxAcharInstancia(f.id) : null;
  const repete = inst && inst.freq !== 'unica';
  const chip = (campo, val, rot) => `<button type="button" class="${f[campo] === val ? 'cx-on' : ''}" onclick="cxFormEscolher('${campo}','${val}')">${rot}</button>`;
  let acoes;
  if (!f.id) acoes = '<button class="btn-primary" onclick="cxSalvarForm(\'nova\')"><i class="ti ti-check"></i> Salvar</button>';
  else if (repete) acoes = `<button class="btn-primary" onclick="cxSalvarForm('so')">Mudar só esta</button>
      <button class="btn-primary" onclick="cxSalvarForm('proximas')">Mudar esta e as próximas</button></div><div class="cx-form-apagar">
      <button class="cx-btn-apagar" onclick="cxApagar('so')"><i class="ti ti-trash"></i> Apagar só esta</button>
      <button class="cx-btn-apagar" onclick="cxApagar('proximas')">Apagar esta e as próximas</button>`;
  else acoes = `<button class="btn-primary" onclick="cxSalvarForm('so')"><i class="ti ti-check"></i> Salvar</button>
      <button class="cx-btn-apagar" onclick="cxApagar('so')"><i class="ti ti-trash"></i> Apagar</button>`;
  document.getElementById('cx-modal-caixa').innerHTML = `
    <div class="cx-form-tit"><span>${f.id ? 'Editar pagamento' : 'Novo pagamento'}</span><button onclick="cxFecharForm()">×</button></div>
    <div class="cx-campo"><label>O QUE É</label><input id="cx-f-desc" value="${cxEsc(f.desc)}" placeholder="ex.: Tecido Costa Rica"></div>
    <div class="cx-linha2">
      <div class="cx-campo"><label>VALOR (R$)</label><input id="cx-f-valor" type="number" step="0.01" inputmode="decimal" value="${f.valor === '' ? '' : Number(f.valor)}"></div>
      <div class="cx-campo"><label>${f.freq === 'unica' || f.id ? 'DIA' : 'PRIMEIRO DIA'}</label><input id="cx-f-data" type="date" value="${f.data}"></div>
    </div>
    ${f.id ? (repete ? `<div class="cx-ajuste-nota" style="margin:-4px 0 12px">${inst.parcela ? 'Parcela ' + inst.parcela + '.' : (inst.freq === 'semanal' ? 'Se repete toda semana.' : 'Se repete todo mês.')}</div>` : '') : `
    <div class="cx-campo"><label>REPETE?</label><div class="cx-chips">${chip('freq', 'unica', 'Só uma vez')}${chip('freq', 'semanal', 'Toda semana')}${chip('freq', 'mensal', 'Todo mês')}${chip('freq', 'parcelado', 'Parcelado')}</div></div>
    ${f.freq === 'parcelado' ? `<div class="cx-campo"><label>QUANTAS PARCELAS (todo mês)</label><input id="cx-f-parcelas" type="number" min="2" value="${f.parcelas}"></div>` : ''}`}
    <div class="cx-campo"><label>COMO APARECE NO MERCADO PAGO</label><input id="cx-f-chaves" value="${cxEsc(f.chaves || '')}" placeholder="nome de quem recebe, ex.: elizete"><div class="cx-ajuste-nota" style="margin-top:4px">Com isso a baixa é sozinha: quando sair um Pix ou pagamento com esse nome perto do dia, ele fica pago com o valor real.</div></div>
    <div class="cx-campo"><label>TIPO</label><div class="cx-chips">${Object.entries(CX_CATS).map(([k, c]) => chip('cat', k, c.nome)).join('')}</div></div>
    <label class="cx-check-linha"><input type="checkbox" id="cx-f-est" ${f.estimado ? 'checked' : ''}> Valor estimado (ainda vou confirmar)</label>
    <label class="cx-check-linha" style="margin-top:6px"><input type="checkbox" id="cx-f-cof" ${f.cofrinho ? 'checked' : ''}> Sai do cofrinho (já guardo aos poucos, não conta na sobra)</label>
    ${f.id ? (inst && inst.pago ? `<div class="cx-ajuste-nota" style="margin-top:8px">Pago ${cxR(inst.valor, true)} em ${cxRotDia(inst.pagoEm || inst.data)}. <a href="#" onclick="event.preventDefault();cxMarcarPago('${cxEsc(f.id)}');cxFecharForm()">Desmarcar</a></div>` : `<button type="button" class="btn-outline" style="width:100%;margin-top:10px;padding:9px" onclick="cxAbrirPagar('${cxEsc(f.id)}')"><i class="ti ti-check"></i> Marcar como pago</button>`) : ''}
    <div class="cx-form-acoes">${acoes}</div>`;
}

function cxListaChaves(txt) { return String(txt || '').split(',').map(cxNorm).filter(c => c.length >= 3); }

function cxSalvarForm(modo) {
  const cx = window._cx;
  const f = cxLerForm();
  const valor = Math.round((parseFloat(String(f.valor).replace(',', '.')) || 0) * 100) / 100;
  if (!f.desc) { alert('Escreve o que é o pagamento.'); return; }
  if (!(valor > 0)) { alert('Coloca o valor.'); return; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.data)) { alert('Escolhe o dia.'); return; }
  const alt = cxAgora();
  if (modo === 'nova') {
    const id = 'r' + Date.now().toString(36);
    const freq = f.freq === 'parcelado' ? 'mensal' : f.freq;
    const regra = { id, desc: f.desc, valor, cat: f.cat, freq, inicio: f.data, cofrinho: !!f.cofrinho, estimado: !!f.estimado, chaves: cxListaChaves(f.chaves), alt };
    if (f.freq === 'parcelado') {
      regra.parcelas = f.parcelas;
      regra.grupo = id; // parcelado vira um cartão em DÍVIDAS
      cx.cfg.dividas = cx.cfg.dividas || {};
      cx.cfg.dividas[id] = { id, nome: f.desc + ' (' + f.parcelas + 'x)', total: Math.round(valor * f.parcelas * 100) / 100, alt };
    }
    cx.cfg.regras[id] = regra;
  } else {
    const inst = cxAcharInstancia(f.id);
    if (!inst) { cxFecharForm(); return; }
    const r = cx.cfg.regras[inst.regra];
    const mesmo = (r.freq || 'unica') === 'unica' || (modo === 'proximas' && inst.dataOriginal === r.inicio);
    if (mesmo) {
      // Pagamento único, ou a mudança vale desde a primeira: edita a própria regra.
      const novaData = (r.freq || 'unica') === 'unica' ? f.data : (f.data || r.inicio);
      cx.cfg.regras[r.id] = Object.assign({}, r, { desc: f.desc, valor, cat: f.cat, inicio: novaData, cofrinho: !!f.cofrinho, estimado: !!f.estimado, chaves: cxListaChaves(f.chaves), alt });
      // O que estava marcado nesta ocorrência continua valendo na data nova.
      const velho = cx.cfg.estado[inst.id];
      const novoId = r.id + '@' + novaData;
      if (novoId !== inst.id) {
        cx.cfg.estado[novoId] = Object.assign({}, velho || {}, { valor: undefined, data: undefined, desc: undefined, alt });
        cx.cfg.estado[inst.id] = { apagado: true, alt };
      } else if (velho) cx.cfg.estado[inst.id] = Object.assign({}, velho, { valor: undefined, data: undefined, desc: undefined, alt });
    } else if (modo === 'so') {
      cxMudarEstado(inst.id, { valor, data: f.data, desc: f.desc !== r.desc ? f.desc : undefined });
      if (!!f.cofrinho !== !!r.cofrinho || f.cat !== r.cat || !!f.estimado !== !!r.estimado || cxListaChaves(f.chaves).join() !== cxChaves(r).join()) {
        // tipo/cofrinho valem pra regra toda: muda a regra também
        cx.cfg.regras[r.id] = Object.assign({}, r, { cat: f.cat, cofrinho: !!f.cofrinho, estimado: !!f.estimado, chaves: cxListaChaves(f.chaves), alt });
      }
    } else {
      // Daqui pra frente: fecha a regra antiga na véspera e abre uma nova a partir desta.
      cx.cfg.regras[r.id] = Object.assign({}, r, { fim: cxSomaDias(inst.dataOriginal, -1), alt });
      const id = r.id + '-' + Date.now().toString(36);
      const nova = Object.assign({}, r, { id, desc: f.desc, valor, cat: f.cat, inicio: f.data, fim: undefined, cofrinho: !!f.cofrinho, estimado: !!f.estimado, chaves: cxListaChaves(f.chaves), alt });
      if (r.parcelas) {
        const feitas = cxOcorrencias(r, r.inicio, cxSomaDias(inst.dataOriginal, -1)).length;
        nova.parcelas = Math.max(1, r.parcelas - feitas);
      }
      cx.cfg.regras[id] = nova;
    }
  }
  cxFecharForm(); cxGravar(); cxDesenhar();
}

function cxApagar(modo) {
  const cx = window._cx;
  const inst = cxAcharInstancia(cx.form && cx.form.id);
  if (!inst) { cxFecharForm(); return; }
  const r = cx.cfg.regras[inst.regra];
  const alt = cxAgora();
  if ((r.freq || 'unica') === 'unica' || (modo === 'proximas' && inst.dataOriginal <= r.inicio)) {
    if (!confirm(`Apagar "${inst.desc}"${(r.freq || 'unica') === 'unica' ? '' : ' e todas as próximas'}?`)) return;
    cx.cfg.regras[r.id] = Object.assign({}, r, { apagado: true, alt });
  } else if (modo === 'so') {
    if (!confirm(`Apagar só o pagamento de ${cxRotDia(inst.data)}?`)) return;
    cxMudarEstado(inst.id, { apagado: true });
  } else {
    if (!confirm(`Apagar "${inst.desc}" de ${cxRotDia(inst.data)} em diante?`)) return;
    cx.cfg.regras[r.id] = Object.assign({}, r, { fim: cxSomaDias(inst.dataOriginal, -1), alt });
  }
  cxFecharForm(); cxGravar(); cxDesenhar();
}

// ─── ABA PRECIFICAÇÃO ────────────────────────────────────────────────────────
function precoGetConfig() {
  return loadLocal('vc:precificacao') || { global: { custoMetro: 12, taxa: 2.6, taxaShopify: 0, comissao: 0, plataforma: 1.05, imposto: 0, marketing: 26.73, fixos: 9.55, parcelas: 0, logistica: 2.09, desconto: 0, devolucao: 0, trocas: 0, margem: 25 }, modelos: {} };
}
function precoChaves() {
  const ks = [];
  SIDEBAR_ESTRUTURA.forEach(g => g.modelos.forEach(k => { if (MODELOS[k] && !ks.includes(k)) ks.push(k); }));
  return ks;
}
function precoEhConjunto(k) { return (typeof CONJUNTO_PECAS !== 'undefined') && !!CONJUNTO_PECAS[k]; }

function abrirPrecos(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (modeloAtual !== '__dashboard__' && modeloAtual !== '__financeiro__' && modeloAtual !== '__precos__' && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__precos__';
  location.hash = 'precos';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">PRECIFICAÇÃO</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-precos').classList.add('active');
  document.body.classList.add('precos-mode'); // esconde menu lateral p/ tabela larga
  const ok = sessionStorage.getItem('fin-ok') === '1';
  document.getElementById('prc-gate').style.display = ok ? 'none' : '';
  document.getElementById('prc-content').style.display = ok ? '' : 'none';
  if (ok) renderPrecos(); else setTimeout(() => document.getElementById('prc-senha')?.focus(), 60);
  closeSidebar();
}

async function precoUnlock() {
  const v = document.getElementById('prc-senha').value;
  if (await conferirSenha(v) === 'dona') {
    sessionStorage.setItem('fin-ok', '1');
    document.getElementById('prc-erro').textContent = '';
    document.getElementById('prc-senha').value = '';
    document.getElementById('prc-gate').style.display = 'none';
    document.getElementById('prc-content').style.display = '';
    renderPrecos();
  } else {
    document.getElementById('prc-erro').textContent = 'Senha incorreta';
  }
}
function precoLock() {
  sessionStorage.removeItem('fin-ok');
  document.getElementById('prc-gate').style.display = '';
  document.getElementById('prc-content').style.display = 'none';
}

async function renderPrecos() {
  const cfg = precoGetConfig();
  const g = cfg.global || { custoMetro: 12, taxa: 2.6, imposto: 0, margem: 25 };
  const ginp = (id, label, val, suf) => `<div style="display:flex;flex-direction:column;gap:2px">
    <label style="font-size:11px;color:var(--text-sec)">${label}</label>
    <div style="display:flex;align-items:center;gap:4px"><input id="${id}" type="number" step="0.01" value="${val}" oninput="precoSalvar()" style="width:90px;text-align:right;padding:6px 8px;border:1px solid var(--border);border-radius:6px"><span style="font-size:12px;color:var(--text-ter)">${suf}</span></div>
  </div>`;
  document.getElementById('prc-globais').innerHTML = `<div style="display:flex;gap:16px;flex-wrap:wrap">
    ${ginp('prc-g-taxa', 'Taxa Mercado Pago', g.taxa, '%')}
    ${ginp('prc-g-taxa-shopify', 'Taxa Shopify (por venda)', g.taxaShopify != null ? g.taxaShopify : 0, '%')}
    ${ginp('prc-g-comissao', 'Comissão de venda', g.comissao != null ? g.comissao : 0, '%')}
    ${ginp('prc-g-plataforma', 'Plataforma (apps, Bling, Wati)', g.plataforma != null ? g.plataforma : 1.05, '%')}
    ${ginp('prc-g-imposto', 'Imposto', g.imposto, '%')}
    ${ginp('prc-g-marketing', 'Marketing / CAC', g.marketing != null ? g.marketing : 26.73, '%')}
    ${ginp('prc-g-fixos', 'Custos fixos', g.fixos != null ? g.fixos : 9.55, '%')}
    ${ginp('prc-g-parcelas', 'Parcelas de dívida (temporário)', g.parcelas != null ? g.parcelas : 0, '%')}
    ${ginp('prc-g-logistica', 'Logística', g.logistica != null ? g.logistica : 2.09, '%')}
    ${ginp('prc-g-devolucao', 'Devolução de dinheiro', g.devolucao != null ? g.devolucao : 0, '%')}
    ${ginp('prc-g-trocas', 'Trocas e reenvios grátis', g.trocas != null ? g.trocas : 0, '%')}
    ${ginp('prc-g-desconto', 'Desconto médio (R$70 e cupons)', g.desconto != null ? g.desconto : 0, '% da tabela')}
    ${ginp('prc-g-margem', 'Margem alvo', g.margem, '%')}
  </div>
  <div id="prc-divisor-aviso" style="font-size:11px;color:var(--text-ter);margin-top:8px"></div>`;

  const cell = (id, val, w) => `<td style="padding:3px 4px"><input id="${id}" type="number" step="0.01" value="${val}" oninput="precoSalvar()" style="width:${w || 56}px;text-align:right;padding:5px 6px;border:1px solid var(--border);border-radius:6px;font-size:12px"></td>`;
  const disp = (id) => `<td id="${id}" style="text-align:right;padding:5px 6px;color:var(--text-ter)">—</td>`;
  let rows = '';
  precoChaves().forEach(k => {
    const m = (cfg.modelos && cfg.modelos[k]) || {};
    const comps = (typeof CONJUNTO_PECAS !== 'undefined') ? CONJUNTO_PECAS[k] : null;
    const fim = `<td id="pr-${k}-custo" style="text-align:right;padding:5px 6px;font-weight:600">—</td>
      <td id="pr-${k}-oper" style="text-align:right;padding:5px 6px;color:var(--text-sec)">—</td>
      <td id="pr-${k}-sug" style="text-align:right;padding:5px 6px;font-weight:700;color:#16a34a">—</td>
      <td id="pr-${k}-venda" style="text-align:right;padding:5px 6px;color:var(--text-ter)">—</td>
      <td id="pr-${k}-mreal" style="text-align:right;padding:5px 6px;font-weight:600">—</td>
      <td id="pr-${k}-lucro" style="text-align:right;padding:5px 6px;font-weight:700">—</td>`;
    if (comps) {
      const nomes = comps.map(c => { const ck = c.key || c; return (MODELOS[ck] && MODELOS[ck].nome) || ck; }).join(' + ');
      rows += `<tr data-key="${k}" style="background:rgba(196,168,130,0.07)">
        <td style="padding:5px 6px;font-weight:500;white-space:nowrap">${MODELOS[k].nome}<div style="font-size:10px;color:var(--text-ter);font-weight:400">= ${nomes}</div></td>
        <td style="text-align:right;padding:5px 6px;color:var(--text-ter)">—</td>
        <td style="text-align:right;padding:5px 6px;color:var(--text-ter)">—</td>
        <td id="pr-${k}-tecido" style="text-align:right;padding:5px 6px;color:var(--text-sec)">—</td>
        ${disp('pr-' + k + '-corte')}
        ${disp('pr-' + k + '-costura')}
        ${fim}
      </tr>`;
      return;
    }
    const md = loadLocal('vc:' + k) || {};
    const consumo = md.consumo != null ? md.consumo : (MODELOS[k].consumo || 0);
    const preco = md.preco || (MODELOS[k] || {}).preco || g.custoMetro;
    const tdN = v => `<td style="text-align:right;padding:5px 8px;color:var(--text-sec)">${v}</td>`;
    rows += `<tr data-key="${k}">
      <td style="padding:5px 6px;font-weight:500;white-space:nowrap">${MODELOS[k].nome}</td>
      ${tdN(consumo ? consumo + ' m' : '—')}
      ${tdN(preco ? 'R$ ' + (+preco).toFixed(2).replace('.', ',') : '—')}
      <td id="pr-${k}-tecido" style="text-align:right;padding:5px 8px;color:var(--text-sec)">—</td>
      ${tdN(finBRL(m.corte || 0))}
      ${tdN(finBRL(m.costura || 0))}
      ${fim}
    </tr>`;
  });
  document.getElementById('prc-tbody').innerHTML = rows;
  precoRecompute();
  try {
    const res = await fetch('/api/shopify-precos?t=' + Date.now());
    window._prcPrecos = (await res.json()).precos || {};
  } catch (e) { window._prcPrecos = window._prcPrecos || {}; }
  precoRecompute();
}

function precoSalvar() {
  const cfg = precoGetConfig();
  cfg.global = {
    custoMetro: (cfg.global && cfg.global.custoMetro) || 0,
    taxa: parseFloat(document.getElementById('prc-g-taxa').value) || 0,
    taxaShopify: parseFloat(document.getElementById('prc-g-taxa-shopify').value) || 0,
    comissao: parseFloat(document.getElementById('prc-g-comissao').value) || 0,
    plataforma: parseFloat(document.getElementById('prc-g-plataforma').value) || 0,
    imposto: parseFloat(document.getElementById('prc-g-imposto').value) || 0,
    marketing: parseFloat(document.getElementById('prc-g-marketing').value) || 0,
    fixos: parseFloat(document.getElementById('prc-g-fixos').value) || 0,
    parcelas: parseFloat(document.getElementById('prc-g-parcelas').value) || 0,
    logistica: parseFloat(document.getElementById('prc-g-logistica').value) || 0,
    devolucao: parseFloat(document.getElementById('prc-g-devolucao').value) || 0,
    trocas: parseFloat(document.getElementById('prc-g-trocas').value) || 0,
    desconto: parseFloat(document.getElementById('prc-g-desconto').value) || 0,
    margem: parseFloat(document.getElementById('prc-g-margem').value) || 0,
  };
  cfg.modelos = cfg.modelos || {};
  const numEl = id => { const el = document.getElementById(id); return el ? (parseFloat(el.value) || 0) : 0; };
  precoChaves().forEach(k => {
    cfg.modelos[k] = Object.assign({}, cfg.modelos[k]);
  });
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:precificacao', cfg);
  clearTimeout(window._prcSaveTimer);
  window._prcSaveTimer = setTimeout(() => salvarNuvem('precificacao', cfg), 900);
  precoRecompute();
}

function precoRecompute() {
  const custoMetro = 0; // fallback removido — cada modelo usa o R$/m do próprio cadastro
  const gnum = id => { const el = document.getElementById(id); return el ? (parseFloat(el.value) || 0) : 0; };
  const taxaMP = gnum('prc-g-taxa');
  const taxaShopify = gnum('prc-g-taxa-shopify');
  const comissao = gnum('prc-g-comissao');
  const taxa = taxaMP + taxaShopify + comissao; // tudo que incide direto sobre o valor de cada venda
  const plataforma = gnum('prc-g-plataforma');
  const imposto = gnum('prc-g-imposto');
  const marketing = gnum('prc-g-marketing');
  const fixosBase = gnum('prc-g-fixos');
  const parcelas = gnum('prc-g-parcelas'); // empréstimo/parcelamento: temporário, mas pesa como fixo enquanto durar
  const fixos = fixosBase + parcelas;
  const logistica = gnum('prc-g-logistica');
  // Medido no extrato de ago a out/2026 (13/11/2026): dinheiro devolvido a cliente e peça dada em troca
  // ou reenvio saem de cada venda como as taxas, então entram junto com elas no % sobre o valor recebido.
  const devolucao = gnum('prc-g-devolucao');
  const trocas = gnum('prc-g-trocas');
  // Desconto médio (R$70 do combo + cupons) em % do preço de TABELA: a loja recebe tabela × (1 − desconto),
  // e todos os % acima incidem sobre o que entra. Sem isso o preço sugerido sai baixo (furo de 13 a 20 pontos).
  const desconto = Math.min(gnum('prc-g-desconto'), 99) / 100;
  const fatorDesc = 1 - desconto;
  const margem = gnum('prc-g-margem');
  const pctVar = (taxa + plataforma + imposto + marketing + fixos + logistica + devolucao + trocas) / 100; // custos que incidem % sobre o preço
  const divisor = 1 - pctVar - margem / 100;
  const aviso = document.getElementById('prc-divisor-aviso');
  if (divisor <= 0) { aviso.textContent = '⚠ Taxas + comissão + plataforma + imposto + marketing + fixos + parcelas + logística + margem somam ≥ 100% — impossível precificar. Reduza algum %.'; aviso.style.color = '#dc2626'; }
  else { aviso.textContent = `Preço = Custo de produção ÷ ${divisor.toFixed(3)}  (1 − ${taxaMP}% Mercado Pago − ${taxaShopify}% Shopify − ${comissao}% comissão − ${plataforma}% plataforma − ${imposto}% imposto − ${marketing}% marketing − ${fixosBase}% fixos − ${parcelas}% parcelas − ${logistica}% logística − ${devolucao}% devolução − ${trocas}% trocas − ${margem}% margem)${desconto > 0 ? ` ÷ ${fatorDesc.toFixed(3)} (preço de tabela com ${(desconto * 100).toLocaleString('pt-BR')}% de desconto médio)` : ''}`; aviso.style.color = 'var(--text-ter)'; }

  const alertas = [];
  const keys = precoChaves();
  const numEl = id => { const el = document.getElementById(id); return el ? (parseFloat(el.value) || 0) : 0; };
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = finBRL(v); };

  // Passo 1: custo de produção (sem embalagem) de cada PEÇA base.
  // Consumo, R$/m, corte e costura são FIXOS do modelo (cadastro) — não editáveis aqui.
  const cfgMods = (precoGetConfig().modelos) || {};
  const pecaCusto = {};
  keys.forEach(k => {
    if (precoEhConjunto(k)) return;
    const md = loadLocal('vc:' + k) || {};
    const cfgM = cfgMods[k] || {};
    const consumo = md.consumo != null ? md.consumo : (MODELOS[k] ? MODELOS[k].consumo || 0 : 0);
    const preco = md.preco || (MODELOS[k] || {}).preco || custoMetro;
    pecaCusto[k] = {
      tecido: consumo * preco,
      corte: cfgM.corte || 0,
      costura: cfgM.costura || 0,
      embal: cfgM.embal || 0, // tag + saco + envelope por peça (R$ 2,34 medido em nov/2026)
      aviam: cfgM.aviam || 0,
    };
  });

  // Passo 2: monta cada linha (conjunto = soma das peças)
  keys.forEach(k => {
    let tecido = 0, corte = 0, costura = 0, extras = 0;
    const comps = (typeof CONJUNTO_PECAS !== 'undefined') ? CONJUNTO_PECAS[k] : null;
    if (comps) {
      comps.forEach(c => {
        const p = pecaCusto[c.key || c] || {};
        tecido += p.tecido || 0; corte += p.corte || 0; costura += p.costura || 0; extras += (p.embal || 0) + (p.aviam || 0);
      });
      setTxt('pr-' + k + '-corte', corte); setTxt('pr-' + k + '-costura', costura);
    } else {
      const p = pecaCusto[k] || {}; tecido = p.tecido || 0; corte = p.corte || 0; costura = p.costura || 0; extras = (p.embal || 0) + (p.aviam || 0);
    }
    const custo = tecido + corte + costura + extras; // custo de produção + embalagem/aviamento (marketing/taxa entram via %)
    // Conjunto e peça avulsa pagam os mesmos % sobre o que entra. Até 13/11/2026 o conjunto cobrava
    // marketing + fixos + logística sobre o PREÇO IDEAL da peça mais cara (custo ÷ divisor): quando o
    // divisor caiu com desconto/devolução/trocas, esse custo dobrou (Canguru Longo: R$ 183 contra R$ 91).
    // Os % de marketing e fixos foram medidos sobre o faturamento total, e o pedido médio (R$ 295, 1,9
    // peça em ago-out/2026) é do tamanho de um conjunto, então o mesmo % vale para ele sem ajuste.
    const sug = divisor > 0 ? custo / divisor / fatorDesc : 0;
    document.getElementById('pr-' + k + '-tecido').textContent = finBRL(tecido);
    document.getElementById('pr-' + k + '-custo').textContent = finBRL(custo);
    document.getElementById('pr-' + k + '-sug').textContent = (custo > 0 && divisor > 0) ? finBRL(sug) : '—';

    const venda = (window._prcPrecos && window._prcPrecos[k]) || 0;
    const vcell = document.getElementById('pr-' + k + '-venda');
    if (vcell) vcell.textContent = venda ? finBRL(venda) : '—';

    // Custo de operacao em R$: os percentuais globais aplicados ao preco.
    // Usa a venda quando ela existe; sem venda, estima sobre o preco sugerido.
    const ocell = document.getElementById('pr-' + k + '-oper');
    if (ocell) {
      const baseOper = (venda > 0 ? venda : sug) * fatorDesc; // o que entra de fato, já sem o desconto médio
      const oper = baseOper * pctVar;
      ocell.textContent = (custo > 0 && baseOper > 0) ? finBRL(oper) : '—';
      ocell.style.color = venda > 0 ? 'var(--text-sec)' : 'var(--text-ter)';
      ocell.title = venda > 0
        ? 'Imposto, taxas (Mercado Pago, Shopify, comissao), plataforma, marketing, fixos e logistica sobre o preco de venda'
        : 'Estimativa sobre o preco sugerido (este modelo nao tem preco de venda cadastrado)';
    }

    const mcell = document.getElementById('pr-' + k + '-mreal');
    const lcell = document.getElementById('pr-' + k + '-lucro');
    if (venda > 0 && custo > 0) {
      const recebido = venda * fatorDesc; // preço de tabela menos o desconto médio
      const lucro = recebido - custo - recebido * pctVar;
      const mreal = lucro / recebido * 100;
      const cor = mreal < (margem - 1) ? '#dc2626' : '#16a34a'; // tolerância de 1 ponto: só alerta abaixo de (meta - 1)%
      if (mcell) { mcell.textContent = mreal.toFixed(1) + '%'; mcell.style.color = cor; }
      if (lcell) { lcell.textContent = finBRL(lucro); lcell.style.color = lucro < 0 ? '#dc2626' : cor; }
      if (vcell) { vcell.style.color = cor; vcell.style.fontWeight = '600'; }
      if (mreal < (margem - 1)) alertas.push({ nome: MODELOS[k].nome, mreal, venda, sug, gap: Math.max(0, sug - venda) });
    } else {
      if (mcell) { mcell.textContent = '—'; mcell.style.color = 'var(--text-ter)'; }
      if (lcell) { lcell.textContent = '—'; lcell.style.color = 'var(--text-ter)'; }
      if (vcell) { vcell.style.color = 'var(--text-ter)'; vcell.style.fontWeight = '400'; }
    }
  });

  const alEl = document.getElementById('prc-alertas');
  if (alEl) {
    alertas.sort((a, b) => a.mreal - b.mreal);
    if (alertas.length === 0) {
      alEl.innerHTML = '<div style="font-size:13px;color:#16a34a"><i class="ti ti-circle-check"></i> Nenhum produto abaixo de ' + (margem - 1) + '% (tolerância de 1 ponto da meta de ' + margem + '%).</div>';
    } else {
      alEl.innerHTML = `<div style="font-size:13px;color:#b45309;margin-bottom:8px"><i class="ti ti-alert-triangle"></i> <strong>${alertas.length}</strong> produto(s) vendendo ABAIXO de ${margem - 1}% (meta ${margem}%) — reajustar preço ou reduzir custo/CAC:</div>` +
        '<div style="overflow-x:auto"><table style="width:100%;font-size:12px;border-collapse:collapse">' +
        '<colgroup><col><col style="width:150px"><col style="width:150px"><col style="width:150px"><col style="width:150px"></colgroup>' +
        '<thead><tr style="color:var(--text-ter);font-size:11px;border-bottom:1px solid var(--border)"><th style="text-align:left;padding:5px 10px">Produto</th><th style="text-align:right;padding:5px 10px">Margem real</th><th style="text-align:right;padding:5px 10px">Venda atual</th><th style="text-align:right;padding:5px 10px">Preço ideal</th><th style="text-align:right;padding:5px 10px">Reajuste</th></tr></thead><tbody>' +
        alertas.map(a => `<tr style="border-top:1px solid var(--border)"><td style="padding:5px 10px;font-weight:500">${a.nome}</td><td style="text-align:right;padding:5px 10px;color:#dc2626;font-weight:600">${a.mreal.toFixed(1)}%</td><td style="text-align:right;padding:5px 10px">${finBRL(a.venda)}</td><td style="text-align:right;padding:5px 10px;color:#16a34a">${finBRL(a.sug)}</td><td style="text-align:right;padding:5px 10px;color:#b45309">${a.gap > 0 ? '+' + finBRL(a.gap) : '—'}</td></tr>`).join('') +
        '</tbody></table></div>';
    }
  }
}

function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  const ov = document.getElementById('sidebar-overlay');
  sb.classList.toggle('open');
  ov.classList.toggle('show');
}

function closeSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('show');
}

function selectModel(el, key) {
  // Salva o modelo atual ANTES de trocar — evita que o timer dispare com DOM do modelo errado
  if (modeloAtual !== '__dashboard__' && modeloAtual !== key) {
    clearTimeout(saveTimer);
    if (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado) salvarModelo(); // salva enquanto o DOM ainda é do modelo correto
    estEditado  = false;
    prodEditado = false;
    prod2Editado = false; prod3Editado = false;
    esconderBtnSalvar();
  }

  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  // modelo aberto = área Confecção ativa na lateral (os modelos não têm mais item próprio)
  (el || document.getElementById('nav-confeccao'))?.classList.add('active');
  document.body.classList.remove('precos-mode');
  modeloAtual = key;
  location.hash = key; // persiste na URL para sobreviver ao refresh
  document.getElementById('tabs-modelo').style.display = '';
  document.getElementById('topbar-actions').style.display = '';
  renderModelo(key); // localStorage já foi sincronizado no startup — renderiza direto
  atualizarBtnPiloto(key);
  showTab('producao');
  closeSidebar();
}

function confirmarStatus(key, novoStatus, leva) {
  const saved = loadLocal('vc:' + key) || {};
  if (leva === 3) {
    saved.status3    = novoStatus;
    saved.status3_at = ['Em corte', 'Em costura', 'Prova piloto'].includes(novoStatus) ? new Date().toISOString() : null;
  } else if (leva === 2) {
    saved.status2    = novoStatus;
    saved.status2_at = ['Em corte', 'Em costura', 'Prova piloto'].includes(novoStatus) ? new Date().toISOString() : null;
  } else {
    saved.status     = novoStatus;
    saved.status_at  = ['Em corte', 'Em costura', 'Prova piloto'].includes(novoStatus) ? new Date().toISOString() : null;
  }
  saved.updated_at = new Date().toISOString();
  saveLocal('vc:' + key, saved);
  // Só o status sobe; o resto do modelo vem da nuvem. `saved` é o local deste aparelho e
  // pode estar velho: mandar ele inteiro era o que devolvia a contagem do outro aparelho.
  subirModeloMesclado(key, saved, { est: new Set(), prod: new Set(), prod2: new Set(), prod3: new Set(), cfg: false, status: true, cores: false }).catch(() => {});
  buildSidebar();
  verificarAvisosStatus();
  // Tirar a leva de "Em costura" É a entrega: fecha o valor da rodada na hora, sem esperar
  // o ciclo de 1 minuto (que só roda enquanto o app está aberto).
  cstFatSincronizar().catch(() => {});
  crtFatSincronizar().catch(() => {}); // idem para as levas que saíram do corte
  if (modeloAtual === key) {
    const sel = document.getElementById(leva === 3 ? 'prod3-status' : leva === 2 ? 'prod2-status' : 'prod-status');
    if (sel) sel.value = novoStatus;
  }
}

// Compat
function confirmarEmCorte(key) { confirmarStatus(key, 'Em corte'); }

function verIgnoradosShopify() {
  const ignorados = window._shopifyIgnorados || [];
  const total     = window._shopifyTotalPedidos || 0;
  const win = window.open('', '_blank', 'width=720,height=540');
  const rows = ignorados.length === 0
    ? '<tr><td colspan="3" style="text-align:center;color:#16a34a;padding:20px">✅ Nenhum produto ignorado — todos reconhecidos!</td></tr>'
    : ignorados.map(r => `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee;font-size:12px">${r}</td></tr>`).join('');
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Diagnóstico Shopify</title>
    <style>body{font-family:sans-serif;padding:20px;background:#fafafa}h2{margin:0 0 4px}p{color:#666;font-size:13px;margin:0 0 16px}
    table{width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)}
    th{background:#f3f4f6;padding:8px 10px;text-align:left;font-size:11px;letter-spacing:.05em;color:#6b7280}</style>
    </head><body>
    <h2>Diagnóstico Shopify</h2>
    <p>${total} pedidos lidos · <strong style="color:${ignorados.length>0?'#dc2626':'#16a34a'}">${ignorados.length} produto(s) não reconhecido(s)</strong></p>
    <table><thead><tr><th>Pedido | Produto | Motivo</th></tr></thead><tbody>${rows}</tbody></table>
    </body></html>`);
  win.document.close();
}

// Bloco compacto de aviso: faixa colorida com título e resumo em cima, e um cartãozinho por
// modelo lado a lado num grid que quebra sozinho. Usado pelo alerta de peça parada no corte
// (aba CORTE) e pelo pagamento por etapa (aba COSTURA) — mesmo formato nas duas telas.
//   cores  = { cor, bg, borda, txtTitulo, txtInfo }
//   itens  = [{ nome, dir, sub }]  → nome à esquerda, `dir` à direita, `sub` embaixo
function blocoCompactoHTML(cores, titulo, resumo, itens) {
  const c = cores;
  return `
    <div style="background:${c.bg};border:1px solid ${c.borda};border-left:4px solid ${c.borda};border-radius:6px;padding:8px 10px;margin-bottom:6px">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
        <div style="font-size:10px;font-weight:800;color:${c.txtTitulo};letter-spacing:0.06em;text-transform:uppercase">${titulo}</div>
        ${resumo ? `<div style="font-size:10px;font-weight:800;color:${c.cor};white-space:nowrap">${resumo}</div>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:5px">
        ${itens.map(v => `
          <div style="background:#fff;border:1px solid ${c.borda}33;border-radius:5px;padding:4px 7px;min-width:0">
            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:6px">
              <span style="font-size:11.5px;font-weight:700;color:#111;line-height:1.25;overflow-wrap:anywhere">${v.nome}</span>
              <span style="font-size:10px;font-weight:800;color:${c.txtInfo};white-space:nowrap">${v.dir}</span>
            </div>
            ${v.sub ? `<div style="font-size:9.5px;color:${c.txtInfo};opacity:.85;margin-top:1px">${v.sub}</div>` : ''}
          </div>`).join('')}
      </div>
    </div>`;
}

function verificarAvisosStatus() {
  const alertEl = document.getElementById('status-alerts');
  if (!alertEl) return;

  // Regras: { status, horasMin, urgente (bool = lembrete 12h extra), proxStatus, label, emoji, cor }
  // "Comprando tecido" nao gera aviso: o status marca a compra em andamento, entao ficar
  // dias nele e o esperado — o alerta afirmava que o tecido ja tinha chegado e cobrava o corte.
  const REGRAS = [
    { status: 'Em corte',         horasMin: 48,  urgente: false, proxStatus: 'Em costura', label: 'Confirmar → Em costura', emoji: '🧵', cor: '#7C3AED', bg: '#f5f0ff', borda: '#7C3AED', txtTitulo: '#5b21b6', txtInfo: '#6d28d9' },
    { status: 'Em corte',         horasMin: 60,  urgente: true,  proxStatus: 'Em costura', label: 'Confirmar → Em costura', emoji: '🧵', cor: '#dc2626', bg: '#fff1f2', borda: '#dc2626', txtTitulo: '#991b1b', txtInfo: '#b91c1c' },
  ];

  const avisos = []; // { regra, nome, horas, key, leva }

  for (const [key, def] of Object.entries(MODELOS)) {
    const saved = loadLocal('vc:' + key) || {};
    // Cada leva tem status/relógio próprios e gera aviso independente
    const levas = [
      { status: saved.status,  at: saved.status_at,  leva: 1, prod: saved.prod },
      { status: saved.status2, at: saved.status2_at, leva: 2, prod: saved.prod2 },
      { status: saved.status3, at: saved.status3_at, leva: 3, prod: saved.prod3 },
    ];
    for (const lv of levas) {
      const statusAt = lv.at ? new Date(lv.at).getTime() : null;
      if (!statusAt) continue;
      // Leva zerada (peças tiradas por falta de tecido, F na ficha) não está em corte de
      // verdade: Short/Regata Good e Sandália ficavam cobrando corte há semanas (30/09/2026).
      if (!Object.values(lv.prod || {}).some(a => (a || []).some(v => v > 0))) continue;
      const horas = Math.floor((Date.now() - statusAt) / 3600000);

      // Pega a regra mais severa que se aplica (urgente tem prioridade)
      const regrasAplicaveis = REGRAS.filter(r => r.status === lv.status && horas >= r.horasMin);
      if (regrasAplicaveis.length === 0) continue;
      const regra = regrasAplicaveis[regrasAplicaveis.length - 1]; // última = mais severa
      avisos.push({ regra, nome: (saved.nome || def.nome) + (lv.leva > 1 ? ` (${lv.leva}ª leva)` : ''), horas, key, leva: lv.leva });
    }
  }

  if (avisos.length === 0) {
    alertEl.style.display = 'none';
    alertEl.innerHTML = '';
    return;
  }

  // Agrupa por regra para exibir blocos separados
  const blocos = {};
  avisos.forEach(a => {
    const k = a.regra.status + '_' + a.regra.horasMin;
    if (!blocos[k]) blocos[k] = { regra: a.regra, itens: [] };
    blocos[k].itens.push(a);
  });

  // Formata horas em dias: inteiro vira "2 dias", fracionário "2,5 dias"; singular "1 dia"
  const fmtDias = (h, arredondar) => {
    const d = arredondar ? Math.round((h / 24) * 10) / 10 : Math.floor(h / 24);
    const txt = Number.isInteger(d) ? String(d) : d.toFixed(1).replace('.', ',');
    return `${txt} ${d === 1 ? 'dia' : 'dias'}`;
  };

  alertEl.style.display = '';
  alertEl.innerHTML = Object.values(blocos).map(b => {
    const r = b.regra;
    const titulo = `${r.urgente ? '🔴' : '⚠️'} Peças em corte há mais de ${fmtDias(r.horasMin, true)}`;
    // Só aviso, sem botão de confirmar (a confirmação continua no status do modelo): o
    // cartão é nome + dias parados. No topo, o resumo — quantos modelos e há quantos dias
    // está parado o mais antigo deles.
    const maxDias = Math.max(...b.itens.map(v => v.horas));
    const resumo = `${b.itens.length} ${b.itens.length === 1 ? 'modelo' : 'modelos'} · até ${fmtDias(maxDias)} parado${b.itens.length === 1 ? '' : 's'}`;
    return blocoCompactoHTML(r, titulo, resumo,
      b.itens.map(v => ({ nome: v.nome, dir: fmtDias(v.horas), sub: '' })));
  }).join('');
}

// Aviso do que a baixa automática tirou do estoque. A baixa é automática de propósito
// (a peça já saiu fisicamente), mas nunca silenciosa: o estoque é editável à mão, então
// se algo aqui estiver errado dá para corrigir na tabela do modelo.
function renderAvisoBaixaAuto() {
  const el = document.getElementById('aviso-baixa-auto');
  if (!el) return;
  const b = _ultimaBaixaAuto;
  if (!b || !b.pecas.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const sizeLabel = (key, i) => (MODELOS[key] && MODELOS[key].tamanhoUnico) ? 'Único'
    : (((MODELOS[key] && MODELOS[key].tamanhos) || ['PP','P','M','G','GG'])[i] || '—');
  const hora = new Date(b.quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  el.style.display = '';
  el.innerHTML = `
    <div style="background:rgba(22,163,74,.08);border-left:3px solid #16a34a;border-radius:8px;padding:8px 12px;font-size:11px;line-height:1.7">
      <b style="color:#16a34a"><i class="ti ti-package-export"></i> BAIXA DE ESTOQUE APLICADA ${esc(hora)}</b>
      — pedido(s) ${esc(b.pedidos.join(', '))} foram processados e as peças saíram do estoque:
      ${b.pecas.map(p => `<b>${esc(p.nome)}</b> ${esc(p.cor)} ${esc(sizeLabel(p.key, p.tam))}${p.qtd > 1 ? ' ×' + p.qtd : ''}`).join(' · ')}
    </div>`;
}

function renderDashboard() {
  document.getElementById('model-title').innerHTML = '';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  renderAvisoBaixaAuto();

  const modelData = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue; // Conjuntos excluídos — peças já contadas individualmente
    const saved = loadLocal('vc:' + key) || {};
    const cores = coresDoModelo(def, saved);
    const tuMD = !!def.tamanhoUnico;
    let pedidos = 0, estoque = 0, produzir = 0;
    cores.forEach(cor => {
      const ab = def.aberto && def.aberto[cor] || [0,0,0,0,0];
      const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
      const pv = prodTotalCor(saved, cor); // leva 1 + leva 2
      pedidos  += ab.reduce((a,b) => a+b, 0);
      estoque  += tuMD ? (ev[0]||0) : ev.reduce((a,b) => a+b, 0);
      produzir += calcFaltaLiquido(ab, ev, pv, tuMD);
    });
    modelData.push({ key, nome: def.nome, pedidos, estoque, produzir });
  }

  // ── Card urgentes ──────────────────────────────────────────────────────────
  const urgentesEl    = document.getElementById('dash-urgentes');
  const urgentesTotEl = document.getElementById('dash-urgentes-total');
  if (urgentesEl) {
    const STATUS_VALIDOS = ['Comprando tecido', 'Em corte', 'Em costura'];
    const urgList = [];

    for (const [key, def] of Object.entries(MODELOS)) {
      if (CONJUNTO_PECAS[key]) continue;
      const saved      = loadLocal('vc:' + key) || {};
      const cores      = coresDoModelo(def, saved);
      const tu         = !!def.tamanhoUnico || ehNumeracao(def); // calçado (numeração) → exibe só total; G1 tem coluna própria
      const statusNorm = STATUS_VALIDOS.includes(saved.status) ? saved.status : '';
      // Cálculo: Pedidos − Estoque − Em Produção (líquido que realmente falta produzir).
      // O que já está coberto pela produção zera e some; o que sobrou aparece,
      // mesmo que o modelo já tenha algo em produção (status na coluna ao lado).
      const sizes = new Array(GRADE_ROUPA.length).fill(0); // PP..GG + G1
      let total   = 0;
      cores.forEach(cor => {
        const szLen = def.tamanhos?.length || 5;
        const ab = (def.aberto[cor] || []).concat(new Array(szLen).fill(0)).slice(0, szLen);
        const ev = ((saved.est && saved.est[cor]) || []).concat(new Array(szLen).fill(0)).slice(0, szLen);
        const pv = (prodTotalCor(saved, cor) || []).concat(new Array(szLen).fill(0)).slice(0, szLen); // leva 1 + leva 2
        if (tu) {
          // tamanhoUnico ou tamanhos customizados: exibe só total
          const abTot = ab.reduce((a,b) => (a||0)+(b||0), 0);
          const evTot = def.tamanhoUnico ? (ev[0]||0) : ev.reduce((a,b) => (a||0)+(b||0), 0);
          const pvTot = pv.reduce((a,b) => (a||0)+(b||0), 0);
          const falta = Math.max(0, abTot - evTot - pvTot);
          sizes[0] += falta;
          total    += falta;
        } else {
          ab.forEach((a,i) => {
            const falta = Math.max(0, (a||0) - (ev[i]||0) - (pv[i]||0));
            sizes[i] += falta;
            total    += falta;
          });
        }
      });
      if (total > 0) urgList.push({ key, nome: def.nome, total, sizes, tu, status: '—' });
    }

    urgList.sort((a,b) => b.total - a.total);

    if (urgentesTotEl) urgentesTotEl.textContent = urgList.length > 0 ? urgList.reduce((s,u) => s + u.total, 0) + ' peças no total' : '';

    if (urgList.length === 0) {
      urgentesEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Nenhuma peça urgente — produção em dia! 🎉</div>';
    } else {
      urgentesEl.innerHTML = `
        <table>
          <thead><tr>
            <th style="text-align:left">Modelo</th>
            <th style="text-align:left">Status</th>
            ${GRADE_ROUPA.map(s => `<th>${s}</th>`).join('')}
            <th>Total</th>
          </tr></thead>
          <tbody>
            ${urgList.map(u => `
              <tr style="cursor:pointer" onclick="selectModel(null,'${u.key}')" title="Abrir ${u.nome}">
                <td><span class="dash-link">${u.nome}</span></td>
                <td style="font-size:11px;color:var(--text-sec)">${u.status || '—'}</td>
                ${u.tu
                  ? `<td colspan="${GRADE_ROUPA.length}" style="text-align:center;color:var(--text-ter)">${MODELOS[u.key]?.tamanhos ? 'Numeração' : 'Tam. único'}</td>`
                  : u.sizes.map(v => `<td class="${v>0?'saldo-falta':''}">${v||'—'}</td>`).join('')
                }
                <td style="font-weight:700;color:#dc2626">${u.total}</td>
              </tr>`).join('')}
          </tbody>
        </table>`;
    }
  }
  // ───────────────────────────────────────────────────────────────────────────

  // ── Card Produção acima do necessário ────────────────────────────────────────
  // Alerta anti-duplicação: leva 1 + leva 2 produzindo MAIS do que Pedidos − Estoque.
  // Normalmente é leva antiga que ficou congelada depois que entrou estoque ou que a
  // outra leva assumiu o pedido — o tecido dessas peças seria comprado à toa.
  //
  // Só conta leva que está numa etapa (Comprando tecido / Em corte / Em costura), igual
  // aos cards EM PRODUÇÃO e URGENTE: grade digitada com "— Sem status —" não é produção
  // (15/09/2026; antes somava 6 peças de levas paradas). E mostra desde quando a leva
  // está na etapa, porque a sobra costuma ser leva velha: o pedido dela já saiu (a peça
  // foi direto para o envio sem passar por "mandar para o estoque") e a grade nunca
  // encolheu.
  const dupEl    = document.getElementById('dash-duplicado');
  const dupTotEl = document.getElementById('dash-duplicado-total');
  const dupCard  = document.getElementById('card-duplicado');
  if (dupEl) {
    const dupList = [], aprovList = [];
    const ETAPAS_DUP = ['Comprando tecido', 'Em corte', 'Em costura'];
    const dataCurta = iso => iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';
    for (const [key, def] of Object.entries(MODELOS)) {
      if (CONJUNTO_PECAS[key]) continue;
      // Piloto é peça de prova sem pedido: sempre "sobraria" e escondia o que interessa
      // (05/10/2026: 14 das 29 peças do card eram pilotos).
      if (ehPiloto(key)) continue;
      const saved = loadLocal('vc:' + key) || {};
      const cores = coresDoModelo(def, saved);
      const tuD   = !!def.tamanhoUnico;
      const szLen = def.tamanhos?.length || 5;
      const det   = [];
      // Levas 1, 2 e 3 (a 3ª desde 07/12/2026): campos com o número da leva no fim do nome
      const LV = [1, 2, 3].map(n => {
        const sf = n === 1 ? '' : String(n);
        const st = saved['status' + sf];
        return { n, st, at: saved['status' + sf + '_at'], prod: saved['prod' + sf],
                 ok: ETAPAS_DUP.includes(st), compra: st === 'Comprando tecido',
                 ap: aproveitamentoDaLeva(saved, n), sobra: 0 };
      });
      if (!LV.some(l => l.ok)) continue;
      // A sobra é atribuída a uma leva: primeiro à que ainda compra tecido (é a que o botão
      // consegue tirar), o resto à que já está em corte/costura. Sem isso a coluna "Leva"
      // listava as duas etapas e parecia que a sobra estava na compra quando estava no corte
      // (Bárbara, 16/09/2026: "por que consta item que está em comprando tecido?").
      // Ordem: levas em compra da mais nova para a mais velha (3, 2, 1), depois as demais.
      const ORDEM_SOBRA = [...LV].reverse().filter(l => l.compra).concat([...LV].reverse().filter(l => !l.compra));
      // Peça cortada além da ficha para aproveitar tecido (ela pediu) não é erro: abate da
      // sobra e vai para a linha "aproveitamento do corte" (05/10/2026).
      let sobra = 0, aprov = 0;
      cores.forEach(cor => {
        const nrm = o => ((o || []).map(v => v || 0)).concat(new Array(szLen).fill(0)).slice(0, szLen);
        const ab = nrm(def.aberto[cor]), ev = nrm(saved.est && saved.est[cor]);
        const ps = LV.map(l => nrm(l.ok && l.prod && l.prod[cor]));
        const as = LV.map(l => nrm(l.ap && l.ap[cor]));
        const som = a => a.reduce((x,y) => x+y, 0);
        let s = 0;
        (tuD ? [0] : ab.map((_, i) => i)).forEach(i => {
          const need = tuD ? Math.max(0, som(ab) - (ev[0]||0)) : Math.max(0, ab[i] - ev[i]);
          const tem = ps.map(p => tuD ? som(p) : p[i]);
          const temAp = tem.reduce((x, t, k) => x + Math.min(t, tuD ? som(as[k]) : as[k][i]), 0);
          let si = Math.max(0, som(tem) - need);
          const ai = Math.min(si, temAp);
          aprov += ai;
          si -= ai;
          s += si;
          for (const l of ORDEM_SOBRA) {
            if (si <= 0) break;
            const cabe = Math.min(si, tem[l.n - 1]);
            l.sobra += cabe;
            si -= cabe;
          }
        });
        if (s > 0) { sobra += s; det.push(`${cor} ${s}`); }
      });
      if (aprov > 0) aprovList.push({ nome: def.nome, n: aprov });
      if (sobra > 0) {
        const levas = LV.filter(l => l.sobra)
          .map(l => `${l.n > 1 ? l.n + 'ª leva ' : ''}${l.st}${l.at ? ' desde ' + dataCurta(l.at) : ''} (${l.sobra})`)
          .join(' · ');
        dupList.push({ key, nome: def.nome, sobra, det: det.join(' · '), levas });
      }
    }
    dupList.sort((a,b) => b.sobra - a.sobra);
    const totalSobra = dupList.reduce((s,x) => s + x.sobra, 0);
    const totalAprov = aprovList.reduce((s,x) => s + x.n, 0);
    // Só aproveitamento e nenhuma sobra de verdade: o card fica, sem cara de alerta.
    const soAprov = !dupList.length && totalAprov > 0;
    if (dupCard) {
      dupCard.style.display = (dupList.length || totalAprov) ? '' : 'none';
      dupCard.style.borderLeftColor = soAprov ? 'var(--border)' : '#d97706';
    }
    const dupTit = document.getElementById('dash-duplicado-titulo');
    if (dupTit) {
      dupTit.style.color = soAprov ? 'var(--text-sec)' : '#d97706';
      dupTit.innerHTML = soAprov ? '<i class="ti ti-scissors"></i> APROVEITAMENTO DO CORTE' : '<i class="ti ti-copy-off"></i> PRODUÇÃO ACIMA DO NECESSÁRIO';
    }
    if (dupTotEl) dupTotEl.textContent = totalSobra > 0 ? totalSobra + (totalSobra === 1 ? ' peça a mais' : ' peças a mais') : '';
    // Quanto disso ainda está só no papel (leva em compra) e pode sair sem custo
    const dupBtn = document.getElementById('dash-duplicado-btn');
    if (dupBtn) {
      let naCompra = 0;
      for (const [key, def] of Object.entries(MODELOS)) {
        if (CONJUNTO_PECAS[key] || ehPiloto(key)) continue;
        const s = sobrasNaCompra(loadLocal('vc:' + key) || {}, def);
        if (s) naCompra += s.total;
      }
      dupBtn.style.display = naCompra ? '' : 'none';
      dupBtn.innerHTML = `<i class="ti ti-eraser"></i> Tirar da compra o que não tem pedido (${naCompra})`;
    }
    aprovList.sort((a,b) => b.n - a.n);
    const aprovHTML = !totalAprov ? '' : `
      <div style="font-size:11px;color:var(--text-sec);margin-top:${dupList.length ? 10 : 0}px">
        <b>Aproveitamento do corte, ${totalAprov} ${totalAprov === 1 ? 'peça' : 'peças'} (vira estoque):</b>
        ${aprovList.map(x => `${x.nome} ${x.n}`).join(' · ')}.
        Cortadas além da ficha para usar o tecido, não são erro de produção.
      </div>`;
    dupEl.innerHTML = dupList.length === 0 ? aprovHTML : `
      <div style="font-size:11px;color:var(--text-sec);margin-bottom:6px">
        Estas levas estão com mais peças do que os pedidos em aberto pedem (já descontado o estoque).
        A leva é a grade de quando foi mandada; o pedido que saiu, foi cancelado ou entrou no estoque
        depois disso não tira a peça dela. A coluna Leva diz em qual etapa a sobra está: o que está
        em compra o botão tira; o que já está em corte ou costura é tecido cortado, vira estoque.
      </div>
      <table>
        <thead><tr>
          <th style="text-align:left">Modelo</th>
          <th style="text-align:left">Cores</th>
          <th style="text-align:left">Leva</th>
          <th>A mais</th>
        </tr></thead>
        <tbody>
          ${dupList.map(x => `
            <tr style="cursor:pointer" onclick="selectModel(null,'${x.key}')">
              <td style="font-weight:600">${x.nome}</td>
              <td style="font-size:11px;color:var(--text-sec)">${x.det}</td>
              <td style="font-size:11px;color:var(--text-ter)">${x.levas}</td>
              <td style="text-align:center;font-weight:700;color:#d97706">${x.sobra}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot><tr class="total-row"><td>Total</td><td></td><td></td><td style="text-align:center">${totalSobra}</td></tr></tfoot>
      </table>${aprovHTML}`;
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // ── Card Em Produção ─────────────────────────────────────────────────────────
  const producaoEl    = document.getElementById('dash-producao');
  const producaoTotEl = document.getElementById('dash-producao-total');
  if (producaoEl) {
    const prodList = [];
    for (const [key, def] of Object.entries(MODELOS)) {
      if (CONJUNTO_PECAS[key]) continue;
      const saved = loadLocal('vc:' + key) || {};
      const cores = coresDoModelo(def, saved);
      // Cada leva entra como linha própria, com o próprio status
      [{ prod: saved.prod, status: saved.status, leva2: false, n: 1 },
       { prod: saved.prod2, status: saved.status2, leva2: true, n: 2 },
       { prod: saved.prod3, status: saved.status3, leva2: true, n: 3 }].forEach(l => {
        if (!['Comprando tecido', 'Em corte', 'Em costura'].includes(l.status)) return;
        let totalProd = 0;
        cores.forEach(cor => {
          const pv = l.prod && l.prod[cor];
          if (pv) totalProd += pv.reduce((a,b) => (a||0)+(b||0), 0);
        });
        if (totalProd > 0) prodList.push({ key, nome: def.nome, status: l.status, total: totalProd, leva2: l.leva2, n: l.n });
      });
    }

    prodList.sort((a,b) => b.total - a.total);
    const totalGeral = prodList.reduce((s,p) => s + p.total, 0);
    if (producaoTotEl) producaoTotEl.textContent = totalGeral > 0 ? totalGeral + ' peças' : '';

    if (prodList.length === 0) {
      producaoEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Nenhum modelo em produção no momento.</div>';
    } else {
      producaoEl.innerHTML = `
        <table>
          <thead><tr>
            <th style="text-align:left">Modelo</th>
            <th style="text-align:center">Status</th>
            <th style="text-align:center">Peças</th>
          </tr></thead>
          <tbody>
            ${prodList.map(p => `
              <tr style="cursor:pointer" onclick="selectModel(null,'${p.key}')">
                <td style="font-weight:600">${p.nome}${p.leva2 ? ` <span style="font-size:9px;background:rgba(124,58,237,0.12);color:#7C3AED;border-radius:3px;padding:1px 5px;vertical-align:middle">${p.n || 2}ª LEVA</span>` : ''}</td>
                <td style="text-align:center;font-size:11px;color:#0891b2;font-weight:600">${p.status}</td>
                <td style="text-align:center;font-weight:700;color:#0891b2">${p.total}</td>
              </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr class="total-row">
              <td>Total</td>
              <td></td>
              <td style="text-align:center">${totalGeral}</td>
            </tr>
          </tfoot>
        </table>`;
    }
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // ── Card Comprando Tecido ────────────────────────────────────────────────────
  const compraEl    = document.getElementById('dash-compra');
  const compraTotEl = document.getElementById('dash-compra-total');
  const compraPecEl = document.getElementById('dash-compra-pecas');
  if (compraEl) {
    const compraList = [];
    for (const [key, def] of Object.entries(MODELOS)) {
      if (CONJUNTO_PECAS[key]) continue;
      const saved = loadLocal('vc:' + key) || {};
      const consumo  = saved.consumo || def.consumo;
      const preco    = saved.preco   || def.preco || 0;
      const tecido   = saved.tecido  || def.tecido;
      const cores    = coresDoModelo(def, saved);
      const tuC = !!def.tamanhoUnico;
      // Cada leva com status "Comprando tecido" vira uma linha própria.
      // Leva 1 mantém o fallback Pedidos − Estoque; a 2ª leva só conta o que foi digitado.
      const levas = [];
      if (saved.status  === 'Comprando tecido') levas.push({ prod: saved.prod,  fallback: true,  leva2: false, n: 1 });
      if (saved.status2 === 'Comprando tecido') levas.push({ prod: saved.prod2, fallback: false, leva2: true,  n: 2 });
      if (saved.status3 === 'Comprando tecido') levas.push({ prod: saved.prod3, fallback: false, leva2: true,  n: 3 });
      levas.forEach(l => {
        let totalPecas = 0;
        cores.forEach(cor => {
          const pv = l.prod && l.prod[cor];
          if (pv) {
            totalPecas += pv.reduce((a,b) => a+b, 0);
          } else if (l.fallback) {
            // Fallback da leva 1: Pedidos − Estoque − 2ª e 3ª levas (não recompra o que elas já produzem)
            const ab = def.aberto[cor] || [0,0,0,0,0];
            const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
            const p2 = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [];
            totalPecas += calcFaltaLeva(ab, ev, p2, tuC);
          }
        });
        const metros = totalPecas * consumo;
        const custo  = metros * preco;
        if (metros > 0) compraList.push({ key, nome: def.nome, tecido, pecas: totalPecas, metros, custo, preco, leva2: l.leva2, n: l.n });
      });
    }

    const totalCusto = compraList.reduce((s,c) => s + c.custo, 0);
    const totalPecasCompra = compraList.reduce((s,c) => s + c.pecas, 0);
    if (compraTotEl) compraTotEl.textContent = compraList.length > 0 ? 'R$ ' + fmt(totalCusto) : '';
    // Quantas peças esperam tecido (Bárbara, 15/09/2026): mesmo contador dos cards EM CORTE / EM COSTURA
    if (compraPecEl) compraPecEl.textContent = compraList.length > 0 ? totalPecasCompra + ' peças ·' : '';

    if (compraList.length === 0) {
      compraEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Nenhum modelo comprando tecido no momento.</div>';
    } else {
      compraEl.innerHTML = `
        <table>
          <thead><tr>
            <th style="text-align:left">Modelo</th>
            <th style="text-align:left">Tecido</th>
            <th>Peças</th>
            <th>Metros</th>
            <th>Valor/m</th>
            <th>Total</th>
          </tr></thead>
          <tbody>
            ${compraList.map(c => `
              <tr style="cursor:pointer" onclick="selectModel(null,'${c.key}')">
                <td style="font-weight:600">${c.nome}${c.leva2 ? ` <span style="font-size:9px;background:rgba(124,58,237,0.12);color:#7C3AED;border-radius:3px;padding:1px 5px;vertical-align:middle">${c.n || 2}ª LEVA</span>` : ''}</td>
                <td style="color:var(--text-sec)">${c.tecido}</td>
                <td style="text-align:center;font-weight:700">${c.pecas}</td>
                <td style="text-align:center;font-weight:600">${c.metros.toFixed(2)}m</td>
                <td style="text-align:center;color:var(--text-ter);font-size:11px">R$ ${fmt(c.preco)}</td>
                <td style="text-align:right;font-weight:700;color:var(--gold-dark)">R$ ${fmt(c.custo)}</td>
              </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr class="total-row">
              <td colspan="2">Total</td>
              <td style="text-align:center">${totalPecasCompra}</td>
              <td style="text-align:center">${compraList.reduce((s,c)=>s+c.metros,0).toFixed(2)}m</td>
              <td style="color:#aaa;font-style:italic">Valor variável</td>
              <td style="text-align:right;color:var(--gold-dark)">R$ ${fmt(totalCusto)}</td>
            </tr>
          </tfoot>
        </table>`;
    }
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // ── Card Resumo de Confecção ─────────────────────────────────────────────────
  const costuraEl = document.getElementById('dash-costura');
  if (costuraEl) {
    let totalModelos = 0, totalPecas = 0;
    for (const [key, def] of Object.entries(MODELOS)) {
      if (CONJUNTO_PECAS[key]) continue;
      const saved = loadLocal('vc:' + key) || {};
      const cores = coresDoModelo(def, saved);
      const tuCst = !!def.tamanhoUnico;
      let tot = 0;
      // Leva 1 (com fallback Pedidos − Estoque) + 2ª leva (só o digitado), cada uma no próprio status
      if (saved.status === 'Comprando tecido') {
        cores.forEach(cor => {
          const pv = saved.prod && saved.prod[cor];
          if (pv) { tot += pv.reduce((a,b) => a+b, 0); }
          else {
            const ab = def.aberto[cor] || [0,0,0,0,0];
            const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
            tot += calcFalta(ab, ev, tuCst);
          }
        });
      }
      if (saved.status2 === 'Comprando tecido') {
        cores.forEach(cor => {
          const pv = saved.prod2 && saved.prod2[cor];
          if (pv) tot += pv.reduce((a,b) => a+b, 0);
        });
      }
      if (saved.status3 === 'Comprando tecido') {
        cores.forEach(cor => {
          const pv = saved.prod3 && saved.prod3[cor];
          if (pv) tot += pv.reduce((a,b) => a+b, 0);
        });
      }
      if (tot > 0) { totalModelos++; totalPecas += tot; }
    }
    if (totalModelos === 0) {
      costuraEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:4px 0">Nenhum modelo comprando tecido no momento.</div>';
    } else {
      costuraEl.innerHTML = `<div style="font-size:12px;color:var(--text-sec);padding:4px 0">${totalModelos} modelo${totalModelos>1?'s':''} · <strong>${totalPecas} peças</strong> a produzir</div>`;
    }
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // Total de PEÇAS em aberto — a fita de métricas que mostrava este número saiu do
  // painel, mas ele continua sendo a linha de baixo do mini card PEDIDOS EM ABERTO.
  // Exclui conjuntos (suas peças já são contadas individualmente após a distribuição).
  const totalPedidos = modelData.filter(m => !CONJUNTO_PECAS[m.key]).reduce((s,m) => s + m.pedidos, 0);

  verificarAvisosStatus();

  // Mais vendidos (top 5)
  const top5 = [...modelData].sort((a,b) => b.pedidos - a.pedidos).filter(m => m.pedidos > 0).slice(0, 5);
  const mvEl = document.getElementById('dash-mais-vendidos');
  if (top5.length === 0) {
    mvEl.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:8px">Nenhum pedido em aberto.</div>';
  } else {
    const max = top5[0].pedidos;
    mvEl.innerHTML = top5.map((m, i) => `
      <div class="dash-mv-card" onclick="selectModel(null,'${m.key}')">
        <div class="dash-mv-rank">#${i+1}</div>
        <div class="dash-mv-nome">${m.nome}</div>
        <div class="dash-mv-bar-wrap"><div class="dash-mv-bar" style="width:${Math.round(m.pedidos/max*100)}%"></div></div>
        <div class="dash-mv-val">${m.pedidos} <span>pedidos</span></div>
      </div>`).join('');
  }

  // Saldo de estoque (estoque disponível além dos pedidos)
  const saldoRows = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    const saved = loadLocal('vc:' + key) || {};
    const cores = coresDoModelo(def, saved);
    const tu = !!def.tamanhoUnico;
    cores.forEach(cor => {
      const ab = def.aberto && def.aberto[cor] || [0,0,0,0,0];
      const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
      if (tu) {
        const saldo = (ev[0] || 0) - ab.reduce((a,b) => a+b, 0);
        if (saldo > 0) saldoRows.push({ nome: def.nome, key, cor, sizes: null, total: saldo, tu: true });
      } else {
        const sizes = ab.map((a,i) => Math.max(0, (ev[i]||0) - a));
        const total = sizes.reduce((a,b) => a+b, 0);
        if (total > 0) saldoRows.push({ nome: def.nome, key, cor, sizes, total, tu: false });
      }
    });
  }
  saldoRows.sort((a,b) => b.total - a.total);
  const saldoEl = document.getElementById('dash-saldo');
  if (saldoRows.length === 0) {
    saldoEl.innerHTML = '<tr><td colspan="8" style="text-align:center;font-size:12px;color:var(--text-ter);padding:12px">Sem saldo disponível no estoque.</td></tr>';
  } else {
    const SALDO_LIMIT = 10;
    const renderSaldoRows = (rows) => rows.map(r => {
      const sizeCells = r.tu
        ? `<td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>`
        : r.sizes.map(v => `<td style="text-align:center" class="${v > 0 ? 'saldo-ok' : ''}">${v || '—'}</td>`).join('');
      return `<tr class="dash-row" style="cursor:pointer" onclick="selectModel(null,'${r.key}')">
        <td style="font-weight:500">${r.nome}</td>
        <td>${r.cor}</td>
        ${sizeCells}
        <td style="text-align:center;font-weight:700;color:#16a34a">+${r.total}</td>
      </tr>`;
    }).join('');

    saldoEl.innerHTML = renderSaldoRows(saldoRows.slice(0, SALDO_LIMIT));

    if (saldoRows.length > SALDO_LIMIT) {
      const verMaisRow = document.createElement('tr');
      verMaisRow.id = 'saldo-ver-mais-row';
      verMaisRow.innerHTML = `<td colspan="8" style="text-align:center;padding:10px">
        <button onclick="expandirSaldo()" style="background:none;border:1px solid var(--border);border-radius:6px;padding:5px 16px;font-size:12px;cursor:pointer;color:var(--text-sec)">
          Ver mais ${saldoRows.length - SALDO_LIMIT} itens <i class="ti ti-chevron-down"></i>
        </button>
      </td>`;
      saldoEl.appendChild(verMaisRow);
    }
  }
  // guarda para expandir depois
  window._saldoRowsAll = saldoRows;

  // Tabela geral
  const sorted = [...modelData].sort((a,b) => b.pedidos - a.pedidos);
  const TABELA_LIMIT = 10;
  const renderTabelaRows = (rows) => rows.map(m => `
    <tr class="dash-row" style="cursor:pointer" onclick="selectModel(null,'${m.key}')">
      <td style="font-weight:500">${m.nome}</td>
      <td style="text-align:center" class="${m.pedidos > 0 ? 'val-areia' : ''}">${m.pedidos || '—'}</td>
      <td style="text-align:center">${m.estoque || '—'}</td>
      <td style="text-align:center" class="${m.produzir > 0 ? 'val-escuro' : ''}">${m.produzir || '—'}</td>
    </tr>`).join('');

  const tabelaEl = document.getElementById('dash-tabela');
  if (tabelaEl) {
    tabelaEl.innerHTML = renderTabelaRows(sorted.slice(0, TABELA_LIMIT));

    if (sorted.length > TABELA_LIMIT) {
      const verMaisRow = document.createElement('tr');
      verMaisRow.id = 'tabela-ver-mais-row';
      verMaisRow.innerHTML = `<td colspan="4" style="text-align:center;padding:10px">
        <button onclick="expandirTabela()" style="background:none;border:1px solid var(--border);border-radius:6px;padding:5px 16px;font-size:12px;cursor:pointer;color:var(--text-sec)">
          Ver mais ${sorted.length - TABELA_LIMIT} modelos <i class="ti ti-chevron-down"></i>
        </button>
      </td>`;
      tabelaEl.appendChild(verMaisRow);
    }
  }
  window._tabelaRowsAll = sorted;

  renderMiniCards(totalPedidos);
  renderTempoLiberacao();
  renderProntosParaEnvio();
}

// ─── CARD: PEDIDOS PARADOS ───────────────────────────────────────────────────
// Pedido pago que não sai porque falta peça some da vista: ele não entra em
// "Prontos para envio" e nada mais o cobra. Havia pedidos de MAIO ainda abertos em
// 28/07/2026 (a dona pegou na mão, olhando a Shopify). Este card lista os pagos
// travados, do mais antigo para o mais novo, dizendo exatamente que peça segura cada um.
const PARADO_ATENCAO = 15;  // dias
const PARADO_CRITICO = 30;  // dias

function diasDesde(data) {
  if (!data) return 0;
  return Math.floor((Date.now() - new Date(data).getTime()) / 86400000);
}

// A peça que falta já está sendo produzida? Procura nas duas levas do modelo (cor+tamanho)
// e devolve a etapa em que ela está. Sem isso a dona não sabe se a peça está a caminho
// ou se foi esquecida — que é a diferença entre esperar e mandar produzir agora.
function producaoDaPeca(key, cor, tam) {
  const d = loadLocal('vc:' + key) || {};
  const i = MODELOS[key] && MODELOS[key].tamanhoUnico ? 0 : tam;
  const levas = [
    { prod: d.prod,  status: d.status,  nome: '1ª leva' },
    { prod: d.prod2, status: d.status2, nome: '2ª leva' },
    { prod: d.prod3, status: d.status3, nome: '3ª leva' },
  ];
  let qtd = 0, etapas = [];
  levas.forEach(l => {
    const v = ((l.prod && l.prod[cor]) || [])[i] || 0;
    if (v > 0) { qtd += v; if (l.status) etapas.push(l.status); }
  });
  if (qtd === 0) return { qtd: 0, etapa: null };
  // mostra a etapa mais adiantada quando as duas levas têm a peça
  const ORDEM = ['Comprando tecido', 'Em corte', 'Em costura'];
  const etapa = etapas.sort((a, b) => ORDEM.indexOf(b) - ORDEM.indexOf(a))[0] || 'sem status';
  return { qtd, etapa };
}

function renderPedidosParados() {
  const el    = document.getElementById('dash-parados');
  const totEl = document.getElementById('dash-parados-total');
  const card  = document.getElementById('card-parados');
  if (!el) return;

  // urgente entra mesmo com menos de 15 dias e vai para o topo (a tela do SAC saiu em 30/10/2026)
  const urg = sacUrgentes();
  const lista = (window._pedidosPendentes || [])
    .map(p => ({ ...p, dias: diasDesde(p.data), urgente: urgenteDoPedido(urg, p.numero) }))
    .filter(p => p.dias >= PARADO_ATENCAO || p.urgente)
    .sort((a, b) => (!!b.urgente - !!a.urgente) || (b.dias - a.dias));

  if (card) card.style.display = lista.length ? '' : 'none';
  const criticos = lista.filter(p => p.dias >= PARADO_CRITICO).length;
  if (totEl) totEl.textContent = lista.length
    ? `${lista.length} pedido${lista.length > 1 ? 's' : ''}${criticos ? ` · ${criticos} com +${PARADO_CRITICO} dias` : ''}` : '';
  if (lista.length === 0) { el.innerHTML = ''; return; }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const sizeLabel = (key, tam) => {
    const def = MODELOS[key];
    if (def && def.tamanhoUnico) return 'Único';
    return ((def && def.tamanhos) || ['PP','P','M','G','GG'])[tam] || '—';
  };
  const fmtData = d => d ? new Date(d).toLocaleDateString('pt-BR', { day:'2-digit', month:'short' }) : '—';
  // Em modelo de tamanho único o rótulo "Único" só ocupa espaço — o modelo já diz isso
  const nomePeca = f => {
    const tam = MODELOS[f.key] && MODELOS[f.key].tamanhoUnico ? '' : ' ' + sizeLabel(f.key, f.tam);
    return `${MODELOS[f.key] ? MODELOS[f.key].nome : f.key} ${f.cor}${tam}`;
  };
  const faltamPecas = p => (p.faltas || []).reduce((s, f) => s + f.falta, 0);

  // Selo do estado de produção da peça que falta
  const seloProducao = f => {
    const pr = producaoDaPeca(f.key, f.cor, f.tam);
    if (!pr.qtd) return `<span style="font-size:9px;background:rgba(220,38,38,.12);color:#dc2626;border-radius:3px;padding:1px 5px;font-weight:700;white-space:nowrap">NÃO ESTÁ NA PRODUÇÃO</span>`;
    return `<span style="font-size:9px;background:rgba(8,145,178,.12);color:#0891b2;border-radius:3px;padding:1px 5px;font-weight:700;text-transform:uppercase;white-space:nowrap">${esc(pr.etapa)}${pr.qtd > 1 ? ' ×' + pr.qtd : ''}</span>`;
  };

  // Ranking das peças que mais travam pedidos: uma peça pode ser o único impedimento de
  // vários pedidos ao mesmo tempo — produzir ela primeiro libera mais gente de uma vez.
  const bloqueio = {};
  lista.forEach(p => (p.faltas || []).forEach(f => {
    const n = nomePeca(f);
    if (!bloqueio[n]) {
      const pr = producaoDaPeca(f.key, f.cor, f.tam);
      bloqueio[n] = { pecas: 0, pedidos: [], maisAntigo: 0, emProducao: pr.qtd > 0, etapa: pr.etapa };
    }
    bloqueio[n].pecas += f.falta;
    bloqueio[n].pedidos.push(p.numero);
    bloqueio[n].maisAntigo = Math.max(bloqueio[n].maisAntigo, p.dias);
  }));
  const todosBloqueios = Object.entries(bloqueio).map(([nome, b]) => ({ nome, ...b }));
  const porRelevancia = (a, b) => (b.pedidos.length - a.pedidos.length) || (b.maisAntigo - a.maisAntigo);
  // TODAS as peças fora de produção — ninguém está fazendo, então só saem se entrarem na fila.
  // Sem limite: é a lista de trabalho que precisa ser mandada produzir.
  const foraDeProducao = todosBloqueios.filter(b => !b.emProducao).sort(porRelevancia);
  // Já em produção: só as que destravam mais de um pedido (as demais saem sozinhas)
  const jaEmProducao = todosBloqueios.filter(b => b.emProducao && b.pedidos.length > 1)
    .sort(porRelevancia).slice(0, 5);
  const paradasSemProducao = foraDeProducao.reduce((s, b) => s + b.pecas, 0);
  const umaPecaSo = lista.filter(p => faltamPecas(p) === 1).length;

  el.innerHTML = `
    <style>
      #dash-parados .vc-falta { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
      @media (max-width: 980px) { #dash-parados .vc-falta { white-space:normal; overflow:visible } }
    </style>
    <div style="font-size:11px;color:var(--text-sec);margin-bottom:6px">
      Pedidos pagos há ${PARADO_ATENCAO} dias ou mais que ainda não podem ser enviados. A coluna
      <b>Falta</b> mostra a peça que está segurando cada um — é o que precisa entrar na produção para liberar.
      ${umaPecaSo > 0 ? `<b style="color:#d97706">${umaPecaSo} ${umaPecaSo > 1 ? 'estão' : 'está'} a UMA peça de sair.</b>` : ''}
    </div>
    ${(foraDeProducao.length || jaEmProducao.length) ? `
      <div style="background:rgba(217,119,6,.10);border-radius:8px;padding:8px 10px;margin-bottom:10px">
        ${foraDeProducao.length ? `
          <div style="font-size:11px;font-weight:700;color:#dc2626;margin-bottom:4px">
            <i class="ti ti-alert-octagon"></i> MANDAR PRODUZIR — ${paradasSemProducao} peça(s) em ${foraDeProducao.length} item(ns), nenhuma está em leva de produção
          </div>
          <div style="font-size:11px;line-height:1.9;margin-bottom:${jaEmProducao.length ? '10' : '0'}px">
            ${foraDeProducao.map(b => `• <b>${esc(b.nome)}</b>${b.pecas > 1 ? ` ×${b.pecas}` : ''} — ${b.pedidos.length > 1 ? `destrava ${b.pedidos.length} pedidos` : 'destrava 1 pedido'} (${esc(b.pedidos.slice(0,4).join(', '))}${b.pedidos.length > 4 ? '…' : ''}), parado há ${b.maisAntigo} dias`).join('<br>')}
          </div>` : ''}
        ${jaEmProducao.length ? `
          <div style="font-size:11px;font-weight:700;color:#0891b2;margin-bottom:4px">
            <i class="ti ti-needle-thread"></i> JÁ EM PRODUÇÃO — destravam vários pedidos quando chegarem
          </div>
          <div style="font-size:11px;line-height:1.9">
            ${jaEmProducao.map(b => `• <b>${esc(b.nome)}</b>${b.pecas > 1 ? ` ×${b.pecas}` : ''} — destrava ${b.pedidos.length} pedidos (${esc(b.pedidos.slice(0,4).join(', '))}${b.pedidos.length > 4 ? '…' : ''}), parado há ${b.maisAntigo} dias <span style="font-size:9px;background:rgba(8,145,178,.12);color:#0891b2;border-radius:3px;padding:1px 5px;font-weight:700;text-transform:uppercase">já ${esc(b.etapa)}</span>`).join('<br>')}
          </div>` : ''}
      </div>` : ''}
    <table style="table-layout:fixed;width:100%">
      <colgroup>
        <col style="width:15%"><col style="width:15%"><col style="width:7%">
        <col style="width:8%"><col style="width:55%">
      </colgroup>
      <thead><tr>
        <th style="text-align:left">Pedido</th>
        <th style="text-align:left">Cliente</th>
        <th style="text-align:center">Data</th>
        <th style="text-align:center">Parado</th>
        <th style="text-align:left">Falta</th>
      </tr></thead>
      <tbody>
        ${lista.slice(0, 20).map(p => {
          const critico = p.dias >= PARADO_CRITICO;
          // cada falta numa linha só: nome + selo lado a lado, sem quebrar no meio
          const faltas = (p.faltas || []).map(f => {
            const txt = nomePeca(f) + (f.falta > 1 ? ' ×' + f.falta : '');
            // .vc-falta: uma linha só no desktop (ver <style> abaixo); em tela estreita
            // volta a quebrar, que é melhor do que cortar o nome da peça
            return `<div class="vc-falta" title="${esc(txt)}">${esc(txt)} ${seloProducao(f)}</div>`;
          });
          const soUma = faltamPecas(p) === 1;
          return `<tr>
            <td style="font-weight:600"><a href="${p.url}" target="_blank" style="color:var(--gold-dark);text-decoration:none">${esc(p.numero)}</a>${seloUrgente(p.urgente)}${p.parcial ? ' <span style="font-size:9px;background:rgba(124,58,237,.12);color:#7C3AED;border-radius:3px;padding:1px 5px">PARCIAL</span>' : ''}${soUma ? ' <span style="font-size:9px;background:rgba(217,119,6,.15);color:#b45309;border-radius:3px;padding:1px 5px;font-weight:700">FALTA 1</span>' : ''}</td>
            <td style="font-size:11px">${esc(p.cliente || 'Cliente')}</td>
            <td style="text-align:center;font-size:11px;color:var(--text-sec)">${fmtData(p.data)}</td>
            <td style="text-align:center;font-weight:700;white-space:nowrap;color:${critico ? '#dc2626' : '#d97706'}">${p.dias} ${p.dias === 1 ? 'dia' : 'dias'}</td>
            <td style="font-size:11px;color:var(--text-sec);line-height:1.9;text-align:left">${faltas.join('') || '—'}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    ${lista.length > 20 ? `<div style="font-size:11px;color:var(--text-ter);padding:6px 0 0">
      Mostrando os 20 mais antigos — há mais ${lista.length - 20} pedido(s) parado(s) há ${PARADO_ATENCAO} dias ou mais.</div>` : ''}`;
}

// ─── CARD: LIBERAR TROCANDO A ETIQUETA ───────────────────────────────────────
// Pedido parado esperando produção quando o tamanho VIZINHO já está na arara:
// a diferença de um tamanho pro outro dá pra resolver trocando a etiqueta, e o
// pedido sai hoje em vez de esperar a leva ficar pronta.
//
// Só entra o pedido em que a troca resolve TODAS as faltas. Meia solução não tira
// o pedido da fila — só consumiria uma peça da arara sem liberar ninguém.
//
// Modelos em que a etiqueta NÃO pode ser trocada.
const SEM_TROCA_ETIQUETA = new Set([
  'macaquinho-amplo', // etiqueta não sai — a dona não consegue remarcar
]);

// Regra ÚNICA de quem aceita troca de etiqueta. Usada pelo card do dashboard (pedidos
// parados) e pela sugestão de economia de produção na página do modelo — se as duas
// divergissem, um lugar ofereceria o que o outro proíbe.
function modeloAceitaTrocaEtiqueta(def, key, semTroca) {
  if (!def) return false;
  if (semTroca && semTroca.has(key)) return false;
  if (def.tamanhoUnico) return false; // não existe tamanho vizinho
  if (def.revenda)      return false; // calçado: 36 não vira 37 trocando etiqueta
  return true;
}

// Casa faltas com peças livres no tamanho VIZINHO. Puro, para poder ser testado sem DOM.
// Serve tanto para "falta produzir" quanto para qualquer outra falta por tamanho.
function casarVizinhos(falta, livre, nSz) {
  const usado = new Array(nSz).fill(0);
  const out = [];
  for (let i = 0; i < nSz; i++) {
    let resta = falta[i] || 0;
    if (resta <= 0) continue;
    for (const j of [i - 1, i + 1]) {
      if (resta <= 0) break;
      if (j < 0 || j >= nSz) continue;
      const disp = (livre[j] || 0) - usado[j];
      if (disp <= 0) continue;
      const q = Math.min(resta, disp);
      usado[j] += q;
      out.push({ de: j, para: i, qtd: q });
      resta -= q;
    }
  }
  return out;
}

// Motor da troca, separado do render para poder ser testado sem DOM.
function planejarTrocaEtiqueta(pendentes, livre, modelos, semTroca, diasDe, bruto) {
  const SZ_PADRAO = ['PP', 'P', 'M', 'G', 'GG'];
  const tamsDe = key => (modelos[key] && modelos[key].tamanhos) || SZ_PADRAO;

  const podeTrocar = key => modeloAceitaTrocaEtiqueta(modelos[key], key, semTroca);

  // Ledger de trabalho = o que sobrou na arara depois de separar os pedidos prontos
  // para envio. Peça que já foi reservada para um pedido que sai hoje não aparece aqui.
  const ledger = {};
  for (const key of Object.keys(livre || {})) {
    ledger[key] = {};
    for (const cor of Object.keys(livre[key] || {})) ledger[key][cor] = (livre[key][cor] || []).map(v => v || 0);
  }
  const disp = (key, cor, i) => (ledger[key] && ledger[key][cor] && ledger[key][cor][i]) || 0;
  const baixa = (key, cor, i, q) => {
    if (!ledger[key]) ledger[key] = {};
    if (!ledger[key][cor]) ledger[key][cor] = [];
    ledger[key][cor][i] = (ledger[key][cor][i] || 0) - q;
  };
  // Em modelo de tamanho único o estoque inteiro mora na posição 0 (mesma regra do
  // card de prontos) — reservar na posição errada deixaria a peça solta na conta.
  const idxEst = (key, tam) => (modelos[key] && modelos[key].tamanhoUnico) ? 0 : tam;

  // Mais parado primeiro: se dois pedidos disputam a mesma peça da arara,
  // quem está esperando há mais tempo leva.
  const fila = (pendentes || [])
    .map(p => ({ ...p, dias: diasDe(p.data) }))
    .sort((a, b) => b.dias - a.dias);

  // PASSO 1 — reserva. Pedido travado que já tem parte das peças separadas continua
  // dono delas: só espera o resto chegar. Oferecer essa peça para outro pedido faria
  // o antigo precisar da peça de novo depois — ele atrasaria ainda mais.
  // Depois desta volta o ledger é o SALDO DISPONÍVEL de verdade: o que não está
  // prometido nem para pedido que sai hoje, nem para pedido travado.
  for (const p of fila) {
    for (const r of (p.reqs || [])) {
      const i = idxEst(r.key, r.tam);
      const tem = Math.min(r.qtd, disp(r.key, r.cor, i));
      if (tem > 0) baixa(r.key, r.cor, i, tem);
    }
  }

  // PASSO 1b — teto do saldo. O passo 1 só enxerga pedido PAGO (é o filtro do card de
  // prontos). Pedido aguardando pagamento aparece na tabela PEDIDOS EM ABERTO e ficaria
  // de fora da reserva. Então, por cor/tamanho, o que pode ser oferecido nunca passa de
  // ESTOQUE − PEDIDOS EM ABERTO — independente do status do pagamento.
  const estBruto = bruto || livre || {};
  for (const key of Object.keys(ledger)) {
    if (!podeTrocar(key)) continue;
    const aberto = (modelos[key] && modelos[key].aberto) || {};
    for (const cor of Object.keys(ledger[key])) {
      const ab = aberto[cor] || [];
      ledger[key][cor] = ledger[key][cor].map((v, i) => {
        const teto = ((estBruto[key] && estBruto[key][cor] && estBruto[key][cor][i]) || 0) - (ab[i] || 0);
        return Math.min(v, teto);
      });
    }
  }

  const liberaveis = [];
  let parciais = 0;         // a troca resolve parte das faltas, mas o pedido continua travado
  let travadosSemTroca = 0; // sairiam na troca, só que uma das peças não aceita remarcar

  // Mede um pedido contra um saldo, SEM gravar nada. Quem grava é o chamador.
  const avaliar = (p, ler) => {
    const faltas = p.faltas || [];
    if (!faltas.length) return null;

    const planos = [];
    const hold   = []; // reserva provisória do próprio pedido
    const usado  = (key, cor, i) => hold.reduce((s, h) => s + (h.key === key && h.cor === cor && h.i === i ? h.qtd : 0), 0);
    let cobriuTudo = true, cobriuAlguma = false, barradoPorModelo = false;

    for (const f of faltas) {
      if (!podeTrocar(f.key)) { cobriuTudo = false; barradoPorModelo = true; continue; }
      const nSz = tamsDe(f.key).length;
      const trocas = [];
      let resta = f.falta;
      for (const viz of [f.tam - 1, f.tam + 1]) {
        if (resta <= 0) break;
        if (viz < 0 || viz >= nSz) continue;
        const sobra = ler(f.key, f.cor, viz) - usado(f.key, f.cor, viz);
        if (sobra <= 0) continue;
        const q = Math.min(resta, sobra);
        hold.push({ key: f.key, cor: f.cor, i: viz, qtd: q });
        trocas.push({ de: viz, para: f.tam, qtd: q });
        resta -= q;
      }
      if (trocas.length) cobriuAlguma = true;
      if (resta > 0) cobriuTudo = false;
      else planos.push({ ...f, trocas });
    }
    return { planos, hold, cobriuTudo, cobriuAlguma, barradoPorModelo };
  };

  // PASSO 2 — o saldo é oferecido a TODOS os pedidos. Cada um é medido contra o saldo
  // INTEIRO, sem reservar nada: assim um pedido não some da lista só porque outro
  // também serviria para a mesma peça. Quem escolhe qual atender é a dona.
  for (const p of fila) {
    const r = avaliar(p, disp);
    if (!r) continue;
    if (!r.cobriuTudo) {
      if (r.barradoPorModelo && r.cobriuAlguma) travadosSemTroca++;
      else if (r.cobriuAlguma) parciais++;
      continue;
    }
    liberaveis.push({ ...p, planos: r.planos });
  }

  // PASSO 3 — quais dão para fazer AO MESMO TEMPO. Do mais parado para o mais novo,
  // agora dando baixa de verdade. Quem não couber CONTINUA na lista, marcado como
  // disputa: a peça é a mesma, então sai um OU outro — a lista mostra a escolha.
  const chave   = (k, c, i) => k + '|' + c + '|' + i;
  const tomador = {}; // peça → pedidos que já a levaram nesta simulação
  for (const p of liberaveis) {
    const r = avaliar(p, disp);
    if (r && r.cobriuTudo) {
      r.hold.forEach(h => {
        ledger[h.key][h.cor][h.i] -= h.qtd;
        const c = chave(h.key, h.cor, h.i);
        (tomador[c] = tomador[c] || []).push(p.numero);
      });
      p.simultaneo = true;
      p.planos = r.planos; // o que realmente sobrou para ele
    } else {
      p.simultaneo = false;
      const donos = new Set();
      p.planos.forEach(pl => pl.trocas.forEach(t =>
        (tomador[chave(pl.key, pl.cor, t.de)] || []).forEach(n => donos.add(n))));
      p.disputaCom = Array.from(donos);
    }
  }

  const simultaneos = liberaveis.filter(p => p.simultaneo).length;
  return { liberaveis, parciais, travadosSemTroca, simultaneos };
}

// Aplica no estoque a troca de etiqueta que já foi feita na peça física: a peça sai do
// tamanho antigo e entra no novo. É só isso que falta para o pedido virar enviável —
// depois disso ele aparece sozinho em PRONTOS PARA ENVIO, porque o tamanho que faltava
// passa a existir na arara.
let _ultimaTroca = null; // { numero, pecas, quando } — feedback na própria tela

// Move peças de um tamanho para o outro no estoque de um modelo/cor. É TRANSFERÊNCIA:
// o total de peças do modelo não muda, só muda de gaveta. Devolve quantas moveu — pode ser
// menos do que o pedido se a peça saiu da arara nesse meio-tempo, e NUNCA cria peça.
// Fonte única dos dois botões de troca (pedido parado no dashboard e economia de produção).
async function transferirTamanhoEstoque(key, cor, de, para, qtd) {
  const def = MODELOS[key];
  if (!def) return 0;
  const nSz   = (def.tamanhos || ['PP','P','M','G','GG']).length;
  if (de < 0 || de >= nSz || para < 0 || para >= nSz) return 0;
  let mover = 0;
  const r = await gravarModeloNaNuvem(key, saved => {
    if (!saved.est) saved.est = {};
    const arr = (saved.est[cor] || []).map(v => v || 0);
    while (arr.length < nSz) arr.push(0);
    const tem = arr[de] || 0;
    mover = Math.min(tem, qtd);
    if (mover <= 0) return false;
    arr[de]   = tem - mover;
    arr[para] = (arr[para] || 0) + mover;
    saved.est[cor] = arr;
    saved.est_at = new Date().toISOString();
  });
  return r ? mover : 0;
}

async function aplicarTrocaEtiqueta(i, btn) {
  const p = (window._trocasEtiqueta || [])[i];
  if (!p) return;

  const rotulo = (key, idx) => (MODELOS[key] && MODELOS[key].tamanhoUnico) ? 'Único'
    : (((MODELOS[key] && MODELOS[key].tamanhos) || ['PP','P','M','G','GG'])[idx] || '?');
  const resumo = p.planos.flatMap(pl => pl.trocas.map(tr =>
    `• ${(MODELOS[pl.key] && MODELOS[pl.key].nome) || pl.key} ${pl.cor}: ${rotulo(pl.key, tr.de)} → ${rotulo(pl.key, tr.para)}${tr.qtd > 1 ? ' ×' + tr.qtd : ''}`)).join('\n');

  if (!confirm(`Confirma que a etiqueta JÁ foi trocada nestas peças?\n\n${resumo}\n\n`
    + `O estoque passa do tamanho antigo para o novo e o pedido ${p.numero} entra na fila de prontos para envio.`)) return;

  if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; btn.innerHTML = '<i class="ti ti-loader-2"></i>'; }

  const feitas = [], faltaram = [];
  for (const pl of p.planos) {
    const def = MODELOS[pl.key];
    if (!def) continue;
    for (const tr of pl.trocas) {
      // A peça pode ter sido usada entre a tela e o clique (outro pedido, uma baixa).
      const mover = await transferirTamanhoEstoque(pl.key, pl.cor, tr.de, tr.para, tr.qtd);
      if (mover > 0) feitas.push(`${def.nome} ${pl.cor} ${rotulo(pl.key, tr.de)}→${rotulo(pl.key, tr.para)}${mover > 1 ? ' ×' + mover : ''}`);
      if (mover < tr.qtd) faltaram.push(`${def.nome} ${pl.cor} ${rotulo(pl.key, tr.de)}${mover > 0 ? ` (faltou ${tr.qtd - mover})` : ''}`);
    }
  }

  if (feitas.length) _ultimaTroca = { numero: p.numero, pecas: feitas, quando: new Date().toISOString() };
  if (faltaram.length) {
    alert('Estas peças não estavam mais no estoque do tamanho antigo e NÃO foram trocadas:\n\n'
      + faltaram.map(f => '• ' + f).join('\n')
      + '\n\nConfira a arara e o estoque do modelo.');
  }

  if (modeloAtual === '__dashboard__') renderDashboard();
  else if (MODELOS[modeloAtual]) renderModelo(modeloAtual);
}

function renderTrocaEtiqueta() {
  const el    = document.getElementById('dash-troca');
  const totEl = document.getElementById('dash-troca-total');
  const card  = document.getElementById('card-troca-etiqueta');
  if (!el) return;

  const sizeLabel = (key, i) => ((MODELOS[key] && MODELOS[key].tamanhos) || ['PP','P','M','G','GG'])[i] || '—';

  const { liberaveis, parciais, travadosSemTroca, simultaneos } = planejarTrocaEtiqueta(
    window._pedidosPendentes || [], window._estoqueLivre || {}, MODELOS, SEM_TROCA_ETIQUETA,
    diasDesde, window._estoqueBruto || {});

  // Guarda a lista para o botão "já troquei" saber o que aplicar
  window._trocasEtiqueta = liberaveis;

  const escT = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const avisoTroca = _ultimaTroca ? `
    <div style="background:rgba(22,163,74,.10);border-left:3px solid #16a34a;border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:11px;line-height:1.6">
      <b style="color:#16a34a"><i class="ti ti-check"></i> TROCA APLICADA NO ESTOQUE</b> — pedido
      ${escT(_ultimaTroca.numero)}: ${_ultimaTroca.pecas.map(escT).join(' · ')}.
      Ele já deve aparecer em <b>PRONTOS PARA ENVIO</b>.
    </div>` : '';

  if (card) card.style.display = (liberaveis.length || _ultimaTroca) ? '' : 'none';
  if (liberaveis.length === 0) {
    el.innerHTML = avisoTroca;
    if (totEl) totEl.textContent = '';
    return;
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const totPecas = liberaveis.filter(p => p.simultaneo)
    .reduce((s, p) => s + p.planos.reduce((t, pl) => t + pl.trocas.reduce((u, tr) => u + tr.qtd, 0), 0), 0);
  const atrasados = liberaveis.filter(p => p.dias >= PARADO_ATENCAO).length;
  const emDisputa = liberaveis.length - simultaneos;

  if (totEl) totEl.textContent = `${liberaveis.length} pedido${liberaveis.length > 1 ? 's' : ''} · ${totPecas} etiqueta${totPecas === 1 ? '' : 's'}`
    + (emDisputa ? ` · ${emDisputa} em disputa` : '');

  el.innerHTML = `
    ${avisoTroca}
    <div style="font-size:11px;color:var(--text-sec);margin-bottom:8px">
      Pedidos parados que <b>saem hoje</b> — a peça que falta tem o tamanho vizinho na arara e a
      diferença de um tamanho pro outro se resolve trocando a etiqueta. Só aparece quando a troca
      resolve o pedido inteiro, e só usa <b>saldo disponível</b> — nunca passa de
      <b>estoque − pedidos em aberto</b> daquela cor e tamanho, então não tira peça de
      pedido nenhum, pago ou aguardando pagamento.
      ${atrasados ? `<b style="color:#0d9488">${atrasados} ${atrasados > 1 ? 'estão parados' : 'está parado'} há ${PARADO_ATENCAO} dias ou mais.</b>` : ''}
      <span style="color:var(--text-ter)">Macaquinho Amplo fica de fora (etiqueta não pode ser trocada).</span>
    </div>
    ${emDisputa ? `
      <div style="background:rgba(217,119,6,.10);border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:11px;line-height:1.6">
        <b style="color:#b45309"><i class="ti ti-arrows-split"></i> ${emDisputa} pedido(s) marcados como DISPUTA</b> —
        a lista mostra <b>todos</b> os pedidos que essa peça atenderia, não só o mais antigo. Quando dois
        aparecem disputando a mesma peça, só <b>um</b> pode levar: escolha qual e o outro volta a esperar produção.
        ${simultaneos ? `Os ${simultaneos} sem marca de disputa podem sair <b>todos juntos</b>.` : ''}
      </div>` : ''}
    ${(parciais || travadosSemTroca) ? `
      <div style="font-size:11px;color:var(--text-ter);margin-bottom:8px">
        ${parciais ? `${parciais} pedido(s) a troca resolveria só em parte — continuam esperando produção.` : ''}
        ${travadosSemTroca ? `${travadosSemTroca} pedido(s) sairiam na troca, mas travam numa peça que não aceita remarcar.` : ''}
      </div>` : ''}
    <table style="table-layout:fixed;width:100%">
      <colgroup><col style="width:14%"><col style="width:15%"><col style="width:9%"><col style="width:47%"><col style="width:15%"></colgroup>
      <thead><tr>
        <th style="text-align:left">Pedido</th>
        <th style="text-align:left">Cliente</th>
        <th style="text-align:center">Parado</th>
        <th style="text-align:left">Troca a fazer</th>
        <th style="text-align:center">Já troquei</th>
      </tr></thead>
      <tbody>
        ${liberaveis.map((p, idx) => {
          const critico = p.dias >= PARADO_CRITICO;
          const linhas = p.planos.map(pl => {
            const nome = (MODELOS[pl.key] && MODELOS[pl.key].nome) || pl.key;
            const trs = pl.trocas.map(tr =>
              `<span style="white-space:nowrap"><b>${esc(sizeLabel(pl.key, tr.de))}</b> <i class="ti ti-arrow-right" style="font-size:11px;vertical-align:-1px;color:#0d9488"></i> <b style="color:#0d9488">${esc(sizeLabel(pl.key, tr.para))}</b>${tr.qtd > 1 ? ` ×${tr.qtd}` : ''}</span>`
            ).join(' · ');
            return `<div style="padding:2px 0">${esc(nome)} <span style="color:var(--text-sec)">${esc(pl.cor)}</span> — ${trs}</div>`;
          }).join('');
          // Disputa: a peça que atende este pedido também atende outro. Sai um OU outro.
          const badgeDisputa = p.simultaneo ? '' :
            ` <span style="font-size:9px;background:rgba(217,119,6,.15);color:#b45309;border-radius:3px;padding:1px 5px;font-weight:700;white-space:nowrap" title="${esc((p.disputaCom || []).join(', '))}">DISPUTA${(p.disputaCom || []).length ? ' C/ ' + esc(p.disputaCom.slice(0, 2).join(', ')) : ''}</span>`;
          return `<tr${p.simultaneo ? '' : ' style="background:rgba(217,119,6,.04)"'}>
            <td style="font-weight:600">${p.url
              ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" style="color:#0d9488;text-decoration:none">${esc(p.numero)} <i class="ti ti-external-link" style="font-size:11px;vertical-align:-1px"></i></a>`
              : esc(p.numero)}${p.parcial ? ' <span style="font-size:9px;background:rgba(124,58,237,.12);color:#7C3AED;border-radius:3px;padding:1px 5px">PARCIAL</span>' : ''}${badgeDisputa}</td>
            <td style="font-size:11px">${esc(p.cliente || 'Cliente')}</td>
            <td style="text-align:center;font-weight:700;white-space:nowrap;color:${critico ? '#dc2626' : p.dias >= PARADO_ATENCAO ? '#d97706' : 'var(--text-sec)'}">${p.dias} ${p.dias === 1 ? 'dia' : 'dias'}</td>
            <td style="font-size:11px;line-height:1.7;text-align:left">${linhas}</td>
            <td style="text-align:center">
              <button class="btn-primary" style="font-size:10px;padding:5px 9px;background:#0d9488;border-color:#0d9488;white-space:nowrap"
                onclick="aplicarTrocaEtiqueta(${idx}, this)"
                title="Só depois de trocar a etiqueta na peça: move a peça do tamanho antigo para o novo no estoque e libera o pedido">
                <i class="ti ti-tag"></i> troquei
              </button>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// ─── CARD: PEDIDOS PRONTOS PARA ENVIO ────────────────────────────────────────
// Lista os pedidos da Shopify cujos itens TODOS têm estoque disponível.
// Aloca o estoque do pedido mais antigo para o mais recente, então a lista
// reflete o que pode realmente ser enviado em sequência (sem disputar a mesma peça).
// Expande um item do pedido em requisitos de estoque (conjuntos → peças individuais).
// FONTE ÚNICA: usada pelo card de prontos para envio E pela baixa automática de estoque.
// Se as duas contas divergirem, um pedido pode dar baixa numa cor e procurar estoque em
// outra — e ficar travado para sempre.
// Branca → Branco (cor própria, NÃO off white). As demais diferenças de caixa/acento são
// resolvidas por corCanonica — senão "CINZA" do pedido não acha o estoque de "Cinza".
const COR_ALIASES_DIST = { 'Branca': 'Branco' };

// Tamanho fora da grade do modelo (ex.: G1 num modelo PP..GG) cai no MAIOR tamanho da grade —
// a MESMA regra que a leitura dos pedidos já aplica ao somar "em aberto" (ver carregarPedidosShopify).
// Sem isto o pedido pede um índice que não existe na grade: estoque e produção são lidos numa
// posição vazia, então ele nunca acha peça, nunca acha leva ("NÃO ESTÁ NA PRODUÇÃO") e trava para
// sempre — e o tamanho ainda sai como "—" na tela. Caso real: #8520, todo G1, parado desde
// 13/07/2026 com o Carneirinho Off White já em produção no GG.
function tamNaGrade(key, tam) {
  const def = MODELOS[key];
  if (!def) return tam;
  return Math.min(tam, tamanhosDe(def).length - 1);
}

function requisitosDoItem(item) {
  const { modelKey, cor, tam, qtd } = item;
  if (CONJUNTO_PECAS[modelKey]) {
    // cada peça do conjunto tem a SUA grade — quem manda no corte é a peça, não o conjunto
    return pecasDoConjunto(modelKey, cor).map(p => ({ key: p.key, cor: p.cor, tam: tamNaGrade(p.key, tam), qtd }));
  }
  if (MODELOS[modelKey]) {
    return [{ key: modelKey, cor: corCanonica(MODELOS[modelKey], COR_ALIASES_DIST[cor] || cor), tam: tamNaGrade(modelKey, tam), qtd }];
  }
  return [];
}

// ─── ABA CORTE ───────────────────────────────────────────────────────────────
// A tela do cortador: as levas que estão com tecido sendo comprado ou já em corte,
// cada uma com a ficha para ele mesmo abrir e salvar. Antes disso a ficha só saía com
// o modelo aberto na tela da dona, e ela mandava uma a uma no WhatsApp.

// Enquanto o tecido está sendo comprado não há ficha por modelo para o cortador: ele vê
// UM total consolidado, agrupado por tecido e cor, como a Ficha de Compra do painel.
// Sem valores — a do painel tem preço do metro, subtotal e total gasto, que é conversa
// com fornecedor, não com quem corta.
//
// A regra de quantidade é a mesma da Ficha de Compra: leva com quantidade digitada usa o
// que está lá; leva 1 sem nada digitado cai no fallback Pedidos − Estoque − 2ª leva.
function comprandoTecidoConsolidado() {
  const grupos = {};   // chaveTecido → { label, cores: { cor: { pecas, metros, modelos:Set } } }
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue;
    const saved = loadLocal('vc:' + key) || {};
    const l1 = saved.status  === 'Comprando tecido';
    const l2 = saved.status2 === 'Comprando tecido';
    const l3 = saved.status3 === 'Comprando tecido';
    if (!l1 && !l2 && !l3) continue;
    const consumo = saved.consumo || def.consumo || 0;
    const tecido  = (saved.tecido || def.tecido || 'Não especificado').trim();
    const chave   = normalizarTecido(tecido);
    const tu      = !!def.tamanhoUnico;
    if (!grupos[chave]) grupos[chave] = { label: labelTecido(tecido), cores: {} };
    coresDoModelo(def, saved).forEach(cor => {
      let pecas = 0;
      if (l1) {
        const pv = saved.prod && saved.prod[cor];
        if (pv) pecas += pv.reduce((a, b) => a + (b || 0), 0);
        else {
          const ab = def.aberto[cor] || [0,0,0,0,0];
          const ev = (saved.est && saved.est[cor]) || [0,0,0,0,0];
          const p2 = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [];
          pecas += calcFaltaLeva(ab, ev, p2, tu);
        }
      }
      if (l2) {
        const pv2 = saved.prod2 && saved.prod2[cor];
        if (pv2) pecas += pv2.reduce((a, b) => a + (b || 0), 0);
      }
      if (l3) {
        const pv3 = saved.prod3 && saved.prod3[cor];
        if (pv3) pecas += pv3.reduce((a, b) => a + (b || 0), 0);
      }
      if (pecas === 0) return;
      const c = grupos[chave].cores[cor] || (grupos[chave].cores[cor] = { pecas: 0, metros: 0, modelos: new Set() });
      c.pecas  += pecas;
      c.metros += pecas * consumo;
      c.modelos.add(saved.nome || def.nome);
    });
  }
  const lista = Object.values(grupos)
    .map(g => ({
      tecido: g.label,
      cores: Object.entries(g.cores).map(([cor, c]) => ({ cor, ...c, modelos: [...c.modelos] }))
                                     .sort((a, b) => b.pecas - a.pecas),
    }))
    .filter(g => g.cores.length);
  lista.forEach(g => {
    g.pecas  = g.cores.reduce((s, c) => s + c.pecas, 0);
    g.metros = g.cores.reduce((s, c) => s + c.metros, 0);
  });
  lista.sort((a, b) => b.metros - a.metros);
  return lista;
}

function gerarFichaCorteTotal() {
  const grupos = comprandoTecidoConsolidado();
  if (!grupos.length) { alert('Nenhum modelo com tecido sendo comprado no momento.'); return; }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const hoje = new Date().toLocaleDateString('pt-BR');
  const nMetros = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const totalPecas  = grupos.reduce((s, g) => s + g.pecas, 0);
  const totalMetros = grupos.reduce((s, g) => s + g.metros, 0);

  const secoes = grupos.map(g => `
    <div class="sec">
      <div class="sec-hd">
        <span>${esc(g.tecido)}</span>
        <span class="sec-tot">${g.pecas} peças · ${nMetros(g.metros)}m</span>
      </div>
      <table>
        <thead><tr><th style="text-align:left">Cor</th><th style="text-align:left">Modelos</th><th>Peças</th><th>Metros</th></tr></thead>
        <tbody>
          ${g.cores.map(c => `
            <tr>
              <td style="font-weight:700">${esc(c.cor)}</td>
              <td style="font-size:11px;color:#333">${esc(c.modelos.join(' · '))}</td>
              <td style="text-align:center;font-weight:700">${c.pecas}</td>
              <td style="text-align:right;font-weight:700">${nMetros(c.metros)}m</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`).join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><title>Corte — Total (${esc(hoje)})</title>
<style>
  /* Pouca tinta, mesma regra da ficha técnica (ver gerarFicha): nenhum fundo cheio nem
     cor forte — o cortador imprime na impressora dele. Só traço preto e caixa alta. */
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Arial,sans-serif;color:#000;background:#fff;font-size:13px}
  .header{padding:18px 32px 14px;border-bottom:3px solid #000;display:flex;justify-content:space-between;align-items:flex-end}
  .brand{font-size:8px;font-weight:700;letter-spacing:.18em;color:#555;margin-bottom:6px;text-transform:uppercase}
  .titulo{font-size:26px;font-weight:900;letter-spacing:.06em;line-height:1;color:#000}
  .header-meta{text-align:right;font-size:11px;color:#555;line-height:1.9}
  .header-meta strong{color:#000;font-weight:800}
  .resumo{border-bottom:1px solid #000;padding:14px 32px;display:flex;gap:40px;flex-wrap:wrap}
  .rl{font-size:8px;font-weight:800;letter-spacing:.1em;color:#666;text-transform:uppercase;margin-bottom:2px}
  .rv{font-size:15px;font-weight:900;color:#000}
  .body{padding:20px 32px}
  .sec{margin-bottom:22px;break-inside:avoid}
  .sec-hd{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #000;padding-bottom:5px;margin-bottom:8px}
  .sec-hd span:first-child{font-size:15px;font-weight:900;letter-spacing:.04em;text-transform:uppercase}
  .sec-tot{font-size:12px;font-weight:700;color:#000}
  table{width:100%;border-collapse:collapse}
  th{font-size:8px;font-weight:800;letter-spacing:.1em;color:#000;text-transform:uppercase;padding:6px 10px;border-bottom:1px solid #000;text-align:center}
  td{padding:8px 10px;border-bottom:1px solid #bbb}
  .footer{color:#666;font-size:8px;padding:8px 32px;border-top:1px solid #999;display:flex;justify-content:space-between;letter-spacing:.06em}
  .footer span{color:#000;font-weight:700}
  @media print{.no-print{display:none}}
</style></head><body>
  <div class="header">
    <div><div class="brand">Vista Conecte</div><div class="titulo">CORTE — TOTAL</div></div>
    <div class="header-meta">Data <strong>${esc(hoje)}</strong><br>Tecido sendo comprado</div>
  </div>
  <div class="resumo">
    <div><div class="rl">Total de peças</div><div class="rv">${totalPecas}</div></div>
    <div><div class="rl">Total de metros</div><div class="rv">${nMetros(totalMetros)}m</div></div>
    <div><div class="rl">Tecidos</div><div class="rv">${grupos.length}</div></div>
  </div>
  <div class="body">${secoes}</div>
  <div class="footer"><span>VISTA CONECTE · CORTE</span><span>${esc(hoje)}</span></div>
  <script>window.onload = () => window.print();<\/script>
</body></html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

// ─── MANDAR O TECIDO COMPRADO PARA O CORTE (todas as levas de uma vez) ───────
// O tecido chega junto, então a mudança de etapa também é junta — mas o único jeito de
// trocar o status era abrir modelo por modelo e mexer no dropdown: com dez modelos em
// compra, dez telas para dizer a mesma coisa. Estas duas funções fazem o mesmo
// "Comprando tecido → Em corte" de uma vez só.
//
// ⚠️ Congelar a quantidade FAZ PARTE da transferência. A leva 1 sem nada digitado vive de
// fallback (Pedidos − Estoque − 2ª leva): o número aparece na Ficha de Compra, mas não está
// salvo em `prod`. E as fichas de oficina (renderCorte/cstLevasDe) só desenham leva COM
// `prod` salvo — sem gravar, a leva trocaria de status e sumiria das DUAS telas (saiu do
// tecido em compra, não virou ficha). Então o que foi comprado vira o pedido de corte.
function levasEmCompraParaCorte() {
  const out = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue; // conjunto não é peça de oficina
    if (def.revenda) continue; // sapato de revenda não é peça de oficina
    const saved = loadLocal('vc:' + key) || {};
    const SZ    = tamanhosDe(def);
    const tu    = !!def.tamanhoUnico;
    const cores = coresDoModelo(def, saved);
    [{ n: 1, status: saved.status,  prod: saved.prod  },
     { n: 2, status: saved.status2, prod: saved.prod2 },
     { n: 3, status: saved.status3, prod: saved.prod3 }].forEach(l => {
      if (l.status !== 'Comprando tecido') return;
      const prod = {};
      let total = 0;
      cores.forEach(cor => {
        const pv = l.prod && l.prod[cor];
        // Fallback é só da leva 1: a 2ª leva vale o que a dona digitou, e nada mais —
        // mesma regra da Ficha de Compra e do card COMPRANDO TECIDO do painel.
        const arr = pv
          ? Array.from({ length: SZ.length }, (_, i) => pv[i] || 0)
          : (l.n === 1
              ? necessidadeLeva(def.aberto[cor] || [0,0,0,0,0],
                                (saved.est   && saved.est[cor])   || [0,0,0,0,0],
                                prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [], tu, SZ.length)
              : null);
        if (!arr) return;
        const t = arr.reduce((a, b) => a + b, 0);
        if (t === 0) return;
        prod[cor] = arr;
        total += t;
      });
      // Leva sem peça nenhuma fica onde está: virar "Em corte" com zero peças só a faria
      // sumir das listas (ficha exige total > 0) sem nada ter acontecido de verdade.
      if (total === 0) return;
      out.push({ key, nome: saved.nome || def.nome, leva: l.n, prod, total, congelar: !l.prod });
    });
  }
  return out;
}

// Botão "Mandar tudo para o corte" — aba CORTE (card do tecido em compra) e card
// COMPRANDO TECIDO do painel. Grava modelo a modelo (cada um é uma linha do Supabase) e só
// redesenha no fim, para não refazer a tela inteira a cada leva.
async function mandarTudoParaCorte() {
  if (ehPerfilOficina()) return; // quem confirma etapa é a dona; oficina só lê
  const levas = levasEmCompraParaCorte();
  if (!levas.length) { alert('Nenhuma leva com tecido em compra para mandar ao corte.'); return; }
  const totalPecas = levas.reduce((s, l) => s + l.total, 0);
  const lista = levas.map(l => `• ${l.nome}${l.leva > 1 ? ` (${l.leva}ª leva)` : ''} — ${l.total} peças`).join('\n');
  if (!confirm(`Mandar ${levas.length} leva${levas.length > 1 ? 's' : ''} para o corte — ${totalPecas} peças?\n\n${lista}\n\nO status muda de "Comprando tecido" para "Em corte" e as fichas aparecem na aba CORTE.`)) return;

  const agora = new Date().toISOString();
  const porModelo = {};
  levas.forEach(l => { (porModelo[l.key] = porModelo[l.key] || []).push(l); });
  let erros = 0;
  for (const [key, ls] of Object.entries(porModelo)) {
    // Lê a nuvem e muda só a etapa (e a leva congelada): partir do local gravava a versão
    // velha do modelo inteiro por cima do que outro aparelho tinha feito.
    const ok = await gravarModeloNaNuvem(key, saved => {
      ls.forEach(l => {
        // Carimbo de entrada no corte: MESMA regra de confirmarStatus e salvarModelo — é o
        // `ref` que separa uma rodada da outra no faturamento do corte e da costura.
        if (l.leva === 3) {
          saved.status3 = 'Em corte'; saved.status3_at = agora;
          if (l.congelar) saved.prod3 = { ...(saved.prod3 || {}), ...l.prod };
        } else if (l.leva === 2) {
          saved.status2 = 'Em corte'; saved.status2_at = agora;
          if (l.congelar) saved.prod2 = { ...(saved.prod2 || {}), ...l.prod };
        } else {
          saved.status = 'Em corte'; saved.status_at = agora;
          if (l.congelar) saved.prod = { ...(saved.prod || {}), ...l.prod };
        }
        if (modeloAtual === key) {
          const sel = document.getElementById(l.leva === 3 ? 'prod3-status' : l.leva === 2 ? 'prod2-status' : 'prod-status');
          if (sel) sel.value = 'Em corte';
        }
      });
    }, { silencioso: true }).catch(() => null);
    if (!ok) erros++;
  }
  buildSidebar();
  verificarAvisosStatus();
  // Mesma sincronização de confirmarStatus: leva entrando no corte abre o valor da rodada.
  await crtFatSincronizar().catch(() => {});
  await cstFatSincronizar().catch(() => {});
  if (modeloAtual === '__corte__')        renderCorte();
  else if (modeloAtual === '__costura__') renderCostura();
  else if (modeloAtual === '__dashboard__') renderDashboard();
  if (erros) alert(`${erros} modelo(s) NÃO foram gravados: a nuvem não respondeu. Nada mudou neles, confira a lista e tente de novo em instantes.`);
}

// ─── APROVEITAMENTO DO CORTE ──────────────────────────────────────────────────
// Quando o cortador corta além da ficha porque ela pediu para usar o tecido que sobrou, a
// peça a mais é de propósito e vira estoque (Bárbara, 05/10/2026: o card PRODUÇÃO ACIMA DO
// NECESSÁRIO acusava 13 peças assim). A rotina das fichas de corte grava, junto com a
// passagem para "Em costura", `aprov` (leva 1) / `aprov2` (2ª leva) =
// { at, cores: { Cor: [peças a mais por tamanho] } }. Só vale para a MESMA leva: `at` igual
// ou depois do status_at e a leva ainda em corte/costura. Leva nova tem status_at mais novo
// e ignora o aproveitamento velho sem ninguém precisar apagar nada.
function aproveitamentoDaLeva(saved, leva) {
  const sf = leva > 1 ? String(leva) : ''; // 3ª leva desde 07/12/2026
  const ap = saved['aprov' + sf];
  const st = saved['status' + sf];
  const at = saved['status' + sf + '_at'];
  if (!ap || !ap.cores || !ap.at || !at) return null;
  if (!['Em corte', 'Em costura'].includes(st)) return null;
  if (Date.parse(ap.at) < Date.parse(at) - 1000) return null;
  return ap.cores;
}

// ─── TIRAR DA COMPRA O QUE NÃO TEM PEDIDO ────────────────────────────────────
// Leva em "Comprando tecido" ainda é grade no papel: se o pedido saiu, foi cancelado ou o
// estoque cobriu, a peça não precisa nascer (Bárbara, 15/09/2026: "o que está em comprando
// tecido, se não tem pedido não precisamos produzir"). Corte e costura ficam como estão,
// o tecido já foi cortado. Sobra por tamanho = (leva 1 + leva 2 em etapa) − max(0, pedidos
// − estoque); sai primeiro da leva 2 em compra, depois da leva 1 em compra, nunca mais do
// que cada uma tem. Devolve null quando não há o que tirar.
// 3ª leva (07/12/2026): entra na soma e é a primeira de onde a sobra sai (3, 2, 1).
function sobrasNaCompra(saved, def) {
  const ETAPAS = ['Comprando tecido', 'Em corte', 'Em costura'];
  const l1ok = ETAPAS.includes(saved.status), l2ok = ETAPAS.includes(saved.status2), l3ok = ETAPAS.includes(saved.status3);
  const c1 = saved.status === 'Comprando tecido', c2 = saved.status2 === 'Comprando tecido', c3 = saved.status3 === 'Comprando tecido';
  if (!c1 && !c2 && !c3) return null;
  const tu  = !!def.tamanhoUnico;
  const n   = def.tamanhos?.length || 5;
  const nrm = o => ((o || []).map(v => v || 0)).concat(new Array(n).fill(0)).slice(0, n);
  const som = a => a.reduce((x, y) => x + y, 0);
  const tira1 = {}, tira2 = {}, tira3 = {};
  let total = 0;
  coresDoModelo(def, saved).forEach(cor => {
    const ab = nrm(def.aberto && def.aberto[cor]), ev = nrm(saved.est && saved.est[cor]);
    const p1 = nrm(l1ok && saved.prod && saved.prod[cor]), p2 = nrm(l2ok && saved.prod2 && saved.prod2[cor]);
    const p3 = nrm(l3ok && saved.prod3 && saved.prod3[cor]);
    const t1 = new Array(n).fill(0), t2 = new Array(n).fill(0), t3 = new Array(n).fill(0);
    (tu ? [0] : ab.map((_, i) => i)).forEach(i => {
      const need = tu ? Math.max(0, som(ab) - ev[0]) : Math.max(0, ab[i] - ev[i]);
      const tem1 = tu ? som(p1) : p1[i], tem2 = tu ? som(p2) : p2[i], tem3 = tu ? som(p3) : p3[i];
      let s = Math.max(0, tem1 + tem2 + tem3 - need);
      if (c3) { t3[i] = Math.min(s, tem3); s -= t3[i]; }
      if (c2) { t2[i] = Math.min(s, tem2); s -= t2[i]; }
      if (c1) { t1[i] = Math.min(s, tem1); s -= t1[i]; }
    });
    if (som(t1)) { tira1[cor] = t1; total += som(t1); }
    if (som(t2)) { tira2[cor] = t2; total += som(t2); }
    if (som(t3)) { tira3[cor] = t3; total += som(t3); }
  });
  return total ? { tira1, tira2, tira3, total } : null;
}

// Botão do card PRODUÇÃO ACIMA DO NECESSÁRIO. Lê a nuvem modelo a modelo e reconta lá
// (outro aparelho pode ter mexido na grade desde que o card foi desenhado). Leva que
// fica vazia sai da compra: volta para "— Sem status —".
async function tirarSobraDaCompra() {
  if (ehPerfilOficina()) return; // quem decide o que produzir é a dona; oficina só lê
  // Pedidos parados neste aparelho (sessão vencida, aba velha) = conta feita em cima de
  // pedidos de horas atrás. Em 15/09/2026 o botão tirou 7 peças em vez de 27 por isso.
  if (!leituraDePedidosFresca()) {
    alert('Os pedidos não estão atualizando neste aparelho'
      + (_pedidosLidosEm ? ' (última leitura às ' + new Date(_pedidosLidosEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')' : '')
      + '. A conta sairia errada, então nada foi feito.\n\nRecarregue a página (e entre de novo, se pedir senha) e tente outra vez.');
    return;
  }
  const itens = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key] || ehPiloto(key)) continue; // piloto em compra não tem pedido e nunca sai por aqui
    const s = sobrasNaCompra(loadLocal('vc:' + key) || {}, def);
    if (s) itens.push({ key, nome: (loadLocal('vc:' + key) || {}).nome || def.nome, ...s });
  }
  if (!itens.length) { alert('Nenhuma peça sem pedido nas levas em compra.'); return; }
  const descr = (def, tira) => {
    const SZ = tamanhosDe(def);
    return Object.entries(tira).map(([cor, arr]) =>
      `${cor} ${arr.map((v, i) => v ? (def.tamanhoUnico ? `${v}` : `${SZ[i]} ${v}`) : '').filter(Boolean).join(', ')}`).join(' · ');
  };
  const lista = itens.map(it => {
    const def = MODELOS[it.key], p = [];
    if (Object.keys(it.tira1).length) p.push(`leva 1: ${descr(def, it.tira1)}`);
    if (Object.keys(it.tira2).length) p.push(`2ª leva: ${descr(def, it.tira2)}`);
    if (Object.keys(it.tira3 || {}).length) p.push(`3ª leva: ${descr(def, it.tira3)}`);
    return `• ${it.nome} — ${it.total} ${it.total === 1 ? 'peça' : 'peças'} (${p.join(' · ')})`;
  }).join('\n');
  const total = itens.reduce((s, it) => s + it.total, 0);
  if (!confirm(`Tirar ${total} ${total === 1 ? 'peça' : 'peças'} sem pedido das levas em compra?\n\n${lista}\n\n`
    + 'Só mexe em leva "Comprando tecido"; corte e costura ficam como estão. '
    + 'A leva que ficar vazia sai da compra (volta para "— Sem status —").')) return;

  let erros = 0;
  for (const it of itens) {
    const def = MODELOS[it.key];
    const ok = await gravarModeloNaNuvem(it.key, saved => {
      const s = sobrasNaCompra(saved, def); // reconta com a grade da nuvem
      if (!s) return false;
      const aplicar = (campo, tira) => {
        const grade = { ...(saved[campo] || {}) };
        for (const [cor, arr] of Object.entries(tira)) {
          grade[cor] = arr.map((v, i) => Math.max(0, ((grade[cor] && grade[cor][i]) || 0) - v));
        }
        saved[campo] = grade;
        return Object.values(grade).every(a => !(a || []).some(v => v > 0)); // ficou vazia?
      };
      if (Object.keys(s.tira1).length && aplicar('prod',  s.tira1)) { saved.status  = ''; saved.status_at  = null; }
      if (Object.keys(s.tira2).length && aplicar('prod2', s.tira2)) { saved.status2 = ''; saved.status2_at = null; }
      if (Object.keys(s.tira3).length && aplicar('prod3', s.tira3)) { saved.status3 = ''; saved.status3_at = null; }
      if (modeloAtual === it.key) {
        const s1 = document.getElementById('prod-status'),  s2 = document.getElementById('prod2-status');
        const s3 = document.getElementById('prod3-status');
        if (s1) s1.value = saved.status  || '';
        if (s2) s2.value = saved.status2 || '';
        if (s3) s3.value = saved.status3 || '';
      }
    }, { silencioso: true }).catch(() => null);
    if (!ok) erros++;
  }
  buildSidebar();
  verificarAvisosStatus();
  if (modeloAtual === '__dashboard__')   renderDashboard();
  else if (MODELOS[modeloAtual])         renderModelo(modeloAtual);
  if (erros) alert(`${erros} modelo(s) NÃO foram gravados: a nuvem não respondeu. Nada mudou neles, confira a lista e tente de novo em instantes.`);
}

// ─── MANDAR OS URGENTES PARA PRODUÇÃO (comprar tecido de todos de uma vez) ───
// O card URGENTE — A PRODUZIR mostra o que falta (Pedidos − Estoque − levas), mas colocar
// isso em produção era abrir modelo por modelo, recalcular a leva e trocar o dropdown. Como
// o tecido de todos é comprado numa ida só, a transferência também é uma só: cada modelo
// urgente ganha uma leva com o que falta e o status "Comprando tecido".
//
// Qual leva recebe: a primeira livre entre leva 1, 2ª e 3ª (a 3ª existe desde 07/12/2026).
// Modelo com AS TRÊS levas já em produção fica de fora e é listado no aviso — ali a dona
// decide o que fazer com a leva que já está rodando.
//
// A quantidade gravada é a necessidade da leva escolhida (Pedidos − Estoque − OUTRA leva),
// a mesma conta do botão "Recalcular" de dentro do modelo: o que a outra leva já cobre não
// entra de novo, então o tecido não é comprado duas vezes.
function urgentesParaProducao() {
  const EM_PRODUCAO = ['Comprando tecido', 'Em corte', 'Em costura'];
  const levas = [], bloqueados = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue; // conjunto não produz: as peças dele já contam sozinhas
    if (def.revenda) continue; // sapato de revenda é comprado pronto, não passa por tecido/corte/costura (Flat foi parar no corte em 30/09/2026)
    const saved = loadLocal('vc:' + key) || {};
    const SZ    = tamanhosDe(def);
    const tu    = !!def.tamanhoUnico;
    const cores = coresDoModelo(def, saved);
    const nrm   = o => ((o || []).map(v => v || 0)).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
    const nome  = saved.nome || def.nome;

    // Falta líquida do modelo — exatamente o número que o card URGENTE mostra
    let falta = 0;
    cores.forEach(cor => {
      falta += calcFaltaLiquido(nrm(def.aberto && def.aberto[cor]),
                                nrm(saved.est && saved.est[cor]),
                                prodTotalCor(saved, cor), tu);
    });
    if (falta === 0) continue;

    // Leva com etapa mas grade toda zerada não está produzindo nada: está livre. Em 22/10/2026
    // o Cropped Canelado e a Calça Bolso Frontal ficavam de fora com a 2ª leva "Em costura"
    // desde 07/10 e zero peças. Reaproveitar não cobra nada: o faturamento da costura e do
    // corte ignora leva sem peças (cstLevasDe).
    const temPecas = p => Object.values(p || {}).some(arr => (arr || []).some(v => v > 0));
    // 3ª leva desde 07/12/2026: duas compras na mesma semana deixavam a leva 1 em corte e a
    // 2ª em costura, e a compra nova não tinha onde entrar.
    const GRADE  = { 1: saved.prod,   2: saved.prod2,   3: saved.prod3 };
    const STATUS = { 1: saved.status, 2: saved.status2, 3: saved.status3 };
    const ocupada = k => EM_PRODUCAO.includes(STATUS[k]) && temPecas(GRADE[k]);
    // Ordem de escolha (a de antes da 3ª leva continua valendo, a 3ª é o último recurso):
    //   1. leva 1 ou 2 livre;
    //   2. as duas ocupadas, mas uma ainda comprando tecido: o tecido não foi cortado, então
    //      essa leva pode crescer (15/09/2026 — a dona clicava e só recebia o aviso de
    //      bloqueio, com Macacão, Macaquinho e Vestido FU Curto faltando 1 ou 2 peças cada);
    //   3. a 3ª leva, livre, ou somando se ela ainda compra tecido.
    // Só bloqueia quando as três já passaram para corte/costura.
    let n = [1, 2].find(k => !ocupada(k)) || 0;
    let soma = false;
    if (!n) {
      n = [2, 1].find(k => STATUS[k] === 'Comprando tecido') || 0;
      soma = !!n;
    }
    if (!n && !ocupada(3)) n = 3;
    else if (!n && STATUS[3] === 'Comprando tecido') { n = 3; soma = true; }
    if (!n) { bloqueados.push(nome); continue; }

    // Necessidade da leva que vai receber, descontando o que as outras levas já produzem
    // (e, quando é soma, o que esta própria leva já tem — só o que falta entra).
    const outras   = [1, 2, 3].filter(k => k !== n);
    const estaProd = GRADE[n];
    const prod = {}, add = {};
    let total = 0;
    cores.forEach(cor => {
      const outra = outras.map(k => nrm(GRADE[k] && GRADE[k][cor])).reduce((a, b) => a.map((v, i) => v + b[i]));
      const esta  = soma ? nrm(estaProd && estaProd[cor]) : nrm([]);
      const arr = necessidadeLeva(nrm(def.aberto && def.aberto[cor]),
                                  nrm(saved.est && saved.est[cor]),
                                  outra.map((v, i) => v + esta[i]), tu, SZ.length);
      const t = arr.reduce((a, b) => a + b, 0);
      if (t === 0) return;
      add[cor]  = arr;
      prod[cor] = soma ? esta.map((v, i) => v + arr[i]) : arr;
      total += t;
    });
    if (total === 0) continue; // nada a gravar: leva já cobre tudo
    levas.push({ key, nome, leva: n, prod, add, soma, total, falta });
  }
  levas.sort((a, b) => b.falta - a.falta);
  return { levas, bloqueados };
}

// Botão "Mandar tudo p/ produção" — card URGENTE — A PRODUZIR do painel. Grava modelo a
// modelo (cada um é uma linha do Supabase) e só redesenha no fim.
async function mandarUrgentesParaProducao() {
  if (ehPerfilOficina()) return; // quem manda produzir é a dona; oficina só lê
  // Pedidos parados neste aparelho (sessão vencida, aba velha) = conta feita em cima de
  // pedidos de horas atrás. Em 15/09/2026 o botão tirou 7 peças em vez de 27 por isso.
  if (!leituraDePedidosFresca()) {
    alert('Os pedidos não estão atualizando neste aparelho'
      + (_pedidosLidosEm ? ' (última leitura às ' + new Date(_pedidosLidosEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')' : '')
      + '. A conta sairia errada, então nada foi feito.\n\nRecarregue a página (e entre de novo, se pedir senha) e tente outra vez.');
    return;
  }
  const { levas, bloqueados } = urgentesParaProducao();
  const fora = bloqueados.length
    ? `\n\nFicam de fora (as três levas já estão em produção): ${bloqueados.join(', ')}.`
    : '';
  if (!levas.length) {
    alert(bloqueados.length
      ? 'Nenhum modelo urgente pode receber leva nova — as três levas já estão em produção em: '
        + bloqueados.join(', ') + '.'
      : 'Nenhuma peça urgente para mandar à produção.');
    return;
  }
  const totalPecas = levas.reduce((s, l) => s + l.total, 0);
  const lista = levas.map(l => `• ${l.nome}${l.soma ? ` (soma na ${l.leva}ª leva, que ainda compra tecido)` : l.leva > 1 ? ` (${l.leva}ª leva)` : ''} — ${l.total} peças`).join('\n');
  if (!confirm(`Mandar ${levas.length} modelo${levas.length > 1 ? 's' : ''} para produção — ${totalPecas} peças?\n\n${lista}\n\n`
    + 'As quantidades entram na leva e o status vira "Comprando tecido" — os modelos passam a aparecer '
    + 'no card COMPRANDO TECIDO e na Ficha de Compra.' + fora)) return;

  const agora = new Date().toISOString();
  let erros = 0;
  for (const l of levas) {
    // Lê a nuvem e muda só a leva e a etapa (ver gravarModeloNaNuvem)
    const ok = await gravarModeloNaNuvem(l.key, saved => {
      // Soma em cima do que a NUVEM tem na leva (não do que a tela tinha): outro aparelho
      // pode ter mexido na grade desde que o card foi desenhado.
      const campo = l.leva === 3 ? 'prod3' : l.leva === 2 ? 'prod2' : 'prod';
      const grade = { ...(saved[campo] || {}) };
      for (const cor of Object.keys(l.prod)) {
        grade[cor] = l.soma
          ? l.add[cor].map((v, i) => v + ((grade[cor] && grade[cor][i]) || 0))
          : l.prod[cor];
      }
      if (l.leva === 3) {
        saved.leva3      = true; // sem isso a 3ª leva nem aparece na tela do modelo
        saved.prod3      = grade;
        saved.prod3_at   = agora;
        saved.status3    = 'Comprando tecido';
        if (!l.soma) saved.status3_at = agora;
      } else if (l.leva === 2) {
        saved.leva2      = true; // sem isso a 2ª leva nem aparece na tela do modelo
        saved.prod2      = grade;
        saved.prod2_at   = agora;
        saved.status2    = 'Comprando tecido';
        if (!l.soma) saved.status2_at = agora; // somando, a leva continua da data em que começou
      } else {
        saved.prod      = grade;
        saved.prod_at   = agora;
        saved.status    = 'Comprando tecido';
        if (!l.soma) saved.status_at = agora;
      }
      if (modeloAtual === l.key) {
        const sel = document.getElementById(l.leva === 3 ? 'prod3-status' : l.leva === 2 ? 'prod2-status' : 'prod-status');
        if (sel) sel.value = 'Comprando tecido';
      }
    }, { silencioso: true }).catch(() => null);
    if (!ok) erros++;
  }
  buildSidebar();
  verificarAvisosStatus();
  if (modeloAtual === '__dashboard__')   renderDashboard();
  else if (MODELOS[modeloAtual])         renderModelo(modeloAtual);
  if (erros) alert(`${erros} modelo(s) NÃO foram gravados: a nuvem não respondeu. Nada mudou neles, confira a lista e tente de novo em instantes.`);
}

function abrirCorte(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (modeloAtual !== '__dashboard__' && MODELOS[modeloAtual] && (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; prod2Editado = false; prod3Editado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__corte__';
  location.hash = 'corte';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">CORTE</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-corte').classList.add('active');
  document.body.classList.remove('precos-mode');
  renderCorte();
  // O aviso de peça parada no corte mora nesta aba (15/08 estava no painel): quem abre
  // direto em #corte precisa vê-lo sem passar pelo painel. Oficina não confirma status.
  if (!ehPerfilOficina()) verificarAvisosStatus();
  crtArquivarConcluidas().catch(() => {}); // leva que saiu do corte vira histórico
  closeSidebar();
}

// ─── CARD DE AVISO (etapa que ainda não é minha) ─────────────────────────────
// Usado pelas DUAS abas de oficina: no corte, o tecido que está sendo comprado; na costura,
// o que está na mesa de corte e o tecido em compra. Fechado mostra título, total e a frase
// que explica o card — a frase fica dentro do <summary> de propósito: fechado, sem ela, o
// card é um número sem contexto. "Ver mais" ao lado da seta porque nem todo mundo entende
// que a setinha sozinha abre alguma coisa.
//
// Abrindo, sai UMA LINHA por item (nome + total), sem grade de tamanho: grade é ficha de
// trabalho, e isto aqui é aviso do que vem por aí.
function avisoLinhaHTML(nome, selo, total) {
  return `
    <div class="aviso-lin">
      <span class="aviso-nome">${nome}${selo}</span>
      <span class="aviso-item-tot">${total} ${total === 1 ? 'peça' : 'peças'}</span>
    </div>`;
}

function avisoCardHTML(icone, titulo, total, frase, linhas, extra, cor) {
  // Número puro é contagem de peças; texto já vem formatado. Vazio não desenha o selo —
  // o card do faturamento prefere dizer os valores na frase, e não repetir um número no topo.
  const tot = (typeof total === 'number') ? `${total} ${total === 1 ? 'peça' : 'peças'}` : (total || '');
  return `
    <details class="card aviso-card"${cor ? ` style="--aviso-cor:${cor}"` : ''}>
      <summary class="aviso-sum">
        <div class="aviso-sum-hd">
          <span class="aviso-tit"><i class="ti ${icone}"></i> ${titulo}</span>
          ${tot ? `<span class="aviso-tot">${tot}</span>` : ''}
          <span class="aviso-ver"><span class="aviso-ver-mais">ver mais</span><span class="aviso-ver-menos">ver menos</span></span>
          <i class="ti ti-chevron-down aviso-seta"></i>
        </div>
        <div class="aviso-txt">${frase}</div>
      </summary>
      <div class="aviso-lista">${linhas}</div>
      ${extra || ''}
    </details>`;
}

// Selo "NOVA · 09/12" na ficha que entrou no corte hoje ou ontem (09/12/2026). As novas vão para
// o fim da lista (a ordem é do mais parado para o menos) e o mesmo modelo aparece duas vezes: sem
// nada marcando, o Anselmo viu só o Macacão do topo e achou que o resto não tinha entrado.
function crtSeloNova(at, agora) {
  const t = at ? new Date(at).getTime() : NaN;
  if (isNaN(t)) return '';
  const dia = ms => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
  const ref = agora || Date.now();
  if (dia(t) !== dia(ref) && dia(t) !== dia(ref - 86400000)) return '';
  return ` <span class="crt-nova">NOVA · ${dia(t)}</span>`;
}

function renderCorte() {
  const el    = document.getElementById('corte-lista');
  const compraEl = document.getElementById('corte-compra');
  const totEl = document.getElementById('corte-total');
  if (!el) return;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  // Lista de moldes da MODELAGEM: busca uma vez (TTL de 5 min) e, quando chega, redesenha
  // esta aba sozinha — é o que faz o selo "MOLDE V3" aparecer na ficha sem ele tocar em nada.
  moldeCarregarLista();

  // Ficha por modelo é só de quem já está EM CORTE — é o que ele corta agora.
  let levas = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue; // conjunto não é peça de corte
    if (def.revenda) continue; // sapato de revenda é comprado pronto, não passa por tecido/corte/costura (Flat foi parar no corte em 30/09/2026)
    const saved = loadLocal('vc:' + key) || {};
    const SZ = tamanhosDe(def);
    [{ prod: saved.prod,  status: saved.status,  at: saved.status_at,  prazo: saved.prazo,  n: 1 },
     { prod: saved.prod2, status: saved.status2, at: saved.status2_at, prazo: saved.prazo2, n: 2 },
     { prod: saved.prod3, status: saved.status3, at: saved.status3_at, prazo: saved.prazo3, n: 3 }].forEach(l => {
      if (l.status !== 'Em corte' || !l.prod) return;
      const linhas = [];
      let total = 0;
      Object.entries(l.prod).forEach(([cor, vals]) => {
        const arr = Array.from({ length: SZ.length }, (_, i) => (vals || [])[i] || 0);
        const tot = arr.reduce((a, b) => a + b, 0);
        if (tot > 0) { linhas.push({ cor, arr, tot }); total += tot; }
      });
      if (total === 0) return;
      levas.push({
        key, nome: saved.nome || def.nome, leva: l.n, status: l.status, prazo: l.prazo || '',
        tecido: saved.tecido || def.tecido, SZ, linhas, total,
        at: l.at || '', // carimbo de entrada no corte = identidade desta rodada (ver crtRef)
        dias: l.at ? Math.floor((Date.now() - new Date(l.at).getTime()) / 86400000) : null,
      });
    });
  }

  // PILOTO NA FRENTE DE TUDO (29/08/2026, pedido dela). Piloto é peça de prova: é UMA peça,
  // sai em minutos e é ela que destrava a coleção inteira — atrás de uma leva de 300 peças
  // ficaria esperando dias por um corte de minutos.
  //
  // A tarja de prioridade (o 1º/2º em vermelho) continua sendo disputada só entre as levas
  // de PRODUÇÃO: o número quer dizer "corte esta antes daquela", e o piloto não está nessa
  // fila — está fora dela, por cima.
  //
  // DUAS fichas de produção ganham a tarja, no máximo: lista em que tudo é prioridade não
  // prioriza nada. São as duas de maior score ENTRE as que têm pedido esperando (ver "EM QUE
  // ORDEM CORTAR"); da terceira em diante volta a ser a fila normal, do mais parado para o
  // menos parado, sem número e sem tarja.
  const prio = crtPrioridade();
  levas.forEach(l => { l.p = crtPrioridadeDe(l.key, prio); l.piloto = ehPiloto(l.key); });
  const pilotos  = levas.filter(l => l.piloto).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
  const producao = levas.filter(l => !l.piloto);
  const prioritarias = producao.filter(l => l.p.pedidos > 0)
                               .sort((a, b) => b.p.score - a.p.score)
                               .slice(0, 2);
  const marcadas = new Set(prioritarias);
  // O número da tarja nasce AQUI, e não do índice do array: com o bloco de piloto no topo, o
  // índice faria a primeira prioridade de produção sair como "3º".
  prioritarias.forEach((l, i) => { l.prioritaria = true; l.ordem = i + 1; });
  levas = pilotos.concat(
    prioritarias,
    producao.filter(l => !marcadas.has(l)).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1))
  );

  // Tecido em compra: um bloco só, consolidado, sem ficha por modelo
  const compra = comprandoTecidoConsolidado();
  const compraPecas  = compra.reduce((s, g) => s + g.pecas, 0);
  const compraMetros = compra.reduce((s, g) => s + g.metros, 0);
  const nMetros = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const totalPecas = levas.reduce((s, l) => s + l.total, 0);
  if (totEl) {
    totEl.textContent = levas.length
      ? `${levas.length} ficha${levas.length > 1 ? 's' : ''} para cortar · ${totalPecas} peças`
      : (compra.length ? 'nada para cortar ainda' : '');
  }

  // Mesmo card de aviso da aba COSTURA (15/08): fechado, mostrando total e frase, abrindo em
  // uma linha por tecido. A Ficha total continua aqui dentro — é o papel que ele leva para a
  // compra —, mas fora do <summary>, senão o clique no botão abriria e fecharia o card.
  // "Mandar tudo para o corte" só aparece para a DONA: é ela que confirma etapa (a oficina
  // nem grava status), e o botão está aqui porque é aqui que ela vê o tecido que chegou.
  const blocoCompra = compra.length === 0 ? '' : avisoCardHTML(
    'ti-shopping-cart', 'TECIDO SENDO COMPRADO', compraPecas,
    `Ainda não é para cortar — é o que vem por aí. ${nMetros(compraMetros)}m no total.`,
    compra.map(g => avisoLinhaHTML(esc(g.tecido), '', g.pecas)).join(''),
    `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
       <button class="btn-outline" style="font-size:11px;padding:5px 10px" onclick="gerarFichaCorteTotal()">
         <i class="ti ti-file-text"></i> Ficha total
       </button>
       ${ehPerfilOficina() ? '' : `<button class="btn-primary" style="font-size:11px;padding:5px 10px" onclick="mandarTudoParaCorte()">
         <i class="ti ti-scissors"></i> Mandar tudo para o corte
       </button>`}
     </div>`);

  if (levas.length === 0) {
    if (compraEl) compraEl.innerHTML = blocoCompra;
    renderFaturamentoCorte();
    el.innerHTML = '<div style="font-size:14px;color:var(--text-ter);padding:10px 0">'
      + (compra.length ? 'Nenhuma ficha em corte no momento — assim que o tecido chegar, as fichas aparecem aqui.'
                       : 'Nenhuma ficha para cortar no momento. 👍') + '</div>' + crtHistoricoHTML();
    return;
  }

  // Uma ficha por linha, ocupando a largura toda (ver .crt-grid no style.css).
  if (compraEl) compraEl.innerHTML = blocoCompra;
  renderFaturamentoCorte(); // dinheiro do cortador, mesmo desenho do card da costura
  // O nome abre a ficha do modelo (pedido dela, 18/08): da aba dá para pular direto para a
  // grade daquele modelo, em vez de procurá-lo na Confecção. Só para a DONA — o aparelho do
  // cortador não alcança pedido, cliente nem preço, e é isso que a tela do modelo mostra.
  const podeAbrir = !ehPerfilOficina();
  el.innerHTML = '<div class="crt-grid">' + levas.map((l, pos) => {
    const cor = '#7C3AED'; // roxo do "Em corte", igual ao resto do app
    const prazoTxt = l.prazo ? new Date(l.prazo + 'T12:00:00').toLocaleDateString('pt-BR') : '—';
    return `
      <div class="crt-card">
        <div class="crt-card-hd">
          <div>
            <!-- SEM o selo "2ª LEVA" aqui (pedido da Bárbara, 29/08/2026): para quem corta,
                 leva 1 e 2ª leva são a mesma coisa — um monte de peça para cortar. O número
                 da leva é conversa de produção, e no card só somava ruído ao lado do nome.
                 Continua onde tem consequência: no FATURAMENTO do corte, em que cada leva é
                 uma cobrança separada e duas linhas do mesmo modelo ficariam idênticas. -->
            <div class="crt-nome">${l.prioritaria ? `<span class="crt-pos${l.ordem === 1 ? ' crt-pos-1' : ''}">${l.ordem}º</span>` : ''}${podeAbrir
              ? `<span class="dash-link" onclick="selectModel(null,'${l.key}')" title="Abrir ${esc(l.nome)}">${esc(l.nome)}</span>`
              : esc(l.nome)}${l.piloto ? ' <span class="crt-piloto">PILOTO</span>' : ''}${crtSeloNova(l.at)}${
              // Aprovada, mas a chave ainda no grupo PILOTOS do data.js (mudar de grupo é
              // commit, não clique — ver PILOTO_KEY). O selo é também o desfazer: sem ele, um
              // clique errado em "Peça aprovada" não teria de onde voltar.
              (!l.piloto && noGrupoPilotos(l.key))
                ? ` <span class="crt-aprovada"${podeAbrir ? ` onclick="desfazerAprovacaoPiloto('${l.key}')" title="Desfazer a aprovação"` : ''}>APROVADA</span>`
                : ''}</div>
            ${l.prioritaria ? crtMotivoHTML(l.p, 'CORTAR PRIMEIRO') : ''}
            <div class="crt-meta">
              <span style="color:${cor};font-weight:700">${esc(l.status)}</span>
              ${l.dias !== null ? ` · há ${l.dias} ${l.dias === 1 ? 'dia' : 'dias'}` : ''}
              · ${esc(l.tecido || '—')} · entrega ${esc(prazoTxt)}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end">
            <div style="text-align:right">
              <div class="crt-big">${l.total}<span> ${l.total === 1 ? 'peça' : 'peças'} pedidas</span></div>
            </div>
            ${moldeSeloHTML(l.key)}
            <div class="crt-card-btns">
              <button class="btn-primary" style="font-size:12px;padding:7px 13px" onclick="gerarFicha('${l.key}',${l.leva})">
                <i class="ti ti-file-text"></i> Abrir ficha
              </button>
              <button class="btn-outline" style="font-size:12px;padding:7px 13px" onclick="crtAbrirMolde('${l.key}')">
                <i class="ti ti-ruler-measure"></i> Molde
              </button>
              ${l.piloto && podeAbrir ? `<button class="btn-outline crt-btn-aprovar" style="font-size:12px;padding:7px 13px" onclick="aprovarPiloto('${l.key}')" title="A peça passou na prova: sai do topo e a ficha para de carimbar PILOTO">
                <i class="ti ti-checks"></i> Peça aprovada
              </button>` : ''}
            </div>
          </div>
        </div>
        <div class="crt-aviso"><span>O que cortou vai na coluna <b>Cortado</b> da ficha impressa, a caneta.</span></div>
        <div style="overflow-x:auto">
          <table class="crt-tab">
            <thead><tr>
              <th style="text-align:left">Cor</th>
              ${l.SZ.map(s => `<th>${esc(s)}</th>`).join('')}
              <th>Tot</th>
            </tr></thead>
            <tbody class="crt-grp">
              ${l.linhas.map(r => `
                <tr>
                  <td class="crt-cor">${esc(r.cor)}</td>
                  ${r.arr.map(v => `<td class="crt-c${v ? '' : ' crt-zero'}">${v || '—'}</td>`).join('')}
                  <td class="crt-c crt-tot">${r.tot}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }).join('') + '</div>' + crtHistoricoHTML();
}

// ─── ABA COSTURA ─────────────────────────────────────────────────────────────
// A costureira precisa de três coisas na mesma tela, nesta ordem:
//   1. o que está NA MÃO dela agora  → status "Em costura", ficha por modelo;
//   2. o que VEM POR AÍ do corte     → status "Em corte", só o total (não é dela ainda);
//   3. o que ainda é tecido comprado → status "Comprando tecido", consolidado.
// Sem 2 e 3 ela só enxerga o dia de hoje e não dá para se organizar para a semana.
//
// A aba é SÓ LEITURA de propósito (a de corte tem campo do que foi cortado): quem fecha a
// leva é a dona, quando muda o status. Perfil 'costura' não tem acesso a /api nenhuma —
// tudo aqui sai do que já veio do Supabase, igual à aba CORTE.

// Levas de um status, no formato que as duas listas da aba usam. Sozinha para poder ser
// testada fora do navegador (tests/costura.test.mjs injeta MODELOS/loadLocal/tamanhosDe).
function cstLevasDe(statusAlvo) {
  const out = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue; // conjunto não é peça de oficina
    if (def.revenda) continue; // sapato de revenda não é peça de oficina
    const saved = loadLocal('vc:' + key) || {};
    const SZ = tamanhosDe(def);
    [{ prod: saved.prod,  status: saved.status,  at: saved.status_at,  prazo: saved.prazo,  n: 1 },
     { prod: saved.prod2, status: saved.status2, at: saved.status2_at, prazo: saved.prazo2, n: 2 },
     { prod: saved.prod3, status: saved.status3, at: saved.status3_at, prazo: saved.prazo3, n: 3 }].forEach(l => {
      if (l.status !== statusAlvo || !l.prod) return;
      const linhas = [];
      let total = 0;
      Object.entries(l.prod).forEach(([cor, vals]) => {
        const arr = Array.from({ length: SZ.length }, (_, i) => (vals || [])[i] || 0);
        const tot = arr.reduce((a, b) => a + b, 0);
        if (tot > 0) { linhas.push({ cor, arr, tot }); total += tot; }
      });
      if (total === 0) return;
      out.push({
        key, nome: saved.nome || def.nome, leva: l.n, status: l.status, prazo: l.prazo || '',
        tecido: saved.tecido || def.tecido, SZ, linhas, total,
        at: l.at || '',
        dias: l.at ? Math.floor((Date.now() - new Date(l.at).getTime()) / 86400000) : null,
      });
    });
  }
  return out;
}

// ─── MANDAR AS FICHAS EM COSTURA PARA O ESTOQUE (todas de uma vez) ──────────
// Gêmeo do "Mandar tudo para o corte", uma etapa adiante: quando a costureira entrega, a
// leva vira estoque. É o que o botão "→ Estoque" da tela do modelo já faz (soma a leva ao
// estoque e zera a leva), só que para todas as levas "Em costura" de uma vez — sem abrir
// modelo por modelo.
//
// Soma a leva ao estoque e zera a leva, no objeto salvo do modelo. Separada e sem tela para
// poder ser testada fora do navegador. Diferente do botão da tela do modelo, respeita grade
// maior que 5 (G1, calçado 34-40): lá o `map` sobre um estoque de 5 posições descartava em
// silêncio o que passasse disso.
function levaParaEstoque(saved, cores, qual, nTam) {
  const prod = (qual === 3 ? saved.prod3 : qual === 2 ? saved.prod2 : saved.prod) || {};
  if (!saved.est) saved.est = {};
  let total = 0;
  cores.forEach(cor => {
    const pv = prod[cor];
    if (!pv) return;
    const t = pv.reduce((a, b) => a + (b || 0), 0);
    const n = Math.max(nTam || 0, (saved.est[cor] || []).length, pv.length);
    if (t > 0) {
      const atual = saved.est[cor] || [];
      saved.est[cor] = Array.from({ length: n }, (_, i) => (atual[i] || 0) + (pv[i] || 0));
      total += t;
    }
    // Zera a leva em TODAS as cores (inclusive as que já estavam em zero): sem isso a
    // re-renderização volta a preencher a linha pelo fallback e a leva "renasce".
    prod[cor] = new Array(n).fill(0);
  });
  return total;
}

async function mandarTudoParaEstoque() {
  if (ehPerfilOficina()) return; // quem fecha a leva é a dona
  // Retrato do faturamento em dia ANTES de mexer: sair de "Em costura" é a entrega
  // (cstFatAplicar), e só vira "a pagar" o que o app viu na máquina. De quebra sincroniza o
  // local com a nuvem, então a lista abaixo já sai do dado fresco. Os dois faturamentos
  // andam sempre juntos — corte e costura compartilham o núcleo do dinheiro.
  await cstFatSincronizar().catch(() => {});
  await crtFatSincronizar().catch(() => {});

  const levas = cstLevasDe('Em costura');
  if (!levas.length) { alert('Nenhuma ficha em costura para mandar ao estoque.'); return; }
  const totalPecas = levas.reduce((s, l) => s + l.total, 0);
  const lista = levas.map(l => `• ${l.nome}${l.leva > 1 ? ` (${l.leva}ª leva)` : ''} — ${l.total} peças`).join('\n');
  if (!confirm(`Mandar ${levas.length} ficha${levas.length > 1 ? 's' : ''} da costura para o estoque — ${totalPecas} peças?\n\n${lista}\n\nAs peças entram no ESTOQUE, a leva é zerada e sai de "Em costura" (entra como paga no faturamento da costura, porque o acerto é na entrega).`)) return;

  const porModelo = {};
  levas.forEach(l => { (porModelo[l.key] = porModelo[l.key] || []).push(l); });
  let erros = 0;
  for (const [key, ls] of Object.entries(porModelo)) {
    const def   = MODELOS[key];
    const nTam  = tamanhosDe(def).length;
    const agora = new Date().toISOString();
    // Lê a nuvem e soma a leva ao estoque de lá (ver gravarModeloNaNuvem)
    const ok = await gravarModeloNaNuvem(key, saved => {
      const cores = coresDoModelo(def, saved);
      ls.forEach(l => {
        levaParaEstoque(saved, cores, l.leva, nTam);
        // Fim da rodada: sem status e sem carimbo, igual ao que salvarModelo grava quando a
        // dona escolhe "— Sem status —" no dropdown.
        if (l.leva === 3)      { saved.status3 = ''; saved.status3_at = null; saved.prod3_at = agora; }
        else if (l.leva === 2) { saved.status2 = ''; saved.status2_at = null; saved.prod2_at = agora; }
        else                   { saved.status  = ''; saved.status_at  = null; saved.prod_at  = agora; }
        if (modeloAtual === key) {
          const sel = document.getElementById(l.leva === 3 ? 'prod3-status' : l.leva === 2 ? 'prod2-status' : 'prod-status');
          if (sel) sel.value = '';
        }
      });
      saved.est_at = agora;
    }, { silencioso: true }).catch(() => null);
    if (!ok) erros++;
  }
  buildSidebar();
  verificarAvisosStatus();
  // Agora que as levas saíram de "Em costura", a sincronização fecha o valor de cada uma
  // como entregue (a pagar), com o preço congelado do retrato.
  await cstFatSincronizar().catch(() => {});
  await crtFatSincronizar().catch(() => {});
  if (modeloAtual === '__costura__')       renderCostura();
  else if (modeloAtual === '__corte__')    renderCorte();
  else if (modeloAtual === '__dashboard__') renderDashboard();
  else if (MODELOS[modeloAtual])           renderModelo(modeloAtual);
  if (erros) alert(`${erros} modelo(s) NÃO foram gravados: a nuvem não respondeu. Nada mudou neles, confira a lista e tente de novo em instantes.`);
}

function abrirCostura(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (modeloAtual !== '__dashboard__' && MODELOS[modeloAtual] && (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; prod2Editado = false; prod3Editado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__costura__';
  location.hash = 'costura';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">COSTURA</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-costura').classList.add('active');
  document.body.classList.remove('precos-mode');
  renderCostura();
  closeSidebar();
}

function renderCostura() {
  const el    = document.getElementById('costura-lista');
  const totEl = document.getElementById('costura-total');
  if (!el) return;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const nMetros = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  // 1. NA MÃO DELA — mesma ordem de urgência da aba CORTE (pedido pago parado esperando a
  // peça pesa mais que "está aqui há mais tempo"). No máximo duas ganham tarja: lista em
  // que tudo é prioridade não prioriza nada.
  let levas = cstLevasDe('Em costura');
  const prio = crtPrioridade();
  levas.forEach(l => { l.p = crtPrioridadeDe(l.key, prio); });
  const prioritarias = levas.filter(l => l.p.pedidos > 0)
                            .sort((a, b) => b.p.score - a.p.score)
                            .slice(0, 2);
  const marcadas = new Set(prioritarias);
  prioritarias.forEach(l => { l.prioritaria = true; });
  levas = prioritarias.concat(
    levas.filter(l => !marcadas.has(l)).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1))
  );

  // 2. VEM DO CORTE — só o nome e quantas peças. O que o cortador já anotou ter cortado saiu
  // daqui em 15/08: é número de conferência do corte, e nesta tela vira ruído sobre um card
  // que ela abre só para saber o que está por vir.
  const emCorte = cstLevasDe('Em corte').sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));

  // 3. TECIDO EM COMPRA — um total só, agrupado por tecido, igual à aba CORTE.
  const compra = comprandoTecidoConsolidado();
  const compraPecas  = compra.reduce((s, g) => s + g.pecas, 0);
  const compraMetros = compra.reduce((s, g) => s + g.metros, 0);

  const totalPecas = levas.reduce((s, l) => s + l.total, 0);
  if (totEl) {
    totEl.textContent = levas.length
      ? `${levas.length} ficha${levas.length > 1 ? 's' : ''} · ${totalPecas} peças`
      : ((emCorte.length || compra.length) ? 'nada para costurar ainda' : '');
  }
  // "Tudo para o estoque": só a dona fecha leva, e só faz sentido com ficha na tela
  const btnEst = document.getElementById('cst-btn-estoque');
  if (btnEst) btnEst.style.display = (levas.length && !ehPerfilOficina()) ? '' : 'none';

  // A linha embaixo do nome só tem o que ela usa: há quantos dias a leva está com ela e a
  // data de entrega. Status ("Em costura"), tecido e a palavra "entrega" saíram a pedido da
  // Bárbara (15/08) — na aba de costura toda ficha está em costura, e o tecido é assunto de
  // quem compra e de quem corta, não de quem monta a peça.
  const fichas = levas.map((l, pos) => {
    const prazoTxt = l.prazo ? new Date(l.prazo + 'T12:00:00').toLocaleDateString('pt-BR') : '';
    const meta = [
      l.dias !== null ? `há ${l.dias} ${l.dias === 1 ? 'dia' : 'dias'}` : '',
      prazoTxt ? esc(prazoTxt) : '',
    ].filter(Boolean).join(' · ');
    return `
      <div class="crt-card cst-card">
        <div class="cst-ficha-hd">
          <div class="crt-nome">${l.prioritaria ? `<span class="crt-pos${pos === 0 ? ' crt-pos-1' : ''}">${pos + 1}º</span>` : ''}${esc(l.nome)}${l.leva > 1 ? ` <span class="crt-selo">${l.leva}ª LEVA</span>` : ''}</div>
          ${l.prioritaria ? crtMotivoHTML(l.p, 'COSTURAR PRIMEIRO') : ''}
          <div class="crt-meta">${meta}</div>
          <div class="cst-ficha-acoes">
            <div class="crt-big">${l.total}<span> ${l.total === 1 ? 'peça' : 'peças'}</span></div>
            <button class="btn-outline" style="font-size:11px;padding:5px 10px" onclick="gerarFicha('${l.key}',${l.leva})">
              <i class="ti ti-file-text"></i> Abrir ficha
            </button>
          </div>
        </div>
        <div style="overflow-x:auto">
          <table class="crt-tab">
            <thead><tr>
              <th style="text-align:left">Cor</th>
              ${l.SZ.map(s => `<th>${esc(s)}</th>`).join('')}
              <th>Tot</th>
            </tr></thead>
            <tbody class="crt-grp">
              ${l.linhas.map(r => `
                <tr>
                  <td class="crt-cor">${esc(r.cor)}</td>
                  ${r.arr.map(v => `<td class="crt-c${v ? '' : ' crt-zero'}">${v || '—'}</td>`).join('')}
                  <td class="crt-c crt-tot">${r.tot}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }).join('');

  const vazio = `<div style="font-size:14px;color:var(--text-ter);padding:10px 0">`
    + ((emCorte.length || compra.length)
        ? 'Nenhuma ficha em costura no momento — o que está no corte aparece aqui assim que sair da mesa.'
        : 'Nenhuma ficha para costurar no momento. 👍')
    + '</div>';

  const cortePecas = emCorte.reduce((s, l) => s + l.total, 0);
  const blocoCorte = emCorte.length === 0 ? '' : avisoCardHTML(
    'ti-scissors', 'VEM POR AÍ — NO CORTE', cortePecas,
    'É o que está na mesa do corte, já com o tecido comprado.',
    emCorte.map(l => avisoLinhaHTML(esc(l.nome), l.leva > 1 ? ` <span class="crt-selo">${l.leva}ª LEVA</span>` : '', l.total)).join(''));

  // Mesmo formato do card do corte — é a etapa anterior a ele, e ler as duas do mesmo jeito
  // é o que deixa a fila óbvia: comprando tecido → no corte → na minha máquina.
  const blocoCompra = compra.length === 0 ? '' : avisoCardHTML(
    'ti-shopping-cart', 'COMPRANDO TECIDO', compraPecas,
    `Ainda nem foi cortado — vem depois do corte. ${nMetros(compraMetros)}m no total.`,
    compra.map(g => avisoLinhaHTML(esc(g.tecido), '', g.pecas)).join(''));

  // Os dois cards de aviso moram FORA do card das fichas (elemento próprio no index.html):
  // no mesmo innerHTML eles apareciam colados no texto das fichas.
  const corteEl = document.getElementById('costura-corte');
  if (corteEl) corteEl.innerHTML = blocoCorte + blocoCompra;
  renderFaturamento(); // card do dinheiro dela, logo abaixo do que vem por aí

  el.innerHTML = levas.length ? '<div class="crt-grid">' + fichas + '</div>' : vazio;
}

// Até 18/08/2026 havia um segundo card acima deste ("Pagamento da costura", dois blocos:
// na máquina e previsão do corte). Ele era subconjunto EXATO deste aqui — os mesmos dois
// estágios, o mesmo cstValorPeca, sem o entregue/pago e sem os botões. Dois cards falando
// do mesmo dinheiro, um aberto e outro fechado, era o que confundia. Ficou um só.
// ─── FATURAMENTO DA COSTURA ──────────────────────────────────────────────────
// Quanto vale, em R$, o que a costureira tem na máquina, o que vem por aí e o que ela já
// entregou e ainda não recebeu. O valor por peça é o campo `costura` da Precificação
// (`flxCustoModelo`), que é exatamente o que se paga por peça costurada.
//
// COMO UMA LEVA VIRA "ENTREGUE" (decisão da Bárbara, 15/08): sozinha, quando a leva DEIXA de
// estar "Em costura" — que é o que ela já faz hoje ao mudar o status. Ninguém precisa apertar
// "entreguei", e não há passo novo para esquecer.
//
// Para saber que uma leva SAIU, é preciso ter visto que ela estava lá: por isso a linha
// guarda um retrato (`abertas`) das levas em costura. A conta roda no app da DONA
// (`ehPerfilOficina()` sai fora) — o aparelho da costureira só LÊ, como no resto da oficina.
//
// O valor é CONGELADO no momento da entrega (peças × R$ da época): mexer na Precificação
// depois não pode reescrever o que já foi combinado por uma leva entregue.
//
// NÃO lança nada no Fluxo de Caixa, de propósito: o Fluxo já injeta corte+costura das peças
// VENDIDAS toda semana (ver flxVendasParaPagamentos). Lançar aqui também contaria o mesmo
// custo duas vezes. Quem decidir trocar a fonte um dia precisa desligar lá antes.
const CST_FAT_KEY  = 'costura-faturamento';
const CST_PAGAS_MAX = 300;
// ⚠️ DUAS TRAVAS CONTRA ENTREGA FANTASMA (achado 21/08/2026, custou R$ 822,20 no corte e
// cobrança repetida na costura). O retrato de quem está na etapa é montado a partir do
// localStorage; quando ele fica desatualizado por um instante — gravação em massa em voo,
// carregarTodosNuvem no meio do caminho —, as levas somem do retrato e o app entende
// "saiu da etapa" = ENTREGOU. Foi o que aconteceu quando 21 levas entraram no corte às
// 15:01 e às 15:22 apareceram como entregues, ainda estando na mesa.
//   1. CARÊNCIA: leva que entrou na etapa há menos de meia hora não pode ter sido entregue.
//   2. CONFIRMAÇÃO EM DOIS TEMPOS: quando METADE OU MAIS do retrato some de uma vez, o
//      sumiço é anotado (`d.sumico`) e só vira cobrança se continuar sumido no ciclo
//      seguinte, alguns minutos depois. Leitura ruim não sobrevive à segunda olhada;
//      entrega de verdade sobrevive e é cobrada com poucos minutos de atraso.
const CST_FAT_CARENCIA_MS = 30 * 60 * 1000; // 30 min na etapa antes de poder ser entrega
const CST_FAT_SUMICO_MIN  = 4;              // a partir de 4 levas de uma vez já é suspeito
const CST_FAT_CONFIRMA_MS = 5 * 60 * 1000;  // e o sumiço precisa se repetir por 5 min

function cstFatTudo() {
  const d = loadLocal('vc:' + CST_FAT_KEY);
  const o = (d && typeof d === 'object') ? d : {};
  return { abertas: o.abertas || {}, aPagar: o.aPagar || {}, pagas: Array.isArray(o.pagas) ? o.pagas : [] };
}

// R$ por peça costurada, da Precificação. 0 = modelo sem valor cadastrado — a tela avisa em
// vez de somar zero em silêncio.
function cstValorPeca(key) {
  const c = flxCustoModelo(flxPrecoCfg(), key);
  return Math.round((c.costura || 0) * 100) / 100;
}

// Retrato do que está em costura AGORA, no formato guardado em `abertas`.
function cstFatAbertasAgora() {
  const out = {};
  cstLevasDe('Em costura').forEach(l => {
    out[l.key + '|' + l.leva] = {
      ref: l.at || '', nome: l.nome, pecas: l.total, unit: cstValorPeca(l.key), desde: l.at || '',
    };
  });
  return out;
}

// Compara o retrato com a realidade e devolve o objeto novo, ou null se nada mudou.
// Separada do resto para poder ser testada fora do navegador.
function cstFatAplicar(dados, atuais, agora) {
  const d = { abertas: { ...dados.abertas }, aPagar: { ...dados.aPagar }, pagas: (dados.pagas || []).slice() };
  if (dados.sumico) d.sumico = dados.sumico;
  let mudou = false;
  // Trava 1 — carência: quem entrou na etapa agora há pouco não terminou nada ainda (ver
  // CST_FAT_CARENCIA_MS). Carimbo sem data (histórico antigo) não tem carência nenhuma.
  const tAgora  = Date.parse(agora) || Date.now();
  const recente = ant => {
    const t = Date.parse((ant && (ant.desde || ant.ref)) || '');
    return !isNaN(t) && (tAgora - t) < CST_FAT_CARENCIA_MS;
  };
  for (const [id, a] of Object.entries(atuais)) {
    const ant = d.abertas[id];
    if (!ant || ant.ref !== a.ref || ant.pecas !== a.pecas || ant.unit !== a.unit) {
      // Rodada NOVA da mesma leva (voltou pra costura com carimbo novo): a anterior é entrega.
      if (ant && ant.ref !== a.ref && !recente(ant)) cstFatEntregar(d, id, ant, agora);
      d.abertas[id] = a;
      mudou = true;
    }
  }
  // Trava 2 — sumiço em massa: metade ou mais do retrato desaparecendo de uma vez é sintoma
  // de leitura ruim, não de entrega. Anota e espera a segunda olhada (CST_FAT_CONFIRMA_MS).
  const ausentes = Object.keys(d.abertas).filter(id => !atuais[id] && !recente(d.abertas[id]));
  const emMassa  = ausentes.length >= CST_FAT_SUMICO_MIN
                && ausentes.length * 2 >= Object.keys(d.abertas).length;
  let confirmado = true;
  if (emMassa) {
    const marca  = (d.sumico && Array.isArray(d.sumico.ids)) ? d.sumico : null;
    const mesmos = !!marca && ausentes.every(id => marca.ids.includes(id));
    const t0     = marca ? Date.parse(marca.em) : NaN;
    confirmado   = mesmos && !isNaN(t0) && (tAgora - t0) >= CST_FAT_CONFIRMA_MS;
    if (!confirmado && !mesmos) { d.sumico = { ids: ausentes, em: agora }; mudou = true; }
  }
  if (confirmado) {
    for (const id of ausentes) {
      cstFatEntregar(d, id, d.abertas[id], agora); // saiu da etapa = entregou
      delete d.abertas[id];
      mudou = true;
    }
    if (d.sumico) { delete d.sumico; mudou = true; }
  }
  return mudou ? d : null;
}

function cstFatEntregar(d, id, ant, agora) {
  const [key, levaTxt] = id.split('|');
  if (!ant.pecas) return; // leva vazia não vira cobrança
  // O carimbo (ref) separa uma rodada da outra. Quando ele falta — todo o histórico anterior
  // a 18/08/2026 e qualquer leva carimbada fora do fluxo — o id repetia e a rodada nova era
  // engolida como "já contabilizada". Agora ela ganha sufixo e vira um registro próprio:
  // perder uma entrega é pior que ter duas linhas parecidas, que a dona vê e confere.
  const base = id + '|' + (ant.ref || '');
  let idFat = base, n = 1;
  const existe = x => d.aPagar[x] || d.pagas.some(p => p.id === x);
  while (existe(idFat)) {
    if (ant.ref && idFat === base) return; // com carimbo, id repetido é a MESMA rodada relida
    idFat = base + '#' + (++n);
  }
  d.aPagar[idFat] = {
    id: idFat, key, leva: Number(levaTxt) || 1, nome: ant.nome,
    pecas: ant.pecas, unit: ant.unit,
    valor: Math.round(ant.pecas * ant.unit * 100) / 100,
    entregue_em: agora,
  };
}

// A COSTUREIRA É PAGA NA ENTREGA (Bárbara, 15/09/2026: "todas as vezes que sai da costura
// para o estoque eu já paguei"). Então a leva que acabou de sair da etapa não fica esperando
// um "pago": entra direto em `pagas`, com a data da entrega como data do pagamento. Só as
// levas NOVAS deste ciclo (que não estavam em `aPagar` antes) fazem esse caminho: uma leva
// que a dona mandou de volta para "a receber" pelo "desfazer" é exceção dela e fica lá.
// O corte passa pelo mesmo caminho desde 21/09/2026 (crtFatSincronizar): o cortador é pago
// quando a leva muda para "Em costura".
function cstFatPagarNaEntrega(antes, novo, agora) {
  const jaTinha = (antes && antes.aPagar) || {};
  const novas = Object.keys(novo.aPagar).filter(id => !jaTinha[id]);
  for (const id of novas) {
    const p = novo.aPagar[id];
    delete novo.aPagar[id];
    p.pago_em = p.entregue_em || agora;
    p.pago_na_entrega = true;
    novo.pagas.unshift(p);
  }
  return novas.length;
}

async function cstFatSincronizar() {
  if (ehPerfilOficina()) return; // o aparelho da costureira só lê
  // Recarrega os modelos da nuvem ANTES de olhar quem está em costura: um local desatualizado
  // no meio da sessão (troca de aba, celular voltando do fundo) fazia uma leva que continuava
  // na máquina sumir do retrato por um instante e virar "entregue" por engano — em massa, porque
  // várias levas caem juntas nesse mesmo instante desatualizado.
  await carregarTodosNuvem();
  const atuais = cstFatAbertasAgora();
  if (!cstFatAplicar(cstFatTudo(), atuais, new Date().toISOString())) return; // nada mudou: não toca na nuvem

  const nuvem = await carregarNuvem(CST_FAT_KEY);
  if (nuvem === undefined) return; // não deu para ler: tenta no próximo ciclo (nunca grava por cima às cegas)
  const base = (nuvem && typeof nuvem === 'object') ? nuvem : {};
  const agora2 = new Date().toISOString();
  // ⚠️ O resgate de leva antiga (crtFatResgatarCostura) NÃO entra aqui: ele cobra pelo valor
  // do CORTE e pertence à linha do cortador. Até 21/08/2026 ele rodava neste ponto, sobre a
  // linha da COSTURA — R$ 128,70 de corte foram parar no faturamento da costureira (ids
  // terminados em "|costura", com unit de corte). Ver crtFatSincronizar.
  const d0 = { abertas: base.abertas || {}, aPagar: base.aPagar || {},
               pagas: Array.isArray(base.pagas) ? base.pagas : [], sumico: base.sumico };
  const novo = cstFatAplicar(d0, atuais, agora2);
  if (!novo) return;
  cstFatPagarNaEntrega(d0, novo, agora2);
  novo.pagas = novo.pagas.slice(0, CST_PAGAS_MAX);
  novo.updated_at = new Date().toISOString();
  saveLocal('vc:' + CST_FAT_KEY, novo);
  await salvarNuvem(CST_FAT_KEY, novo, { silencioso: true });
  if (modeloAtual === '__costura__') renderCostura();
}

// Marcar pago é da DONA. O botão nem existe no aparelho da costureira, e aqui vai a trava de
// novo: quem chamar isto por outro caminho não passa.
async function cstFatPagar(id, desfazer) {
  if (ehPerfilOficina()) return;
  const nuvem = await carregarNuvem(CST_FAT_KEY);
  if (nuvem === undefined) { alert('Sem conexão com a nuvem — tente de novo em instantes.'); return; }
  const d = {
    abertas: (nuvem && nuvem.abertas) || {},
    aPagar:  (nuvem && nuvem.aPagar)  || {},
    pagas:   (nuvem && Array.isArray(nuvem.pagas)) ? nuvem.pagas : [],
  };
  if (desfazer) {
    const i = d.pagas.findIndex(p => p.id === id);
    if (i < 0) return;
    const p = d.pagas.splice(i, 1)[0];
    delete p.pago_em;
    d.aPagar[p.id] = p;
  } else {
    const p = d.aPagar[id];
    if (!p) return;
    delete d.aPagar[id];
    p.pago_em = new Date().toISOString();
    d.pagas.unshift(p);
  }
  d.pagas = d.pagas.slice(0, CST_PAGAS_MAX);
  d.updated_at = new Date().toISOString();
  saveLocal('vc:' + CST_FAT_KEY, d);
  await salvarNuvem(CST_FAT_KEY, d);
  renderFaturamento();
}

// Paga TODAS as levas entregues de uma vez — ela acerta com a costureira por semana, não
// leva a leva, e marcar seis botões seguidos é onde se esquece um.
//
// A conta do aviso sai da NUVEM, não da tela: entre abrir o app e apertar o botão outra
// leva pode ter sido entregue (a entrega é automática, ao sair de "Em costura"). Perguntar
// com o número velho seria pedir autorização para pagar uma coisa e pagar outra.
async function cstFatPagarTudo() {
  if (ehPerfilOficina()) return;
  const nuvem = await carregarNuvem(CST_FAT_KEY);
  if (nuvem === undefined) { alert('Sem conexão com a nuvem — tente de novo em instantes.'); return; }
  const d = {
    abertas: (nuvem && nuvem.abertas) || {},
    aPagar:  (nuvem && nuvem.aPagar)  || {},
    pagas:   (nuvem && Array.isArray(nuvem.pagas)) ? nuvem.pagas : [],
  };
  const itens = Object.values(d.aPagar);
  if (!itens.length) { alert('Nada entregue esperando pagamento.'); renderFaturamento(); return; }
  const total = itens.reduce((soma, p) => soma + (p.valor || 0), 0);
  const lista = itens.map(p => `• ${p.nome}${p.leva > 1 ? ` (${p.leva}ª leva)` : ''} — ${finBRL(p.valor || 0)}`).join('\n');
  if (!confirm(`Marcar como PAGO ${itens.length} ${itens.length === 1 ? 'leva' : 'levas'}, `
             + `${finBRL(total)} no total?

${lista}

Dá para desfazer uma a uma no "JÁ PAGO".`)) return;

  const agora = new Date().toISOString();
  itens.forEach(p => { p.pago_em = agora; });
  // Mais recente primeiro, igual ao pagamento avulso (cstFatPagar usa unshift)
  d.pagas = itens.concat(d.pagas).slice(0, CST_PAGAS_MAX);
  d.aPagar = {};
  d.updated_at = agora;
  saveLocal('vc:' + CST_FAT_KEY, d);
  await salvarNuvem(CST_FAT_KEY, d);
  renderFaturamento();
}

// Mora DENTRO da aba COSTURA, logo abaixo do que vem por aí — não é aba própria (pedido da
// Bárbara, 15/08). Vem fechado, no mesmo card de "ver mais" das outras faixas: o que ela abre
// para consultar não pode empurrar a ficha do dia para baixo da dobra.
// ─── FECHAMENTO DO MÊS DA COSTUREIRA ────────────────────────────────────────
// Ela pergunta duas coisas no fim do mês: "quanto eu entreguei?" e "quanto ainda tenho a
// receber?". Os blocos abaixo respondem leva a leva, mas nenhum deles fecha um total do mês
// — e somar seis linhas na mão é onde a conta diverge da da dona.
//
// O mês é o da ENTREGA (`entregue_em`), não o do pagamento: é o trabalho dela que aconteceu
// naquele mês. Uma leva entregue em julho e paga em agosto conta em julho, e some do "a
// receber" quando é paga.
//
// Mês pelo relógio LOCAL, nunca por `slice(0,7)` do ISO: entrega das 21h do dia 31 é UTC do
// dia 1 e cairia no mês seguinte, bem na virada, que é justamente quando ela confere.
function cstFatMesDe(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

// Totais de um mês ('AAAA-MM') a partir da linha do faturamento. Pura, para ser testada fora
// do navegador. `aReceber` é o total em aberto HOJE (de qualquer mês) — é o número que ela
// quer ouvir; `atrasado` é a parte dele que vem de meses anteriores.
function cstFatMes(dados, mes) {
  const d       = dados || {};
  const abertas = Object.values(d.aPagar || {});
  const pagas   = (d.pagas || []).slice();
  const doMes   = p => cstFatMesDe(p.entregue_em) === mes;
  const soma    = arr => Math.round(arr.reduce((s, p) => s + (p.valor || 0), 0) * 100) / 100;
  const pecas   = arr => arr.reduce((s, p) => s + (p.pecas  || 0), 0);
  const entregues  = abertas.concat(pagas).filter(doMes);
  const pagasMes   = pagas.filter(doMes);
  const abertasMes = abertas.filter(doMes);
  const atrasadas  = abertas.filter(p => !doMes(p));
  return {
    mes,
    entregue:  { valor: soma(entregues),  pecas: pecas(entregues), levas: entregues.length },
    pago:      { valor: soma(pagasMes),   levas: pagasMes.length },
    aberto:    { valor: soma(abertasMes), levas: abertasMes.length },
    atrasado:  { valor: soma(atrasadas),  levas: atrasadas.length },
    aReceber:  { valor: soma(abertas),    levas: abertas.length },
  };
}

// Rótulo do mês em português ("agosto de 2026" → título e frase do bloco)
function cstFatMesLabel(mes) {
  const [a, m] = String(mes || '').split('-');
  if (!a || !m) return '';
  return new Date(Number(a), Number(m) - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}

// Começo da semana corrente — SEGUNDA, 00:00, relógio local. O acerto dela é semanal
// (o botão "Pagar todas" é o acerto da semana inteiro), então "o que entreguei essa semana"
// é a pergunta que antecede o pagamento.
function cstFatInicioSemana(ref) {
  const d = ref ? new Date(ref) : new Date();
  const dow = (d.getDay() + 6) % 7; // domingo (0) vira 6: a semana fecha no domingo à noite
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow).getTime();
}

// O que ela entregou na semana corrente e ainda NÃO recebeu — mais o que ficou de antes,
// que é o que diferencia o acerto desta semana do total em aberto. Pura, para ser testada
// fora do navegador.
function cstFatSemana(dados, ref) {
  const ini     = cstFatInicioSemana(ref);
  const abertas = Object.values((dados || {}).aPagar || {});
  const pagas   = ((dados || {}).pagas || []);
  const naSemana = p => { const t = new Date(p.entregue_em).getTime(); return !isNaN(t) && t >= ini; };
  const soma  = arr => Math.round(arr.reduce((s, p) => s + (p.valor || 0), 0) * 100) / 100;
  const pecas = arr => arr.reduce((s, p) => s + (p.pecas || 0), 0);
  const daSemana = abertas.filter(naSemana);
  const antes    = abertas.filter(p => !naSemana(p));
  const entregues = abertas.concat(pagas).filter(naSemana);
  return {
    inicio:   ini,
    aReceber: { valor: soma(daSemana),  levas: daSemana.length },
    antes:    { valor: soma(antes),     levas: antes.length },
    entregue: { valor: soma(entregues), levas: entregues.length, pecas: pecas(entregues) },
  };
}

// ─── CARD DO FATURAMENTO, MÊS A MÊS (costura e corte) ───────────────────────
// Reescrito em 14/09/2026 (pedido da Bárbara: "está bem confuso"). Antes o card misturava num
// bloco só o mês corrente, a semana, o que está a receber de qualquer mês, a previsão e o
// mês anterior numa linha miúda; e as levas entregues viviam em duas listas ("a receber" e
// "já pago") sem separação de mês. Agora:
//   1. um SELETOR DE MÊS no topo (‹ mês ›, ou a lista), começando no mês corrente;
//   2. o bloco do MÊS escolhido: entregue, pago, a receber, e no mês corrente a previsão
//      (na máquina + em corte) fechando no total do mês, as quatro linhas somadas;
//   3. as LEVAS entregues NAQUELE mês, uma lista só, cada uma com "pago em" ou "a receber"
//      e o botão da dona ao lado;
//   4. um bloco HOJE, que não depende do mês: tudo a receber (de qualquer mês), o acerto
//      da semana e o botão "Pagar todas";
//   5. o que está na máquina/mesa e o que vem por aí, como antes.
// O corte e a costura desenham o MESMO card (fatCardHTML), cada um com seus rótulos e
// seu valor por peça: conta corrigida aqui vale para os dois de uma vez.
const fatMesSel = { costura: null, corte: null }; // mês escolhido no seletor; null = corrente

function fatMesChave(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

// Mês que o card mostra. Nunca no futuro: se alguém deixou o card num mês e o relógio
// andou, continua valendo; mês adiante do corrente cai no corrente.
function fatMesSelecionado(qual) {
  const hoje = fatMesChave(new Date());
  const sel  = fatMesSel[qual];
  return (sel && sel <= hoje) ? sel : hoje;
}

function fatEscolherMes(qual, mes) {
  fatMesSel[qual] = mes || null;
  if (qual === 'corte') renderFaturamentoCorte(); else renderFaturamento();
}

function fatMudarMes(qual, delta) {
  const [a, m] = fatMesSelecionado(qual).split('-').map(Number);
  fatEscolherMes(qual, fatMesChave(new Date(a, m - 1 + delta, 1)));
}

// Meses do seletor: do mais antigo com entrega até o corrente, sem buraco (um mês sem
// entrega também aparece, para a seta não pular e a lista não confundir). Mais recente
// primeiro. Pura, para ser testada fora do navegador.
function fatMesesDisponiveis(dados, hoje) {
  const d = dados || {};
  const chaves = Object.values(d.aPagar || {}).concat(d.pagas || [])
    .map(p => cstFatMesDe(p.entregue_em)).filter(Boolean);
  const atual = hoje || fatMesChave(new Date());
  chaves.push(atual);
  const min = chaves.reduce((a, b) => (a < b ? a : b));
  const out = [];
  let [a, m] = min.split('-').map(Number);
  for (let guard = 0; guard < 240; guard++) {
    const chave = a + '-' + String(m).padStart(2, '0');
    if (chave > atual) break;
    out.push(chave);
    m++; if (m > 12) { m = 1; a++; }
  }
  return out.reverse();
}

// Entregas de um mês, pagas e a receber juntas, na ordem em que aconteceram.
function fatLevasDoMes(dados, mes) {
  const d = dados || {};
  return Object.values(d.aPagar || {}).concat(d.pagas || [])
    .filter(p => cstFatMesDe(p.entregue_em) === mes)
    .sort((a, b) => String(a.entregue_em).localeCompare(String(b.entregue_em)));
}

// O card inteiro. `cfg`:
//   qual        'costura' | 'corte' (seletor de mês e funções de pagar)
//   titulo, cor, campo ('costura'/'corte', o campo da Precificação que dá o valor por peça)
//   d           linha do faturamento ({ aPagar, pagas })
//   agora       { titulo, icone, cor, frase, vazio, itens }   o que está na etapa hoje
//   vindo       { titulo, icone, cor, frase, vazio, itens, extra }   o que ainda chega
//   previsao    { rotulo, valor }  a parte do "vindo" que entra na previsão do mês corrente
//   pagar       nome da função (id, desfazer) da dona; pagarTudo idem, ou '' se não há
//   pagoNaEntrega  true na costura (pedido da Bárbara, 15/09): o acerto é na entrega, então
//               "entregue e ainda não pago" nunca existe. A linha, a situação de cada leva,
//               os botões e o bloco HOJE somem; o bloco HOJE só volta se alguma leva estiver
//               de fato em aberto (devolvida pelo "desfazer"), para não ficar sem saída.
function fatCardHTML(cfg) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const dia = iso => iso ? new Date(iso).toLocaleDateString('pt-BR') : '—';
  const podePagar = !ehPerfilOficina();
  const d = cfg.d;
  const nLevas = n => `${n} ${n === 1 ? 'leva' : 'levas'}`;
  const nPecas = n => `${n} ${n === 1 ? 'peça' : 'peças'}`;

  const mesAtual = fatMesChave(new Date());
  const sel      = fatMesSelecionado(cfg.qual);
  const ehAtual  = sel === mesAtual;
  const meses    = fatMesesDisponiveis(d, mesAtual);
  const mes      = cstFatMes(d, sel);
  const semana   = cstFatSemana(d);
  const levasMes = fatLevasDoMes(d, sel);
  const abertas  = Object.values(d.aPagar || {});
  const semAberto = !!cfg.pagoNaEntrega && !abertas.length; // costura em dia: nada de "a receber" na tela
  const totalAgora = cfg.agora.itens.reduce((s, l) => s + l.valor, 0);
  const totalVindo = cfg.vindo.itens.reduce((s, l) => s + l.valor, 0);
  // Fechamento do mês CORRENTE: o que já entrou (pago + a receber DESTE mês) mais o que
  // ainda vira entrega antes do mês virar (na etapa + a previsão). É EXATAMENTE a soma das
  // quatro linhas do bloco. O que ficou a receber de meses anteriores é daqueles meses, e
  // aparece no bloco HOJE, para não entrar duas vezes.
  const totalMes = Math.round((mes.pago.valor + mes.aberto.valor + totalAgora + cfg.previsao.valor) * 100) / 100;
  const semValor = cfg.agora.itens.concat(cfg.vindo.itens).filter(l => !l.unit).length
                 + abertas.filter(p => !p.unit).length;

  const linhas = (arr, extra) => arr.map(l => `
    <div class="fat-lin">
      <div>
        <div class="fat-nome">${esc(l.nome)}${l.leva > 1 ? ` <span class="crt-selo">${l.leva}ª LEVA</span>` : ''}</div>
        <div class="fat-sub">${nPecas(l.pecas)} × ${finBRL(l.unit)}${l.unit ? '' : ' <span class="fat-alerta">sem valor na Precificação</span>'}${extra ? extra(l) : ''}</div>
      </div>
      <div class="fat-val">${finBRL(l.valor)}</div>
    </div>`).join('');

  // total === null não desenha o número ao lado do título
  const bloco = (cor, icone, titulo, total, frase, corpo) => `
    <div class="fat-bloco" style="border-color:${cor}">
      <div class="fat-hd">
        <span class="fat-tit" style="color:${cor}"><i class="ti ${icone}"></i> ${titulo}</span>
        ${total === null ? '' : `<span class="fat-tot" style="color:${cor}">${finBRL(total)}</span>`}
      </div>
      ${frase ? `<div class="aviso-txt">${frase}</div>` : ''}
      ${corpo}
    </div>`;

  const linMes = (nome, sub, valor, forte) => `
    <div class="fat-lin">
      <div>
        <div class="fat-nome"${forte ? ' style="font-weight:800"' : ''}>${nome}</div>
        ${sub ? `<div class="fat-sub">${sub}</div>` : ''}
      </div>
      <div class="fat-val"${forte ? ' style="font-size:15px"' : ''}>${finBRL(valor)}</div>
    </div>`;

  // 1. SELETOR DE MÊS (rótulo com inicial maiúscula: "Setembro de 2026")
  const capMes = m => { const t = cstFatMesLabel(m); return t.charAt(0).toUpperCase() + t.slice(1); };
  const seletor = `
    <div class="fat-mes-sel">
      <button type="button" class="btn-outline" onclick="fatMudarMes('${cfg.qual}', -1)"
        ${meses.indexOf(sel) >= meses.length - 1 ? 'disabled' : ''} title="mês anterior"><i class="ti ti-chevron-left"></i></button>
      <select onchange="fatEscolherMes('${cfg.qual}', this.value)" aria-label="mês do faturamento">
        ${meses.map(m => `<option value="${m}"${m === sel ? ' selected' : ''}>${capMes(m)}${m === mesAtual ? ' (atual)' : ''}</option>`).join('')}
      </select>
      <button type="button" class="btn-outline" onclick="fatMudarMes('${cfg.qual}', 1)"
        ${ehAtual ? 'disabled' : ''} title="mês seguinte"><i class="ti ti-chevron-right"></i></button>
    </div>`;

  // 2. O MÊS ESCOLHIDO
  const blocoMes = bloco(cfg.cor, 'ti-calendar-dollar', cstFatMesLabel(sel).toUpperCase(), mes.entregue.valor,
    mes.entregue.levas
      ? `Entregue em ${cstFatMesLabel(sel).replace(/ de \d{4}$/, '')}: ${nLevas(mes.entregue.levas)} · ${nPecas(mes.entregue.pecas)}.`
      : (ehAtual ? 'Nenhuma leva entregue neste mês ainda.' : 'Nenhuma leva entregue neste mês.'),
    linMes(semAberto ? 'Entregue e pago' : 'Já pago', nLevas(mes.pago.levas), mes.pago.valor)
    + (semAberto ? '' : linMes('Entregue e ainda não pago', mes.aberto.levas ? nLevas(mes.aberto.levas) + ' a receber' : 'nada pendente deste mês', mes.aberto.valor))
    + (ehAtual
      ? linMes(cfg.agora.rotulo, 'ainda não entregue', totalAgora)
        + linMes(cfg.previsao.rotulo, 'previsão do que vai entrar', cfg.previsao.valor)
        + linMes('TOTAL DO MÊS (previsto)', semAberto ? 'as três linhas acima somadas' : 'as quatro linhas acima somadas', totalMes, true)
      : linMes('TOTAL DO MÊS', semAberto ? 'entregue no mês' : 'pago + a receber', mes.entregue.valor, true)));

  // 3. AS LEVAS DAQUELE MÊS, pagas e a receber na mesma lista
  const blocoLevas = bloco(cfg.cor, 'ti-list-check', 'LEVAS ENTREGUES EM ' + cstFatMesLabel(sel).replace(/ de \d{4}$/, '').toUpperCase(), null,
    levasMes.length ? (semAberto ? 'Cada leva com a data da entrega.' : 'Cada leva com a data da entrega e a situação do pagamento.') : '',
    levasMes.length ? levasMes.map(p => `
      <div class="fat-lin">
        <div>
          <div class="fat-nome">${esc(p.nome)}${p.leva > 1 ? ` <span class="crt-selo">${p.leva}ª LEVA</span>` : ''}</div>
          <div class="fat-sub">${nPecas(p.pecas)} × ${finBRL(p.unit)}${p.unit ? '' : ' <span class="fat-alerta">sem valor na Precificação</span>'} · entregue em ${dia(p.entregue_em)}
            ${semAberto ? '' : `· ${p.pago_em ? `<span class="fat-pago">pago em ${dia(p.pago_em)}</span>` : '<span class="fat-alerta">a receber</span>'}`}</div>
        </div>
        <div class="fat-acao">
          <span class="fat-val">${finBRL(p.valor)}</span>
          ${podePagar && !semAberto ? (p.pago_em
            ? `<button class="btn-outline" style="font-size:11px;padding:4px 9px" onclick="${cfg.pagar}('${esc(p.id)}', true)" title="Marquei pago sem querer">desfazer</button>`
            : `<button class="btn-outline" style="font-size:11px;padding:4px 9px" onclick="${cfg.pagar}('${esc(p.id)}')"><i class="ti ti-check"></i> pago</button>`) : ''}
        </div>
      </div>`).join('') : '<div class="fat-vazio">Nenhuma leva entregue neste mês.</div>');

  // 4. HOJE: não depende do mês escolhido
  const blocoHoje = bloco('#dc2626', 'ti-cash', 'A RECEBER HOJE', mes.aReceber.valor,
    'Tudo que já foi entregue e ainda não foi pago, de qualquer mês.',
    (podePagar && cfg.pagarTudo && abertas.length > 1 ? `
      <div class="fat-pagar-tudo">
        <button class="btn-primary" onclick="${cfg.pagarTudo}()">
          <i class="ti ti-checks"></i> Pagar todas, ${finBRL(mes.aReceber.valor)}
        </button>
        <span>acerto da semana inteiro de uma vez</span>
      </div>` : '')
    + linMes('Entregue essa semana', semana.aReceber.levas
        ? nLevas(semana.aReceber.levas) + ' desde segunda, entra no próximo acerto'
        : 'nada entregue desde segunda', semana.aReceber.valor)
    + (semana.antes.valor
      ? linMes('De semanas anteriores', nLevas(semana.antes.levas) + ' entregues antes desta semana, ainda sem pagamento', semana.antes.valor)
      : '')
    + (mes.atrasado.valor && ehAtual
      ? linMes('Sendo de meses anteriores', nLevas(mes.atrasado.levas) + ', troque o mês acima para ver quais', mes.atrasado.valor)
      : '')
    + (!abertas.length ? '<div class="fat-vazio">Nada esperando pagamento, tudo em dia. 👍</div>' : ''));

  // 5. O QUE ESTÁ NA ETAPA e 6. O QUE VEM POR AÍ
  const blocoAgora = bloco(cfg.agora.cor, cfg.agora.icone, cfg.agora.titulo, totalAgora, cfg.agora.frase,
    cfg.agora.itens.length ? linhas(cfg.agora.itens) : `<div class="fat-vazio">${cfg.agora.vazio}</div>`);
  const blocoVindo = bloco(cfg.vindo.cor, cfg.vindo.icone, cfg.vindo.titulo, totalVindo, cfg.vindo.frase,
    cfg.vindo.itens.length ? linhas(cfg.vindo.itens, cfg.vindo.extra) : `<div class="fat-vazio">${cfg.vindo.vazio}</div>`);

  const aviso = semValor ? `<div class="fat-aviso-cfg"><i class="ti ti-alert-triangle"></i>
    ${semValor} ${semValor === 1 ? 'leva está' : 'levas estão'} com R$ 0 por peça, falta o valor de
    <b>${cfg.campo}</b> desse modelo na Precificação. Enquanto isso ${semValor === 1 ? 'ela não soma' : 'elas não somam'} nada aqui.</div>` : '';

  // Fechado, o card não mostra valor nenhum (pedido da Bárbara, 21/08): dinheiro só depois
  // do toque. O que fica à mostra é só a frase, sem número.
  return avisoCardHTML('ti-cash', cfg.titulo, '',
    cfg.pagoNaEntrega ? 'Mês a mês: o que foi entregue e pago. Toque para ver.' : 'Mês a mês: o que foi entregue, pago e a receber. Toque para ver.',
    seletor + blocoMes + blocoLevas + (semAberto ? '' : blocoHoje) + blocoAgora + blocoVindo + aviso, '', cfg.cor);
}

// Troca o HTML do card sem fechá-lo: quem acabou de marcar uma leva paga ou trocar o mês
// está com o card aberto, e o <details> novo nasce fechado.
function fatTrocarCard(el, html) {
  const aberto = !!(el.querySelector('details.aviso-card') || {}).open;
  el.innerHTML = html;
  const det = el.querySelector('details.aviso-card');
  if (det && aberto) det.open = true;
}

function renderFaturamento() {
  const el = document.getElementById('faturamento-lista');
  if (!el) return;

  // NA MÁQUINA AGORA: o que ela recebe quando entregar
  const agora = cstLevasDe('Em costura').map(l => ({
    nome: l.nome, leva: l.leva, pecas: l.total, unit: cstValorPeca(l.key),
  }));
  agora.forEach(l => { l.valor = Math.round(l.pecas * l.unit * 100) / 100; });

  // VEM POR AÍ: corte e tecido em compra, na ordem em que chegam até ela
  const vindo = ['Em corte', 'Comprando tecido'].flatMap(st =>
    cstLevasDe(st).map(l => ({
      nome: l.nome, leva: l.leva, etapa: st, pecas: l.total, unit: cstValorPeca(l.key),
    })));
  vindo.forEach(l => { l.valor = Math.round(l.pecas * l.unit * 100) / 100; });
  // Só o que está no corte entra na previsão do mês: o tecido em compra dificilmente vira
  // entrega antes de o mês virar.
  const totalCorte = vindo.filter(l => l.etapa === 'Em corte').reduce((s, l) => s + l.valor, 0);

  fatTrocarCard(el, fatCardHTML({
    qual: 'costura', titulo: 'FATURAMENTO DA COSTURA', cor: '#0f766e', campo: 'costura',
    d: cstFatTudo(),
    agora: { titulo: 'NA MÁQUINA AGORA', rotulo: 'Na máquina agora', icone: 'ti-needle-thread', cor: '#0891b2',
             frase: 'É o que está em costura hoje, é pago quando a leva for entregue.',
             vazio: 'Nada em costura no momento.', itens: agora },
    vindo: { titulo: 'VEM POR AÍ', icone: 'ti-scissors', cor: '#7C3AED',
             frase: 'O que está no corte e o tecido em compra, pelo valor de <b>costura</b> da peça: é a previsão do que ela vai receber, não o que se paga pelo corte.',
             vazio: 'Nada a caminho no momento.', itens: vindo,
             extra: l => ` · ${l.etapa === 'Em corte' ? 'no corte' : 'comprando tecido'}` },
    // ATENÇÃO: o valor é o da COSTURA daquelas peças, previsão do que ela vai receber quando
    // chegarem à máquina, e NÃO o que se paga pelo corte.
    previsao: { rotulo: 'Em corte', valor: totalCorte },
    pagar: 'cstFatPagar', pagarTudo: 'cstFatPagarTudo', pagoNaEntrega: true,
  }));
}

// ─── PEDIDOS DESTE MODELO (aba PRODUÇÃO do modelo) ───────────────────────────
// A tabela "PEDIDOS EM ABERTO" ao lado mostra o AGREGADO: cor × tamanho. Ela responde
// "quanto", não "de quem". Quando a dona precisava olhar um pedido — conferir o cliente,
// ver se é parcial, abrir na Shopify — tinha que sair do modelo e caçar pelo número.
// Este card é a mesma informação destrinchada, um pedido por linha, com o número levando
// direto para a Shopify.
//
// CONJUNTO conta aqui: o pedido de um Conjunto Boho aparece na página da Calça Boho,
// porque é peça dela que precisa ser produzida. Quem distribui é requisitosDoItem, o mesmo
// distribuidor da baixa de estoque e da produção — nunca uma conta paralela.
function renderPedidosModelo(key) {
  const el = document.getElementById('pedidos-modelo');
  if (!el) return;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const SZ = tamanhosDe(MODELOS[key] || {});
  const rot = t => (MODELOS[key] && MODELOS[key].tamanhoUnico) ? 'Único' : (SZ[t] || '?');

  const linhas = [];
  for (const p of (window._shopifyDetalhados || [])) {
    const meus = [];
    for (const item of (p.itens || [])) {
      for (const r of requisitosDoItem(item)) {
        if (r.key !== key) continue;
        meus.push(r);
      }
    }
    if (!meus.length) continue;
    const qtd = meus.reduce((s, r) => s + (r.qtd || 0), 0);
    // agrupa cor+tamanho para a linha não virar uma lista de repetições
    const porCor = {};
    meus.forEach(r => {
      (porCor[r.cor] = porCor[r.cor] || {});
      porCor[r.cor][r.tam] = (porCor[r.cor][r.tam] || 0) + (r.qtd || 0);
    });
    const detalhe = Object.entries(porCor).map(([cor, tams]) =>
      `${cor} ${Object.entries(tams).map(([t, q]) => rot(Number(t)) + (q > 1 ? `×${q}` : '')).join(', ')}`).join(' · ');
    linhas.push({
      numero: p.numero, cliente: p.cliente || 'Cliente', data: p.data, url: p.url,
      qtd, detalhe, parcial: p.parcial,
      pago: ['paid', 'partially_refunded'].includes(p.financial_status),
      dias: diasDesde(p.data),
    });
  }
  // do mais antigo para o mais novo: é a ordem em que precisam ser atendidos
  linhas.sort((a, b) => new Date(a.data || 0) - new Date(b.data || 0));

  const totEl = document.getElementById('pedidos-modelo-tot');
  const pecas = linhas.reduce((s, l) => s + l.qtd, 0);
  if (totEl) totEl.textContent = linhas.length
    ? `${linhas.length} ${linhas.length === 1 ? 'pedido' : 'pedidos'} · ${pecas} ${pecas === 1 ? 'peça' : 'peças'}`
    : '';

  if (!linhas.length) {
    el.innerHTML = '<div style="font-size:12px;color:var(--text-ter);padding:10px 2px">'
      + (window._shopifyDetalhados ? 'Nenhum pedido em aberto com este modelo.'
                                   : 'Carregando pedidos da Shopify…') + '</div>';
    return;
  }

  el.innerHTML = `
    <div style="overflow-x:auto">
      <table class="pm-tab">
        <thead><tr>
          <th style="text-align:left">Pedido</th>
          <th style="text-align:left">Cliente</th>
          <th style="text-align:left">Peças deste modelo</th>
          <th>Qtd</th>
          <th style="text-align:right">Data</th>
        </tr></thead>
        <tbody>
          ${linhas.map(l => `
            <tr>
              <td style="text-align:left;white-space:nowrap">
                <a href="${esc(l.url || '#')}" target="_blank" rel="noopener" class="pm-num">${esc(l.numero)}</a>
                ${l.parcial ? '<span class="pm-selo pm-parcial">parcial</span>' : ''}
                ${l.pago ? '' : '<span class="pm-selo pm-naopago">não pago</span>'}
              </td>
              <td style="text-align:left">${esc(l.cliente)}</td>
              <td style="text-align:left;font-size:11px;color:var(--text-sec)">${esc(l.detalhe)}</td>
              <td style="text-align:center;font-weight:700">${l.qtd}</td>
              <td style="text-align:right;white-space:nowrap;font-size:11px;color:var(--text-sec)">
                ${l.data ? new Date(l.data).toLocaleDateString('pt-BR') : '—'}
                ${l.dias > 0 ? ` <i>(${l.dias}d)</i>` : ''}
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// ─── FATURAMENTO DO CORTE ────────────────────────────────────────────────────
// Gêmeo do faturamento da costura, uma etapa antes: quanto o cortador tem a receber pelo
// que está na mesa, pelo que já entregou, e o registro do que foi pago.
//
// O NÚCLEO É O MESMO (cstFatAplicar/cstFatEntregar, as funções puras logo acima): é lá que
// mora a regra de congelar o valor na entrega e a correção de 18/08 que impedia a segunda
// rodada da mesma leva de sumir. Chamar as mesmas funções — em vez de copiá-las — é o que
// faz uma correção de dinheiro valer para os dois lados de uma vez.
// Muda só: a etapa observada ('Em corte'), o campo da Precificação ('corte') e a linha do
// Supabase. O I/O e a tela ficam separados de propósito: as funções da costura têm o texto
// travado por dezenas de asserções e não podem ser mexidas para caber aqui.
//
// QUANTIDADE: a da leva (o que foi pedido). Desde 18/08 o que ele cortou de fato vai a
// caneta na ficha impressa e o app não tem esse número — se um dia voltar a ser digitado,
// é aqui que a conta muda.
const CRT_FAT_KEY = 'corte-faturamento';

function crtFatTudo() {
  const d = loadLocal('vc:' + CRT_FAT_KEY);
  const o = (d && typeof d === 'object') ? d : {};
  return { abertas: o.abertas || {}, aPagar: o.aPagar || {}, pagas: Array.isArray(o.pagas) ? o.pagas : [] };
}

// R$ por peça CORTADA — campo `corte` da Precificação, nunca o de costura.
function crtValorPeca(key) {
  const c = flxCustoModelo(flxPrecoCfg(), key);
  return Math.round((c.corte || 0) * 100) / 100;
}

function crtFatAbertasAgora() {
  const out = {};
  cstLevasDe('Em corte').forEach(l => {
    out[l.key + '|' + l.leva] = {
      ref: l.at || '', nome: l.nome, pecas: l.total, unit: crtValorPeca(l.key), desde: l.at || '',
    };
  });
  return out;
}

// Uma leva que está EM COSTURA já passou pela mesa: o corte dela está feito, e o cortador
// tem a receber por ela. O fluxo normal só cobra quem o app viu SAIR de "Em corte" — então
// ficariam de fora (a) tudo que já estava em costura quando este faturamento nasceu, em
// 18/08/2026, e (b) qualquer leva cujo status pule de corte para costura sem o app da dona
// aberto para ver a passagem.
//
// A trava contra pagar duas vezes: só entra leva que não tem cobrança NENHUMA — nem aberta,
// nem a pagar, nem já paga. Quando o fluxo normal já registrou a rodada, este resgate não
// encosta nela. O carimbo aqui é o da entrada em costura (o do corte já foi sobrescrito),
// por isso o registro fica marcado com origem 'costura' — dá para saber de onde veio.
function crtFatResgatarCostura(d, agora) {
  let mudou = false;
  cstLevasDe('Em costura').forEach(l => {
    const id = l.key + '|' + l.leva;
    if (d.abertas[id]) return; // ainda tida como na mesa: o fluxo normal fecha essa
    const jaTem = Object.keys(d.aPagar).some(k => k.startsWith(id + '|'))
               || d.pagas.some(p => String(p.id).startsWith(id + '|'));
    if (jaTem) return;
    const unit = crtValorPeca(l.key);
    if (!l.total) return;
    const idFat = id + '|' + (l.at || '') + '|costura';
    d.aPagar[idFat] = {
      id: idFat, key: l.key, leva: l.leva, nome: l.nome,
      pecas: l.total, unit,
      valor: Math.round(l.total * unit * 100) / 100,
      entregue_em: l.at || agora,
      origem: 'costura',
    };
    mudou = true;
  });
  return mudou;
}

async function crtFatSincronizar() {
  if (ehPerfilOficina()) return; // o aparelho da oficina só lê
  await carregarTodosNuvem();    // mesmo motivo da costura: local velho vira "entregue" em massa
  const atuais = crtFatAbertasAgora();
  const local = crtFatTudo();
  const agoraLocal = new Date().toISOString();
  // resgate roda ANTES da comparação: leva que já está em costura sem cobrança nenhuma
  // também é motivo para gravar, mesmo que nada tenha saído do corte neste ciclo.
  const precisa = crtFatResgatarCostura(local, agoraLocal) | !!cstFatAplicar(local, atuais, agoraLocal);
  if (!precisa) return;

  const nuvem = await carregarNuvem(CRT_FAT_KEY);
  if (nuvem === undefined) return; // não deu para ler: nunca grava por cima às cegas
  const base = (nuvem && typeof nuvem === 'object') ? nuvem : {};
  const agora2 = new Date().toISOString();
  // O resgate roda AQUI, sobre a linha do corte que vai ser gravada — é cobrança do cortador,
  // pelo valor do corte. Até 21/08/2026 ele era aplicado na base da COSTURA (e nesta função
  // era jogado fora), o que misturava as duas contas.
  const d0 = { abertas: base.abertas || {}, aPagar: base.aPagar || {},
               pagas: Array.isArray(base.pagas) ? base.pagas : [], sumico: base.sumico };
  // Retrato do "a receber" ANTES do resgate: a leva resgatada (já em costura sem cobrança)
  // também saiu do corte neste ciclo e também vai direto para pagas, ver abaixo.
  const antes = { aPagar: { ...d0.aPagar } };
  const resgatou = crtFatResgatarCostura(d0, agora2);
  const novo = cstFatAplicar(d0, atuais, agora2) || (resgatou ? d0 : null);
  if (!novo) return;
  // Regra da dona (21/09/2026): o cortador é pago quando a leva muda para "Em costura",
  // igual à costureira na entrega. O que sai do corte já entra como pago; só a leva que ela
  // devolveu pelo "desfazer" fica em "a receber" (mesma exceção da costura).
  cstFatPagarNaEntrega(antes, novo, agora2);
  novo.pagas = novo.pagas.slice(0, CST_PAGAS_MAX);
  novo.updated_at = new Date().toISOString();
  saveLocal('vc:' + CRT_FAT_KEY, novo);
  await salvarNuvem(CRT_FAT_KEY, novo, { silencioso: true });
  if (modeloAtual === '__corte__') renderCorte();
}

async function crtFatPagar(id, desfazer) {
  if (ehPerfilOficina()) return;
  const nuvem = await carregarNuvem(CRT_FAT_KEY);
  if (nuvem === undefined) { alert('Sem conexão com a nuvem — tente de novo em instantes.'); return; }
  const d = {
    abertas: (nuvem && nuvem.abertas) || {},
    aPagar:  (nuvem && nuvem.aPagar)  || {},
    pagas:   (nuvem && Array.isArray(nuvem.pagas)) ? nuvem.pagas : [],
  };
  const agora = new Date().toISOString();
  if (desfazer) {
    const i = d.pagas.findIndex(p => p.id === id);
    if (i < 0) return;
    const p = d.pagas.splice(i, 1)[0];
    delete p.pago_em;
    d.aPagar[p.id] = p;
  } else {
    const p = d.aPagar[id];
    if (!p) return;
    delete d.aPagar[id];
    d.pagas.unshift({ ...p, pago_em: agora });
  }
  d.pagas = d.pagas.slice(0, CST_PAGAS_MAX);
  d.updated_at = agora;
  saveLocal('vc:' + CRT_FAT_KEY, d);
  await salvarNuvem(CRT_FAT_KEY, d);
  renderCorte();
}

function renderFaturamentoCorte() {
  const el = document.getElementById('corte-faturamento');
  if (!el) return;

  const agora = cstLevasDe('Em corte').map(l => ({
    nome: l.nome, leva: l.leva, pecas: l.total, unit: crtValorPeca(l.key),
  }));
  agora.forEach(l => { l.valor = Math.round(l.pecas * l.unit * 100) / 100; });

  // "Vem por aí", para o CORTE, é só o tecido em compra: o que está em costura já passou
  // pela mesa dele e não volta.
  const vindo = cstLevasDe('Comprando tecido').map(l => ({
    nome: l.nome, leva: l.leva, pecas: l.total, unit: crtValorPeca(l.key),
  }));
  vindo.forEach(l => { l.valor = Math.round(l.pecas * l.unit * 100) / 100; });
  const totalVindo = vindo.reduce((a, l) => a + l.valor, 0);

  // O mesmo card da aba COSTURA (fatCardHTML), com os rótulos do corte e o valor por peça do
  // CORTE em todos os blocos. Sem "pagar todas": o acerto dele é leva a leva.
  fatTrocarCard(el, fatCardHTML({
    qual: 'corte', titulo: 'FATURAMENTO DO CORTE', cor: '#7C3AED', campo: 'corte',
    d: crtFatTudo(),
    agora: { titulo: 'NA MESA AGORA', rotulo: 'Na mesa agora', icone: 'ti-scissors', cor: '#7C3AED',
             frase: 'É o que está em corte hoje, vira a receber quando a leva sair da mesa.',
             vazio: 'Nada em corte no momento.', itens: agora },
    vindo: { titulo: 'VEM POR AÍ', icone: 'ti-shopping-cart', cor: '#C4A882',
             frase: 'Tecido em compra, pelo valor de <b>corte</b> da peça: previsão do que ele recebe quando chegar à mesa.',
             vazio: 'Nada a caminho no momento.', itens: vindo },
    previsao: { rotulo: 'Tecido em compra', valor: totalVindo },
    pagar: 'crtFatPagar', pagarTudo: '',
  }));
}

// ─── O QUE FOI REALMENTE CORTADO ─────────────────────────────────────────────
// A ficha diz o que foi PEDIDO; o que sai da mesa quase nunca é exatamente isso (rolo
// que rendeu menos, defeito no tecido, encaixe que não fechou).
//
// COMO ELE ANOTA (mudou em 18/08/2026): a caneta, na coluna "Cortado" da ficha IMPRESSA
// (ver gerarFicha). Até aqui havia um campo digitável por tamanho na aba CORTE; ele disse
// que não tem tempo de preencher — corta em pé, com o papel na mesa —, e campo que ninguém
// preenche não fica vazio: fica errado. O app deixou de pedir o número.
//
// O QUE SOBROU AQUI é só LEITURA do que foi anotado ANTES dessa mudança: a linha
// 'corte-realizado' do Supabase ainda pode ter levas pendentes, e elas continuam virando
// histórico quando saem do corte (crtArquivarConcluidas + card JÁ CORTADO). Nada novo
// entra em `levas` — não existe mais caminho de gravação.
//
// Cada rodada de corte era identificada pelo carimbo de entrada em "Em corte"
// (`status_at`/`status2_at`), e é por ele que o registro antigo continua sendo casado.
const CORTE_KEY = 'corte-realizado';

function crtRef(at) { return at || ''; }

function crtTudo() {
  const d = loadLocal('vc:' + CORTE_KEY);
  return (d && typeof d === 'object' && d.levas) ? d : { levas: {} };
}

// 18/08/2026: o cortador NÃO anota mais nada no app — ele preenche a caneta a coluna
// "Cortado" da ficha impressa (ver gerarFicha). Ele corta em pé, com o papel na mesa, e
// nunca parava para digitar no celular; campo que ninguém preenche vira número errado.
// O que ficou aqui é só LEITURA do que já foi anotado antes: `levas` pendentes continuam
// virando linha do histórico quando a leva sai do corte (crtArquivarConcluidas), e o card
// JÁ CORTADO continua mostrando as levas antigas. Nada novo entra em `levas`.

// ─── REGISTRO DO QUE FOI CORTADO ─────────────────────────────────────────────
// Até 14/08/2026 a leva ia para "Em costura" e o que tinha sido cortado ia junto: a ficha
// sumia da aba e ninguém mais sabia quanto realmente havia saído daquela rodada. Aqui,
// quando a leva deixa de estar "Em corte", o que ele anotou vira uma linha de histórico
// em vez de desaparecer.
//
// Mora na MESMA linha do Supabase do que está sendo cortado (`corte-realizado.historico`)
// — sem tabela nova e sem endpoint, que é o que o perfil do cortador consegue alcançar.
const CORTE_HIST_MAX = 200;

function crtHistorico() {
  const h = crtTudo().historico;
  return Array.isArray(h) ? h : [];
}

function crtTotalDe(cores) {
  return Object.values(cores || {})
    .reduce((s, arr) => s + (arr || []).reduce((a, b) => a + (b || 0), 0), 0);
}

// Roda ao abrir a aba e no ciclo de 1 minuto. Grava só quando alguma leva REALMENTE saiu
// do corte — no resto do tempo não toca na nuvem.
async function crtArquivarConcluidas() {
  const dados = crtTudo();
  const sair = [];
  for (const [id, r] of Object.entries(dados.levas || {})) {
    const [key, levaTxt] = id.split('|');
    const saved  = loadLocal('vc:' + key) || {};
    const status = levaTxt === '3' ? saved.status3 : levaTxt === '2' ? saved.status2 : saved.status;
    if (status === 'Em corte') continue; // ainda está na mesa
    const total = crtTotalDe(r.cores);
    sair.push({
      id,
      // Sem nada anotado não vira linha de histórico: só sai da lista de trabalho.
      reg: total ? {
        id:    id + '|' + crtRef(r.ref),
        key,   leva: Number(levaTxt) || 1,
        nome:  saved.nome || (MODELOS[key] && MODELOS[key].nome) || key,
        tamanhos: MODELOS[key] ? tamanhosDe(MODELOS[key]) : [],
        data:  r.data || '',
        cores: r.cores, total,
        arquivado_em: new Date().toISOString(),
      } : null,
    });
  }
  if (!sair.length) return;

  const nuvem = await carregarNuvem(CORTE_KEY);
  if (nuvem === undefined) return; // não deu para ler: tenta de novo no próximo ciclo
  const novo = (nuvem && nuvem.levas) ? nuvem : { levas: {} };
  const hist = Array.isArray(novo.historico) ? novo.historico : [];
  for (const s of sair) {
    delete novo.levas[s.id];
    // Dedup por id: dois aparelhos podem arquivar a mesma leva no mesmo minuto.
    if (s.reg && !hist.some(h => h.id === s.reg.id)) hist.unshift(s.reg);
  }
  novo.historico   = hist.slice(0, CORTE_HIST_MAX);
  novo.updated_at  = new Date().toISOString();
  saveLocal('vc:' + CORTE_KEY, novo);
  await salvarNuvem(CORTE_KEY, novo, { silencioso: true });
  if (modeloAtual === '__corte__') renderCorte();
}

function crtHistoricoHTML() {
  const hist = crtHistorico();
  if (!hist.length) return '';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const dia = h => {
    const d = h.data ? new Date(h.data + 'T12:00:00') : new Date(h.arquivado_em);
    return d.toLocaleDateString('pt-BR');
  };
  return `
    <div class="crt-card crt-card-hist">
      <div class="crt-card-hd">
        <div>
          <div class="crt-nome"><i class="ti ti-checkbox"></i> JÁ CORTADO</div>
          <div class="crt-meta">O que saiu de cada leva que já passou pela mesa. Toque para ver por tamanho.</div>
        </div>
        <div class="crt-big">${hist.length}<span> ${hist.length === 1 ? 'leva' : 'levas'}</span></div>
      </div>
      ${hist.slice(0, 20).map(h => `
        <details class="crt-hist">
          <summary>
            <b>${esc(dia(h))}</b> · ${esc(h.nome)}${h.leva > 1 ? ` (${h.leva}ª leva)` : ''}
            <span class="crt-hist-tot">${h.total} ${h.total === 1 ? 'peça' : 'peças'}</span>
          </summary>
          <div style="overflow-x:auto">
            <table class="crt-tab">
              <thead><tr><th style="text-align:left">Cor</th>
                ${(h.tamanhos || []).map(s => `<th>${esc(s)}</th>`).join('')}
                <th>Tot</th></tr></thead>
              <tbody class="crt-grp">
                ${Object.entries(h.cores || {}).map(([cor, arr]) => `
                  <tr>
                    <td class="crt-cor">${esc(cor)}</td>
                    ${(h.tamanhos || []).map((_, i) => `<td class="crt-c${(arr || [])[i] ? '' : ' crt-zero'}">${(arr || [])[i] || '—'}</td>`).join('')}
                    <td class="crt-c crt-tot">${(arr || []).reduce((a, b) => a + (b || 0), 0)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>`).join('')}
    </div>`;
}

// ─── EM QUE ORDEM CORTAR ─────────────────────────────────────────────────────
// A lista saía do mais parado para o menos parado. "Parado há mais tempo" não é o mesmo
// que "mais urgente": uma leva de um modelo que ninguém está esperando ficava na frente
// de outra que, cortada hoje, faz seis pedidos pagos saírem amanhã.
//
// Duas perguntas, nesta ordem de peso:
//   1. Quanto pedido PAGO está parado esperando esta peça — e quantos desses saem no
//      mesmo dia em que ela for cortada (ela é a ÚNICA coisa que falta neles).
//   2. Quanto o modelo vende (90 dias): o que sempre sai muito não pode ficar parado nem
//      quando por acaso não tem pedido travado na fila de hoje.
//
// ONDE A CONTA RODA: no app da DONA, gravada numa linha do Supabase. A aba do cortador só
// LÊ o resultado. O perfil 'corte' não tem acesso a /api nenhuma (a allowlist do
// functions/api/_middleware.js é vazia de propósito) — ele nunca viu pedido, cliente nem
// faturamento e continua sem ver; o que chega até ele é a ordem e o motivo em uma linha.
const CORTE_PRIO_KEY      = 'corte-prioridade';
const CORTE_VENDAS_DIAS   = 90;
const CORTE_VENDAS_TTL_MS = 12 * 3600 * 1000; // busca pesada: no máximo 2x por dia

// A tarja de prioridade da ficha: a palavra e o número de pedidos esperando aquele
// modelo, e nada mais.
//
// `sozinho`, `dias` e `estrelas` continuam existindo e continuam MANDANDO na ordem
// (ver crtScore) — só não são escritos na tela. Foram até 14/08/2026 e a linha ficou
// comprida demais para quem lê em pé na mesa: quatro informações onde uma decide.
// Não apagar esses campos achando que viraram código morto.
// `verbo` é a ORDEM da aba onde a tarja aparece ("CORTAR PRIMEIRO" / "COSTURAR PRIMEIRO") —
// em vermelho, junto de PRIORIDADE, porque é a única linha da tela que manda fazer uma coisa
// antes da outra. Quantos pedidos esperam vai em PRETO logo depois: é o motivo, não a ordem,
// e em vermelho também a frase inteira vira uma mancha só e nada salta.
function crtMotivoHTML(p, verbo) {
  if (!p || !p.pedidos) return ''; // sem ninguém na fila não há o que anunciar
  const n = p.pedidos === 1 ? '1 pedido esperando' : `${p.pedidos} pedidos esperando`;
  return `<div class="crt-motivo"><b>PRIORIDADE · ${verbo || 'CORTAR PRIMEIRO'}</b>`
       + `<span class="crt-motivo-n">${n} este modelo</span></div>`;
}

function crtPrioridade() {
  const d = loadLocal('vc:' + CORTE_PRIO_KEY);
  return (d && typeof d === 'object') ? d : {};
}

// Pedidos pagos que não podem sair, agrupados pela peça que falta.
// `sozinho` = pedidos em que ESTA peça é a única coisa faltando: cortou, o pedido sai.
function crtCalcularTravados() {
  const out = {};
  for (const p of window._pedidosPendentes || []) {
    const chaves = new Set((p.faltas || []).map(f => f.key));
    if (!chaves.size) continue;
    const idade = diasDesde(p.data);
    chaves.forEach(k => {
      const o = out[k] || (out[k] = { pedidos: 0, sozinho: 0, dias: 0 });
      o.pedidos++;
      if (chaves.size === 1) o.sozinho++;
      if (idade > o.dias) o.dias = idade;
    });
  }
  return out;
}

// A venda de um CONJUNTO é venda das peças dele: sem isto a Calça Boho apareceria como
// modelo fraco enquanto o Conjunto Boho (que é quem a Shopify vende) leva o volume todo.
function crtVendasPorPeca(porModelo) {
  const out = {};
  for (const [k, un] of Object.entries(porModelo || {})) {
    const pecas = CONJUNTO_PECAS[k];
    if (pecas && pecas.length) pecas.forEach(pk => { out[pk] = (out[pk] || 0) + un; });
    else out[k] = (out[k] || 0) + un;
  }
  return out;
}

// Estrelas comparando com o campeão da própria loja, não com uma tabela fixa de unidades:
// o que é "vender muito" muda com o tamanho da operação e com a estação.
function crtEstrelas(un, maxUn) {
  if (!un || !maxUn) return 0;
  const p = un / maxUn;
  return p >= 0.5 ? 3 : p >= 0.2 ? 2 : p >= 0.05 ? 1 : 0;
}

// Os pesos são a regra de negócio, escrita à mão de propósito para dar para explicar a
// ordem olhando a tela: um pedido que sai SÓ com esta peça vale mais que um que ainda
// depende de outra; atraso conta até 30 dias (dali para cima já é tudo igualmente grave);
// e o campeão de vendas sobe mesmo sem ninguém na fila.
function crtScore(t, estrelas) {
  return (t.sozinho || 0) * 10
       + (t.pedidos || 0) * 4
       + Math.min(t.dias || 0, 30) * 1.5
       + estrelas * 6;
}

// Junta os dois sinais para um modelo. Usada no render (leitura) e na gravação.
function crtPrioridadeDe(key, prio) {
  const t   = (prio.travados && prio.travados[key]) || { pedidos: 0, sozinho: 0, dias: 0 };
  const un  = (prio.vendas && prio.vendas[key]) || 0;
  const est = crtEstrelas(un, prio.vendas_max || 0);
  return { ...t, unidades: un, estrelas: est, score: crtScore(t, est) };
}

let _crtVendasBusca = null; // evita duas buscas simultâneas no mesmo carregamento

// Busca o volume de vendas, no máximo de 12 em 12 horas. Falha de rede não derruba nada:
// a prioridade continua valendo só com os pedidos travados.
async function crtBuscarVendas(prio) {
  const fresco = prio.vendas_em && (Date.now() - Date.parse(prio.vendas_em) < CORTE_VENDAS_TTL_MS);
  if (fresco || _crtVendasBusca) return null;
  _crtVendasBusca = (async () => {
    try {
      const r = await fetch('/api/shopify-orders?vendas=' + CORTE_VENDAS_DIAS);
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || !j.por_modelo) return null;
      const vendas = crtVendasPorPeca(j.por_modelo);
      return { vendas, vendas_max: Math.max(0, ...Object.values(vendas)), vendas_em: new Date().toISOString() };
    } catch (e) { return null; }
    finally { _crtVendasBusca = null; }
  })();
  return _crtVendasBusca;
}

// Roda no ciclo de 1 minuto do app da dona. Só grava quando o número muda de verdade —
// senão seriam 1.440 gravações por dia numa linha que quase sempre está igual.
async function crtSincronizarPrioridade() {
  if (ehPerfilOficina()) return;
  if (!(window._shopifyDetalhados || []).length) return; // sem pedidos carregados não há o que ordenar

  // _pedidosPendentes é subproduto do card "Prontos para Envio". Fora do INÍCIO ele fica
  // velho, então a conta é refeita aqui (renderiza em painel escondido, sem efeito visível
  // e sem gravar nada).
  if (modeloAtual !== '__dashboard__') { try { renderProntosParaEnvio(); } catch (e) {} }

  const prio  = crtPrioridade();
  const novo  = { ...prio, travados: crtCalcularTravados() };
  const v     = await crtBuscarVendas(prio);
  if (v) Object.assign(novo, v);
  novo.atualizado_em = new Date().toISOString();

  const mesmo = k => JSON.stringify(prio[k]) === JSON.stringify(novo[k]);
  if (mesmo('travados') && mesmo('vendas')) return;

  saveLocal('vc:' + CORTE_PRIO_KEY, novo);
  // salvarNuvemREST e não salvarNuvem: esta linha é um retrato recalculado o tempo todo,
  // guardar 25 versões dela no histórico só empurraria para fora as versões que importam.
  await salvarNuvemREST(CORTE_PRIO_KEY, novo, { silencioso: true });
  if (modeloAtual === '__corte__') renderCorte();
}

// ─── O MOLDE ATUALIZADO NA MÃO DO CORTADOR ───────────────────────────────────
// Pedido da Bárbara (29/08/2026): a modelista subia o molde novo na aba MODELAGEM e
// DEPOIS mandava o mesmo arquivo no WhatsApp, porque o cortador não tinha como chegar
// nele. Agora cada ficha da aba CORTE tem o botão do molde: ele imprime o desenho e as
// medidas, ou baixa o arquivo da Audaces, direto do sistema.
//
// DUAS LISTAS, UM CASAMENTO. A CONFECÇÃO é a lista fixa do data.js ('macacao-amplo');
// a MODELAGEM é a lista do Supabase, escrita pela modelista ("Macacão Amplo"). Nada liga
// as duas, então aqui o casamento é por NOME e o resultado fica guardado: no primeiro
// acerto o vínculo vai para a nuvem e ninguém mais depende do palpite.
const MOLDE_VINCULO_KEY = 'corte-molde';   // { vinculos: { 'macacao-amplo': 390007 } }
const MOLDE_LISTA_TTL   = 5 * 60 * 1000;   // a modelista sobe molde novo, não a cada minuto
let _moldeLista   = null;   // [{ id, title, temArquivo, versao, atualizadoEm, croquiKey }]
let _moldeListaEm = 0;
let _moldeBuscando = false;
let _moldeAberto  = null;   // { key, nome, projetoId, det } do que está no modal

// `esc` no resto do arquivo é local de cada render; esta seção tem a sua.
const moldeEsc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

const moldeNorm = s => String(s == null ? '' : s)
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const moldeData = iso => {
  if (!iso) return '';
  const t = new Date(iso);
  return isNaN(t.getTime()) ? '' : t.toLocaleDateString('pt-BR');
};
const moldeDataHora = iso => {
  if (!iso) return '';
  const t = new Date(iso);
  return isNaN(t.getTime()) ? ''
    : `${t.toLocaleDateString('pt-BR')} ${t.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};

function moldeVinculos() {
  const d = loadLocal('vc:' + MOLDE_VINCULO_KEY);
  return (d && typeof d === 'object' && d.vinculos) ? d.vinculos : {};
}

// Lê a nuvem antes de gravar: o vínculo pode ter sido feito no aparelho do corte enquanto
// a dona mexia no computador, e gravar o mapa local por cima apagaria o outro.
async function moldeGravarVinculo(key, projetoId) {
  const naNuvem = await carregarNuvem(MOLDE_VINCULO_KEY);
  const vinculos = { ...((naNuvem && naNuvem.vinculos) || {}), ...moldeVinculos() };
  if (projetoId) vinculos[key] = projetoId; else delete vinculos[key];
  const dados = { vinculos };
  saveLocal('vc:' + MOLDE_VINCULO_KEY, dados);
  // salvarNuvemREST e não salvarNuvem: é um mapa de apontamentos, não vale versão no
  // histórico — e o perfil 'corte' precisa conseguir gravar (grava direto no Supabase).
  await salvarNuvemREST(MOLDE_VINCULO_KEY, dados);
}

// Casa pelo NOME, e só quando não há dúvida. Exato primeiro; depois palavras em comum,
// com um vencedor único e folgado. Empate ou parecença fraca NÃO viram vínculo: molde
// errado na mesa é pior do que molde nenhum — ele corta o tecido inteiro em cima dele.
function moldeAuto(nome, lista) {
  const alvo = moldeNorm(nome);
  if (!alvo || !Array.isArray(lista)) return null;

  const exatos = lista.filter(m => moldeNorm(m.title) === alvo);
  if (exatos.length === 1) return exatos[0];
  if (exatos.length > 1) return null;

  const palavras = t => new Set(moldeNorm(t).split(' ').filter(p => p.length > 2));
  const alvoP = palavras(nome);
  if (!alvoP.size) return null;

  let melhor = null, melhorNota = 0, empatado = false;
  for (const m of lista) {
    const mP = palavras(m.title);
    if (!mP.size) continue;
    let comuns = 0;
    mP.forEach(p => { if (alvoP.has(p)) comuns++; });
    const nota = comuns / Math.max(alvoP.size, mP.size);
    if (nota > melhorNota) { melhorNota = nota; melhor = m; empatado = false; }
    else if (nota === melhorNota && nota > 0) empatado = true;
  }
  return (!empatado && melhorNota >= 0.6) ? melhor : null;
}

// Vínculo salvo > palpite pelo nome. Devolve o projeto da MODELAGEM, ou null.
function moldeProjetoDe(key) {
  if (!_moldeLista) return null;
  const id = moldeVinculos()[key];
  if (id) return _moldeLista.find(m => String(m.id) === String(id)) || null;
  const def = MODELOS[key];
  const saved = loadLocal('vc:' + key) || {};
  return moldeAuto(saved.nome || (def && def.nome) || '', _moldeLista);
}

// Busca a lista uma vez (e no máximo de 5 em 5 minutos). Quando ela chega, a aba CORTE é
// redesenhada: é o que faz o selo "MOLDE V3" aparecer nas fichas sem o cortador tocar em nada.
async function moldeCarregarLista(forcar) {
  if (_moldeBuscando) return _moldeLista;
  if (!forcar && _moldeLista && Date.now() - _moldeListaEm < MOLDE_LISTA_TTL) return _moldeLista;
  _moldeBuscando = true;
  try {
    const res = await fetch('/api/molde');
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    const primeiraVez = !_moldeLista;
    _moldeLista = data.moldes || [];
    _moldeListaEm = Date.now();
    if (primeiraVez && modeloAtual === '__corte__') renderCorte();
    return _moldeLista;
  } catch (e) {
    _moldeListaEm = Date.now(); // erro também espera o TTL: sem isso vira 1 requisição por render
    return _moldeLista;
  } finally {
    _moldeBuscando = false;
  }
}

// Selo do molde na ficha da aba CORTE, ao lado do "Abrir ficha": é ali que o cortador olha
// antes de cortar, e no canto de cima (letra de 10px) ele passava batido (06/10/2026).
// Antes da lista chegar não promete nada.
function moldeSeloHTML(key) {
  const p = moldeProjetoDe(key);
  const selo = (titulo, valor, extra) =>
    `<div class="crt-molde-selo${extra || ''}"><small>${titulo}</small><b>${valor}</b></div>`;
  if (!p) return _moldeLista ? selo('Molde', 'NÃO VINCULADO', ' crt-molde-sem') : '';
  if (!p.temArquivo) return selo('Molde', 'SEM ARQUIVO', ' crt-molde-sem');
  return selo('Última versão do molde',
    `V${p.versao}${p.atualizadoEm ? ' · ' + moldeEsc(moldeData(p.atualizadoEm)) : ''}`);
}

function moldeFechar() {
  _moldeAberto = null;
  const m = document.getElementById('modal-molde');
  if (m) m.style.display = 'none';
}

function moldeCorpo(html) {
  const el = document.getElementById('molde-corpo');
  if (el) el.innerHTML = html;
}

async function crtAbrirMolde(key) {
  const def = MODELOS[key];
  const saved = loadLocal('vc:' + key) || {};
  const nome = saved.nome || (def && def.nome) || key;
  _moldeAberto = { key, nome, projetoId: null, det: null };

  const modal = document.getElementById('modal-molde');
  if (modal) modal.style.display = 'flex';
  document.getElementById('molde-titulo').textContent = nome;
  moldeCorpo('<div style="font-size:13px;color:var(--text-ter);padding:8px 0">Procurando o molde…</div>');

  await moldeCarregarLista();
  if (!_moldeAberto || _moldeAberto.key !== key) return; // fechou ou trocou enquanto carregava
  if (!_moldeLista) {
    moldeCorpo('<div style="font-size:13px;color:#dc2626">Não consegui falar com o sistema agora. Tente de novo em instantes.</div>');
    return;
  }
  const p = moldeProjetoDe(key);
  if (!p) { moldeRenderEscolha(key); return; }
  await moldeCarregarDetalhe(key, p.id);
}

async function moldeCarregarDetalhe(key, projetoId) {
  moldeCorpo('<div style="font-size:13px;color:var(--text-ter);padding:8px 0">Abrindo o molde…</div>');
  try {
    const res = await fetch('/api/molde?id=' + encodeURIComponent(projetoId));
    const det = await res.json();
    if (det.erro) throw new Error(det.erro);
    if (!_moldeAberto || _moldeAberto.key !== key) return;
    _moldeAberto.projetoId = projetoId;
    _moldeAberto.det = det;
    moldeRenderDetalhe();
  } catch (e) {
    moldeCorpo(`<div style="font-size:13px;color:#dc2626">Não consegui abrir o molde: ${moldeEsc(e.message)}</div>`);
  }
}

// Lista de projetos para ele apontar qual é o molde deste modelo. Aparece quando o nome
// não casou sozinho, e pelo link "não é este?" quando casou errado.
function moldeRenderEscolha(key) {
  const lista = (_moldeLista || []).slice().sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  const atual = moldeVinculos()[key];
  moldeCorpo(`
    <div style="font-size:12px;color:var(--text-sec);margin-bottom:10px">
      Qual pasta da MODELAGEM é o molde de <b>${moldeEsc(_moldeAberto.nome)}</b>?
      A escolha fica salva — na próxima vez o botão abre direto.
    </div>
    <input id="molde-busca" placeholder="Filtrar pelo nome…" oninput="moldeFiltrarEscolha()"
      style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:13px;margin-bottom:8px">
    <div id="molde-escolha-lista" style="border:1px solid var(--border);border-radius:8px;max-height:46vh;overflow-y:auto">
      ${lista.map(m => `
        <div class="molde-op" data-nome="${moldeEsc(moldeNorm(m.title))}"
             onclick="moldeEscolher('${moldeEsc(key)}',${m.id})"
             style="display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--border);cursor:pointer;font-size:13px${String(m.id) === String(atual) ? ';font-weight:700' : ''}">
          <i class="ti ti-folder" style="color:var(--gold-dark)"></i>
          <span style="flex:1">${moldeEsc(m.title)}</span>
          <span style="font-size:10px;color:var(--text-ter);white-space:nowrap">${m.temArquivo ? 'V' + m.versao + ' · ' + moldeEsc(moldeData(m.atualizadoEm)) : 'sem arquivo'}</span>
        </div>`).join('') || '<div style="padding:12px;font-size:12px;color:var(--text-ter)">Nenhuma pasta na aba MODELAGEM ainda.</div>'}
    </div>`);
}

function moldeFiltrarEscolha() {
  const q = moldeNorm((document.getElementById('molde-busca') || {}).value || '');
  document.querySelectorAll('#molde-escolha-lista .molde-op').forEach(el => {
    el.style.display = (!q || (el.dataset.nome || '').includes(q)) ? '' : 'none';
  });
}

async function moldeEscolher(key, projetoId) {
  await moldeCarregarDetalhe(key, projetoId);
  moldeGravarVinculo(key, projetoId).then(() => {
    if (modeloAtual === '__corte__') renderCorte(); // o selo da ficha passa a mostrar a versão
  }).catch(() => {});
  if (modeloAtual === key) arqRender(key); // escolhido pela aba ARQUIVOS: ela já mostra a pasta
}

// ─── ABA ARQUIVOS DO MODELO (CONFECÇÃO) ─────────────────────────────────────
// Croqui, arquivo da Audaces e medidas saem da pasta do modelo na aba MODELAGEM, pelo mesmo
// vínculo que a aba CORTE usa (moldeProjetoDe). Antes a aba guardava upload só no navegador
// de quem subiu e o DXF nem era salvo: no Top Básico, em 29/09/2026, a dona abriu e não viu
// nada, com croqui e dois arquivos Audaces na MODELAGEM. Upload feito aqui vai para a mesma
// pasta, então as duas abas mostram sempre a mesma coisa.
let _arqDet = { key: null, projetoId: null, det: null };
const arqUrl = k => '/api/modelagem-storage?key=' + encodeURIComponent(k);

async function arqRender(key) {
  const box = document.getElementById('arq-modelagem');
  if (!box) return;
  if (_arqDet.key !== key) {
    _arqDet = { key, projetoId: null, det: null };
    box.innerHTML = '<div class="card"><div style="font-size:12px;color:var(--text-ter);padding:8px">Buscando a pasta na MODELAGEM…</div></div>';
  }
  await moldeCarregarLista();
  if (modeloAtual !== key) return; // trocou de modelo enquanto buscava
  if (!_moldeLista) {
    box.innerHTML = '<div class="card"><div style="font-size:12px;color:#dc2626;padding:8px">Não consegui falar com a MODELAGEM agora. Abra o modelo de novo em instantes.</div></div>';
    return;
  }
  const p = moldeProjetoDe(key);
  if (!p) {
    box.innerHTML = `<div class="card">
      <div class="card-header"><div class="card-title"><i class="ti ti-folder-question"></i> PASTA NA MODELAGEM</div></div>
      <div style="font-size:12px;color:var(--text-sec);padding:4px 2px 10px">Este modelo ainda não está ligado a uma pasta da aba MODELAGEM, então não tem croqui, molde nem medidas para mostrar.</div>
      <button class="btn-outline" onclick="crtAbrirMolde('${moldeEsc(key)}')"><i class="ti ti-link"></i> Escolher a pasta</button>
    </div>`;
    return;
  }
  try {
    const res = await fetch('/api/molde?id=' + encodeURIComponent(p.id), { cache: 'no-store' });
    const det = await res.json();
    if (det.erro) throw new Error(det.erro);
    if (modeloAtual !== key) return;
    _arqDet = { key, projetoId: p.id, det };
    box.innerHTML = arqHTML(key, det);
  } catch (e) {
    box.innerHTML = `<div class="card"><div style="font-size:12px;color:#dc2626;padding:8px">Não consegui abrir a pasta da MODELAGEM: ${moldeEsc(e.message)}</div></div>`;
  }
}

// Medidas preenchidas por linha e tamanho. "Completa" = toda linha tem os 5 tamanhos que a
// loja vende (PP a GG), o mesmo critério para publicar a tabela na loja.
function arqStatusMedidas(medidas) {
  const m = medidas || {};
  const linhas = Object.keys(m).filter(k => k !== '__obs')
    .filter(n => Object.values(m[n] || {}).some(v => (v ?? '').toString().trim()));
  const faltando = [];
  linhas.forEach(n => ['PP', 'P', 'M', 'G', 'GG'].forEach(t => {
    if (!((m[n] || {})[t] ?? '').toString().trim()) faltando.push(n + ' ' + t);
  }));
  return { linhas, faltando, completa: linhas.length > 0 && !faltando.length };
}

function arqHTML(key, d) {
  const arq = d.arquivos || [];
  const croquis = d.croquis || [];
  const med = d.medidas || {};
  const st = arqStatusMedidas(med);
  // PP a GG sempre aparecem (a coluna vazia é justamente o que falta); G1 só se tiver valor.
  const cols = MDL_TAMANHOS.filter(t => ['PP', 'P', 'M', 'G', 'GG'].includes(t) || st.linhas.some(n => ((med[n] || {})[t] ?? '').toString().trim()));
  const consumo = d.consumo || {};
  const seloMed = !st.linhas.length
    ? '<span class="badge" style="background:#fee2e2;color:#b91c1c">SEM MEDIDAS</span>'
    : st.completa ? '<span class="badge" style="background:#dcfce7;color:#15803d">COMPLETA</span>'
    : `<span class="badge" style="background:#fef3c7;color:#b45309">FALTAM ${st.faltando.length}</span>`;
  const botaoSubir = (tipo, accept, rotulo) => `
    <label class="btn-outline arq-subir" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
      <i class="ti ti-upload"></i> <span>${rotulo}</span>
      <input type="file" accept="${accept}" style="display:none" onchange="arqSubir(this,'${tipo}')">
    </label>`;

  return `
  <div class="card">
    <div class="card-header" style="flex-wrap:wrap;gap:8px">
      <div class="card-title"><i class="ti ti-folder"></i> PASTA NA MODELAGEM · ${moldeEsc(d.projeto.title)}</div>
      <div style="display:flex;gap:12px;font-size:11px">
        <span class="dash-link" onclick="arqAbrirNaModelagem(${Number(d.projeto.id)})">abrir na MODELAGEM</span>
        <span class="dash-link" onclick="crtAbrirMolde('${moldeEsc(key)}')">não é esta pasta?</span>
      </div>
    </div>
  </div>

  <div class="card">
    <div class="card-header"><div class="card-title"><i class="ti ti-pencil"></i> CROQUI TÉCNICO</div>${botaoSubir('croqui', '.jpg,.jpeg,.png', 'Subir croqui')}</div>
    ${croquis.length ? `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px">
        ${croquis.map((c, i) => `
          <a href="${arqUrl(c.fileKey)}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit">
            <img src="${arqUrl(c.fileKey)}" loading="lazy" alt="${moldeEsc(c.name || 'croqui')}"
                 style="width:100%;height:260px;object-fit:contain;border:1px solid var(--border);border-radius:10px;background:#fff">
            <div style="font-size:10px;color:var(--text-ter);margin-top:4px">${i === 0 ? 'FRENTE · ' : i === 1 ? 'COSTAS · ' : ''}${moldeEsc(moldeData(c.createdAt))}</div>
          </a>`).join('')}
      </div>
      <div style="font-size:10px;color:var(--text-ter);margin-top:6px">A ficha técnica usa o 1º como frente e o 2º como costas.</div>`
    : '<div style="font-size:12px;color:#b45309;padding:4px 2px">Sem croqui nesta pasta ainda.</div>'}
  </div>

  <div class="card">
    <div class="card-header"><div class="card-title"><i class="ti ti-vector-triangle"></i> MOLDE AUDACES</div>${botaoSubir('audaces', '.adsx,.ads,.dxf,.plt,.ait,.zip', 'Subir arquivo')}</div>
    ${arq.length ? arq.map(a => `
      <div class="file-row">
        <div class="file-info">
          <div class="file-icon"><i class="ti ti-vector-triangle" style="color:var(--vc-areia-escura)"></i></div>
          <div><div class="file-name">${moldeEsc(a.name)}</div><div class="file-meta">${moldeEsc(moldeDataHora(a.createdAt))}${a.size ? ' · ' + Math.round(a.size / 1024) + ' KB' : ''}</div></div>
        </div>
        <div class="file-actions">
          <span class="badge"${a.atual ? ' style="background:var(--gold-dark);color:#fff"' : ''}>V${a.versao}${a.atual ? ' ATUAL' : ''}</span>
          <a class="btn-outline" href="${arqUrl(a.fileKey)}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit"><i class="ti ti-download"></i> Baixar</a>
        </div>
      </div>`).join('')
    : '<div style="font-size:12px;color:#b45309;padding:4px 2px">A modelista ainda não subiu o arquivo da Audaces nesta pasta.</div>'}
  </div>

  <div class="card">
    <div class="card-header"><div class="card-title"><i class="ti ti-ruler-measure"></i> MEDIDAS DA PEÇA</div>${seloMed}</div>
    ${st.linhas.length ? `
      <div style="overflow-x:auto"><table style="width:100%;font-size:12px;border-collapse:collapse">
        <thead><tr><th style="text-align:left;padding:6px">Medida</th>${cols.map(t => `<th style="padding:6px">${t}</th>`).join('')}</tr></thead>
        <tbody>${st.linhas.map(n => `<tr style="border-top:1px solid var(--border)"><td style="text-align:left;font-weight:600;padding:6px">${moldeEsc(n)}</td>${cols.map(t => {
          const v = ((med[n] || {})[t] ?? '').toString().trim();
          return `<td style="text-align:center;padding:6px${v ? '' : ';background:#fef3c7'}">${v ? moldeEsc(v) : '—'}</td>`;
        }).join('')}</tr>`).join('')}</tbody>
      </table></div>
      ${st.faltando.length ? `<div style="font-size:11px;color:#b45309;margin-top:6px">Falta ${moldeEsc(st.faltando.join(', '))}. Sem a grade PP a GG completa a tabela não vai para a loja.</div>` : ''}`
    : '<div style="font-size:12px;color:#b91c1c;padding:4px 2px">Nenhuma medida preenchida. Quem preenche é a modelista, na aba MODELAGEM.</div>'}
    ${((consumo.larguraTecido || '').trim() || (consumo.consumoPorPeca || '').trim()) ? `<div style="font-size:11px;color:var(--text-sec);margin-top:8px">
      ${(consumo.larguraTecido || '').trim() ? 'Largura do tecido <b>' + moldeEsc(consumo.larguraTecido) + '</b>. ' : ''}
      ${(consumo.consumoPorPeca || '').trim() ? 'Consumo por peça na modelagem <b>' + moldeEsc(consumo.consumoPorPeca) + '</b>.' : ''}</div>` : ''}
  </div>`;
}

async function arqSubir(input, tipo) {
  const f = input.files && input.files[0];
  const { key, projetoId } = _arqDet;
  if (!f || !projetoId) return;
  const lbl = input.closest('label');
  const txt = lbl && lbl.querySelector('span');
  const rotulo = txt ? txt.textContent : '';
  if (lbl) lbl.style.pointerEvents = 'none';
  if (txt) txt.textContent = 'Enviando…';
  try {
    const form = new FormData();
    form.append('projectId', String(projetoId));
    form.append('tipo', tipo);
    form.append('file', f);
    const res = await fetch('/api/modelagem-upload', { method: 'POST', body: form });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || r.erro) throw new Error(r.erro || ('HTTP ' + res.status));
    _moldeListaEm = 0; // a versão do molde mudou: o selo da aba CORTE tem de ver
    _arqDet.key = null;
    if (modeloAtual === key) arqRender(key);
  } catch (e) {
    alert('Não deu para enviar o arquivo: ' + (e.message || 'erro'));
    if (txt) txt.textContent = rotulo;
    if (lbl) lbl.style.pointerEvents = '';
    input.value = '';
  }
}

function arqAbrirNaModelagem(id) {
  abrirModelagem(null);
  mdlAbrirDetalhe(id);
}

// Endereço dos croquis da pasta do modelo, na ordem da tela (1º frente, 2º costas).
async function arqCroquisDoModelo(key) {
  try {
    if (_arqDet.key === key && _arqDet.det) return (_arqDet.det.croquis || []).map(c => arqUrl(c.fileKey));
    await moldeCarregarLista();
    const p = moldeProjetoDe(key);
    if (!p) return [];
    const det = await (await fetch('/api/molde?id=' + encodeURIComponent(p.id))).json();
    return (det.croquis || []).map(c => arqUrl(c.fileKey));
  } catch (_) { return []; }
}

function moldeRenderDetalhe() {
  const a = _moldeAberto;
  if (!a || !a.det) return;
  const d = a.det;
  const arq = d.arquivos || [];
  const atual = arq[0] || null;
  const imagens = [...(d.croquis || []), ...(d.fotos || [])];
  const pendentes = (d.alteracoes || []).filter(x => x.status === 'pending');
  const consumo = d.consumo || {};
  const urlArq = k => '/api/modelagem-storage?key=' + encodeURIComponent(k);

  moldeCorpo(`
    <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <span style="font-size:13px;font-weight:700">${moldeEsc(d.projeto.title)}</span>
      <span class="dash-link" style="font-size:11px" onclick="moldeRenderEscolha('${moldeEsc(a.key)}')">não é este molde?</span>
    </div>

    ${atual
      ? `<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px">
           <div style="font-size:10px;font-weight:800;letter-spacing:.08em;color:var(--text-ter)">ARQUIVO DO MOLDE</div>
           <div style="display:flex;align-items:center;gap:8px;margin-top:5px;flex-wrap:wrap">
             <span style="font-size:11px;font-weight:700;border-radius:4px;padding:1px 7px;background:var(--gold-dark);color:#fff">V${atual.versao}</span>
             <span style="font-size:12px;flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${moldeEsc(atual.name)}</span>
             <span style="font-size:10px;color:var(--text-ter)">${moldeEsc(moldeDataHora(atual.createdAt))}</span>
           </div>
           <a href="${urlArq(atual.fileKey)}" target="_blank" rel="noopener"
              class="btn-outline" style="display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:6px 12px;margin-top:8px;text-decoration:none;color:inherit">
             <i class="ti ti-download"></i> Baixar arquivo do molde
           </a>
           ${arq.length > 1 ? `<div style="font-size:10px;color:var(--text-ter);margin-top:6px">Versões anteriores: ${arq.slice(1).map(x => 'V' + x.versao + ' (' + moldeEsc(moldeData(x.createdAt)) + ')').join(' · ')}</div>` : ''}
         </div>`
      : `<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px;font-size:12px;color:var(--text-sec)">
           A modelista ainda não subiu arquivo de molde nesta pasta.
         </div>`}

    ${pendentes.length ? `
      <div style="border:1px solid #b45309;border-radius:8px;padding:10px 12px;margin-bottom:10px">
        <div style="font-size:10px;font-weight:800;letter-spacing:.08em;color:#b45309">ALTERAÇÃO AINDA PENDENTE</div>
        ${pendentes.map(x => `<div style="font-size:12px;margin-top:4px">• ${moldeEsc(x.description)}</div>`).join('')}
      </div>` : ''}

    ${imagens.length ? `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-bottom:10px">
        ${imagens.slice(0, 6).map(i => `<img src="${urlArq(i.fileKey)}" loading="lazy"
            style="width:100%;height:110px;object-fit:contain;border:1px solid var(--border);border-radius:8px;background:#fff">`).join('')}
      </div>` : ''}

    <div style="font-size:11px;color:var(--text-sec);margin-bottom:12px">
      ${(consumo.larguraTecido || '').trim() ? 'Largura do tecido: <b>' + moldeEsc(consumo.larguraTecido) + '</b>. ' : ''}
      ${(consumo.consumoPorPeca || '').trim() ? 'Consumo por peça: <b>' + moldeEsc(consumo.consumoPorPeca) + '</b>.' : ''}
    </div>

    <button class="btn-primary" style="width:100%;padding:11px;font-size:14px" onclick="moldeImprimir()">
      <i class="ti ti-printer"></i> Imprimir molde
    </button>
    <div style="font-size:11px;color:var(--text-ter);margin-top:6px;text-align:center">
      Sai o desenho, as medidas e o que mudou — em preto e branco, sem fundo colorido.
    </div>`);
}

// A folha do molde. Mesma regra de tinta da ficha técnica: nada de fundo cheio, só traço.
// Vai o que dá para pôr no papel — desenho, medidas, alterações e consumo. O arquivo da
// Audaces não se imprime aqui (é projeto de CAD): ele desce pelo botão de baixar.
function moldeImprimir() {
  const a = _moldeAberto;
  if (!a || !a.det) return;
  const d = a.det;
  const arq = d.arquivos || [];
  const atual = arq[0] || null;
  const consumo = d.consumo || {};
  const hoje = new Date().toLocaleDateString('pt-BR');
  const org = location.origin;
  const urlArq = k => org + '/api/modelagem-storage?key=' + encodeURIComponent(k);

  // Colunas da tabela: a grade padrão primeiro, e depois qualquer tamanho fora dela que a
  // modelista tenha usado — senão a medida existe no sistema e some do papel.
  const linhas = Object.keys(d.medidas || {}).filter(k => k !== '__obs')
    .map(nome => ({ nome, valores: d.medidas[nome] || {} }))
    .filter(l => Object.values(l.valores).some(v => (v ?? '').toString().trim()));
  const extras = [];
  linhas.forEach(l => Object.keys(l.valores).forEach(t => {
    if (!MDL_TAMANHOS.includes(t) && !extras.includes(t) && (l.valores[t] ?? '').toString().trim()) extras.push(t);
  }));
  const cols = MDL_TAMANHOS.concat(extras)
    .filter(t => linhas.some(l => (l.valores[t] ?? '').toString().trim()));

  const medidasHtml = linhas.length ? `
    <div class="sec">
      <div class="sec-hd">MEDIDAS DA PEÇA</div>
      <table class="tab">
        <thead><tr><th style="text-align:left">Medida</th>${cols.map(t => `<th>${moldeEsc(t)}</th>`).join('')}</tr></thead>
        <tbody>
          ${linhas.map(l => `<tr><td style="text-align:left;font-weight:600">${moldeEsc(l.nome)}</td>${cols.map(t => `<td>${moldeEsc((l.valores[t] ?? '').toString().trim() || '—')}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
      ${(d.medidas.__obs || '').toString().trim() ? `<div class="obs">${moldeEsc(d.medidas.__obs)}</div>` : ''}
    </div>` : '';

  const alt = d.alteracoes || [];
  const alteracoesHtml = alt.length ? `
    <div class="sec">
      <div class="sec-hd">ALTERAÇÕES DESTA MODELAGEM</div>
      <table class="tab">
        <thead><tr><th style="width:52px">Versão</th><th style="text-align:left">O que mudou</th><th style="width:88px">Situação</th></tr></thead>
        <tbody>
          ${alt.map(x => `<tr>
            <td>${moldeEsc(x.version || '')}</td>
            <td style="text-align:left">${moldeEsc(x.description || '')}</td>
            <td>${x.status === 'done' ? 'Feita' : 'PENDENTE'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '';

  const imagens = [
    ...(d.croquis || []).map(c => ({ ...c, rotulo: 'Croqui' })),
    ...(d.fotos   || []).map(f => ({ ...f, rotulo: 'Foto' })),
  ];
  const imagensHtml = imagens.length ? `
    <div class="sec">
      <div class="sec-hd">DESENHO</div>
      <div class="img-grid">
        ${imagens.map(i => `
          <div class="img-cell">
            <img src="${urlArq(i.fileKey)}">
            <div class="img-cap">${moldeEsc(i.rotulo)}${i.name ? ' — ' + moldeEsc(i.name) : ''}</div>
          </div>`).join('')}
      </div>
    </div>` : '<div class="sec"><div class="vazio">Nenhum croqui ou foto nesta pasta da MODELAGEM.</div></div>';

  const infos = [
    ['Modelo na confecção', a.nome],
    ['Pasta na modelagem', d.projeto.title],
    ['Versão do molde', atual ? `V${atual.versao} · ${moldeDataHora(atual.createdAt)}` : 'sem arquivo enviado'],
    ['Largura do tecido', (consumo.larguraTecido || '').trim() || '—'],
    ['Consumo por peça', (consumo.consumoPorPeca || '').trim() || '—'],
  ];

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><title>Molde — ${moldeEsc(d.projeto.title)}</title>
<style>
  /* Pouca tinta, mesma regra da ficha técnica (ver gerarFicha): nenhum fundo cheio nem cor
     forte — esta folha sai na impressora do cortador. Só traço preto e caixa alta. */
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Arial,sans-serif;color:#000;background:#fff;font-size:12px}
  .header{padding:16px 28px 12px;border-bottom:3px solid #000;display:flex;justify-content:space-between;align-items:flex-end}
  .brand{font-size:8px;font-weight:700;letter-spacing:.18em;color:#555;margin-bottom:5px;text-transform:uppercase}
  .titulo{font-size:26px;font-weight:900;letter-spacing:.06em;line-height:1}
  .header-meta{text-align:right;font-size:10px;color:#555;line-height:1.9}
  .header-meta strong{color:#000;font-weight:800}
  .strip{border-bottom:1px solid #000;padding:10px 28px;display:flex;gap:26px;flex-wrap:wrap;font-size:11px}
  .strip .item-label{font-size:8px;font-weight:800;letter-spacing:.1em;color:#666;text-transform:uppercase}
  .strip .item-val{font-size:12px;font-weight:700}
  .body{padding:16px 28px}
  .sec{margin-bottom:18px;break-inside:avoid}
  .sec-hd{font-size:10px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;border-bottom:2px solid #000;padding-bottom:4px;margin-bottom:8px}
  .tab{width:100%;border-collapse:collapse;border:1.5px solid #000}
  .tab th{padding:6px 8px;font-size:9px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;border:1px solid #000;text-align:center}
  .tab td{padding:6px 8px;font-size:11px;border:1px solid #999;text-align:center}
  .obs{font-size:11px;margin-top:6px;padding:7px 9px;border:1px solid #999;border-radius:3px}
  .vazio{font-size:11px;color:#666;padding:10px 0}
  .img-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .img-cell{border:1px solid #999;border-radius:3px;padding:10px;text-align:center;break-inside:avoid}
  .img-cell img{max-width:100%;max-height:330px;object-fit:contain}
  .img-cap{font-size:8px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin-top:8px}
  .rodape-nota{font-size:10px;color:#333;border:1px solid #999;border-radius:3px;padding:8px 10px;margin-bottom:16px}
  .footer{color:#666;font-size:8px;padding:8px 28px;border-top:1px solid #999;display:flex;justify-content:space-between;letter-spacing:.06em}
  .footer span{color:#000;font-weight:700}
  @media print{@page{margin:0;size:A4 portrait}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
  <div class="header">
    <div><div class="brand">Vista Conecte &nbsp;•&nbsp; Modelagem</div><div class="titulo">MOLDE</div></div>
    <div class="header-meta">
      <div>Peça <strong>${moldeEsc(a.nome)}</strong></div>
      <div>Versão <strong>${atual ? 'V' + atual.versao : '—'}</strong></div>
      <div>Impresso em <strong>${moldeEsc(hoje)}</strong></div>
    </div>
  </div>
  <div class="strip">
    ${infos.map(([r, v]) => `<div><div class="item-label">${moldeEsc(r)}</div><div class="item-val">${moldeEsc(v)}</div></div>`).join('')}
  </div>
  <div class="body">
    ${atual ? `<div class="rodape-nota">O arquivo da Audaces (<b>${moldeEsc(atual.name)}</b>, V${atual.versao} de ${moldeEsc(moldeDataHora(atual.createdAt))}) não sai nesta folha — ele se abre na Audaces. Baixe pelo botão do molde, na aba CORTE.</div>` : ''}
    ${alteracoesHtml}
    ${medidasHtml}
    ${imagensHtml}
  </div>
  <div class="footer"><span>VISTA CONECTE · MOLDE</span><span>${moldeEsc(hoje)}</span></div>
  <script>window.onload = () => window.print();<\/script>
</body></html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

// ─── MINI CARDS: LIBERADOS HOJE · LIBERADOS NA SEMANA · PEDIDOS EM ABERTO ────
// Três números de cabeceira, sem lista de peças: quanto saiu hoje, quanto saiu na
// semana e quanto ainda falta sair. Em cada um o número grande é PEDIDO e a linha
// de baixo é PEÇA.
//
// "Semana" começa na SEGUNDA, então o card mostra da segunda mais recente 00:00 até
// agora. Na própria segunda os dois cards de liberados mostram o mesmo número, e é
// isso mesmo — eles só se separam na terça. A janela do /api/shopify-orders é de 7
// dias, e "última segunda" nunca passa disso (no domingo dá 6 dias e pouco).
//
// Liberado = ENVIO (fulfillment) criado na Shopify, mesma fonte da baixa de estoque:
// remessa cancelada não entra e pedido enviado em duas remessas conta uma vez só no
// total de pedidos (por isso o Set de números), mas as peças das duas somam.
//
// Conjunto conta como as PEÇAS dele (requisitosDoItem, o mesmo distribuidor da baixa):
// um Conjunto Pantalona + Blusa que saiu são duas peças da arara, não uma.
function inicioDaSemana() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - 1 + 7) % 7)); // 1 = segunda (domingo volta 6 dias)
  return d;
}

function renderMiniCards(pecasEmAberto) {
  const set = (id, txt) => { const e = document.getElementById(id); if (e) e.textContent = txt; };
  const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
  const pecasDe = remessas => remessas.reduce((s, p) =>
    s + (p.itens || []).flatMap(requisitosDoItem).reduce((t, r) => t + (r.qtd || 0), 0), 0);
  const preencher = (idPed, idSub, remessas, sufixo) => {
    set(idPed, new Set(remessas.map(p => p.numero)).size);
    set(idSub, plural(pecasDe(remessas), 'peça', 'peças') + (sufixo || ''));
  };

  const enviados = (window._shopifyProcessados || []).filter(p => p.enviado_em);

  // ── Liberados hoje ──
  // Dia comparado por data LOCAL formatada (sv-SE dá AAAA-MM-DD), nunca por recorte de
  // texto do ISO: o carimbo da Shopify vem com fuso ("...-03:00") e cortar os 10
  // primeiros caracteres jogaria o envio da madrugada para o dia anterior.
  const diaLocal = d => new Date(d).toLocaleDateString('sv-SE');
  const hoje = diaLocal(Date.now());
  preencher('mini-hoje-ped', 'mini-hoje-sub', enviados.filter(p => diaLocal(p.enviado_em) === hoje));

  // ── Liberados da segunda até agora ──
  const desde = inicioDaSemana();
  preencher('mini-lib-ped', 'mini-lib-sub',
    enviados.filter(p => Date.parse(p.enviado_em) >= desde.getTime()),
    ` · desde seg ${desde.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`);

  // ── Pedidos ainda em aberto ──
  // A contagem sai de _shopifyDetalhados (um item por pedido não enviado com produto
  // reconhecido). As peças vêm do mesmo total da métrica PEÇAS EM ABERTO, para os dois
  // números do painel nunca discordarem.
  set('mini-ab-ped', (window._shopifyDetalhados || []).length);
  set('mini-ab-sub', `${plural(pecasEmAberto || 0, 'peça', 'peças')} a enviar`);
}

// ── Frete (consulta + custo do mês) ──────────────────────────────────────────
// Pedido da Bárbara em 18/09/2026, depois de cruzar as faturas da Loggi com a Shopify: a
// cliente pagava R$19 e a Loggi cobrava R$34 por envio (R$4.500/mês bancados pela loja).
// A consulta cota na Frenet como o checkout. O custo do mês NÃO usa cotação: usa a fatura
// da Loggi importada aqui, porque um terço do custo é "diferença de volumetria" que a Loggi
// só cobra depois de pesar o pacote, e cotação nenhuma enxerga isso.
//
// vc:frete-faturas = { faturas: { '2026-09-01': {arquivo, importado_em, linhas, envios, total,
//   entrega, volumetria, devolucao} }, etiquetas: { 'BLI_x': { f: {fatura: valor}, kg, d } } }
// Uma etiqueta pode aparecer em duas faturas (entrega numa, volumetria na seguinte), por
// isso o valor fica guardado POR fatura e o custo da etiqueta é a soma.

function frtGetConfig() {
  const c = loadLocal('vc:frete-faturas') || {};
  return { faturas: c.faturas || {}, etiquetas: c.etiquetas || {}, updated_at: c.updated_at || null };
}
function frtSalvar(cfg) {
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:frete-faturas', cfg);
  // Sem histórico (registrarVersao): a fatura reimportada sobrescreve a mesma chave e o
  // arquivo original continua na Loggi; guardar versões de 70 KB não ajudaria ninguém.
  return salvarNuvemREST('frete-faturas', cfg);
}
const frtCustoEtiqueta = et => et ? Object.values(et.f || {}).reduce((s, v) => s + (Number(v) || 0), 0) : 0;

// Escolher a embalagem preenche medidas e peso (os mesmos sacos cadastrados na Frenet);
// "Personalizado" deixa os campos como estão para a pessoa digitar.
function frtEmbalagem() {
  const v = document.getElementById('frt-embalagem').value;
  if (!v) return;
  const [c, l, a, p] = v.split('x');
  document.getElementById('frt-comp').value = c; document.getElementById('frt-larg').value = l;
  document.getElementById('frt-alt').value = a; document.getElementById('frt-peso').value = p;
}

async function frtCotar() {
  const st = document.getElementById('frt-status'), out = document.getElementById('frt-resultado');
  const cep = (document.getElementById('frt-cep').value || '').replace(/\D/g, '');
  const valor = parseFloat(document.getElementById('frt-valor').value) || 149;
  const peso = parseFloat(document.getElementById('frt-peso').value) || 0.35;
  const alt = parseInt(document.getElementById('frt-alt').value, 10) || 10;
  const larg = parseInt(document.getElementById('frt-larg').value, 10) || 15;
  const comp = parseInt(document.getElementById('frt-comp').value, 10) || 24;
  if (cep.length !== 8) { st.textContent = 'CEP precisa de 8 dígitos'; return; }
  st.textContent = 'cotando na Frenet...'; out.innerHTML = '';
  try {
    const r = await fetch(`/api/frenet-cotacao?cep=${cep}&valor=${valor}&peso=${peso}&alt=${alt}&larg=${larg}&comp=${comp}`, { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok || d.erro) throw new Error(d.erro || ('HTTP ' + r.status));
    if (!d.opcoes.length) { out.innerHTML = '<span style="color:var(--text-ter)">Nenhuma transportadora atende esse CEP.</span>'; st.textContent = ''; return; }
    out.innerHTML = `<table style="font-size:12px;min-width:420px"><thead><tr style="color:var(--text-ter);font-size:11px;text-transform:uppercase">
        <th style="text-align:left;padding:4px">Opção</th><th style="text-align:right;padding:4px">Prazo</th>
        <th style="text-align:right;padding:4px">Cliente paga</th><th style="text-align:right;padding:4px">Tabela</th><th style="text-align:right;padding:4px">Loja banca</th></tr></thead><tbody>`
      + d.opcoes.map(o => {
          if (o.erro) return `<tr><td style="padding:4px">${o.servico}</td><td colspan="4" style="padding:4px;color:var(--text-ter)">${o.erro}</td></tr>`;
          const banca = Math.round((o.tabela - o.cliente_paga) * 100) / 100;
          return `<tr><td style="padding:4px;font-weight:700">${o.servico}</td><td style="padding:4px;text-align:right">${o.prazo_dias} dias úteis</td>
            <td style="padding:4px;text-align:right;font-weight:700">${fmtBRL(o.cliente_paga)}</td><td style="padding:4px;text-align:right;color:var(--text-sec)">${fmtBRL(o.tabela)}</td>
            <td style="padding:4px;text-align:right;color:${banca > 0 ? '#b91c1c' : 'var(--text-ter)'}">${banca > 0 ? fmtBRL(banca) : '—'}</td></tr>`;
        }).join('') + '</tbody></table>'
      + `<div style="font-size:11px;color:var(--text-ter);margin-top:6px">"Tabela" é o preço da transportadora antes das regras da Frenet. A transportadora cobra pelo maior entre o peso e o volume da embalagem (altura × largura × comprimento ÷ 6000).</div>`;
    st.textContent = '';
  } catch (e) {
    st.textContent = 'não deu para cotar agora (' + (e.message || 'erro') + ')';
  }
}

// SheetJS só quando alguém importa fatura: não vale carregar 800 KB em toda abertura do app.
function frtCarregarXlsx() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = res; s.onerror = () => rej(new Error('não carregou o leitor de planilha'));
    document.head.appendChild(s);
  });
}

// Lê UMA planilha billing_invoice_report da Loggi (aba "Relatório analítico") e devolve
// { id, resumo, etiquetas: { BLI: { valor, kg, data } } }. `id` é a data no nome do arquivo
// (início da quinzena) ou, sem ela, o número da fatura na capa.
function frtLerFatura(nome, wb) {
  const abaNome = wb.SheetNames.find(n => /relat/i.test(n)) || wb.SheetNames[1] || wb.SheetNames[0];
  const linhas = XLSX.utils.sheet_to_json(wb.Sheets[abaNome], { header: 1, raw: true, defval: '' });
  if (!linhas.length) throw new Error(nome + ': planilha vazia');
  const cab = linhas[0].map(c => String(c).trim().toLowerCase());
  const col = rx => cab.findIndex(c => rx.test(c));
  const iTipo = col(/^tipo de frete/), iPed = col(/pedido/), iVal = col(/valor total do frete/), iKg = col(/faixa de peso/), iData = col(/data de cobran/);
  if (iPed < 0 || iVal < 0) throw new Error(nome + ': não parece a fatura da Loggi (faltam "Número do Pedido" / "Valor Total do Frete")');
  const num = v => Math.round((parseFloat(String(v).replace(',', '.')) || 0) * 100) / 100;
  const etiquetas = {}; const resumo = { linhas: 0, envios: 0, total: 0, entrega: 0, volumetria: 0, devolucao: 0 };
  for (const l of linhas.slice(1)) {
    const etq = String(l[iPed] || '').trim(); if (!etq) continue;
    const tipo = String(l[iTipo] || ''), valor = num(l[iVal]);
    resumo.linhas++; resumo.total += valor;
    if (/entrega/i.test(tipo)) { resumo.envios++; resumo.entrega += valor; }
    else if (/volum/i.test(tipo)) resumo.volumetria += valor;
    else if (/devolu/i.test(tipo)) resumo.devolucao += valor;
    const e = etiquetas[etq] || (etiquetas[etq] = { valor: 0, kg: 0, data: '' });
    e.valor = Math.round((e.valor + valor) * 100) / 100;
    if (iKg >= 0) e.kg = Math.max(e.kg, num(l[iKg]));
    if (iData >= 0 && !e.data) e.data = String(l[iData] || '').slice(0, 10);
  }
  for (const k of Object.keys(resumo)) if (k !== 'linhas' && k !== 'envios') resumo[k] = Math.round(resumo[k] * 100) / 100;
  let id = (/(\d{4}-\d{2}-\d{2})/.exec(nome) || [])[1];
  if (!id) {
    const capa = wb.Sheets[wb.SheetNames[0]];
    const txt = capa ? JSON.stringify(XLSX.utils.sheet_to_json(capa, { header: 1 })).slice(0, 2000) : '';
    id = 'fatura-' + ((/FATURA\s+(\d+)/i.exec(txt) || [])[1] || nome.replace(/\.xlsx$/i, ''));
  }
  return { id, resumo, etiquetas };
}

async function frtImportarFaturas(input) {
  const st = document.getElementById('frt-mes-status');
  const arquivos = Array.from(input.files || []); input.value = '';
  if (!arquivos.length) return;
  st.textContent = 'lendo planilha...';
  try {
    await frtCarregarXlsx();
    const cfg = frtGetConfig(); const feitos = [];
    for (const f of arquivos) {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const { id, resumo, etiquetas } = frtLerFatura(f.name, wb);
      // Reimportar a mesma fatura substitui só o que ela tinha (a etiqueta pode ter valor de
      // outra fatura também, e esse fica).
      for (const et of Object.values(cfg.etiquetas)) if (et.f && et.f[id] != null) delete et.f[id];
      for (const [etq, e] of Object.entries(etiquetas)) {
        const et = cfg.etiquetas[etq] || (cfg.etiquetas[etq] = { f: {}, kg: 0, d: '' });
        et.f[id] = e.valor; et.kg = Math.max(et.kg || 0, e.kg); if (!et.d) et.d = e.data;
      }
      cfg.faturas[id] = { arquivo: f.name, importado_em: new Date().toISOString(), ...resumo };
      feitos.push(`${id} (${resumo.envios} envios, ${fmtBRL(resumo.total)})`);
    }
    await frtSalvar(cfg);
    st.textContent = 'importada: ' + feitos.join(' · ');
    frtCarregarMes();
  } catch (e) {
    st.textContent = 'não deu para importar (' + (e.message || 'erro') + ')';
  }
}

function frtMes() {
  const el = document.getElementById('frt-mes');
  const hoje = new Date();
  const mes = (el && /^\d{4}-\d{2}$/.test(el.value)) ? el.value : `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
  if (el && !el.value) el.value = mes;
  return mes;
}

async function frtCarregarMes() {
  const st = document.getElementById('frt-mes-status');
  if (!st) return;
  const mes = frtMes();
  st.textContent = 'buscando na Shopify...';
  // Mês da Frenet: a etiqueta de outubro pode ser de pedido de agosto (sob encomenda).
  const frenet = mes >= FRT_FRENET_DESDE;
  try {
    const r = await fetch(`/api/frete-mes?mes=${mes}${frenet ? '&antes=2' : ''}`, { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok || d.erro) throw new Error(d.erro || ('HTTP ' + r.status));
    if (frenet) frtRenderMesFrenet(d, loadLocal('vc:frete-frenet-' + mes));
    else frtRenderMes(d, frtGetConfig());
    st.textContent = 'atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    st.textContent = 'não deu para ler a Shopify agora (' + (e.message || 'erro') + ')';
  }
}

// Conta do mês. Pura (sem DOM) para os testes: recebe os pedidos do endpoint e a config
// das faturas e devolve totais, tabela por método e a lista de faturas.
function frtCalcularMes(pedidos, cfg) {
  const ets = cfg.etiquetas || {};
  // Custo médio por etiqueta faturada, para estimar o que ainda não veio na fatura.
  const custos = Object.values(ets).map(frtCustoEtiqueta).filter(v => v > 0);
  const mediaEtiqueta = custos.length ? custos.reduce((a, b) => a + b, 0) / custos.length : 0;
  const porMetodo = {}; let retiradas = 0, naoEnviados = 0, livres = 0;
  const tot = { envios: 0, cobrado: 0, custo: 0, pendentes: 0, estimado: 0 };
  for (const p of pedidos) {
    if (p.retirada) { retiradas++; continue; }
    if (!p.enviado) { naoEnviados++; continue; }
    const m = porMetodo[p.metodo || '(sem método)'] || (porMetodo[p.metodo || '(sem método)'] = { envios: 0, cobrado: 0, custo: 0, pendentes: 0, estimado: 0 });
    const achadas = (p.etiquetas || []).filter(e => ets[e]);
    const custo = achadas.reduce((s, e) => s + frtCustoEtiqueta(ets[e]), 0);
    // Só a Loggi vem na fatura (etiqueta BLI_ do Bling). PAC/Sedex são frete livre: a
    // cliente paga o que custa, então o custo é o cobrado e não há o que estimar.
    const ehLoggi = /loggi/i.test(p.metodo || '') || (p.etiquetas || []).some(e => /^BLI_/i.test(e));
    for (const alvo of [m, tot]) {
      alvo.envios++; alvo.cobrado += p.cobrado || 0;
      if (achadas.length) alvo.custo += custo;
      else if (ehLoggi) { alvo.pendentes++; alvo.estimado += mediaEtiqueta; }
      else alvo.custo += p.cobrado || 0;
    }
    if (!achadas.length && !ehLoggi) livres++;
  }
  const arr = o => { for (const k of Object.keys(o)) if (typeof o[k] === 'number') o[k] = Math.round(o[k] * 100) / 100; return o; };
  arr(tot); Object.values(porMetodo).forEach(arr);
  const custoTotal = tot.custo + tot.estimado;
  return {
    ...tot, saldo: Math.round((tot.cobrado - custoTotal) * 100) / 100,
    por_envio: tot.envios ? Math.round((tot.cobrado - custoTotal) / tot.envios * 100) / 100 : 0,
    media_etiqueta: Math.round(mediaEtiqueta * 100) / 100,
    retiradas, nao_enviados: naoEnviados, livres, por_metodo: porMetodo,
  };
}

// ── Custo real pela Frenet (outubro/2026 em diante) ──
// Pedido da Bárbara em 08/10/2026: "esse dado do que realmente pagamos precisa vir da
// Frenet, não compro mais etiqueta direto com a Loggi". A Frenet não tem API de etiquetas
// para lojista; eu (Claude) puxo pelo painel dela, logado no navegador do app, com o
// script Desktop/claude/frete-frenet/puxar-frenet.js, e gravo uma linha por mês:
//
// vc:frete-frenet-AAAA-MM = { mes, puxado_em, etiquetas: [{ id, d, n, cid, uf, s, v, div, cod }] }
//   d = criação da etiqueta (ISO UTC); n = destinatário; s = serviço (Loggi, PAC, Sedex...);
//   v = o que a loja pagou na etiqueta; div = o que a Frenet cobrou depois por divergência
//   de peso/medida (positivo = pagou a mais); cod = rastreio (vazio até imprimir).
//
// A Manu cria a etiqueta à parte, não a partir do pedido que a Frenet importa da Shopify,
// então a etiqueta não sabe o número do pedido. O casamento é pelo rastreio (a Shopify
// recebe o mesmo código) e, sem ele, pelo nome da entrega: em 08/10/2026 casaram 108 de
// 113 etiquetas de cliente (70 pelo código, 38 pelo nome). Etiqueta para "VISTA CONECTE"
// é troca ou devolução voltando para a loja: entra no custo, em linha própria.
const FRT_FRENET_DESDE = '2026-10';
const frtNome = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const frtEhLoja = n => /vista conecte/i.test(n || '');
const FRT_TROCAS = 'Trocas e devoluções (para a loja)';

function frtCalcularMesFrenet(pedidos, frenet) {
  const r2 = v => Math.round(v * 100) / 100;
  const validos = (pedidos || []).filter(p => !p.retirada);
  const porCod = {};
  for (const p of validos) for (const c of p.etiquetas || []) porCod[String(c).trim().toUpperCase()] = p;
  const cobrados = new Set(); // pedido cujo frete já entrou: duas etiquetas de um pedido não somam o frete duas vezes
  const casadosNome = new Set();
  const porMetodo = {}; const semPedido = []; const casados = { codigo: 0, nome: 0 };
  const porPedido = {}; const outroServico = [];
  const tot = { envios: 0, cobrado: 0, custo: 0, divergencia: 0, trocas: 0, custo_trocas: 0 };
  const linha = k => porMetodo[k] || (porMetodo[k] = { envios: 0, cobrado: 0, custo: 0, divergencia: 0 });
  // Em ordem de criação, para o casamento por nome pegar o pedido certo quando a mesma
  // cliente compra duas vezes.
  const ets = [...((frenet && frenet.etiquetas) || [])].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  for (const e of ets) {
    const div = Number(e.div) || 0, custo = (Number(e.v) || 0) + div;
    if (frtEhLoja(e.n)) {
      const m = linha(FRT_TROCAS); m.envios++; m.custo += custo; m.divergencia += div;
      tot.trocas++; tot.custo_trocas += custo; tot.custo += custo; tot.divergencia += div;
      continue;
    }
    let p = e.cod ? porCod[String(e.cod).trim().toUpperCase()] : null;
    if (p) casados.codigo++;
    else {
      const nn = frtNome(e.n), pal = nn.split(' '), pri = pal[0], ult = pal[pal.length - 1];
      const cands = validos.filter(x => {
        if (!x.nome || casadosNome.has(x.numero) || String(x.criado_em) > String(e.d)) return false;
        const xn = frtNome(x.nome), xp = xn.split(' ');
        return xn === nn || (xp[0] === pri && xp[xp.length - 1] === ult);
      }).sort((a, b) => (a.criado_em < b.criado_em ? 1 : -1));
      p = cands[0] || null;
      if (p) { casados.nome++; casadosNome.add(p.numero); }
    }
    if (!p) semPedido.push({ n: e.n, cid: e.cid, s: e.s, v: r2(custo), d: e.d });
    const cobrado = p && !cobrados.has(p.numero) ? (p.cobrado || 0) : 0;
    if (p) {
      cobrados.add(p.numero);
      (porPedido[p.numero] = porPedido[p.numero] || { numero: p.numero, n: e.n, etiquetas: [] }).etiquetas.push({ s: e.s, v: r2(custo) });
      // Cliente escolheu Loggi e saiu por PAC/Sedex (CEP fora de rota, pressa): em 08/10/2026
      // eram 6 de 8 PAC/Sedex de outubro, quase todos com frete grátis ou R$19 da Loggi.
      const escolheu = String(p.metodo || ''), saiu = String(e.s || '');
      if (escolheu && saiu && !frtNome(escolheu).startsWith(frtNome(saiu).split(' ')[0])) {
        outroServico.push({ numero: p.numero, escolheu, saiu, cobrado: p.cobrado || 0, custo: r2(custo) });
      }
    }
    const m = linha(e.s || '(sem serviço)');
    for (const alvo of [m, tot]) { alvo.envios++; alvo.cobrado += cobrado; alvo.custo += custo; alvo.divergencia += div; }
  }
  for (const o of [tot, ...Object.values(porMetodo)]) for (const k of Object.keys(o)) o[k] = r2(o[k]);
  const saldo = r2(tot.cobrado - tot.custo);
  return {
    ...tot, saldo, por_envio: tot.envios ? r2(saldo / tot.envios) : 0,
    por_metodo: porMetodo, sem_pedido: semPedido, casados,
    // Pedido com duas etiquetas pagas: reenvio de propósito ou etiqueta comprada a mais
    // (Mariane Xavier #9219, 06/10/2026: Loggi R$24,08 e Sedex R$47,97 no mesmo pedido).
    varias_etiquetas: Object.values(porPedido).filter(x => x.etiquetas.length > 1),
    outro_servico: outroServico,
    puxado_em: (frenet && frenet.puxado_em) || null,
  };
}

function frtRenderMesFrenet(d, frenet) {
  const c = frtCalcularMesFrenet(d.pedidos || [], frenet);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const sinal = v => (v < 0 ? '−' : '') + fmtBRL(Math.abs(v));
  set('frt-m-custo-label', 'CUSTO REAL (FRENET)');
  set('frt-m-col-extra', 'Divergência');
  set('frt-m-envios', c.envios);
  set('frt-m-cobrado', fmtBRL(c.cobrado));
  set('frt-m-custo', fmtBRL(c.custo));
  set('frt-m-saldo', sinal(c.saldo));
  set('frt-m-por-envio', sinal(c.por_envio));
  const saldoEl = document.getElementById('frt-m-saldo'); if (saldoEl) saldoEl.style.color = c.saldo < 0 ? '#b91c1c' : '#15803d';
  const notas = [];
  if (!frenet) notas.push('As etiquetas da Frenet deste mês ainda não foram puxadas: o custo fica em zero até eu puxar (rotina de segunda).');
  else {
    const quando = c.puxado_em ? new Date(c.puxado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '?';
    notas.push(`Custo = o que a loja pagou em cada etiqueta na Frenet (puxado em ${quando}), mais a divergência de peso cobrada depois.`);
    notas.push(`Cliente pagou = frete do pedido da Shopify casado com a etiqueta (${c.casados.codigo} pelo rastreio, ${c.casados.nome} pelo nome).`);
    if (c.trocas) notas.push(`${c.trocas} etiqueta${c.trocas > 1 ? 's' : ''} de troca/devolução voltando para a loja (${fmtBRL(c.custo_trocas)}): entram no custo, mas não contam como envio.`);
    if (c.sem_pedido.length) notas.push(`Sem pedido na Shopify (conferir se é reenvio ou etiqueta duplicada): ${c.sem_pedido.map(x => `${x.n} (${x.s}, ${fmtBRL(x.v)})`).join('; ')}.`);
    if (c.varias_etiquetas.length) notas.push(`Pedido com mais de uma etiqueta paga: ${c.varias_etiquetas.map(x => `${x.numero} ${x.n} (${x.etiquetas.map(t => `${t.s} ${fmtBRL(t.v)}`).join(' + ')})`).join('; ')}.`);
    if (c.outro_servico.length) notas.push(`Cliente escolheu um serviço e saiu por outro: ${c.outro_servico.map(x => `${x.numero} escolheu ${x.escolheu} (${fmtBRL(x.cobrado)}), saiu ${x.saiu} (${fmtBRL(x.custo)})`).join('; ')}.`);
  }
  set('frt-mes-nota', notas.join(' '));
  const linhas = Object.entries(c.por_metodo)
    .sort((a, b) => (a[0] === FRT_TROCAS) - (b[0] === FRT_TROCAS) || b[1].envios - a[1].envios)
    .map(([met, m]) => {
      const troca = met === FRT_TROCAS, saldo = m.cobrado - m.custo;
      return `<tr><td style="padding:5px 4px;font-weight:700">${met}</td><td style="padding:5px 4px;text-align:right">${m.envios}</td>
      <td style="padding:5px 4px;text-align:right">${troca ? '—' : fmtBRL(m.cobrado)}</td><td style="padding:5px 4px;text-align:right">${fmtBRL(m.custo)}</td>
      <td style="padding:5px 4px;text-align:right;font-weight:700;color:${saldo < 0 ? '#b91c1c' : '#15803d'}">${sinal(saldo)}</td>
      <td style="padding:5px 4px;text-align:right;color:var(--text-ter)">${m.divergencia ? fmtBRL(m.divergencia) : '—'}</td></tr>`;
    }).join('');
  const tb = document.getElementById('frt-mes-tbody');
  if (tb) tb.innerHTML = linhas || '<tr><td colspan="6" style="text-align:center;color:var(--text-ter);padding:14px">Nenhuma etiqueta neste mês.</td></tr>';
  const fEl = document.getElementById('frt-faturas'); if (fEl) fEl.innerHTML = '';
}

function frtRenderMes(d, cfg) {
  const c = frtCalcularMes(d.pedidos || [], cfg);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('frt-m-custo-label', 'LOGGI COBROU (FATURA)');
  set('frt-m-col-extra', 'Sem fatura ainda');
  set('frt-m-envios', c.envios);
  set('frt-m-cobrado', fmtBRL(c.cobrado));
  set('frt-m-custo', fmtBRL(c.custo + c.estimado));
  set('frt-m-saldo', (c.saldo < 0 ? '−' : '') + fmtBRL(Math.abs(c.saldo)));
  set('frt-m-por-envio', (c.por_envio < 0 ? '−' : '') + fmtBRL(Math.abs(c.por_envio)));
  const saldoEl = document.getElementById('frt-m-saldo'); if (saldoEl) saldoEl.style.color = c.saldo < 0 ? '#b91c1c' : '#15803d';
  const notas = [];
  if (!Object.keys(cfg.faturas || {}).length) notas.push('Nenhuma fatura da Loggi importada ainda: o custo real fica em zero até importar (botão acima).');
  else if (c.pendentes) notas.push(`${c.pendentes} envio${c.pendentes > 1 ? 's' : ''} ainda sem fatura: custo estimado pela média das faturas (${fmtBRL(c.media_etiqueta)} por envio), ${fmtBRL(c.estimado)} no total.`);
  if (c.livres) notas.push(`${c.livres} envio${c.livres > 1 ? 's' : ''} por PAC/Sedex (frete livre): custo considerado igual ao cobrado, não passa pela fatura da Loggi.`);
  if (c.nao_enviados) notas.push(`${c.nao_enviados} pedido${c.nao_enviados > 1 ? 's' : ''} pago${c.nao_enviados > 1 ? 's' : ''} ainda não enviado${c.nao_enviados > 1 ? 's' : ''} (fora da conta).`);
  if (c.retiradas) notas.push(`${c.retiradas} retirada${c.retiradas > 1 ? 's' : ''} na loja (fora da conta).`);
  set('frt-mes-nota', notas.join(' '));
  const sinal = v => (v < 0 ? '−' : '') + fmtBRL(Math.abs(v));
  const linhas = Object.entries(c.por_metodo).sort((a, b) => b[1].envios - a[1].envios).map(([met, m]) => {
    const saldo = m.cobrado - m.custo - m.estimado;
    return `<tr><td style="padding:5px 4px;font-weight:700">${met}</td><td style="padding:5px 4px;text-align:right">${m.envios}</td>
      <td style="padding:5px 4px;text-align:right">${fmtBRL(m.cobrado)}</td><td style="padding:5px 4px;text-align:right">${fmtBRL(m.custo + m.estimado)}</td>
      <td style="padding:5px 4px;text-align:right;font-weight:700;color:${saldo < 0 ? '#b91c1c' : '#15803d'}">${sinal(saldo)}</td>
      <td style="padding:5px 4px;text-align:right;color:var(--text-ter)">${m.pendentes || '—'}</td></tr>`;
  }).join('');
  const tb = document.getElementById('frt-mes-tbody');
  if (tb) tb.innerHTML = linhas || '<tr><td colspan="6" style="text-align:center;color:var(--text-ter);padding:14px">Nenhum envio neste mês.</td></tr>';
  const fats = Object.entries(cfg.faturas || {}).sort((a, b) => a[0] < b[0] ? 1 : -1);
  const fEl = document.getElementById('frt-faturas');
  if (fEl) fEl.innerHTML = fats.length
    ? '<b>Faturas da Loggi importadas:</b> ' + fats.map(([id, f]) => `${id}: ${f.envios} envios, ${fmtBRL(f.total)} (entrega ${fmtBRL(f.entrega)} + volumetria ${fmtBRL(f.volumetria)}${f.devolucao ? ' + devolução ' + fmtBRL(f.devolucao) : ''})`).join(' · ')
    : '';
}

// ─── GERAR ETIQUETAS NA FRENET (botão no card PRONTOS PARA ENVIO) ────────────
// Pedido da Bárbara em 08/10/2026. A Manu digitava cada etiqueta no painel da Frenet: Saco P
// até em pacote de 700 g, SOS e rastreio por WhatsApp vêm marcados no formulário, e o pedido
// #9219 ficou com Loggi E Sedex pagas. Agora ela marca os prontos aqui e um robô no notebook
// da Bárbara (Desktop/claude/frete-frenet/robo-etiquetas.mjs) monta tudo no CARRINHO da
// Frenet. O robô NÃO paga: a Manu confere o total no carrinho, paga e imprime.
//
// Duas linhas no Supabase, cada uma com um único dono (sem gravação cruzada):
//   etiquetas-pedido    (esta tela grava) { lote, criado_em, pedidos: [{ numero, saco, servico }] }
//   etiquetas-resultado (o robô grava)    { lote, status, msg, inicio, fim, itens: [...], total,
//                                           robo_visto_em, feitos: { '#9266': { frenet_id, preco, servico, em } } }
// Só número, saco e serviço vão para o Supabase: o vc_modelos é lido com a chave anon do
// JavaScript público, e CPF/endereço da cliente não podem ficar lá. O robô busca esses dados
// em /api/etiquetas-dados com o token dele.
//
// Serviço "auto" = regra decidida com a Bárbara: a cliente pagou um serviço → compra esse;
// frete grátis ou fixo R$24,90 → o mais barato entre Loggi e Correios (Sedex nunca sozinho).
const ETQ_SACOS = { P: 'Saco P (até 0,35 kg)', M: 'Saco M (até 0,8 kg)', G: 'Saco G (até 1,5 kg)', GG: 'Saco GG (acima)' };
const ETQ_SERVICOS = { auto: 'Automático', LOG_DRPOFF: 'Loggi', '03298': 'PAC', '03220': 'Sedex' };
const ETQ_FEITO_DIAS = 15; // etiqueta gerada há menos que isso some da lista (evita a segunda etiqueta do #9219)
let _etqDados = {}, _etqTimer = null;

/** Prontos que ainda não têm etiqueta feita pelo robô nos últimos ETQ_FEITO_DIAS. Pura (testes). */
function etqPendentes(prontos, resultado, agora = Date.now()) {
  const feitos = (resultado && resultado.feitos) || {};
  return (prontos || []).filter(p => {
    const f = feitos[p.numero];
    return !(f && f.em && (agora - new Date(f.em).getTime()) < ETQ_FEITO_DIAS * 86400000);
  });
}

/** O que o "Automático" vai fazer com este pedido, em português. Pura (testes). */
function etqExplicaAuto(d) {
  if (!d) return '';
  if (d.regra === 'mais_barato') return 'mais barato entre Loggi e PAC (frete ' + (d.cobrado ? 'fixo' : 'grátis') + ')';
  return 'o que a cliente escolheu (' + (ETQ_SERVICOS[d.servico_cliente] || d.metodo || '?') + ')';
}

async function etqLerResultado() {
  // Lê direto a linha do robô (não espera o ciclo de 15 s): enquanto a janela está aberta
  // a Manu quer ver o carrinho sendo montado. Linha pequena, só enquanto a janela está aberta.
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/vc_modelos?id=eq.etiquetas-resultado&select=dados`, {
      headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, cache: 'no-store' });
    if (r.ok) { const j = await r.json(); if (j[0]) { saveLocal('vc:etiquetas-resultado', j[0].dados); return j[0].dados; } }
  } catch (_) {}
  return loadLocal('vc:etiquetas-resultado') || {};
}

// Em lotes de 40: o /api/etiquetas-dados lê no máximo 50 números por chamada, e com 60 prontos
// (26/10/2026) do #9364 em diante aparecia "não achei na Shopify" (e a cópia do pedido saía sem nome).
async function etqBuscarDados(numeros) {
  const dados = {}, lotes = [];
  for (let i = 0; i < numeros.length; i += 40) lotes.push(numeros.slice(i, i + 40));
  await Promise.all(lotes.map(async lote => {
    const r = await fetch('/api/etiquetas-dados?numeros=' + encodeURIComponent(lote.join(',')), { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok || j.erro) throw new Error(j.erro || 'HTTP ' + r.status);
    for (const d of j.pedidos) dados[d.numero] = d;
  }));
  return dados;
}

async function etqAbrir() {
  const m = document.getElementById('modal-etiquetas');
  m.style.display = 'flex';
  document.getElementById('etq-lista').innerHTML = '<div style="padding:14px;color:var(--text-ter);font-size:12px">carregando os pedidos prontos...</div>';
  const resultado = await etqLerResultado();
  const pend = etqPendentes(window._prontosEnvio || [], resultado);
  _etqDados = {};
  if (pend.length) {
    try {
      _etqDados = await etqBuscarDados(pend.map(p => p.numero));
    } catch (e) {
      document.getElementById('etq-lista').innerHTML = `<div style="padding:14px;color:#b91c1c;font-size:12px">Não deu para ler os pedidos na Shopify (${e.message}).</div>`;
      return;
    }
  }
  etqRenderLista(pend);
  etqRenderStatus(resultado);
  clearInterval(_etqTimer);
  _etqTimer = setInterval(async () => {
    if (document.getElementById('modal-etiquetas').style.display === 'none') { clearInterval(_etqTimer); return; }
    etqRenderStatus(await etqLerResultado());
  }, 5000);
}
function etqFechar() { document.getElementById('modal-etiquetas').style.display = 'none'; clearInterval(_etqTimer); }

function etqRenderLista(pend) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const el = document.getElementById('etq-lista');
  const linhas = pend.map(p => {
    const d = _etqDados[p.numero];
    if (!d) return `<tr><td></td><td style="padding:6px 4px;font-weight:700">${esc(p.numero)}</td><td colspan="5" style="padding:6px 4px;color:var(--text-ter)">não achei na Shopify</td></tr>`;
    const falta = [!d.cpf && 'CPF', !d.cep && 'CEP', !d.nome && 'nome'].filter(Boolean);
    const ok = d.pago && !d.enviado && !falta.length;
    const sacoSel = Object.keys(ETQ_SACOS).map(k => `<option value="${k}"${k === d.saco ? ' selected' : ''}>${k}</option>`).join('');
    const servSel = Object.keys(ETQ_SERVICOS).map(k => `<option value="${k}">${ETQ_SERVICOS[k]}</option>`).join('');
    return `<tr data-numero="${esc(d.numero)}">
      <td style="padding:6px 4px"><input type="checkbox" class="etq-marca" ${ok ? 'checked' : 'disabled'}></td>
      <td style="padding:6px 4px;font-weight:700">${esc(d.numero)}</td>
      <td style="padding:6px 4px">${esc(d.nome)}<div style="font-size:10px;color:var(--text-ter)">${esc(d.cidade)}/${esc(d.uf)} · ${d.pecas} peça${d.pecas > 1 ? 's' : ''} · ${(d.peso_g / 1000).toLocaleString('pt-BR')} kg</div></td>
      <td style="padding:6px 4px;font-size:11px">${esc(d.metodo || '—')}<div style="color:var(--text-ter)">${fmtBRL(d.cobrado)}</div></td>
      <td style="padding:6px 4px"><select class="etq-saco" style="font-size:12px;padding:3px">${sacoSel}</select></td>
      <td style="padding:6px 4px"><select class="etq-servico" style="font-size:12px;padding:3px" title="${esc(etqExplicaAuto(d))}">${servSel}</select>
        <div style="font-size:10px;color:var(--text-ter);max-width:170px">${esc(etqExplicaAuto(d))}</div></td>
      <td style="padding:6px 4px;font-size:10px;color:#b91c1c">${!d.pago ? 'não pago' : d.enviado ? 'já enviado' : falta.length ? 'falta ' + falta.join(', ') : ''}</td>
    </tr>`;
  }).join('');
  el.innerHTML = pend.length ? `<table style="width:100%;font-size:12px;min-width:640px"><thead><tr style="color:var(--text-ter);font-size:10px;text-transform:uppercase">
      <th style="padding:4px"><input type="checkbox" id="etq-todos" title="Marcar ou desmarcar todos"></th><th style="text-align:left;padding:4px">Pedido</th><th style="text-align:left;padding:4px">Cliente</th><th style="text-align:left;padding:4px">Frete da cliente</th>
      <th style="text-align:left;padding:4px">Saco</th><th style="text-align:left;padding:4px">Serviço</th><th></th></tr></thead><tbody>${linhas}</tbody></table>`
    : '<div style="padding:14px;color:var(--text-ter);font-size:12px">Nenhum pedido pronto sem etiqueta.</div>';
  etqContar();
  el.querySelectorAll('.etq-marca').forEach(c => c.addEventListener('change', etqContar));
  // Pedido da Bárbara no primeiro uso: marcar/desmarcar todos de uma vez (pedido travado, sem
  // CPF ou já enviado continua desmarcado, porque a caixa dele está desligada).
  const todos = document.getElementById('etq-todos');
  if (todos) todos.addEventListener('change', () => {
    el.querySelectorAll('.etq-marca:not(:disabled)').forEach(c => { c.checked = todos.checked; });
    etqContar();
  });
}
function etqContar() {
  const n = document.querySelectorAll('#etq-lista .etq-marca:checked').length;
  const todos = document.getElementById('etq-todos');
  if (todos) {
    const livres = document.querySelectorAll('#etq-lista .etq-marca:not(:disabled)').length;
    todos.checked = livres > 0 && n === livres;
    todos.indeterminate = n > 0 && n < livres;
  }
  const b = document.getElementById('etq-gerar');
  b.textContent = n ? `Gerar ${n} etiqueta${n > 1 ? 's' : ''}` : 'Gerar etiquetas';
  b.disabled = !n;
}

async function etqGerar() {
  const pedidos = [...document.querySelectorAll('#etq-lista tr[data-numero]')]
    .filter(tr => tr.querySelector('.etq-marca:checked'))
    .map(tr => ({ numero: tr.dataset.numero, saco: tr.querySelector('.etq-saco').value, servico: tr.querySelector('.etq-servico').value }));
  if (!pedidos.length) return;
  const res = loadLocal('vc:etiquetas-resultado') || {};
  if (res.status === 'processando') { alert('O robô ainda está montando o lote anterior. Espere ele terminar.'); return; }
  if (!confirm(`Gerar ${pedidos.length} etiqueta${pedidos.length > 1 ? 's' : ''} na Frenet?\n\nO robô não paga: depois confira na tela Etiquetas da Frenet ("Aguardando pagamento"), pague e imprima.`)) return;
  const agora = new Date();
  const lote = 'L' + agora.toISOString().replace(/\D/g, '').slice(0, 14);
  await salvarNuvemREST('etiquetas-pedido', { lote, criado_em: agora.toISOString(), pedidos });
  saveLocal('vc:etiquetas-pedido', { lote, criado_em: agora.toISOString(), pedidos });
  document.querySelectorAll('#etq-lista .etq-marca:checked').forEach(c => { c.checked = false; c.disabled = true; });
  etqContar();
  etqRenderStatus(res);
}

function etqRenderStatus(res) {
  const el = document.getElementById('etq-status');
  if (!el) return;
  const ped = loadLocal('vc:etiquetas-pedido') || {};
  res = res || {};
  const visto = res.robo_visto_em ? (Date.now() - new Date(res.robo_visto_em).getTime()) / 60000 : Infinity;
  const robo = visto < 15 ? `<span style="color:#15803d">robô ligado</span>` : `<span style="color:#b91c1c">robô sem sinal${isFinite(visto) ? ' há ' + Math.round(visto) + ' min' : ''}: o notebook da Bárbara precisa estar ligado</span>`;
  let corpo = '';
  if (ped.lote && ped.lote !== res.lote) corpo = `Lote de ${ped.pedidos.length} pedido${ped.pedidos.length > 1 ? 's' : ''} enviado, esperando o robô pegar...`;
  else if (res.lote) {
    const st = { processando: 'criando as etiquetas...', pronto: 'pronto', erro: 'parou com erro', frenet_deslogada: 'a Frenet deslogou no robô: a Bárbara precisa entrar de novo (atalho "Entrar na Frenet do robô")' }[res.status] || res.status;
    const itens = (res.itens || []).map(i => `<div>${i.ok ? '✓' : '✗'} <b>${i.numero}</b> ${i.ok ? `${i.servico_nome || ''} ${fmtBRL(i.preco)}` : ''}${i.aviso ? ` <span style="color:#b45309">(${i.aviso})</span>` : ''}${i.erro ? ` <span style="color:#b91c1c">${i.erro}</span>` : ''}</div>`).join('');
    corpo = `<b>Último lote:</b> ${st}${res.total ? ` · ${fmtBRL(res.total)} esperando pagamento` : ''}${res.msg ? `<div style="color:#b45309">${res.msg}</div>` : ''}<div style="margin-top:4px">${itens}</div>`
      // As etiquetas nascem em "Aguardando pagamento" na tela Etiquetas, não no carrinho: o passo do
      // carrinho dá erro 500 na Frenet mas a etiqueta é criada mesmo assim (#8943 e #9075, 08/10/2026).
      + (res.status === 'pronto' ? `<div style="margin-top:6px"><a href="https://painel.frenet.com.br/Order/LabelCart" target="_blank" rel="noopener" style="font-weight:700">Abrir as etiquetas na Frenet para conferir e pagar</a></div>` : '')
      + ((res.itens || []).some(i => i.ok) ? `<div style="margin-top:6px"><button class="btn-outline" style="font-size:11px;padding:4px 10px" onclick="copiaImprimirLote()"><i class="ti ti-printer"></i> imprimir a cópia destes pedidos para a embalagem</button></div>` : '');
  }
  el.innerHTML = `<div style="font-size:11px;margin-bottom:4px">${robo}</div><div style="font-size:12px">${corpo}</div>`;
}

// ─── CÓPIA DO PEDIDO PARA A EMBALAGEM ────────────────────────────────────────
// Pedido da Bárbara em 22/10/2026: a Ju entrou só para embalar e não vê o sistema. Sai uma
// folha por pedido, impressa junto com as etiquetas da Frenet, com o que vai no pacote peça a
// peça (conjunto aberto nas peças dele, cada uma com a sua cor e tamanho), o saco e os avisos.
// O nome em destaque é o da ETIQUETA (endereço de entrega), que é o que a Ju tem na mão para
// casar a folha com a etiqueta. Pouca tinta, como as fichas do corte: só traço preto.
const COPIA_GRANDE_MIN = 5; // o mesmo GRANDE_MIN do card PRONTOS PARA ENVIO

/** Itens do pedido → linhas da folha. Conjunto vira as peças dele. Pura (testes). */
function copiaLinhas(itens) {
  const tamRot = (key, tam) => {
    const def = MODELOS[key];
    if (def && def.tamanhoUnico) return 'Único';
    return tamanhosDe(def)[tam] || '—';
  };
  const nomeDe = key => (MODELOS[key] && MODELOS[key].nome) || key;
  return (itens || []).map(it => {
    const conjunto = !!CONJUNTO_PECAS[it.modelKey];
    // requisitosDoItem é a mesma conta do estoque: cor no nome da arara ("CINZA" do pedido → "Cinza")
    // e tamanho fora da grade no maior tamanho
    const reqs = requisitosDoItem(it);
    const pecas = reqs.length
      ? reqs.map(r => ({ nome: nomeDe(r.key), cor: r.cor, tam: tamRot(r.key, r.tam) }))
      : [{ nome: nomeDe(it.modelKey), cor: it.cor, tam: tamRot(it.modelKey, it.tam) }];
    return { nome: nomeDe(it.modelKey), cor: it.cor, qtd: it.qtd || 1, conjunto, pecas };
  });
}

/** Total de peças soltas que entram no pacote (conjunto de 2 conta 2). Pura (testes). */
function copiaTotalPecas(linhas) {
  return linhas.reduce((s, l) => s + l.qtd * l.pecas.length, 0);
}

/** "Jundiaí-SP" + "SP" → "Jundiaí/SP" (a cliente às vezes digita o estado junto da cidade). Pura (testes). */
function copiaCidade(cidade, uf) {
  const c = String(cidade || '').trim(), u = String(uf || '').trim().toUpperCase();
  if (!u) return c;
  const m = /^(.*?)\s*[-/,]\s*([A-Za-z]{2})$/.exec(c);
  return (m && m[2].toUpperCase() === u ? m[1] : c) + '/' + u;
}

// Os pedidos que o robô acabou de montar na Frenet (o último lote)
function copiaImprimirLote() {
  const res = loadLocal('vc:etiquetas-resultado') || {};
  copiaImprimir((res.itens || []).filter(i => i.ok).map(i => i.numero));
}

// Botão do card "imprimir pedidos": abre uma janela com a lista para marcar o que imprimir (10/11/2026,
// pedido dela: os avisos de OK/Cancelar não deixavam escolher). Vêm marcados os prontos com etiqueta do
// robô (ou todos, se nenhum tem) e os processados nas últimas 5 h.
const COPIA_PROCESSADOS_H = 5; // janela dos já processados que voltam na impressão
function copiaImprimirProntos() {
  const prontos = window._prontosEnvio || [];
  // Processados nas últimas 5 h (09/11/2026, 18 h pedido reduzido para 5 h por ela): a Bárbara pagou o carrinho, o robô gerou os códigos e
  // processou na Shopify, e os 58 pedidos sumiram dos prontos antes de ela imprimir as cópias. Entram
  // os que têm etiqueta baixada pelo robô (o copiaImprimir confere, depois de abrir a janela).
  const recentes = copiaProcessadosRecentes().filter(n => !prontos.some(p => p.numero === n));
  if (!prontos.length && !recentes.length) { alert('Nenhum pedido pronto para envio agora.'); return; }
  const res = loadLocal('vc:etiquetas-resultado') || {};
  const comEtiqueta = new Set(prontos.filter(p => !etqPendentes([p], res).length).map(p => p.numero));
  copiaSelecaoAbrir(prontos, recentes, comEtiqueta);
}

/** Janela de escolha do que imprimir. `comEtiqueta` = Set dos prontos com etiqueta do robô. */
function copiaSelecaoAbrir(prontos, recentes, comEtiqueta) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const marcarProntos = n => comEtiqueta.size ? comEtiqueta.has(n) : true;
  const desde = Date.now() - COPIA_PROCESSADOS_H * 3600000;
  const hora = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
  const linha = (grupo, numero, cliente, info, tag, marcado) => `<label style="display:flex;align-items:center;gap:10px;padding:7px 4px;border-bottom:1px solid var(--border);cursor:pointer">
      <input type="checkbox" class="copia-marca" data-grupo="${grupo}" data-numero="${esc(numero)}"${marcado ? ' checked' : ''}>
      <span style="font-weight:700;min-width:58px">${esc(numero)}</span>
      <span style="flex:1;min-width:0"><span class="copia-nome" data-numero="${esc(numero)}" style="font-weight:600">${esc(cliente)}</span><span style="display:block;font-size:11px;color:var(--text-sec);white-space:pre-line">${esc(info)}</span></span>
      ${tag}</label>`;
  const tagEtq = tem => tem
    ? '<span style="font-size:10px;padding:2px 6px;border-radius:8px;background:#dcfce7;color:#166534;white-space:nowrap">etiqueta do robô</span>'
    : '<span style="font-size:10px;padding:2px 6px;border-radius:8px;background:#f3f4f6;color:#6b7280;white-space:nowrap">sem etiqueta</span>';
  // 10/11/2026, ela: "tem que ter o nome e o que é o pedido". Peças pelo mesmo copiaLinhas da folha impressa.
  const resumoItens = itens => { try { return copiaResumoItens(itens); } catch (_) { return ''; } };
  const blocoProntos = prontos.map(p => linha('pronto', p.numero, p.cliente,
    [resumoItens(p.itens), `${p.data ? new Date(p.data).toLocaleDateString('pt-BR') + ' · ' : ''}${p.pecas} peça${p.pecas > 1 ? 's' : ''}${p.parcial ? ' · envio parcial' : ''}`].filter(Boolean).join('\n'),
    tagEtq(comEtiqueta.has(p.numero)), marcarProntos(p.numero))).join('');
  const blocoRecentes = recentes.map(n => {
    const rem = (window._shopifyProcessados || []).filter(p => p.numero === n && Date.parse(p.enviado_em) >= desde);
    const itens = rem.flatMap(r => r.itens || []);
    const pecas = itens.reduce((t, i) => t + (i.qtd || 1), 0);
    const det = (window._shopifyDetalhados || []).find(p => p.numero === n);
    // Processado sai da lista de abertos: o nome vem do /api/etiquetas-dados logo depois de abrir (copia-nome)
    return linha('recente', n, det && det.cliente ? det.cliente : 'carregando o nome...',
      [resumoItens(itens), `processado às ${hora(rem.length ? rem[rem.length - 1].enviado_em : '')} · ${pecas} peça${pecas > 1 ? 's' : ''}`].filter(Boolean).join('\n'), tagEtq(true), true);
  }).join('');
  const titulo = t => `<div style="margin:14px 0 4px;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-ter)">${t}</div>`;

  let m = document.getElementById('modal-copia');
  if (!m) {
    m = document.createElement('div');
    m.id = 'modal-copia';
    m.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;align-items:center;justify-content:center;padding:16px';
    m.addEventListener('click', e => { if (e.target === m) m.style.display = 'none'; });
    document.body.appendChild(m);
  }
  m.innerHTML = `<div style="background:var(--surface);border-radius:12px;max-width:620px;width:100%;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.3)">
    <div style="padding:18px 22px 6px;display:flex;align-items:center;gap:10px">
      <i class="ti ti-printer" style="font-size:22px;color:#16a34a"></i>
      <span style="font-weight:700;font-size:16px">Imprimir pedidos</span>
      <button id="copia-fechar" title="Fechar" style="margin-left:auto;background:none;border:none;cursor:pointer;font-size:20px;line-height:1;color:var(--text-ter);padding:4px 6px">&times;</button>
    </div>
    <div style="padding:0 22px;font-size:12px;color:var(--text-sec)">Marque os pedidos que vão sair na impressão. No papel 10x15 cada pedido sai com a etiqueta da Frenet antes da cópia, quando o robô já tem a etiqueta paga.</div>
    <div style="padding:0 22px 4px;display:flex;gap:14px;font-size:12px;margin-top:8px">
      <a href="#" id="copia-todos" style="color:var(--text-sec)">marcar todos</a>
      <a href="#" id="copia-nenhum" style="color:var(--text-sec)">desmarcar todos</a>
    </div>
    <div id="copia-lista" style="padding:0 22px;overflow-y:auto;font-size:13px">
      ${prontos.length ? titulo(`Prontos para envio (${prontos.length})`) + blocoProntos : ''}
      ${recentes.length ? titulo(`Processados nas últimas ${COPIA_PROCESSADOS_H} h (${recentes.length})`) + blocoRecentes
        + '<div style="font-size:10px;color:var(--text-ter);padding:4px">Destes só sai quem já tem a etiqueta baixada pelo robô.</div>' : ''}
    </div>
    <div style="padding:14px 22px;display:flex;gap:10px;justify-content:flex-end;border-top:1px solid var(--border);margin-top:10px">
      <button class="btn-outline" id="copia-cancelar">Cancelar</button>
      <button id="copia-ok" style="background:#16a34a;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-weight:600;cursor:pointer"></button>
    </div>
  </div>`;
  const marcas = () => [...m.querySelectorAll('.copia-marca')];
  const contar = () => {
    const n = marcas().filter(c => c.checked).length;
    const b = m.querySelector('#copia-ok');
    b.textContent = n ? `Imprimir ${n} pedido${n > 1 ? 's' : ''}` : 'Imprimir';
    b.disabled = !n; b.style.opacity = n ? '1' : '.5';
  };
  marcas().forEach(c => c.addEventListener('change', contar));
  m.querySelector('#copia-todos').onclick = e => { e.preventDefault(); marcas().forEach(c => { c.checked = true; }); contar(); };
  m.querySelector('#copia-nenhum').onclick = e => { e.preventDefault(); marcas().forEach(c => { c.checked = false; }); contar(); };
  m.querySelector('#copia-fechar').onclick = m.querySelector('#copia-cancelar').onclick = () => { m.style.display = 'none'; };
  // copiaImprimir abre a janela antes de qualquer await, ainda dentro deste clique (senão vira pop-up bloqueado)
  m.querySelector('#copia-ok').onclick = () => {
    const sel = g => marcas().filter(c => c.checked && c.dataset.grupo === g).map(c => c.dataset.numero);
    const p = sel('pronto'), r = sel('recente');
    if (!p.length && !r.length) return;
    m.style.display = 'none';
    copiaImprimir(p, r);
  };
  contar();
  m.style.display = 'flex';
  // Nome dos já processados (e de quem veio sem nome): mesmo endpoint da janela de etiquetas
  const semNome = [...m.querySelectorAll('.copia-nome')].filter(s => /carregando/.test(s.textContent)).map(s => s.dataset.numero);
  if (semNome.length) {
    etqBuscarDados(semNome).then(dados => {
      m.querySelectorAll('.copia-nome').forEach(s => { const d = dados[s.dataset.numero]; if (d && d.nome) s.textContent = d.nome; else if (/carregando/.test(s.textContent)) s.textContent = 'já processado'; });
    }).catch(() => { m.querySelectorAll('.copia-nome').forEach(s => { if (/carregando/.test(s.textContent)) s.textContent = 'já processado'; }); });
  }
}

/** Peças do pedido em uma linha: "Macacão Amplo Preto PP · 2× Vestido Amplo Marrom P". Pura (testes). */
function copiaResumoItens(itens) {
  return copiaLinhas(itens).map(l => {
    const tam = l.pecas[0] && l.pecas[0].tam && l.pecas[0].tam !== '—' ? ' ' + l.pecas[0].tam : '';
    return `${l.qtd > 1 ? l.qtd + '× ' : ''}${l.nome}${l.cor ? ' ' + l.cor : ''}${tam}`;
  }).join(' · ');
}

/** Pedidos com remessa criada na Shopify nas últimas 5 h, do mais antigo para o mais novo. */
function copiaProcessadosRecentes(agora = Date.now()) {
  const desde = agora - COPIA_PROCESSADOS_H * 3600000, vistos = new Set();
  return (window._shopifyProcessados || [])
    .filter(p => p.enviado_em && Date.parse(p.enviado_em) >= desde)
    .sort((a, b) => Date.parse(a.enviado_em) - Date.parse(b.enviado_em))
    .map(p => p.numero).filter(n => !vistos.has(n) && vistos.add(n));
}

// ─── ETIQUETA DA FRENET INTERCALADA COM A CÓPIA DO PEDIDO (09/11/2026) ──────────
// A Bárbara imprimia as etiquetas na Frenet e as cópias aqui, em ordens diferentes, e perdia tempo
// casando uma com a outra. O robô do notebook baixa a etiqueta paga, guarda o PDF e a página já em
// imagem (PNG 300 dpi) em /api/etiqueta-pdf, e aqui a imagem entra logo antes da cópia do mesmo pedido.
// Imagem pronta, e não pdf.js no navegador: com 59 etiquetas a aba do painel, em segundo plano atrás da
// janela de impressão, travou em "Preparando..." (09/11/2026).
// Pedir pressa ao robô = gravar `impressao-pedido`; ele responde em `etiquetas-pdf.pedido_atendido`.
async function etqImagensDisponiveis(numeros) {
  const r = await fetch('/api/etiqueta-pdf?numeros=' + encodeURIComponent(numeros.join(',')), { cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  return new Set((r.ok && j.png) || []);
}
// O "imprimir pedidos" também usa para saber quais processados recentes têm etiqueta
const etqPdfsDisponiveis = etqImagensDisponiveis;

/** { '#9266': [endereço da imagem] } das etiquetas que o robô já baixou. `aviso(texto)` mostra o andamento. */
async function copiaEtiquetasFrenet(numeros, aviso) {
  let tem = await etqImagensDisponiveis(numeros);
  const faltam = numeros.filter(n => !tem.has(n));
  if (faltam.length) {
    const res = await etqLerResultado();
    const roboVivo = res && res.robo_visto_em && Date.now() - new Date(res.robo_visto_em).getTime() < 20 * 60000;
    if (roboVivo) {
      const em = new Date().toISOString();
      await salvarNuvemREST('impressao-pedido', { em, numeros: faltam });
      const ate = Date.now() + 4 * 60000;
      while (Date.now() < ate) {
        aviso(`Baixando as etiquetas da Frenet pelo robô do notebook... (${tem.size} de ${numeros.length})`);
        await new Promise(r => setTimeout(r, 6000));
        let feito = false;
        try {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/vc_modelos?id=eq.etiquetas-pdf&select=dados`, { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, cache: 'no-store' });
          const j = r.ok ? await r.json() : [];
          feito = !!(j[0] && j[0].dados && j[0].dados.pedido_atendido === em);
        } catch (_) {}
        tem = await etqImagensDisponiveis(numeros);
        if (feito || tem.size === numeros.length) break;
      }
    }
  }
  const out = {};
  for (const numero of numeros.filter(n => tem.has(n)))
    out[numero] = [location.origin + '/api/etiqueta-pdf?png=1&numero=' + encodeURIComponent(numero.replace(/\D/g, ''))];
  return out;
}

async function copiaImprimir(numeros, processadosRecentes = []) {
  numeros = [...new Set(numeros || [])];
  if (!numeros.length && !processadosRecentes.length) { alert('Nenhum pedido para imprimir.'); return; }
  // A janela abre já no clique: aberta depois do fetch, o navegador bloqueia como pop-up
  const win = window.open('', '_blank');
  if (!win) { alert('O navegador bloqueou a janela de impressão. Libere os pop-ups do painel e tente de novo.'); return; }
  win.document.write('<p style="font-family:Arial;padding:20px">Carregando os pedidos...</p>');

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const detalhe = {};
  (window._shopifyDetalhados || []).forEach(p => { detalhe[p.numero] = p; });
  // Já processados (09/11/2026): entram só os que têm etiqueta baixada pelo robô, com as peças da remessa
  if (processadosRecentes.length) {
    try {
      const tem = await etqPdfsDisponiveis(processadosRecentes);
      const desde = Date.now() - COPIA_PROCESSADOS_H * 3600000;
      for (const n of processadosRecentes) {
        if (!tem.has(n) || numeros.includes(n)) continue;
        const remessas = (window._shopifyProcessados || []).filter(p => p.numero === n && Date.parse(p.enviado_em) >= desde);
        if (!detalhe[n]) detalhe[n] = { numero: n, data: null, itens: remessas.flatMap(r => r.itens || []) };
        numeros.push(n);
      }
    } catch (e) { console.warn('[processados recentes]', e.message); }
  }
  if (!numeros.length) { win.document.open(); win.document.write('<p style="font-family:Arial;padding:20px">Nenhum pedido para imprimir.</p>'); win.document.close(); return; }
  const dados = {};
  try {
    Object.assign(dados, await etqBuscarDados(numeros));
  } catch (e) {
    // Sem a Shopify a folha ainda sai com as peças (que vêm da tela); falta só nome da etiqueta e observação
    console.warn('[cópia do pedido] dados de entrega não lidos:', e.message);
  }
  const lote = loadLocal('vc:etiquetas-pedido') || {};
  const sacoLote = {};
  (lote.pedidos || []).forEach(p => { sacoLote[p.numero] = p.saco; });
  const feitos = (loadLocal('vc:etiquetas-resultado') || {}).feitos || {};

  // 10x15 é o padrão: a Bárbara imprime a cópia na mesma impressora térmica da etiqueta (22/10/2026)
  let formato = '10x15';
  try { formato = localStorage.getItem('vc:copia-formato') || '10x15'; } catch (_) {}
  // Etiqueta da Frenet antes da cópia de cada pedido (09/11/2026), só no papel 10x15
  let etqImgs = {};
  if (formato === '10x15') {
    const aviso = t => { try { win.document.open(); win.document.write('<p style="font-family:Arial;padding:20px">' + t + '</p>'); win.document.close(); } catch (_) {} };
    try { etqImgs = await copiaEtiquetasFrenet(numeros, aviso); } catch (e) { console.warn('[etiquetas Frenet]', e.message); }
  }
  const semEtiqueta = formato === '10x15' ? numeros.filter(n => !etqImgs[n]) : [];

  const folhas = [], semPecas = [];
  for (const numero of numeros) {
    const ped = detalhe[numero];
    if (!ped || !ped.itens || !ped.itens.length) { semPecas.push(numero); continue; }
    const d = dados[numero] || {};
    const linhas = copiaLinhas(ped.itens);
    const total = copiaTotalPecas(linhas);
    // O menor entre o saco do lote e o da regra atual (09/11/2026): lote gravado antes da correção dos
    // sacos (parcial pesado inteiro, peça leve sozinha no M) mandava embalar num saco maior que o preciso.
    // Embalar menor que o declarado na etiqueta não gera divergência na Frenet; maior, sim.
    const ORDEM_SACO = ['P', 'M', 'G', 'GG'];
    const saco = [sacoLote[numero], d.saco].filter(s => ORDEM_SACO.includes(s)).sort((a, b) => ORDEM_SACO.indexOf(a) - ORDEM_SACO.indexOf(b))[0] || sacoLote[numero] || d.saco;
    const servico = (feitos[numero] && feitos[numero].servico) || d.metodo;
    const nomeEtq = d.nome || ped.cliente || 'Cliente';
    const avisos = [];
    if (ped.itens.reduce((s, i) => s + (i.qtd || 0), 0) >= COPIA_GRANDE_MIN)
      avisos.push('<b>PEDIDO GRANDE</b>: conferir peça por peça, embalar com capricho e colocar brinde');
    if (ped.parcial) avisos.push('<b>PARCIAL</b>: parte deste pedido já foi enviada antes. Vão só as peças desta folha');
    if (d.troca) avisos.push('<b>TROCA</b>: pedido de troca da cliente');
    if (d.obs) avisos.push('<b>A CLIENTE ESCREVEU</b>: ' + esc(d.obs));

    // Cada modelo do pedido é um <tbody> próprio, separado do seguinte por linha grossa
    // (Bárbara, 22/10/2026: separar bem um modelo do outro; o conjunto fica junto das peças dele)
    const corpo = linhas.map(l => {
      if (!l.conjunto) {
        const p = l.pecas[0];
        return `<tbody class="grupo"><tr><td class="cx-td"><span class="cx"></span></td><td class="q">${l.qtd}×</td>
          <td><b>${esc(p.nome)}</b></td><td>${esc(p.cor)}</td><td class="t">${esc(p.tam)}</td></tr></tbody>`;
      }
      // Sem quantidade na linha do conjunto (Bárbara, 22/10/2026: "confunde"): quem conta são as peças embaixo
      return `<tbody class="grupo"><tr class="cj"><td></td><td></td><td colspan="3"><b>${esc(l.nome)}</b> <span class="cj-n">(${l.pecas.length} peças, ${esc(l.cor)})</span></td></tr>`
        + l.pecas.map(p => `<tr><td class="cx-td"><span class="cx"></span></td><td class="q">${l.qtd}×</td>
          <td class="sub">${esc(p.nome)}</td><td>${esc(p.cor)}</td><td class="t">${esc(p.tam)}</td></tr>`).join('') + '</tbody>';
    }).join('');

    const dt = ped.data ? new Date(ped.data).toLocaleDateString('pt-BR') : '';
    folhas.push((etqImgs[numero] || []).map(src => `<section class="etq"><img src="${src}" alt="etiqueta ${esc(numero)}"></section>`).join('') + `<section class="folha">
      <div class="topo">
        <div><div class="marca">Vista Conecte · cópia do pedido</div><div class="num">${esc(numero)}</div></div>
        <div class="meta">${dt ? 'pedido de ' + esc(dt) : ''}${servico ? '<br>' + esc(servico) : ''}</div>
      </div>
      <div class="dest">
        <div class="rl">Nome na etiqueta</div>
        <div class="nome">${esc(nomeEtq)}</div>
        <div class="end">${[copiaCidade(d.cidade, d.uf), d.cep ? 'CEP ' + esc(d.cep) : ''].filter(Boolean).map(esc).join(' · ')}</div>
      </div>
      ${avisos.length ? `<div class="avisos">${avisos.map(a => `<div>${a}</div>`).join('')}</div>` : ''}
      <table>
        <thead><tr><th></th><th>Qtd</th><th style="text-align:left">Peça</th><th style="text-align:left">Cor</th><th>Tam.</th></tr></thead>
        ${corpo}
      </table>
      <div class="rodape">
        <div class="tot">Total no pacote: <b>${total} peça${total > 1 ? 's' : ''}</b></div>
        ${saco ? `<div class="saco">SACO <b>${esc(saco)}</b></div>` : ''}
      </div>
      <div class="assina">Embalado por ____________________</div>
    </section>`);
  }

  if (!folhas.length) {
    win.document.open();
    win.document.write(`<p style="font-family:Arial;padding:20px">Não achei as peças destes pedidos na tela (${esc(semPecas.join(', '))}). Eles podem já ter sido enviados.</p>`);
    win.document.close();
    return;
  }

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><title>Cópia dos pedidos (${folhas.length})</title>
<style id="pagina"></style>
<style>
  /* Pouca tinta, mesma regra das fichas do corte: nenhum fundo cheio, só traço preto. */
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Arial,sans-serif;color:#000;background:#fff;font-size:12px}
  .barra{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid #999;font-size:13px}
  .barra button{font-size:13px;padding:6px 14px;border:1px solid #000;border-radius:6px;background:#fff;cursor:pointer}
  .barra button.on{font-weight:700;border-width:2px}
  .barra .imp{margin-left:auto;font-weight:700}
  .aviso-falta{padding:8px 16px;color:#b91c1c;font-size:12px}
  .folha{padding:8mm 10mm;break-inside:avoid;page-break-inside:avoid;border-bottom:1px dashed #000}
  .topo{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #000;padding-bottom:5px}
  .marca{font-size:8px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#444}
  .num{font-size:26px;font-weight:900;line-height:1.05}
  .meta{text-align:right;font-size:11px;line-height:1.5}
  .dest{padding:7px 0;border-bottom:1px solid #000}
  .rl{font-size:8px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:#444}
  .nome{font-size:20px;font-weight:900;text-transform:uppercase;line-height:1.15}
  .end{font-size:11px}
  .avisos{border:2px solid #000;padding:5px 8px;margin-top:7px;font-size:12px;line-height:1.45}
  table{width:100%;border-collapse:collapse;margin-top:7px}
  th{font-size:8px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;padding:4px 6px;border-bottom:1px solid #000;text-align:center}
  td{padding:6px;border-bottom:1px solid #bbb;font-size:13px;vertical-align:middle}
  .cx-td{width:26px}
  .cx{display:inline-block;width:15px;height:15px;border:1.5px solid #000}
  .q{width:38px;text-align:center;font-weight:800}
  .t{width:60px;text-align:center;font-size:16px;font-weight:900}
  .cj td{border-bottom:none;padding-bottom:0}
  .grupo + .grupo tr:first-child td{border-top:3px solid #000}
  .cj-n{font-size:11px;font-weight:400}
  .sub{padding-left:18px}
  .rodape{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:9px;font-size:13px}
  /* Saco em caixa grande (Bárbara, 22/10/2026): é a primeira coisa que a Ju pega */
  .saco{border:3px solid #000;padding:3px 12px;font-size:16px;font-weight:800;letter-spacing:.06em}
  .saco b{font-size:26px;font-weight:900;margin-left:4px}
  .assina{font-size:11px;margin-top:10px}
  /* 10x15: uma folha por etiqueta térmica */
  body.f10x15 .folha{padding:3mm 2mm;border-bottom:none;break-after:page;page-break-after:always}
  body.f10x15 .num{font-size:22px}
  body.f10x15 .nome{font-size:16px}
  body.f10x15 td{padding:4px;font-size:11px}
  body.f10x15 .t{font-size:13px;width:44px}
  body.f10x15 .q{width:30px}
  body.f10x15 .rodape{font-size:11px}
  /* Etiqueta da Frenet (PDF 10,5x14,8 cm) numa página própria, sem margem, antes da cópia */
  .etq{display:none}
  body.f10x15 .etq{display:block;page:etiqueta;break-after:page;page-break-after:always}
  .etq img{display:block;width:100mm;height:150mm;object-fit:contain;margin:0 auto}
  /* No papel, a imagem ocupa a área imprimível (100vh = página menos margens), não 150 mm fixos.
     A etiqueta "pulava" (foto da Bárbara, 09/11/2026): com qualquer margem imposta na impressão
     (diálogo em "Mínimas"/"Personalizadas" ou área não imprimível do driver), os 150 mm não cabiam,
     o navegador cortava a imagem e o rodapé (Remetente) saía sozinho na etiqueta seguinte, que
     ia quase em branco. Assim ela encolhe o necessário e nunca passa para a próxima etiqueta. */
  @media print{.etq img{width:100%;height:calc(100vh - 1px);max-height:150mm}}
  @page etiqueta{size:100mm 150mm;margin:0}
  @media screen{body.f10x15 .etq{border-bottom:1px dashed #000;padding:4mm 0}}
  @media screen{.folha{max-width:190mm;margin:0 auto}}
  @media print{.barra,.aviso-falta{display:none}}
</style></head><body class="f${formato}">
  <div class="barra">
    <span>Papel:</span>
    <button data-f="10x15" onclick="formato('10x15')">Etiqueta 10x15 (1 por etiqueta)</button>
    <button data-f="a4" onclick="formato('a4')">Folha A4 (2 pedidos por folha)</button>
    <button class="imp" onclick="window.print()">Imprimir ${folhas.length} pedido${folhas.length > 1 ? 's' : ''}</button>
  </div>
  ${semPecas.length ? `<div class="aviso-falta">Ficaram de fora (já enviados ou sem peças na tela): ${esc(semPecas.join(', '))}</div>` : ''}
  ${semEtiqueta.length ? `<div class="aviso-falta">Sem etiqueta da Frenet ainda (pague no carrinho e imprima de novo): ${esc(semEtiqueta.join(', '))}</div>` : ''}
  ${folhas.join('')}
  <script>
    function formato(f) {
      document.body.className = 'f' + f;
      document.getElementById('pagina').textContent = f === '10x15'
        ? '@page{size:100mm 150mm;margin:3mm}'
        : '@page{size:A4;margin:6mm}';
      document.querySelectorAll('.barra [data-f]').forEach(b => b.classList.toggle('on', b.dataset.f === f));
      try { localStorage.setItem('vc:copia-formato', f); } catch (_) {}
    }
    formato(${JSON.stringify(formato)});
  <\/script>
</body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

// ─── CARD: TEMPO DE LIBERAÇÃO (dias úteis do pagamento ao envio) ─────────────
// Pedido da Bárbara em 15/09/2026 ("é legal ir acompanhando esses dados"). A conta é
// feita em /api/shopify-tempo-liberacao (GraphQL leve, ~800 pedidos de 90 dias); aqui só
// se desenha. Lido na abertura e a cada 30 min, fora do ciclo de 1 minuto dos pedidos:
// é histórico, muda devagar, e cada leitura são 4 páginas da Shopify.
//
// Regras da conta (as mesmas do endpoint): só pedido pago e não cancelado; "liberado" é
// a primeira remessa da Shopify; retirada em loja fica fora; dia útil desconta fim de
// semana e feriado nacional; as semanas são de ENVIO (quem saiu naquela semana, quanto
// levou), porque por semana de pagamento a média parece cair enquanto a fila só cresce.
const TL_INTERVALO = 30 * 60 * 1000;

async function carregarTempoLiberacao() {
  if (ehPerfilDeUmaAba()) return; // oficina e modelagem não alcançam /api/shopify-*
  try {
    const r = await fetch('/api/shopify-tempo-liberacao');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const dados = await r.json();
    if (dados.erro) throw new Error(dados.erro);
    window._tempoLiberacao = dados;
  } catch (e) {
    window._tempoLiberacaoErro = e.message || 'falha';
  }
  renderTempoLiberacao();
}

// Número com vírgula e uma casa ("7,4"); "—" quando não há pedido na janela
const tlNum = v => v == null ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
const tlPlural = (n, s, p) => `${n} ${n === 1 ? s : p}`;

function tempoLiberacaoHTML(d) {
  // Os três números do topo (7 dias, 30 dias, fila) saíram a pedido da Bárbara em
  // 15/09/2026: o card é só o gráfico de colunas. O endpoint continua devolvendo tudo.
  let html = '';

  // Distribuição dos enviados de 30 dias em colunas (a Bárbara pediu em 15/09/2026 que a
  // barra de faixas virasse gráfico e que o de semanas saísse). Cada coluna é uma faixa de
  // dias úteis; a altura é a porcentagem, o número em cima também, e a quantidade fica no
  // rodapé. Verde é o que saiu rápido, vermelho o que passou de duas semanas úteis.
  const f = d.faixas, tot = f.ate2 + f.de3a5 + f.de6a10 + f.mais11;
  if (tot) {
    // O card mora na linha dos mini-cards (Bárbara, 15/09/2026: "ficou muito grandão"),
    // então o rótulo da faixa é curto ("3 a 5") e o nome inteiro fica no title da coluna.
    const partes = [
      ['até 2 dias', 'até 2 dias úteis', f.ate2, '#16a34a'], ['3 a 5 dias', '3 a 5 dias úteis', f.de3a5, '#84cc16'],
      ['6 a 10 dias', '6 a 10 dias úteis', f.de6a10, '#f59e0b'], ['11+ dias', '11 ou mais dias úteis', f.mais11, '#dc2626'],
    ];
    const pct = n => Math.round(100 * n / tot);
    const maxPct = Math.max(1, ...partes.map(([, , n]) => pct(n)));
    html += '<div class="tl-colunas">'
      + partes.map(([curto, nome, n, cor]) => {
          const alt = Math.max(3, Math.round(36 * pct(n) / maxPct));
          return `<div class="tl-col" title="${nome}: ${tlPlural(n, 'pedido', 'pedidos')}"><b>${pct(n)}%</b>`
            + `<div class="tl-bar" style="height:${alt}px;background:${cor}"></div>`
            + `<div class="tl-dia">${curto}</div><div class="tl-qtd">${tlPlural(n, 'pedido', 'pedidos')}</div></div>`;
        }).join('')
      + '</div>';
  } else {
    html += '<div class="tl-sub">nenhum envio nos últimos 30 dias</div>';
  }
  return html;
}

function renderTempoLiberacao() {
  const el = document.getElementById('dash-tempo');
  const sub = document.getElementById('dash-tempo-sub');
  if (!el) return;
  const d = window._tempoLiberacao;
  if (!d) {
    el.textContent = window._tempoLiberacaoErro
      ? 'não deu para ler agora (' + window._tempoLiberacaoErro + '); tenta de novo em 30 min'
      : 'carregando…';
    return;
  }
  el.innerHTML = tempoLiberacaoHTML(d);
  if (sub) sub.textContent = 'dias úteis do pagamento ao envio · 30 dias · '
    + new Date(d.gerado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// ─── CARD: HOJE (gasto com tráfego, ROAS do dia, faturamento da Shopify) ─────
// Pedido da Bárbara em 18/09/2026. A conta é do /api/painel-diario (gasto da Meta por dia
// × pedidos pagos da Shopify criados no dia, ambos no fuso de Brasília); aqui só se pede
// dias=2 (hoje e ontem, pra ter com o que comparar) e se desenha. Lido na abertura e a
// cada 5 minutos, fora do ciclo de 1 minuto dos pedidos: o gasto da Meta demora a
// atualizar de qualquer jeito, e cada leitura são duas chamadas de API.
//
// O ROAS grande é o REAL: receita paga da Shopify ÷ gasto na Meta. O que a Meta atribui
// pelo pixel (roas_meta) fica na linha de baixo, só de referência, porque costuma vir
// maior do que a venda de verdade.
const DIA_INTERVALO = 5 * 60 * 1000;

async function carregarDiaHoje() {
  if (ehPerfilDeUmaAba()) return; // oficina e modelagem não alcançam /api
  try {
    const r = await fetch('/api/painel-diario?dias=2&t=' + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const dados = await r.json();
    if (dados.erro) throw new Error(dados.erro);
    window._diaHoje = dados;
    window._diaHojeErro = null;
  } catch (e) {
    window._diaHojeErro = e.message || 'falha';
  }
  renderDiaHoje();
}

// ROAS com vírgula e duas casas ("2,34"); "—" sem gasto no dia
const diaRoasFmt = v => v ? v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';

function renderDiaHoje() {
  const sub = document.getElementById('dash-dia-sub');
  if (!sub) return;
  const set = (id, txt, cls) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = txt;
    if (cls !== undefined) el.className = 'mini-val' + (cls ? ' ' + cls : '');
  };
  const d = window._diaHoje;
  if (!d) {
    sub.textContent = window._diaHojeErro
      ? 'não deu para ler agora (' + window._diaHojeErro + '); tenta de novo em 5 min'
      : 'carregando…';
    return;
  }
  const vazio = { gasto_meta: 0, roas_real: 0, roas_meta: 0, receita: 0, pedidos: 0, ticket: 0 };
  const hojeStr = d.periodo.ate;
  const hoje = (d.linhas || []).find(l => l.dia === hojeStr) || vazio;
  const ontem = (d.linhas || []).find(l => l.dia !== hojeStr) || vazio;
  const brDia = s => s.slice(8, 10) + '/' + s.slice(5, 7);

  // Gasto: sem token da Meta o número fica "—" e o motivo vai na linha de baixo
  if (d.meta_ok) {
    set('dia-gasto', fmtBRL(hoje.gasto_meta), '');
    set('dia-gasto-sub', 'ontem ' + fmtBRL(ontem.gasto_meta));
  } else {
    set('dia-gasto', '—', '');
    set('dia-gasto-sub', 'Meta não respondeu: ' + (d.meta_erro || 'sem dado'));
  }

  // ROAS real: verde de 2,5 pra cima, vermelho abaixo de 1,5 (com a margem de hoje,
  // abaixo disso o anúncio não se paga), neutro no meio
  const roas = hoje.roas_real;
  const cls = !roas ? '' : roas >= 2.5 ? 'dia-ok' : roas < 1.5 ? 'dia-ruim' : '';
  set('dia-roas', diaRoasFmt(roas), cls);
  set('dia-roas-sub', (d.meta_ok ? 'Meta atribui ' + diaRoasFmt(hoje.roas_meta) + ' · ' : '') + 'ontem ' + diaRoasFmt(ontem.roas_real));

  // Faturamento: só pedidos pagos (mesma regra do Financeiro), criados hoje
  set('dia-fat', fmtBRL(hoje.receita), '');
  set('dia-fat-sub', hoje.pedidos + (hoje.pedidos === 1 ? ' pedido pago' : ' pedidos pagos')
    + (hoje.pedidos ? ' · ticket ' + fmtBRL(hoje.ticket) : '')
    + ' · ontem ' + fmtBRL(ontem.receita));

  sub.textContent = 'dia ' + brDia(hojeStr) + ' · atualizado '
    + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function renderProntosParaEnvio() {
  const el    = document.getElementById('dash-prontos');
  const totEl = document.getElementById('dash-prontos-total');
  if (!el) return;

  // Estoque de trabalho: cópia do estoque atual (será decrementado conforme aloca)
  const stock = {};
  for (const key of Object.keys(MODELOS)) {
    const saved = loadLocal('vc:' + key) || {};
    const cores = coresDoModelo(MODELOS[key], saved);
    stock[key] = {};
    cores.forEach(cor => {
      const ev = (saved.est && saved.est[cor]) || [];
      stock[key][cor] = ev.map(v => v || 0);
    });
  }

  // Foto do estoque ANTES de qualquer alocação. A troca de etiqueta usa isto para nunca
  // oferecer mais do que "ESTOQUE − PEDIDOS EM ABERTO" daquela cor/tamanho — a mesma conta
  // que as duas tabelas do modelo mostram lado a lado.
  const estoqueBruto = {};
  for (const k of Object.keys(stock)) {
    estoqueBruto[k] = {};
    for (const c of Object.keys(stock[k])) estoqueBruto[k][c] = stock[k][c].slice();
  }

  const estIdx = (key, tam) => (MODELOS[key] && MODELOS[key].tamanhoUnico) ? 0 : tam;
  const estGet = (key, cor, tam) => {
    const i = estIdx(key, tam);
    return (stock[key] && stock[key][cor] && stock[key][cor][i]) || 0;
  };
  const estDec = (key, cor, tam, q) => {
    const i = estIdx(key, tam);
    if (!stock[key]) stock[key] = {};
    if (!stock[key][cor]) stock[key][cor] = [];
    stock[key][cor][i] = ((stock[key][cor][i]) || 0) - q;
  };

  const reqsDoItem = requisitosDoItem;

  // Só pedidos PAGOS entram (exclui pendentes, autorizados, expirados, estornados, etc.)
  // 'paid' = pago integral | 'partially_refunded' = pago e com reembolso parcial (ainda enviável)
  const STATUS_PAGO = new Set(['paid', 'partially_refunded']);

  // Prioridade de liberação (alocação de estoque E exibição):
  //   1º ATRASADOS (pagos há 30+ dias, depois 15+) — quando a peça que faltava enfim chega,
  //      o pedido antigo tem que pegar essa peça antes de um pedido novo consumir. Sem isto
  //      o atrasado podia ficar esperando de novo (pedidos de MAIO abertos em 28/07/2026).
  //   2º PARCIAIS (já começaram a ser enviados)
  //   3º GRANDES (acima de 4 peças — senão ficam pra trás)
  //   → dentro de cada faixa, do mais antigo para o mais recente.
  //   0º PEDIDO DE TROCA (16/11/2026, Bárbara): ele nasce novo, mas a cliente espera desde a compra
  //      original e a peça antiga já voltou. A Aline #9679 (Macaquinho Marrom G, troca desde 08/10)
  //      ficava atrás de 2 pedidos novos e o card dizia "não está na produção" com 2 G na arara.
  const GRANDE_MIN = 5; // "acima de 4 itens"
  const totPecas = p => (p.itens || []).reduce((s, it) => s + (it.qtd || 0), 0);
  const atraso = p => {
    const d = diasDesde(p.data);
    return d >= PARADO_CRITICO ? 8 : d >= PARADO_ATENCAO ? 4 : 0;
  };
  //   URGENTE (08/12/2026, Bárbara, caso Daiane #10208): cliente com data marcada (aba Casos,
  //      tipo 'urgente') passa na frente de todo pedido comum, inclusive dos atrasados, quando
  //      a peça chega. Antes o URGENTE só pintava o selo e a peça ia pra quem comprou antes.
  //      Fica abaixo só da troca. Nada de avisar a cliente: a peça sai e o rastreio vai sozinho.
  const urgPrio = sacUrgentes();
  const prioridade = p => (p.troca ? 16 : 0) + (urgenteDoPedido(urgPrio, p.numero) ? 12 : 0) + atraso(p) + (p.parcial ? 2 : 0) + (totPecas(p) >= GRANDE_MIN ? 1 : 0);
  const detalhados = (window._shopifyDetalhados || [])
    .filter(p => STATUS_PAGO.has(p.financial_status))
    .sort((a, b) => (prioridade(b) - prioridade(a)) || (new Date(a.data || 0) - new Date(b.data || 0)));

  const prontos = [];
  const pendentes = []; // pagos que NÃO podem sair ainda — alimentam o card PEDIDOS PARADOS
  const aguardandoTroca = []; // pedido de troca com a peça separada, esperando a antiga chegar
  for (const ped of detalhados) {
    let reqs = [];
    for (const item of ped.itens) reqs = reqs.concat(reqsDoItem(item));
    if (reqs.length === 0) continue; // pedido sem itens mapeáveis

    const disponivel = reqs.every(r => estGet(r.key, r.cor, r.tam) >= r.qtd);
    if (!disponivel) {
      // Guarda o que impede o envio (peça a peça), pro card de pedidos parados
      const faltas = reqs
        .map(r => ({ ...r, falta: Math.max(0, r.qtd - estGet(r.key, r.cor, r.tam)) }))
        .filter(r => r.falta > 0);
      // reqs vai junto: a troca de etiqueta precisa saber o que este pedido travado JÁ tem
      // separado na arara, senão ofereceria essa peça para outro pedido.
      pendentes.push({ ...ped, faltas, reqs });
      continue;
    }

    reqs.forEach(r => estDec(r.key, r.cor, r.tam, r.qtd));
    // Pedido de troca de R$ 0 (19/10/2026): a peça fica separada para ele, mas só sai depois do
    // "conferido" da aba TROCAS. Fora da lista, a janela GERAR ETIQUETAS nem oferece.
    if (ped.aguarda_troca) { aguardandoTroca.push(ped); continue; }
    prontos.push({
      id:      ped.id,
      numero:  ped.numero,
      cliente: ped.cliente || 'Cliente',
      data:    ped.data,
      pecas:   ped.itens.reduce((s, i) => s + i.qtd, 0),
      itens:   ped.itens,
      url:     ped.url,
      parcial: ped.parcial,
      grande:  ped.itens.reduce((s, i) => s + i.qtd, 0) >= GRANDE_MIN,
      dias:    diasDesde(ped.data),
      valor:   ped.valor || 0,
    });
  }

  window._pedidosPendentes = pendentes;
  window._aguardandoTroca = aguardandoTroca; // o cartão da troca mostra a peça nova separada
  window._prontosEnvio = prontos; // a janela GERAR ETIQUETAS parte desta mesma lista
  renderPedidosParados();
  renderPedidosGrandes(prontos, pendentes, GRANDE_MIN);

  // O que sobrou na arara depois de separar os pedidos prontos — é desse saldo que
  // sai a troca de etiqueta, senão ela roubaria peça de pedido que já ia ser enviado.
  window._estoqueLivre = stock;
  window._estoqueBruto = estoqueBruto;
  renderTrocaEtiqueta();

  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

  // Converte índice de tamanho → rótulo (PP/P/M... ou numeração de calçado ou "Único")
  const sizeLabel = (key, tam) => {
    const def = MODELOS[key];
    if (def && def.tamanhoUnico) return 'Único';
    const arr = (def && def.tamanhos) || ['PP', 'P', 'M', 'G', 'GG'];
    return arr[tam] || '—';
  };

  if (totEl) totEl.textContent = prontos.length > 0
    ? `${prontos.length} pedido${prontos.length > 1 ? 's' : ''}` : '';

  const notaTroca = aguardandoTroca.length
    ? `<div style="font-size:11.5px;background:rgba(138,99,210,.10);border:1px solid rgba(138,99,210,.25);border-radius:8px;padding:7px 10px;margin-bottom:8px">
        <i class="ti ti-lock"></i> <b>${aguardandoTroca.length} pedido${aguardandoTroca.length > 1 ? 's' : ''} de troca com a peça separada, aguardando a peça antiga</b>
        (${aguardandoTroca.map(p => esc(p.numero) + ' ' + esc(p.cliente || '')).join(', ')}). Sai depois do "conferido" na aba TROCAS.
      </div>` : '';
  if (prontos.length === 0) {
    el.innerHTML = notaTroca + '<div style="font-size:12px;color:var(--text-ter);padding:8px 0">Nenhum pedido pronto para envio com o estoque atual.</div>';
    return;
  }

  el.innerHTML = notaTroca + `
    <table>
      <thead><tr>
        <th style="text-align:left;width:24px"></th>
        <th style="text-align:left">Pedido</th>
        <th style="text-align:left">Cliente</th>
        <th style="text-align:center">Data</th>
        <th style="text-align:center">Peças</th>
      </tr></thead>
      <tbody>
        ${(() => { const urg = sacUrgentes(); return prontos.map(p => ({ ...p, urgente: urgenteDoPedido(urg, p.numero) })).sort((a, b) => !!b.urgente - !!a.urgente); })().map((p, i) => {
          const dt = p.data
            ? new Date(p.data).toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit', year:'2-digit' })
            : '—';
          const itensHtml = p.itens.map(it => {
            const nome = (MODELOS[it.modelKey] && MODELOS[it.modelKey].nome) || it.modelKey;
            return `<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:12px">
              <span style="display:inline-block;min-width:26px;font-weight:700;color:#16a34a">${it.qtd}×</span>
              <span style="font-weight:600">${esc(nome)}</span>
              <span style="color:var(--text-sec)">— ${esc(it.cor)}</span>
              <span style="margin-left:auto;background:#eef2f0;border-radius:4px;padding:1px 8px;font-weight:600;color:var(--text-sec)">${esc(sizeLabel(it.modelKey, it.tam))}</span>
            </div>`;
          }).join('');
          const badgeParcial = p.parcial
            ? `&nbsp;<span style="font-size:9px;font-weight:700;background:rgba(245,158,11,0.16);color:#b45309;border-radius:3px;padding:1px 6px;letter-spacing:0.03em;vertical-align:middle">PARCIAL</span>`
            : '';
          const badgeGrande = p.grande
            ? `&nbsp;<span style="font-size:9px;font-weight:700;background:rgba(37,99,235,0.14);color:#1d4ed8;border-radius:3px;padding:1px 6px;letter-spacing:0.03em;vertical-align:middle">GRANDE ${p.pecas}</span>`
            : '';
          // Pedido que estava parado e agora pode sair: precisa saltar aos olhos da expedição,
          // senão volta a esperar atrás dos pedidos novos.
          const badgeAtrasado = p.dias >= PARADO_ATENCAO
            ? `&nbsp;<span style="font-size:9px;font-weight:700;background:${p.dias >= PARADO_CRITICO ? '#dc2626' : 'rgba(217,119,6,.85)'};color:#fff;border-radius:3px;padding:1px 6px;letter-spacing:0.03em;vertical-align:middle">ENVIAR PRIMEIRO · ${p.dias} dias</span>`
            : '';
          const pedidoCell = (p.url
            ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="font-weight:700;color:#16a34a;text-decoration:none" title="Abrir pedido na Shopify">${esc(p.numero)} <i class="ti ti-external-link" style="font-size:11px;vertical-align:-1px"></i></a>`
            : `<span style="font-weight:700;color:#16a34a">${esc(p.numero)}</span>`)
            + `&nbsp;<i class="ti ti-printer" onclick="event.stopPropagation();copiaImprimir([${esc(JSON.stringify(p.numero))}])" title="Imprimir a cópia deste pedido para a embalagem" style="cursor:pointer;color:var(--text-ter);font-size:13px;vertical-align:-1px"></i>`
            + seloUrgente(p.urgente) + badgeAtrasado + badgeParcial + badgeGrande;
          return `<tr class="pronto-row" style="cursor:pointer" onclick="togglePronto(${i})">
              <td style="text-align:center"><i class="ti ti-chevron-right" id="pronto-cev-${i}" style="transition:transform .15s;color:var(--text-ter)"></i></td>
              <td>${pedidoCell}</td>
              <td>${esc(p.cliente)}</td>
              <td style="text-align:center;font-size:11px;color:var(--text-sec)">${dt}</td>
              <td style="text-align:center;font-weight:600">${p.pecas}</td>
            </tr>
            <tr id="pronto-det-${i}" style="display:none">
              <td></td>
              <td colspan="4" style="padding:4px 8px 10px">
                <div style="background:#f7faf8;border:1px solid #e0eae4;border-radius:8px;padding:8px 12px">${itensHtml}</div>
              </td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// Abre/fecha o dropdown com as peças de um pedido pronto para envio
function togglePronto(i) {
  const det = document.getElementById('pronto-det-' + i);
  const cev = document.getElementById('pronto-cev-' + i);
  if (!det) return;
  const aberto = det.style.display !== 'none';
  det.style.display = aberto ? 'none' : '';
  if (cev) cev.style.transform = aberto ? '' : 'rotate(90deg)';
}

// ── PEDIDOS GRANDES: LIBERAR COM CARINHO ─────────────────────────────────────────
// Pedido de 5 peças ou mais (o mesmo GRANDE_MIN dos prontos) é cliente que confiou de
// verdade na loja. Reter essa cliente é o principal: o pedido sai conferido peça a peça,
// embalado impecável e com brinde. O card junta os grandes prontos E os grandes parados,
// para ninguém descobrir "era um pedidão" só na hora de fechar a caixa.
//
// As três marcações (conferido / embalagem / brinde) ficam na chave compartilhada
// 'grandes' (mesma mesclagem por id do SAC), então o PC que separa e o celular que embala
// veem o mesmo estado. A marcação de um pedido que já foi enviado é podada em 90 dias.
const GRANDES_CHAVE  = 'grandes';
const GRANDES_PASSOS = [
  { campo: 'conferido', rotulo: 'Conferido peça a peça', icone: 'ti-checklist' },
  { campo: 'embalagem', rotulo: 'Embalagem impecável',   icone: 'ti-package'   },
  { campo: 'brinde',    rotulo: 'Brinde na caixa',       icone: 'ti-gift'      },
];

// Junta prontos e parados num só ranking. Prontos primeiro (a caixa pode fechar hoje),
// depois os parados do mais antigo pro mais novo. Função pura: os testes rodam sem DOM.
function listarPedidosGrandes(prontos, pendentes, minimo) {
  const pecasDe = p => (p.itens || []).reduce((s, it) => s + (it.qtd || 0), 0);
  const base = p => ({
    id: String(p.id), numero: p.numero, cliente: p.cliente || 'Cliente', data: p.data,
    url: p.url, itens: p.itens || [], pecas: pecasDe(p), valor: Number(p.valor) || 0,
    dias: typeof p.dias === 'number' ? p.dias : diasDesde(p.data), parcial: !!p.parcial,
    reqs: p.reqs || null,
  });
  const lista = [];
  (prontos || []).forEach(p => { if (pecasDe(p) >= minimo) lista.push({ ...base(p), pronto: true, faltas: [] }); });
  (pendentes || []).forEach(p => { if (pecasDe(p) >= minimo) lista.push({ ...base(p), pronto: false, faltas: p.faltas || [] }); });
  return lista.sort((a, b) => (Number(b.pronto) - Number(a.pronto)) || (b.dias - a.dias));
}

function grandesGetConfig() {
  return loadLocal('vc:' + GRANDES_CHAVE) || { itens: [], updated_at: null };
}
function grandesMarcaDe(cfg, id) {
  return (cfg.itens || []).find(it => it.id === String(id)) || {};
}
function grandesCompleto(marca) {
  return GRANDES_PASSOS.every(p => !!(marca && marca[p.campo]));
}

function grandesSalvar(cfg) {
  cfg.updated_at = new Date().toISOString();
  saveLocal('vc:' + GRANDES_CHAVE, cfg);
  clearTimeout(window._grandesSaveTimer);
  window._grandesSaveTimer = setTimeout(() => {
    salvarListaCompartilhada(GRANDES_CHAVE, 'itens', cfg)
      .then(final => { if (final && modeloAtual === '__dashboard__') renderProntosParaEnvio(); })
      .catch(() => {});
  }, 900);
}

// Clique numa das três marcações do pedido
function grandesToggle(id, campo) {
  const cfg = grandesGetConfig();
  if (!Array.isArray(cfg.itens)) cfg.itens = [];
  let it = cfg.itens.find(x => x.id === String(id));
  if (!it) { it = { id: String(id), criado_em: new Date().toISOString() }; cfg.itens.push(it); }
  it[campo] = !it[campo];
  carimbarItem(it);
  // Poda: marcação de pedido antigo (já enviado há muito) não precisa viver para sempre
  const corte = new Date(Date.now() - 90 * 86400000).toISOString();
  cfg.itens = cfg.itens.filter(x => (x.atualizado_em || x.criado_em || '') > corte || x.id === String(id));
  grandesSalvar(cfg);
  renderProntosParaEnvio();
}

function toggleGrande(i) {
  const det = document.getElementById('grande-det-' + i);
  if (!det) return;
  det.style.display = det.style.display !== 'none' ? 'none' : '';
}

function renderPedidosGrandes(prontos, pendentes, minimo) {
  const el    = document.getElementById('dash-grandes');
  const totEl = document.getElementById('dash-grandes-total');
  const card  = document.getElementById('card-grandes');
  if (!el) return;

  const lista = listarPedidosGrandes(prontos, pendentes, minimo);
  if (card) card.style.display = lista.length ? '' : 'none';
  if (lista.length === 0) { el.innerHTML = ''; if (totEl) totEl.textContent = ''; return; }

  const cfg = grandesGetConfig();
  const prontosN = lista.filter(p => p.pronto).length;
  const valorTot = lista.reduce((s, p) => s + p.valor, 0);
  if (totEl) totEl.textContent =
    `${lista.length} pedido${lista.length > 1 ? 's' : ''} · ${fmtBRL(valorTot)}${prontosN ? ` · ${prontosN} pronto${prontosN > 1 ? 's' : ''} pra sair` : ''}`;

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const sizeLabel = (key, tam) => {
    const def = MODELOS[key];
    if (def && def.tamanhoUnico) return 'Único';
    return ((def && def.tamanhos) || ['PP','P','M','G','GG'])[tam] || '—';
  };
  const nomeModelo = k => (MODELOS[k] && MODELOS[k].nome) || k;

  // Um cartãozinho por pedido (Bárbara, 24/09/2026), compacto: uma linha por peça,
  // verde o que já está na arara, laranja o que falta com a etapa da confecção ao lado.
  const ETAPA_CURTA = { 'Comprando tecido': 'tecido', 'Em corte': 'corte', 'Em costura': 'costura' };
  el.innerHTML = `
    <style>
      #dash-grandes .gr-grade { display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px;align-items:start }
      #dash-grandes .gr-card { border:1px solid #fbcfe8;border-radius:8px;padding:6px 8px;background:#fff;
        display:flex;flex-direction:column;gap:3px;font-size:10px;line-height:1.3;min-width:0 }
      #dash-grandes .gr-card.gr-ok { background:rgba(22,163,74,.07);border-color:#86efac }
      #dash-grandes .gr-card.gr-falta { border-left:3px solid #d97706 }
      #dash-grandes .gr-linha { display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0 }
      #dash-grandes .gr-cli { color:var(--text-sec);white-space:nowrap;overflow:hidden;text-overflow:ellipsis }
      #dash-grandes .gr-peca { display:flex;align-items:center;gap:4px;min-width:0 }
      #dash-grandes .gr-peca .nm { white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0 }
      #dash-grandes .gr-etapa { margin-left:auto;font-size:8px;font-weight:800;text-transform:uppercase;border-radius:3px;
        padding:0 4px;white-space:nowrap;background:rgba(8,145,178,.12);color:#0891b2 }
      #dash-grandes .gr-etapa.nao { background:rgba(220,38,38,.12);color:#dc2626 }
      #dash-grandes .gr-passos { display:flex;gap:3px;margin-top:2px }
      #dash-grandes .gr-passo { flex:1;display:inline-flex;align-items:center;justify-content:center;gap:2px;
        font-size:8px;font-weight:700;border-radius:20px;padding:1px 3px;cursor:pointer;user-select:none;
        border:1px solid #f9a8d4;color:#9d174d;background:#fff;white-space:nowrap }
      #dash-grandes .gr-passo.on { background:#db2777;border-color:#db2777;color:#fff }
    </style>
    <div style="font-size:10px;color:var(--text-sec);margin-bottom:6px">
      <b style="color:#db2777">${minimo}+ peças: cliente que confiou na loja.</b> Conferido peça a peça, embalagem impecável e brinde.
      <span style="color:#15803d;font-weight:700">● tem</span> <span style="color:#b45309;font-weight:700">● falta</span>
    </div>
    <div class="gr-grade">
      ${lista.map(p => {
        const marca = grandesMarcaDe(cfg, p.id);
        const completo = grandesCompleto(marca);
        const dt = p.data ? new Date(p.data).toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit' }) : '—';
        const pedidoCell = p.url
          ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" style="font-weight:800;font-size:12px;color:#db2777;text-decoration:none" title="Abrir pedido na Shopify">${esc(p.numero)}</a>`
          : `<span style="font-weight:800;font-size:12px;color:#db2777">${esc(p.numero)}</span>`;
        const badgeParcial = p.parcial
          ? ` <span style="font-size:8px;font-weight:700;background:rgba(245,158,11,0.16);color:#b45309;border-radius:3px;padding:0 3px">PARCIAL</span>` : '';
        const faltaN = p.faltas.reduce((s, f) => s + (f.falta || 0), 0);
        const situacao = p.pronto
          ? (completo
              ? `<span style="font-size:8px;font-weight:700;background:#16a34a;color:#fff;border-radius:3px;padding:1px 4px">PODE IR</span>`
              : `<span style="font-size:8px;font-weight:700;background:rgba(22,163,74,.14);color:#15803d;border-radius:3px;padding:1px 4px">PRONTO</span>`)
          : `<span style="font-size:8px;font-weight:700;background:rgba(217,119,6,.14);color:#b45309;border-radius:3px;padding:1px 4px">FALTA ${faltaN}</span>`;

        // Peça a peça (conjunto já aberto nas peças): o que está na arara e o que falta
        const pecasPed = {};
        (p.reqs || p.itens.flatMap(it => requisitosDoItem(it))).forEach(r => {
          const k = r.key + '|' + r.cor + '|' + r.tam;
          (pecasPed[k] = pecasPed[k] || { key: r.key, cor: r.cor, tam: r.tam, qtd: 0, falta: 0 }).qtd += r.qtd;
        });
        p.faltas.forEach(f => {
          const x = pecasPed[f.key + '|' + f.cor + '|' + f.tam];
          if (x) x.falta = Math.min(x.qtd, x.falta + (f.falta || 0));
        });
        const linhasTem = [], linhasFalta = [];
        Object.values(pecasPed).forEach(x => {
          const desc = `${esc(nomeModelo(x.key))} ${esc(x.cor)} ${esc(sizeLabel(x.key, x.tam))}`;
          if (x.qtd - x.falta > 0)
            linhasTem.push(`<div class="gr-peca" style="color:#15803d"><b>${x.qtd - x.falta}×</b><span class="nm" title="${desc}">${desc}</span></div>`);
          if (x.falta > 0) {
            const pr = producaoDaPeca(x.key, x.cor, x.tam);
            const etapa = pr.qtd
              ? `<span class="gr-etapa" title="${esc(pr.etapa)}">${esc(ETAPA_CURTA[pr.etapa] || pr.etapa)}</span>`
              : `<span class="gr-etapa nao" title="Não está na produção">sem produção</span>`;
            linhasFalta.push(`<div class="gr-peca" style="color:#b45309"><b>${x.falta}×</b><span class="nm" title="${desc}">${desc}</span>${etapa}</div>`);
          }
        });

        const curtos = { conferido: 'Conferido', embalagem: 'Embalagem', brinde: 'Brinde' };
        const passos = GRANDES_PASSOS.map(ps =>
          `<span class="gr-passo${marca[ps.campo] ? ' on' : ''}" onclick="grandesToggle('${esc(p.id)}','${ps.campo}')" title="${ps.rotulo}"><i class="ti ${ps.icone}"></i> ${curtos[ps.campo] || ps.rotulo}</span>`
        ).join('');
        return `<div class="gr-card${completo ? ' gr-ok' : ''}${p.pronto ? '' : ' gr-falta'}">
            <div class="gr-linha"><span>${pedidoCell}${badgeParcial}</span>${situacao}</div>
            <div class="gr-linha">
              <span class="gr-cli" title="${esc(p.cliente)}">${esc(p.cliente)} · ${dt} · ${p.dias}d</span>
              <b style="white-space:nowrap;font-size:11px">${p.valor ? fmtBRL(p.valor) : '—'}</b>
            </div>
            ${linhasTem.join('')}${linhasFalta.join('')}
            <div class="gr-passos">${passos}</div>
          </div>`;
      }).join('')}
    </div>`;
}


function expandirTabela() {
  const rows = window._tabelaRowsAll || [];
  const tabelaEl = document.getElementById('dash-tabela');
  if (!tabelaEl) return;
  const btn = document.getElementById('tabela-ver-mais-row');
  if (btn) btn.remove();
  const existentes = tabelaEl.querySelectorAll('tr').length;
  rows.slice(existentes).forEach(m => {
    const tr = document.createElement('tr');
    tr.className = 'dash-row';
    tr.style.cursor = 'pointer';
    tr.innerHTML = `
      <td style="font-weight:500">${m.nome}</td>
      <td style="text-align:center" class="${m.pedidos > 0 ? 'val-areia' : ''}">${m.pedidos || '—'}</td>
      <td style="text-align:center">${m.estoque || '—'}</td>
      <td style="text-align:center" class="${m.produzir > 0 ? 'val-escuro' : ''}">${m.produzir || '—'}</td>`;
    tr.onclick = () => abrirModeloPorNome(m.nome);
    tabelaEl.appendChild(tr);
  });
}

function expandirSaldo() {
  const rows = window._saldoRowsAll || [];
  const saldoEl = document.getElementById('dash-saldo');
  if (!saldoEl) return;
  // Remove botão "Ver mais"
  const btn = document.getElementById('saldo-ver-mais-row');
  if (btn) btn.remove();
  // Adiciona as linhas restantes
  const existentes = saldoEl.querySelectorAll('tr').length;
  const faltam = rows.slice(existentes);
  faltam.forEach(r => {
    const sizeCells = r.tu
      ? `<td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>`
      : r.sizes.map(v => `<td style="text-align:center" class="${v > 0 ? 'saldo-ok' : ''}">${v || '—'}</td>`).join('');
    const tr = document.createElement('tr');
    tr.className = 'dash-row';
    tr.style.cursor = 'pointer';
    tr.innerHTML = `
      <td style="font-weight:500">${r.nome}</td>
      <td>${r.cor}</td>
      ${sizeCells}
      <td style="text-align:center;font-weight:700;color:#16a34a">+${r.total}</td>`;
    tr.onclick = () => abrirModeloPorNome(r.nome);
    saldoEl.appendChild(tr);
  });
}

function renderModelo(key) {
  const def = MODELOS[key];
  if (!def) return; // telas que não são modelo (ex: __financeiro__) não renderizam aqui
  const saved = loadLocal('vc:' + key);
  const d = saved || {};
  const nome = d.nome || def.nome;
  const tecido = d.tecido || def.tecido;
  const consumo = d.consumo || def.consumo;
  const preco = d.preco || def.preco;
  // Cores do data.js (menos as que ela tirou) + as que ela cadastrou. Até 09/11/2026 modelos
  // com tamanhos próprios (G1, calçado) ignoravam as cadastradas aqui: a cor nova gravava,
  // mas sumia da aba Configurações e o próximo × a apagava da nuvem.
  // Cor que TEM pedido entra sempre — coresDoModelo garante isso.
  const cores = coresDoModelo(def, d);

  document.getElementById('model-title').textContent = nome;
  document.getElementById('model-sub').textContent = `TECIDO: ${tecido.toUpperCase()} • CONSUMO: ${consumo}M/PEÇA`;
  document.getElementById('preco-m').value = preco.toFixed(2);
  renderPedidosModelo(key); // lista de pedidos deste modelo, clicáveis para a Shopify
  const statusSel = document.getElementById('prod-status');
  // PROVA PILOTO (07/10/2026, pedido da Bárbara): etapa depois da costura, só de piloto. A
  // peça voltou da oficina e está sendo provada; fica com a faixa na MODELAGEM até ser
  // aprovada (o "Aprovar piloto" limpa o status). Fora das listas de produção de propósito:
  // para as contas, é como "sem status" (a peça já foi feita), igual ao 'Comprado' da revenda.
  // Sair de "Em costura" para cá paga a costura, como qualquer saída da costura.
  const opcoesStatus = def.revenda
    ? ['', 'Comprado']
    : (ehPiloto(key) || d.status === 'Prova piloto')
      ? ['', 'Comprando tecido', 'Em corte', 'Em costura', 'Prova piloto']
      : ['', 'Comprando tecido', 'Em corte', 'Em costura'];
  statusSel.innerHTML = opcoesStatus
    .map(s => `<option value="${s}">${s === '' ? '— Sem status —' : s}</option>`)
    .join('');
  const statusSalvo = opcoesStatus.includes(d.status) ? d.status : '';
  statusSel.value = statusSalvo;
  document.getElementById('prod-prazo').value = d.prazo || '';
  // 2ª leva: status/prazo próprios (mesmas opções da leva 1)
  const statusSel2 = document.getElementById('prod2-status');
  if (statusSel2) {
    statusSel2.innerHTML = opcoesStatus
      .map(s => `<option value="${s}">${s === '' ? '— Sem status —' : s}</option>`)
      .join('');
    statusSel2.value = opcoesStatus.includes(d.status2) ? d.status2 : '';
    const prazo2El = document.getElementById('prod2-prazo');
    if (prazo2El) prazo2El.value = d.prazo2 || '';
  }
  // 3ª leva (07/12/2026): mesmas opções
  const statusSel3 = document.getElementById('prod3-status');
  if (statusSel3) {
    statusSel3.innerHTML = opcoesStatus
      .map(s => `<option value="${s}">${s === '' ? '— Sem status —' : s}</option>`)
      .join('');
    statusSel3.value = opcoesStatus.includes(d.status3) ? d.status3 : '';
    const prazo3El = document.getElementById('prod3-prazo');
    if (prazo3El) prazo3El.value = d.prazo3 || '';
  }
  mostrarEntregaElizete(d);
  document.getElementById('cfg-nome').value = nome;
  document.getElementById('cfg-tecido').value = tecido;
  document.getElementById('cfg-consumo').value = consumo;
  document.getElementById('cfg-componentes').value = d.componentes || def.componentes;
  document.getElementById('cfg-obs').value = d.obs || def.obs;

  // Fixas = as do catálogo do modelo + as que a dona já cadastrou. O resto veio de pedido
  // e fica provisório, para uma leitura errada não virar cor permanente do modelo.
  const coresFixas = new Set([...coresCatalogo(def, d), ...((d.cores) || [])].map(chaveCor));
  renderCoresTags(cores, coresFixas);

  arqRender(key); // aba ARQUIVOS: croqui, Audaces e medidas da pasta na MODELAGEM

  const abt = document.getElementById('aberto-tbody');
  const est = document.getElementById('est-tbody');
  const prod = document.getElementById('prod-tbody');
  abt.innerHTML = ''; est.innerHTML = ''; prod.innerHTML = '';

  const tu = !!def.tamanhoUnico;

  // Tamanhos: usa tamanhos customizados do modelo (ex: sapatos 35-39) ou padrão PP-GG
  const SZ = def.tamanhos || ['PP','P','M','G','GG'];

  // Cabeçalhos e rodapés dinâmicos
  if (tu) {
    document.getElementById('aberto-thead').innerHTML = '<tr><th>Cor</th><th>Total</th></tr>';
    document.getElementById('aberto-tfoot').innerHTML = '<tr class="total-row"><td>Total</td><td id="ab-tot">0</td></tr>';
    document.getElementById('est-thead').innerHTML    = '<tr><th>Cor</th><th>Total</th></tr>';
    document.getElementById('est-tfoot').innerHTML    = '<tr class="total-row"><td>Total</td><td id="e-tot">0</td></tr>';
    document.getElementById('prod-thead').innerHTML   = '<tr><th>Cor</th><th>Total</th></tr>';
    document.getElementById('prod-tfoot').innerHTML   = '<tr class="total-row"><td>Total</td><td id="p-tot">0</td></tr>';
  } else {
    const thSZ  = SZ.map(s => `<th>${s}</th>`).join('');
    const abFt  = SZ.map(s => `<td id="ab-${s}">0</td>`).join('');
    const eFt   = SZ.map(s => `<td id="e-${s}">0</td>`).join('');
    const pFt   = SZ.map(s => `<td id="p-${s}">0</td>`).join('');
    document.getElementById('aberto-thead').innerHTML = `<tr><th>Cor</th>${thSZ}<th>Tot</th></tr>`;
    document.getElementById('aberto-tfoot').innerHTML = `<tr class="total-row"><td>Total</td>${abFt}<td id="ab-tot">0</td></tr>`;
    document.getElementById('est-thead').innerHTML    = `<tr><th>Cor</th>${thSZ}<th>Tot</th></tr>`;
    document.getElementById('est-tfoot').innerHTML    = `<tr class="total-row"><td>Total</td>${eFt}<td id="e-tot">0</td></tr>`;
    document.getElementById('prod-thead').innerHTML   = `<tr><th>Cor</th>${thSZ}<th>Tot</th></tr>`;
    document.getElementById('prod-tfoot').innerHTML   = `<tr class="total-row"><td>Total</td>${pFt}<td id="p-tot">0</td></tr>`;
  }

  const abTots = new Array(SZ.length).fill(0);
  cores.forEach(cor => {
    const ab    = (def.aberto[cor] || []).map((v, i) => v || 0).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
    const ev    = ((d.est && d.est[cor]) || []).map((v, i) => v || 0).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
    const abTot = ab.reduce((a, b) => a + b, 0);
    ab.forEach((v, i) => abTots[i] += v);

    // 2ª e 3ª levas já em produção — descontam do "mínimo" sugerido para a leva 1 (senão duplica)
    const p2Cor = (prodTotalCor({ prod2: d.prod2, prod3: d.prod3 }, cor) || []).map(v => v || 0);

    if (tu) {
      // Pedidos: soma total
      abt.innerHTML += `<tr><td>${cor}</td><td class="${abTot > 0 ? 'val-areia' : ''}">${abTot || '—'}</td></tr>`;
      // Estoque: 1 input — total armazenado em ev[0]
      const etot = ev[0] || 0;
      const minTU = necessidadeLeva(ab, ev, p2Cor, true, SZ.length)[0];
      const pvTU  = d.prod && d.prod[cor] ? (d.prod[cor][0] || 0) : minTU;
      est.innerHTML  += `<tr data-cor="${cor}"><td>${cor}</td><td><input class="ci${etot > 0 ? ' ci-val' : ''}" type="number" min="0" value="${etot || ''}" placeholder="—" oninput="marcarEstEditado(this)"></td></tr>`;
      prod.innerHTML += `<tr data-cor="${cor}" data-min="${minTU}"><td>${cor}</td><td><input class="ci${pvTU > 0 ? (pvTU > minTU ? ' acima' : ' ci-val') : ''}" type="number" min="0" value="${pvTU || ''}" placeholder="—" oninput="marcarProdEditado(this);calcProdTU(this);autoSave()"></td></tr>`;
    } else {
      const mins = necessidadeLeva(ab, ev, p2Cor, false, SZ.length);
      // normaliza pro nº de tamanhos do modelo (dados antigos podem ter menos posições — ex.: sapato migrado de PP-GG p/ 34-40)
      const pv   = ((d.prod && d.prod[cor]) || mins).map(v => v || 0).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
      abt.innerHTML  += `<tr><td>${cor}</td>${ab.map(v => `<td class="${v > 0 ? 'val-areia' : ''}">${v || '—'}</td>`).join('')}<td class="${abTot > 0 ? 'val-areia' : ''}">${abTot || '0'}</td></tr>`;
      const etot = ev.reduce((a, b) => a + b, 0);
      est.innerHTML  += `<tr data-cor="${cor}"><td>${cor}</td>${ev.map(v => `<td><input class="ci${v > 0 ? ' ci-val' : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarEstEditado(this)"></td>`).join('')}<td class="re ${etot > 0 ? 'val-grafite' : ''}">${etot || '—'}</td></tr>`;
      const ptot = pv.reduce((a, b) => a + b, 0);
      prod.innerHTML += `<tr data-cor="${cor}" data-min="${mins.join(',')}"><td>${cor}</td>${pv.map((v, i) => `<td><input class="ci${v > 0 ? (v > mins[i] ? ' acima' : ' ci-val') : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarProdEditado(this);calcProd(this);autoSave()"></td>`).join('')}<td class="rp ${ptot > 0 ? 'val-escuro' : ''}">${ptot || '—'}</td></tr>`;
    }
  });

  // 2ª leva de produção (card extra com status próprio)
  renderLeva2(def, d, cores, SZ, tu);
  renderLeva3(def, d, cores, SZ, tu);

  const abTotal = abTots.reduce((a, b) => a + b, 0);
  if (!tu) SZ.forEach((s, i) => { const el = document.getElementById('ab-' + s); if (el) el.textContent = abTots[i]; });
  const at = document.getElementById('ab-tot'); if (at) { at.textContent = abTotal; at.className = abTotal > 0 ? 'val-areia' : ''; }
  document.getElementById('m-aberto').textContent = abTotal;

  // Conjuntos linkados a este modelo
  const conjLinkEl = document.getElementById('conjuntos-linkados');
  if (conjLinkEl) {
    const conjuntosLink = [];
    for (const [conjKey, pecas] of Object.entries(CONJUNTO_PECAS)) {
      const contemModelo = pecas.some(p => (typeof p === 'string' ? p : p.key) === key);
      if (contemModelo && MODELOS[conjKey]) {
        conjuntosLink.push(MODELOS[conjKey].nome);
      }
    }
    if (conjuntosLink.length > 0) {
      conjLinkEl.style.display = '';
      conjLinkEl.innerHTML = '<i class="ti ti-link" style="margin-right:4px"></i><strong>Pedidos incluem distribuição de:</strong> ' +
        conjuntosLink.map(n => `<span style="display:inline-block;background:#e8e0d0;border-radius:4px;padding:1px 7px;margin:1px 2px;font-weight:600">${n}</span>`).join('');
    } else {
      conjLinkEl.style.display = 'none';
      conjLinkEl.innerHTML = '';
    }
  }

  // Carimbos de "Atualizado em": ver renderCarimbosAtualizacao.
  renderCarimbosAtualizacao(d);

  recalc();
  renderResumoProducao();
  // Alinha alturas das linhas nos 3 cards (desktop)
  setTimeout(syncRowHeights, 60);
}

function renderResumoProducao() {
  if (modeloAtual === '__dashboard__') return;
  const def   = MODELOS[modeloAtual];
  const d     = loadLocal('vc:' + modeloAtual) || {};
  const cores = coresDoModelo(def, d);
  const tu    = !!def.tamanhoUnico;

  const tbodyAp   = document.getElementById('resumo-aprod-tbody');
  const tbodySl   = document.getElementById('resumo-saldo-tbody');
  const theadAp   = document.getElementById('resumo-aprod-thead');
  const theadSl   = document.getElementById('resumo-saldo-thead');
  const tfootAp   = document.getElementById('resumo-aprod-tfoot');
  const tfootSl   = document.getElementById('resumo-saldo-tfoot');
  if (!tbodyAp || !tbodySl) return;

  tbodyAp.innerHTML = '';
  tbodySl.innerHTML = '';

  const SIZES = def.tamanhos || ['PP','P','M','G','GG'];
  const colsTu  = '<tr><th>Cor</th><th>Total</th></tr>';
  const colsFull = `<tr><th>Cor</th>${SIZES.map(s=>`<th>${s}</th>`).join('')}<th>Total</th></tr>`;
  const tfTu  = pfx => `<tr class="total-row"><td>Total</td><td id="${pfx}-tot">—</td></tr>`;
  const tfFull = pfx => `<tr class="total-row"><td>Total</td>${SIZES.map(s=>`<td id="${pfx}-${s}">—</td>`).join('')}<td id="${pfx}-tot">—</td></tr>`;

  if (theadAp) theadAp.innerHTML = tu ? colsTu  : colsFull;
  if (theadSl) theadSl.innerHTML = tu ? colsTu  : colsFull;
  if (tfootAp) tfootAp.innerHTML = tu ? tfTu('rp') : tfFull('rp');
  if (tfootSl) tfootSl.innerHTML = tu ? tfTu('rs') : tfFull('rs');

  const totAp = tu ? [0] : new Array(SIZES.length).fill(0);
  const totSl = tu ? [0] : new Array(SIZES.length).fill(0);
  let sumAp = 0, sumSl = 0;

  // Peça que ia ser cortada mas já existe pronta no tamanho vizinho: trocar a etiqueta
  // economiza a confecção inteira (e o tecido, se ainda não foi comprado).
  const aceitaTroca = modeloAceitaTrocaEtiqueta(def, modeloAtual, SEM_TROCA_ETIQUETA);
  const economia = [];

  cores.forEach(cor => {
    const ab = def.aberto[cor] || [0,0,0,0,0];
    const ev = d.est && d.est[cor] || [0,0,0,0,0];
    const pv = prodTotalCor(d, cor) || [0,0,0,0,0]; // leva 1 + leva 2

    if (tu) {
      const saldo = ab.reduce((a,b)=>a+b,0) - (ev[0]||0) - (pv[0]||0);
      if (saldo > 0) {
        sumAp += saldo; totAp[0] += saldo;
        tbodyAp.innerHTML += `<tr><td>${cor}</td><td class="saldo-falta">${saldo}</td></tr>`;
      } else if (saldo < 0) {
        sumSl += saldo; totSl[0] += saldo;
        tbodySl.innerHTML += `<tr><td>${cor}</td><td class="saldo-ok">${Math.abs(saldo)}</td></tr>`;
      }
    } else {
      const saldos = ab.map((a,i) => a - (ev[i]||0) - (pv[i]||0));
      const tot = saldos.reduce((a,b)=>a+b,0);

      // Economia de produção: falta um tamanho e sobra peça PRONTA no vizinho.
      // A fonte é ESTOQUE − PEDIDOS, não o saldo da tabela: aquele desconta a produção
      // também, e não dá para trocar a etiqueta de peça que ainda não foi costurada.
      if (aceitaTroca) {
        const livre = ab.map((a, i) => Math.max(0, (ev[i] || 0) - a));
        // A falta aqui é PEDIDOS − ESTOQUE, de propósito SEM descontar a leva: a peça que
        // já está na leva é justamente a que se quer evitar costurar. Descontando, um G que
        // já foi jogado na produção zerava a falta e a troca nunca era oferecida — foi o
        // caso da Calça Básica Moletom Off White (10/08/2026).
        const falta = ab.map((a, i) => Math.max(0, a - (ev[i] || 0)));
        casarVizinhos(falta, livre, SIZES.length).forEach(t =>
          economia.push({ cor, ...t, naLeva: Math.min(t.qtd, pv[t.para] || 0) }));
      }

      const temFalta  = saldos.some(v => v > 0);
      const temSobra  = saldos.some(v => v < 0);
      const faltaTotal = saldos.reduce((a,v) => a + (v > 0 ? v : 0), 0);
      const sobraTotal = saldos.reduce((a,v) => a + (v < 0 ? Math.abs(v) : 0), 0);

      // Card A PRODUZIR — cores com pelo menos 1 tamanho faltando
      if (temFalta) {
        sumAp += faltaTotal;
        saldos.forEach((v,i) => { if (v > 0) totAp[i] += v; });
        const cells = saldos.map(v => `<td class="${v>0?'saldo-falta':''}">${v>0?v:'—'}</td>`).join('');
        tbodyAp.innerHTML += `<tr><td>${cor}</td>${cells}<td class="${faltaTotal>0?'saldo-falta':''}">${faltaTotal||'—'}</td></tr>`;
      }

      // Card SALDO DISPONÍVEL — cores com pelo menos 1 tamanho sobrando
      if (temSobra) {
        sumSl += sobraTotal;
        saldos.forEach((v,i) => { if (v < 0) totSl[i] += Math.abs(v); });
        const cells = saldos.map(v => `<td class="${v<0?'saldo-ok':''}">${v<0?Math.abs(v):'—'}</td>`).join('');
        tbodySl.innerHTML += `<tr><td>${cor}</td>${cells}<td class="${sobraTotal>0?'saldo-ok':''}">${sobraTotal||'—'}</td></tr>`;
      }
    }
  });

  // Rodapés A PRODUZIR
  if (!tu) SIZES.forEach((s,i) => { const el=document.getElementById('rp-'+s); if(el){el.textContent=totAp[i]||'—'; el.className=totAp[i]>0?'saldo-falta':'';} });
  const rpTot = document.getElementById('rp-tot');
  if (rpTot) { rpTot.textContent = sumAp || '—'; rpTot.className = sumAp > 0 ? 'saldo-falta' : ''; }

  // Rodapés SALDO DISPONÍVEL
  if (!tu) SIZES.forEach((s,i) => { const el=document.getElementById('rs-'+s); if(el){el.textContent=totSl[i]||'—'; el.className=totSl[i]>0?'saldo-ok':'';} });
  const rsTot = document.getElementById('rs-tot');
  if (rsTot) { rsTot.textContent = sumSl || '—'; rsTot.className = sumSl > 0 ? 'saldo-ok' : ''; }

  // Badge no header de cada card
  const apBadge = document.getElementById('resumo-aprod-badge');
  if (apBadge) apBadge.textContent = sumAp > 0 ? sumAp + ' peças' : '';
  const slBadge = document.getElementById('resumo-saldo-badge');
  if (slBadge) slBadge.textContent = sumSl < 0 ? Math.abs(sumSl) + ' peças' : '';

  // Mantém compatibilidade com o ID legado usado em recalc
  const ra = document.getElementById('resumo-aprod');
  if (ra) { ra.textContent = sumAp || '0'; ra.className = sumAp > 0 ? 'saldo-falta' : ''; }

  // Atualiza métrica do topo "A PRODUZIR"
  const mp = document.getElementById('m-produzir');
  if (mp) { mp.textContent = sumAp; mp.className = 'val' + (sumAp > 0 ? ' val-escuro' : ''); }

  renderEconomiaTroca(economia, SIZES);
}

// Card "DÁ PRA NÃO PRODUZIR" — cada linha é uma peça que sairia da fila de confecção
// só trocando a etiqueta de uma que já está pronta no tamanho vizinho.
function renderEconomiaTroca(economia, SIZES) {
  const el    = document.getElementById('economia-troca');
  const card  = document.getElementById('card-economia-troca');
  const badge = document.getElementById('economia-troca-badge');
  if (!el || !card) return;

  window._economiaTroca = economia;
  if (!economia.length) { card.style.display = 'none'; el.innerHTML = ''; if (badge) badge.textContent = ''; return; }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const total = economia.reduce((s, e) => s + e.qtd, 0);
  card.style.display = '';
  if (badge) badge.textContent = `${total} peça${total > 1 ? 's' : ''} a menos pra costurar`;

  el.innerHTML = `
    <div style="font-size:11px;color:var(--text-sec);margin-bottom:8px">
      Estas peças precisam ser feitas para atender os pedidos, mas já existe uma
      <b>pronta na arara</b> no tamanho vizinho, sem pedido em cima dela. Trocando a etiqueta
      você economiza a confecção — e o tecido, se ainda não comprou. A peça sai de um tamanho e
      entra no outro: o total do modelo não muda. Onde aparecer o aviso em laranja, a peça já
      tinha sido jogada numa leva: <b>tire ela da leva</b> depois de trocar, senão vira produção
      repetida.
    </div>
    <table style="table-layout:fixed;width:100%">
      <colgroup><col style="width:26%"><col style="width:40%"><col style="width:14%"><col style="width:20%"></colgroup>
      <thead><tr>
        <th style="text-align:left">Cor</th>
        <th style="text-align:left">Troca</th>
        <th style="text-align:center">Peças</th>
        <th style="text-align:center">Já troquei</th>
      </tr></thead>
      <tbody>
        ${economia.map((e, i) => `
          <tr>
            <td style="text-align:left;font-weight:600">${esc(e.cor)}</td>
            <td style="text-align:left;font-size:12px">
              <b>${esc(SIZES[e.de] || '?')}</b>
              <i class="ti ti-arrow-right" style="font-size:11px;vertical-align:-1px;color:#0d9488"></i>
              <b style="color:#0d9488">${esc(SIZES[e.para] || '?')}</b>
              <span style="color:var(--text-ter);font-size:11px"> — deixa de produzir ${esc(SIZES[e.para] || '?')}</span>
              ${e.naLeva > 0 ? `<div style="font-size:10px;color:#b45309;font-weight:700;padding-top:2px">
                <i class="ti ti-alert-triangle"></i> ${e.naLeva} já está na leva — tire de lá depois de trocar</div>` : ''}
            </td>
            <td style="text-align:center;font-weight:700">${e.qtd}</td>
            <td style="text-align:center">
              <button class="btn-primary" style="font-size:10px;padding:5px 9px;background:#0d9488;border-color:#0d9488;white-space:nowrap"
                onclick="aplicarEconomiaTroca(${i}, this)"
                title="Só depois de trocar a etiqueta na peça: move a peça do tamanho antigo para o novo no estoque">
                <i class="ti ti-tag"></i> troquei
              </button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

async function aplicarEconomiaTroca(i, btn) {
  const e = (window._economiaTroca || [])[i];
  if (!e) return;
  const def = MODELOS[modeloAtual];
  const SZ  = (def && def.tamanhos) || ['PP','P','M','G','GG'];

  if (!confirm(`Confirma que a etiqueta JÁ foi trocada?\n\n`
    + `• ${def.nome} ${e.cor}: ${SZ[e.de]} → ${SZ[e.para]}${e.qtd > 1 ? ' ×' + e.qtd : ''}\n\n`
    + `A peça passa do ${SZ[e.de]} para o ${SZ[e.para]} no estoque e sai da fila de produção.`)) return;

  if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; btn.innerHTML = '<i class="ti ti-loader-2"></i>'; }
  const mover = await transferirTamanhoEstoque(modeloAtual, e.cor, e.de, e.para, e.qtd);
  if (mover < e.qtd) {
    alert(mover === 0
      ? `Não há mais ${def.nome} ${e.cor} ${SZ[e.de]} no estoque — nada foi trocado.`
      : `Só havia ${mover} peça(s) de ${def.nome} ${e.cor} ${SZ[e.de]}. O resto não foi trocado.`);
  }
  renderModelo(modeloAtual);
}

// Cor PROVISÓRIA = apareceu porque um pedido caiu nela, mas não está cadastrada no modelo.
// Ela é mostrada (senão as peças do pedido sumiriam das tabelas), mas NÃO é gravada: quando
// a leitura do pedido está errada, a cor inventada virava cor permanente do modelo assim que
// qualquer coisa fosse salva naquela tela — foi assim que "Canelado + Calça Pantalona Cinza"
// entrou na Calça Pantalona Moletom e levou junto 1 peça para a leva (10/08/2026).
// Para cadastrar de vez existe o botão +.
function renderCoresTags(cores, fixas) {
  const container = document.getElementById('cores-tags');
  container.innerHTML = '';
  cores.forEach(cor => {
    const fixa = !fixas || fixas.has(chaveCor(cor));
    const tag = document.createElement('div');
    tag.className = 'cor-tag' + (fixa ? '' : ' cor-tag-prov');
    tag.dataset.fixa = fixa ? '1' : '0';
    if (!fixa) tag.title = 'Cor que veio de um pedido e não está cadastrada neste modelo. '
      + 'Não fica salva — some sozinha se a leitura do pedido for corrigida. Clique em + para cadastrar de vez.';
    tag.innerHTML = `<span>${cor}</span>` + (fixa
      ? `<button onclick="removerCor(this)" title="Remover">×</button>`
      : `<button onclick="fixarCor(this)" title="Cadastrar esta cor no modelo">+</button>`);
    container.appendChild(tag);
  });
}

// Promove uma cor provisória a cor do modelo (aí sim ela é gravada)
function fixarCor(btn) {
  const tag = btn.parentElement;
  const cor = tag.querySelector('span').textContent;
  tag.dataset.fixa = '1';
  tag.className = 'cor-tag';
  tag.removeAttribute('title');
  tag.innerHTML = `<span>${cor}</span><button onclick="removerCor(this)" title="Remover">×</button>`;
  coresTocadas = true; cfgEditado = true;
  autoSave();
}

// Nome que a cor digitada deve ter no modelo. Em 09/11/2026 a Bárbara digitou "Preta" na
// Calça Boho, que já tinha a linha "Preto" no estoque (1 peça no M): viraram duas cores, e a
// do estoque sumiu. Mesma regra do leitor de pedidos (COLOR_NORM em shopify-orders.js) e,
// se o modelo já conhece a cor com outra caixa/acento (catálogo, cadastro ou linha de
// estoque/produção), usa a grafia dele.
const COR_DIGITADA_NORM = { 'preta': 'Preto', 'branca': 'Branco', 'offwhite': 'Off White', 'off': 'Off White', 'verde militar': 'Militar' };
function nomeCorDigitada(val, def, saved) {
  const k = chaveCor(val);
  const alvo = COR_DIGITADA_NORM[k] || val;
  const ka = chaveCor(alvo);
  const s = saved || {};
  const conhecidas = [...((def && def.cores) || []), ...(s.cores || []), ...Object.keys(s.est || {}),
    ...Object.keys(s.prod || {}), ...Object.keys((def && def.aberto) || {})];
  return conhecidas.find(c => chaveCor(c) === ka) || alvo;
}

function addCor() {
  const inp = document.getElementById('nova-cor');
  const digitado = inp.value.trim();
  if (!digitado) return;
  const val = nomeCorDigitada(digitado, MODELOS[modeloAtual], loadLocal('vc:' + modeloAtual));
  // Já está na lista: não duplica. Se era provisória (veio de pedido), cadastra de vez.
  const existente = Array.from(document.querySelectorAll('#cores-tags .cor-tag'))
    .find(t => chaveCor(t.querySelector('span').textContent) === chaveCor(val));
  if (existente) {
    inp.value = '';
    if (existente.dataset.fixa !== '1') fixarCor(existente.querySelector('button'));
    return;
  }
  const tag = document.createElement('div');
  tag.className = 'cor-tag';
  tag.dataset.fixa = '1'; // digitada pela dona: é cor do modelo
  tag.innerHTML = `<span>${val}</span><button onclick="removerCor(this)" title="Remover">×</button>`;
  document.getElementById('cores-tags').appendChild(tag);
  inp.value = '';
  inp.focus();
  coresTocadas = true; cfgEditado = true;
  autoSave();
}

// Tirar a cor apaga as linhas dela no estoque e nas levas. Com peça lá, pergunta antes: em
// 09/11/2026 o Azul do Moletom Gola Alta (2 no G) e o "marrom" da Calça Peace (1 no M)
// sumiram assim e precisaram ser digitados de novo em outra cor.
function pecasDaCor(saved, cor) {
  const k = chaveCor(cor);
  let n = 0;
  ['est', 'prod', 'prod2', 'prod3'].forEach(campo => Object.entries((saved && saved[campo]) || {}).forEach(([c, arr]) => {
    if (chaveCor(c) === k) n += (arr || []).reduce((a, b) => a + (Number(b) || 0), 0);
  }));
  return n;
}
function removerCor(btn) {
  const cor = btn.parentElement.querySelector('span').textContent;
  const n = pecasDaCor(loadLocal('vc:' + modeloAtual), cor);
  if (n > 0 && !confirm(`${cor} tem ${n} peça(s) no estoque ou na produção deste modelo.\n\n`
    + `Tirar a cor apaga essas peças. Se é só troca de nome, cadastre a cor nova e passe as peças antes.\n\nTirar mesmo assim?`)) return;
  btn.parentElement.remove();
  coresTocadas = true; cfgEditado = true;
  autoSave();
}

function calcProdTU(inp) {
  const row = inp.closest('tr');
  const min = parseInt(row.dataset.min) || 0;
  const v   = parseInt(inp.value) || 0;
  inp.className = 'ci' + (v > 0 ? (v > min ? ' acima' : ' ci-val') : '');
  // atualiza total do rodapé
  let tot = 0;
  document.querySelectorAll('#prod-tbody tr').forEach(r => {
    tot += parseInt(r.querySelector('input').value) || 0;
  });
  const pt = document.getElementById('p-tot'); if (pt) { pt.textContent = tot; pt.className = tot > 0 ? 'val-escuro' : ''; }
  const mpEl = document.getElementById('m-producao'); if (mpEl) mpEl.textContent = tot;
  atualizarTecido();
}

function recalc() {
  const tu = modeloAtual !== '__dashboard__' && MODELOS[modeloAtual] && MODELOS[modeloAtual].tamanhoUnico;
  let es = 0;
  if (tu) {
    document.querySelectorAll('#est-tbody tr').forEach(row => {
      es += parseInt(row.querySelector('input').value) || 0;
    });
    const et = document.getElementById('e-tot'); if (et) { et.textContent = es; et.className = es > 0 ? 'val-grafite' : ''; }
  } else {
    const szLen = MODELOS[modeloAtual]?.tamanhos?.length || 5;
    const tots = new Array(szLen).fill(0);
    document.querySelectorAll('#est-tbody tr').forEach(row => {
      const vals = Array.from(row.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
      const sum = vals.reduce((a, b) => a + b, 0);
      const t = row.querySelector('.re');
      if (t) { t.textContent = sum; t.className = 're ' + (sum > 0 ? 'val-grafite' : ''); }
      vals.forEach((v, i) => { if (i < tots.length) tots[i] += v; });
    });
    (MODELOS[modeloAtual]?.tamanhos || ['PP','P','M','G','GG']).forEach((s, i) => { const el = document.getElementById('e-' + s); if (el) el.textContent = tots[i]; });
    es = tots.reduce((a, b) => a + b, 0);
    const et = document.getElementById('e-tot'); if (et) { et.textContent = es; et.className = es > 0 ? 'val-grafite' : ''; }
  }
  document.getElementById('m-estoque').textContent = es;
  atualizarTecido();
}

function calcProd(inp) {
  const row = inp.closest('tr');
  const mins = row.dataset.min.split(',').map(Number);
  const inputs = Array.from(row.querySelectorAll('input'));
  inputs.forEach((i, idx) => { i.className = 'ci' + ((parseInt(i.value) || 0) > mins[idx] ? ' acima' : ''); });
  const sum = inputs.reduce((a, i) => a + (parseInt(i.value) || 0), 0);
  const t = row.querySelector('.rp');
  if (t) { t.textContent = sum; t.className = 'rp ' + (sum > 0 ? 'val-escuro' : ''); }
  atualizarTecido();
}

// Preenche a tabela de produção com max(0, aberto − estoque − 2ª leva) para cada cor/tamanho.
// A 2ª leva entra na conta: o que ela já está produzindo NÃO precisa ser produzido de novo aqui.
function recalcularProducao() {
  const def = MODELOS[modeloAtual];
  if (!def) return;
  if (!confirmarLeituraConfiavel(modeloAtual)) return;
  const saved = loadLocal('vc:' + modeloAtual) || {};
  const tu = !!def.tamanhoUnico;

  document.querySelectorAll('#prod-tbody tr').forEach(row => {
    const cor = row.dataset.cor;
    const ab  = def.aberto[cor]  || [0, 0, 0, 0, 0];
    const ev  = saved.est && saved.est[cor] || [0, 0, 0, 0, 0];
    const p2  = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || []; // 2ª + 3ª leva
    const inputs = Array.from(row.querySelectorAll('input'));
    const mins = necessidadeLeva(ab, ev, p2, tu, inputs.length);

    if (tu) {
      // tamanhoUnico: 1 input = total (necessidade já vem somada na posição 0)
      inputs[0].value = mins[0] || '';
      calcProdTU(inputs[0]);
    } else {
      inputs.forEach((inp, i) => {
        inp.value = mins[i] || '';
        calcProd(inp);
      });
    }
  });

  prodEditado = true;
  // O botao preencheu a grade INTEIRA: sem marcar, a mesclagem do save acharia que nenhuma
  // celula foi tocada e devolveria a producao antiga da nuvem (10/09/2026: a dona clicava
  // em Atualizar e tudo permanecia em A PRODUZIR).
  _celulasTocadas.prod.add('*');
  salvarLocalImediato();   // persiste no localStorage imediatamente (antes de qualquer F5)
  autoSave();              // agenda envio para a nuvem
  renderModelo(modeloAtual); // atualiza card A Produzir e saldos
}

async function transferirParaEstoque() {
  const key = modeloAtual;
  const def = MODELOS[key];
  // Lê a nuvem e soma a leva ao estoque de lá (ver gravarModeloNaNuvem)
  const r = await gravarModeloNaNuvem(key, saved => {
    if (!saved.prod || Object.keys(saved.prod).length === 0) return false;
    const cores = coresDoModelo(def, saved);
    if (!saved.est) saved.est = {};
    let temAlgo = false;
    cores.forEach(cor => {
      const pv = saved.prod[cor];
      if (!pv) return;
      const total = pv.reduce((a, b) => a + b, 0);
      if (total === 0) return;
      temAlgo = true;
      if (!saved.est[cor]) saved.est[cor] = [0, 0, 0, 0, 0];
      // Soma Em Produção ao estoque existente
      saved.est[cor] = saved.est[cor].map((v, i) => v + (pv[i] || 0));
    });
    if (!temAlgo) return false;
    // Zera produção explicitamente em todas as cores (evita fallback para mínimos na re-renderização)
    cores.forEach(cor => { saved.prod[cor] = [0, 0, 0, 0, 0]; });
    const agora = new Date().toISOString();
    saved.est_at  = agora;
    saved.prod_at = agora;
  });
  if (r && modeloAtual === key) renderModelo(key);
}

// ─── 2ª LEVA DE PRODUÇÃO ─────────────────────────────────────────────────────
// Leva extra por modelo (ex.: leva 1 já na costura + nova compra de tecido para
// produzir mais). Começa sempre VAZIA (sem preenchimento automático) para não
// duplicar contagens; entra nos cálculos somada à leva 1 (falta líquida) e conta
// nos cards por etapa com o próprio status2.

function temLeva2(d) {
  return !!(d && (d.leva2 || d.status2 ||
    (d.prod2 && Object.values(d.prod2).some(v => (v || []).some(x => x > 0)))));
}

function renderLeva2(def, d, cores, SZ, tu) {
  const wrap  = document.getElementById('leva2-wrap');
  const vazio = document.getElementById('leva2-vazio');
  if (!wrap) return;
  const ativa = temLeva2(d);
  wrap.style.display = ativa ? '' : 'none';
  if (vazio) vazio.style.display = ativa ? 'none' : '';
  // Barra de status da 2ª leva (acima da linha, igual à barra principal)
  const bar = document.getElementById('leva2-bar');
  if (bar) bar.style.display = ativa ? '' : 'none';
  // Com leva ativa, a linha vira 3 colunas (2ª leva + A Produzir + Saldo); sem, volta a 2
  const rowResumo = document.getElementById('row-leva2-resumo');
  if (rowResumo) rowResumo.className = ativa ? 'sections-3' : 'sections-2';

  const thead = document.getElementById('prod2-thead');
  const tbody = document.getElementById('prod2-tbody');
  const tfoot = document.getElementById('prod2-tfoot');
  tbody.innerHTML = '';
  if (!ativa) { thead.innerHTML = ''; tfoot.innerHTML = ''; return; }

  if (tu) {
    thead.innerHTML = '<tr><th>Cor</th><th>Total</th></tr>';
    tfoot.innerHTML = '<tr class="total-row"><td>Total</td><td id="p2-tot">0</td></tr>';
  } else {
    thead.innerHTML = `<tr><th>Cor</th>${SZ.map(s => `<th>${s}</th>`).join('')}<th>Tot</th></tr>`;
    tfoot.innerHTML = `<tr class="total-row"><td>Total</td>${SZ.map(s => `<td id="p2-${s}">0</td>`).join('')}<td id="p2-tot">0</td></tr>`;
  }

  cores.forEach(cor => {
    const pv = ((d.prod2 && d.prod2[cor]) || []).map(v => v || 0).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
    if (tu) {
      const v = pv[0] || 0;
      tbody.innerHTML += `<tr data-cor="${cor}"><td>${cor}</td><td><input class="ci${v > 0 ? ' ci-val' : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarProd2Editado(this);calcProd2(this);autoSave()"></td></tr>`;
    } else {
      const tot = pv.reduce((a, b) => a + b, 0);
      tbody.innerHTML += `<tr data-cor="${cor}"><td>${cor}</td>${pv.map(v => `<td><input class="ci${v > 0 ? ' ci-val' : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarProd2Editado(this);calcProd2(this);autoSave()"></td>`).join('')}<td class="rp2 ${tot > 0 ? 'val-escuro' : ''}">${tot || '—'}</td></tr>`;
    }
  });

  renderCarimbosAtualizacao(d);
}

function calcProd2(inp) {
  const row = inp.closest('tr');
  const inputs = Array.from(row.querySelectorAll('input'));
  inputs.forEach(i => { i.className = 'ci' + ((parseInt(i.value) || 0) > 0 ? ' ci-val' : ''); });
  const sum = inputs.reduce((a, i) => a + (parseInt(i.value) || 0), 0);
  const t = row.querySelector('.rp2');
  if (t) { t.textContent = sum || '—'; t.className = 'rp2 ' + (sum > 0 ? 'val-escuro' : ''); }
  atualizarTecido();
}

// Preenche a 2ª leva com o que está em "A Produzir": Pedidos − Estoque − leva principal
// (a leva 1 é lida do DOM, o mesmo que o card A Produzir enxerga)
function recalcularProducao2() {
  const def = MODELOS[modeloAtual];
  if (!def) return;
  if (!confirmarLeituraConfiavel(modeloAtual)) return;
  const saved = loadLocal('vc:' + modeloAtual) || {};
  const tu = !!def.tamanhoUnico;

  // Leva 1 como está na tela
  const p1Dom = {};
  document.querySelectorAll('#prod-tbody tr').forEach(r => {
    p1Dom[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
  });

  // 3ª leva (07/12/2026) também desconta: o que ela produz não entra de novo na 2ª
  const p3Dom = {};
  document.querySelectorAll('#prod3-tbody tr').forEach(r => {
    p3Dom[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
  });

  document.querySelectorAll('#prod2-tbody tr').forEach(row => {
    const cor = row.dataset.cor;
    const ab  = def.aberto[cor] || [0, 0, 0, 0, 0];
    const ev  = saved.est && saved.est[cor] || [0, 0, 0, 0, 0];
    const p3  = p3Dom[cor] || [0, 0, 0, 0, 0];
    const p1  = (p1Dom[cor] || [0, 0, 0, 0, 0]).map((v, i) => (v || 0) + (p3[i] || 0));
    const inputs = Array.from(row.querySelectorAll('input'));

    if (tu) {
      // tamanhoUnico: 1 input = total. Estoque em ev[0]; leva 1 = soma do input único
      const abTot = ab.reduce((a, b) => a + b, 0);
      const falta = Math.max(0, abTot - (ev[0] || 0) - p1.reduce((a, b) => a + (b || 0), 0));
      inputs[0].value = falta || '';
      calcProd2(inputs[0]);
    } else {
      inputs.forEach((inp, i) => {
        inp.value = Math.max(0, (ab[i] || 0) - (ev[i] || 0) - (p1[i] || 0)) || '';
        calcProd2(inp);
      });
    }
  });

  prod2Editado = true;
  _celulasTocadas.prod2.add('*'); // grade inteira preenchida pelo botao (ver recalcularProducao)
  salvarLocalImediato();   // persiste no localStorage imediatamente (antes de qualquer F5)
  autoSave();              // agenda envio para a nuvem
  renderModelo(modeloAtual); // atualiza card A Produzir e saldos
}

async function adicionarLeva2() {
  if (modeloAtual === '__dashboard__' || !MODELOS[modeloAtual]) return;
  const key = modeloAtual;
  const r = await gravarModeloNaNuvem(key, saved => { saved.leva2 = true; });
  if (r && modeloAtual === key) renderModelo(key);
}

async function removerLeva2() {
  const key = modeloAtual;
  const local = loadLocal('vc:' + key) || {};
  const temValores = local.prod2 && Object.values(local.prod2).some(v => (v || []).some(x => x > 0));
  if (temValores && !confirm('Remover a 2ª leva? As quantidades digitadas nela serão apagadas (a produção principal não muda).')) return;
  const r = await gravarModeloNaNuvem(key, saved => {
    delete saved.prod2;
    delete saved.status2;
    delete saved.prazo2;
    delete saved.status2_at;
    delete saved.prod2_at;
    saved.leva2 = false;
  });
  if (!r) return;
  buildSidebar();
  verificarAvisosStatus();
  if (modeloAtual === key) renderModelo(key);
}

// Soma a 2ª leva ao Estoque e zera a leva (mesma lógica da leva 1)
async function transferirParaEstoque2() {
  const key = modeloAtual;
  const def = MODELOS[key];
  const r = await gravarModeloNaNuvem(key, saved => {
    if (!saved.prod2 || Object.keys(saved.prod2).length === 0) return false;
    const cores = coresDoModelo(def, saved);
    if (!saved.est) saved.est = {};
    let temAlgo = false;
    cores.forEach(cor => {
      const pv = saved.prod2[cor];
      if (!pv) return;
      const total = pv.reduce((a, b) => a + (b || 0), 0);
      if (total === 0) return;
      temAlgo = true;
      if (!saved.est[cor]) saved.est[cor] = [0, 0, 0, 0, 0];
      saved.est[cor] = saved.est[cor].map((v, i) => v + (pv[i] || 0));
    });
    if (!temAlgo) return false;
    // Zera a leva explicitamente em todas as cores
    cores.forEach(cor => { saved.prod2[cor] = [0, 0, 0, 0, 0]; });
    const agora = new Date().toISOString();
    saved.est_at   = agora;
    saved.prod2_at = agora;
  });
  if (r && modeloAtual === key) renderModelo(key);
}
// ─────────────────────────────────────────────────────────────────────────────

// ─── 3ª LEVA DE PRODUÇÃO (07/12/2026) ────────────────────────────────────────
// Duas compras de tecido na mesma semana (04/12 e 08/12) deixaram 13 modelos com a leva 1
// em corte e a 2ª em costura: a compra nova não tinha onde entrar e o botão "Mandar tudo
// p/ produção" deixava esses modelos de fora. A 3ª leva usa os mesmos campos da 2ª com o
// número 3 (prod3, status3, status3_at, prod3_at, prazo3, aprov3, entrega3, leva3) e entra
// em todas as contas que somam as levas. As funções da tela são cópia das da 2ª leva: as
// da 2ª ficaram como estavam, de propósito, para não mexer no que já funciona.
function temLeva3(d) {
  return !!(d && (d.leva3 || d.status3 ||
    (d.prod3 && Object.values(d.prod3).some(v => (v || []).some(x => x > 0)))));
}

function renderLeva3(def, d, cores, SZ, tu) {
  const wrap  = document.getElementById('leva3-wrap');
  const vazio = document.getElementById('leva3-vazio');
  if (!wrap) return;
  const ativa = temLeva3(d);
  // O botão de abrir a 3ª leva só aparece quando a 2ª já existe
  wrap.style.display = ativa ? '' : 'none';
  if (vazio) vazio.style.display = (!ativa && temLeva2(d)) ? '' : 'none';
  const bar = document.getElementById('leva3-bar');
  if (bar) bar.style.display = ativa ? '' : 'none';

  const thead = document.getElementById('prod3-thead');
  const tbody = document.getElementById('prod3-tbody');
  const tfoot = document.getElementById('prod3-tfoot');
  tbody.innerHTML = '';
  if (!ativa) { thead.innerHTML = ''; tfoot.innerHTML = ''; return; }

  if (tu) {
    thead.innerHTML = '<tr><th>Cor</th><th>Total</th></tr>';
    tfoot.innerHTML = '<tr class="total-row"><td>Total</td><td id="p3-tot">0</td></tr>';
  } else {
    thead.innerHTML = `<tr><th>Cor</th>${SZ.map(s => `<th>${s}</th>`).join('')}<th>Tot</th></tr>`;
    tfoot.innerHTML = `<tr class="total-row"><td>Total</td>${SZ.map(s => `<td id="p3-${s}">0</td>`).join('')}<td id="p3-tot">0</td></tr>`;
  }

  cores.forEach(cor => {
    const pv = ((d.prod3 && d.prod3[cor]) || []).map(v => v || 0).concat(new Array(SZ.length).fill(0)).slice(0, SZ.length);
    if (tu) {
      const v = pv[0] || 0;
      tbody.innerHTML += `<tr data-cor="${cor}"><td>${cor}</td><td><input class="ci${v > 0 ? ' ci-val' : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarProd3Editado(this);calcProd3(this);autoSave()"></td></tr>`;
    } else {
      const tot = pv.reduce((a, b) => a + b, 0);
      tbody.innerHTML += `<tr data-cor="${cor}"><td>${cor}</td>${pv.map(v => `<td><input class="ci${v > 0 ? ' ci-val' : ''}" type="number" min="0" value="${v || ''}" placeholder="—" oninput="marcarProd3Editado(this);calcProd3(this);autoSave()"></td>`).join('')}<td class="rp3 ${tot > 0 ? 'val-escuro' : ''}">${tot || '—'}</td></tr>`;
    }
  });

  const carimbo = document.getElementById('prod3-updated');
  if (carimbo) {
    carimbo.textContent = d.prod3_at
      ? 'Atualizado em ' + new Date(d.prod3_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
        + ' às ' + new Date(d.prod3_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : '';
  }
}

function calcProd3(inp) {
  const row = inp.closest('tr');
  const inputs = Array.from(row.querySelectorAll('input'));
  inputs.forEach(i => { i.className = 'ci' + ((parseInt(i.value) || 0) > 0 ? ' ci-val' : ''); });
  const sum = inputs.reduce((a, i) => a + (parseInt(i.value) || 0), 0);
  const t = row.querySelector('.rp3');
  if (t) { t.textContent = sum || '—'; t.className = 'rp3 ' + (sum > 0 ? 'val-escuro' : ''); }
  atualizarTecido();
}

// Preenche a 3ª leva com o que está em "A Produzir": Pedidos − Estoque − leva 1 − 2ª leva
// (as duas lidas da tela, o mesmo que o card A Produzir enxerga)
function recalcularProducao3() {
  const def = MODELOS[modeloAtual];
  if (!def) return;
  if (!confirmarLeituraConfiavel(modeloAtual)) return;
  const saved = loadLocal('vc:' + modeloAtual) || {};
  const tu = !!def.tamanhoUnico;
  const lerDom = sel => {
    const o = {};
    document.querySelectorAll(sel + ' tr').forEach(r => {
      o[r.dataset.cor] = Array.from(r.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
    });
    return o;
  };
  const p1Dom = lerDom('#prod-tbody'), p2Dom = lerDom('#prod2-tbody');

  document.querySelectorAll('#prod3-tbody tr').forEach(row => {
    const cor = row.dataset.cor;
    const ab  = def.aberto[cor] || [0, 0, 0, 0, 0];
    const ev  = saved.est && saved.est[cor] || [0, 0, 0, 0, 0];
    const p1  = p1Dom[cor] || [0, 0, 0, 0, 0];
    const p2  = p2Dom[cor] || [0, 0, 0, 0, 0];
    const inputs = Array.from(row.querySelectorAll('input'));
    if (tu) {
      const soma = a => a.reduce((x, y) => x + (y || 0), 0);
      const falta = Math.max(0, soma(ab) - (ev[0] || 0) - soma(p1) - soma(p2));
      inputs[0].value = falta || '';
      calcProd3(inputs[0]);
    } else {
      inputs.forEach((inp, i) => {
        inp.value = Math.max(0, (ab[i] || 0) - (ev[i] || 0) - (p1[i] || 0) - (p2[i] || 0)) || '';
        calcProd3(inp);
      });
    }
  });

  prod3Editado = true;
  _celulasTocadas.prod3.add('*'); // grade inteira preenchida pelo botão (ver recalcularProducao)
  salvarLocalImediato();
  autoSave();
  renderModelo(modeloAtual);
}

async function adicionarLeva3() {
  if (modeloAtual === '__dashboard__' || !MODELOS[modeloAtual]) return;
  const key = modeloAtual;
  const r = await gravarModeloNaNuvem(key, saved => { saved.leva3 = true; });
  if (r && modeloAtual === key) renderModelo(key);
}

async function removerLeva3() {
  const key = modeloAtual;
  const local = loadLocal('vc:' + key) || {};
  const temValores = local.prod3 && Object.values(local.prod3).some(v => (v || []).some(x => x > 0));
  if (temValores && !confirm('Remover a 3ª leva? As quantidades digitadas nela serão apagadas (as outras levas não mudam).')) return;
  const r = await gravarModeloNaNuvem(key, saved => {
    delete saved.prod3;
    delete saved.status3;
    delete saved.prazo3;
    delete saved.status3_at;
    delete saved.prod3_at;
    saved.leva3 = false;
  });
  if (!r) return;
  buildSidebar();
  verificarAvisosStatus();
  if (modeloAtual === key) renderModelo(key);
}

// Soma a 3ª leva ao Estoque e zera a leva (mesma lógica das outras)
async function transferirParaEstoque3() {
  const key = modeloAtual;
  const def = MODELOS[key];
  const r = await gravarModeloNaNuvem(key, saved => {
    if (!saved.prod3 || Object.keys(saved.prod3).length === 0) return false;
    const cores = coresDoModelo(def, saved);
    if (!saved.est) saved.est = {};
    let temAlgo = false;
    cores.forEach(cor => {
      const pv = saved.prod3[cor];
      if (!pv) return;
      const total = pv.reduce((a, b) => a + (b || 0), 0);
      if (total === 0) return;
      temAlgo = true;
      if (!saved.est[cor]) saved.est[cor] = [0, 0, 0, 0, 0];
      saved.est[cor] = saved.est[cor].map((v, i) => v + (pv[i] || 0));
    });
    if (!temAlgo) return false;
    cores.forEach(cor => { saved.prod3[cor] = [0, 0, 0, 0, 0]; });
    const agora = new Date().toISOString();
    saved.est_at   = agora;
    saved.prod3_at = agora;
  });
  if (r && modeloAtual === key) renderModelo(key);
}
// ─────────────────────────────────────────────────────────────────────────────

function syncRowHeights() {
  // Só sincroniza no desktop (3 colunas visíveis)
  if (window.innerWidth < 769) return;
  const ids = ['aberto-tbody', 'est-tbody', 'prod-tbody'];
  const tbodies = ids.map(id => document.getElementById(id));
  if (!tbodies[0] || !tbodies[1] || !tbodies[2]) return;

  // Reset alturas anteriores
  tbodies.forEach(tb => Array.from(tb.rows).forEach(tr => { tr.style.height = ''; }));

  // Sincronia linha a linha
  const maxRows = Math.max(...tbodies.map(tb => tb.rows.length));
  for (let i = 0; i < maxRows; i++) {
    const rows = tbodies.map(tb => tb.rows[i]).filter(Boolean);
    const maxH = Math.max(...rows.map(r => r.getBoundingClientRect().height));
    if (maxH > 0) rows.forEach(r => { r.style.height = maxH + 'px'; });
  }

  // Sincronia do rodapé (tfoot)
  const tfootIds = ['aberto-tfoot', 'est-tfoot', 'prod-tfoot'];
  const tfoots = tfootIds.map(id => document.getElementById(id));
  const tfRows = tfoots.map(tf => tf && tf.rows[0]).filter(Boolean);
  if (tfRows.length > 1) {
    const maxTf = Math.max(...tfRows.map(r => r.getBoundingClientRect().height));
    if (maxTf > 0) tfRows.forEach(r => { r.style.height = maxTf + 'px'; });
  }
}

function atualizarTecido() {
  const consumo = parseFloat(document.getElementById('cfg-consumo').value) || MODELOS[modeloAtual].consumo;
  const preco = parseFloat(document.getElementById('preco-m').value) || 0;
  const SZ = (MODELOS[modeloAtual] && MODELOS[modeloAtual].tamanhos) || ['PP', 'P', 'M', 'G', 'GG'];
  // Tecido/custo por cor somam leva 1 + 2ª leva; rodapés das tabelas são separados
  const porCor = {}; // cor → peças (ordem de inserção = ordem das linhas)
  const lerTabela = (sel, tots) => {
    document.querySelectorAll(sel + ' tr').forEach(row => {
      const cor = row.dataset.cor;
      const vals = Array.from(row.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
      vals.forEach((v, i) => { if (i < tots.length) tots[i] += v; });
      const pecas = vals.reduce((a, b) => a + b, 0);
      if (pecas > 0) porCor[cor] = (porCor[cor] || 0) + pecas;
    });
  };
  const tots  = new Array(SZ.length).fill(0);
  const tots2 = new Array(SZ.length).fill(0);
  const tots3 = new Array(SZ.length).fill(0);
  lerTabela('#prod-tbody', tots);
  lerTabela('#prod2-tbody', tots2);
  lerTabela('#prod3-tbody', tots3);
  const dados = Object.entries(porCor).map(([cor, pecas]) => ({ cor, pecas, metros: pecas * consumo, custo: pecas * consumo * preco }));
  SZ.forEach((s, i) => { const el = document.getElementById('p-' + s); if (el) el.textContent = tots[i]; });
  const sum = tots.reduce((a, b) => a + b, 0);
  const pt = document.getElementById('p-tot'); if (pt) { pt.textContent = sum; pt.className = sum > 0 ? 'val-escuro' : ''; }
  SZ.forEach((s, i) => { const el = document.getElementById('p2-' + s); if (el) el.textContent = tots2[i]; });
  const sum2 = tots2.reduce((a, b) => a + b, 0);
  const pt2 = document.getElementById('p2-tot'); if (pt2) { pt2.textContent = sum2; pt2.className = sum2 > 0 ? 'val-escuro' : ''; }
  SZ.forEach((s, i) => { const el = document.getElementById('p3-' + s); if (el) el.textContent = tots3[i]; });
  const sum3 = tots3.reduce((a, b) => a + b, 0);
  const pt3 = document.getElementById('p3-tot'); if (pt3) { pt3.textContent = sum3; pt3.className = sum3 > 0 ? 'val-escuro' : ''; }
  document.getElementById('m-produzir').textContent = sum + sum2 + sum3;
  renderResumoProducao();
  const tm = dados.reduce((a, d) => a + d.metros, 0);
  const tc = dados.reduce((a, d) => a + d.custo, 0);
  const mc = document.getElementById('m-custo'); if (mc) mc.textContent = 'R$ ' + fmt(tc);
  const grid = document.getElementById('tecido-grid'); if (!grid) return;
  grid.innerHTML = dados.map(d => `
    <div class="tc">
      <div class="tc-cor">${d.cor.toUpperCase()}</div>
      <div class="tc-m">${d.metros.toFixed(1)}m</div>
      <div class="tc-custo">R$ ${fmt(d.custo)}</div>
      <div class="tc-sub">${d.pecas} pcs × ${consumo}m × R$ ${fmt(preco)}</div>
    </div>
  `).join('') + (dados.length > 0 ? `
    <div class="tc-total">
      <div>
        <div class="tc-cor">TOTAL GERAL</div>
        <div class="tc-sub">${dados.reduce((a, d) => a + d.pecas, 0)} peças</div>
      </div>
      <div style="text-align:right">
        <div class="tc-m">${tm.toFixed(1)}m</div>
        <div class="tc-custo">R$ ${fmt(tc)}</div>
      </div>
    </div>
  ` : '');
}

function preencherMin() {
  document.querySelectorAll('#prod-tbody tr').forEach(row => {
    const mins = row.dataset.min.split(',').map(Number);
    Array.from(row.querySelectorAll('input')).forEach((inp, i) => { inp.value = mins[i]; inp.className = 'ci'; });
    const sum = mins.reduce((a, b) => a + b, 0);
    const t = row.querySelector('.rp'); if (t) { t.textContent = sum; t.className = 'rp ' + (sum > 0 ? 'val-escuro' : ''); }
  });
  atualizarTecido();
  autoSave();
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('tab-btn-' + name).classList.add('active');
  document.getElementById('panel-' + name).classList.add('active');
}

async function urlToBase64(src) {
  if (!src) return null;
  if (src.startsWith('data:')) return src; // já é base64
  try {
    const resp = await fetch(src);
    const blob = await resp.blob();
    return new Promise(res => {
      const r = new FileReader();
      r.onload = e => res(e.target.result);
      r.readAsDataURL(blob);
    });
  } catch(_) { return null; }
}

// ─── PEÇA EM PILOTAGEM ───────────────────────────────────────────────────────
// Quem diz que a peça é piloto é o grupo PILOTOS da barra lateral (SIDEBAR_ESTRUTURA, no
// data.js) — não um campo novo no modelo. O grupo já é a fonte da verdade do fluxo:
// "quando o piloto for aprovado, a chave sai daqui e entra no grupo definitivo".
//
// SÓ QUE MUDAR DE GRUPO É COMMIT, NÃO CLIQUE: o data.js é arquivo do repositório, e a dona
// aprova a peça na prova, no meio da semana. Por isso a aprovação é gravada numa LINHA do
// Supabase e `ehPiloto` passa a responder não na hora — o carimbo sai da ficha e a peça
// desce do topo da aba CORTE no mesmo minuto, sem esperar deploy. Mover a chave para
// VESTIDOS/SAIAS/TOPS continua sendo tarefa de código, feita depois com calma; enquanto ela
// não acontece, o card mostra APROVADA (e é de lá que se desfaz, se o clique foi errado).
//
// BOTÃO "APROVAR PILOTO" (07/10/2026, pedido da Bárbara): além de aprovar, a peça muda de
// grupo na hora e vai para NOVA COLEÇÃO (PILOTO_GRUPO_APROVADO). O grupo
// fica na mesma linha (`grupos`) e `estruturaEfetiva` aplica por cima do data.js: a chave
// sai de PILOTOS e entra no grupo escolhido em todo aparelho, sem commit. A chave do modelo
// não muda, então pedidos, estoque, levas e preços continuam ligados a ela.
const PILOTO_KEY = 'pilotos-aprovados';
const PILOTO_GRUPO_APROVADO = 'NOVA COLEÇÃO';   // { aprovados: { 'vestido-sereia': '2026-08-29T…' }, grupos: { 'vestido-sereia': 'VESTIDOS' } }

function noGrupoPilotos(key) {
  const g = estruturaEfetiva().find(x => x.titulo === 'PILOTOS');
  return !!g && g.modelos.includes(key);
}

function gruposAprovados() {
  const d = loadLocal('vc:' + PILOTO_KEY);
  return (d && typeof d === 'object' && d.grupos && typeof d.grupos === 'object') ? d.grupos : {};
}

function grupoAprovadoDe(key) {
  const g = gruposAprovados()[key];
  return typeof g === 'string' && g ? g : null;
}

// SIDEBAR_ESTRUTURA do data.js + os pilotos que já foram mandados para a coleção pelo botão.
// Grupo que não existe mais no data.js é ignorado: a peça fica em PILOTOS em vez de sumir.
function estruturaEfetiva() {
  const base = typeof SIDEBAR_ESTRUTURA === 'undefined' ? [] : SIDEBAR_ESTRUTURA;
  const est = base.map(g => ({ ...g, modelos: [...g.modelos] }));
  const pil = est.find(g => g.titulo === 'PILOTOS');
  if (!pil) return est;
  const grupos = gruposAprovados();
  pil.modelos = pil.modelos.filter(k => {
    const destino = est.find(g => g.titulo !== 'PILOTOS' && g.titulo === grupos[k]);
    if (!destino) return true;
    if (!destino.modelos.includes(k)) destino.modelos.push(k);
    return false;
  });
  return est;
}

function pilotosAprovados() {
  const d = loadLocal('vc:' + PILOTO_KEY);
  return (d && typeof d === 'object' && d.aprovados) ? d.aprovados : {};
}

function pilotoAprovado(key) { return !!pilotosAprovados()[key]; }

// Piloto é o que está no grupo E ainda não foi aprovado. Os dois lados importam: a ficha
// para de carimbar PILOTO no dia da aprovação (senão a oficina corta UMA peça achando que
// ainda é prova, quando já era para cortar a grade), e para de carimbar de vez quando a
// chave sai do grupo — sem depender de alguém lembrar de apagar uma flag.
function ehPiloto(key) { return noGrupoPilotos(key) && !pilotoAprovado(key); }

// Lê a nuvem antes de gravar: a aprovação pode ter sido feita no outro aparelho.
// `grupo` (opcional) é o grupo da coleção para onde a peça vai; desaprovar tira os dois.
async function gravarAprovacaoPiloto(key, aprovado, grupo) {
  const naNuvem = await carregarNuvem(PILOTO_KEY);
  if (naNuvem === undefined) { alert('Não consegui ler a nuvem agora — nada foi alterado. Tente de novo.'); return false; }
  const aprovados = { ...((naNuvem && naNuvem.aprovados) || {}), ...pilotosAprovados() };
  const grupos = { ...((naNuvem && naNuvem.grupos) || {}), ...gruposAprovados() };
  if (aprovado) aprovados[key] = new Date().toISOString(); else delete aprovados[key];
  if (aprovado && grupo) grupos[key] = grupo; else if (!aprovado) delete grupos[key];
  const dados = { aprovados, grupos };
  saveLocal('vc:' + PILOTO_KEY, dados);
  await salvarNuvemREST(PILOTO_KEY, dados);
  return true;
}

// O botão "Peça aprovada" da aba CORTE abre a mesma janela do botão da tela do modelo.
function aprovarPiloto(key) { abrirAprovarPiloto(key); }

async function desfazerAprovacaoPiloto(key) {
  const nome = (loadLocal('vc:' + key) || {}).nome || (MODELOS[key] || {}).nome || key;
  if (!confirm(`Voltar "${nome}" para PILOTOS?\n\nA ficha volta a sair carimbada como PILOTO.`)) return;
  if (!await gravarAprovacaoPiloto(key, false)) return;
  showSaved();
  redesenharDepoisDoPiloto(key);
}

function redesenharDepoisDoPiloto(key) {
  if (modeloAtual === '__corte__') renderCorte();
  if (typeof renderConfeccao === 'function') renderConfeccao();
  if (modeloAtual === key) atualizarBtnPiloto(key);
}

// O que falta no cadastro para a peça entrar na conta da produção/compra. Não trava a
// aprovação (ela aprova na prova, o resto vem depois), mas fica escrito na janela.
function faltasPiloto(key) {
  const def = MODELOS[key] || {};
  const saved = loadLocal('vc:' + key) || {};
  const faltas = [];
  if (!String(saved.tecido || def.tecido || '').trim()) faltas.push('tecido');
  if (!(parseFloat(saved.consumo || def.consumo) > 0)) faltas.push('consumo por peça (sem ele a compra de tecido não compra nada)');
  if (!(parseFloat(saved.preco || def.preco) > 0)) faltas.push('custo do tecido');
  if (!coresDoModelo(def, saved).length) faltas.push('cores');
  return faltas;
}

function abrirAprovarPiloto(key) {
  if (!MODELOS[key]) return;
  const nome = (loadLocal('vc:' + key) || {}).nome || MODELOS[key].nome;
  const faltas = faltasPiloto(key);
  document.getElementById('modal-piloto')?.remove();
  const m = document.createElement('div');
  m.id = 'modal-piloto';
  m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  m.onclick = e => { if (e.target === m) m.remove(); };
  m.innerHTML = `
    <div style="background:var(--surface);border-radius:12px;max-width:440px;width:100%;padding:20px 22px;box-shadow:0 20px 60px rgba(0,0,0,.3)">
      <div style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px;margin-bottom:10px">
        <i class="ti ti-checks" style="color:#16a34a;font-size:20px"></i> Aprovar piloto
      </div>
      <div style="font-size:14px;margin-bottom:4px"><b>${moldeEsc(nome)}</b> sai de PILOTOS e vai para <b>${PILOTO_GRUPO_APROVADO}</b>. A ficha para de sair carimbada como PILOTO e a aba CORTE passa a tratar a peça como produção.</div>
      ${faltas.length ? `<div style="margin-top:12px;font-size:12px;background:rgba(180,83,9,0.10);color:#b45309;border-radius:6px;padding:8px 10px">
        Ainda falta preencher no modelo: <b>${faltas.map(moldeEsc).join(', ')}</b>. Dá para aprovar agora e completar depois.</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
        <button class="btn-outline" onclick="document.getElementById('modal-piloto').remove()">Cancelar</button>
        <button class="btn-primary" id="piloto-confirmar" onclick="confirmarAprovarPiloto('${key}')"><i class="ti ti-checks"></i> Aprovar</button>
      </div>
    </div>`;
  document.body.appendChild(m);
}

async function confirmarAprovarPiloto(key) {
  const grupo = PILOTO_GRUPO_APROVADO;
  const btn = document.getElementById('piloto-confirmar');
  if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }
  const ok = await gravarAprovacaoPiloto(key, true, grupo);
  if (btn) { btn.disabled = false; btn.style.opacity = ''; }
  if (!ok) return;
  // a prova acabou: o status "Prova piloto" sai junto (só ele sobe, o resto vem da nuvem)
  const sv = loadLocal('vc:' + key) || {};
  if (sv.status === 'Prova piloto') confirmarStatus(key, '');
  if (sv.status2 === 'Prova piloto') confirmarStatus(key, '', 2);
  if (sv.status3 === 'Prova piloto') confirmarStatus(key, '', 3);
  document.getElementById('modal-piloto')?.remove();
  showSaved();
  redesenharDepoisDoPiloto(key);
}

// Botão da tela do modelo: "Aprovar piloto" enquanto está em PILOTOS; depois de mover,
// "Voltar p/ piloto" (o desfazer, para clique errado).
function atualizarBtnPiloto(key) {
  const b = document.getElementById('btn-aprovar-piloto');
  if (!b) return;
  const movido = !!grupoAprovadoDe(key) && !noGrupoPilotos(key);
  const mostrar = !ehPerfilOficina() && (noGrupoPilotos(key) || movido);
  b.style.display = mostrar ? '' : 'none';
  if (!mostrar) return;
  b.innerHTML = movido
    ? '<i class="ti ti-arrow-back-up"></i><span class="btn-label"> Voltar p/ piloto</span>'
    : '<i class="ti ti-checks"></i><span class="btn-label"> Aprovar piloto</span>';
  b.title = movido ? `Aprovado e movido para ${grupoAprovadoDe(key)}. Clique para voltar a ser piloto.` : `Aprovar a peça e mandar para ${PILOTO_GRUPO_APROVADO}`;
  b.style.color = movido ? '' : '#16a34a';
  b.style.borderColor = movido ? '' : '#16a34a';
  b.onclick = () => movido ? desfazerAprovacaoPiloto(key) : abrirAprovarPiloto(key);
}

// Sem argumento: ficha do modelo aberto, lendo a TELA — sai com o que acabou de ser
// digitado, mesmo antes de salvar. Com uma chave: monta a partir do que está SALVO, que
// é como a aba CORTE abre a ficha de qualquer modelo sem precisar abrir o modelo.
//
// UMA LEVA POR FOLHA (29/08/2026, pedido da Bárbara). Antes a ficha desenhava a leva 1 e a
// 2ª leva na mesma folha, em duas seções, e somava as duas no TOTAL GERAL — e a produção
// se perdia: as duas levas podem estar em ETAPAS diferentes (a leva 1 em costura e a 2ª
// ainda no corte), então o papel misturava o que é para cortar agora com o que não é, e o
// total não era o total de nada. Agora cada leva tem a sua folha, e a ficha da aba CORTE
// sai com a leva daquele card — a que está "Em corte". É a mesma regra das abas CORTE e
// COSTURA, onde leva 1 e 2ª leva já são fichas separadas.
//
// `levaArg` é 1 ou 2. Sem ele (botão GERAR FICHA da tela do modelo), vale a leva que está
// EM CORTE; se nenhuma estiver, a que tiver qualquer status; empatou, a leva 1.
async function gerarFicha(keyArg, levaArg) {
  const key = keyArg || modeloAtual;
  const def = MODELOS[key];
  if (!def) return;
  const tu = !!def.tamanhoUnico;
  const saved = loadLocal('vc:' + key) || {};
  const nome = saved.nome || def.nome;
  const tecido = saved.tecido || def.tecido;
  const consumo = saved.consumo || def.consumo;
  const componentes = saved.componentes || def.componentes || '—';
  const obs = saved.obs || def.obs || '';
  const cores = coresDoModelo(def, saved);
  const piloto = ehPiloto(key);
  // Só lê a tela quando é mesmo o modelo aberto e a tabela existe no DOM
  const daTela = !keyArg && key === modeloAtual && !!document.getElementById('prod-tbody');
  // Sufixo dos campos da leva: '' (leva 1), '2', '3' (3ª leva desde 07/12/2026)
  const sfx = n => n > 1 ? String(n) : '';
  const statusDe = n => daTela
    ? ((document.getElementById('prod' + sfx(n) + '-status') || {}).value || '')
    : (saved['status' + sfx(n)] || '');
  const escolherLeva = () => {
    const st = [1, 2, 3].map(statusDe);
    const emCorte = st.indexOf('Em corte');
    if (emCorte >= 0) return emCorte + 1;
    const comStatus = st.findIndex(Boolean);
    return comStatus >= 0 ? comStatus + 1 : 1;
  };
  const levaN = Number(levaArg);
  const leva = [2, 3].includes(levaN) ? levaN : (levaArg ? 1 : escolherLeva());
  const status = statusDe(leva);
  const prazo = daTela
    ? ((document.getElementById('prod' + sfx(leva) + '-prazo') || {}).value || '')
    : (saved['prazo' + sfx(leva)] || '');
  // prioridade: croqui da pasta na MODELAGEM (1º = frente, 2º = costas) → upload antigo
  // deste navegador → imagem embutida no data.js. A MODELAGEM vem primeiro porque é a
  // única que todo aparelho enxerga (29/09/2026).
  const croquisMdl = await arqCroquisDoModelo(key);
  const croquiFrenteRaw = croquisMdl[0] || loadLocal('vc:croqui-frente:' + key) || loadLocal('vc:croqui:' + key) || def.croquiFrente || null;
  const croquiCostasRaw = croquisMdl[1] || loadLocal('vc:croqui-costas:' + key) || def.croquiCostas || null;

  // Converte caminhos de URL para base64 (garante impressão offline)
  const [croquiFrente, croquiCostas] = await Promise.all([
    urlToBase64(croquiFrenteRaw),
    urlToBase64(croquiCostasRaw)
  ]);

  // Coleta as quantidades DESTA leva — a outra não entra na folha (ver cabeçalho)
  // grade do modelo (pode ter G1) — nunca assumir 5 colunas
  const SZ_FICHA = tamanhosDe(def);
  const lerRows = sel => {
    const rows = [];
    document.querySelectorAll(sel + ' tr').forEach(row => {
      const cor = row.dataset.cor;
      const vals = Array.from(row.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
      const tot = vals.reduce((a, b) => a + b, 0);
      rows.push({ cor, vals, tot });
    });
    return rows;
  };
  // Mesma forma que lerRows devolve, só que a partir do mapa salvo {cor: [qtds]}
  // Cor com peça na leva mas fora do cadastro do modelo também sai na folha (28/10/2026):
  // a ficha do Cropped Frente Única saiu EM BRANCO com 2 peças Off White na leva, porque só
  // as cores cadastradas viravam linha, e o cortador recebeu um papel sem nada pra cortar.
  const mesmaCor = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const rowsDeSalvo = mapa => [...cores, ...Object.keys(mapa || {}).filter(c =>
      !cores.some(k => mesmaCor(k, c)) && (mapa[c] || []).some(v => v > 0))
  ].map(cor => {
    const orig = (mapa && mapa[cor]) || [];
    const vals = Array.from({ length: SZ_FICHA.length }, (_, i) => orig[i] || 0);
    return { cor, vals, tot: vals.reduce((a, b) => a + b, 0) };
  });
  const seletor = '#prod' + sfx(leva) + '-tbody';
  const mapa    = saved['prod' + sfx(leva)];
  // A 2ª leva só existe onde foi digitada: cor zerada nela é cor que não entrou na leva, e
  // linha de zero no papel faz o cortador procurar tecido que ninguém pediu. A leva 1 mostra
  // todas as cores — é a folha da produção inteira do modelo.
  const prodRows = leva > 1
    ? (daTela ? lerRows(seletor) : rowsDeSalvo(mapa)).filter(r => r.tot > 0)
    : (daTela ? lerRows(seletor) : rowsDeSalvo(mapa));
  const prodTots = new Array(SZ_FICHA.length).fill(0);
  prodRows.forEach(r => r.vals.forEach((v,i) => prodTots[i] += v));
  const prodTotal = prodTots.reduce((a,b) => a+b, 0);

  const hoje = new Date().toLocaleDateString('pt-BR');
  const prazoFmt = prazo ? new Date(prazo + 'T12:00:00').toLocaleDateString('pt-BR') : '—';

  // CADA TAMANHO vira um PAR de colunas: o que foi pedido e, colado nele, uma casa VAZIA
  // onde o cortador escreve a caneta quanto saiu daquele tamanho (18/08 — antes era um
  // campo digitável na aba CORTE, que ele não preenchia: corta em pé, com o papel na mesa).
  // Anotar embaixo do próprio tamanho é o que evita o erro caro: escrever 8 na coluna do M
  // quando o 8 era do G.
  const colSpan = tu ? 3 : SZ_FICHA.length * 2 + 1;
  const rowsHtml = rows => rows.map(r => {
    // Sem zebra e sem cinza no zero: o traço da célula já separa a linha, e "—" em cinza
    // claro é justamente o que a impressora fraca do cortador não desenha (fica em branco
    // e o tamanho parece esquecido em vez de zerado).
    const sizeCells = tu ? '' : r.vals.map(v => `<td class="ped-cell" style="text-align:center;padding:7px 6px;border:1px solid #999;color:#000;">${v || '—'}</td><td class="cut-cell"></td>`).join('');
    return `
    <tr>
      <td style="text-align:left;font-weight:600;padding:7px 12px;border:1px solid #999;">${r.cor}</td>
      ${sizeCells}
      ${tu ? `<td style="text-align:center;padding:7px 6px;border:1px solid #999;font-weight:700;">${r.tot || '—'}</td><td class="cut-cell"></td>` : ''}
    </tr>`;
  }).join('');
  const colorRowsHtml = rowsHtml(prodRows);

  const makeCroqui = (base64, label) => base64
    ? `<div style="text-align:center;padding:14px 10px;">
        <div style="font-size:8px;font-weight:800;letter-spacing:0.14em;color:#000;margin-bottom:10px;text-transform:uppercase;">${label}</div>
        <img src="${base64}" style="max-width:100%;max-height:300px;object-fit:contain;">
       </div>`
    : `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;padding:20px;color:#666;">
        <svg width="32" height="32" fill="none" stroke="#999" stroke-width="1.5" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
        <div style="font-size:8px;font-weight:800;letter-spacing:0.14em;color:#000;margin-top:10px;text-transform:uppercase;">${label}</div>
        <div style="font-size:10px;margin-top:4px;">Sem imagem</div>
       </div>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Ficha Técnica — ${nome}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Arial', sans-serif; color: #000; background: #fff; padding: 0; font-size: 12px; }

  /* ── FICHA DE POUCA TINTA (29/08/2026) ──────────────────────────────────────
     O cortador imprime uma ficha por leva na impressora DELE, e as faixas pretas
     e a tarja dourada comiam o cartucho: só o cabeçalho era um retângulo cheio de
     ponta a ponta. Nada aqui tem fundo colorido nem sombreado — a hierarquia é
     feita com PESO DE TRAÇO, caixa alta e espaço em branco.
     Regra para quem mexer nesta ficha depois: nenhuma regra de background
     diferente de #fff, e cor de texto só em preto/cinza. O que era faixa preta
     virou régua preta; o que era tarja dourada virou título com filete.
     O teste tests/corte-realizado.test.mjs (item 2b) reprova fundo colorido. */

  /* ── CABEÇALHO ── */
  .header {
    padding: 16px 28px 12px;
    border-bottom: 3px solid #000;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
  }
  .brand-mark { font-size: 8px; font-weight: 700; letter-spacing: 0.18em; color: #555; margin-bottom: 5px; text-transform: uppercase; }
  .ficha-titulo { font-size: 26px; font-weight: 900; letter-spacing: 0.06em; color: #000; line-height: 1; }
  /* Qual leva é esta folha. Uma leva por ficha (ver cabeçalho de gerarFicha), então a
     folha precisa se identificar: sem isso, duas fichas do mesmo modelo, com números
     diferentes, ficam idênticas na mesa. */
  .ficha-leva { font-size: 10px; font-weight: 800; letter-spacing: 0.14em; text-transform: uppercase; color: #000; margin-top: 6px; }
  /* Carimbo de PILOTO. Moldura grossa em vez de tarja pintada: a folha é de pouca tinta
     (ver o bloco lá em cima), e uma caixa vazia com traço de 2px salta na mesa igual. Está
     no cabeçalho, e não só na observação do rodapé, porque a consequência é grande — piloto
     tem molde de UM tamanho e se corta uma peça, não a grade. */
  .ficha-piloto {
    display: inline-block; margin-top: 9px; padding: 4px 13px;
    border: 2px solid #000; border-radius: 3px;
    font-size: 13px; font-weight: 900; letter-spacing: 0.16em; text-transform: uppercase; color: #000;
  }
  .header-meta { text-align: right; font-size: 10px; color: #555; line-height: 1.9; }
  .header-meta strong { color: #000; font-weight: 800; }

  /* ── FAIXA DE MODELO ── */
  .model-strip {
    border-bottom: 1px solid #000;
    padding: 10px 28px;
    display: flex;
    gap: 32px;
    font-size: 11px;
  }
  .model-strip .item { display: flex; flex-direction: column; gap: 1px; }
  .model-strip .item-label { font-size: 8px; font-weight: 800; letter-spacing: 0.1em; color: #666; text-transform: uppercase; }
  .model-strip .item-val { font-size: 12px; font-weight: 700; color: #000; }
  .model-strip .cores-list { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
  .cor-tag { padding: 2px 9px; border-radius: 20px; border: 1px solid #666; font-size: 10px; font-weight: 600; color: #000; background: #fff; }

  /* ── CORPO ── */
  .body-wrap { padding: 18px 28px 0; }

  /* ── TABELA DE PRODUÇÃO ── */
  .prod-table { width: 100%; border-collapse: collapse; margin-bottom: 18px; border: 1.5px solid #000; }
  .prod-table th { background: #fff; color: #000; padding: 8px 10px; text-align: center; font-size: 10px; font-weight: 800; letter-spacing: 0.06em; border: 1px solid #000; text-transform: uppercase; }
  .prod-table th:first-child { text-align: left; }
  /* Sem faixa preta, é este filete que separa o cabeçalho das linhas de cor */
  .prod-table thead tr:last-child th { border-bottom: 2px solid #000; }
  .prod-table .total-row td { background: #fff; color: #000; font-weight: 800; border: 1px solid #000; border-top: 2px solid #000; padding: 8px 10px; text-align: center; }
  /* Par de colunas por tamanho: o número pedido e, colada nele, a casa em branco do que
     cortou. A casa é branca e alta o bastante para caber caneta, e a moldura fina é o
     que diz "escreva aqui" sem precisar de legenda. */
  .prod-table .sub-hd th { background: #fff; color: #000; font-size: 9px; letter-spacing: 0.06em; padding: 4px 4px; font-weight: 700; border-color: #000; }
  .prod-table .sub-hd .sub-ped { color: #000; font-weight: 600; }
  .prod-table .cut-th { color: #000; }
  .prod-table .cut-cell { background: #fff !important; border: 1px solid #999; min-width: 38px; height: 32px; }
  /* Uma linha GROSSA separa um tamanho do outro. Dentro do par (Pedido | Cortado) a
     divisória é leve: são a mesma coluna vista de dois jeitos. Sem fundo em lugar nenhum,
     é o traço que agrupa — por isso ele não pode sumir junto com as faixas. */
  .prod-table .sz-th, .prod-table .sub-hd .sub-ped, .prod-table .ped-cell { border-left: 2px solid #111 !important; }
  .prod-table .total-row .ped-cell { border-left: 2px solid #666 !important; }
  .prod-table .cut-cell-tot { background: #fff !important; }
  /* Sem zebra: linha alternada pintava metade da tabela. Quem separa é o filete de cada
     célula, que já existe. */
  .prod-table td { background: #fff; }
  /* Com o dobro de colunas o número não pode mais respirar tanto quanto respirava */
  .prod-table th { padding: 6px 4px; }
  .prod-table .total-row td:first-child { text-align: left; letter-spacing: 0.04em; }

  /* ── CROQUIS ── */
  .croqui-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 18px; }
  .croqui-cell { border: 1px solid #999; min-height: 200px; display: flex; flex-direction: column; justify-content: center; background: #fff; border-radius: 3px; }

  /* ── INFO RODAPÉ ── */
  .info-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 18px; }
  .info-card { border: 1px solid #999; border-radius: 3px; padding: 12px 14px; background: #fff; }
  .info-card .ic-label { font-size: 8px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: #000; margin-bottom: 5px; border-bottom: 1px solid #000; padding-bottom: 3px; }
  .info-card .ic-val { font-size: 11px; color: #000; line-height: 1.6; }

  /* ── RODAPÉ ── */
  .footer { background: #fff; color: #666; font-size: 8px; padding: 8px 28px; margin-top: 4px; border-top: 1px solid #999; display: flex; justify-content: space-between; letter-spacing: 0.06em; }
  .footer span { color: #000; font-weight: 700; }

  /* print-color-adjust continua ligado de propósito: sem ele o navegador pode "economizar"
     justamente as bordas, e é o traço que segura o desenho inteiro agora. */
  @media print { @page { margin: 0; size: A4 portrait; } body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>

  <!-- Cabeçalho -->
  <div class="header">
    <div>
      <div class="brand-mark">Vista Conecte &nbsp;•&nbsp; Gestão de Confecção</div>
      <div class="ficha-titulo">FICHA TÉCNICA</div>
      ${piloto ? '<div class="ficha-piloto">Piloto — peça de prova</div>' : ''}
      <div class="ficha-leva">${leva > 1 ? leva + 'ª leva de produção' : 'Leva principal'}</div>
    </div>
    <div class="header-meta">
      <div>Data <strong>${hoje}</strong></div>
      <div>Prazo <strong>${prazoFmt}</strong></div>
      <div>Status <strong>${status || '—'}</strong></div>
    </div>
  </div>

  <!-- Faixa de informações do modelo -->
  <div class="model-strip">
    <div class="item">
      <div class="item-label">Modelo</div>
      <div class="item-val">${nome}</div>
    </div>
    <div class="item">
      <div class="item-label">Tecido</div>
      <div class="item-val">${tecido || '—'}</div>
    </div>
    <div class="item">
      <!-- Sem consumo definido sai "—", nunca "0m": no piloto o tecido e a metragem ficam
           vazios DE PROPÓSITO (ver o grupo PILOTOS no data.js — número chutado aqui vira
           metragem errada na compra), e "0m" é um número, não um "ainda não sei". -->
      <div class="item-label">Consumo / Peça</div>
      <div class="item-val">${consumo ? consumo + 'm' : '—'}</div>
    </div>
    <div class="item">
      <div class="item-label">Total a produzir</div>
      <div class="item-val">${prodTotal} ${prodTotal === 1 ? 'peça' : 'peças'}</div>
    </div>
    <div class="item" style="flex:1">
      <div class="item-label">Cores</div>
      <!-- As cores DESTA leva, não as do modelo: na folha da 2ª leva a faixa prometia cor
           que não está na tabela abaixo, e é a faixa que ele lê antes de separar o rolo. -->
      <div class="cores-list">${(prodRows.length ? prodRows.map(r => r.cor) : cores).map(c => `<span class="cor-tag">${c}</span>`).join('')}</div>
    </div>
  </div>

  <div class="body-wrap">

    <!-- Tabela de produção -->
    <table class="prod-table">
      <thead>
        <tr>
          <th rowspan="2" style="text-align:left;width:16%">Cor</th>
          ${tu ? '<th colspan="2" class="sz-th">Total</th>' : SZ_FICHA.map(s => '<th colspan="2" class="sz-th">' + s + '</th>').join('')}
        </tr>
        <tr class="sub-hd">
          ${(tu ? [''] : SZ_FICHA).map(() => '<th class="sub-ped">Pedido</th><th class="cut-th">Cortado</th>').join('')}
        </tr>
      </thead>
      <tbody>
        ${colorRowsHtml || `<tr><td colspan="${colSpan}" style="text-align:center;color:#666;padding:12px;">Nenhuma peça nesta leva</td></tr>`}
      </tbody>
      <tfoot>
        <tr class="total-row">
          <td>TOTAL</td>
          ${tu ? `<td>${prodTotal}</td><td class="cut-cell cut-cell-tot"></td>`
                : prodTots.map(v => `<td class="ped-cell">${v}</td><td class="cut-cell cut-cell-tot"></td>`).join('')}
        </tr>
      </tfoot>
    </table>

    <!-- Croquis -->
    <div class="croqui-grid">
      <div class="croqui-cell">${makeCroqui(croquiFrente, 'Frente')}</div>
      <div class="croqui-cell">${makeCroqui(croquiCostas, 'Costas')}</div>
    </div>

    <!-- Observação e Componentes -->
    <div class="info-cards">
      <div class="info-card">
        <div class="ic-label">Observação para o cortador</div>
        <div class="ic-val">${obs || '—'}</div>
      </div>
      <div class="info-card">
        <div class="ic-label">Componentes de corte</div>
        <div class="ic-val">${componentes}</div>
      </div>
    </div>

  </div>

  <!-- Rodapé -->
  <div class="footer">
    <div>VISTA CONECTE &nbsp;•&nbsp; GESTÃO DE CONFECÇÃO</div>
    <div>Gerado em <span>${hoje}</span></div>
  </div>

  <script>window.onload = () => window.print();<\/script>
</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

// Helper: calcula falta (pedidos − estoque) respeitando tamanhoUnico
// tamanhoUnico: pedidos somados em todas as posições, estoque apenas em ev[0]
function calcFalta(ab, ev, tu) {
  if (tu) return Math.max(0, ab.reduce((a,b) => a+b, 0) - (ev[0]||0));
  return ab.reduce((s,a,i) => s + Math.max(0, a - (ev[i]||0)), 0);
}

// Grade de tamanhos padrão de roupa (PP..GG, agora com G1 em alguns modelos).
// Calçado usa numeração (34..40) e é exibido de outro jeito — daí a distinção.
const GRADE_ROUPA = ['PP', 'P', 'M', 'G', 'GG', 'G1'];
function ehNumeracao(def) {
  return !!(def && def.tamanhos && def.tamanhos[0] !== 'PP');
}
// Data em que a Elizete devolve a leva da costura. Quem grava é a rotina que lê o WhatsApp dela
// (entrega/entrega2 + entrega_ref = o status_at da rodada de costura a que a data se refere).
// Só aparece se a leva ainda está nessa MESMA rodada de costura; a Vi usa a mesma regra
// (functions/api/previsao-pedido.js) e passa à cliente o dia útil anterior (05/10/2026).
function mostrarEntregaElizete(d) {
  [['prod', d.status, d.status_at, d.entrega, d.entrega_ref], ['prod2', d.status2, d.status2_at, d.entrega2, d.entrega2_ref],
   ['prod3', d.status3, d.status3_at, d.entrega3, d.entrega3_ref]]
    .forEach(([pre, st, at, ent, ref]) => {
      const g = document.getElementById(pre + '-entrega-g'), el = document.getElementById(pre + '-entrega');
      if (!g || !el) return;
      const vale = st === 'Em costura' && ent && (!ref || ref === at);
      g.style.display = vale ? '' : 'none';
      el.textContent = vale ? new Date(ent + 'T12:00:00').toLocaleDateString('pt-BR') : '';
    });
}

function tamanhosDe(def) {
  return (def && def.tamanhos) || ['PP', 'P', 'M', 'G', 'GG'];
}

// Chave de comparação de cor: sem acento, minúscula, espaços colapsados ("CINZA" == "Cinza")
function chaveCor(c) {
  return String(c || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Nome canônico da cor dentro do modelo: se o modelo já conhece uma cor equivalente
// (só muda caixa/acento), usa a dele — senão mantém a que veio do pedido.
function corCanonica(def, cor) {
  const k = chaveCor(cor);
  // Apelido de cor do próprio modelo: o cliente compra "cinza" mas na produção a cor
  // se chama "Mescla" (Conjunto Boho). Declarado em `aliasCores` no data.js.
  const alias = def && def.aliasCores;
  if (alias) {
    const hit = Object.keys(alias).find(a => chaveCor(a) === k);
    if (hit) return alias[hit];
  }
  const conhecidas = [...(def.cores || []), ...Object.keys(def.aberto || {})];
  return conhecidas.find(c => chaveCor(c) === k) || cor;
}

// Cores do data.js que a dona NÃO tirou do modelo. Até 09/11/2026 o × na aba Configurações
// não adiantava para essas: a cor saía da nuvem, mas o data.js a devolvia no próximo
// desenho (Rosa Baby da Pantalona Viscolycra). Agora a retirada fica em `coresRemovidas`.
// Cor retirada que recebe pedido continua aparecendo, como provisória (botão +).
function coresCatalogo(def, saved) {
  const fora = new Set(((saved && saved.coresRemovidas) || []).map(chaveCor));
  return (def.cores || []).filter(c => !fora.has(chaveCor(c)));
}

// Cores a exibir/calcular num modelo: as do catálogo + as salvas + as que só existem
// porque CHEGOU PEDIDO nelas (ex.: cor de conjunto que a peça não lista). Sem essa última
// parte o pedido entra em def.aberto mas some da tela e das contas de produção.
function coresDoModelo(def, saved) {
  const lista = [], vistas = new Set();
  const add = c => { const k = chaveCor(c); if (!k || vistas.has(k)) return; vistas.add(k); lista.push(c); };
  // mesma conta de coresCatalogo, repetida aqui para a função se bastar (os testes a extraem sozinha)
  const fora = new Set(((saved && saved.coresRemovidas) || []).map(chaveCor));
  (def.cores || []).filter(c => !fora.has(chaveCor(c))).forEach(add);
  ((saved && saved.cores) || []).forEach(add);
  Object.entries(def.aberto || {}).forEach(([cor, qt]) => { if ((qt || []).some(v => v > 0)) add(cor); });
  return lista;
}

// Necessidade de UMA leva: Pedidos − Estoque − o que a OUTRA leva já está produzindo.
// Sem descontar a outra leva, uma leva recém-recalculada manda produzir/comprar tecido
// de novo para pedidos que a outra leva já está cobrindo (duplicação de produção).
// Retorna sempre array; em tamanhoUnico o total fica na posição 0.
function necessidadeLeva(ab, ev, outra, tu, n) {
  const len = n || Math.max(ab.length, (ev||[]).length, (outra||[]).length, 5);
  const val = (arr, i) => (arr && arr[i]) || 0;
  if (tu) {
    const abTot    = (ab || []).reduce((a,b) => a + (b||0), 0);
    const outraTot = (outra || []).reduce((a,b) => a + (b||0), 0);
    const res = new Array(len).fill(0);
    res[0] = Math.max(0, abTot - val(ev, 0) - outraTot);
    return res;
  }
  return Array.from({ length: len }, (_, i) => Math.max(0, val(ab, i) - val(ev, i) - val(outra, i)));
}

// Mesma conta acima, já somada (total de peças da leva)
function calcFaltaLeva(ab, ev, outra, tu, n) {
  return necessidadeLeva(ab, ev, outra, tu, n).reduce((a,b) => a+b, 0);
}

// Soma leva 1 + leva 2 + leva 3 de produção de uma cor (para falta líquida e afins).
// Retorna null se nenhuma leva tem dados para a cor (preserva o fallback dos chamadores).
// A 3ª leva (07/12/2026) entra na mesma soma.
function prodTotalCor(saved, cor) {
  const ps = [saved.prod, saved.prod2, saved.prod3].map(g => g && g[cor]).filter(Boolean);
  if (!ps.length) return null;
  const len = Math.max(...ps.map(p => p.length));
  return Array.from({ length: len }, (_, i) => ps.reduce((s, p) => s + (p[i] || 0), 0));
}

// Falta líquida: Pedidos − Estoque − Em Produção (o que ainda falta mandar para produção)
function calcFaltaLiquido(ab, ev, pv, tu) {
  if (tu) {
    const abTot = ab.reduce((a,b) => (a||0)+(b||0), 0);
    const pvTot = pv ? pv.reduce((a,b) => (a||0)+(b||0), 0) : 0;
    return Math.max(0, abTot - (ev[0]||0) - pvTot);
  }
  return ab.reduce((s,a,i) => s + Math.max(0, (a||0) - (ev[i]||0) - (pv ? (pv[i]||0) : 0)), 0);
}

// Mapa de sinônimos de tecido: chave normalizada → nome canônico para exibição
const TECIDO_SINONIMOS = {
  'viscolycra' : 'Viscolycra',
  'visclycra'  : 'Viscolycra',
  'vicolycra'  : 'Viscolycra',
  'viscolicra' : 'Viscolycra',
  'moletom'    : 'Moletom',
  'ribana'     : 'Ribana',
  'malha'      : 'Malha',
  'canelado'   : 'Canelado',
  'linho'      : 'Linho',
  'viscose'    : 'Viscose',
};

// "(ref 201)" e "(201)" são o mesmo suplex: Top V e Blusa caíam em blocos separados
// na compra de tecido (03/11/2026).
function chaveTecidoBase(tecido) {
  return tecido.toLowerCase().replace(/\s+/g, ' ').replace(/\(\s*ref\.?\s*/g, '(').trim();
}

function normalizarTecido(tecido) {
  const chave = chaveTecidoBase(tecido);
  return TECIDO_SINONIMOS[chave] ? TECIDO_SINONIMOS[chave].toLowerCase() : chave;
}

function labelTecido(tecido) {
  const chave = chaveTecidoBase(tecido);
  return TECIDO_SINONIMOS[chave] || tecido;
}

function gerarFichaCompraGlobal() {
  const hoje = new Date().toLocaleDateString('pt-BR');

  // Coleta todos os modelos com alguma leva em "Comprando tecido"
  // (leva 1 mantém o fallback Pedidos − Estoque; a 2ª leva só conta o digitado)
  const modelos = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue;
    const saved = loadLocal('vc:' + key) || {};
    const consumo = saved.consumo || def.consumo;
    const preco   = saved.preco   || def.preco || 0;
    const tecido  = (saved.tecido || def.tecido || '').trim();
    const cores   = coresDoModelo(def, saved);
    const tuFC = !!def.tamanhoUnico;
    let totalPecas = 0;
    if (saved.status === 'Comprando tecido') {
      cores.forEach(cor => {
        const pv = saved.prod && saved.prod[cor];
        if (pv) {
          totalPecas += pv.reduce((a,b) => a+b, 0);
        } else {
          const ab = def.aberto[cor] || [0,0,0,0,0];
          const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
          const p2 = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [];
          totalPecas += calcFaltaLeva(ab, ev, p2, tuFC);
        }
      });
    }
    if (saved.status2 === 'Comprando tecido') {
      cores.forEach(cor => {
        const pv = saved.prod2 && saved.prod2[cor];
        if (pv) totalPecas += pv.reduce((a,b) => a+b, 0);
      });
    }
    if (saved.status3 === 'Comprando tecido') {
      cores.forEach(cor => {
        const pv = saved.prod3 && saved.prod3[cor];
        if (pv) totalPecas += pv.reduce((a,b) => a+b, 0);
      });
    }
    if (totalPecas === 0) continue;
    const metros = totalPecas * consumo;
    const custo  = metros * preco;
    modelos.push({ nome: def.nome, tecido, consumo, preco, totalPecas, metros, custo });
  }

  if (modelos.length === 0) {
    alert('Nenhum modelo com status "Comprando tecido" encontrado.');
    return;
  }

  // Agrupa por tecido → cor (o que o fornecedor precisa ver)
  // Usa chave normalizada para unificar variações de maiúsculas/espaços
  const grupos    = {}; // { chaveNorm: { label, cores: { cor: { metros, custo, modelos[] } } } }
  const gruposLabel = {}; // chaveNorm → nome para exibição (primeiro encontrado)
  // Cor digitada à mão nos pilotos ("Offwhite") tem que cair na mesma linha da cor do
  // cadastro ("Off White"): compara sem espaço/hífen/acento e mostra o nome do data.js (26/10/2026).
  const chaveCorFicha = c => chaveCor(c).replace(/[\s-]/g, '');
  const corOficial = {};
  Object.values(MODELOS).forEach(d => (d.cores || []).forEach(c => {
    const k = chaveCorFicha(c);
    if (k && !corOficial[k]) corOficial[k] = c;
  }));
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue;
    const saved = loadLocal('vc:' + key) || {};
    if (saved.status !== 'Comprando tecido' && saved.status2 !== 'Comprando tecido' && saved.status3 !== 'Comprando tecido') continue;
    const consumo = saved.consumo || def.consumo;
    const preco   = saved.preco   || def.preco || 0;
    const tecido  = (saved.tecido || def.tecido || 'Não especificado').trim();
    const cores   = coresDoModelo(def, saved);
    const chave = normalizarTecido(tecido);
    if (!grupos[chave])      grupos[chave]      = {};
    if (!gruposLabel[chave]) gruposLabel[chave] = labelTecido(tecido);
    const tuG = !!def.tamanhoUnico;
    cores.forEach(cor => {
      let pecas = 0;
      // Leva 1 (com fallback Pedidos − Estoque)
      if (saved.status === 'Comprando tecido') {
        const pv = saved.prod && saved.prod[cor];
        if (pv) {
          pecas += pv.reduce((a,b) => a+b, 0);
        } else {
          const ab = def.aberto[cor] || [0,0,0,0,0];
          const ev = saved.est && saved.est[cor] || [0,0,0,0,0];
          const p2 = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [];
          pecas += calcFaltaLeva(ab, ev, p2, tuG);
        }
      }
      // 2ª leva (só o digitado)
      if (saved.status2 === 'Comprando tecido') {
        const pv2 = saved.prod2 && saved.prod2[cor];
        if (pv2) pecas += pv2.reduce((a,b) => a+b, 0);
      }
      // 3ª leva (só o digitado, 07/12/2026)
      if (saved.status3 === 'Comprando tecido') {
        const pv3 = saved.prod3 && saved.prod3[cor];
        if (pv3) pecas += pv3.reduce((a,b) => a+b, 0);
      }
      if (pecas === 0) return;
      const metros = pecas * consumo;
      const custo  = metros * preco;
      // Nome da cor como a loja de tecido conhece (data.js `corFornecedor`): "Mescla" do Boho é
      // o mescla CINZA (o claro), e a Costa Rica sempre perguntava se era o grafite (29/09/2026).
      const corBruta = (def.corFornecedor && def.corFornecedor[cor]) || cor;
      const corF = corOficial[chaveCorFicha(corBruta)] || corBruta;
      if (!grupos[chave][corF]) grupos[chave][corF] = { metros: 0, custo: 0, modelos: [] };
      grupos[chave][corF].metros  += metros;
      grupos[chave][corF].custo   += custo;
      grupos[chave][corF].modelos.push(def.nome);
    });
  }

  const totalGeral       = modelos.reduce((s,m) => s + m.custo, 0);
  const totalMetrosGeral = modelos.reduce((s,m) => s + m.metros, 0);

  // Ribana canelada de algodão fina para as camisetas: decisão da Bárbara em 05/10/2026,
  // sempre que a compra tem camiseta de algodão o fornecedor já recebe o aviso, nas mesmas cores.
  const corFornecedorAlgodao = grupos['algodão'] || {};
  const coresRibanaCamiseta = Object.entries(corFornecedorAlgodao)
    .filter(([, c]) => c.modelos.some(m => m.startsWith('Camiseta')))
    .map(([cor]) => cor);
  const obsFornecedor = coresRibanaCamiseta.length
    ? `Ribana canelada de algodão fina para as camisetas: ${coresRibanaCamiseta.join(', ')}.`
    : '';

  // Gera seções por tecido → cor (com linhas editáveis)
  const secoesData = Object.entries(grupos).map(([chave, coresObj]) => {
    const tecido    = gruposLabel[chave] || chave;
    const coresList = Object.entries(coresObj);
    return { chave, tecido, coresList };
  });

  // Serializa dados para o HTML (para recálculo JS interno)
  const gruposJSON = JSON.stringify(
    secoesData.map(s => ({
      tecido: s.tecido,
      cores: s.coresList.map(([cor, c]) => ({
        cor,
        // loja corta em meio metro: pedir 2,27 vira 2,50 (pedido dela, 05/10/2026)
        metros: Math.ceil(c.metros * 2 - 1e-9) / 2,
        precoM: c.metros > 0 ? c.custo / c.metros : 0,
        modelos: c.modelos
      }))
    }))
  );

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Ficha de Compra — ${hoje}</title>
<style>
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:Arial,sans-serif; color:#111; background:#fff; font-size:13px; }
  .header { background:#111; color:#fff; padding:20px 32px 16px; display:flex; justify-content:space-between; align-items:flex-end; }
  .brand  { font-size:8px; font-weight:700; letter-spacing:0.18em; color:#C4A882; margin-bottom:6px; text-transform:uppercase; }
  .titulo { font-size:28px; font-weight:900; letter-spacing:0.06em; line-height:1; }
  .header-meta { text-align:right; font-size:11px; color:#aaa; line-height:2; }
  .header-meta strong { color:#C4A882; }
  .resumo { background:#F5F0E8; border-bottom:2px solid #C4A882; padding:14px 32px; display:flex; gap:40px; flex-wrap:wrap; align-items:flex-end; }
  .rl { font-size:8px; font-weight:800; letter-spacing:0.1em; color:#9a8870; text-transform:uppercase; margin-bottom:2px; }
  .rv { font-size:13px; font-weight:700; color:#111; }
  .body { padding:24px 32px; }
  .footer { background:#111; color:#666; font-size:8px; padding:8px 32px; display:flex; justify-content:space-between; letter-spacing:0.06em; }
  .footer span { color:#C4A882; font-weight:700; }
  .obs-label { font-size:8px; font-weight:800; letter-spacing:0.12em; text-transform:uppercase; color:#C4A882; margin:24px 0 6px; }
  .obs-box { border:1px solid #e0d8cc; border-radius:4px; padding:14px 16px; background:#faf8f5; min-height:60px; margin-bottom:24px; }
  .m-inp { width:80px; text-align:center; font-size:15px; font-weight:900; border:1.5px solid #C4A882; border-radius:4px; padding:3px 6px; background:#fffdf9; color:#111; outline:none; }
  .m-inp:focus { border-color:#9A7A56; background:#fff8ee; }
  .btn-rem { background:none; border:none; color:#ccc; font-size:16px; cursor:pointer; padding:0 4px; line-height:1; }
  .btn-rem:hover { color:#dc2626; }
  .toolbar { position:sticky; top:0; z-index:99; background:#1a1a1a; padding:10px 32px; display:flex; align-items:center; justify-content:space-between; gap:16px; }
  .toolbar-hint { font-size:11px; color:#aaa; }
  .btn-print { background:#C4A882; color:#111; font-weight:800; font-size:13px; border:none; border-radius:4px; padding:8px 22px; cursor:pointer; letter-spacing:0.04em; }
  .btn-print:hover { background:#d4b892; }
  @media print {
    .toolbar, .btn-rem, .no-print { display:none !important; }
    .m-inp { border:none; background:transparent; width:auto; font-size:16px; padding:0; pointer-events:none; }
    @page { margin:0; size:A4 portrait; }
    body { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  }
</style>
</head>
<body>

<div class="toolbar no-print">
  <span class="toolbar-hint">Ajuste metros ou remova cores antes de imprimir</span>
  <button class="btn-print" onclick="window.print()">Imprimir Ficha</button>
</div>

<div class="header">
  <div>
    <div class="brand">Vista Conecte &nbsp;•&nbsp; Gestão de Confecção</div>
    <div class="titulo">FICHA DE COMPRA</div>
  </div>
  <div class="header-meta">
    <div>Data <strong>${hoje}</strong></div>
    <div>Tecidos <strong>${Object.keys(grupos).length} tipos</strong></div>
    <div>Modelos <strong>${modelos.length} modelos</strong></div>
  </div>
</div>

<div class="resumo">
  <div><div class="rl">Tipos de Tecido</div><div class="rv">${Object.values(gruposLabel).join(' · ')}</div></div>
</div>

<div class="body" id="body-ficha"></div>

<div class="footer">
  <div>VISTA CONECTE &nbsp;•&nbsp; FICHA DE COMPRA CONSOLIDADA</div>
  <div>Gerado em <span>${hoje}</span></div>
</div>

<script>
const GRUPOS = ${gruposJSON};

function fmt(n) {
  return n.toLocaleString('pt-BR', { minimumFractionDigits:2, maximumFractionDigits:2 });
}

function removerLinha(btn) {
  const tr = btn.closest('tr');
  tr.remove();
  recalc();
}

function recalc() {
  let totalGeral = 0;
  document.querySelectorAll('.secao-ficha').forEach(sec => {
    let subM = 0, subC = 0;
    sec.querySelectorAll('tbody tr').forEach(tr => {
      const inp = tr.querySelector('.m-inp');
      const pm  = parseFloat(tr.dataset.precom || 0);
      const m   = parseFloat(inp.value) || 0;
      subM += m;
      subC += m * pm;
    });
    const footTd = sec.querySelectorAll('tfoot td');
    if (footTd[1]) footTd[1].textContent = subM.toFixed(2) + 'm';
    if (footTd[2]) footTd[2].textContent = 'R$ ' + fmt(subC);
    totalGeral += subC;
    const hdr = sec.querySelector('.sec-total');
    if (hdr) hdr.textContent = subM.toFixed(2) + 'm total';
  });
  const totEl = document.getElementById('total-geral-val');
  if (totEl) totEl.textContent = 'R$ ' + fmt(totalGeral);
}

function renderFicha() {
  const body = document.getElementById('body-ficha');
  let html = '';
  GRUPOS.forEach((g, gi) => {
    const subM = g.cores.reduce((s,c) => s + c.metros, 0);
    const subC = g.cores.reduce((s,c) => s + c.metros * c.precoM, 0);
    const linhas = g.cores.map((c, idx) => \`
      <tr style="background:\${idx%2===1?'#faf8f5':'#fff'}" data-precom="\${c.precoM.toFixed(4)}">
        <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;font-weight:700;font-size:14px">\${c.cor}</td>
        <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;text-align:center">
          <input class="m-inp" type="number" min="0" step="0.5" value="\${c.metros.toFixed(2)}" oninput="recalc()">
        </td>
        <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;text-align:right;font-size:10px;color:#aaa">R$ \${fmt(c.metros * c.precoM)}</td>
        <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;font-size:10px;color:#bbb">\${c.modelos.join(', ')}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #f0ece6" class="no-print">
          <button class="btn-rem" onclick="removerLinha(this)" title="Remover cor">×</button>
        </td>
      </tr>\`).join('');
    html += \`
      <div class="secao-ficha" style="margin-bottom:32px">
        <div style="border-bottom:2px solid #C4A882;padding-bottom:6px;margin-bottom:0;display:flex;justify-content:space-between;align-items:flex-end">
          <span style="font-size:22px;font-weight:900;letter-spacing:0.02em;color:#111">\${g.tecido}</span>
          <span class="sec-total" style="font-size:12px;font-weight:700;color:#9A7A56">\${subM.toFixed(2)}m total</span>
        </div>
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="background:#F5F0E8">
              <th style="padding:7px 16px;text-align:left;font-size:10px;letter-spacing:0.06em;color:#9a8870;font-weight:800;text-transform:uppercase">Cor</th>
              <th style="padding:7px 16px;text-align:center;font-size:10px;letter-spacing:0.06em;color:#9a8870;font-weight:800;text-transform:uppercase">Metros</th>
              <th style="padding:7px 16px;text-align:right;font-size:10px;letter-spacing:0.06em;color:#9a8870;font-weight:800;text-transform:uppercase">Total (R$)</th>
              <th style="padding:7px 16px;font-size:10px;letter-spacing:0.06em;color:#9a8870;font-weight:800;text-transform:uppercase">Modelos</th>
              <th class="no-print"></th>
            </tr>
          </thead>
          <tbody>\${linhas}</tbody>
          <tfoot>
            <tr style="background:#F5F0E8;border-top:1.5px solid #C4A882">
              <td style="padding:10px 16px;font-weight:800;font-size:12px">Total \${g.tecido}</td>
              <td style="padding:10px 16px;text-align:center;font-weight:900;font-size:15px;color:#9A7A56">\${subM.toFixed(2)}m</td>
              <td style="padding:10px 16px;text-align:right;font-weight:900;font-size:14px;color:#9A7A56">R$ \${fmt(subC)}</td>
              <td></td><td class="no-print"></td>
            </tr>
          </tfoot>
        </table>
      </div>\`;
  });

  html += \`
    <div class="obs-label">Observações ao fornecedor</div>
    <div class="obs-box" contenteditable="true" style="outline:none">${obsFornecedor}</div>
    <div style="display:flex;justify-content:flex-end;align-items:center;gap:16px;padding:12px 0;border-top:1.5px solid #C4A882;margin-top:8px">
      <span style="font-size:9px;font-weight:800;letter-spacing:0.1em;color:#9a8870;text-transform:uppercase">Valor Estimado Total</span>
      <span id="total-geral-val" style="font-size:16px;font-weight:900;color:#9A7A56">R$ \${fmt(GRUPOS.reduce((s,g) => s + g.cores.reduce((ss,c) => ss + c.metros*c.precoM, 0), 0))}</span>
    </div>\`;

  body.innerHTML = html;
}

renderFicha();
<\/script>
</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

function gerarFichaProducaoGeral() {
  const hoje = new Date().toLocaleDateString('pt-BR');

  // Mesma lógica do card "EM PRODUÇÃO" do dashboard (cada leva com o próprio status)
  const prodList = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue;
    const saved = loadLocal('vc:' + key) || {};
    const cores = coresDoModelo(def, saved);
    [{ prod: saved.prod, status: saved.status, sufixo: '' },
     { prod: saved.prod2, status: saved.status2, sufixo: ' — 2ª leva' },
     { prod: saved.prod3, status: saved.status3, sufixo: ' — 3ª leva' }].forEach(l => {
      if (!['Comprando tecido', 'Em corte', 'Em costura'].includes(l.status)) return;
      let total = 0;
      cores.forEach(cor => {
        const pv = l.prod && l.prod[cor];
        if (pv) total += pv.reduce((a,b) => (a||0)+(b||0), 0);
      });
      if (total > 0) prodList.push({ nome: def.nome + l.sufixo, status: l.status, total });
    });
  }

  if (prodList.length === 0) {
    alert('Nenhum modelo em produção no momento.');
    return;
  }

  prodList.sort((a,b) => b.total - a.total);
  const totalGeral = prodList.reduce((s,p) => s + p.total, 0);

  const linhas = prodList.map((p, idx) => `
    <tr style="background:${idx % 2 === 1 ? '#faf8f5' : '#fff'}">
      <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;font-weight:700;font-size:14px">${p.nome}</td>
      <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;text-align:center;font-size:12px;color:#0891b2;font-weight:600">${p.status}</td>
      <td style="padding:10px 16px;border-bottom:1px solid #f0ece6;text-align:center;font-weight:800;font-size:14px">${p.total}</td>
    </tr>`).join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Ficha de Produção — ${hoje}</title>
<style>
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:Arial,sans-serif; color:#111; background:#fff; font-size:13px; }
  .header { background:#111; color:#fff; padding:20px 32px 16px; display:flex; justify-content:space-between; align-items:flex-end; }
  .brand  { font-size:8px; font-weight:700; letter-spacing:0.18em; color:#C4A882; margin-bottom:6px; text-transform:uppercase; }
  .titulo { font-size:28px; font-weight:900; letter-spacing:0.06em; line-height:1; }
  .header-meta { text-align:right; font-size:11px; color:#aaa; line-height:2; }
  .header-meta strong { color:#C4A882; }
  .resumo { background:#F5F0E8; border-bottom:2px solid #C4A882; padding:14px 32px; display:flex; gap:40px; flex-wrap:wrap; align-items:flex-end; }
  .rl { font-size:8px; font-weight:800; letter-spacing:0.1em; color:#9a8870; text-transform:uppercase; margin-bottom:2px; }
  .rv { font-size:13px; font-weight:700; color:#111; }
  .rv-destaque { font-size:26px; font-weight:900; color:#111; letter-spacing:-0.01em; line-height:1; }
  .body { padding:24px 32px; }
  table { width:100%; border-collapse:collapse; }
  thead tr { background:#F5F0E8; }
  thead th { padding:8px 16px; text-align:left; font-size:10px; letter-spacing:0.06em; color:#9a8870; font-weight:800; text-transform:uppercase; }
  thead th:not(:first-child) { text-align:center; }
  tfoot tr { background:#111; }
  tfoot td { padding:10px 16px; color:#fff; font-weight:800; }
  tfoot td:not(:first-child) { text-align:center; color:#C4A882; }
  .footer { background:#111; color:#666; font-size:8px; padding:8px 32px; display:flex; justify-content:space-between; letter-spacing:0.06em; }
  .footer span { color:#C4A882; font-weight:700; }
  .toolbar { position:sticky; top:0; z-index:99; background:#1a1a1a; padding:10px 32px; display:flex; align-items:center; justify-content:flex-end; }
  .btn-print { background:#C4A882; color:#111; font-weight:800; font-size:13px; border:none; border-radius:4px; padding:8px 22px; cursor:pointer; letter-spacing:0.04em; }
  .btn-print:hover { background:#d4b892; }
  @media print {
    .toolbar { display:none !important; }
    @page { margin:0; size:A4 portrait; }
    body { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  }
</style>
</head>
<body>

<div class="toolbar no-print">
  <button class="btn-print" onclick="window.print()">Imprimir Ficha</button>
</div>

<div class="header">
  <div>
    <div class="brand">Vista Conecte &nbsp;•&nbsp; Gestão de Confecção</div>
    <div class="titulo">FICHA DE PRODUÇÃO</div>
  </div>
  <div class="header-meta">
    <div>Data <strong>${hoje}</strong></div>
    <div>Modelos <strong>${prodList.length}</strong></div>
  </div>
</div>

<div class="resumo">
  <div><div class="rl">Total em Produção</div><div class="rv-destaque">${totalGeral} peças</div></div>
</div>

<div class="body">
  <table>
    <thead><tr>
      <th>Modelo</th>
      <th>Status</th>
      <th>Peças</th>
    </tr></thead>
    <tbody>${linhas}</tbody>
    <tfoot><tr>
      <td>Total</td>
      <td></td>
      <td>${totalGeral}</td>
    </tr></tfoot>
  </table>
</div>

<div class="footer">
  <div>VISTA CONECTE &nbsp;•&nbsp; FICHA DE PRODUÇÃO</div>
  <div>Gerado em <span>${hoje}</span></div>
</div>

</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

function gerarFichaConfeccao() {
  const hoje = new Date().toLocaleDateString('pt-BR');

  // Coleta modelos com alguma leva em "Comprando tecido"
  // (leva 1 com fallback Pedidos − Estoque; 2ª leva só o digitado, somadas por cor)
  const lista = [];
  for (const [key, def] of Object.entries(MODELOS)) {
    if (CONJUNTO_PECAS[key]) continue;
    const saved = loadLocal('vc:' + key) || {};
    if (saved.status !== 'Comprando tecido' && saved.status2 !== 'Comprando tecido' && saved.status3 !== 'Comprando tecido') continue;
    const tu    = !!def.tamanhoUnico;
    const cores = coresDoModelo(def, saved);
    const linhas = [];
    let totalModelo = 0;
    cores.forEach(cor => {
      let vals = [0, 0, 0, 0, 0];
      if (saved.status === 'Comprando tecido') {
        const pv = saved.prod && saved.prod[cor];
        if (pv) {
          vals = vals.map((v,i) => v + (pv[i] || 0));
        } else {
          // Fallback da leva 1: Pedidos − Estoque − 2ª leva (tamanhoUnico soma tudo na posição 0)
          const ab   = def.aberto[cor] || [0,0,0,0,0];
          const ev   = saved.est && saved.est[cor] || [0,0,0,0,0];
          const p2   = prodTotalCor({ prod2: saved.prod2, prod3: saved.prod3 }, cor) || [];
          const nec  = necessidadeLeva(ab, ev, p2, tu, vals.length);
          vals = vals.map((v,i) => v + (nec[i] || 0));
        }
      }
      if (saved.status2 === 'Comprando tecido') {
        const pv2 = saved.prod2 && saved.prod2[cor];
        if (pv2) vals = vals.map((v,i) => v + (pv2[i] || 0));
      }
      if (saved.status3 === 'Comprando tecido') {
        const pv3 = saved.prod3 && saved.prod3[cor];
        if (pv3) vals = vals.map((v,i) => v + (pv3[i] || 0));
      }
      const tot = vals.reduce((a,b) => a+b, 0);
      if (tot === 0) return;
      totalModelo += tot;
      linhas.push({ cor, vals, tot });
    });
    if (totalModelo === 0) continue;
    // Totais por tamanho
    const totSizes = [0,0,0,0,0];
    linhas.forEach(l => l.vals.forEach((v,i) => totSizes[i] += v));
    lista.push({ nome: def.nome, tu, linhas, totalModelo, totSizes });
  }

  if (lista.length === 0) {
    alert('Nenhum modelo com status "Comprando tecido" encontrado.');
    return;
  }

  const totalGeral = lista.reduce((s,m) => s + m.totalModelo, 0);

  const secoes = lista.map(m => {
    const corRows = m.linhas.map((l, idx) => `
      <tr style="background:${idx%2===1?'#fafafa':'#fff'}">
        <td style="padding:9px 14px;border-bottom:1px solid #eee;font-weight:600;font-size:13px">${l.cor}</td>
        ${m.tu
          ? `<td colspan="5" style="padding:9px 14px;border-bottom:1px solid #eee;text-align:center;font-size:13px;color:#555">Tamanho único</td>`
          : l.vals.map(v => `<td style="padding:9px 14px;border-bottom:1px solid #eee;text-align:center;font-size:14px;font-weight:${v>0?'700':'400'};color:${v>0?'#111':'#ccc'}">${v>0?v:'—'}</td>`).join('')
        }
        <td style="padding:9px 14px;border-bottom:1px solid #eee;text-align:center;font-weight:900;font-size:15px;color:#7C3AED">${l.tot}</td>
      </tr>`).join('');

    const footRow = m.tu
      ? `<td colspan="5" style="padding:9px 14px;text-align:center">—</td>`
      : m.totSizes.map(v => `<td style="padding:9px 14px;text-align:center;font-weight:700;font-size:13px">${v>0?v:'—'}</td>`).join('');

    return `
      <div style="margin-bottom:28px;page-break-inside:avoid">
        <div style="background:#7C3AED;color:#fff;padding:10px 16px;border-radius:4px 4px 0 0;display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:16px;font-weight:800;letter-spacing:0.03em">${m.nome}</span>
          <span style="font-size:13px;font-weight:700;opacity:0.9">${m.totalModelo} peças</span>
        </div>
        <table style="width:100%;border-collapse:collapse;border:1px solid #e5e0f5;border-top:none">
          <thead>
            <tr style="background:#f3f0fb">
              <th style="padding:7px 14px;text-align:left;font-size:10px;letter-spacing:0.06em;color:#7C3AED;font-weight:800;text-transform:uppercase">Cor</th>
              ${m.tu
                ? `<th colspan="5" style="padding:7px 14px;text-align:center;font-size:10px;letter-spacing:0.06em;color:#7C3AED;font-weight:800;text-transform:uppercase">Tamanho</th>`
                : ['PP','P','M','G','GG'].map(s => `<th style="padding:7px 14px;text-align:center;font-size:10px;letter-spacing:0.06em;color:#7C3AED;font-weight:800;text-transform:uppercase">${s}</th>`).join('')
              }
              <th style="padding:7px 14px;text-align:center;font-size:10px;letter-spacing:0.06em;color:#7C3AED;font-weight:800;text-transform:uppercase">Total</th>
            </tr>
          </thead>
          <tbody>${corRows}</tbody>
          <tfoot>
            <tr style="background:#f3f0fb;border-top:2px solid #7C3AED">
              <td style="padding:9px 14px;font-weight:800;font-size:12px">Total</td>
              ${footRow}
              <td style="padding:9px 14px;text-align:center;font-weight:900;font-size:16px;color:#7C3AED">${m.totalModelo}</td>
            </tr>
          </tfoot>
        </table>
      </div>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Ficha de Confecção — ${hoje}</title>
<style>
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:Arial,sans-serif; color:#111; background:#fff; font-size:13px; }
  .header { background:#111; color:#fff; padding:20px 32px 16px; display:flex; justify-content:space-between; align-items:flex-end; }
  .brand  { font-size:8px; font-weight:700; letter-spacing:0.18em; color:#A78BFA; margin-bottom:6px; text-transform:uppercase; }
  .titulo { font-size:28px; font-weight:900; letter-spacing:0.06em; line-height:1; }
  .header-meta { text-align:right; font-size:11px; color:#aaa; line-height:2; }
  .header-meta strong { color:#A78BFA; }
  .resumo { background:#f3f0fb; border-bottom:2px solid #7C3AED; padding:12px 32px; display:flex; gap:40px; align-items:center; }
  .rl { font-size:8px; font-weight:800; letter-spacing:0.1em; color:#7C3AED; text-transform:uppercase; margin-bottom:2px; }
  .rv { font-size:13px; font-weight:700; color:#111; }
  .rv-big { font-size:22px; font-weight:900; color:#7C3AED; }
  .body { padding:24px 32px; }
  .footer { background:#111; color:#666; font-size:8px; padding:8px 32px; display:flex; justify-content:space-between; letter-spacing:0.06em; }
  .footer span { color:#A78BFA; font-weight:700; }
  @media print { @page { margin:0; size:A4 portrait; } body { -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
</style>
</head>
<body>

<div class="header">
  <div>
    <div class="brand">Vista Conecte &nbsp;•&nbsp; Gestão de Confecção</div>
    <div class="titulo">FICHA DE CONFECÇÃO</div>
  </div>
  <div class="header-meta">
    <div>Data <strong>${hoje}</strong></div>
    <div>Modelos <strong>${lista.length}</strong></div>
    <div>Total <strong>${totalGeral} peças</strong></div>
  </div>
</div>

<div class="resumo">
  <div><div class="rl">Modelos</div><div class="rv">${lista.map(m=>m.nome).join(' · ')}</div></div>
  <div style="margin-left:auto"><div class="rl">Total de Peças</div><div class="rv-big">${totalGeral}</div></div>
</div>

<div class="body">
  ${secoes}
</div>

<div class="footer">
  <div>VISTA CONECTE &nbsp;•&nbsp; FICHA DE CONFECÇÃO</div>
  <div>Gerado em <span>${hoje}</span></div>
</div>

<script>window.onload = () => window.print();<\/script>
</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

function gerarFichaCompra() {
  const def     = MODELOS[modeloAtual];
  const saved   = loadLocal('vc:' + modeloAtual) || {};
  const nome    = saved.nome    || def.nome;
  const tecido  = saved.tecido  || def.tecido;
  const consumo = saved.consumo || def.consumo;
  const preco   = parseFloat(document.getElementById('preco-m').value) || 0;
  const hoje    = new Date().toLocaleDateString('pt-BR');

  // Coleta dados de produção (mesma lógica de atualizarTecido).
  // Com 2ª leva ativa: entram só as levas com status "Comprando tecido"
  // (se nenhuma tiver, entram as duas). Sem 2ª leva: comportamento original.
  // A 3ª leva (07/12/2026) segue a mesma regra da 2ª.
  const statusL1 = document.getElementById('prod-status')?.value || '';
  const statusL2 = document.getElementById('prod2-status')?.value || '';
  const statusL3 = document.getElementById('prod3-status')?.value || '';
  const leva2Ativa = document.querySelectorAll('#prod2-tbody tr').length > 0;
  const leva3Ativa = document.querySelectorAll('#prod3-tbody tr').length > 0;
  let incluiL1 = true, incluiL2 = leva2Ativa, incluiL3 = leva3Ativa;
  if ((leva2Ativa || leva3Ativa) && [statusL1, statusL2, statusL3].includes('Comprando tecido')) {
    incluiL1 = statusL1 === 'Comprando tecido';
    incluiL2 = leva2Ativa && statusL2 === 'Comprando tecido';
    incluiL3 = leva3Ativa && statusL3 === 'Comprando tecido';
  }
  const porCorFC = {};
  const lerFC = sel => {
    document.querySelectorAll(sel + ' tr').forEach(row => {
      const cor   = row.dataset.cor;
      const vals  = Array.from(row.querySelectorAll('input')).map(i => parseInt(i.value) || 0);
      const pecas = vals.reduce((a, b) => a + b, 0);
      if (pecas > 0) porCorFC[cor] = (porCorFC[cor] || 0) + pecas;
    });
  };
  if (incluiL1) lerFC('#prod-tbody');
  if (incluiL2) lerFC('#prod2-tbody');
  if (incluiL3) lerFC('#prod3-tbody');
  const dados = Object.entries(porCorFC).map(([cor, pecas]) => ({ cor, pecas, metros: pecas * consumo, custo: pecas * consumo * preco }));

  if (dados.length === 0) {
    alert('Nenhuma peça em produção para gerar a ficha de compra.');
    return;
  }

  const totalPecas  = dados.reduce((a, d) => a + d.pecas,  0);
  const totalMetros = dados.reduce((a, d) => a + d.metros, 0);
  const totalCusto  = dados.reduce((a, d) => a + d.custo,  0);

  const linhas = dados.map((d, idx) => `
    <tr style="background:${idx % 2 === 1 ? '#faf8f5' : '#fff'}">
      <td style="padding:10px 14px;border:1px solid #e5e7eb;font-weight:600">${d.cor}</td>
      <td style="padding:10px 14px;border:1px solid #e5e7eb;text-align:center;font-weight:700">${d.metros.toFixed(2)}m</td>
      <td style="padding:10px 14px;border:1px solid #e5e7eb;text-align:right;font-size:10px;color:#aaa">R$ ${fmt(preco)}</td>
      <td style="padding:10px 14px;border:1px solid #e5e7eb;text-align:right;font-size:10px;color:#bbb">R$ ${fmt(d.custo)}</td>
    </tr>`).join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Ficha de Compra — ${nome}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, sans-serif; color: #111; background: #fff; font-size: 13px; }

  .header { background: #111; color: #fff; padding: 20px 32px 16px; display: flex; justify-content: space-between; align-items: flex-end; }
  .brand  { font-size: 8px; font-weight: 700; letter-spacing: 0.18em; color: #C4A882; margin-bottom: 6px; text-transform: uppercase; }
  .titulo { font-size: 28px; font-weight: 900; letter-spacing: 0.06em; line-height: 1; }
  .header-meta { text-align: right; font-size: 11px; color: #aaa; line-height: 2; }
  .header-meta strong { color: #C4A882; }

  .strip { background: #F5F0E8; border-bottom: 2px solid #C4A882; padding: 14px 32px; display: flex; gap: 40px; flex-wrap: wrap; align-items: flex-end; }
  .strip-item { display: flex; flex-direction: column; gap: 3px; }
  .strip-label { font-size: 8px; font-weight: 800; letter-spacing: 0.1em; color: #9a8870; text-transform: uppercase; }
  .strip-val   { font-size: 13px; font-weight: 700; color: #111; }
  .strip-item-destaque .strip-label { font-size: 9px; color: #7a6040; }
  .strip-item-destaque .strip-val   { font-size: 26px; font-weight: 900; color: #111; letter-spacing: -0.01em; line-height: 1; }

  .body { padding: 24px 32px; }

  .section-title { font-size: 9px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: #C4A882; margin-bottom: 10px; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
  thead tr { background: #111; }
  thead th { color: #fff; padding: 10px 14px; font-size: 11px; font-weight: 700; letter-spacing: 0.05em; text-align: center; border: 1px solid #333; }
  thead th:first-child { text-align: left; }

  .total-row td { background: #111 !important; color: #fff; font-weight: 800; padding: 10px 14px; border: 1px solid #333; text-align: center; }
  .total-row td:first-child { text-align: left; }
  .total-row .gold { color: #C4A882; }

  .obs-box { border: 1px solid #e0d8cc; border-radius: 4px; padding: 14px 16px; background: #faf8f5; min-height: 80px; margin-bottom: 24px; }
  .obs-label { font-size: 8px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: #C4A882; margin-bottom: 6px; }

  .footer { background: #111; color: #666; font-size: 8px; padding: 8px 32px; display: flex; justify-content: space-between; letter-spacing: 0.06em; margin-top: auto; }
  .footer span { color: #C4A882; font-weight: 700; }

  .assinatura { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
  .ass-campo { border-top: 1.5px solid #111; padding-top: 6px; font-size: 10px; color: #666; text-align: center; padding-bottom: 32px; }

  @media print { @page { margin: 0; size: A4 portrait; } body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>

<div class="header">
  <div>
    <div class="brand">Vista Conecte &nbsp;•&nbsp; Gestão de Confecção</div>
    <div class="titulo">FICHA DE COMPRA</div>
  </div>
  <div class="header-meta">
    <div>Data <strong>${hoje}</strong></div>
    <div>Modelo <strong>${nome}</strong></div>
    <div>Tecido <strong>${tecido}</strong></div>
  </div>
</div>

<div class="strip">
  <div class="strip-item strip-item-destaque"><div class="strip-label">Tecido</div><div class="strip-val">${tecido}</div></div>
  <div class="strip-item"><div class="strip-label">Modelo</div><div class="strip-val">${nome}</div></div>
  <div class="strip-item"><div class="strip-label">Consumo / Peça</div><div class="strip-val">${consumo}m</div></div>
  <div class="strip-item"><div class="strip-label">Total de Peças</div><div class="strip-val">${totalPecas} pcs</div></div>
  <div class="strip-item"><div class="strip-label">Total de Metros</div><div class="strip-val">${totalMetros.toFixed(2)}m</div></div>
  <div class="strip-item"><div class="strip-label">Valor Total</div><div class="strip-val" style="color:#9A7A56">R$ ${fmt(totalCusto)}</div></div>
</div>

<div class="body">

  <div class="section-title">Metragem necessária por cor</div>
  <table>
    <thead>
      <tr>
        <th style="text-align:left;width:30%">Cor</th>
        <th>Metros Necessários</th>
        <th>Valor / Metro</th>
        <th>Total (R$)</th>
      </tr>
    </thead>
    <tbody>${linhas}</tbody>
    <tfoot>
      <tr class="total-row">
        <td>TOTAL GERAL</td>
        <td class="gold">${totalMetros.toFixed(2)}m</td>
        <td style="color:#C4A882;font-style:italic;font-weight:700;font-size:13px;letter-spacing:0.03em">Valor variável</td>
        <td class="gold">R$ ${fmt(totalCusto)}</td>
      </tr>
    </tfoot>
  </table>

  <div class="obs-label">Observações / Instruções ao fornecedor</div>
  <div class="obs-box"></div>

  <div class="assinatura">
    <div class="ass-campo">Fornecedor</div>
    <div class="ass-campo">Vista Conecte — Responsável</div>
  </div>

</div>

<div class="footer">
  <div>VISTA CONECTE &nbsp;•&nbsp; FICHA DE COMPRA DE TECIDO</div>
  <div>Gerado em <span>${hoje}</span></div>
</div>

<script>window.onload = () => window.print();<\/script>
</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
}

async function carregarPedidosShopify() {
  // Os perfis de oficina e a modelagem não têm acesso a /api/shopify-orders (as fichas saem
  // do que já veio do Supabase). Sem esta saída, o middleware devolveria 403 a cada minuto.
  if (ehPerfilDeUmaAba()) return;
  try {
    // Duas chamadas em vez de uma: pedidos em aberto e pedidos já enviados. Cada chamada
    // da função na Cloudflare tem 10 ms de CPU (plano gratuito), e ler as duas coisas numa
    // chamada só passou a estourar isso em 11/09/2026 (erro 1102, "servidor respondeu 503"
    // em mais da metade dos ciclos). A dos enviados falhar não derruba a tela: ela só
    // alimenta a baixa automática de estoque, que tem janela de 7 dias para se recuperar.
    const [res, resProc] = await Promise.all([
      fetch('/api/shopify-orders?parte=abertos'),
      fetch('/api/shopify-orders?parte=processados').catch(() => null),
    ]);
    // Antes isto era `if (!res.ok) return;` — calado. Com a sessão de 12h vencida (aba
    // deixada aberta no celular da noite para o dia) a chamada passava a dar 401 e os
    // pedidos CONGELAVAM na última leitura boa: o estoque continuava sincronizando pelo
    // Supabase (anon key, não precisa de sessão) e os pedidos ficavam de ontem. Resultado
    // relatado em 04/09/2026: "no celular as informações estão todas diferentes".
    if (res.status === 401 || res.status === 403) { sessaoExpirou(); return; }
    if (!res.ok) { pedidosDesatualizados('o servidor respondeu ' + res.status); return; }
    const resp = await res.json();
    const data = resp.pedidos || resp; // API retorna { pedidos:{...}, ignorados:[...] }
    // Guarda ignorados para diagnóstico
    window._shopifyIgnorados = resp.ignorados || [];
    // Cores que a API ADIVINHOU por regra fixa em vez de ler do pedido — alarme
    window._shopifyCoresAssumidas = resp.cores_assumidas || [];
    window._shopifyTotalPedidos = resp.total_pedidos || 0;
    // Guarda detalhe por pedido (número, cliente, data, itens) p/ card "Prontos para envio"
    window._shopifyDetalhados = resp.detalhados || [];
    // Pedidos que a Shopify já processou (envio criado) — fonte da baixa de estoque.
    // Lista vazia quando a chamada falhou: é o mesmo que o servidor já fazia quando a
    // busca dos enviados dava erro (a tela vive dos abertos, a baixa se recupera depois).
    let processados = [];
    if (resProc && resProc.ok) {
      try { processados = (await resProc.json()).processados || []; } catch (_) {}
    } else {
      console.warn('[pedidos] enviados não lidos neste ciclo:', resProc ? 'HTTP ' + resProc.status : 'sem conexão');
    }
    window._shopifyProcessados = processados;

    // Zera aberto de todos os modelos antes de preencher
    for (const key of Object.keys(MODELOS)) {
      for (const cor of Object.keys(MODELOS[key].aberto)) {
        MODELOS[key].aberto[cor] = Array(MODELOS[key].tamanhos?.length || 5).fill(0);
      }
    }

    // Pedido em tamanho que o modelo não tem (ex.: G1 num modelo de grade PP..GG) era
    // truncado aqui e sumia sem deixar rastro. Agora vira aviso na faixa.
    window._shopifyForaDaGrade = [];

    for (const [modelKey, coresDados] of Object.entries(data)) {
      if (!MODELOS[modelKey]) continue;
      const sz = MODELOS[modelKey].tamanhos?.length || 5;
      for (const [cor, qtds] of Object.entries(coresDados)) {
        // Casa a cor com a que o modelo já conhece ignorando caixa/acento ("CINZA" soma em "Cinza",
        // senão vira uma cor separada que não aparece na tela). Soma em vez de atribuir porque
        // o mesmo modelo pode receber a mesma cor grafada de dois jeitos.
        const c = corCanonica(MODELOS[modelKey], cor);
        const base = MODELOS[modelKey].aberto[c] || Array(sz).fill(0);
        // Tamanho além da grade do modelo (ex.: G1 num modelo PP..GG): a peça NÃO some —
        // entra no maior tamanho da grade, que é o GG. Regra definida pela Bárbara em
        // 29/07/2026 para o Carneirinho Cropped e vale para qualquer modelo sem G1.
        const extra = (qtds || []).slice(sz).reduce((a, b) => a + (b || 0), 0);
        MODELOS[modelKey].aberto[c] = Array(sz).fill(0).map((_, i) => (base[i] || 0) + (qtds[i] || 0));
        if (extra > 0) {
          MODELOS[modelKey].aberto[c][sz - 1] += extra;
          window._shopifyForaDaGrade.push({ modelo: modelKey, cor: c, qtd: extra, caiuEm: tamanhosDe(MODELOS[modelKey])[sz - 1] });
        }
      }
    }

    // Distribui pedidos de conjuntos para as peças individuais.
    // A cor de cada peça sai de pecasDoConjunto (cor combinada, cor fixa ou a própria cor).
    for (const conjuntoKey of Object.keys(CONJUNTO_PECAS)) {
      if (!MODELOS[conjuntoKey]) continue;
      for (const [cor, qtds] of Object.entries(MODELOS[conjuntoKey].aberto)) {
        const total = qtds.reduce((a, b) => (a || 0) + (b || 0), 0);
        if (total === 0) continue;
        for (const { key: pecaKey, cor: pecaCor } of pecasDoConjunto(conjuntoKey, cor)) {
          const pecaSz = MODELOS[pecaKey].tamanhos?.length || 5;
          if (!MODELOS[pecaKey].aberto[pecaCor]) {
            MODELOS[pecaKey].aberto[pecaCor] = Array(pecaSz).fill(0);
          }
          // Usa || 0 para proteger contra undefined em arrays esparsos
          MODELOS[pecaKey].aberto[pecaCor] = MODELOS[pecaKey].aberto[pecaCor].map((v, i) => (v || 0) + (qtds[i] || 0));
        }
      }
    }

    _pedidosLidosEm = Date.now();
    pedidosEmDia();
    verificarLeituraPedidos();
    // fila da equipe: assíncrona e fora do caminho da leitura, para nunca derrubar o "pedidos em dia"
    if (typeof filaVerificar === 'function') filaVerificar().catch(() => {});
  } catch (_) {
    // Rede caiu no meio (4G do celular) — mesma regra: número velho na tela tem de avisar.
    pedidosDesatualizados('sem conexão');
  }
}

// ─── PEDIDOS PARADOS / SESSÃO VENCIDA ────────────────────────────────────────
// Tudo que a tela mostra de pedido, produção a fazer e saldo vem de /api/shopify-orders.
// Quando essa leitura falha, a tela NÃO fica em branco: ela continua exibindo a última
// leitura que deu certo, que pode ser de horas atrás. Sem aviso, isso é indistinguível de
// dado atual — e foi o que fez o celular e o computador mostrarem números diferentes.
let _pedidosLidosEm = 0;      // horário da última leitura BOA
let _sessaoAvisada  = false;  // não empilha faixa a cada ciclo de 1 minuto

function pedidosDesatualizados(motivo) {
  const desde = _pedidosLidosEm
    ? 'Os números são da última leitura, às ' +
      new Date(_pedidosLidosEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '.'
    : 'Os pedidos ainda não foram lidos nenhuma vez neste aparelho.';
  const el = document.getElementById('faixa-pedidos');
  const html =
    '<i class="ti ti-cloud-off"></i> <b>Pedidos não atualizaram</b> (' + motivo + '). ' + desde +
    ' Pedidos em aberto, A Produzir e Saldo podem estar diferentes do computador.';
  if (el) { el.innerHTML = html; return; }
  const div = document.createElement('div');
  div.id = 'faixa-pedidos';
  div.style.cssText = 'position:sticky;top:0;z-index:900;background:#b45309;color:#fff;' +
    'padding:10px 14px;margin:0 0 12px;border-radius:8px;font-size:13px;font-weight:600';
  div.innerHTML = html;
  const alvo = document.querySelector('.content') || document.body;
  alvo.insertBefore(div, alvo.firstChild);
}

function pedidosEmDia() {
  document.getElementById('faixa-pedidos')?.remove();
}

// Sessão vencida é diferente de rede ruim: não adianta esperar, tem de digitar a senha de
// novo. A faixa é vermelha e fixa no topo, igual à de versão nova, e o botão recarrega —
// o boot chama /api/sessao, toma 401 e cai no cadeado.
function sessaoExpirou() {
  if (_sessaoAvisada) return;
  _sessaoAvisada = true;
  if (document.getElementById('faixa-sessao')) return;
  const el = document.createElement('div');
  el.id = 'faixa-sessao';
  el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#dc2626;color:#fff;' +
    'padding:12px 16px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;' +
    'font-size:14px;font-weight:600;box-shadow:0 2px 12px rgba(0,0,0,.3)';
  el.innerHTML =
    '<span><i class="ti ti-lock-exclamation"></i> Sua sessão venceu — os pedidos pararam de atualizar nesta tela. ' +
    'Os números aqui são antigos: entre de novo antes de mexer em produção ou estoque.</span>' +
    '<button id="btn-sessao-reload" style="background:#fff;color:#dc2626;border:0;border-radius:6px;' +
    'padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer">Entrar de novo</button>';
  document.body.appendChild(el);
  document.body.style.paddingTop = el.offsetHeight + 'px';
  document.getElementById('btn-sessao-reload').onclick = () => {
    // Salva o que estiver digitado antes de recarregar — mesma proteção da faixa de versão.
    try { if ((estEditado || prodEditado || cfgEditado) && modeloAtual !== '__dashboard__') salvarModelo(); } catch (_) {}
    location.reload();
  };
}

// A leitura de pedidos está confiável agora? Serve de trava para o que GRAVA produção.
function leituraDePedidosFresca() {
  if (ehPerfilDeUmaAba()) return true;             // esses perfis nem leem pedidos
  if (!_pedidosLidosEm) return false;
  if (document.getElementById('faixa-sessao')) return false;
  return (Date.now() - _pedidosLidosEm) < 5 * 60 * 1000; // o ciclo é de 1 min; 5 dá folga
}

// Trava antes de gravar produção: se a leitura dos pedidos DESTE modelo tem aviso
// (cor adivinhada, item ignorado, cor não cadastrada), pede confirmação em vez de
// gravar calado. Recalcular grava por cima do que a costura já tem — o dado errado
// aqui vira compra de tecido errada.
function confirmarLeituraConfiavel(key) {
  // Leitura parada é pior que leitura com aviso: grava produção em cima de pedidos de
  // horas atrás e o erro viaja para o computador pela nuvem.
  if (!leituraDePedidosFresca()) {
    return confirm(
      'ATENÇÃO — os pedidos não estão atualizando neste aparelho' +
      (_pedidosLidosEm
        ? ' (última leitura às ' + new Date(_pedidosLidosEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ')'
        : ' (nenhuma leitura ainda)') +
      '.\n\nRecalcular agora grava a produção em cima de números velhos, e isso vai para ' +
      'o computador também.\n\nO certo é recarregar a página (e entrar de novo, se pedir senha).' +
      '\n\nQuer recalcular mesmo assim?'
    );
  }
  const avisos = (window._avisosLeitura || []).filter(a => a.modelo === key);
  if (avisos.length === 0) return true;
  const txt = avisos.map(a => '• ' + a.texto.replace(/<[^>]+>/g, '')).join('\n');
  return confirm(
    'ATENÇÃO — a leitura dos pedidos deste modelo tem pendência:\n\n' + txt +
    '\n\nRecalcular agora vai gravar a produção em cima desses números, que podem estar ' +
    'na cor errada ou incompletos.\n\nQuer recalcular mesmo assim?'
  );
}

// ─── AUDITORIA DA LEITURA DE PEDIDOS ─────────────────────────────────────────
// Rede de segurança: um pedido só entra na produção se o sistema souber DE VERDADE
// o modelo e a cor. Quando ele adivinha (regra fixa), ignora um item ou joga o pedido
// numa cor que o modelo não tem, isso aparece aqui em vez de virar número silencioso.
// Motivo: em 07/2026 uma regra antiga apagou a cor real de todos os pedidos de
// Calça Peace/Conjunto Peace e a produção foi comprada em cima do dado errado.
// Avisos já conferidos pela dona ficam guardados na nuvem (id `avisos-conferidos`),
// então somem no PC e no celular. A assinatura inclui a COR — se a regra mudar a cor
// de novo, o aviso volta a aparecer para ser conferido outra vez.
const AVISOS_KEY = 'avisos-conferidos';
const avisoAssinatura = a => [a.tipo, a.modelo || '', a.texto.replace(/<[^>]+>/g, '')].join('|');

function avisosConferidos() {
  return (loadLocal('vc:' + AVISOS_KEY) || {}).conferidos || {};
}

function marcarAvisoConferido(assinatura) {
  const dados = loadLocal('vc:' + AVISOS_KEY) || { conferidos: {} };
  dados.conferidos = dados.conferidos || {};
  dados.conferidos[assinatura] = new Date().toISOString();
  dados.updated_at = new Date().toISOString();
  saveLocal('vc:' + AVISOS_KEY, dados);
  salvarNuvem(AVISOS_KEY, dados);
  verificarLeituraPedidos();
}

function auditarLeituraPedidos() {
  const avisos = [];

  (window._shopifyCoresAssumidas || []).forEach(c => {
    avisos.push({
      tipo: 'cor-assumida',
      texto: `${c.pedido}: "${c.item}"${c.variante ? ' (' + c.variante + ')' : ''} — cor <b>${c.corAssumida}</b> foi assumida por regra fixa, não veio do pedido`,
      modelo: c.modelo,
    });
  });

  (window._shopifyIgnorados || []).forEach(txt => {
    avisos.push({ tipo: 'ignorado', texto: `Item fora da produção — ${txt}`, modelo: null });
  });

  // Tamanho fora da grade NÃO vira aviso: por regra, cai no maior tamanho do modelo
  // (fica registrado em window._shopifyForaDaGrade para diagnóstico).

  // Pedido caiu numa cor que o modelo não tem cadastrada
  for (const [key, def] of Object.entries(MODELOS)) {
    const salvo = loadLocal('vc:' + key) || {};
    const cadastradas = new Set([...coresCatalogo(def, salvo), ...(salvo.cores || [])].map(chaveCor));
    Object.entries(def.aberto || {}).forEach(([cor, qt]) => {
      if (!(qt || []).some(v => v > 0)) return;
      if (!cadastradas.has(chaveCor(cor))) {
        const n = qt.reduce((a, b) => a + (b || 0), 0);
        avisos.push({ tipo: 'cor-nova', texto: `<b>${def.nome}</b>: ${n} peça(s) na cor "<b>${cor}</b>", que não está cadastrada no modelo`, modelo: key });
      }
    });
  }

  // Tira os que a dona já conferiu (ex.: cor assumida que ela confirmou estar certa)
  const conferidos = avisosConferidos();
  // Item fora da produção NÃO some com "conferido" (13/11/2026): o #9371 foi marcado como conferido em 20/10 e
  // ficou 25 dias sem ser feito. Só sai quando o produto for mapeado (a leitura passa a reconhecer).
  const pendentes = avisos.filter(a => a.tipo === 'ignorado' || !conferidos[avisoAssinatura(a)]);

  window._avisosLeitura = pendentes;
  window._avisosLeituraTodos = avisos;
  return pendentes;
}

// ── Fila da equipe (Bárbara, 13/11/2026) ──────────────────────────────────────
// "Alerta no WhatsApp a Marcelly não lê, precisa ser algo mais efetivo no sistema." Faixa fixa no topo de qualquer
// tela com as clientes que escreveram depois da última fala da equipe. Sem botão de ocultar: só sai quando alguém
// responde a cliente. Passou de 3 horas úteis, fica em vermelho e aparece no Aguardando Bárbara.
let _filaEm = 0, _fila = null, _filaAberta = false;
async function filaVerificar(forcar) {
  if (!forcar && Date.now() - _filaEm < 5 * 60e3) return;
  _filaEm = Date.now();
  try {
    const r = await fetch('/api/casos?fila=1');
    if (!r.ok) return;
    _fila = await r.json();
  } catch (_) { return; }
  filaRender();
  if (typeof csRenderTopo === 'function' && document.getElementById('cs-btn-apv')) csRenderTopo();
}
function filaHoras(n) { return n < 1 ? Math.max(1, Math.round(n * 60)) + ' min' : String(n).replace('.', ',') + ' h'; }
function filaRender() {
  const itens = (_fila && _fila.itens) || [];
  let el = document.getElementById('faixa-fila');
  if (!itens.length) { if (el) el.remove(); return; }
  const venc = itens.filter(i => i.vencido).length;
  // Vermelho claro e compacta (Bárbara, 13/11/2026: "precisa ficar com um vermelho claro no topo, com um botão de ver
  // mais pra não ficar gigante"): mostra 3, o resto abre no "Ver mais". Não tem ocultar: só some quando resolve.
  const VISIVEIS = 3;
  const mostrar = _filaAberta ? itens : itens.slice(0, VISIVEIS);
  const btn = 'background:#b91c1c;color:#fff;border:0;border-radius:5px;padding:3px 10px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0';
  const quem = i => `${csEsc(i.cliente)}${i.pedido ? ' #' + csEsc(String(i.pedido).replace('#', '')) : ''}`;
  // Peça da troca que voltou sem conferência (13/11/2026): mesma faixa, prazo de 1 dia útil, botão para a aba Trocas
  const linhas = mostrar.map(i => `
    <div style="display:flex;align-items:center;gap:10px;padding:4px 0;border-top:1px solid #fecaca">
      <div style="flex:1;min-width:0">${i.vencido ? '<b style="color:#b91c1c">●</b> ' : '○ '}${i.alerta ? `<span style="background:#b91c1c;color:#fff;border-radius:4px;padding:0 6px;font-size:10.5px;font-weight:700;margin-right:4px"><i class="ti ti-alert-triangle"></i> ${csEsc(i.alerta)}</span>` : ''}<b>${quem(i)}</b>
        ${i.tipo === 'conferir'
          ? `${csEsc(i.ultima || '')} <span style="opacity:.7">(há ${filaHoras(i.horas)} úteis)</span>${filaConversaConferir(i)}`
          : `<span style="opacity:.7">há ${filaHoras(i.horas)} úteis</span> · ${i.respondida ? '<span style="opacity:.7">já respondida, ainda</span> ' : ''}${i.falta ? 'falta ' + csEsc(i.falta) : '"' + csEsc(String(i.ultima || '').slice(0, 90)) + '"'}`}</div>
      ${i.tipo === 'conferir'
        ? `${i.wa_id ? `<button style="${btn};background:#fff;color:#b91c1c;border:1px solid #fca5a5" onclick="filaAbrir('${String(i.wa_id).replace(/\D/g, '')}')">Abrir conversa</button>` : ''}<button style="${btn}" onclick="abrirTrocas(null)">Abrir trocas</button>`
        : `<button style="${btn}" onclick="filaAbrir('${String(i.wa_id).replace(/\D/g, '')}')">Abrir conversa</button>`}
    </div>`).join('');
  const nConf = itens.filter(i => i.tipo === 'conferir').length, nCli = itens.length - nConf;
  const nAlerta = itens.filter(i => i.alerta).length; // processo, Procon, Reclame Aqui ou urgente (24/11/2026)
  const resto = itens.length - VISIVEIS;
  const html = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px">
      <div style="flex:1;font-weight:700;color:#991b1b"><i class="ti ti-clock-exclamation"></i> Esperando a equipe: ${nCli} cliente${nCli === 1 ? '' : 's'} sem resposta${nConf ? `, ${nConf} peça${nConf === 1 ? '' : 's'} para conferir` : ''}${venc ? ` <span style="font-weight:600">· ${venc} fora do prazo</span>` : ''}${nAlerta ? ` <span style="font-weight:700;color:#b91c1c">· ${nAlerta} com alerta, responder primeiro</span>` : ''}</div>
      ${resto > 0 ? `<button onclick="_filaAberta=!_filaAberta;filaRender()" style="background:#fff;color:#991b1b;border:1px solid #fca5a5;border-radius:6px;padding:3px 12px;font-size:12px;font-weight:600;cursor:pointer">${_filaAberta ? 'Ver menos' : `Ver mais (${resto})`}</button>` : ''}
    </div>
    <div style="font-size:12px;line-height:1.5">${linhas}</div>
    ${_filaAberta ? `<div style="font-size:11px;margin-top:6px;opacity:.75">Some daqui quando alguém da equipe responder a cliente ou conferir a peça. Prazo de ${(_fila && _fila.prazo_horas) || 3} horas úteis para responder e 1 dia útil para conferir (seg a sex, 9h às 17h). ● fora do prazo, a Bárbara já vê.</div>` : ''}`;
  if (!el) {
    el = document.createElement('div');
    el.id = 'faixa-fila';
    // Só na aba Atendimento (Bárbara, 13/11/2026): dentro do conteúdo destravado, não no topo de todas as abas
    const alvo = document.getElementById('atd-content');
    if (!alvo) return;
    alvo.insertBefore(el, alvo.firstChild);
  }
  el.style.cssText = 'position:relative;z-index:1;background:#fef2f2;color:#7f1d1d;border:1px solid #fecaca;padding:10px 14px;margin:0 0 12px;border-radius:8px';
  el.innerHTML = html;
}
// Peça para conferir: o que a IA leu na conversa (Bárbara, 14/11/2026: "ver se falta alguma info pra cliente já que a
// troca já está em andamento").
function filaConversaConferir(i) {
  if (i.falta_cliente) return `<div style="margin-left:14px;color:#991b1b"><b>Pra cliente:</b> falta ${csEsc(i.falta_cliente)}</div>`;
  if (i.conversa === 'lida') return `<div style="margin-left:14px;opacity:.75">Conversa em dia${i.cliente_sabe ? ': ' + csEsc(i.cliente_sabe) : ''}</div>`;
  if (i.conversa === 'ainda não lida') return `<div style="margin-left:14px;opacity:.6">Conversa ainda não lida, volta em 5 min</div>`;
  return `<div style="margin-left:14px;opacity:.6">Não achei conversa dela no WhatsApp</div>`;
}
function filaAbrir(wa) {
  if (modeloAtual !== '__atendimento__') abrirAtendimento(null);
  if (sessionStorage.getItem('fin-ok') === '1') csAbrirConversa(wa);
}

function verificarLeituraPedidos() {
  const avisos = auditarLeituraPedidos();
  const el = document.getElementById('faixa-leitura');
  if (avisos.length === 0) { if (el) el.remove(); return; }
  const btnStyle = 'background:#fff;color:#b45309;border:0;border-radius:5px;padding:3px 10px;' +
                   'font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;flex-shrink:0';
  const linhas = avisos.slice(0, 8).map(a =>
    `<div style="display:flex;align-items:center;gap:10px;padding:3px 0">
       <div style="flex:1">• ${a.texto}${a.tipo === 'ignorado' ? ' <b>(só sai daqui quando o produto for cadastrado no painel)</b>' : ''}</div>
       ${a.tipo === 'ignorado' ? '' : `<button title="Já conferi, está correto — não mostrar de novo"
               onclick="marcarAvisoConferido(${JSON.stringify(avisoAssinatura(a)).replace(/"/g, '&quot;')})"
               style="${btnStyle}">✓ conferido</button>`}
     </div>`).join('');
  const html =
    `<div style="display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap">
       <div style="flex:1;min-width:260px">
         <div style="font-weight:700;margin-bottom:4px">
           <i class="ti ti-alert-triangle"></i> Confira a leitura dos pedidos (${avisos.length})
           <button onclick="verIgnoradosShopify()" title="Abre a lista completa de itens que a leitura não reconheceu"
                   style="background:transparent;border:0;color:#fff;text-decoration:underline;font-size:11px;font-weight:600;cursor:pointer;padding:0 0 0 8px">ver diagnóstico</button>
         </div>
         <div style="font-size:12px;line-height:1.6">${linhas}
         ${avisos.length > 8 ? `<div style="padding-top:4px"><i>…e mais ${avisos.length - 8}</i></div>` : ''}</div>
         <div style="font-size:11px;margin-top:6px;opacity:.85">Enquanto isso não for resolvido, esses pedidos podem estar na cor errada ou fora da conta de produção. O "conferido" vale para este pedido e some no celular também.</div>
       </div>
       <button onclick="this.closest('#faixa-leitura').remove()" style="background:transparent;border:1px solid rgba(255,255,255,.6);color:#fff;border-radius:6px;padding:5px 12px;font-size:12px;cursor:pointer">Ocultar</button>
     </div>`;
  if (el) { el.innerHTML = html; return; }
  const div = document.createElement('div');
  div.id = 'faixa-leitura';
  div.style.cssText = 'position:sticky;top:0;z-index:900;background:#b45309;color:#fff;padding:12px 16px;margin:0 0 12px;border-radius:8px';
  div.innerHTML = html;
  const alvo = document.getElementById('panel-dashboard') || document.querySelector('.content') || document.body;
  alvo.insertBefore(div, alvo.firstChild);
}

// ─── DETECÇÃO DE ENVIOS E BAIXA AUTOMÁTICA DE ESTOQUE ────────────────────────

let _enviosPendentes = null; // envios sem baixa aguardando decisão na conferência manual

// Mapa de conjuntos → peças individuais (usado em pedidos E baixa de estoque)
const CONJUNTO_PECAS = {
  'conjunto-calca-pantalona-moletom': ['calca-pantalona', 'moletom-gola-alta'],
  'conjunto-calca-pantalona-cropped': ['calca-pantalona', 'cropped-moletom'],
  // "Conjunto Cropped Moletom" da loja vem com a calça BÁSICA (com bolsos), não a pantalona
  'conjunto-cropped-basica':          ['calca-basica-moletom', 'cropped-moletom'],
  'conjunto-cozy':                    ['calca-pantalona', 'moletom-ziper-bolsos'],
  'conjunto-mood':                    ['calca-basica-moletom', 'moletom-ziper-bolsos'],
  'conjunto-wide':                    ['calca-pantalona', 'moletom-gola-alta'],
  'conjunto-canelado':                ['blusa-canelada', 'calca-flare'],
  // Separado em 04/08/2026: antes o Conjunto Boho era peça única (o estoque era lançado nele).
  'conjunto-boho':                    ['calca-boho', 'blusa-boho'],
  'conjunto-pantalona-blusa':         ['calca-pantalona-viscolycra', 'blusa-canelada-simples'],
  'conjunto-peace':                   ['calca-peace', 'cropped-peace'],
  'conjunto-calca-flare-moletom':     ['calca-flare', 'moletom-gola-alta'],
  'conjunto-calca-flare-camiseta':    ['calca-flare', 'camiseta-oversized'],
  'conjunto-moletom-saia-midi':       ['moletom-gola-alta', 'saia-midi'],
  'conjunto-moletom-short-bolso':     ['moletom-gola-alta', 'calca-bolso-frontal'],
  // Calça Off White + Camiseta Preta — cores fixas por peça
  'conjunto-calca-bolso-camiseta':    [
    { key: 'calca-bolso-frontal', cor: 'Off White' },
    { key: 'camiseta-oversized',  cor: 'Preto'     },
  ],
  // Camiseta Oversized + Saia Midi
  'conjunto-saia-midi-oversized':     ['camiseta-oversized', 'saia-midi'],
  'conjunto-regata-mini-saia':         ['regata-oversized', 'mini-saia-canelada'],
  // Camiseta Oversized + Mini Saia Canelada
  'conjunto-camiseta-mini-saia':      ['camiseta-oversized', 'mini-saia-canelada'],
  // Cropped Canelado + Mini Saia Canelada
  'cropped-mini-saia':                ['cropped-canelado', 'mini-saia-canelada'],
  // Canguru Longo distribui para Canguru Amplo + Calça Básica Moletom
  'conjunto-canguru-longo':           ['canguru-amplo', 'calca-basica-moletom'],
  // Short + Regata em moletom careca (separado em 03/09/2026)
  'conjunto-good':                    ['short-good', 'regata-good'],
};

// Cores COMBINADAS: a variante do conjunto descreve as duas peças de uma vez
// ("Verde Militar + Preta" = camiseta militar + mini saia preta). Sem este mapa a cor
// combinada vira uma cor que não existe em peça nenhuma, e o pedido fica sem estoque
// possível — travado para sempre. Confirmado com a Bárbara em 28/07/2026.
const CONJUNTO_CORES_COMBINADAS = {
  'conjunto-camiseta-mini-saia': {
    'Verde Militar + Preta': { 'camiseta-oversized': 'Militar', 'mini-saia-canelada': 'Preto' },
    'Marsala + Nude':        { 'camiseta-oversized': 'Marsala', 'mini-saia-canelada': 'Nude'  },
  },
};

// Resolve as peças de um pedido de conjunto e a COR de cada peça.
// Fonte única: usada tanto na distribuição dos pedidos quanto na liberação de estoque —
// antes a regra estava escrita nos dois lugares e uma delas ficou desatualizada.
function pecasDoConjunto(conjuntoKey, cor) {
  const pecas = CONJUNTO_PECAS[conjuntoKey];
  if (!pecas) return [];
  const combinada = (CONJUNTO_CORES_COMBINADAS[conjuntoKey] || {})[cor];
  const ALIAS = { 'Branca': 'Branco' }; // Branco é cor própria, não Off White
  return pecas.map(p => {
    const key = typeof p === 'string' ? p : p.key;
    if (!MODELOS[key]) return null;
    let corPeca;
    if (combinada && combinada[key]) corPeca = combinada[key];
    else if (typeof p !== 'string')  corPeca = p.cor;
    else {
      const alias = ALIAS[cor] || cor;
      corPeca = MODELOS[key].aberto.hasOwnProperty(alias) ? alias : corCanonica(MODELOS[key], alias);
    }
    return { key, cor: corPeca };
  }).filter(Boolean);
}


// ─── CONFERÊNCIA MANUAL DE ENVIOS SEM BAIXA ──────────────────────────────────
// Rede de segurança do botão "conferir envios". Compara o que a Shopify diz que foi
// enviado com o registro de baixas e mostra o que ficou de fora — envio que aconteceu
// com o app fechado, ou que a automação não pegou por algum motivo.
//
// A conta é feita CONTRA O REGISTRO, não contra uma foto do total em aberto. A foto era
// o jeito antigo e não serve mais: como a baixa automática mexe no estoque sem tocar na
// foto, a diferença mostraria de novo tudo o que já foi baixado — e confirmar subtrairia
// duas vezes. Pelo registro isso não acontece: remessa já aplicada nunca reaparece.
async function verificarEnvios() {
  await carregarPedidosShopify();

  const ledger = await lerLedgerBaixas();
  if (ledger === undefined) {
    alert('Não deu para ler o registro de baixas na nuvem agora. Tente de novo em instantes.');
    return;
  }
  if (!ledger) {
    alert('O registro de baixas ainda está sendo criado. Recarregue a página e tente de novo.');
    return;
  }

  const semBaixa = (window._shopifyProcessados || []).filter(p => !ledger.envios[p.id]);
  if (semBaixa.length === 0) {
    alert('Tudo certo — todos os envios da Shopify já tiveram baixa no estoque.');
    return;
  }

  // Agrupa por modelo+cor para caber na tabela do modal (uma linha por cor, colunas = tamanhos)
  const porCor = {};
  for (const p of semBaixa) {
    for (const item of p.itens) {
      for (const r of requisitosDoItem(item)) {
        const def = MODELOS[r.key];
        if (!def) continue;
        const nSz = (def.tamanhos || ['PP','P','M','G','GG']).length;
        const ch = r.key + '|' + r.cor;
        if (!porCor[ch]) porCor[ch] = { key: r.key, nome: def.nome, cor: r.cor, delta: new Array(nSz).fill(0), total: 0 };
        const i = def.tamanhoUnico ? 0 : r.tam;
        porCor[ch].delta[i] = (porCor[ch].delta[i] || 0) + r.qtd;
        porCor[ch].total += r.qtd;
      }
    }
  }

  _enviosPendentes = { linhas: Object.values(porCor), ids: semBaixa.map(p => p.id), numeros: [...new Set(semBaixa.map(p => p.numero))] };

  const tbody = document.getElementById('modal-envios-tbody');
  tbody.innerHTML = _enviosPendentes.linhas.map(e => `
    <tr style="border-top:1px solid var(--border)">
      <td style="padding:7px 4px;font-weight:500">${e.nome}</td>
      <td style="padding:7px 4px">${e.cor}</td>
      ${e.delta.map(v => `<td style="text-align:center;padding:7px 4px;color:${v > 0 ? '#dc2626' : 'var(--text-ter)'}">${v > 0 ? '-' + v : '—'}</td>`).join('')}
      <td style="text-align:center;font-weight:700;color:#dc2626;padding:7px 4px">-${e.total}</td>
    </tr>`).join('');
  document.getElementById('modal-envios').style.display = 'flex';
}

async function confirmarBaixaEstoque() {
  const pend = _enviosPendentes;
  document.getElementById('modal-envios').style.display = 'none';
  if (!pend || !pend.ids || !pend.ids.length) return;

  const ledger = await lerLedgerBaixas();
  if (!ledger) return; // inclui undefined: sem confirmar na nuvem, não baixa

  const porId = Object.fromEntries((window._shopifyProcessados || []).map(p => [p.id, p]));
  const pecas = [];
  for (const id of pend.ids) {
    if (ledger.envios[id]) continue; // já aplicada nesse meio-tempo
    const p = porId[id];
    if (!p) continue;
    const b = await baixarEstoqueDoPedido(p.itens);
    ledger.envios[id] = { numero: p.numero, em: p.enviado_em, aplicado: new Date().toISOString(), pecas: b.length, nota: 'conferência manual' };
    pecas.push(...b);
  }
  saveLocal(LEDGER_LOCAL, ledger);
  await salvarNuvem(LEDGER_BAIXAS, ledger);

  if (pecas.length) _ultimaBaixaAuto = { quando: new Date().toISOString(), pedidos: pend.numeros, pecas };
  _enviosPendentes = null;
  if (modeloAtual === '__dashboard__') renderDashboard();
  else if (MODELOS[modeloAtual]) renderModelo(modeloAtual);
}

function fecharModalEnvios() {
  // X = só fecha, sem decidir: o registro NÃO é tocado, então os envios voltam a
  // aparecer na próxima conferência (diferente de "Ignorar")
  document.getElementById('modal-envios').style.display = 'none';
}

async function ignorarEnvios() {
  // Marca como resolvidos SEM mexer no estoque — para envio que já foi baixado na mão.
  const pend = _enviosPendentes;
  document.getElementById('modal-envios').style.display = 'none';
  if (!pend || !pend.ids) return;
  const ledger = await lerLedgerBaixas();
  if (!ledger) return; // inclui undefined: sem ler a nuvem não dá para marcar nada
  for (const id of pend.ids) {
    if (ledger.envios[id]) continue;
    const p = (window._shopifyProcessados || []).find(x => x.id === id);
    ledger.envios[id] = { numero: p && p.numero, em: p && p.enviado_em, aplicado: null, pecas: 0, nota: 'ignorado na conferência' };
  }
  saveLocal(LEDGER_LOCAL, ledger);
  await salvarNuvem(LEDGER_BAIXAS, ledger);
  _enviosPendentes = null;
}

// ─── BAIXA DE ESTOQUE NA HORA DO PROCESSAMENTO ───────────────────────────────
// Até 10/08/2026 a baixa acontecia UMA VEZ POR DIA, às 16h, e ainda dependia de a dona
// confirmar num modal. No intervalo o pedido processado já tinha saído de "pedidos em
// aberto" (some do filtro unfulfilled) mas o estoque continuava cheio — então
// "estoque − pedidos em aberto" inflava e a peça aparecia como saldo livre para outro
// pedido. Foi o que aconteceu com o Vestido Amplo PP.
//
// O processamento é feito NA SHOPIFY, não aqui. Então a fonte da verdade é ela: o
// /api/shopify-orders devolve `processados` (pedidos com envio criado, cancelados já
// filtrados) e a baixa aplica esses. Deduzir por "sumiu da lista de não-enviados" seria
// pior — o cancelado some igual e a peça dele continua na arara.
//
// Registro do que JÁ foi baixado, guardado na NUVEM (vc_modelos id=baixas-estoque).
// Precisa ser compartilhado: se ficasse só no localStorage, abrir o app no celular e no
// computador daria baixa duas vezes no mesmo pedido — o estoque é o mesmo lá e cá.
const LEDGER_BAIXAS = 'baixas-estoque';
const LEDGER_LOCAL  = 'vc:' + LEDGER_BAIXAS;

// chave 'fulfillment' = registro por REMESSA. Registro em formato antigo (por pedido) é
// tratado como inexistente: volta a semear do zero, sem baixar nada.
const LEDGER_CHAVE = 'fulfillment';

// Lê o registro DIRETO DA NUVEM, nunca do localStorage. Um aparelho que ficou horas
// dormindo (celular na tela bloqueada, aba velha aberta) tem uma cópia de antes das
// baixas do dia: para ele TODA remessa é nova e o estoque sai duas vezes. Foi o que
// aconteceu em 11/08/2026 às 19:00 — 18 envios já baixados foram baixados de novo.
//
// Três respostas diferentes, e cada uma quer um comportamento:
//   objeto    → registro válido, pode usar
//   null      → ainda não existe (ou está em formato antigo) → semear, sem baixar nada
//   undefined → não deu para ler a nuvem → NÃO fazer nada (o lado seguro é não baixar)
async function lerLedgerBaixas() {
  const l = await carregarNuvem(LEDGER_BAIXAS);
  if (l === undefined) return undefined;
  if (l && typeof l === 'object' && l.envios && l.chave === LEDGER_CHAVE) {
    saveLocal(LEDGER_LOCAL, l); // espelho local só para leitura offline; não manda mais
    return l;
  }
  return null;
}

// Datas da Shopify vêm com fuso ("...-03:00") e as nossas em Z. Comparar como TEXTO dá
// resultado errado quando o envio cruza a meia-noite — o envio virava "antigo" e nunca
// tinha baixa. Sempre comparar em milissegundos.
function maisNovoQue(iso, refISO) {
  const a = Date.parse(iso), b = Date.parse(refISO);
  if (isNaN(a) || isNaN(b)) return false;
  return a >= b;
}

// Aplica a baixa das peças de um pedido. Devolve o que foi baixado, para o aviso.
async function baixarEstoqueDoPedido(itens) {
  const baixado = [];
  for (const item of (itens || [])) {
    for (const r of requisitosDoItem(item)) {
      const i = (MODELOS[r.key] && MODELOS[r.key].tamanhoUnico) ? 0 : r.tam;
      const tirado = await baixarUmaPeca(r, i);
      if (tirado) baixado.push({ key: r.key, nome: (MODELOS[r.key] && MODELOS[r.key].nome) || r.key, cor: r.cor, tam: i, qtd: tirado });
    }
  }
  return baixado;
}

// Devolve quantas peças saíram do estoque (0 = nada baixado).
//
// Recusa da trava = o que foi lido era velho. Em 29/09, 07/10 e 08/10/2026 a baixa de um
// aparelho gravou o Macacão Amplo com a leva de 29/09 junto: a trava barrou, mas a peça
// entrava no registro como baixada. Agora lê de novo e refaz; se não passar, não conta
// (fica no estoque, que é o lado que se corrige contando a arara).
//
// GRAVAÇÃO CONDICIONAL (19/10/2026). Em 16/10/2026 às 18:15 UTC um aparelho com a tela aberta
// desde 14/10 acordou, aplicou 5 envios atrasados e mandou, junto com cada peça, o Macacão
// Amplo, a Pantalona Viscolycra, o Cropped Canelado e a Bolso Frontal INTEIROS como estavam
// no dia 14: a leva 2 em corte sumiu (prod2/status2 apagados, leva2=false), a leva 1 perdeu
// o "Em corte" e o estoque voltou para antes do "Tudo para o estoque" das 11h41. O `hist:` dos
// modelos mostra a assinatura: cada gravação das 18:15 é o retrato de 14/10 com uma peça a
// menos e carimbo novo. Ou seja, a leitura "da nuvem" daquele aparelho devolveu a versão
// velha (mesmo padrão de 29/09, 07/10 e 08/10, causa no aparelho nunca achada) e a baixa,
// que manda o documento inteiro, subiu tudo o que veio nela.
// Por isso a baixa não confia mais na leitura: grava com `updated_at=eq.<o que foi lido>`.
// Se a linha não é mais aquela (leitura velha, ou outro aparelho gravou no meio), nada é
// gravado e ela lê de novo. O que sobe é a linha atual com UMA célula de `est` a menos:
// leva, status e o resto do estoque vão exatamente como estão na nuvem.
async function baixarUmaPeca(r, i) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    // Sempre da NUVEM. Ler o local e devolver o objeto inteiro para a nuvem faz este
    // aparelho gravar por cima do que os outros mexeram: em 11/08/2026 isso apagou as
    // contagens de estoque de uma tarde inteira e ressuscitou uma leva já concluída.
    const saved = await carregarNuvem(r.key);
    if (saved === undefined) return 0; // nuvem fora do ar: não inventa baixa
    // Sem estoque cadastrado para esta cor não há o que baixar (e criar entrada
    // zerada aqui inventaria linha de estoque que a dona nunca lançou).
    if (!saved || !saved.est || !saved.est[r.cor]) return 0;
    // Sem o carimbo do servidor não há como provar que a leitura é a linha atual: não grava.
    const lidoEm = lidoEmDe(saved);
    if (!lidoEm) return 0;
    const antes = saved.est[r.cor][i] || 0;
    if (antes <= 0) return 0;
    const tirar = Math.min(antes, r.qtd);
    saved.est[r.cor][i] = antes - tirar; // a ÚNICA mudança no documento
    saved.est_at = saved.updated_at = new Date().toISOString();
    declararLeitura(saved, saved);
    // Com await: duas peças do mesmo modelo no pedido leem a nuvem uma depois da outra.
    const g = await gravarSeNaoMudou(r.key, saved, lidoEm);
    if (g === true) {
      saveLocal('vc:' + r.key, saved);
      registrarVersao(r.key, saved);
      return tirar;
    }
    if (g === false) {
      // Rede caiu no meio: não se sabe se chegou. Confere; NUNCA tenta de novo às cegas,
      // senão uma gravação que chegou viraria duas peças baixadas.
      const depois = await carregarNuvem(r.key);
      if (depois && depois.updated_at === saved.updated_at) { saveLocal('vc:' + r.key, depois); return tirar; }
      return 0;
    }
    // 'mudou' (a linha não é mais a lida) ou 'recusada' (trava): lê de novo e refaz
    console.warn('[baixa] ' + r.key + ': leitura não era a linha atual (' + g + '), lendo de novo');
  }
  return 0;
}

// PATCH só se a linha ainda for a que foi lida (updated_at do servidor igual ao da leitura).
// Devolve true (gravou), 'mudou' (a linha mudou desde a leitura: nada foi gravado),
// 'recusada' (trava do banco, 23514) ou false (rede: não se sabe se gravou).
async function gravarSeNaoMudou(key, dados, lidoEm) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/vc_modelos?id=eq.${encodeURIComponent(key)}`
      + `&updated_at=eq.${encodeURIComponent(lidoEm)}&select=id`, {
      method: 'PATCH',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY,
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      },
      body: JSON.stringify({ dados })
    });
    if (res.ok) {
      const rows = await res.json().catch(() => null);
      if (!Array.isArray(rows)) return false;
      return rows.length ? true : 'mudou';
    }
    if (res.status === 400) {
      const corpo = await res.json().catch(() => null);
      if (corpo && corpo.code === '23514') return 'recusada';
    }
  } catch (e) {}
  return false;
}

// Marca a remessa no registro da nuvem antes da baixa. true = este aparelho ficou com ela;
// false = outro aparelho já marcou, ou não deu para gravar (aí não baixa: lado seguro).
async function reservarEnvio(p, corte) {
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const l = await lerLedgerBaixas();
    if (!l) return false;
    if (l.envios[p.id]) return false;
    const lidoEm = lidoEmDe(l);
    if (!lidoEm) return false;
    const marca = new Date().toISOString();
    l.envios[p.id] = { numero: p.numero, em: p.enviado_em, aplicado: marca, pecas: 0 };
    // Poda: 60 dias bastam para a idempotência (a janela da API é de 7), com o mesmo corte da fila
    for (const [id, r] of Object.entries(l.envios)) if (r.em && !maisNovoQue(r.em, corte)) delete l.envios[id];
    declararLeitura(l, l);
    const g = await gravarSeNaoMudou(LEDGER_BAIXAS, l, lidoEm);
    if (g === true) { saveLocal(LEDGER_LOCAL, l); return true; }
    if (g === false) {
      // Rede caiu no meio: só é nossa se a marca que está na nuvem é a nossa
      const depois = await lerLedgerBaixas();
      return !!(depois && depois.envios[p.id] && depois.envios[p.id].aplicado === marca);
    }
    // 'mudou' / 'recusada': outro aparelho gravou no meio, lê de novo
  }
  return false;
}

// Só a contagem de peças da remessa (o aviso do painel usa). Se não gravar, não faz mal.
async function anotarPecasDoEnvio(id, n) {
  if (!n) return;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const l = await lerLedgerBaixas();
    const lidoEm = lidoEmDe(l);
    if (!l || !l.envios[id] || !lidoEm) return;
    l.envios[id].pecas = n;
    declararLeitura(l, l);
    if (await gravarSeNaoMudou(LEDGER_BAIXAS, l, lidoEm) === true) { saveLocal(LEDGER_LOCAL, l); return; }
  }
}

let _ultimaBaixaAuto = null; // { quando, pedidos:[], pecas:[] } — alimenta o aviso do dashboard
let _baixaRodando = false;   // trava: agora a baixa espera a nuvem e o ciclo de 1 min pode alcançá-la

async function baixaImediataDeProcessados() {
  // Página desatualizada não mexe mais em estoque. A faixa vermelha depende de alguém
  // clicar em "Recarregar", e até clicarem o código velho continuava rodando o ciclo de
  // 1 minuto — que é exatamente por onde o estrago entra.
  if (_versaoAvisada) return;
  if (_baixaRodando) return; // duas rodadas ao mesmo tempo baixariam a mesma remessa duas vezes
  _baixaRodando = true;
  try {
    // Aparelho que acabou de acordar confere a versão ANTES de baixar. Em 16/10/2026 o celular
    // com a tela de 14/10 acordou e o ciclo de 1 minuto da baixa disparou antes do de versão:
    // as baixas atrasadas rodaram com o código velho antes de a faixa aparecer.
    if (Date.now() - _versaoChecadaEm > 2 * 60 * 1000) {
      await checarVersaoNova();
      if (_versaoAvisada) return;
    }
    await _baixaImediataDeProcessados();
  } finally {
    _baixaRodando = false;
  }
}

async function _baixaImediataDeProcessados() {
  const processados = window._shopifyProcessados || [];

  let ledger = await lerLedgerBaixas();
  // Nuvem fora do ar: sai sem fazer nada. Semear aqui apagaria o registro de verdade.
  if (ledger === undefined) return;
  if (!ledger) {
    // PRIMEIRA VEZ: não baixa nada, só registra o que já existe.
    //
    // A janela da API traz 7 dias de envios, e esses já tiveram baixa pela rotina antiga
    // das 16h (e pelo acerto manual do dia da virada — em 10/08/2026 o modal foi
    // confirmado às 17h41). Reaplicar aqui subtrairia a mesma remessa duas vezes, e
    // estoque subtraído a mais só reaparece se alguém contar a arara na mão.
    //
    // Vale também para o registro em formato antigo (chave por pedido): semeia de novo
    // com o corte em AGORA, senão o que já foi baixado pela versão anterior sairia outra vez.
    ledger = { chave: LEDGER_CHAVE, desde: new Date().toISOString(), envios: {} };
    for (const p of processados) {
      ledger.envios[p.id] = { numero: p.numero, em: p.enviado_em, aplicado: null, pecas: 0, nota: 'anterior ao registro' };
    }
    saveLocal(LEDGER_LOCAL, ledger);
    await salvarNuvem(LEDGER_BAIXAS, ledger, { silencioso: true });
    return;
  }

  // Mesmo corte da poda lá embaixo: remessa mais velha que isso já saiu do registro, então
  // "não está no registro" deixa de provar que nunca teve baixa. Sem este corte, uma remessa
  // de agosto que a Shopify devolvesse de novo baixava outra vez a cada minuto (16/10/2026).
  const corte = new Date(Date.now() - 60 * 86400000).toISOString();
  const novos = processados.filter(p =>
    !ledger.envios[p.id] && p.enviado_em && maisNovoQue(p.enviado_em, ledger.desde)
    && maisNovoQue(p.enviado_em, corte)
  );
  if (novos.length === 0) return;

  // RESERVA ANTES DE BAIXAR (26/10/2026). O registro só subia no FIM da fila; com 60 envios
  // criados de uma vez às 16:18 a fila levou mais de 1 minuto, e os outros aparelhos com o
  // sistema aberto leram o registro ainda sem eles e baixaram as mesmas remessas: o estoque
  // caiu 21 peças a mais do que saiu (Macacão Preto G 5→0 com 2 envios, FU Longo Off White
  // 7→0 com 5). Agora cada remessa é marcada no registro da nuvem, com gravação condicional,
  // antes de tirar a peça: quem chega depois vê a marca e pula. Se a baixa falhar depois da
  // marca, a peça fica no estoque, que é o lado que se corrige contando a arara.
  const pecas = [], numeros = [];
  for (const p of novos) {
    if (!(await reservarEnvio(p, corte))) continue;
    const b = await baixarEstoqueDoPedido(p.itens);
    await anotarPecasDoEnvio(p.id, b.length);
    if (b.length) { pecas.push(...b); if (!numeros.includes(p.numero)) numeros.push(p.numero); }
  }

  if (pecas.length) {
    _ultimaBaixaAuto = { quando: new Date().toISOString(), pedidos: numeros, pecas };
    if (modeloAtual === '__dashboard__') renderDashboard();
    // Esta baixa roda sozinha no ciclo de 1 minuto, então vale a MESMA guarda das
    // sincronizações: redesenhar no meio da edição devolve o dropdown de status (e o que
    // estiver digitado e ainda não salvo) ao valor antigo. A tabela de estoque atualiza no
    // próximo redesenho, assim que ela terminar de mexer.
    else renderModeloSeOcioso();
  }
}

// ─── ABA MODELAGEM (pastas por modelo: croqui, arquivo Audaces, consumo, alterações) ──────────
let mdlProjetos = [];
let mdlProjetoAtual = null;

function abrirModelagem(item) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (item) item.classList.add('active');
  if (modeloAtual !== '__dashboard__' && modeloAtual !== '__modelagem__' && (estEditado || prodEditado || cfgEditado)) {
    clearTimeout(saveTimer); salvarModelo();
  }
  estEditado = false; prodEditado = false; cfgEditado = false; esconderBtnSalvar();
  modeloAtual = '__modelagem__';
  location.hash = 'modelagem';
  document.getElementById('model-title').innerHTML = '<span style="font-family:\'Bebas Neue\',\'Arial Narrow\',sans-serif;font-weight:400;font-size:26px;letter-spacing:0.1em">MODELAGEM</span>';
  document.getElementById('model-sub').textContent = '';
  document.getElementById('topbar-actions').style.display = 'none';
  document.getElementById('tabs-modelo').style.display = 'none';
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-modelagem').classList.add('active');
  document.body.classList.remove('precos-mode');
  const ok = sessionStorage.getItem('mdl-ok') === '1';
  document.getElementById('mdl-gate').style.display = ok ? 'none' : '';
  document.getElementById('mdl-content').style.display = ok ? '' : 'none';
  if (ok) { mdlVoltarLista(); mdlCarregarLista(); }
  else setTimeout(() => document.getElementById('mdl-senha')?.focus(), 60);
  closeSidebar();
}

async function mdlUnlock() {
  const v = document.getElementById('mdl-senha').value;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  const hex = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  if (hex === MDL_HASH) {
    sessionStorage.setItem('mdl-ok', '1');
    document.getElementById('mdl-erro').textContent = '';
    document.getElementById('mdl-senha').value = '';
    document.getElementById('mdl-gate').style.display = 'none';
    document.getElementById('mdl-content').style.display = '';
    mdlVoltarLista();
    mdlCarregarLista();
  } else {
    document.getElementById('mdl-erro').textContent = 'Senha incorreta';
  }
}
function mdlLock() {
  sessionStorage.removeItem('mdl-ok');
  document.getElementById('mdl-gate').style.display = '';
  document.getElementById('mdl-content').style.display = 'none';
}

async function mdlCarregarLista() {
  const grid = document.getElementById('mdl-grid');
  grid.innerHTML = '<div style="color:var(--text-ter);font-size:13px;padding:20px">Carregando...</div>';
  try {
    const res = await fetch('/api/modelagem-list');
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    mdlProjetos = data.projetos || [];
    mdlRenderLista();
  } catch (e) {
    grid.innerHTML = `<div style="color:#dc2626;font-size:13px;padding:20px">Erro ao carregar: ${e.message}</div>`;
  }
}

// O valor do ajuste é digitado livre ("50", "50,00", "R$ 50,00", "1.250,00"), então a
// soma não pode confiar em parseFloat direto — em pt-BR a vírgula é o decimal e o ponto
// costuma ser milhar. Texto que não vira número conta como 0 e é sinalizado na tela.
function mdlValorNum(txt) {
  let s = String(txt == null ? '' : txt).replace(/r\$/i, '').replace(/\s/g, '').trim();
  if (!s) return 0;
  const temVirgula = s.includes(','), temPonto = s.includes('.');
  if (temVirgula && temPonto) s = s.replace(/\./g, '').replace(',', '.'); // 1.250,00
  else if (temVirgula) s = s.replace(',', '.');                            // 50,00
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

// Soma de dinheiro em ponto flutuante acumula lixo (10,10 + 10,20 + 10,70 = 30,999…).
// Fechar em centavos evita total esquisito e diferença contra a conta feita na mão.
const mdlSomaValores = arr => Math.round(arr.reduce((s, v) => s + v, 0) * 100) / 100;
const mdlBRL = n => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// ─── PAGAMENTOS DA MODELISTA ─────────────────────────────────────────────────
// Fica em vc_modelos (mesma tabela chave-valor de precificacao/baixas-estoque), e não
// numa coluna nova da tabela de projetos: assim não precisa mexer no banco, e o histórico
// de versões passa a cobrir os pagamentos de graça, porque passa por salvarNuvem.
//
// Guarda o VALOR pago junto com a data. Se o valor do ajuste mudar depois, o acerto
// antigo não serve mais e o modelo volta para "a pagar" — senão uma correção de valor
// ficaria escondida atrás de um "pago" que era de outro número.
const MDL_PAGOS_KEY = 'modelagem-pagos';

// MOLDE x AJUSTE (07/10/2026, pedido da Bárbara): a modelista cobra para FAZER o molde e,
// depois da prova, cobra de novo para AJUSTAR. Até aqui havia um campo só, chamado "valor
// do ajuste", e na prática ele guardava o valor do molde (os pilotos pagos em 14/09).
// Agora são dois:
//   - MOLDE  = coluna `valorAjuste` do projeto (o nome da coluna ficou, o significado é molde;
//              trocar a coluna exigiria migração no banco da modelagem);
//   - AJUSTE = linha `modelagem-ajustes` em vc_modelos, { valores: { <id>: '30,00' } }.
// Cada um tem o seu "pago" em `modelagem-pagos`: o molde na chave <id> (como sempre foi) e o
// ajuste na chave 'ajuste:<id>'.
const MDL_AJUSTES_KEY = 'modelagem-ajustes';
function mdlAjustes() {
  const d = loadLocal('vc:' + MDL_AJUSTES_KEY);
  return (d && typeof d === 'object' && d.valores && typeof d.valores === 'object') ? d.valores : {};
}
// O projeto com o valor do ajuste pendurado em `valorAjuste2`
const mdlComAjuste = p => ({ ...p, valorAjuste2: mdlAjustes()[String(p.id)] || '' });

// A lista de acertos antigos só cresce e empurra a grade para baixo, então nasce fechada.
// O estado fica aqui fora porque o card é redesenhado inteiro a cada marcação de pago.
let mdlJaAcertadoAberto = false;
// Card PAGAMENTO DA MODELISTA recolhido (07/10/2026, pedido da Bárbara: ocupava a tela
// inteira). Fechado mostra só o título e os totais; a seta abre a lista. Lembrado neste
// navegador.
let mdlPagamentoAberto = (() => { try { return localStorage.getItem('mdl-pagamento-aberto') === '1'; } catch (_) { return false; } })();
function mdlAlternarPagamento() {
  mdlPagamentoAberto = !mdlPagamentoAberto;
  try { localStorage.setItem('mdl-pagamento-aberto', mdlPagamentoAberto ? '1' : '0'); } catch (_) {}
  mdlRenderTotalModelista();
}

function mdlPagos() {
  const d = loadLocal('vc:' + MDL_PAGOS_KEY);
  return (d && typeof d === 'object' && d.pagos) ? d.pagos : {};
}

// Estado de acerto de um projeto: 'pago', 'valor-mudou' ou 'aberto'
// `tipo` 'ajuste' olha o valor do ajuste (p.valorAjuste2) e o pago 'ajuste:<id>'; sem tipo, o molde.
function mdlStatusPagamento(p, pagos, tipo) {
  const aj = tipo === 'ajuste';
  const reg = pagos[aj ? 'ajuste:' + p.id : String(p.id)];
  if (!reg) return { estado: 'aberto' };
  const mesmoValor = mdlValorNum(reg.valor) === mdlValorNum(aj ? p.valorAjuste2 : p.valorAjuste);
  return { estado: mesmoValor ? 'pago' : 'valor-mudou', em: reg.em, valorPago: reg.valor };
}

async function mdlMarcarPago(id, tipo) {
  const p0 = (mdlProjetos || []).find(x => x.id === id);
  if (!p0) return;
  const p = mdlComAjuste(p0);
  const aj = tipo === 'ajuste';
  const pagos = { ...mdlPagos() };
  pagos[aj ? 'ajuste:' + id : String(id)] = { em: new Date().toISOString(), valor: (aj ? p.valorAjuste2 : p.valorAjuste) || '' };
  const dados = { pagos };
  saveLocal('vc:' + MDL_PAGOS_KEY, dados);
  mdlRenderTotalModelista();
  if (mdlProjetoAtual && mdlProjetoAtual.projeto && mdlProjetoAtual.projeto.id === id) mdlRenderDetalhe();
  await salvarNuvem(MDL_PAGOS_KEY, dados);
  showSaved();
}

async function mdlDesmarcarPago(id, tipo) {
  const pagos = { ...mdlPagos() };
  delete pagos[tipo === 'ajuste' ? 'ajuste:' + id : String(id)];
  const dados = { pagos };
  saveLocal('vc:' + MDL_PAGOS_KEY, dados);
  mdlRenderTotalModelista();
  if (mdlProjetoAtual && mdlProjetoAtual.projeto && mdlProjetoAtual.projeto.id === id) mdlRenderDetalhe();
  await salvarNuvem(MDL_PAGOS_KEY, dados);
  showSaved();
}

// Quanto se deve à modelista somando o valor lançado em cada projeto.
function mdlRenderTotalModelista() {
  const el = document.getElementById('mdl-total-modelista');
  if (!el) return;
  const pagos = mdlPagos();
  // Um item por valor lançado: o mesmo modelo pode aparecer duas vezes (molde e ajuste)
  const comValor = [];
  (mdlProjetos || []).map(mdlComAjuste).forEach(p => {
    if ((p.valorAjuste || '').trim() !== '')
      comValor.push({ ...p, tipo: 'molde', valor: p.valorAjuste, num: mdlValorNum(p.valorAjuste), pg: mdlStatusPagamento(p, pagos) });
    if ((p.valorAjuste2 || '').trim() !== '')
      comValor.push({ ...p, tipo: 'ajuste', valor: p.valorAjuste2, num: mdlValorNum(p.valorAjuste2), pg: mdlStatusPagamento(p, pagos, 'ajuste') });
  });
  const ilegiveis = comValor.filter(p => p.num === 0);
  const validos   = comValor.filter(p => p.num > 0);
  const aPagar    = validos.filter(p => p.pg.estado !== 'pago').sort((a, b) => b.num - a.num);
  const jaPago    = validos.filter(p => p.pg.estado === 'pago').sort((a, b) => String(b.pg.em).localeCompare(String(a.pg.em)));
  const totalPagar = mdlSomaValores(aPagar.map(p => p.num));
  const totalPago  = mdlSomaValores(jaPago.map(p => p.num));
  const semValor   = (mdlProjetos || []).length - new Set(comValor.map(p => p.id)).size;
  const tipoTag = p => `<span style="font-size:9px;font-weight:700;letter-spacing:.04em;border-radius:3px;padding:1px 5px;margin-left:4px;vertical-align:middle;${p.tipo === 'ajuste' ? 'background:rgba(124,58,237,.12);color:#7c3aed' : 'background:rgba(196,168,130,.2);color:var(--gold-dark)'}">${p.tipo === 'ajuste' ? 'AJUSTE' : 'MOLDE'}</span>`;

  if (!comValor.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const dia = t => t ? new Date(t).toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit', year:'2-digit' }) : '';
  el.style.display = '';
  const aberto = mdlPagamentoAberto;
  el.innerHTML = `
    <div class="card" style="border-left:3px solid #16a34a;padding:10px 16px">
      <div onclick="mdlAlternarPagamento()" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;cursor:pointer;user-select:none">
        <i class="ti ti-chevron-${aberto ? 'down' : 'right'}" style="font-size:16px;color:#16a34a"></i>
        <span style="font-weight:700;font-size:12px;letter-spacing:.04em;color:#16a34a"><i class="ti ti-cash"></i> PAGAMENTO DA MODELISTA</span>
        <span style="margin-left:auto;font-size:11px;font-weight:700;color:var(--text-sec)">
          a pagar <b style="font-size:14px;color:#16a34a">${mdlBRL(totalPagar)}</b>${aPagar.length ? ` (${aPagar.length})` : ''}
          ${jaPago.length ? ` · já pago <b style="color:var(--text-ter)">${mdlBRL(totalPago)}</b>` : ''}
        </span>
      </div>
      ${!aberto ? '' : `
      <div style="font-size:11px;color:var(--text-ter);margin:8px 0 4px">
        Marque como pago quando acertar com ela.${semValor > 0 ? ` ${semValor} modelo(s) sem valor lançado.` : ''}
      </div>
      ${aPagar.length ? `
      <table class="mdl-pg-tab" style="width:100%">
        <tbody>
          ${aPagar.map(p => `<tr>
            <td style="text-align:left;font-weight:600;cursor:pointer" onclick="mdlAbrirDetalhe(${p.id})">${esc(p.title || '(sem nome)')}${tipoTag(p)}
              ${p.pg.estado === 'valor-mudou' ? `<div style="font-size:10px;color:#b45309;font-weight:700">
                <i class="ti ti-alert-triangle"></i> pago ${esc(dia(p.pg.em))} por R$ ${esc(p.pg.valorPago)} — o valor mudou desde então</div>` : ''}
            </td>
            <td style="text-align:right;font-weight:700;width:100px">${mdlBRL(p.num)}</td>
            <td style="text-align:right;width:80px">
              <button class="btn-primary" style="font-size:10px;padding:3px 8px;background:#16a34a;border-color:#16a34a;white-space:nowrap"
                onclick="mdlMarcarPago(${p.id},'${p.tipo}')"><i class="ti ti-check"></i> paguei</button>
            </td></tr>`).join('')}
        </tbody>
      </table>` : `<div style="font-size:12px;color:#16a34a;font-weight:600;padding:6px 0">
        <i class="ti ti-circle-check"></i> Nada em aberto com a modelista.</div>`}
      ${jaPago.length ? `
      <details style="margin-top:8px" ${mdlJaAcertadoAberto ? 'open' : ''} ontoggle="mdlJaAcertadoAberto = this.open">
        <summary style="font-size:11px;font-weight:700;color:var(--text-ter);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px;cursor:pointer;user-select:none">Já acertado
          <span style="font-weight:600;text-transform:none;letter-spacing:0"> · ${jaPago.length} modelo${jaPago.length > 1 ? 's' : ''} · ${mdlBRL(totalPago)}</span>
        </summary>
        <table class="mdl-pg-tab" style="width:100%">
          <tbody>
            ${jaPago.map(p => `<tr style="opacity:.75">
              <td style="text-align:left;cursor:pointer" onclick="mdlAbrirDetalhe(${p.id})">${esc(p.title || '(sem nome)')}${tipoTag(p)}
                <span style="font-size:10px;color:var(--text-ter)"> · pago em ${esc(dia(p.pg.em))}</span></td>
              <td style="text-align:right;width:100px">${mdlBRL(p.num)}</td>
              <td style="text-align:right;width:80px">
                <button class="btn-outline" style="font-size:10px;padding:3px 8px;white-space:nowrap"
                  onclick="mdlDesmarcarPago(${p.id},'${p.tipo}')" title="Desfazer a marcação de pago">desfazer</button>
              </td></tr>`).join('')}
          </tbody>
        </table>
      </details>` : ''}
      ${ilegiveis.length ? `<div style="font-size:11px;color:#b45309;margin-top:8px">
        <i class="ti ti-alert-triangle"></i> ${ilegiveis.length} valor(es) que não dá para somar
        (${ilegiveis.map(p => esc(p.title) + ' (' + p.tipo + '): "' + esc(p.valor) + '"').join(' · ')}) — ficaram de fora do total.</div>` : ''}`}
    </div>`;
}

// Lista da MODELAGEM separada por CATEGORIA, cada uma com seta para abrir/fechar
// (07/10/2026, pedido da Bárbara: com ~50 pastas a grade virou uma parede). Categoria
// escrita de jeitos diferentes no cadastro ("Vestido" e "Vestidos", "macaquinho") cai no
// mesmo grupo: a chave ignora caixa, acento e o "s" do plural. Começa tudo fechado; a
// busca abre sozinha as categorias que têm resultado. Quais estão abertas fica só neste
// navegador (localStorage), é conveniência de quem está olhando.
//
// PILOTO À PARTE (mesmo dia): quem ainda está em pilotagem vai para o grupo "Em piloto", no
// topo. Quem decide é a CONFECÇÃO (ehPiloto: grupo PILOTOS e não aprovado), não a categoria
// digitada na MODELAGEM, porque aprovar pelo botão "Aprovar piloto" não mexe na categoria
// daqui. O projeto é ligado ao modelo pelo vínculo salvo ou pelo nome (moldeAuto, o mesmo
// do botão Molde). Projeto sem modelo ligado usa a categoria "Pilotos" como antes.
// Aprovado e ainda com categoria "Pilotos", ele aparece no grupo da coleção para onde foi.
const MDL_CAT_ABERTAS_KEY = 'mdl-cat-abertas';
const MDL_PILOTO_CHAVE = '!piloto';
const mdlCatChave = c => chaveCor(c || '').replace(/s$/, '') || '~';

// projectId → chave do modelo na CONFECÇÃO
function mdlModeloDosProjetos(projetos) {
  const mapa = {};
  const vinc = moldeVinculos();
  // Conjuntos por último: "Calça Básica Moletom" tem que ligar na calça, não no conjunto que a contém
  const chaves = Object.keys(MODELOS).sort((a, b) => a.startsWith('conjunto-') - b.startsWith('conjunto-'));
  chaves.forEach(key => {
    const nome = (loadLocal('vc:' + key) || {}).nome || MODELOS[key].nome;
    const pr = vinc[key]
      ? projetos.find(m => String(m.id) === String(vinc[key]))
      : moldeAuto(nome, projetos);
    if (pr && !mapa[pr.id]) mapa[pr.id] = key;
  });
  return mapa;
}

// Grupo da lista: '!piloto' para quem está em pilotagem; senão a categoria do projeto.
function mdlGrupoDoProjeto(p, modeloDe) {
  const key = modeloDe[p.id];
  const catPiloto = mdlCatChave(p.category) === 'piloto';
  if (key ? ehPiloto(key) : catPiloto) return { chave: MDL_PILOTO_CHAVE, nome: 'Em piloto' };
  // Categoria "Pilotos" de quem já foi aprovado, ou categoria em branco: usa o grupo da CONFECÇÃO
  if ((catPiloto || !(p.category || '').trim()) && key) {
    const g = estruturaEfetiva().find(x => x.titulo !== 'PILOTOS' && x.modelos.includes(key));
    if (g) {
      const nome = g.titulo.charAt(0) + g.titulo.slice(1).toLowerCase();
      return { chave: mdlCatChave(nome), nome };
    }
  }
  return { chave: mdlCatChave(p.category), nome: (p.category || '').trim() || 'Sem categoria' };
}
function mdlCatAbertas() {
  try { return JSON.parse(localStorage.getItem(MDL_CAT_ABERTAS_KEY) || '{}') || {}; } catch (_) { return {}; }
}
function mdlAlternarCategoria(chave) {
  const ab = mdlCatAbertas();
  if (ab[chave]) delete ab[chave]; else ab[chave] = 1;
  try { localStorage.setItem(MDL_CAT_ABERTAS_KEY, JSON.stringify(ab)); } catch (_) {}
  mdlRenderLista();
}

// Faixa da ETAPA no topo do cartão, no mesmo formato da faixa de PENDÊNCIA (07/10/2026,
// pedido da Bárbara): a etapa do modelo ligado na CONFECÇÃO (leva 1; sem ela, a 2ª leva).
const MDL_FAIXA_ETAPA = {
  'Comprando tecido': ['#a8844f', 'COMPRANDO TECIDO'],
  'Em corte':         ['#7C3AED', 'EM CORTE'],
  'Em costura':       ['#0891b2', 'EM COSTURA'],
  'Prova piloto':     ['#b45309', 'PROVA PILOTO'],
};
function mdlFaixaEtapaHtml(key) {
  if (!key) return '';
  const saved = loadLocal('vc:' + key) || {};
  const leva2 = !saved.status && !!saved.status2;
  const leva3 = !saved.status && !saved.status2 && !!saved.status3;
  const status = saved.status || saved.status2 || saved.status3 || '';
  const at = leva3 ? saved.status3_at : leva2 ? saved.status2_at : saved.status_at;
  const def = MDL_FAIXA_ETAPA[status];
  if (!def) return '';
  const dias = at ? Math.floor((Date.now() - new Date(at).getTime()) / 86400000) : null;
  const ha = dias === null ? '' : dias <= 0 ? ' · HOJE' : ` · ${dias} ${dias === 1 ? 'DIA' : 'DIAS'}`;
  return `<div style="background:${def[0]};color:#fff;font-size:8px;font-weight:700;letter-spacing:0.03em;text-align:center;padding:2px 6px">${leva3 ? '3ª LEVA ' : leva2 ? '2ª LEVA ' : ''}${def[1]}${ha}</div>`;
}

function mdlCardHtml(p, modeloDe) {
  const thumb = p.croquiKey
    ? `<img src="/api/modelagem-storage?key=${encodeURIComponent(p.croquiKey)}" style="width:100%;height:100%;object-fit:contain" loading="lazy">`
    : `<i class="ti ti-folder" style="font-size:38px;color:var(--gold)"></i>`;
  const audacesIcon = p.temAudaces ? ' · <i class="ti ti-file-check" style="color:#16a34a"></i>' : '';
  const totalPendencias = (p.alteracoesPendentes || 0); // grade destaca só alterações/ajustes no projeto
  const faixaPendencia = totalPendencias > 0
    ? `<div style="background:#dc2626;color:#fff;font-size:8px;font-weight:700;letter-spacing:0.03em;text-align:center;padding:2px 6px"><i class="ti ti-alert-triangle"></i> ${totalPendencias} PENDÊNCIA${totalPendencias > 1 ? 'S' : ''}</div>`
    : '';
  return `
    <div class="card" style="padding:0;cursor:pointer;overflow:hidden" onclick="mdlAbrirDetalhe(${p.id})">
      ${faixaPendencia}
      ${mdlFaixaEtapaHtml((modeloDe || {})[p.id])}
      <div style="position:relative;aspect-ratio:4/5;background:${p.croquiKey ? '#fff' : '#f5f0e8'};display:flex;align-items:center;justify-content:center">
        ${thumb}
      </div>
      <div style="padding:10px 12px">
        <div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.title}</div>
        <div style="font-size:11px;color:var(--text-ter);margin-top:2px">${p.category || '—'}${audacesIcon}</div>
      </div>
    </div>`;
}

function mdlRenderLista() {
  mdlRenderTotalModelista();
  // O card MODELOS SEM MEDIDAS saiu a pedido da Bárbara (07/10/2026). O semMedidas da
  // API continua valendo para o resumo do que falta antes de publicar o produto.
  const grid = document.getElementById('mdl-grid');
  const busca = (document.getElementById('mdl-busca').value || '').toLowerCase().trim();
  const nPend = p => (p.alteracoesPendentes || 0); // grade destaca só alterações/ajustes no projeto (consumo e pendências antigas não contam)
  const lista = mdlProjetos
    .filter(p => !busca || (p.title || '').toLowerCase().includes(busca))
    .sort((a, b) => nPend(b) - nPend(a)); // com pendência primeiro (empate mantém a ordem original)
  if (!lista.length) {
    grid.innerHTML = '<div style="color:var(--text-ter);font-size:13px;padding:20px">Nenhum modelo encontrado.</div>';
    return;
  }
  // Agrupa; o nome exibido é o da grafia mais usada no grupo (empate: a com maiúscula)
  const grupos = new Map();
  const modeloDe = mdlModeloDosProjetos(mdlProjetos);
  lista.forEach(p => {
    const { chave: k, nome } = mdlGrupoDoProjeto(p, modeloDe);
    if (!grupos.has(k)) grupos.set(k, { chave: k, itens: [], nomes: {} });
    const g = grupos.get(k);
    g.itens.push(p);
    g.nomes[nome] = (g.nomes[nome] || 0) + 1;
  });
  const nomeDe = g => {
    const n = Object.entries(g.nomes)
      .sort((a, b) => b[1] - a[1] || (a[0][0] === a[0][0].toUpperCase() ? -1 : 1))[0][0];
    return n.charAt(0).toUpperCase() + n.slice(1);
  };
  // Categoria com pendência primeiro (pedido da Bárbara, 07/10/2026); dentro de cada bloco,
  // Em piloto no topo, Sem categoria no fim, o resto em ordem alfabética
  const temPend = g => g.itens.some(p => nPend(p) > 0) ? 0 : 1;
  const peso = g => g.chave === MDL_PILOTO_CHAVE ? -1 : g.chave === '~' ? 1 : 0;
  const ordem = [...grupos.values()].sort((a, b) =>
    temPend(a) - temPend(b) || peso(a) - peso(b) || nomeDe(a).localeCompare(nomeDe(b), 'pt-BR'));
  const abertas = mdlCatAbertas();
  grid.innerHTML = ordem.map(g => {
    const nome = nomeDe(g);
    const aberta = !!busca || !!abertas[g.chave];
    const pend = g.itens.reduce((t, p) => t + nPend(p), 0);
    const chaveJs = g.chave.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
    const piloto = g.chave === MDL_PILOTO_CHAVE;
    return `
      <div style="margin-bottom:10px${piloto ? ';padding-bottom:10px;border-bottom:2px dashed var(--border)' : ''}">
        <div onclick="mdlAlternarCategoria('${chaveJs}')" style="display:flex;align-items:center;gap:10px;cursor:pointer;user-select:none;padding:10px 14px;background:${piloto ? 'rgba(180,83,9,0.08)' : 'var(--surface)'};border:1px solid ${piloto ? '#b45309' : 'var(--border)'};border-radius:10px">
          <i class="ti ti-chevron-${aberta ? 'down' : 'right'}" style="font-size:18px;color:${piloto ? '#b45309' : 'var(--gold-dark)'}"></i>
          <span style="font-weight:700;font-size:14px${piloto ? ';color:#b45309' : ''}">${piloto ? '<i class="ti ti-flask"></i> ' : ''}${moldeEsc(nome)}</span>
          <span style="font-size:12px;color:var(--text-ter)">${g.itens.length} ${g.itens.length === 1 ? 'modelo' : 'modelos'}</span>
          ${pend ? `<span style="margin-left:auto;background:#dc2626;color:#fff;font-size:10px;font-weight:700;border-radius:4px;padding:2px 7px"><i class="ti ti-alert-triangle"></i> ${pend} PENDÊNCIA${pend > 1 ? 'S' : ''}</span>` : ''}
        </div>
        ${aberta ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px;margin:12px 0 16px">
          ${g.itens.map(p => mdlCardHtml(p, modeloDe)).join('')}
        </div>` : ''}
      </div>`;
  }).join('');
}

async function mdlNovoModelo() {
  const title = prompt('Nome do novo modelo:');
  if (!title || !title.trim()) return;
  const category = prompt('Categoria (opcional, ex.: Vestido, Conjunto...):') || null;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'criar', title: title.trim(), category }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlCarregarLista();
    mdlAbrirDetalhe(data.projeto.id);
  } catch (e) {
    alert('Erro ao criar modelo: ' + e.message);
  }
}

function mdlVoltarLista() {
  mdlProjetoAtual = null;
  document.getElementById('mdl-detalhe').style.display = 'none';
  document.getElementById('mdl-lista').style.display = '';
  mdlRenderLista(); // recalcula o total a pagar com o valor que acabou de ser lançado
}

async function mdlAbrirDetalhe(id) {
  document.getElementById('mdl-lista').style.display = 'none';
  document.getElementById('mdl-detalhe').style.display = '';
  // Excluir modelo é da dona: a modelista nem vê o botão (e o servidor nega a ação).
  const btnExcluir = document.getElementById('mdl-btn-excluir');
  if (btnExcluir) btnExcluir.style.display = ehPerfilModelagem() ? 'none' : '';
  document.getElementById('mdl-det-titulo').textContent = 'Carregando...';
  document.getElementById('mdl-det-body').innerHTML = '';
  try {
    const res = await fetch('/api/modelagem-projeto?id=' + id);
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    mdlProjetoAtual = data;
    mdlRenderDetalhe();
  } catch (e) {
    document.getElementById('mdl-det-titulo').textContent = 'Erro';
    document.getElementById('mdl-det-body').innerHTML = `<div style="color:#dc2626;font-size:13px">${e.message}</div>`;
  }
}

// Imagem em tela cheia por cima de tudo; fecha no clique, no X ou no Esc.
function mdlAmpliarImagem(src) {
  document.getElementById('mdl-img-ampliada')?.remove();
  const ov = document.createElement('div');
  ov.id = 'mdl-img-ampliada';
  ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;padding:16px;cursor:zoom-out';
  ov.innerHTML = `<img src="${src}" style="max-width:100%;max-height:100%;object-fit:contain;background:#fff;border-radius:6px">
    <button title="Fechar" style="position:absolute;top:12px;right:12px;width:36px;height:36px;border:none;border-radius:50%;background:rgba(255,255,255,0.9);color:#111;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center"><i class="ti ti-x"></i></button>`;
  const fechar = () => { ov.remove(); document.removeEventListener('keydown', esc); };
  const esc = e => { if (e.key === 'Escape') fechar(); };
  ov.addEventListener('click', fechar);
  document.addEventListener('keydown', esc);
  document.body.appendChild(ov);
}

// Etapa do modelo na CONFECÇÃO, no topo do detalhe da MODELAGEM (07/10/2026, pedido da
// Bárbara): abrindo a pasta do piloto, ela vê na hora se a peça está comprando tecido, no
// corte ou na costura, sem trocar de aba. O projeto é ligado ao modelo do mesmo jeito que
// a lista (vínculo salvo ou nome). Projeto sem modelo ligado não mostra nada.
const MDL_ETAPA_COR = {
  'Comprando tecido': ['var(--gold-dark)', 'rgba(196,168,130,0.20)'],
  'Em corte':         ['#7C3AED', 'rgba(124,58,237,0.12)'],
  'Em costura':       ['#0891b2', 'rgba(8,145,178,0.12)'],
  'Prova piloto':     ['#b45309', 'rgba(180,83,9,0.12)'],
};
function mdlEtapaHtml(projeto) {
  const lista = (mdlProjetos && mdlProjetos.length) ? mdlProjetos : [projeto];
  const key = mdlModeloDosProjetos(lista)[projeto.id];
  if (!key) return '';
  const saved = loadLocal('vc:' + key) || {};
  const pill = (txt, cor, bg) => `<span style="font-size:12px;font-weight:700;letter-spacing:.03em;background:${bg};color:${cor};border-radius:6px;padding:4px 10px;white-space:nowrap">${txt}</span>`;
  const etapa = (status, at, prefixo) => {
    const [cor, bg] = MDL_ETAPA_COR[status] || ['var(--text-sec)', 'rgba(0,0,0,0.05)'];
    const dias = at ? Math.floor((Date.now() - new Date(at).getTime()) / 86400000) : null;
    const ha = dias === null ? '' : dias <= 0 ? ' · desde hoje' : ` · há ${dias} ${dias === 1 ? 'dia' : 'dias'}`;
    return pill(`${prefixo}${moldeEsc(status.toUpperCase())}${ha}`, cor, bg);
  };
  const partes = [];
  if (ehPiloto(key)) partes.push(pill('PILOTO', '#b45309', 'rgba(180,83,9,0.12)'));
  if (saved.status) partes.push(etapa(saved.status, saved.status_at, ''));
  if (saved.status2) partes.push(etapa(saved.status2, saved.status2_at, '2ª LEVA: '));
  if (saved.status3) partes.push(etapa(saved.status3, saved.status3_at, '3ª LEVA: '));
  if (!saved.status && !saved.status2 && !saved.status3) partes.push(pill('SEM ETAPA NA PRODUÇÃO', 'var(--text-ter)', 'rgba(0,0,0,0.05)'));
  return partes.join('');
}

function mdlRenderDetalhe() {
  const d = mdlProjetoAtual;
  if (!d) return;
  document.getElementById('mdl-det-titulo').textContent = d.projeto.title;
  const etapaEl = document.getElementById('mdl-det-etapa');
  if (etapaEl) etapaEl.innerHTML = mdlEtapaHtml(d.projeto);

  const btnRemoverImg = (tipo, fileId) => `
    <button onclick="mdlRemoverArquivo(${d.projeto.id},'${tipo}',${fileId})" title="Remover" style="position:absolute;top:3px;right:3px;width:15px;height:15px;border:none;border-radius:50%;background:rgba(0,0,0,0.55);color:#fff;font-size:9px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0"><i class="ti ti-x"></i></button>`;

  // Croqui na miniatura (170px) não dá para ler detalhe de costura: lupa no canto e clique
  // na imagem abrem em tela cheia.
  const btnAmpliarImg = src => `
    <button onclick="event.stopPropagation();mdlAmpliarImagem('${src}')" title="Ampliar" style="position:absolute;top:3px;left:3px;width:24px;height:24px;border:none;border-radius:50%;background:rgba(0,0,0,0.55);color:#fff;font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0"><i class="ti ti-zoom-in"></i></button>`;

  const croquisHtml = (d.croquis || []).map(c => `
    <div style="position:relative">
      <img src="/api/modelagem-storage?key=${encodeURIComponent(c.fileKey)}" onclick="mdlAmpliarImagem(this.src)" style="width:100%;max-height:170px;object-fit:contain;border-radius:8px;border:1px solid var(--border);background:#fafafa;cursor:zoom-in">
      ${btnAmpliarImg('/api/modelagem-storage?key=' + encodeURIComponent(c.fileKey))}
      ${btnRemoverImg('croqui', c.id)}
    </div>`
  ).join('') || '<div style="color:var(--text-ter);font-size:12px">Nenhum croqui ainda.</div>';

  const fotosHtml = (d.fotos || []).map(f => `
    <div style="position:relative">
      <img src="/api/modelagem-storage?key=${encodeURIComponent(f.fileKey)}" style="width:100%;max-height:170px;object-fit:contain;border-radius:8px;border:1px solid var(--border);background:#fff">
      ${btnRemoverImg('foto', f.id)}
    </div>`
  ).join('') || '<div style="color:var(--text-ter);font-size:12px">Nenhuma foto ainda.</div>';

  // Versão do arquivo da Audaces pela DATA de envio: o mais antigo é V1, o seguinte V2…
  // (a modelista reenvia o mesmo arquivo com o mesmo nome — sem isso não dá para saber
  //  qual é o atual). A lista continua com o mais recente no topo, marcado como ATUAL.
  // O Postgres devolve o createdAt SEM fuso ("2026-08-03T16:52:28.9") e o valor é UTC —
  // sem o 'Z' o navegador leria como hora local e mostraria 3h a mais (e o dia errado
  // em upload feito à noite). Por isso o Z é acrescentado quando não vem fuso na string.
  const dataUpload = iso => {
    if (!iso) return null;
    const s = String(iso);
    const t = new Date(/([zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : s + 'Z');
    return isNaN(t.getTime()) ? null : t;
  };
  const audacesPorData = [...(d.audaces || [])].sort((a, b) => {
    const ta = dataUpload(a.createdAt), tb = dataUpload(b.createdAt);
    return ((ta ? ta.getTime() : 0) - (tb ? tb.getTime() : 0)) || (a.id - b.id);
  });
  const versaoAudaces = new Map(audacesPorData.map((a, i) => [a.id, i + 1]));
  const totalAudaces = audacesPorData.length;
  // Data + hora: os dois arquivos costumam ser do mesmo dia, então só a data não separa as versões.
  const dataCurta = iso => {
    const t = dataUpload(iso);
    return t ? `${t.toLocaleDateString('pt-BR')} ${t.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '';
  };
  // Dois envios no mesmo minuto (acontece ao reenviar em seguida) mostrariam a mesma hora —
  // nesse caso, e só nele, o rótulo ganha os segundos para as versões ficarem distinguíveis.
  const rotuloBase = new Map(audacesPorData.map(a => [a.id, dataCurta(a.createdAt)]));
  const rotulosRepetidos = new Set();
  const jaVistos = new Set();
  for (const r of rotuloBase.values()) {
    if (!r) continue;
    if (jaVistos.has(r)) rotulosRepetidos.add(r);
    jaVistos.add(r);
  }
  const rotuloData = a => {
    const base = rotuloBase.get(a.id);
    if (!base || !rotulosRepetidos.has(base)) return base;
    const t = dataUpload(a.createdAt);
    return `${t.toLocaleDateString('pt-BR')} ${t.toLocaleTimeString('pt-BR')}`;
  };
  const audacesHtml = audacesPorData.slice().reverse().map(a => {
    const v = versaoAudaces.get(a.id);
    const atual = v === totalAudaces;
    const dt = rotuloData(a);
    const selo = `<span title="${atual ? 'versão mais recente' : 'versão anterior'}" style="font-size:10px;font-weight:700;border-radius:4px;padding:1px 6px;white-space:nowrap;${atual ? 'background:var(--gold-dark);color:#fff' : 'background:rgba(0,0,0,.06);color:var(--text-ter)'}">V${v}</span>`;
    return `
    <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px${atual ? '' : ';opacity:.65'}">
      <i class="ti ti-file-type-xls" style="color:var(--gold-dark)"></i>
      ${selo}
      <a href="/api/modelagem-storage?key=${encodeURIComponent(a.fileKey)}" target="_blank" style="font-size:12px;color:inherit;text-decoration:none;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${a.name}</a>
      ${dt ? `<span style="font-size:10px;color:var(--text-ter);white-space:nowrap">${dt}</span>` : ''}
      <i class="ti ti-trash" onclick="mdlRemoverArquivo(${d.projeto.id},'audaces',${a.id})" title="Remover arquivo" style="cursor:pointer;color:#dc2626;font-size:15px"></i>
    </div>`;
  }).join('') || '<div style="color:var(--text-ter);font-size:12px">Nenhum arquivo da Audaces ainda.</div>';

  const faixaAlertaCard = texto => `<div style="background:#dc2626;color:#fff;font-size:10px;font-weight:700;letter-spacing:0.03em;text-align:center;padding:4px 6px;margin:-12px -16px 10px"><i class="ti ti-alert-triangle"></i> ${texto}</div>`;

  const consumo = d.consumo || {};
  const temLargura = !!(consumo.larguraTecido || '').trim();
  const temConsumoPeca = !!(consumo.consumoPorPeca || '').trim();
  const consumoFaltando = !temLargura || !temConsumoPeca; // pendência se faltar qualquer campo essencial
  const consumoTexto = (!temLargura && !temConsumoPeca) ? 'NÃO PREENCHIDO' : 'INCOMPLETO';
  const valorAjuste = (d.projeto.valorAjuste || '').trim();
  // medidas da peça: JSON em texto na coluna `medidas` ({ Busto: {PP:'88', ...}, __obs:'' })
  let medidas = {};
  try { medidas = d.projeto.medidas ? JSON.parse(d.projeto.medidas) : {}; } catch (_) { medidas = {}; }
  const alteracoes = d.alteracoes || [];
  const alteracoesHtml = alteracoes.length ? alteracoes.map(a => `
    <div style="display:flex;align-items:flex-start;gap:8px;padding:8px 0;border-bottom:1px solid var(--border)">
      <input type="checkbox" ${a.status === 'done' ? 'checked' : ''} onchange="mdlToggleAlteracao(${a.id})" style="margin-top:3px">
      <div style="flex:1">
        <div style="font-size:12px;${a.status === 'done' ? 'text-decoration:line-through;color:var(--text-ter)' : ''}">${a.description}</div>
        <div style="font-size:10px;color:var(--text-ter);margin-top:2px">${a.version} · ${new Date(a.createdAt).toLocaleDateString('pt-BR')}</div>
      </div>
      <i class="ti ti-pencil" onclick="mdlEditAlteracao(${a.id})" style="cursor:pointer;color:var(--text-ter);font-size:14px;margin-top:2px" title="Editar"></i>
    </div>`).join('') : '<div style="color:var(--text-ter);font-size:12px">Nenhuma alteração registrada.</div>';

  document.getElementById('mdl-det-body').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px">
      <div class="card">
        ${consumoFaltando ? faixaAlertaCard(consumoTexto) : ''}
        <div class="card-header"><div class="card-title"><i class="ti ti-ruler-2"></i> CONSUMO DO MODELO</div></div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <label style="font-size:11px;color:var(--text-sec)">Largura do tecido
            <input id="mdl-consumo-largura" value="${consumo.larguraTecido || ''}" placeholder="ex.: 1,40m" style="width:100%;margin-top:3px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px">
          </label>
          <label style="font-size:11px;color:var(--text-sec)">Consumo por peça
            <input id="mdl-consumo-peca" value="${consumo.consumoPorPeca || ''}" placeholder="ex.: 1,80m" style="width:100%;margin-top:3px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px">
          </label>
          <label style="font-size:11px;color:var(--text-sec)">Observações
            <textarea id="mdl-consumo-obs" rows="2" style="width:100%;margin-top:3px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;resize:vertical">${consumo.observacoes || ''}</textarea>
          </label>
          <button class="btn-primary" style="font-size:12px;padding:8px;align-self:flex-start" onclick="mdlSalvarConsumo(${d.projeto.id})"><i class="ti ti-device-floppy"></i> Salvar consumo</button>
        </div>
      </div>

      <div class="card">
        ${alteracoes.filter(a => a.status === 'pending').length > 0 ? faixaAlertaCard(`${alteracoes.filter(a => a.status === 'pending').length} EM ABERTO`) : ''}
        <div class="card-header"><div class="card-title"><i class="ti ti-list-details"></i> ALTERAÇÕES NO PROJETO</div></div>
        <div style="max-height:220px;overflow-y:auto;margin-bottom:10px">${alteracoesHtml}</div>
        <div style="display:flex;gap:6px">
          <input id="mdl-nova-alteracao" placeholder="Descrever alteração..." style="flex:1;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px" onkeydown="if(event.key==='Enter')mdlAddAlteracao(${d.projeto.id})">
          <button class="btn-primary" style="font-size:12px;padding:7px 12px" onclick="mdlAddAlteracao(${d.projeto.id})"><i class="ti ti-plus"></i></button>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title"><i class="ti ti-cash"></i> VALOR DA MODELISTA</div></div>
        ${mdlBlocoValorHtml(mdlComAjuste(d.projeto), 'molde')}
        <div style="border-top:1px dashed var(--border);margin:12px 0"></div>
        ${mdlBlocoValorHtml(mdlComAjuste(d.projeto), 'ajuste')}
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title"><i class="ti ti-camera"></i> FOTO DO MODELO</div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(95px,1fr));gap:8px;margin-bottom:10px">${fotosHtml}</div>
        <label class="btn-outline" style="font-size:12px;padding:7px 12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <i class="ti ti-upload"></i> Enviar foto
          <input type="file" accept="image/*" style="display:none" onchange="mdlUpload(${d.projeto.id},'foto',this)">
        </label>
      </div>

      <div class="card">
        ${!(d.croquis || []).length ? faixaAlertaCard('NÃO PREENCHIDO') : ''}
        <div class="card-header"><div class="card-title"><i class="ti ti-photo"></i> CROQUI</div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(95px,1fr));gap:8px;margin-bottom:10px">${croquisHtml}</div>
        <label class="btn-outline" style="font-size:12px;padding:7px 12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <i class="ti ti-upload"></i> Enviar croqui
          <input type="file" accept="image/*" style="display:none" onchange="mdlUpload(${d.projeto.id},'croqui',this)">
        </label>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title"><i class="ti ti-file-type-xls"></i> ARQUIVO DA AUDACES</div></div>
        <div style="margin-bottom:10px">${audacesHtml}</div>
        <label class="btn-outline" style="font-size:12px;padding:7px 12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <i class="ti ti-upload"></i> Enviar arquivo
          <input type="file" style="display:none" onchange="mdlUpload(${d.projeto.id},'audaces',this)">
        </label>
      </div>

      <div class="card" style="grid-column:1/-1">
        <div class="card-header"><div class="card-title"><i class="ti ti-ruler-measure"></i> MEDIDAS DA PEÇA</div></div>
        <div style="font-size:10px;color:var(--text-ter);margin-bottom:8px">Medida da peça pronta, em cm. O nome de cada linha é livre — escreva o que essa peça precisa.</div>
        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr>
                <th style="text-align:left;padding:4px 6px;font-size:10px;color:var(--text-sec);width:22%;min-width:150px">Medida</th>
                ${MDL_TAMANHOS.map(t => `<th style="padding:4px 3px;font-size:10px;color:var(--text-sec)">${t}</th>`).join('')}
                <th style="width:24px"></th>
              </tr>
            </thead>
            <tbody id="mdl-medidas-tbody">
              ${mdlLinhasMedidaHtml(d.projeto.id, medidas)}
            </tbody>
          </table>
        </div>
        <button class="btn-outline" style="font-size:11px;padding:5px 10px;align-self:flex-start;margin-top:6px" onclick="mdlAddLinhaMedida(${d.projeto.id})"><i class="ti ti-plus"></i> Adicionar linha</button>
        <label style="font-size:11px;color:var(--text-sec);display:block;margin-top:8px">Observações da modelagem
          <textarea id="mdl-medidas-obs" rows="2" style="width:100%;margin-top:3px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;resize:vertical">${(medidas.__obs || '').toString()}</textarea>
        </label>
        <button class="btn-primary" style="font-size:12px;padding:8px;align-self:flex-start;margin-top:8px" onclick="mdlSalvarMedidas(${d.projeto.id})"><i class="ti ti-device-floppy"></i> Salvar medidas</button>
      </div>

      ${mdlCardLojaHtml(d.projeto, medidas)}

    </div>`;
}

// ─── TABELA DE MEDIDAS NA LOJA ───────────────────────────────────────────────
// O vínculo modelo → produto(s) da Shopify mora em vc_modelos (mesma tabela chave-valor
// dos pagamentos), e não numa coluna nova: não precisa mexer no banco e o histórico de
// versões cobre de graça.
//
// É uma LISTA de produtos de propósito: cada modelo costuma ter o produto unificado e os
// produtos antigos por cor, que continuam ativos por causa dos anúncios — a tabela tem de
// ir para todos eles, senão quem chega pelo anúncio antigo não vê medida nenhuma.
const MDL_LOJA_KEY = 'modelagem-produtos';

function mdlProdutosLoja() {
  const d = loadLocal('vc:' + MDL_LOJA_KEY);
  return (d && typeof d === 'object' && d.vinculos) ? d.vinculos : {};
}

function mdlProdutosDoModelo(id) {
  const v = mdlProdutosLoja()[String(id)];
  return Array.isArray(v) ? v : [];
}

// Lê a nuvem antes de gravar: o vínculo pode ter sido feito no outro computador, e
// gravar o mapa local por cima apagaria aquele. Leitura que falha não vira gravação.
async function mdlGravarProdutosLoja(id, lista) {
  const naNuvem = await carregarNuvem(MDL_LOJA_KEY);
  if (naNuvem === undefined) { alert('Não consegui ler a nuvem agora — nada foi alterado. Tente de novo.'); return false; }
  const vinculos = { ...((naNuvem && naNuvem.vinculos) || {}), ...mdlProdutosLoja() };
  if (lista.length) vinculos[String(id)] = lista; else delete vinculos[String(id)];
  const dados = { vinculos };
  saveLocal('vc:' + MDL_LOJA_KEY, dados);
  await salvarNuvem(MDL_LOJA_KEY, dados);
  showSaved();
  return true;
}

function mdlCardLojaHtml(projeto, medidas) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const linhas = mdlMedidasParaLinhas(medidas);
  const vinculados = mdlProdutosDoModelo(projeto.id);
  const podePublicar = linhas.length > 0 && vinculados.length > 0;
  return `
      <div class="card" style="grid-column:1/-1">
        ${!linhas.length ? '<div style="background:#b45309;color:#fff;font-size:10px;font-weight:700;letter-spacing:0.03em;text-align:center;padding:4px 6px;margin:-12px -16px 10px"><i class="ti ti-alert-triangle"></i> SEM MEDIDAS PARA PUBLICAR</div>' : ''}
        <div class="card-header">
          <div class="card-title"><i class="ti ti-building-store"></i> TABELA DE MEDIDAS NA LOJA</div>
          <span style="font-size:11px;font-weight:700;color:var(--text-sec)">${vinculados.length} produto${vinculados.length === 1 ? '' : 's'} vinculado${vinculados.length === 1 ? '' : 's'}</span>
        </div>
        <div style="font-size:11px;color:var(--text-sec);margin-bottom:10px">
          Publica a tabela acima na descrição do produto na Shopify. O texto de venda que já
          está lá não é tocado — só o bloco da tabela entra ou é trocado. Vincule também os
          produtos antigos por cor, que continuam recebendo tráfego de anúncio.
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
          ${vinculados.length ? vinculados.map(v => `
            <span style="display:inline-flex;align-items:center;gap:6px;border:1px solid var(--border);border-radius:14px;padding:4px 10px;font-size:11px">
              ${esc(v.title)}
              <i class="ti ti-x" title="Desvincular" style="cursor:pointer;color:#dc2626" onclick="mdlDesvincularProduto(${projeto.id},'${esc(v.id)}')"></i>
            </span>`).join('') : '<span style="font-size:11px;color:var(--text-ter)">Nenhum produto vinculado ainda.</span>'}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
          <input id="mdl-loja-busca" value="${esc(projeto.title || '')}" placeholder="Buscar produto na loja pelo título..."
            onkeydown="if(event.key==='Enter')mdlBuscarProdutosLoja(${projeto.id})"
            style="flex:1;min-width:200px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px">
          <button class="btn-outline" style="font-size:12px;padding:7px 12px" onclick="mdlBuscarProdutosLoja(${projeto.id})"><i class="ti ti-search"></i> Buscar na loja</button>
        </div>
        <div id="mdl-loja-res" style="margin-bottom:10px"></div>
        <button class="btn-primary" ${podePublicar ? '' : 'disabled'}
          style="font-size:12px;padding:8px;align-self:flex-start;background:#16a34a;border-color:#16a34a${podePublicar ? '' : ';opacity:.45;cursor:not-allowed'}"
          onclick="mdlPublicarMedidas(${projeto.id})"><i class="ti ti-upload"></i> Publicar medidas na loja</button>
      </div>`;
}

// { Comprimento: {PP:'113cm'} } → [{ nome:'Comprimento', valores:{...} }], só o que está preenchido.
function mdlMedidasParaLinhas(medidas) {
  return Object.keys(medidas || {})
    .filter(k => k !== '__obs')
    .map(nome => ({ nome, valores: medidas[nome] || {} }))
    .filter(l => Object.values(l.valores).some(v => (v || '').toString().trim()));
}

async function mdlBuscarProdutosLoja(idProjeto) {
  const box = document.getElementById('mdl-loja-res');
  const q = (document.getElementById('mdl-loja-busca') || {}).value || '';
  if (!box) return;
  if (!q.trim()) { box.innerHTML = '<div style="font-size:11px;color:var(--text-ter)">Digite parte do título do produto.</div>'; return; }
  box.innerHTML = '<div style="font-size:11px;color:var(--text-ter)">Buscando na loja…</div>';
  try {
    const res = await fetch('/api/shopify-medidas?q=' + encodeURIComponent(q.trim()));
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
    const jaTem = new Set(mdlProdutosDoModelo(idProjeto).map(v => String(v.id)));
    const produtos = data.produtos || [];
    if (!produtos.length) { box.innerHTML = '<div style="font-size:11px;color:var(--text-ter)">Nenhum produto com esse título.</div>'; return; }
    box.innerHTML = `
      <div style="border:1px solid var(--border);border-radius:8px;max-height:230px;overflow-y:auto">
        ${produtos.map(pr => `
          <div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--border);font-size:12px">
            <div style="flex:1">${esc(pr.title)}
              <span style="font-size:10px;color:var(--text-ter)"> · ${esc(pr.status)}${pr.temTabela ? ' · já tem tabela' : ''}</span>
            </div>
            ${jaTem.has(String(pr.id))
              ? '<span style="font-size:10px;color:#16a34a;font-weight:700">vinculado</span>'
              : `<button class="btn-outline" style="font-size:10px;padding:4px 8px" onclick="mdlVincularProduto(${idProjeto},'${esc(pr.id)}','${esc(pr.title).replace(/'/g, "&#39;")}')">vincular</button>`}
          </div>`).join('')}
      </div>`;
  } catch (e) {
    box.innerHTML = '<div style="font-size:11px;color:#dc2626">Erro ao buscar: ' + e.message + '</div>';
  }
}

async function mdlVincularProduto(idProjeto, produtoId, title) {
  const lista = mdlProdutosDoModelo(idProjeto);
  if (lista.some(v => String(v.id) === String(produtoId))) return;
  if (!await mdlGravarProdutosLoja(idProjeto, [...lista, { id: String(produtoId), title }])) return;
  mdlRenderDetalhe();
}

async function mdlDesvincularProduto(idProjeto, produtoId) {
  const lista = mdlProdutosDoModelo(idProjeto).filter(v => String(v.id) !== String(produtoId));
  if (!await mdlGravarProdutosLoja(idProjeto, lista)) return;
  mdlRenderDetalhe();
}

// Publica em dois tempos: primeiro o dry-run (que devolve o que mudaria em cada produto),
// depois, só com o OK na tela, a gravação. Descrição de produto no ar é o que a cliente lê
// na hora de escolher o tamanho — não pode ser trocada por um clique sem confirmação.
async function mdlPublicarMedidas(idProjeto) {
  const proj = (mdlProjetoAtual && mdlProjetoAtual.projeto) || {};
  let medidas = {};
  try { medidas = proj.medidas ? JSON.parse(proj.medidas) : {}; } catch (_) { medidas = {}; }
  const linhas = mdlMedidasParaLinhas(medidas);
  const vinculados = mdlProdutosDoModelo(idProjeto);
  if (!linhas.length) { alert('Preencha e salve as medidas antes de publicar.'); return; }
  if (!vinculados.length) { alert('Vincule ao menos um produto da loja antes de publicar.'); return; }
  const corpo = { produtoIds: vinculados.map(v => v.id), linhas, tamanhos: MDL_TAMANHOS };
  try {
    const prev = await fetch('/api/shopify-medidas', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    }).then(r => r.json());
    if (prev.erro) throw new Error(prev.erro);
    const resumo = (prev.resultados || []).map(r => '- ' + (r.erro ? r.title + ': ' + r.erro : r.title + ' — ' + r.acao)).join('\n');
    if (!confirm('Vai gravar a tabela de medidas na descrição destes produtos:\n\n' + resumo
      + '\n\nO texto de venda continua igual. Confirmar?')) return;
    const res = await fetch('/api/shopify-medidas?apply=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    }).then(r => r.json());
    if (res.erro) throw new Error(res.erro);
    const falhas = (res.resultados || []).filter(r => r.resultado !== 'aplicado');
    alert(falhas.length
      ? 'Publicado com problema em ' + falhas.length + ' produto(s):\n' + falhas.map(r => '- ' + (r.title || r.id) + ': ' + (r.erro || r.resultado)).join('\n')
      : 'Tabela publicada em ' + (res.resultados || []).length + ' produto(s).');
  } catch (e) {
    alert('Erro ao publicar medidas: ' + e.message);
  }
}

async function mdlSalvarConsumo(id) {
  const larguraTecido = document.getElementById('mdl-consumo-largura').value.trim();
  const consumoPorPeca = document.getElementById('mdl-consumo-peca').value.trim();
  const observacoes = document.getElementById('mdl-consumo-obs').value.trim();
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'consumo', larguraTecido, consumoPorPeca, observacoes }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    showSaved();
  } catch (e) {
    alert('Erro ao salvar consumo: ' + e.message);
  }
}

// Medidas da peça — colunas do card MEDIDAS DA PEÇA.
// O NOME de cada linha é digitado pela modelista (não há mais lista fixa de Busto/Cintura/…):
// cada peça precisa de medidas diferentes. O dado continua guardado por nome
// ({ 'Busto': {PP:'88'}, __obs:'' }), então o que já estava preenchido continua aparecendo.
const MDL_TAMANHOS = ['PP', 'P', 'M', 'G', 'GG', 'G1'];
const MDL_LINHAS_NOVAS = 8; // linhas em branco quando o projeto ainda não tem medida nenhuma
const MDL_LINHAS_EXTRA = 3; // linhas em branco no fim, para continuar preenchendo

function mdlLinhaMedidaHtml(idProjeto, nome, valores) {
  const esc = v => (v == null ? '' : String(v)).replace(/"/g, '&quot;');
  const val = t => esc((valores || {})[t] || '');
  return `
    <tr>
      <td style="padding:3px 6px">
        <input class="mdl-medida-nome" value="${esc(nome)}" placeholder="nome da medida"
          onkeydown="if(event.key==='Enter')mdlSalvarMedidas(${idProjeto})"
          style="width:100%;min-width:110px;padding:5px 6px;border:1px solid var(--border);border-radius:5px;font-size:12px;font-weight:600">
      </td>
      ${MDL_TAMANHOS.map(t => `<td style="padding:2px 3px">
        <input data-tam="${t}" value="${val(t)}"
          onkeydown="if(event.key==='Enter')mdlSalvarMedidas(${idProjeto})"
          style="width:100%;min-width:44px;padding:5px 4px;border:1px solid var(--border);border-radius:5px;font-size:12px;text-align:center">
      </td>`).join('')}
      <td style="padding:2px 3px;text-align:center">
        <button onclick="mdlRemoverLinhaMedida(this)" title="remover esta linha"
          style="background:none;border:none;cursor:pointer;color:var(--text-ter);font-size:15px;line-height:1">×</button>
      </td>
    </tr>`;
}

function mdlLinhasMedidaHtml(idProjeto, medidas) {
  const nomes = Object.keys(medidas || {}).filter(k => k !== '__obs');
  const vazias = nomes.length ? MDL_LINHAS_EXTRA : MDL_LINHAS_NOVAS;
  return [
    ...nomes.map(n => mdlLinhaMedidaHtml(idProjeto, n, medidas[n])),
    ...Array.from({ length: vazias }, () => mdlLinhaMedidaHtml(idProjeto, '', {})),
  ].join('');
}

function mdlAddLinhaMedida(idProjeto) {
  const tbody = document.getElementById('mdl-medidas-tbody');
  if (!tbody) return;
  tbody.insertAdjacentHTML('beforeend', mdlLinhaMedidaHtml(idProjeto, '', {}));
  const inp = tbody.querySelector('tr:last-child .mdl-medida-nome');
  if (inp) inp.focus();
}

// Só tira a linha da tela; o que some do JSON é gravado no próximo "Salvar medidas".
function mdlRemoverLinhaMedida(btn) {
  const tr = btn.closest('tr');
  if (tr) tr.remove();
}

async function mdlSalvarMedidas(id) {
  const medidas = {};
  const semNome = [];
  const repetidos = [];
  document.querySelectorAll('#mdl-medidas-tbody tr').forEach((tr, i) => {
    const nome = (tr.querySelector('.mdl-medida-nome') || {}).value || '';
    const valores = {};
    tr.querySelectorAll('input[data-tam]').forEach(inp => {
      const v = inp.value.trim();
      if (v) valores[inp.dataset.tam] = v;
    });
    const temValor = Object.keys(valores).length > 0;
    const nomeLimpo = nome.trim();
    if (!nomeLimpo) { if (temValor) semNome.push(i + 1); return; } // linha em branco: ignora
    if (medidas[nomeLimpo]) { repetidos.push(nomeLimpo); return; }
    if (temValor) medidas[nomeLimpo] = valores;
  });
  // Valor digitado sem nome de medida seria perdido em silêncio — avisa e não grava.
  if (semNome.length) { alert('Dê um nome à medida da linha ' + semNome.join(', ') + ' antes de salvar.'); return; }
  if (repetidos.length) { alert('Há duas linhas com o mesmo nome: ' + [...new Set(repetidos)].join(', ') + '. Renomeie uma delas.'); return; }
  const obs = (document.getElementById('mdl-medidas-obs') || {}).value || '';
  if (obs.trim()) medidas.__obs = obs.trim();
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'medidas', medidas }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    if (mdlProjetoAtual && mdlProjetoAtual.projeto) {
      mdlProjetoAtual.projeto.medidas = JSON.stringify(medidas);
      mdlRenderDetalhe();
    }
    showSaved();
  } catch (e) {
    alert('Erro ao salvar medidas: ' + e.message);
  }
}

// Um bloco do card VALOR DA MODELISTA: valor, selo de pago e botões. tipo 'molde' | 'ajuste'.
function mdlBlocoValorHtml(p, tipo) {
  const aj = tipo === 'ajuste';
  const valor = ((aj ? p.valorAjuste2 : p.valorAjuste) || '').trim();
  const pg = mdlStatusPagamento(p, mdlPagos(), aj ? 'ajuste' : undefined);
  const selo = valor === '' ? ''
    : pg.estado === 'pago' ? `<span style="font-size:10px;background:rgba(22,163,74,.15);color:#16a34a;border-radius:4px;padding:2px 8px;font-weight:700"><i class="ti ti-check"></i> PAGO EM ${new Date(pg.em).toLocaleDateString('pt-BR')}</span>`
    : pg.estado === 'valor-mudou' ? `<span style="font-size:10px;background:rgba(217,119,6,.15);color:#b45309;border-radius:4px;padding:2px 8px;font-weight:700"><i class="ti ti-alert-triangle"></i> VALOR MUDOU DEPOIS DO PAGAMENTO</span>`
    : '';
  const inputId = aj ? 'mdl-valor-ajuste2' : 'mdl-valor-ajuste';
  const salvar = aj ? `mdlSalvarValorAjuste2(${p.id})` : `mdlSalvarValorAjuste(${p.id})`;
  const tipoArg = aj ? `,'ajuste'` : '';
  return `<div style="display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span style="font-size:11px;font-weight:700;letter-spacing:.04em;color:var(--text-sec)">${aj ? 'VALOR DO AJUSTE' : 'VALOR DO MOLDE'}</span>${selo}
      </div>
      <div style="font-size:11px;color:var(--text-ter)">${aj ? 'Cobrado pela modelista para ajustar o molde depois da prova' : 'Cobrado pela modelista para fazer o molde'}</div>
      <div style="display:flex;align-items:center;gap:6px">
        <span style="font-size:14px;color:var(--text-sec);font-weight:600">R$</span>
        <input id="${inputId}" value="${valor.replace(/"/g, '&quot;')}" placeholder="ex.: 50,00" onkeydown="if(event.key==='Enter')${salvar}" style="flex:1;padding:7px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px">
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn-primary" style="font-size:12px;padding:7px 10px" onclick="${salvar}"><i class="ti ti-device-floppy"></i> Salvar valor</button>
        ${valor === '' ? '' : (pg.estado === 'pago'
          ? `<button class="btn-outline" style="font-size:12px;padding:7px 10px" onclick="mdlDesmarcarPago(${p.id}${tipoArg})">desfazer pagamento</button>`
          : `<button class="btn-primary" style="font-size:12px;padding:7px 10px;background:#16a34a;border-color:#16a34a" onclick="mdlMarcarPago(${p.id}${tipoArg})"><i class="ti ti-check"></i> Marcar como pago</button>`)}
      </div>
    </div>`;
}

// Valor do AJUSTE: lê a nuvem antes de gravar (o outro aparelho pode ter lançado o ajuste de
// outro modelo nesse meio tempo) e sem leitura não grava.
async function mdlSalvarValorAjuste2(id) {
  const valor = document.getElementById('mdl-valor-ajuste2').value.trim();
  const naNuvem = await carregarNuvem(MDL_AJUSTES_KEY);
  if (naNuvem === undefined) { alert('Não consegui ler a nuvem agora, nada foi salvo. Tente de novo.'); return; }
  const valores = { ...((naNuvem && naNuvem.valores) || {}) };
  if (valor) valores[String(id)] = valor; else delete valores[String(id)];
  const dados = { valores };
  saveLocal('vc:' + MDL_AJUSTES_KEY, dados);
  await salvarNuvem(MDL_AJUSTES_KEY, dados);
  if (mdlProjetoAtual && mdlProjetoAtual.projeto && mdlProjetoAtual.projeto.id === id) mdlRenderDetalhe();
  mdlRenderTotalModelista();
  showSaved();
}

async function mdlSalvarValorAjuste(id) {
  const valorAjuste = document.getElementById('mdl-valor-ajuste').value.trim();
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'valor-ajuste', valorAjuste }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    if (mdlProjetoAtual && mdlProjetoAtual.projeto) { mdlProjetoAtual.projeto.valorAjuste = valorAjuste; mdlRenderDetalhe(); }
    // mantém a listagem em dia para o total a pagar não ficar defasado até o próximo carregamento
    const naLista = (mdlProjetos || []).find(p => p.id === id);
    if (naLista) naLista.valorAjuste = valorAjuste;
    showSaved();
  } catch (e) {
    alert('Erro ao salvar valor: ' + e.message);
  }
}

async function mdlAddAlteracao(id) {
  const input = document.getElementById('mdl-nova-alteracao');
  const description = input.value.trim();
  if (!description) return;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'alteracao-add', description }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    input.value = '';
    await mdlAbrirDetalhe(id);
    mdlCarregarLista(); // atualiza badge de pendências na grid
  } catch (e) {
    alert('Erro ao adicionar alteração: ' + e.message);
  }
}

async function mdlToggleAlteracao(alteracaoId) {
  const id = mdlProjetoAtual.projeto.id;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'alteracao-toggle', alteracaoId }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
    mdlCarregarLista();
  } catch (e) {
    alert('Erro ao atualizar alteração: ' + e.message);
  }
}

async function mdlAddPendencia(id) {
  const input = document.getElementById('mdl-nova-pendencia');
  const description = input.value.trim();
  if (!description) return;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'pendencia-add', description }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    input.value = '';
    await mdlAbrirDetalhe(id);
    mdlCarregarLista(); // atualiza a faixa de pendências na grid
  } catch (e) {
    alert('Erro ao adicionar pendência: ' + e.message);
  }
}

async function mdlTogglePendencia(pendenciaId) {
  const id = mdlProjetoAtual.projeto.id;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'pendencia-toggle', pendenciaId }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
    mdlCarregarLista();
  } catch (e) {
    alert('Erro ao atualizar pendência: ' + e.message);
  }
}

async function mdlEditAlteracao(alteracaoId) {
  const id = mdlProjetoAtual.projeto.id;
  const atual = (mdlProjetoAtual.alteracoes || []).find(a => a.id === alteracaoId);
  const nova = prompt('Editar alteração:', atual ? atual.description : '');
  if (nova === null || !nova.trim() || nova.trim() === (atual && atual.description)) return;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'alteracao-edit', alteracaoId, description: nova.trim() }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
  } catch (e) {
    alert('Erro ao editar alteração: ' + e.message);
  }
}

async function mdlEditPendencia(pendenciaId) {
  const id = mdlProjetoAtual.projeto.id;
  const atual = (mdlProjetoAtual.pendencias || []).find(p => p.id === pendenciaId);
  const nova = prompt('Editar pendência:', atual ? atual.description : '');
  if (nova === null || !nova.trim() || nova.trim() === (atual && atual.description)) return;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'pendencia-edit', pendenciaId, description: nova.trim() }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
  } catch (e) {
    alert('Erro ao editar pendência: ' + e.message);
  }
}

async function mdlUpload(id, tipo, inputEl) {
  const file = inputEl.files[0];
  if (!file) return;
  const form = new FormData();
  form.append('projectId', id);
  form.append('tipo', tipo);
  form.append('file', file);
  try {
    const res = await fetch('/api/modelagem-upload', { method: 'POST', body: form });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
    mdlCarregarLista();
  } catch (e) {
    alert('Erro ao enviar arquivo: ' + e.message);
  } finally {
    inputEl.value = '';
  }
}

async function mdlRemoverArquivo(id, tipo, fileId) {
  const nomes = { foto: 'esta foto', croqui: 'este croqui', audaces: 'este arquivo' };
  if (!confirm(`Remover ${nomes[tipo] || 'este arquivo'}? Esta ação não pode ser desfeita.`)) return;
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, acao: 'arquivo-remover', tipo, fileId }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    await mdlAbrirDetalhe(id);
    mdlCarregarLista();
  } catch (e) {
    alert('Erro ao remover: ' + e.message);
  }
}

// Exclui o modelo inteiro. É a única ação da aba que não dá para desfazer: leva junto croquis,
// fotos, arquivos da Audaces, medidas, consumo, alterações e pendências, e nada disso existe em
// outro lugar (o croqui e o .adsx da modelista só estão aqui). Por isso, além do confirm() com o
// inventário do que vai embora, pede o nome digitado — confirm() sozinho é um "OK" no automático.
async function mdlExcluirModelo() {
  const d = mdlProjetoAtual;
  if (!d || !d.projeto) return;
  if (ehPerfilModelagem()) return; // o botão já fica escondido; aqui é o segundo freio
  const titulo = d.projeto.title || '(sem nome)';
  const conta = (arr, um, muitos) => (arr || []).length ? `${arr.length} ${arr.length > 1 ? muitos : um}` : null;
  const naLista = (mdlProjetos || []).find(p => p.id === d.projeto.id);
  const itens = [
    conta(d.croquis, 'croqui', 'croquis'),
    conta(d.fotos, 'foto', 'fotos'),
    conta(d.audaces, 'arquivo da Audaces', 'arquivos da Audaces'),
    conta(d.alteracoes, 'alteração', 'alterações'),
    conta(d.pendencias, 'pendência', 'pendências'),
    d.consumo ? 'o consumo de tecido' : null,
    // quem decide se a medida está preenchida é o `semMedidas` do /api/modelagem-list —
    // linha em branco salva por engano não conta como tabela de medidas nem lá nem aqui
    (naLista && !naLista.semMedidas) ? 'a tabela de medidas' : null,
  ].filter(Boolean);
  const resumo = itens.length ? `\n\nVai apagar junto: ${itens.join(', ')}.` : '';
  if (!confirm(`Excluir o modelo "${titulo}"?${resumo}\n\nEsta ação NÃO pode ser desfeita.`)) return;
  const digitado = prompt(`Para confirmar, digite o nome do modelo:\n\n${titulo}`);
  if (digitado === null) return; // cancelou
  if (digitado.trim().toLowerCase() !== titulo.trim().toLowerCase()) {
    alert('O nome não confere — nada foi excluído.');
    return;
  }
  try {
    const res = await fetch('/api/modelagem-projeto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: d.projeto.id, acao: 'projeto-excluir' }),
    });
    const data = await res.json();
    if (data.erro) throw new Error(data.erro);
    // O acerto com a modelista mora fora do Supabase da modelagem (`modelagem-pagos`, por id).
    // Sem limpar aqui sobra um pagamento apontando para modelo que não existe mais.
    const pagos = { ...mdlPagos() };
    if (pagos[String(d.projeto.id)] || pagos['ajuste:' + d.projeto.id]) {
      delete pagos[String(d.projeto.id)];
      delete pagos['ajuste:' + d.projeto.id];
      const dados = { pagos };
      saveLocal('vc:' + MDL_PAGOS_KEY, dados);
      await salvarNuvem(MDL_PAGOS_KEY, dados);
    }
    // tira da lista em memória antes de voltar, senão a grade pisca com o card já apagado
    mdlProjetos = (mdlProjetos || []).filter(p => p.id !== d.projeto.id);
    mdlVoltarLista();
    await mdlCarregarLista();
  } catch (e) {
    alert('Erro ao excluir modelo: ' + e.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────

// 1. Monta sidebar e restaura tela pelo hash da URL (ou abre dashboard)
// Tudo isto só roda DEPOIS de alguém passar pelo cadeado — inclusive a leitura da
// nuvem, que antes acontecia com a tela ainda em branco.
let _appIniciado = false;

function iniciarApp() {
  if (_appIniciado) return;
  _appIniciado = true;

const _hashKey = location.hash.replace('#', '');
const _ESPECIAIS = { confeccao: '__confeccao__', precos: '__precos__', financeiro: '__financeiro__', trafego: '__trafego__', notas: '__notas__', fluxo: '__fluxo__', atendimento: '__atendimento__', trocas: '__trocas__', frete: '__frete__', modelagem: '__modelagem__', corte: '__corte__', costura: '__costura__' };
modeloAtual = _ESPECIAIS[_hashKey] || ((_hashKey && MODELOS[_hashKey]) ? _hashKey : '__dashboard__');
// Perfis de oficina não escolhem tela: entram direto na aba deles e ficam nela
if (ehPerfilCorte())     modeloAtual = '__corte__';
if (ehPerfilCostura())   modeloAtual = '__costura__';
if (ehPerfilModelagem()) modeloAtual = '__modelagem__';
// #macacao-amplo na URL não pode furar o cadeado da confecção
if (MODELOS[modeloAtual] && !confLiberada()) modeloAtual = '__confeccao__';
buildSidebar();

if (modeloAtual === '__confeccao__') {
  abrirConfeccao(null);
} else if (modeloAtual === '__corte__') {
  abrirCorte(null);
} else if (modeloAtual === '__costura__') {
  abrirCostura(null);
} else if (modeloAtual === '__precos__') {
  abrirPrecos(null); // restaura a aba Precificação após F5 (mantém o gate de senha)
} else if (modeloAtual === '__financeiro__') {
  abrirFinanceiro(null); // restaura a aba Financeiro após F5
} else if (modeloAtual === '__trafego__') {
  abrirTrafego(null); // restaura a aba Tráfego após F5
} else if (modeloAtual === '__notas__') {
  abrirNotas(null); // restaura a aba Notas fiscais após F5
} else if (modeloAtual === '__fluxo__') {
  abrirFluxo(null); // restaura a aba Fluxo de Caixa após F5
} else if (modeloAtual === '__atendimento__') {
  abrirAtendimento(null); // restaura a aba Atendimento após F5
} else if (modeloAtual === '__trocas__') {
  abrirTrocas(null); // restaura a aba Trocas após F5
} else if (modeloAtual === '__frete__') {
  abrirFrete(null); // restaura a aba Frete após F5
} else if (modeloAtual === '__modelagem__') {
  abrirModelagem(null); // restaura a aba Modelagem após F5
} else if (modeloAtual === '__dashboard__') {
  document.getElementById('tabs-modelo').style.display = 'none';
} else {
  document.getElementById('tabs-modelo').style.display = '';
  document.getElementById('topbar-actions').style.display = '';
  showTab('producao');
}

// 2. Sincroniza todos os modelos da nuvem → depois carrega Shopify e renderiza
const _renderInicial = () => {
  if (modeloAtual === '__corte__') renderCorte();
  else if (modeloAtual === '__costura__') renderCostura();
  else if (modeloAtual === '__confeccao__') { if (confLiberada()) renderConfeccao(); }
  else if (modeloAtual === '__dashboard__') renderDashboard();
  else if (modeloAtual === '__precos__') { if (sessionStorage.getItem('fin-ok') === '1') renderPrecos(); }
  else if (modeloAtual === '__financeiro__') { if (sessionStorage.getItem('fin-ok') === '1') renderFinanceiro(); }
  else if (modeloAtual === '__trafego__') { if (sessionStorage.getItem('fin-ok') === '1') trafCarregarFrame(); }
  else if (modeloAtual === '__notas__') { if (sessionStorage.getItem('fin-ok') === '1') notasCarregarFrame(); }
  else if (modeloAtual === '__fluxo__') { if (sessionStorage.getItem('fin-ok') === '1') renderFluxo(); }
  else if (modeloAtual === '__atendimento__') { if (sessionStorage.getItem('fin-ok') === '1') atdShowSub(ATD_SUB_INICIAL); }
  else if (modeloAtual === '__trocas__') { if (sessionStorage.getItem('fin-ok') === '1') trcAtualizar(); }
  else if (modeloAtual === '__frete__') { if (sessionStorage.getItem('fin-ok') === '1') frtCarregarMes(); }
  else if (modeloAtual === '__modelagem__') { if (sessionStorage.getItem('mdl-ok') === '1') mdlCarregarLista(); }
  else renderModelo(modeloAtual);
};
waAvisoIniciar(); // clientes esperando a equipe no WhatsApp (número no menu ATENDIMENTO e som)
carregarTodosNuvem().then(() => carregarPedidosShopify()).then(async () => {
  // Baixa de estoque dos pedidos que a Shopify já processou (inclusive o atraso de hoje).
  // Os perfis de oficina não mexem em estoque: eles só leem fichas.
  if (!ehPerfilDeUmaAba()) await baixaImediataDeProcessados().catch(() => {});

  _renderInicial();
  if (!ehPerfilDeUmaAba()) verificarAvisosStatus();
  crtSincronizarPrioridade().catch(() => {}); // solta: a ordem do corte não segura a tela
  cstFatSincronizar().catch(() => {});
  crtFatSincronizar().catch(() => {}); // idem para as levas que saíram do corte        // idem: fecha o valor das levas que saíram da costura
}).catch(() => {
  _renderInicial();
  if (!ehPerfilOficina()) verificarAvisosStatus();
});

// 3. Atualiza pedidos Shopify automaticamente a cada 1 minuto
setInterval(() => {
  carregarPedidosShopify().then(async () => {
    // Baixa de estoque na hora: se algum pedido foi processado desde o ciclo anterior,
    // a peça sai do estoque agora, não às 16h. Oficina e modelagem nunca dão baixa.
    if (!ehPerfilDeUmaAba()) await baixaImediataDeProcessados().catch(() => {});
    crtSincronizarPrioridade().catch(() => {}); // recalcula a ordem do corte e grava se mudou
    crtArquivarConcluidas().catch(() => {});    // leva que saiu do corte vira histórico
    cstFatSincronizar().catch(() => {});
  crtFatSincronizar().catch(() => {}); // idem para as levas que saíram do corte        // leva que saiu da costura vira valor a pagar
    if (modeloAtual === '__corte__') renderCorte(); // só leitura desde 18/08: nada digitado para perder
    else if (modeloAtual === '__costura__') renderCostura(); // só leitura: nada digitado para perder
      else if (modeloAtual === '__dashboard__') renderDashboard();
    else if (modeloAtual === '__confeccao__' && confLiberada()) renderConfeccao(); // atualiza os selos de etapa do catálogo
    // MESMA proteção do ciclo de 15s (sincronizarNuvem): prod2Editado e cfgEditado também
    // seguram o redesenho. Faltavam os dois aqui, e o ciclo de 1 minuto repintava a tela no
    // meio da edição: o STATUS escolhido no dropdown voltava para o valor salvo, e o save
    // seguinte gravava esse valor velho — era isto que mandava a leva da costura de volta
    // para o corte (relatado em 01/09/2026).
    else renderModeloSeOcioso(); // só modelos reais e só com a tela ociosa
  }).catch(() => {});
}, 1 * 60 * 1000);

// 3a. Tempo de liberação (card do painel): na abertura e a cada 30 min
carregarTempoLiberacao();
setInterval(carregarTempoLiberacao, TL_INTERVALO);

// 3a'. Card HOJE (tráfego, ROAS, faturamento): na abertura e a cada 5 min
carregarDiaHoje();
setInterval(carregarDiaHoje, DIA_INTERVALO);

// 3b. Sincroniza estoque/produção entre dispositivos a cada 15 segundos (rede de segurança do realtime)
setInterval(() => { sincronizarNuvem(); }, 15 * 1000);

// 3c. Sincroniza IMEDIATAMENTE ao voltar para o app/aba (celular: ao desbloquear/voltar pra aba).
// Navegadores móveis pausam os timers em segundo plano, então isto garante dados frescos na volta.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { sincronizarNuvem(); checarVersaoNova(); checarSessao(); }
});
window.addEventListener('focus', () => sincronizarNuvem());
window.addEventListener('pageshow', () => sincronizarNuvem());

// 3d. Confere se a sessão ainda vale ao voltar para o app. O cookie dura 12h; no celular a
// aba fica aberta muito mais que isso, e o Supabase (estoque/produção) continua atualizando
// sem sessão. Sem esta checagem a tela ficava metade nova, metade de ontem — sem avisar.
async function checarSessao() {
  if (_sessaoAvisada) return;
  try {
    const r = await fetch('/api/sessao', { cache: 'no-store' });
    if (r.status === 401) sessaoExpirou();
  } catch (_) {}          // sem rede não é sessão vencida: a faixa de pedidos já cobre isso
}

} // fim de iniciarApp()

// Quem manda é o cookie de sessão, não o localStorage: um aparelho que "já entrou" mas
// está com a sessão vencida precisa ver o cadeado de novo, senão o app carrega a tela
// toda e cada chamada de API morre em 401. O localStorage vira só um espelho do perfil,
// que ehPerfilCorte()/ehPerfilCostura() leem de forma síncrona durante a montagem da tela.
(async () => {
  let perfil = null;
  try {
    const r = await fetch('/api/sessao');
    if (r.ok) perfil = (await r.json()).perfil;
  } catch (e) {}
  if (perfil) {
    try { localStorage.setItem(PERFIL_KEY, perfil); } catch (e) {}
    aplicarPerfil(perfil);
    iniciarApp();
  } else {
    try { localStorage.removeItem(PERFIL_KEY); } catch (e) {}
    setTimeout(() => document.getElementById('app-gate-senha')?.focus(), 100);
  }
})();

// ─── AVISO DE VERSÃO NOVA ────────────────────────────────────────────────────
// Aba deixada aberta continua rodando o JS antigo depois de um deploy — e um
// clique em Recalcular grava conta velha por cima do dado certo (aconteceu em
// 28/07/2026). Aqui a página compara a versão que ELA carregou com a que está no
// servidor e avisa. Fonte da verdade: o ?v= do index.html, que já é bumpado a cada
// deploy — sem arquivo de versão separado para esquecer de atualizar.
const APP_VERSAO = ((document.querySelector('script[src*="main.js"]') || {}).src || '').match(/[?&]v=(\d+)/)?.[1] || '';
// _versaoAvisada é declarado lá no topo do arquivo (a baixa de estoque consulta antes daqui)

async function checarVersaoNova() {
  if (_versaoAvisada || !APP_VERSAO) return;
  try {
    const res = await fetch('/?_v=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    _versaoChecadaEm = Date.now();
    const m = (await res.text()).match(/main\.js\?v=(\d+)/);
    if (m && m[1] !== APP_VERSAO) { _versaoAvisada = true; mostrarFaixaVersaoNova(m[1]); recarregarQuandoOcioso(); }
  } catch (_) {}
}

// A faixa sozinha não bastava: em 09/11/2026, 20 minutos depois da correção das cores, uma
// tela com o código velho continuava aberta e gravou a Blusa Boho e a Calça Boho do jeito
// antigo (cor nova sumindo, "Preta" apagando a linha do Preto com 1 peça no estoque). Agora
// a página recarrega sozinha assim que fica parada: nada digitado esperando, nenhuma
// gravação na fila e nenhum campo com o cursor dentro (para não engolir o que ela digita).
function telaOciosaParaRecarregar() {
  if (estEditado || prodEditado || prod2Editado || prod3Editado || cfgEditado || statusTocado) return false;
  if (_gravacoesPendentes.size || _mesclagensPendentes.size) return false;
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'button') return false;
  return true;
}
let _recarregaTimer = null;
function recarregarQuandoOcioso() {
  if (_recarregaTimer) return;
  _recarregaTimer = setInterval(() => {
    if (!telaOciosaParaRecarregar()) return;
    clearInterval(_recarregaTimer);
    location.reload();
  }, 3000);
}

function mostrarFaixaVersaoNova(versaoNova) {
  if (document.getElementById('faixa-versao')) return;
  const el = document.createElement('div');
  el.id = 'faixa-versao';
  el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#dc2626;color:#fff;' +
    'padding:12px 16px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;' +
    'font-size:14px;font-weight:600;box-shadow:0 2px 12px rgba(0,0,0,.3)';
  el.innerHTML =
    '<span><i class="ti ti-alert-triangle"></i> Esta página está desatualizada — o sistema foi atualizado. ' +
    'Recarregue ANTES de mexer em produção ou estoque, senão os cálculos saem errados.</span>' +
    '<button id="btn-versao-reload" style="background:#fff;color:#dc2626;border:0;border-radius:6px;' +
    'padding:7px 16px;font-weight:700;font-size:13px;cursor:pointer">Recarregar agora</button>';
  document.body.appendChild(el);
  document.body.style.paddingTop = el.offsetHeight + 'px';
  document.getElementById('btn-versao-reload').onclick = () => {
    // salva o que estiver pendente antes de recarregar (não perde digitação)
    try { if ((estEditado || prodEditado || cfgEditado) && modeloAtual !== '__dashboard__') salvarModelo(); } catch (_) {}
    location.reload();
  };
  console.warn('[Vista Conecte] versão carregada:', APP_VERSAO, '· versão no servidor:', versaoNova);
}

setInterval(checarVersaoNova, 60 * 1000);   // 1x por minuto
checarVersaoNova();

// 4. Baixa de estoque: não existe mais horário marcado — ver baixaImediataDeProcessados,
// que roda junto com cada atualização de pedidos (startup, ciclo de 1 min e após processar).

// Resincroniza alturas ao redimensionar janela
// Força save ao fechar/atualizar página se houver edições pendentes
window.addEventListener('beforeunload', () => {
  if ((estEditado || prodEditado || cfgEditado) && modeloAtual !== '__dashboard__') {
    clearTimeout(saveTimer);
    salvarModelo();
  }
});

window.addEventListener('resize', () => {
  clearTimeout(window._syncTimer);
  window._syncTimer = setTimeout(syncRowHeights, 80);
});

// 4. CDN Supabase (realtime) carrega em segundo plano via onload
