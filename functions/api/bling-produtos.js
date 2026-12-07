/**
 * /api/bling-produtos: NCM nos produtos do Bling (14/10/2026).
 *
 * Por que existe: o gerar-nfe do Bling recusa a nota quando o produto não tem NCM, e nas
 * notas feitas à mão o NCM era digitado item a item, cada vez de um jeito (inclusive
 * 6309.00.10, que é roupa usada). A tabela por modelo está na memória do projeto.
 *
 * GET ?acao=ncm&id=PRODUTO&ncm=6114.30.00            → mostra o que mudaria, sem gravar
 * GET ?acao=ncm&id=PRODUTO&ncm=6114.30.00&confirmar=1 → grava SÓ se o NCM estiver vazio,
 *                                                       relê e confere que só o NCM mudou
 *
 * NCM já preenchido só é trocado com &de=<NCM atual> (decisão de 14/10/2026: 6309.00.10
 * e os códigos que não batiam com a tabela). Sem o &de, devolve 'ja-tinha'.
 *
 * GET ?acao=apagar&id=CÓPIA&manter=ORIGINAL            → confere as travas, sem apagar
 * GET ?acao=apagar&id=CÓPIA&manter=ORIGINAL&confirmar=1 → apaga a cópia e devolve o cadastro inteiro (backup)
 *
 * 07/12/2026: o Bling encheu o espaço do plano (121,2 MB de 120) e parou de emitir nota. A
 * integração da Shopify cria um produto novo, sem código, a cada venda que não reconhece:
 * 2.766 produtos, 1.696 cópias (Macacão Amplo Preto M 17 vezes). Só apaga se a cópia não tem
 * código, não é variação nem pai de variação, tem estoque zero e existe OUTRO produto com o
 * mesmo nome (o que fica).
 */
import { bling, tokenValido, json, esperar, PAUSA_MS } from '../_bling.js';

const NCM = /^\d{4}\.\d{2}\.\d{2}$/;
// Campos que não podem mudar quando só o NCM foi mexido.
const CONFERIR = ['nome', 'codigo', 'preco', 'situacao', 'formato', 'tipo', 'gtin', 'unidade', 'pesoBruto', 'pesoLiquido'];

export async function onRequestGet({ request, env }) {
  const q = new URL(request.url).searchParams;
  if ((q.get('acao') || '') === 'apagar') return apagarCopia(env, q);
  if ((q.get('acao') || '') !== 'ncm') return json({ erro: 'acao desconhecida (ncm, apagar)' }, 400);
  const id = String(q.get('id') || '');
  const ncm = String(q.get('ncm') || '');
  if (!/^\d{6,}$/.test(id)) return json({ erro: 'id do produto inválido' }, 400);
  if (!NCM.test(ncm)) return json({ erro: 'NCM no formato 0000.00.00' }, 400);
  try {
    const token = await tokenValido(env);
    const antes = (await bling(env, `/produtos/${id}`, { token })).data;
    const atual = antes && antes.tributacao ? String(antes.tributacao.ncm || '') : '';
    const base = { id, nome: antes && antes.nome, formato: antes && antes.formato, ncm_antes: atual, ncm_novo: ncm };
    if (atual === ncm) return json({ ...base, status: 'ja-estava-certo' });
    // Trocar um NCM já preenchido exige dizer QUAL era (&de=6309.00.10): assim uma rodada
    // feita com a lista velha não atropela um cadastro que alguém corrigiu à mão depois.
    if (atual && q.get('de') !== atual) return json({ ...base, status: 'ja-tinha' });
    if (q.get('confirmar') !== '1') return json({ ...base, status: 'previa' });

    // PUT com o produto inteiro como veio, só trocando o NCM: o PUT do Bling substitui o
    // cadastro, então mandar parcial apagaria o resto.
    const corpo = { ...antes, tributacao: { ...antes.tributacao, ncm } };
    delete corpo.id;
    await esperar(PAUSA_MS);
    await bling(env, `/produtos/${id}`, { method: 'PUT', body: corpo, token });

    await esperar(PAUSA_MS);
    const depois = (await bling(env, `/produtos/${id}`, { token })).data;
    // O Bling apara espaço sobrando no fim do nome ao salvar ("Calça flare marsala "): isso
    // não é mudança de cadastro, o vínculo com a Shopify é por id/código.
    const igual = (a, b) => (typeof a === 'string' && typeof b === 'string') ? a.trim() === b.trim() : JSON.stringify(a) === JSON.stringify(b);
    const mudou = CONFERIR.filter(k => !igual(antes[k], depois[k]));
    const ncmDepois = depois && depois.tributacao ? depois.tributacao.ncm : null;
    return json({ ...base, status: mudou.length ? 'gravou-mas-mudou-outra-coisa' : (ncmDepois === ncm ? 'gravado' : 'nao-gravou'), ncm_depois: ncmDepois, mudou: mudou.map(k => ({ campo: k, antes: antes[k], depois: depois[k] })) });
  } catch (e) {
    return json({ id, erro: e.message, status: 'erro' }, e.status && e.status < 500 ? e.status : 502);
  }
}

const nomeBase = n => String(n || '').trim().toLowerCase();

// Por que tudo isso antes de apagar: apagar produto no Bling não tem volta, e um produto com
// código é o que a Shopify usa pra reconhecer a venda; variação apagada quebra o produto pai.
export function travasApagar(copia, fica, saldo) {
  const motivos = [];
  if (!copia) motivos.push('cópia não encontrada');
  if (!fica) motivos.push('produto que fica não encontrado');
  if (copia && fica && String(copia.id) === String(fica.id)) motivos.push('cópia e original são o mesmo produto');
  if (copia && fica && nomeBase(copia.nome) !== nomeBase(fica.nome)) motivos.push('nomes diferentes');
  if (copia && String(copia.codigo || '').trim()) motivos.push('cópia tem código (é a que a Shopify reconhece)');
  if (copia && copia.formato !== 'S') motivos.push('cópia não é produto simples');
  if (copia && copia.variacao && (copia.variacao.produtoPai && copia.variacao.produtoPai.id)) motivos.push('cópia é variação de outro produto');
  if (copia && Array.isArray(copia.variacoes) && copia.variacoes.length) motivos.push('cópia tem variações');
  if (saldo !== 0) motivos.push('cópia tem estoque ou o saldo não foi lido (' + saldo + ')');
  return motivos;
}

async function apagarCopia(env, q) {
  const id = String(q.get('id') || ''), manter = String(q.get('manter') || '');
  if (!/^\d{6,}$/.test(id) || !/^\d{6,}$/.test(manter)) return json({ erro: 'id e manter = ids de produto' }, 400);
  try {
    const token = await tokenValido(env);
    const ler = async x => { try { return (await bling(env, `/produtos/${x}`, { token })).data; } catch (e) { if (e.status === 404) return null; throw e; } };
    const copia = await ler(id);
    await esperar(PAUSA_MS);
    const fica = await ler(manter);
    await esperar(PAUSA_MS);
    let saldo = null;
    try {
      // /estoques/saldos dá 403 (o token não tem o escopo de estoque); a lista de produtos traz o saldo
      const s = (await bling(env, `/produtos?pagina=1&limite=10&idsProdutos[]=${id}`, { token })).data;
      const achou = Array.isArray(s) ? s.find(x => String(x.id) === id) : null;
      saldo = achou ? Number((achou.estoque && achou.estoque.saldoVirtualTotal) || 0) : 'não veio na lista';
    } catch (e) { saldo = 'erro: ' + e.message; }
    const motivos = travasApagar(copia, fica, saldo);
    const base = { id, manter, nome: copia && copia.nome, saldo, motivos };
    if (motivos.length) return json({ ...base, status: 'travado' });
    if (q.get('confirmar') !== '1') return json({ ...base, status: 'previa' });
    await esperar(PAUSA_MS);
    await bling(env, `/produtos/${id}`, { method: 'DELETE', token });
    await esperar(PAUSA_MS);
    const depois = await ler(id);
    return json({ ...base, status: depois ? 'ainda-existe' : 'apagado', situacao_depois: depois && depois.situacao, backup: copia });
  } catch (e) {
    return json({ id, erro: e.message, status: 'erro' }, e.status && e.status < 500 ? e.status : 502);
  }
}
