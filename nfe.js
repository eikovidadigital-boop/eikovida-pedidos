/* =====================================================================
   NOTA FISCAL ELETRONICA (NF-e modelo 55) — modulo do administrador
   Emissor PROPRIO, sem mensalidade:
   - o app monta a nota a partir do pedido e manda para o SERVIDOR FISCAL da
     Eiko Vida (Netlify, plano gratis, pasta fiscal/ do repositorio);
   - o servidor guarda o certificado A1 cifrado, assina o XML, transmite direto
     para a SEFAZ e guarda os XML autorizados (guarda obrigatoria de 5 anos);
   - o DANFE (PDF) e gerado aqui no aparelho a partir do XML (danfe.js).
   Nenhum certificado, senha ou XML fica no Firebase nem no repositorio.
   Pedido guarda o resumo da nota em "nfe" (producao) ou "nfeH" (homologacao).
   ===================================================================== */

let fiscalCfg = {};
let nfeStatus = null;          // resposta de /api/status do servidor fiscal
let nfeOcupado = false;

const FISCAL_PADRAO = {
  natureza: "Venda de mercadoria",
  cfopDentro: "5102", cfopFora: "6102", cfopForaNaoContrib: "6108",
  cfopStDentro: "5405", cfopStFora: "6404",
  icmsSit: "102", origem: "0", pisCst: "49", cofinsCst: "49",
  modalidadeFrete: "9", presenca: "9",
  pTribAprox: "", fonteTribAprox: "IBPT", ufsSemRetencaoSt: "",
  infCompl: "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.",
  conferido: false,
  // regime normal (Lucro Presumido / Lucro Real)
  tribFederal: "presumido", icmsCst: "00", aliqInterna: "", fcp: "0", reducaoBase: "0",
  pisCstN: "01", pPIS: "0.65", pCOFINS: "3.00", excluirIcms: true,
  ibsCst: "000", cClassTrib: "000001", pIBSUF: "0.10", pIBSMun: "0.00", pCBS: "0.90",
};
const TRIB_FEDERAL = { presumido: { nome: "Lucro Presumido (cumulativo)", pPIS: "0.65", pCOFINS: "3.00" }, real: { nome: "Lucro Real (não cumulativo)", pPIS: "1.65", pCOFINS: "7.60" } };
const SIT_NORMAL = { "00": "00 - Tributada integralmente", "20": "20 - Com redução de base", "40": "40 - Isenta", "41": "41 - Não tributada", "50": "50 - Suspensão", "60": "60 - ICMS já cobrado por ST" };
const PIS_PROD = { "04": "04 - Monofásico (revenda, alíquota zero)", "06": "06 - Alíquota zero", "07": "07 - Isenta" };
const NCM_MONOFASICO = /^(3303|3304|3305|3307|3401|3402)/;
// aliquota interestadual de ICMS: importado 4%; Sul/Sudeste (menos ES) para N/NE/CO/ES 7%; demais 12%
function aliqInterestadual(ufO, ufD, origem) {
  if (["1", "2", "3", "8"].includes(String(origem))) return 4;
  const sulSudeste = ["SP", "RJ", "MG", "PR", "SC", "RS"];
  if (sulSudeste.includes(ufO) && !sulSudeste.includes(ufD)) return 7;
  return 12;
}
// situacoes de ICMS do Simples Nacional que o emissor monta sem calculo de imposto
// UFs cuja SEFAZ nao aceita destinatario contribuinte isento de IE (indIEDest=2 => rejeicao 805)
const UF_SEM_ISENTO = ["AM", "BA", "CE", "GO", "MG", "MS", "MT", "PE", "RN", "SE", "SP"];
const SIT_SIMPLES = { "102": "102 - Simples sem crédito", "103": "103 - Simples isento (faixa)", "300": "300 - Imune", "400": "400 - Não tributada", "500": "500 - ICMS já cobrado por ST" };
const SIT_ST = ["500", "60"];
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

function cfgFiscal() { return Object.assign({}, FISCAL_PADRAO, fiscalCfg || {}); }
function chaveFiscal() { return LS.get("nfe_chave", ""); }
function servidorFiscal() { return String(LS.get("nfe_servidor", "") || (fiscalCfg && fiscalCfg.servidor) || "").replace(/\/+$/, ""); }
function nfeAmb() { return (nfeStatus && nfeStatus.ambiente) || LS.get("nfe_amb", "homologacao"); }
function nfeCampo(amb) { return (amb || nfeAmb()) === "producao" ? "nfe" : "nfeH"; }
function nfeDoPedido(o, amb) { return (o && o[nfeCampo(amb)]) || null; }
function ufEmitente() { return (nfeStatus && nfeStatus.emitente && nfeStatus.emitente.uf) || LS.get("nfe_uf", "") || ""; }
function regimeNormal() { return String((nfeStatus && nfeStatus.emitente && nfeStatus.emitente.crt) || LS.get("nfe_crt", "1")) === "3"; }
function sitsRegime() { return regimeNormal() ? SIT_NORMAL : SIT_SIMPLES; }
const SERVIDOR_SUGERIDO = "https://eikovida-fiscal.netlify.app";

quandoAcesso(() => {
  try {
    db.ref("config/fiscal").on("value", (s) => {
      fiscalCfg = s.val() || {};
      LS.set("fiscal", fiscalCfg);
      if (typeof reRender === "function") reRender(["fiscal"]);
    });
  } catch (e) {}
});
try { fiscalCfg = LS.get("fiscal", {}); } catch (e) {}

/* ---------- conversa com o servidor fiscal ---------- */
async function nfeApi(caminho, opcoes) {
  const o = opcoes || {};
  const base = servidorFiscal();
  if (!base) throw new Error("Informe o endereço do servidor fiscal em Menu › Nota Fiscal");
  const ch = chaveFiscal();
  if (!ch) throw new Error("Cadastre a senha da área fiscal em Menu › Nota Fiscal");
  const init = { method: o.metodo || "GET", headers: { "x-chave-fiscal": ch }, cache: "no-store", mode: "cors" };
  if (o.corpo !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(o.corpo); }
  let r;
  try { r = await fetch(base + "/api/" + caminho, init); }
  catch (e) { throw new Error("Sem conexão com o servidor fiscal (confira a internet e o endereço do servidor)"); }
  if (o.bruto) {
    if (!r.ok) { let m = "Arquivo indisponível"; try { m = (await r.json()).erro || m; } catch (_) {} throw new Error(m); }
    return r;
  }
  let d = {};
  try { d = await r.json(); } catch (e) {
    // o Netlify corta a funcao que passa de 10 s e devolve uma pagina de erro: a nota pode ter ido
    if (o.lancarErro === false && r.status >= 500) return { ok: false, rede: true, erro: "O servidor fiscal demorou demais (HTTP " + r.status + "). Conferindo na SEFAZ…" };
    throw new Error("Resposta inválida do servidor fiscal (HTTP " + r.status + ")");
  }
  if (r.status >= 502 && !d.ok) d.rede = true;
  if (r.status === 401) throw new Error("Senha da área fiscal incorreta");
  if (r.status === 503 && d.travado) throw new Error("Servidor fiscal travado: falta a variável NFE_CHAVE no Netlify");
  if (!d.ok && o.lancarErro !== false) throw new Error(d.erro || "Erro no servidor fiscal");
  return d;
}
async function nfeAtualizarStatus(sefaz) {
  const d = await nfeApi("status" + (sefaz ? "?sefaz=1" : ""));
  nfeStatus = d; LS.set("nfe_amb", d.ambiente);
  if (d.emitente && d.emitente.uf) LS.set("nfe_uf", d.emitente.uf);
  if (d.emitente && d.emitente.crt) LS.set("nfe_crt", d.emitente.crt);
  return d;
}

/* ---------- conferencias ---------- */
function cpfOk(c) {
  c = soDig(c); if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  let s = 0; for (let i = 0; i < 9; i++) s += +c[i] * (10 - i);
  let d = (s * 10) % 11 % 10; if (d !== +c[9]) return false;
  s = 0; for (let i = 0; i < 10; i++) s += +c[i] * (11 - i);
  d = (s * 10) % 11 % 10; return d === +c[10];
}
// CNPJ alfanumerico (Receita, a partir de jul/2026): 12 letras/numeros + 2 digitos.
// Cada caractere vale o codigo ASCII menos 48 (A = 17); CNPJ so com numeros da o mesmo de sempre.
function cnpjLimpo(c) { return String(c || "").toUpperCase().replace(/[^0-9A-Z]/g, ""); }
// documento do cliente: CNPJ (com ou sem letras) ou CPF (so numeros)
function docLimpo(c) { const x = cnpjLimpo(c); return /[A-Z]/.test(x) ? x : x.replace(/\D/g, ""); }
function cnpjOk(c) {
  c = cnpjLimpo(c); if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(c) || /^(.)\1+$/.test(c)) return false;
  const calc = (n) => { let s = 0, p = 2; for (let i = n - 1; i >= 0; i--) { s += (c.charCodeAt(i) - 48) * p; p = p === 9 ? 2 : p + 1; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return calc(12) === +c[12] && calc(13) === +c[13];
}
const cent = (v) => Math.round((Number(v) || 0) * 100 + 1e-7) / 100;
function unidadeDe(p) { const u = String((p && p.embalagem) || "UN").split("/")[0].replace(/[^A-Za-z]/g, "").toUpperCase(); return (u || "UN").slice(0, 6); }
function gtinOk(g) { g = soDig(g); return [8, 12, 13, 14].includes(g.length) ? g : ""; }
// confere o digito verificador do codigo de barras (EAN/GTIN): a SEFAZ recusa codigo errado (rejeicao 611)
function gtinDvOk(g) {
  g = soDig(g); if (![8, 12, 13, 14].includes(g.length)) return false;
  const d = g.split("").map(Number), dv = d.pop(); let soma = 0;
  d.reverse().forEach((x, i) => { soma += x * (i % 2 ? 1 : 3); });
  return (10 - (soma % 10)) % 10 === dv;
}
function formaPagamento(o) {
  const f = String(o.forma || ""), c = String(o.cond || "");
  if (/esp[eé]cie|dinheiro/i.test(c)) return { cod: "01" };
  if (/pix/i.test(f) || /pix/i.test(c)) return { cod: "20" };
  if (/cart/i.test(f)) return { cod: "03" };
  if (/boleto/i.test(f)) return { cod: "15" };
  if (/voucher/i.test(f)) return { cod: "99", desc: "Voucher" };
  return { cod: "99", desc: "A combinar" };
}
// formas da NF-e (tPag) que o painel deixa escolher ao dividir o pagamento
const FORMAS_NFE = [["20", "Pix"], ["15", "Boleto"], ["03", "Cartão de crédito"], ["04", "Cartão de débito"], ["01", "Dinheiro"], ["02", "Cheque"], ["16", "Depósito bancário"], ["18", "Transferência"], ["99", "Outros"]];
// pagamento dividido guardado no pedido (nfePag: [{cod, valor}]); vale com 2 formas ou mais
function pagDividido(o) {
  const l = Array.isArray(o && o.nfePag) ? o.nfePag.filter((x) => x && x.cod) : [];
  return l.length >= 2 ? l.map((x) => ({ cod: String(x.cod).padStart(2, "0"), valor: cent(x.valor) })) : null;
}
function diasDaCondicao(cond) { return String(cond || "").split("/").map((x) => parseInt(x, 10)).filter((n) => !isNaN(n) && n >= 0 && n <= 365); }
function dataMaisDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// codigo IBGE do municipio (obrigatorio na NF-e) pela lista oficial na BrasilAPI
async function codigoIbge(cidade, uf) {
  uf = String(uf || "").toUpperCase(); if (!UFS.includes(uf) || !cidade) return "";
  let lista = LS.get("ibge_" + uf, null);
  if (!lista) {
    const r = await fetch("https://brasilapi.com.br/api/ibge/municipios/v1/" + uf + "?providers=dados-abertos-br,gov,wikipedia");
    if (!r.ok) return "";
    lista = (await r.json()).map((m) => [semAcento(m.nome), String(m.codigo_ibge)]);
    LS.set("ibge_" + uf, lista);
  }
  const alvo = semAcento(cidade);
  const achou = lista.find((m) => m[0] === alvo) || lista.find((m) => m[0].replace(/ D[AEO]S? /g, " ") === alvo.replace(/ D[AEO]S? /g, " "));
  return achou ? achou[1] : "";
}
async function garantirIbge(cli) {
  if (!cli || !cli.id || soDig(cli.ibge).length === 7 || !cli.cidade || !cli.uf) return;
  try {
    const cod = await codigoIbge(cli.cidade, cli.uf);
    if (cod) { cli.ibge = cod; if (nuvemOk()) db.ref("clientes/" + cli.id).update({ ibge: cod }); }
  } catch (e) {}
}

// monta a nota e devolve { nota, erros[], avisos[] }
function montarNota(o) {
  const erros = [], avisos = [], cfg = cfgFiscal();
  const cli = (typeof cliDoPedido === "function" ? cliDoPedido(o) : null) || {};
  const amb = nfeAmb();
  const ufEmit = ufEmitente();

  if (!o) return { erros: ["Pedido não encontrado"], avisos };
  if (/cancel/i.test(o.situacao || "")) erros.push("Pedido cancelado");
  const tipo = o.tipo || "Pedido";
  if (tipo !== "Pedido") erros.push("Pedido do tipo \"" + tipo + "\": o módulo emite só nota de venda. " + (tipo === "Orçamento" ? "Converta em pedido antes." : "Bonificação/troca precisam de CFOP próprio (fale com o contador)."));
  if (!UFS.includes(ufEmit)) erros.push("Cadastre os dados da empresa emitente em Menu › Nota Fiscal");
  if (amb === "producao" && !cfg.conferido) erros.push("Em produção: marque \"Regras conferidas pelo contador\" em Menu › Nota Fiscal");
  if (amb === "producao" && nfeStatus && !(nfeStatus.numeracao && nfeStatus.numeracao.producao && nfeStatus.numeracao.producao.proximo)) erros.push("Em produção: informe a série e o próximo número (o que vem depois do último do Bling) em Menu › Nota Fiscal › Numeração");

  // destinatario
  if (!cli.id) erros.push("Cliente sem cadastro no sistema — cadastre o cliente e vincule ao pedido");
  const doc = docLimpo(cli.cnpj);
  const ehCnpj = doc.length === 14, ehCpf = /^\d{11}$/.test(doc);
  if (!ehCnpj && !ehCpf) erros.push("Cliente sem CNPJ/CPF");
  else if (ehCnpj && !cnpjOk(doc)) erros.push("CNPJ do cliente inválido: " + cli.cnpj);
  else if (ehCpf && !cpfOk(doc)) erros.push("CPF do cliente inválido: " + cli.cnpj);
  const uf = String(cli.uf || "").trim().toUpperCase();
  const cep = soDig(cli.cep);
  if (!String(cli.endereco || "").trim()) erros.push("Cliente sem endereço (rua)");
  if (!String(cli.bairro || "").trim()) erros.push("Cliente sem bairro");
  if (!String(cli.cidade || "").trim()) erros.push("Cliente sem cidade");
  if (!UFS.includes(uf)) erros.push("Cliente sem UF válida");
  if (cep.length !== 8) erros.push("Cliente sem CEP válido");
  if (cli.cidade && UFS.includes(uf) && soDig(cli.ibge).length !== 7) erros.push("Não achei o código IBGE de \"" + cli.cidade + "/" + uf + "\" — confira o nome da cidade no cadastro");

  const ieTxt = String(cli.ie || "").trim();
  let indIE = 9, ie = "";
  if (/isent/i.test(ieTxt)) indIE = ehCnpj ? 2 : 9;
  // estes estados nao aceitam destinatario "isento de IE" (rejeicao 805): vai como nao contribuinte
  if (indIE === 2 && UF_SEM_ISENTO.includes(uf)) {
    indIE = 9;
    avisos.push("Cliente isento de IE em " + uf + ": esse estado não aceita \"isento\" na nota, então ela sai como NÃO contribuinte (consumidor final). Se a loja tem IE, preencha no cadastro antes de emitir.");
  }
  else if (soDig(ieTxt).length >= 2 && ehCnpj) { indIE = 1; ie = soDig(ieTxt); }
  if (ehCnpj && indIE === 9 && !/isent/i.test(ieTxt)) avisos.push("Cliente com CNPJ e sem inscrição estadual: a nota sai como NÃO contribuinte (consumidor final). Se a loja tem IE, preencha no cadastro antes de emitir.");
  const consumidorFinal = indIE === 9 || !!o.consumidorFinal;
  const dentro = uf === ufEmit;
  if (!dentro && consumidorFinal) avisos.push("Venda para outro estado a consumidor final: pode gerar DIFAL a recolher. Confirme com o contador.");

  // Lei 12.741: valor aproximado dos tributos na venda a consumidor final (% informado pelo contador)
  const pTrib = Number(String(cfg.pTribAprox || "").replace(",", "."));
  if (consumidorFinal && !(pTrib > 0)) avisos.push("Venda a consumidor final: a nota sai sem o valor aproximado dos tributos (Lei 12.741). Peça ao contador o % e preencha em Menu › Nota Fiscal › Regras fiscais.");
  // frete: pedido com transportadora mas regra "sem frete"
  if (String(o.transportadora || "").trim() && String(cfg.modalidadeFrete || "9") === "9") avisos.push("O pedido tem transportadora, mas a nota sai como \"sem frete\". Se a mercadoria vai por transportadora, ajuste o frete em Menu › Nota Fiscal › Regras fiscais.");

  // itens
  const normal = regimeNormal();
  const SITS = normal ? SIT_NORMAL : SIT_SIMPLES;
  const sitPadrao = String(normal ? cfg.icmsCst || "00" : cfg.icmsSit || "102");
  if (normal && !dentro && consumidorFinal) erros.push("Regime normal: venda a consumidor final não contribuinte de outro estado exige DIFAL — ainda não suportado. Fale com o contador.");
  const lista = itensDe(o).filter((i) => Number(i.qtd) > 0);
  if (!lista.length) erros.push("Pedido sem itens");
  const items = [];
  lista.forEach((i, n) => {
    const p = (typeof produtoDoItem === "function" ? produtoDoItem(i) : null) || {};
    const nome = String(i.nome || p.nome || "").trim();
    const ncm = soDig(p.ncm);
    if (!p.id) erros.push("Item sem cadastro de produto: " + nome);
    else if (ncm.length !== 8) erros.push("Produto sem NCM (8 dígitos): " + nome);
    const sit = String((p.icmsSit && SITS[p.icmsSit] ? p.icmsSit : "") || sitPadrao);
    if (!SITS[sit]) erros.push("Situação de ICMS \"" + sit + "\" não serve para o regime da empresa: " + nome);
    const st = SIT_ST.includes(sit);
    const cfop = st ? (dentro ? cfg.cfopStDentro : cfg.cfopStFora)
      : dentro ? cfg.cfopDentro : (consumidorFinal ? cfg.cfopForaNaoContrib : cfg.cfopFora);
    const qtd = Number(i.qtd) || 0, preco = Number(i.preco) || 0;
    if (!(preco > 0)) erros.push("Item com preço zerado: " + nome);
    const it = {
      numero_item: n + 1,
      codigo_produto: String(i.codigo || p.codigo || ("ITEM" + (n + 1))).slice(0, 60),
      descricao: nome.slice(0, 120),
      cfop: soDig(cfop),
      codigo_ncm: ncm,
      unidade_comercial: unidadeDe(p),
      quantidade_comercial: qtd,
      valor_unitario_comercial: Math.round(preco * 1e6) / 1e6,
      valor_bruto: cent(qtd * preco),
      icms_origem: String(p.icmsOrigem || cfg.origem || "0"),
      icms_situacao_tributaria: sit,
      pis_situacao_tributaria: p.pisCst || (normal ? cfg.pisCstN : cfg.pisCst),
      cofins_situacao_tributaria: p.pisCst || (normal ? cfg.pisCstN : cfg.cofinsCst),
    };
    if (normal) {
      const orig = it.icms_origem;
      if (["00", "20"].includes(sit)) {
        const aliq = dentro ? Number(String(p.icmsAliq || cfg.aliqInterna || "").replace(",", ".")) : aliqInterestadual(ufEmit, uf, orig);
        if (!(aliq > 0)) erros.push("Informe a alíquota interna de ICMS em Menu › Nota Fiscal › Regras fiscais");
        it.icms_aliquota = aliq;
        if (dentro && Number(cfg.fcp) > 0) it.fcp_percentual = Number(cfg.fcp);
        if (sit === "20") it.icms_reducao_base = Number(String(p.reducaoBase || cfg.reducaoBase || 0).replace(",", "."));
      }
      if (["01", "02"].includes(it.pis_situacao_tributaria)) {
        it.pis_aliquota = Number(String(cfg.pPIS).replace(",", "."));
        it.cofins_aliquota = Number(String(cfg.pCOFINS).replace(",", "."));
      }
      it.excluir_icms_pis_cofins = cfg.excluirIcms !== false;
      it.ibscbs = { cst: cfg.ibsCst, cClassTrib: cfg.cClassTrib, pIBSUF: Number(cfg.pIBSUF), pIBSMun: Number(cfg.pIBSMun), pCBS: Number(cfg.pCBS) };
    }
    const gt = gtinOk(p.codbarras);
    if (gt && !gtinDvOk(gt)) erros.push("Código de barras errado no produto " + nome + " (" + gt + "): o último dígito não confere. Corrija pela etiqueta do produto em Produtos ou apague o código.");
    else if (gt) it.codigo_barras_comercial = gt;
    if (consumidorFinal && pTrib > 0) it.valor_total_tributos = cent((it.valor_bruto || 0) * pTrib / 100);
    if (soDig(p.cest).length === 7) it.cest = soDig(p.cest);
    else if (st) erros.push("Produto com ICMS por ST sem CEST (a SEFAZ recusa a nota): " + nome + ". Preencha o CEST de 7 dígitos em Menu › Nota Fiscal › Produtos fiscais.");
    items.push(it);
  });

  // ST para outro estado: este emissor nao retem ICMS-ST (CSOSN 201/202 / CST 10)
  const ufsSemRet = String(cfg.ufsSemRetencaoSt || "").toUpperCase().split(/[^A-Z]+/).filter(Boolean);
  if (!dentro && indIE === 1 && !ufsSemRet.includes(uf) && lista.some((i) => /^33/.test(soDig(((typeof produtoDoItem === "function" ? produtoDoItem(i) : null) || {}).ncm))))
    avisos.push("Cosmético para lojista de " + uf + ": alguns estados exigem que a Eiko Vida retenha o ICMS-ST na nota, e este emissor ainda não faz essa retenção. Confirme com o contador; se " + uf + " não exige, coloque " + uf + " em Menu › Nota Fiscal › Regras fiscais › Estados sem retenção de ST.");

  // desconto ou acrescimo do pedido, rateado entre os itens
  const bruto = cent(items.reduce((s, it) => s + it.valor_bruto, 0));
  const total = cent(o.total);
  const dif = cent(total - bruto);
  if (items.length && Math.abs(dif) >= 0.01) {
    const campo = dif < 0 ? "valor_desconto" : "valor_outras_despesas";
    const alvo = Math.abs(dif); let usado = 0;
    items.forEach((it, k) => {
      const v = k === items.length - 1 ? cent(alvo - usado) : cent(alvo * it.valor_bruto / bruto);
      usado = cent(usado + v);
      if (v > 0) it[campo] = v;
    });
  }
  if (!(total > 0)) erros.push("Pedido com total zerado");

  // pagamento
  const pg = formaPagamento(o);
  const aVista = typeof ehAVista === "function" ? ehAVista(o.cond) : /vista/i.test(o.cond || "");
  const fp = { indicador_pagamento: aVista ? "0" : "1", forma_pagamento: pg.cod, valor_pagamento: total };
  if (pg.desc) fp.descricao_pagamento = pg.desc;
  // pagamento dividido (ex.: parte no Pix, parte no boleto): cada forma com o seu valor
  const div = pagDividido(o);
  let formas = [fp], valorBoleto = pg.cod === "15" ? total : 0;
  if (div) {
    formas = div.map((x) => {
      const f = { indicador_pagamento: aVista || x.cod !== "15" ? "0" : "1", forma_pagamento: x.cod, valor_pagamento: x.valor };
      if (x.cod === "99") f.descricao_pagamento = "Outros";
      return f;
    });
    valorBoleto = cent(div.filter((x) => x.cod === "15").reduce((t, x) => t + x.valor, 0));
    const soma = cent(div.reduce((t, x) => t + x.valor, 0));
    if (div.some((x) => !(x.valor > 0))) erros.push("Pagamento dividido com forma sem valor: ajuste a divisão do pagamento no painel da nota");
    else if (soma < total) erros.push("O pagamento dividido soma " + brl(soma) + " e o pedido é " + brl(total) + ": ajuste a divisão do pagamento no painel da nota");
    else if (soma > total && !div.some((x) => x.cod === "01")) erros.push("O pagamento dividido soma " + brl(soma) + ", mais que o pedido (" + brl(total) + "). Só dinheiro pode ter troco: ajuste a divisão do pagamento no painel da nota");
  }

  const nota = {
    natureza_operacao: String(cfg.natureza || "Venda de mercadoria").slice(0, 60),
    local_destino: dentro ? 1 : 2,
    consumidor_final: consumidorFinal ? 1 : 0,
    presenca_comprador: Number(cfg.presenca || 9),
    nome_destinatario: String(cli.nome || o.cliente || "").slice(0, 60),
    indicador_inscricao_estadual_destinatario: indIE,
    logradouro_destinatario: String(cli.endereco || "").slice(0, 60),
    numero_destinatario: String(cli.numero || "S/N").slice(0, 60),
    bairro_destinatario: String(cli.bairro || "").slice(0, 60),
    municipio_destinatario: String(cli.cidade || "").slice(0, 60),
    codigo_municipio_destinatario: soDig(cli.ibge),
    uf_destinatario: uf,
    cep_destinatario: cep,
    modalidade_frete: Number(cfg.modalidadeFrete || 9),
    formas_pagamento: formas,
    items,
  };
  if (ehCnpj) nota.cnpj_destinatario = doc; else if (ehCpf) nota.cpf_destinatario = doc;
  if (ie) nota.inscricao_estadual_destinatario = ie;
  if (cli.complemento) nota.complemento_destinatario = String(cli.complemento).slice(0, 60);
  const fone = soDig(cli.telefone || cli.whatsapp).replace(/^55(?=\d{10,11}$)/, "");
  if (fone.length >= 10 && fone.length <= 11) nota.telefone_destinatario = fone;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(cli.email || "").trim())) nota.email_destinatario = String(cli.email).trim();

  // boleto a prazo: duplicatas pela condicao (ex.: 7/14/21)
  const dias = diasDaCondicao(o.cond);
  if (!aVista && valorBoleto > 0 && dias.length) {
    let soma = 0;
    nota.duplicatas = dias.map((d, k) => {
      const v = k === dias.length - 1 ? cent(valorBoleto - soma) : cent(valorBoleto / dias.length);
      soma = cent(soma + v);
      return { numero: String(k + 1).padStart(3, "0"), data_vencimento: dataMaisDias(d), valor: v };
    });
    nota.numero_fatura = String(o.numero || "1");
  }
  const vTribTot = cent(items.reduce((t, it) => t + (it.valor_total_tributos || 0), 0));
  const txtTrib = vTribTot > 0 ? "Valor aproximado dos tributos: " + brl(vTribTot) + " (" + String(pTrib).replace(".", ",") + "%). Fonte: " + String(cfg.fonteTribAprox || "IBPT").slice(0, 40) + "." : "";
  const inf = [normal && /SIMPLES NACIONAL/i.test(cfg.infCompl || "") ? "" : String(cfg.infCompl || "").trim(), txtTrib, o.numero ? "Pedido nº " + o.numero + "." : "", o.ordemCompra ? "Ordem de compra: " + o.ordemCompra + "." : ""].filter(Boolean).join(" ");
  if (inf) nota.informacoes_adicionais_contribuinte = inf.slice(0, 2000);

  return { nota, erros: [...new Set(erros)], avisos: [...new Set(avisos)], cli, total };
}

/* ---------- selo na Central de Pedidos ---------- */
const NFE_ROTULO = {
  autorizado: ["🧾", "#15803d", "NF-e"], cancelado: ["🧾", "#888", "NF-e cancelada"],
  processando: ["⏳", "#b45309", "NF-e processando"], enviando: ["⏳", "#b45309", "NF-e enviando"], incerto: ["⏳", "#b45309", "NF-e aguardando SEFAZ"],
  rejeitada: ["⚠️", "#d33", "NF-e com erro"], denegado: ["⛔", "#d33", "NF-e denegada"],
};
function seloNFe(o) {
  if (!ehAdmin || !o) return "";
  const n = o.nfe || o.nfeH; if (!n) return "";
  const r = NFE_ROTULO[n.status] || ["🧾", "#888", "NF-e"];
  const teste = !o.nfe ? " (teste)" : "";
  return `<div class="pcrow2"><span style="color:${r[1]};font-weight:800">${r[0]} ${r[2]}${n.numero ? " nº " + esc(n.numero) : ""}${teste}</span><span></span></div>`;
}
function rotuloMenuNFe(o) {
  const n = nfeDoPedido(o);
  if (!n) return "Emitir nota fiscal (NF-e)";
  if (n.status === "autorizado") return "Nota fiscal nº " + (n.numero || "") + " (DANFE, XML, cancelar…)";
  return "Nota fiscal (NF-e)";
}

/* ---------- painel da NF-e de um pedido ---------- */
function fecharNFe() { const d = document.getElementById("nfeWrap"); if (d) d.remove(); }
function caixaNFe(titulo, sub, corpo) {
  fecharNFe();
  const d = document.createElement("div"); d.id = "nfeWrap";
  d.innerHTML = `<div class="sheet-ov" onclick="fecharNFe()"></div><div class="sheet" style="max-height:90vh">
    <div class="sheet-h">${titulo}<small>${sub || ""}</small></div><div style="padding:14px" id="nfeCorpo">${corpo}</div>
    <div class="sheet-i" style="justify-content:center;color:var(--cinza)" onclick="fecharNFe()">Fechar</div></div>`;
  document.body.appendChild(d);
}
function faixaAmbiente(amb) {
  return amb === "producao"
    ? `<div style="background:#15803d;color:#fff;border-radius:10px;padding:8px 10px;font-size:12px;font-weight:700;margin-bottom:10px">PRODUÇÃO — nota com valor fiscal</div>`
    : `<div style="background:#b45309;color:#fff;border-radius:10px;padding:8px 10px;font-size:12px;font-weight:700;margin-bottom:10px">HOMOLOGAÇÃO (TESTE) — nota sem valor fiscal</div>`;
}
function avisoCertificado() {
  const c = nfeStatus && nfeStatus.certificado;
  if (!c) return "";
  if (c.vencido) return `<div class="card" style="border:2px solid #d33;background:#fff5f5;font-size:13px"><b style="color:#d33">Certificado digital vencido.</b> Envie o novo em Menu › Nota Fiscal.</div>`;
  if (c.diasRestantes <= 30) return `<div class="card" style="background:#fffbeb;font-size:13px">Certificado digital vence em <b>${c.diasRestantes} dia(s)</b>. Renove antes para não parar a emissão.</div>`;
  return "";
}

async function abrirNFe(id) {
  if (!ehAdmin) { toast("Somente o administrador"); return; }
  if (typeof fecharSheet === "function") fecharSheet();
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  nfeAbertoId = id;
  if (o._pendente) { toast("Pedido ainda não sincronizado"); return; }
  caixaNFe("Nota fiscal · pedido " + esc(o.numero || ""), esc(o.cliente || ""), `<div style="text-align:center;padding:20px;color:var(--cinza)">Conferindo…</div>`);
  if (!chaveFiscal() || !servidorFiscal()) {
    document.getElementById("nfeCorpo").innerHTML = `<div style="font-size:13px;margin-bottom:10px">Configure o servidor fiscal e a senha da área fiscal neste aparelho para emitir notas.</div>
      <button class="btn btn-v" style="width:100%" onclick="fecharNFe();irPara('fiscal')">Abrir configuração fiscal</button>`;
    return;
  }
  try { await nfeAtualizarStatus(); }
  catch (e) {
    document.getElementById("nfeCorpo").innerHTML = `<div style="color:#d33;font-weight:700;margin-bottom:8px">${esc(e.message)}</div>
      <button class="btn btn-g" style="width:100%" onclick="fecharNFe();irPara('fiscal')">Abrir configuração fiscal</button>`;
    return;
  }
  await garantirIbge(cliDoPedido(o));
  const n = nfeDoPedido(o);
  if (n && ["processando", "enviando", "incerto"].includes(n.status)) { await consultarNFe(id, true); return; }
  desenharNFe(id);
}

// texto da SEFAZ chega com acento em codigo (Rejei&#xE7;&#xE3;o)
function desEnt(v) {
  return String(v || "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");
}
// explicacao em linguagem simples das rejeicoes mais comuns
function dicaRejeicao(msg) {
  const c = (String(msg || "").match(/SEFAZ (\d{3})/) || [])[1];
  return ({
    "232": "Pela SEFAZ, este cliente tem inscrição estadual ativa. Abra o cadastro do cliente, preencha a IE (não marque isento) e emita de novo.",
    "233": "A IE do cliente não confere com o cadastro da SEFAZ. Confira o número no cadastro do cliente.",
    "234": "A IE do cliente não está vinculada a este CNPJ na SEFAZ. Confira o número no cadastro do cliente.",
    "611": "Um produto está com o código de barras errado (o número do item aparece na mensagem). Corrija o código em Produtos pela etiqueta do produto.",
    "972": "Falta o responsável técnico da nota: preencha e-mail e telefone em Menu › Nota Fiscal › Empresa emitente e salve.",
    "778": "Algum produto está sem NCM válido. Confira o NCM em Menu › Nota Fiscal › Produtos fiscais.",
  })[c] || "";
}

// ---------- pagamento dividido (mais de uma forma na mesma nota) ----------
let nfePagRasc = null; // { id, linhas: [{cod, valor}] } enquanto a divisao esta sendo editada
const nomeFormaNFe = (c) => (FORMAS_NFE.find((f) => f[0] === c) || [c, c === "99" ? "A combinar" : "Forma " + c])[1];
const lerValorBr = (t) => { t = String(t || "").replace(/[^\d,.-]/g, ""); if (t.includes(",")) t = t.replace(/\./g, "").replace(",", "."); return cent(parseFloat(t) || 0); };
const valorBr = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
function cartaoPagamentoNFe(o, id) {
  const total = cent(o.total), div = pagDividido(o);
  if (nfePagRasc && nfePagRasc.id === id) {
    const linhas = nfePagRasc.linhas;
    const opts = (c) => FORMAS_NFE.map((f) => `<option value="${f[0]}"${f[0] === c ? " selected" : ""}>${esc(f[1])}</option>`).join("");
    return `<div class="card" id="nfePagBox" style="font-size:13px"><b>Formas de pagamento</b> <span style="color:#555">· pedido ${brl(total)}</span>
      ${linhas.map((l, k) => `<div class="row" style="gap:6px;margin-top:6px;align-items:center">
        <select class="inp" id="pgCod_${k}" style="flex:1.4;margin:0;padding:8px" onchange="somaPagNFe()">${opts(l.cod)}</select>
        <input class="inp" id="pgVal_${k}" inputmode="decimal" placeholder="0,00" style="flex:1;margin:0;padding:8px" value="${l.valor ? valorBr(l.valor) : ""}" oninput="somaPagNFe()"/>
        ${linhas.length > 2 ? `<button class="btn btn-g btn-sm" style="margin:0" onclick="tirarLinhaPagNFe('${id}',${k})">✕</button>` : ""}</div>`).join("")}
      <div id="pgSoma" style="font-size:12px;margin-top:6px"></div>
      <div class="row" style="margin-top:8px"><button class="btn btn-g btn-sm" style="flex:1" onclick="maisLinhaPagNFe('${id}')">➕ Outra forma</button>
      <button class="btn btn-v btn-sm" style="flex:1" onclick="salvarPagNFe('${id}')">Salvar</button></div>
      <div class="row" style="margin-top:6px"><button class="btn btn-g btn-sm" style="flex:1" onclick="nfePagRasc=null;desenharNFe('${id}')">Voltar</button>
      ${div ? `<button class="btn btn-r btn-sm" style="flex:1" onclick="desfazerPagNFe('${id}')">Usar uma forma só</button>` : ""}</div>
      <div style="font-size:11px;color:#777;margin-top:6px">Boleto a prazo: as parcelas saem só sobre o valor do boleto, pela condição do pedido.</div></div>`;
  }
  const pg = formaPagamento(o);
  const resumo = div ? div.map((x) => nomeFormaNFe(x.cod) + " " + brl(x.valor)).join(" + ") : (pg.cod === "99" ? pg.desc || "Outros" : nomeFormaNFe(pg.cod)) + " " + brl(total);
  return `<div class="card" style="font-size:13px"><b>Pagamento na nota:</b> ${esc(resumo)}
    <button class="btn btn-g btn-sm" style="width:100%;margin-top:6px" onclick="editarPagNFe('${id}')">${div ? "✏️ Alterar divisão do pagamento" : "➗ Dividir pagamento (mais de uma forma)"}</button></div>`;
}
function lerLinhasPagNFe() {
  const l = [];
  for (let k = 0; document.getElementById("pgCod_" + k); k++) l.push({ cod: val("pgCod_" + k), valor: lerValorBr(val("pgVal_" + k)) });
  return l;
}
function somaPagNFe() {
  const el = document.getElementById("pgSoma"); if (!el || !nfePagRasc) return;
  const o = pedidos.find((x) => x.id === nfePagRasc.id); if (!o) return;
  const l = lerLinhasPagNFe(), soma = cent(l.reduce((t, x) => t + x.valor, 0)), total = cent(o.total), dif = cent(total - soma);
  el.innerHTML = dif === 0 ? `<span style="color:#15803d">✓ Soma ${brl(soma)}, igual ao pedido</span>`
    : dif > 0 ? `<span style="color:#b45309">Soma ${brl(soma)} · faltam ${brl(dif)}</span>`
    : l.some((x) => x.cod === "01") ? `<span style="color:#15803d">Soma ${brl(soma)} · troco de ${brl(-dif)} no dinheiro</span>`
    : `<span style="color:#d33">Soma ${brl(soma)} · passou ${brl(-dif)} (só dinheiro pode ter troco)</span>`;
}
function editarPagNFe(id) {
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const div = pagDividido(o), pg = formaPagamento(o), total = cent(o.total);
  const cod1 = FORMAS_NFE.some((f) => f[0] === pg.cod) ? pg.cod : "15";
  nfePagRasc = { id, linhas: div ? div.map((x) => ({ ...x })) : [{ cod: cod1, valor: total }, { cod: cod1 === "20" ? "15" : "20", valor: 0 }] };
  desenharNFe(id); somaPagNFe();
}
function maisLinhaPagNFe(id) { if (!nfePagRasc) return; nfePagRasc.linhas = lerLinhasPagNFe().concat([{ cod: "20", valor: 0 }]); desenharNFe(id); somaPagNFe(); }
function tirarLinhaPagNFe(id, k) { if (!nfePagRasc) return; const l = lerLinhasPagNFe(); l.splice(k, 1); nfePagRasc.linhas = l; desenharNFe(id); somaPagNFe(); }
function salvarPagNFe(id) {
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const l = lerLinhasPagNFe(), total = cent(o.total), soma = cent(l.reduce((t, x) => t + x.valor, 0));
  if (l.length < 2) { toast("Para dividir, informe pelo menos 2 formas"); return; }
  if (l.some((x) => !(x.valor > 0))) { toast("Informe o valor de cada forma (ou tire a linha vazia)"); return; }
  if (soma < total) { toast("Faltam " + brl(cent(total - soma)) + " para fechar o pedido"); return; }
  if (soma > total && !l.some((x) => x.cod === "01")) { toast("A soma passou do pedido. Só dinheiro pode ter troco."); return; }
  nfePagRasc = null; o.nfePag = l;
  if (typeof gravarPedido === "function") gravarPedido(id, { nfePag: l });
  toast("Pagamento dividido salvo ✓"); desenharNFe(id);
}
function desfazerPagNFe(id) {
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  nfePagRasc = null; o.nfePag = null;
  if (typeof gravarPedido === "function") gravarPedido(id, { nfePag: null });
  toast("Volta a usar a forma de pagamento do pedido"); desenharNFe(id);
}

function desenharNFe(id) {
  const el = document.getElementById("nfeCorpo"); if (!el) return;
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb(), n = nfeDoPedido(o);
  let h = faixaAmbiente(amb) + avisoCertificado();

  if (n && n.status === "autorizado") {
    h += `<div class="card" style="border:2px solid #22c55e;background:#f0fdf4">
      <div style="font-weight:800;color:#15803d">✓ Nota autorizada nº ${esc(n.numero || "")} · série ${esc(n.serie || "")}</div>
      <div style="font-size:11px;color:#555;word-break:break-all;margin-top:4px">Chave: ${esc(n.chave || "")}</div>
      <div style="font-size:11px;color:#555;margin-top:2px">Protocolo ${esc(n.protocolo || "")}${n.quando ? " · " + esc(new Date(n.quando).toLocaleString("pt-BR")) : ""}</div>
      ${(n.pulados || []).length ? `<div style="font-size:11px;color:#b45309;margin-top:4px">Número(s) ${n.pulados.map(esc).join(", ")} já usado(s) fora deste sistema (Bling) — foram pulados.</div>` : ""}</div>
      <div class="row"><button class="btn btn-v btn-sm" style="flex:1" onclick="baixarDanfe('${id}')">📄 DANFE (PDF)</button>
      <button class="btn btn-g btn-sm" style="flex:1" onclick="baixarXmlNFe('${id}','xml')">🗂️ XML</button></div>
      <div class="row" style="margin-top:6px"><button class="btn btn-w btn-sm" style="flex:1" onclick="compartilharNFe('${id}')">📎 Enviar DANFE + XML ao cliente</button></div>
      <div class="row" style="margin-top:6px"><button class="btn btn-g btn-sm" style="flex:1" onclick="cceNFe('${id}')">✏️ Carta de correção</button>
      <button class="btn btn-r btn-sm" style="flex:1" onclick="cancelarNFe('${id}')">🚫 Cancelar nota</button></div>
      ${(n.cce || []).length ? `<div style="font-size:12px;color:#555;margin-top:8px">${n.cce.length} carta(s) de correção · <a href="#" onclick="baixarXmlNFe('${id}','xmlcce${n.cce.length}');return false">XML da última</a></div>` : ""}
      <div style="font-size:11px;color:#777;margin-top:8px">O cliente tem direito ao XML: use "Enviar DANFE + XML".</div>`;
    el.innerHTML = h; return;
  }

  if (n && n.status === "cancelado") {
    h += `<div class="card" style="background:#f6f6f6"><b>Nota nº ${esc(n.numero || "")} cancelada</b>
      <div style="font-size:12px;color:#555;margin-top:4px">${esc(n.justificativa || "")}</div>
      <div class="row" style="margin-top:8px"><button class="btn btn-g btn-sm" style="flex:1" onclick="baixarDanfe('${id}')">DANFE (cancelada)</button>
      <button class="btn btn-g btn-sm" style="flex:1" onclick="baixarXmlNFe('${id}','xmlcancelamento')">XML do cancelamento</button></div></div>`;
  }
  if (n && n.status === "denegado") {
    h += `<div class="card" style="border:2px solid #d33;background:#fff5f5"><b style="color:#d33">Uso denegado pela SEFAZ</b>
      <div style="font-size:13px;margin-top:6px">${esc(desEnt(n.mensagem))}</div><div style="font-size:12px;margin-top:6px">${/destinat/i.test(desEnt(n.mensagem)) ? "A SEFAZ aponta irregularidade na inscrição estadual do <b>cliente</b> (IE suspensa, baixada ou inapta). O número desta nota fica registrado como denegado. Não fature para este cliente até ele regularizar; confirme a situação com o contador." : "Há irregularidade cadastral do emitente ou do cliente na SEFAZ. Fale com o contador antes de emitir de novo."}</div>
      <div style="font-size:12px;color:#555;margin-top:6px">O XML da denegação também tem guarda de 5 anos e vai no ZIP do contador.</div>
      <button class="btn btn-g btn-sm" style="width:100%;margin-top:8px" onclick="baixarXmlNFe('${id}','xml')">🗂️ XML da denegação</button></div>`;
  }
  if (n && n.status === "rejeitada") {
    h += `<div class="card" style="border:2px solid #d33;background:#fff5f5"><b style="color:#d33">A SEFAZ não autorizou a última tentativa</b>
      <div style="font-size:13px;margin-top:6px;white-space:pre-wrap">${esc(desEnt(n.mensagem))}</div>
      ${dicaRejeicao(n.mensagem) ? `<div style="font-size:13px;margin-top:6px"><b>O que fazer:</b> ${esc(dicaRejeicao(n.mensagem))}</div>` : ""}
      <div style="font-size:12px;color:#555;margin-top:6px">Corrija o que a mensagem pede e emita de novo — sai com o mesmo número (nº ${esc(n.numero || "")}).</div></div>`;
  }

  const m = montarNota(o);
  if (m.erros.length) {
    h += `<div class="card" style="border:2px solid var(--dourado);background:#fffdf5"><b>Falta resolver antes de emitir:</b>
      <ul style="margin:6px 0 0 18px;padding:0;font-size:13px">${m.erros.map((x) => `<li style="margin:3px 0">${esc(x)}</li>`).join("")}</ul></div>`;
    const cli = m.cli || {};
    if (m.total > 0 && (m.erros.some((x) => /pagamento/i.test(x)) || (nfePagRasc && nfePagRasc.id === id))) h += cartaoPagamentoNFe(o, id);
    h += `<div class="row">${cli.id ? `<button class="btn btn-g btn-sm" style="flex:1" onclick="fecharNFe();abrirCadastroCliente('${cli.id}')">👤 Cadastro do cliente</button>` : ""}
      ${cli.id && docLimpo(cli.cnpj).length === 14 ? `<button class="btn btn-o btn-sm" style="flex:1" onclick="completarClienteCnpj('${cli.id}','${id}')">🔍 Completar pelo CNPJ</button>` : ""}</div>
      <button class="btn btn-g btn-sm" style="width:100%;margin-top:6px" onclick="fecharNFe();irPara('fiscal')">⚙️ Nota Fiscal: empresa, numeração, regras e NCM</button>`;
    el.innerHTML = h; return;
  }
  const nota = m.nota;
  const prox = nfeStatus && nfeStatus.numeracao && nfeStatus.numeracao[amb];
  h += `<div class="card"><div style="font-size:13px"><b>${esc(m.cli.nome || "")}</b><br>${esc(nota.cnpj_destinatario ? "CNPJ " + nota.cnpj_destinatario : "CPF " + (nota.cpf_destinatario || ""))}
      ${nota.inscricao_estadual_destinatario ? " · IE " + esc(nota.inscricao_estadual_destinatario) : nota.indicador_inscricao_estadual_destinatario === 2 ? " · IE isento" : " · não contribuinte"}<br>
      ${esc(nota.municipio_destinatario)}/${esc(nota.uf_destinatario)} · ${nota.local_destino === 1 ? "dentro do estado" : "outro estado"}</div>
      <div style="font-size:13px;margin-top:8px">${nota.items.length} item(ns) · CFOP ${[...new Set(nota.items.map((i) => i.cfop))].join(", ")}</div>
      <div style="font-size:18px;font-weight:800;margin-top:6px">${brl(m.total)}</div>
      ${nota.duplicatas ? `<div style="font-size:12px;color:#555">${nota.duplicatas.length} duplicata(s): ${nota.duplicatas.map((d) => dataBr(d.data_vencimento + "T12:00:00")).join(", ")}</div>` : ""}
      ${n && n.numero && n.status === "rejeitada" ? `<div style="font-size:12px;color:#555;margin-top:4px">Sai com o nº ${esc(n.numero)} (série ${esc(n.serie)})</div>` : prox && prox.proximo ? `<div style="font-size:12px;color:#555;margin-top:4px">Próximo número: ${esc(prox.proximo)} (série ${esc(prox.serie)})</div>` : ""}</div>`;
  h += cartaoPagamentoNFe(o, id);
  if (cnpjLimpo(nota.cnpj_destinatario).length === 14) {
    const cc = cadCache[cnpjLimpo(nota.cnpj_destinatario) + "-" + nota.uf_destinatario];
    h += `<div class="card" id="nfeCadBox" style="font-size:13px">${cc ? htmlCadastro(cc.r, m.cli, nota) : `<button class="btn btn-g btn-sm" style="width:100%" onclick="conferirIeSefaz('${id}')">🔎 Conferir inscrição estadual do cliente na SEFAZ</button>`}</div>`;
  }
  if (m.avisos.length) h += `<div class="card" style="background:#fffbeb;border-color:#f59e0b"><b style="font-size:13px">Atenção</b><ul style="margin:6px 0 0 18px;padding:0;font-size:12px">${m.avisos.map((x) => `<li style="margin:3px 0">${esc(x)}</li>`).join("")}</ul></div>`;
  h += `<button class="btn btn-v" style="width:100%" id="btnEmitirNFe" onclick="emitirNFe('${id}')">🧾 ${amb === "producao" ? "Emitir NF-e" : "Emitir NF-e de teste"}</button>`;
  el.innerHTML = h;
}

function limparNFe(o) { Object.keys(o).forEach((k) => { if (o[k] === undefined || o[k] === null || o[k] === "") delete o[k]; }); return o; }
// resumo da nota guardado no pedido (o XML completo fica so no servidor fiscal)
function salvarNFePedido(id, d, amb) {
  const campo = nfeCampo(amb);
  const o = pedidos.find((x) => x.id === id);
  const atual = (o && o[campo]) || {};
  const novo = limparNFe(Object.assign({}, atual, {
    ref: d.ref || atual.ref, ambiente: amb, status: d.status || atual.status,
    numero: d.numero != null ? String(d.numero) : atual.numero, serie: d.serie != null ? String(d.serie) : atual.serie,
    chave: d.chave || atual.chave, protocolo: d.nProt || atual.protocolo,
    quando: d.status === "autorizado" ? (d.dhRecbto || atual.quando || new Date().toISOString()) : atual.quando,
    mensagem: d.cStat || d.xMotivo ? [d.cStat ? "SEFAZ " + d.cStat : "", d.xMotivo || ""].filter(Boolean).join(" — ") : d.erro || atual.mensagem,
    pulados: (d.pulados || []).length ? d.pulados.map((p) => String(p.numero)) : atual.pulados,
    cce: d.cce ? d.cce.map((c) => ({ seq: c.seq, texto: c.texto, quando: c.quando })) : atual.cce,
    justificativa: d.justificativa || atual.justificativa,
    tentativa: d.tentativa != null ? d.tentativa : atual.tentativa,
  }));
  gravarPedido(id, { [campo]: novo });
  return novo;
}

// ---------- consulta da IE do cliente na SEFAZ (evita rejeicao 232 e nota denegada) ----------
const cadCache = {};
let nfeAbertoId = null;
async function cadastroSefaz(cnpj, uf) {
  const k = cnpjLimpo(cnpj) + "-" + uf, c = cadCache[k];
  if (c && Date.now() - c.t < 3600000) return c.r;
  const r = await nfeApi("cadastro?uf=" + encodeURIComponent(uf) + "&doc=" + cnpjLimpo(cnpj));
  if (r.disponivel) cadCache[k] = { t: Date.now(), r };
  return r;
}
function htmlCadastro(r, cli, nota) {
  if (!r.disponivel) return `<b>Inscrição estadual na SEFAZ:</b> ${esc(r.mensagem || "consulta indisponível")}`;
  if (!r.lista || !r.lista.length) return `<b>SEFAZ-${esc(r.uf)}:</b> CNPJ sem inscrição estadual no estado (${esc(r.xMotivo || "")}). Pode emitir como não contribuinte.`;
  const ieCad = soDig(cli && cli.ie);
  const linhas = r.lista.map((x) => {
    const ok = x.situacao === "1";
    const igual = ieCad && soDig(x.ie) === ieCad;
    return `<div style="margin-top:6px;padding:6px;border-radius:8px;background:${ok ? "#f0fdf4" : "#fff5f5"}">
      IE <b>${esc(x.ie)}</b> · <b style="color:${ok ? "#15803d" : "#d33"}">${ok ? "habilitada" : "NÃO habilitada (suspensa, baixada ou inapta)"}</b>${x.regime ? " · " + esc(x.regime) : ""}
      <div style="font-size:11px;color:#555">${esc(x.nome || "")}${x.municipio ? " · " + esc(x.municipio) : ""}</div>
      ${ok && !igual && cli && cli.id ? `<button class="btn btn-v btn-sm" style="margin-top:6px" onclick="usarIeSefaz('${esc(cli.id)}','${esc(soDig(x.ie))}')">Usar esta IE no cadastro do cliente</button>` : igual ? `<div style="font-size:11px;color:#15803d;margin-top:2px">✓ igual ao cadastro</div>` : ""}</div>`;
  }).join("");
  const nenhumaAtiva = !r.ativas || !r.ativas.length;
  return `<b>Inscrição estadual na SEFAZ-${esc(r.uf)}</b>${linhas}${nenhumaAtiva ? `<div style="color:#d33;margin-top:6px"><b>Nenhuma IE habilitada:</b> se emitir com IE, a SEFAZ <b>denega</b> a nota (o número fica perdido). Fale com o cliente/contador antes.</div>` : ""}`;
}
async function conferirIeSefaz(id) {
  const o = pedidos.find((x) => x.id === id); const box = document.getElementById("nfeCadBox");
  const m = montarNota(o); const nota = m.nota || {};
  if (box) box.innerHTML = "Consultando a SEFAZ…";
  try { const r = await cadastroSefaz(nota.cnpj_destinatario, nota.uf_destinatario); if (box) box.innerHTML = htmlCadastro(r, m.cli, nota); }
  catch (e) { if (box) box.innerHTML = `<b style="color:#d33">${esc(e.message)}</b>`; }
}
function salvarIeCliente(cli, ie) {
  cli.ie = ie;
  if (typeof clientes !== "undefined") { const c = clientes.find((x) => x.id === cli.id); if (c) c.ie = ie; }
  if (typeof nuvemOk === "function" && nuvemOk()) db.ref("clientes/" + cli.id).update({ ie });
  else { filaPendentes.push({ col: "clientes", op: "update", id: cli.id, data: { ie } }); LS.set("clientes", clientes); LS.set("fila", filaPendentes); }
}
function usarIeSefaz(cliId, ie) {
  const cli = (typeof clientes !== "undefined" ? clientes : []).find((x) => x.id === cliId); if (!cli) return;
  salvarIeCliente(cli, ie); toast("IE " + ie + " salva no cadastro do cliente ✓");
  if (nfeAbertoId) desenharNFe(nfeAbertoId);
}
// confere a IE antes de enviar: corrige cadastro (232) e evita nota denegada (302)
async function checarIeAntes(o, m) {
  const nota = m.nota || {}; const cnpj = cnpjLimpo(nota.cnpj_destinatario);
  if (cnpj.length !== 14) return true;
  let r; try { r = await cadastroSefaz(cnpj, nota.uf_destinatario); } catch (e) { return true; }
  if (!r || !r.disponivel || !r.lista || !r.lista.length) return true;
  const ativas = r.ativas || [], ieCad = soDig(nota.inscricao_estadual_destinatario);
  if (!ativas.length) {
    return confirm("A SEFAZ-" + r.uf + " informa que a inscrição estadual deste cliente NÃO está habilitada (suspensa, baixada ou inapta).\n\nSe emitir, a nota tende a ser DENEGADA e o número fica perdido.\n\nEmitir mesmo assim?");
  }
  if (!ativas.some((x) => soDig(x.ie) === ieCad)) {
    const nova = soDig(ativas[0].ie);
    if (!confirm("A SEFAZ-" + r.uf + " informa que este cliente tem a inscrição estadual " + nova + " habilitada" + (ieCad ? " (no cadastro está " + ieCad + ")" : " (no cadastro está " + (nota.indicador_inscricao_estadual_destinatario === 2 ? "isento" : "sem IE") + ")") + ".\n\nSalvar essa IE no cadastro do cliente e emitir com ela?")) return false;
    if (m.cli && m.cli.id) salvarIeCliente(m.cli, nova);
  }
  return true;
}

async function emitirNFe(id) {
  if (nfeOcupado) return;
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb();
  let m = montarNota(o);
  if (m.erros.length) { desenharNFe(id); return; }
  { const b0 = document.getElementById("btnEmitirNFe"); if (b0) { b0.disabled = true; b0.textContent = "Conferindo a IE do cliente na SEFAZ…"; } }
  const seguir = await checarIeAntes(o, m);
  if (!seguir) { desenharNFe(id); return; }
  m = montarNota(o);
  if (m.erros.length) { desenharNFe(id); return; }
  if (m.avisos.length && !confirm("Atenção:\n\n• " + m.avisos.join("\n• ") + "\n\nEmitir mesmo assim?")) return;
  if (amb === "producao" && !confirm("Emitir NF-e com VALOR FISCAL para " + (m.cli.nome || "") + " no valor de " + brl(m.total) + "?")) return;

  const ant = nfeDoPedido(o, amb) || {};
  // nova referencia so depois de nota cancelada ou denegada (a anterior continua valendo no historico)
  let tentativa = Number(ant.tentativa) || 1;
  if (["cancelado", "denegado"].includes(ant.status)) tentativa++;
  const base = ("ped" + String(id).replace(/[^A-Za-z0-9_-]/g, "")).slice(0, 52) + "-" + tentativa;
  const ref = (amb === "producao" ? "p-" : "h-") + base;

  nfeOcupado = true;
  const b = document.getElementById("btnEmitirNFe"); if (b) { b.disabled = true; b.textContent = "Enviando para a SEFAZ…"; }
  // grava antes de enviar: se o app fechar no meio, a consulta acha a nota pela referencia
  salvarNFePedido(id, { ref, tentativa, status: "enviando" }, amb);
  try {
    let d = await nfeApi("emitir", { metodo: "POST", corpo: { ref: base, nota: m.nota }, lancarErro: false });
    // SEFAZ lenta e numeros ja usados fora: o servidor para antes dos 10 s e pede para continuar
    for (let k = 0; k < 4 && d.ok && d.continuar; k++) {
      if (b) b.textContent = "SEFAZ lenta, continuando…";
      d = await nfeApi("emitir", { metodo: "POST", corpo: { ref: base, nota: m.nota }, lancarErro: false });
    }
    if (d.ok && d.continuar) d = { ...d, status: d.status === "pular" ? "rejeitada" : (d.status || "incerto"), xMotivo: "A SEFAZ está lenta. Toque em Emitir de novo daqui a pouco: continua do mesmo ponto, sem duplicar a nota." };
    if (!d.ok) {
      if (d.rede) { salvarNFePedido(id, { ref, status: "incerto", erro: d.erro }, amb); nfeOcupado = false; await consultarNFe(id, true); return; }
      else salvarNFePedido(id, { ref, status: "rejeitada", erro: d.erro }, amb);
      toast(d.erro || "Não foi possível emitir");
    } else {
      salvarNFePedido(id, { ...d, ref: d.ref || ref, tentativa }, amb);
      if (d.status === "autorizado") toast("NF-e autorizada ✓ nº " + d.numero);
      if (["incerto", "processando", "enviando"].includes(d.status)) { nfeOcupado = false; await consultarNFe(id, true); return; }
    }
  } catch (e) {
    toast(e.message);
    salvarNFePedido(id, { ref, status: "incerto", erro: e.message }, amb);
  }
  nfeOcupado = false;
  try { await nfeAtualizarStatus(); } catch (e) {} // proximo numero na tela fica certo
  render(); desenharNFe(id);
}

async function consultarNFe(id, aguardar) {
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb(); const n = nfeDoPedido(o, amb); if (!n || !n.ref) { desenharNFe(id); return; }
  const el = document.getElementById("nfeCorpo");
  const voltas = aguardar ? 8 : 1;
  for (let k = 0; k < voltas; k++) {
    if (el) el.innerHTML = faixaAmbiente(amb) + `<div style="text-align:center;padding:20px;color:var(--cinza)">Conferindo na SEFAZ… ${k ? "(" + k * 4 + " s)" : ""}</div>`;
    let d;
    try { d = await nfeApi("consultar?ref=" + encodeURIComponent(n.ref), { lancarErro: false }); }
    catch (e) { toast(e.message); break; }
    if (!d.ok) {
      if (d.naoEncontrada) salvarNFePedido(id, { status: "rejeitada", erro: "A nota não chegou ao servidor fiscal. Pode emitir de novo." }, amb);
      else toast(d.erro || "Erro na consulta");
      break;
    }
    salvarNFePedido(id, d, amb);
    if (!["incerto", "processando", "enviando"].includes(d.status)) { if (d.status === "autorizado") toast("NF-e autorizada ✓"); break; }
    if (k < voltas - 1) await new Promise((r) => setTimeout(r, 4000));
  }
  render();
  const atual = nfeDoPedido(pedidos.find((x) => x.id === id), amb);
  if (atual && ["incerto", "processando", "enviando"].includes(atual.status) && el) {
    el.innerHTML = faixaAmbiente(amb) + `<div class="card" style="background:#fffbeb"><b>A SEFAZ ainda não confirmou.</b><div style="font-size:12px;margin-top:4px">Acontece quando a SEFAZ está lenta ou fora do ar. Não emita por outro sistema: toque em Atualizar daqui a pouco. O número ${esc(atual.numero || "")} fica reservado para este pedido.</div></div>
      <button class="btn btn-v" style="width:100%" onclick="consultarNFe('${id}',true)">🔄 Atualizar</button>`;
  } else desenharNFe(id);
}

async function xmlDaNota(id, tipo) {
  const o = pedidos.find((x) => x.id === id); const n = nfeDoPedido(o);
  if (!n || !n.ref) throw new Error("Nota não encontrada");
  const r = await nfeApi("arquivo?ref=" + encodeURIComponent(n.ref) + "&tipo=" + (tipo || "xml"), { bruto: true });
  return { xml: await r.text(), n, o };
}
function baixarArquivo(blob, nome) {
  const u = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = u; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
// logotipo da Eiko Vida para o DANFE: reduzido e sobre fundo branco (PDF leve)
let logoDanfeCache = null;
async function logoDanfe() {
  if (logoDanfeCache) return logoDanfeCache;
  if (typeof carregarLogo !== "function") return null;
  const lg = await carregarLogo(typeof REP_PADRAO !== "undefined" ? REP_PADRAO : "EIKO VIDA");
  if (!lg || !lg.data) return null;
  const img = await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = lg.data; });
  if (!img) return null;
  const k = Math.min(1, 360 / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement("canvas");
  cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
  const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
  logoDanfeCache = { data: cv.toDataURL("image/jpeg", 0.9), w: cv.width, h: cv.height, tipo: "JPEG" };
  return logoDanfeCache;
}
async function danfeBlob(id) {
  const { xml, n } = await xmlDaNota(id, "xml");
  if (typeof gerarDanfe !== "function") throw new Error("Gerador de DANFE não carregado");
  let logo = null; try { logo = await logoDanfe(); } catch (_) {}
  const pdf = gerarDanfe(xml, { cancelada: n.status === "cancelado", logo });
  return { blob: pdf.output("blob"), nome: "DANFE-" + n.numero + ".pdf", xml, n };
}
async function baixarDanfe(id) {
  toast("Gerando DANFE…");
  try { const d = await danfeBlob(id); baixarArquivo(d.blob, d.nome); } catch (e) { toast(e.message); }
}
async function baixarXmlNFe(id, tipo) {
  toast("Baixando XML…");
  try { const { xml, n } = await xmlDaNota(id, tipo); baixarArquivo(new Blob([xml], { type: "application/xml" }), "NFe-" + n.numero + (tipo === "xml" ? "" : "-" + tipo) + ".xml"); }
  catch (e) { toast(e.message); }
}
async function compartilharNFe(id) {
  toast("Preparando DANFE e XML…");
  try {
    const d = await danfeBlob(id);
    const arquivos = [new File([d.blob], d.nome, { type: "application/pdf" }), new File([d.xml], "NFe-" + d.n.numero + ".xml", { type: "application/xml" })];
    if (navigator.canShare && navigator.canShare({ files: arquivos })) await navigator.share({ files: arquivos, title: "NF-e " + d.n.numero });
    else { toast("Este aparelho não compartilha arquivo — baixando os dois"); baixarArquivo(d.blob, d.nome); baixarArquivo(new Blob([d.xml], { type: "application/xml" }), "NFe-" + d.n.numero + ".xml"); }
  } catch (e) { if (e && e.name !== "AbortError") toast(e.message || "Não foi possível compartilhar"); }
}
async function cancelarNFe(id) {
  const o = pedidos.find((x) => x.id === id); const amb = nfeAmb(); const n = nfeDoPedido(o, amb);
  if (!n) return;
  const horas = n.quando ? (Date.now() - new Date(n.quando).getTime()) / 36e5 : 0;
  if (horas > 24 && !confirm("A nota foi autorizada há mais de 24 horas. A maioria das SEFAZ só aceita cancelamento em até 24 h (depois pode ter multa ou exigir outro procedimento). Tentar mesmo assim?")) return;
  const j = prompt("Motivo do cancelamento (mínimo 15 letras). Ex.: Pedido cancelado pelo cliente antes da saída da mercadoria");
  if (j === null) return;
  if (j.trim().length < 15) { toast("O motivo precisa ter pelo menos 15 letras"); return; }
  if (!confirm("Cancelar a NF-e nº " + (n.numero || "") + "? Não dá para desfazer.")) return;
  try {
    const d = await nfeApi("cancelar?ref=" + encodeURIComponent(n.ref), { metodo: "POST", corpo: { justificativa: j.trim() } });
    salvarNFePedido(id, d, amb); toast("Nota cancelada ✓");
  } catch (e) { toast(e.message); }
  render(); desenharNFe(id);
}
async function cceNFe(id) {
  const o = pedidos.find((x) => x.id === id); const amb = nfeAmb(); const n = nfeDoPedido(o, amb);
  if (!n) return;
  alert("Carta de correção serve para corrigir texto (endereço, transportadora, descrição, observação).\nNÃO pode mudar valores, quantidades, impostos, CNPJ/CPF ou data. Para isso, cancele e emita de novo.");
  const t = prompt("Texto da correção (mínimo 15 letras):");
  if (t === null) return;
  if (t.trim().length < 15) { toast("A correção precisa ter pelo menos 15 letras"); return; }
  try {
    const d = await nfeApi("cce?ref=" + encodeURIComponent(n.ref), { metodo: "POST", corpo: { correcao: t.trim() } });
    salvarNFePedido(id, d, amb); toast("Carta de correção registrada ✓");
  } catch (e) { toast(e.message); }
  render(); desenharNFe(id);
}
async function completarClienteCnpj(cliId, pedId) {
  const c = clientes.find((x) => x.id === cliId); if (!c) return;
  toast("Buscando CNPJ…");
  try {
    const r = await fetch("https://brasilapi.com.br/api/cnpj/v1/" + cnpjLimpo(c.cnpj));
    if (!r.ok) throw new Error();
    const d = await r.json();
    const novo = {};
    const pode = (k, v) => { if (v && !String(c[k] || "").trim()) novo[k] = String(v).trim(); };
    pode("endereco", [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(" "));
    pode("numero", d.numero); pode("bairro", d.bairro); pode("cidade", d.municipio);
    pode("uf", d.uf); pode("cep", d.cep); pode("complemento", d.complemento);
    if (d.codigo_municipio_ibge && soDig(c.ibge).length !== 7) novo.ibge = String(d.codigo_municipio_ibge);
    if (!Object.keys(novo).length) { toast("Nada a completar — confira o cadastro"); return; }
    if (!confirm("Completar o cadastro com os dados da Receita?\n\n" + Object.entries(novo).map(([k, v]) => k + ": " + v).join("\n"))) return;
    if (!nuvemOk()) { toast("Precisa de internet"); return; }
    await db.ref("clientes/" + cliId).update(novo);
    Object.assign(c, novo);
    toast("Cadastro completado ✓");
    if (pedId) desenharNFe(pedId);
  } catch (e) { toast("CNPJ não encontrado na Receita"); }
}

/* ---------- tela de configuracao (Menu › Nota Fiscal) ---------- */
let filtroFiscalProd = "pendentes";
let emitenteRascunho = null;
function viewFiscal() {
  if (!ehAdmin) return `<div class="vazio">Somente o administrador.</div>`;
  const c = cfgFiscal();
  const st = nfeStatus;
  const opt = (obj, v) => Object.entries(obj).map(([k, t]) => `<option value="${k}" ${String(v) === k ? "selected" : ""}>${esc(t)}</option>`).join("");
  const conectado = !!(st && st.ok);

  const conexao = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px">🔐 Servidor fiscal</div>
    <div style="font-size:12px;color:#555;margin-bottom:8px">Emissor próprio da Eiko Vida (sem mensalidade). A senha fica só neste aparelho.</div>
    <label class="lb">Endereço do servidor</label>
    <input class="inp" id="nfeServidor" autocomplete="off" inputmode="url" value="${esc(servidorFiscal() || SERVIDOR_SUGERIDO)}" placeholder="${SERVIDOR_SUGERIDO}"/>
    <label class="lb" style="margin-top:8px;display:block">Senha da área fiscal</label>
    <div class="row"><input class="inp" id="nfeChave" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore value="${esc(chaveFiscal())}" placeholder="a mesma cadastrada no Netlify (NFE_CHAVE)" style="margin-top:0"/>
    <button class="btn btn-g btn-sm" type="button" id="nfeChaveOlho" style="flex:0 0 auto" onclick="alternarSenhaFiscal()">👁 Mostrar</button>
    <button class="btn btn-o" onclick="gerarSenhaFiscal()">🎲 Gerar</button></div>
    <div style="font-size:11px;color:#777;margin-top:4px">"Gerar" cria uma senha forte e copia: cole no Netlify na variável NFE_CHAVE.</div>
    <div class="row" style="margin-top:8px"><button class="btn btn-v btn-sm" style="flex:1" onclick="salvarConexaoFiscal()">Salvar e conectar</button>
    ${conectado ? `<button class="btn btn-g btn-sm" style="flex:1" onclick="testarSefaz()">Testar SEFAZ</button>` : ""}</div>
    <div id="nfeConexao" style="margin-top:10px;font-size:13px">${conectado ? faixaAmbiente(st.ambiente) + (st.sefaz ? (st.sefaz.erro ? `<b style="color:#d33">SEFAZ: ${esc(st.sefaz.erro)}</b>` : `SEFAZ: <b>${esc(st.sefaz.cStat)} — ${esc(desEnt(st.sefaz.xMotivo))}</b>`) : "") : ""}</div>
  </div>`;
  if (!conectado) {
    return `<h2 class="tit">Nota Fiscal (NF-e)</h2>${conexao}<div class="card" style="font-size:13px;color:#555">Depois de conectar aparecem: certificado digital, dados da empresa, numeração, regras fiscais e NCM dos produtos.</div>`;
  }

  const ce = st.certificado;
  const certificado = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px">📜 Certificado digital A1</div>
    ${ce ? `<div style="font-size:13px;margin-bottom:8px;${ce.vencido ? "color:#d33" : ""}"><b>${esc(ce.nome || "")}</b><br>CNPJ ${esc(ce.cnpj)} · válido até <b>${esc(new Date(ce.validoAte).toLocaleDateString("pt-BR"))}</b> (${ce.vencido ? "VENCIDO" : ce.diasRestantes + " dias"})</div>`
      : `<div style="font-size:13px;color:#b45309;margin-bottom:8px">${esc(st.erroCert || "Nenhum certificado enviado.")}</div>`}
    <div style="font-size:12px;color:#555;margin-bottom:6px">Vai cifrado para o servidor fiscal da Eiko Vida; não fica no aparelho nem no Firebase.</div>
    ${cartaoCofre(st)}
    <label class="lb" style="font-weight:700">1. Arquivo do certificado (.pfx ou .p12)</label>
    <input class="inp" id="nfeArqCert" type="file" accept=".pfx,.p12,application/x-pkcs12" style="margin-top:2px"/>
    <label class="lb" style="font-weight:700;display:block;margin-top:10px">2. Senha do certificado</label>
    <div style="font-size:12px;color:#555">A senha que a certificadora entregou junto com o arquivo (não é a senha do app nem a da área fiscal).</div>
    <div class="row" style="margin-top:2px"><input class="inp" id="nfeSenhaCert" type="password" name="senha-certificado-a1" autocomplete="new-password" data-lpignore="true" data-1p-ignore placeholder="Digite a senha do certificado" style="margin-top:0;border:2px solid #b45309" onkeydown="this.dataset.dig='1'" onpaste="this.dataset.dig='1'"/>
    <button class="btn btn-g btn-sm" type="button" style="flex:0 0 auto" onclick="const i=document.getElementById('nfeSenhaCert');i.type=i.type==='password'?'text':'password';this.textContent=i.type==='password'?'👁 Mostrar':'🙈 Ocultar'">👁 Mostrar</button></div>
    <button class="btn btn-v btn-sm" style="width:100%;margin-top:8px" onclick="enviarCertificado()">${ce ? "Trocar certificado" : "Enviar certificado"}</button>
  </div>`;

  const e = emitenteRascunho || st.emitente || {};
  const emitente = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px">🏢 Empresa emitente</div>
    <div class="row"><input class="inp" id="emCnpjF" placeholder="CNPJ" value="${esc(e.cnpj || (ce && ce.cnpj) || cnpjLimpo((typeof empresa !== "undefined" && empresa.cnpj) || ""))}" style="margin-top:0"/>
    <button class="btn btn-o" onclick="buscarEmitenteCnpj()">🔍 Receita</button></div>
    <label class="lb" style="margin-top:8px;display:block">Razão social</label><input class="inp" id="emRazaoF" value="${esc(e.razao || "")}"/>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Nome fantasia</label><input class="inp" id="emFantF" value="${esc(e.fantasia || "")}"/></div>
    <div><label class="lb">Inscrição estadual</label><input class="inp" id="emIeF" inputmode="numeric" value="${esc(e.ie || (typeof empresa !== "undefined" && empresa.ie) || "")}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Regime</label><select class="inp" id="emCrtF">${opt({ "1": "Simples Nacional", "2": "Simples - excesso de sublimite", "3": "Regime normal (Lucro Presumido ou Real)" }, e.crt || "1")}</select></div>
    <div><label class="lb">Telefone</label><input class="inp" id="emFoneF" inputmode="tel" value="${esc(e.fone || "")}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CEP</label><input class="inp" id="emCepF" inputmode="numeric" value="${esc(e.cep || "")}"/></div>
    <div><label class="lb">Número</label><input class="inp" id="emNumF" value="${esc(e.numero || "")}"/></div></div>
    <label class="lb" style="margin-top:8px;display:block">Rua</label><input class="inp" id="emRuaF" value="${esc(e.logradouro || "")}"/>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Complemento</label><input class="inp" id="emComplF" value="${esc(e.complemento || "")}"/></div>
    <div><label class="lb">Bairro</label><input class="inp" id="emBairroF" value="${esc(e.bairro || "")}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Cidade</label><input class="inp" id="emCidadeF" value="${esc(e.xMun || "")}"/></div>
    <div><label class="lb">UF</label><select class="inp" id="emUfF"><option value="">—</option>${UFS.map((u) => `<option ${e.uf === u ? "selected" : ""}>${u}</option>`).join("")}</select></div></div>
    <label class="lb" style="margin-top:8px;display:block">Código IBGE do município (preenche sozinho)</label><input class="inp" id="emIbgeF" inputmode="numeric" value="${esc(e.cMun || "")}"/>
    <label class="lb" style="margin-top:8px;display:block">E-mail da empresa</label><input class="inp" id="emEmailF" type="email" value="${esc(e.email || "")}" placeholder="vai na nota como contato do responsável técnico"/>
    <details style="margin-top:10px"><summary style="font-size:13px;font-weight:700;cursor:pointer">Responsável técnico pelo sistema (opcional)</summary>
      <div style="font-size:12px;color:#555;margin:6px 0">A SEFAZ pede na nota quem fez o sistema emissor. Em branco, vai a própria empresa (CNPJ, razão social, e-mail e telefone acima). Se quiser, coloque a empresa que desenvolveu o sistema.</div>
      <div class="fgrid"><div><label class="lb">CNPJ</label><input class="inp" id="emRtCnpjF" inputmode="numeric" value="${esc(e.rtCnpj || "")}"/></div>
      <div><label class="lb">Contato</label><input class="inp" id="emRtContF" value="${esc(e.rtContato || "")}"/></div></div>
      <div class="fgrid" style="margin-top:8px"><div><label class="lb">E-mail</label><input class="inp" id="emRtEmailF" type="email" value="${esc(e.rtEmail || "")}"/></div>
      <div><label class="lb">Telefone</label><input class="inp" id="emRtFoneF" inputmode="tel" value="${esc(e.rtFone || "")}"/></div></div>
    </details>
    <div style="font-size:11px;color:#555;margin-top:6px">Regime normal: a nota sai com ICMS, PIS/COFINS e IBS/CBS calculados pelas regras fiscais abaixo (Lucro Presumido ou Real).</div>
    <button class="btn btn-v btn-sm" style="width:100%;margin-top:10px" onclick="salvarEmitenteFiscal()">Salvar empresa emitente</button>
  </div>`;

  const emProd = st.ambiente === "producao";
  const ambienteCard = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px">🔀 Ambiente da nota</div>
    ${faixaAmbiente(st.ambiente)}
    ${emProd ? `<div style="font-size:12px;color:#555;margin-bottom:8px">Toda nota emitida agora vale na SEFAZ. Para testar sem valor fiscal, volte para homologação.</div>
      <button class="btn btn-g btn-sm" style="width:100%" onclick="trocarAmbienteFiscal('homologacao')">Voltar para homologação (teste)</button>`
    : st.producaoLiberada ? `<div style="font-size:12px;color:#555;margin-bottom:8px">Em homologação as notas são de teste, sem valor fiscal.</div>
      <button class="btn btn-v btn-sm" style="width:100%" onclick="trocarAmbienteFiscal('producao')">Mudar para produção (valor fiscal)</button>`
    : `<div style="font-size:12px;color:#555">Produção ainda não liberada no servidor: no Netlify, a variável NFE_AMBIENTE precisa estar como producao (e um novo deploy).</div>`}
  </div>`;

  const num = st.numeracao || {};
  const quadro = (amb, titulo, cor) => {
    const x = num[amb] || {};
    return `<div style="border:2px solid ${cor};border-radius:12px;padding:10px;margin-top:8px">
      <div style="font-weight:800;color:${cor};font-size:13px">${titulo}</div>
      <div class="fgrid" style="margin-top:6px"><div><label class="lb">Série</label><input class="inp" id="nsSerie_${amb}" inputmode="numeric" value="${esc(x.serie != null ? x.serie : 1)}"/></div>
      <div><label class="lb">Próximo número</label><input class="inp" id="nsProx_${amb}" inputmode="numeric" value="${esc(x.proximo || "")}" placeholder="${amb === "producao" ? "último do Bling + 1" : "1"}"/></div></div>
      <button class="btn btn-g btn-sm" style="width:100%;margin-top:8px" onclick="salvarNumeracaoFiscal('${amb}')">Salvar numeração de ${amb === "producao" ? "produção" : "teste"}</button>
    </div>`;
  };
  const buracos = st.buracos || [];
  const inut = (num.inutilizadas || []).filter((i) => i.ambiente === st.ambiente).slice(-5);
  const numeracao = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">🔢 Numeração das notas</div>
    <div style="font-size:12px;color:#555">Na virada para produção, olhe no Bling o número da <b>última</b> NF-e emitida e a série. Coloque aqui a mesma série e o número seguinte. Se o Bling continuar emitindo na mesma série, os números batem: o sistema pula sozinho número já usado, mas o certo é <b>parar de emitir pelo Bling</b> ou usar <b>outra série</b> aqui (ex.: série 2 começando no 1).</div>
    ${quadro("producao", "PRODUÇÃO (valor fiscal)", "#15803d")}
    ${quadro("homologacao", "TESTE (homologação)", "#b45309")}
    ${buracos.length ? `<div style="margin-top:10px;font-size:13px;color:#d33"><b>Números reservados sem nota</b> (precisam ser inutilizados até o dia 10 do mês seguinte):
      ${buracos.map((b) => `<div style="margin-top:4px">Série ${esc(b.serie)} nº ${esc(b.numero)} <button class="btn btn-r btn-sm" onclick="inutilizarNumero(${Number(b.serie)},${Number(b.numero)},${Number(b.numero)})">Inutilizar</button></div>`).join("")}</div>` : ""}
    <div style="margin-top:10px;font-size:12px;color:#555"><b>Inutilizar faixa</b> (número pulado sem nota): série, de, até</div>
    <div style="display:grid;grid-template-columns:1fr 1.4fr 1.4fr;gap:6px;margin-top:4px">
      <input class="inp" id="inSerie" inputmode="numeric" placeholder="Série" style="margin:0"/><input class="inp" id="inIni" inputmode="numeric" placeholder="De" style="margin:0"/><input class="inp" id="inFim" inputmode="numeric" placeholder="Até" style="margin:0"/></div>
    <button class="btn btn-r btn-sm" style="width:100%;margin-top:6px" onclick="inutilizarNumero(val('inSerie'),val('inIni'),val('inFim'))">Inutilizar na SEFAZ</button>
    ${inut.length ? `<div style="margin-top:8px;font-size:11px;color:#555">Inutilizadas: ${inut.map((i) => "série " + esc(i.serie) + " " + esc(i.ini) + (i.fim !== i.ini ? "–" + esc(i.fim) : "")).join("; ")}</div>` : ""}
  </div>`;

  const normal = regimeNormal();
  const blocoSimples = `
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">ICMS padrão (CSOSN)</label><select class="inp" id="fsSit">${opt(SIT_SIMPLES, c.icmsSit)}</select></div>
    <div><label class="lb">CST PIS / COFINS</label><div class="row"><input class="inp" id="fsPis" inputmode="numeric" value="${esc(c.pisCst)}" style="margin-top:0"/><input class="inp" id="fsCof" inputmode="numeric" value="${esc(c.cofinsCst)}" style="margin-top:0"/></div></div></div>`;
  const blocoNormal = `
    <div style="margin-top:10px;padding:10px;border-radius:10px;background:#f4f7fb">
    <div style="font-weight:700;font-size:13px">Regime normal</div>
    <label class="lb" style="margin-top:6px;display:block">Tributação federal</label><select class="inp" id="fsTrib" onchange="trocarTribFederal(this.value)">${opt({ presumido: TRIB_FEDERAL.presumido.nome, real: TRIB_FEDERAL.real.nome }, c.tribFederal)}</select>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">ICMS padrão (CST)</label><select class="inp" id="fsCst">${opt(SIT_NORMAL, c.icmsCst)}</select></div>
    <div><label class="lb">Alíquota interna ICMS %</label><input class="inp" id="fsAliq" inputmode="decimal" value="${esc(c.aliqInterna)}" placeholder="ex.: 20"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">FCP / fundo de pobreza %</label><input class="inp" id="fsFcp" inputmode="decimal" value="${esc(c.fcp)}"/></div>
    <div><label class="lb">Redução de base % (CST 20)</label><input class="inp" id="fsRed" inputmode="decimal" value="${esc(c.reducaoBase)}"/></div></div>
    <div style="font-size:11px;color:#555;margin-top:4px">Outro estado: alíquota interestadual automática (12%, 7% ou 4% importado).</div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CST PIS/COFINS</label><select class="inp" id="fsPisN">${opt({ "01": "01 - Tributável (alíquota básica)", "04": "04 - Monofásico (revenda)", "06": "06 - Alíquota zero" }, c.pisCstN)}</select></div>
    <div><label class="lb">PIS % / COFINS %</label><div class="row"><input class="inp" id="fsPPis" inputmode="decimal" value="${esc(c.pPIS)}" style="margin-top:0"/><input class="inp" id="fsPCof" inputmode="decimal" value="${esc(c.pCOFINS)}" style="margin-top:0"/></div></div></div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-size:12px"><input type="checkbox" id="fsExcl" ${c.excluirIcms !== false ? "checked" : ""}/> Tirar o ICMS da base do PIS/COFINS (decisão do STF)</label>
    <div style="font-weight:700;font-size:12px;margin-top:10px">IBS / CBS (reforma tributária)</div>
    <div class="fgrid" style="margin-top:6px"><div><label class="lb">CST</label><input class="inp" id="fsIbsCst" inputmode="numeric" value="${esc(c.ibsCst)}"/></div>
    <div><label class="lb">cClassTrib</label><input class="inp" id="fsClass" inputmode="numeric" value="${esc(c.cClassTrib)}"/></div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:6px">
      <div><label class="lb">IBS estado %</label><input class="inp" id="fsIbsUf" inputmode="decimal" value="${esc(c.pIBSUF)}" style="margin:0"/></div>
      <div><label class="lb">IBS município %</label><input class="inp" id="fsIbsMun" inputmode="decimal" value="${esc(c.pIBSMun)}" style="margin:0"/></div>
      <div><label class="lb">CBS %</label><input class="inp" id="fsCbs" inputmode="decimal" value="${esc(c.pCBS)}" style="margin:0"/></div></div>
    <div style="font-size:11px;color:#555;margin-top:4px">2026 é ano de teste: CBS 0,9% e IBS 0,1% só informativos na nota. Atualizar com o contador quando as alíquotas mudarem.</div>
    </div>`;
  const regras = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">📐 Regras fiscais padrão · ${normal ? "regime normal" : "Simples Nacional"}</div>
    <div style="font-size:12px;color:#b45309;margin-bottom:8px">Valores sugeridos para atacado. O regime vem da empresa emitente (acima). <b>Confira cada campo com o contador</b> antes de ir para produção.</div>
    <label class="lb">Natureza da operação</label><input class="inp" id="fsNat" value="${esc(c.natureza)}"/>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP dentro do estado</label><input class="inp" id="fsC1" inputmode="numeric" value="${esc(c.cfopDentro)}"/></div>
    <div><label class="lb">CFOP outro estado</label><input class="inp" id="fsC2" inputmode="numeric" value="${esc(c.cfopFora)}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP outro estado · não contribuinte</label><input class="inp" id="fsC3" inputmode="numeric" value="${esc(c.cfopForaNaoContrib)}"/></div>
    <div><label class="lb">Origem</label><select class="inp" id="fsOri">${opt({ "0": "0 - Nacional", "1": "1 - Importação direta", "2": "2 - Importado no mercado interno" }, c.origem)}</select></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP com ST · dentro</label><input class="inp" id="fsC4" inputmode="numeric" value="${esc(c.cfopStDentro)}"/></div>
    <div><label class="lb">CFOP com ST · outro estado</label><input class="inp" id="fsC5" inputmode="numeric" value="${esc(c.cfopStFora)}"/></div></div>
    ${normal ? blocoNormal : blocoSimples}
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Frete</label><select class="inp" id="fsFre">${opt({ "9": "9 - Sem frete", "0": "0 - Por conta do emitente (CIF)", "1": "1 - Por conta do cliente (FOB)" }, c.modalidadeFrete)}</select></div>
    <div><label class="lb">Presença do comprador</label><select class="inp" id="fsPre">${opt({ "9": "9 - Não presencial", "1": "1 - Presencial", "2": "2 - Internet" }, c.presenca)}</select></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Tributos aproximados % (consumidor final)</label><input class="inp" id="fsTrib12741" inputmode="decimal" value="${esc(c.pTribAprox || "")}" placeholder="pergunte ao contador"/></div>
    <div><label class="lb">Fonte do %</label><input class="inp" id="fsTribFonte" value="${esc(c.fonteTribAprox || "IBPT")}"/></div></div>
    <div style="font-size:11px;color:#555;margin-top:4px">Lei 12.741: na venda a consumidor final, a nota mostra o valor aproximado dos tributos.</div>
    <label class="lb" style="margin-top:8px;display:block">Estados sem retenção de ST (conferidos pelo contador)</label><input class="inp" id="fsUfsSt" value="${esc(c.ufsSemRetencaoSt || "")}" placeholder="ex.: PB, PE, RN"/>
    <div style="font-size:11px;color:#555;margin-top:4px">Venda de cosmético para lojista de outro estado fora desta lista mostra um aviso antes de emitir.</div>
    <label class="lb" style="margin-top:8px;display:block">Informações complementares (saem em toda nota)</label><textarea class="inp" id="fsInf" rows="3">${esc(normal && /SIMPLES NACIONAL/.test(c.infCompl) ? "" : c.infCompl)}</textarea>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:13px;font-weight:700"><input type="checkbox" id="fsOk" ${c.conferido ? "checked" : ""}/> Regras conferidas pelo contador</label>
    <button class="btn btn-v" style="width:100%;margin-top:10px" onclick="salvarRegrasFiscais()">Salvar regras fiscais</button>
  </div>`;

  const sits = sitsRegime();
  const ativos = produtos.filter((p) => p.ativo !== false && (p.marca || "EIKO VIDA") === "EIKO VIDA").sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || "")));
  const semNcm = ativos.filter((p) => soDig(p.ncm).length !== 8);
  const monoSemCst = ativos.filter((p) => NCM_MONOFASICO.test(soDig(p.ncm)) && !p.pisCst);
  const mostra = filtroFiscalProd === "pendentes" ? semNcm : filtroFiscalProd === "mono" ? monoSemCst : ativos;
  const linhas = mostra.slice(0, 200).map((p) => `<div style="border-bottom:1px solid #eee;padding:8px 0">
      <div style="font-size:13px;font-weight:700">${esc(p.nome || "")} <span style="color:#999;font-weight:400">${esc(p.codigo || "")}</span></div>
      <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:6px;margin-top:4px">
        <input class="inp" style="margin:0;padding:8px;${soDig(p.ncm).length === 8 ? "" : "border-color:#d33"}" placeholder="NCM" inputmode="numeric" value="${esc(p.ncm || "")}" onchange="salvarFiscalProd('${p.id}','ncm',this.value)"/>
        <input class="inp" style="margin:0;padding:8px" placeholder="CEST" inputmode="numeric" value="${esc(p.cest || "")}" onchange="salvarFiscalProd('${p.id}','cest',this.value)"/>
        <select class="inp" style="margin:0;padding:8px" onchange="salvarFiscalProd('${p.id}','icmsSit',this.value)"><option value="">ICMS: padrão</option>${opt(sits, p.icmsSit || "")}</select>
        <select class="inp" style="margin:0;padding:8px;${NCM_MONOFASICO.test(soDig(p.ncm)) && !p.pisCst ? "border-color:#f59e0b" : ""}" onchange="salvarFiscalProd('${p.id}','pisCst',this.value)"><option value="">PIS/COFINS: padrão</option>${opt(PIS_PROD, p.pisCst || "")}</select>
      </div></div>`).join("");
  const prods = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">📦 Dados fiscais dos produtos</div>
    <div style="font-size:12px;color:#555;margin-bottom:8px">${semNcm.length ? `<b style="color:#d33">${semNcm.length}</b> produto(s) sem NCM — sem NCM a nota não sai.` : "Todos os produtos ativos têm NCM ✓"} O NCM e o CEST vêm da nota de compra do fornecedor, do Bling ou do contador. Salva sozinho ao sair do campo.</div>
    ${monoSemCst.length ? `<div style="font-size:12px;color:#b45309;margin-bottom:8px"><b>${monoSemCst.length}</b> produto(s) com NCM de cosmético/higiene (3303, 3304, 3305, 3307…), que costumam ser <b>PIS/COFINS monofásico</b>: na revenda, alíquota zero. Confirme com o contador e marque "04 - Monofásico".</div>` : ""}
    <div class="chips"><button class="chip ${filtroFiscalProd === "pendentes" ? "on" : ""}" onclick="filtroFiscalProd='pendentes';render()">Sem NCM (${semNcm.length})</button>
    <button class="chip ${filtroFiscalProd === "mono" ? "on" : ""}" onclick="filtroFiscalProd='mono';render()">Monofásico? (${monoSemCst.length})</button>
    <button class="chip ${filtroFiscalProd === "todos" ? "on" : ""}" onclick="filtroFiscalProd='todos';render()">Todos (${ativos.length})</button></div>
    ${linhas || '<div style="font-size:13px;color:var(--cinza);padding:8px 0">Nada pendente.</div>'}
  </div>`;

  const mesAtual = new Date().toISOString().slice(0, 7);
  const pend = (st.backup && st.backup.pendentes) || [];
  const avisoBackup = pend.length ? `<div class="card" style="border:2px solid #b45309;background:#fffbeb;font-size:13px"><b>Cópia dos XML pendente:</b> baixe o ZIP de ${pend.map((m) => m.split("-").reverse().join("/")).join(", ")} em "XMLs para o contador" (no fim desta tela) e mande ao contador. É a cópia de segurança da guarda de 5 anos.</div>` : "";
  const contador = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">🗃️ XMLs para o contador</div>
    <div style="font-size:12px;color:#555;margin-bottom:8px">Os XML ficam guardados no servidor fiscal (guarda obrigatória de 5 anos). Todo mês, baixe o ZIP e mande para o contador — serve também de cópia de segurança.</div>
    <div class="row"><input class="inp" id="nfeMesZip" type="month" value="${mesAtual}" style="margin-top:0"/>
    <button class="btn btn-v" onclick="baixarZipMes()">Baixar ZIP</button></div>
  </div>`;

  setTimeout(limparSenhaCertAuto, 300); setTimeout(limparSenhaCertAuto, 1500);
  return `<h2 class="tit">Nota Fiscal (NF-e)</h2>${conexao}${ambienteCard}${avisoBackup}${certificado}${emitente}${numeracao}${regras}${prods}${contador}`;
}

// cofre do certificado: chave propria (NFE_COFRE) so no Netlify, diferente da senha do app
function cartaoCofre(st) {
  const cf = st && st.cofre;
  if (!cf || !st.certificado) return "";
  if (cf.separado) return `<div style="font-size:12px;color:#15803d;margin-bottom:8px">🔒 Cofre com chave própria: a senha do app não abre o certificado.</div>`;
  if (cf.aviso) return `<div style="font-size:12px;color:#d33;margin-bottom:8px"><b>Chave do cofre:</b> ${esc(cf.aviso)}</div>`;
  if (!st.producaoLiberada) return "";
  return `<div style="font-size:12px;background:#fffbeb;border:1px solid #f59e0b;border-radius:8px;padding:8px;margin-bottom:8px">
    <b>Proteja o certificado:</b> hoje a senha do app também abre o certificado. Dê a ele uma chave própria (uma vez só):
    <ol style="margin:6px 0 6px 18px;padding:0">
      <li>Toque em <b>Gerar chave do cofre</b> (ela é copiada; não fica guardada neste aparelho).</li>
      <li>No Netlify, projeto do servidor fiscal › Project configuration › Environment variables › <b>Add a variable</b>: nome <b>NFE_COFRE</b>, cole o valor e marque que é secreto.</li>
      <li>Publique de novo o servidor (Deploys › Trigger deploy) e toque aqui em <b>Salvar e conectar</b>.</li>
    </ol>
    Não apague nem troque a NFE_COFRE depois: sem ela o certificado não abre e precisa ser enviado de novo.
    <div class="row" style="margin-top:6px"><input class="inp" id="nfeChaveCofre" readonly placeholder="a chave aparece aqui" style="margin-top:0"/>
    <button class="btn btn-o btn-sm" type="button" style="flex:0 0 auto" onclick="gerarChaveCofre()">🎲 Gerar chave do cofre</button></div>
  </div>`;
}
function gerarChaveCofre() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const r = new Uint32Array(40); crypto.getRandomValues(r);
  const s = Array.from(r, (n) => abc[n % abc.length]).join("");
  const el = document.getElementById("nfeChaveCofre"); if (el) el.value = s;
  const ok = () => toast("Chave do cofre gerada e copiada ✓ Cole no Netlify como NFE_COFRE");
  try { navigator.clipboard.writeText(s).then(ok, () => toast("Chave gerada — copie o campo e cole no Netlify (NFE_COFRE)")); } catch (e) { toast("Chave gerada — copie o campo e cole no Netlify (NFE_COFRE)"); }
}

function gerarSenhaFiscal() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const r = new Uint32Array(24); crypto.getRandomValues(r);
  const s = Array.from(r, (n) => abc[n % abc.length]).join("");
  const el = document.getElementById("nfeChave"); if (el) { el.type = "text"; el.value = s; }
  const olho = document.getElementById("nfeChaveOlho"); if (olho) olho.textContent = "🙈 Ocultar";
  const ok = () => toast("Senha gerada e copiada ✓ Cole no Netlify (NFE_CHAVE) e depois toque em Salvar e conectar");
  try { navigator.clipboard.writeText(s).then(ok, () => toast("Senha gerada — copie o campo e cole no Netlify")); } catch (e) { toast("Senha gerada — copie o campo e cole no Netlify"); }
}
// mostra/oculta a senha da area fiscal guardada neste aparelho (nada sai do aparelho)
function alternarSenhaFiscal() {
  const i = document.getElementById("nfeChave"), b = document.getElementById("nfeChaveOlho");
  if (!i) return;
  i.type = i.type === "password" ? "text" : "password";
  if (b) b.textContent = i.type === "password" ? "👁 Mostrar" : "🙈 Ocultar";
}
async function salvarConexaoFiscal() {
  const s = String(val("nfeServidor") || "").trim().replace(/\/+$/, "");
  const v = String(val("nfeChave") || "").trim();
  if (!/^https:\/\/[^\s]+$/.test(s)) { toast("Endereço do servidor precisa começar com https://"); return; }
  if (v.length < 16) { toast("A senha tem no mínimo 16 caracteres"); return; }
  LS.set("nfe_servidor", s); LS.set("nfe_chave", v);
  if (nuvemOk() && (fiscalCfg || {}).servidor !== s) db.ref("config/fiscal/servidor").set(s);
  const el = document.getElementById("nfeConexao"); if (el) el.textContent = "Conectando…";
  try { await nfeAtualizarStatus(); toast("Conectado ✓"); render(); }
  catch (e) { nfeStatus = null; if (el) el.innerHTML = `<b style="color:#d33">${esc(e.message)}</b>`; }
}
async function testarSefaz() {
  const el = document.getElementById("nfeConexao"); if (el) el.textContent = "Perguntando à SEFAZ…";
  try { await nfeAtualizarStatus(true); render(); } catch (e) { if (el) el.innerHTML = `<b style="color:#d33">${esc(e.message)}</b>`; }
}
function lerArquivoBase64(f) {
  return new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => erro(new Error("Não consegui ler o arquivo")); r.readAsDataURL(f); });
}
// o navegador costuma preencher sozinho campo de senha com a senha salva do app: apaga o que nao foi digitado
function limparSenhaCertAuto() {
  const i = document.getElementById("nfeSenhaCert");
  if (i && i.value && i.dataset.dig !== "1") i.value = "";
}

async function enviarCertificado() {
  const inp = document.getElementById("nfeArqCert");
  const f = inp && inp.files && inp.files[0];
  if (!f) { toast("Escolha o arquivo .pfx do certificado"); return; }
  if (f.size > 50000) { toast("Arquivo grande demais para ser um certificado A1"); return; }
  const campoSenha = document.getElementById("nfeSenhaCert");
  if (campoSenha && campoSenha.value && campoSenha.dataset.dig !== "1") campoSenha.value = "";
  const senha = String((campoSenha || {}).value || "");
  if (!senha) { toast("Digite a senha do certificado no campo 2 (a que veio com o arquivo)"); if (campoSenha) campoSenha.focus(); return; }
  // o nome do arquivo costuma trazer o CNPJ: avisa se nao for o da empresa cadastrada no app
  const cnpjArq = (String(f.name).match(/\d{14}/) || [""])[0];
  const cnpjEmp = cnpjLimpo((typeof empresa !== "undefined" && empresa.cnpj) || (nfeStatus && nfeStatus.emitente && nfeStatus.emitente.cnpj) || "");
  if (cnpjArq && cnpjEmp.length === 14 && cnpjArq.slice(0, 8) !== cnpjEmp.slice(0, 8) &&
    !confirm("Atenção: o nome do arquivo indica o CNPJ " + cnpjArq + ", diferente do CNPJ da empresa (" + cnpjEmp + ").\n\nA NF-e só sai com o certificado do MESMO CNPJ da empresa emitente. Enviar mesmo assim?")) return;
  try {
    toast("Enviando certificado…");
    const d = await nfeApi("certificado", { metodo: "POST", corpo: { pfxBase64: await lerArquivoBase64(f), senha } });
    toast("Certificado guardado ✓ " + (d.certificado.nome || "") + " · CNPJ " + d.certificado.cnpj);
    await nfeAtualizarStatus(); render();
  } catch (e) { toast(e.message); }
}
async function buscarEmitenteCnpj() {
  const cnpj = cnpjLimpo(val("emCnpjF"));
  if (!cnpjOk(cnpj)) { toast("CNPJ inválido: confira os 14 números e letras"); return; }
  toast("Buscando CNPJ…");
  try {
    const r = await fetch("https://brasilapi.com.br/api/cnpj/v1/" + cnpj);
    if (!r.ok) throw new Error();
    const d = await r.json();
    emitenteRascunho = Object.assign({}, nfeStatus && nfeStatus.emitente, {
      cnpj, razao: d.razao_social || "", fantasia: d.nome_fantasia || "",
      ie: soDig(val("emIeF")), crt: d.opcao_pelo_simples === false ? "" : "1",
      logradouro: [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(" "), numero: d.numero || "", complemento: d.complemento || "",
      bairro: d.bairro || "", xMun: d.municipio || "", uf: d.uf || "", cep: soDig(d.cep), cMun: String(d.codigo_municipio_ibge || ""),
      fone: soDig(d.ddd_telefone_1 || ""), email: String(d.email || (nfeStatus && nfeStatus.emitente && nfeStatus.emitente.email) || "").toLowerCase(),
    });
    if (d.opcao_pelo_simples === false) toast("Atenção: a Receita indica que a empresa NÃO é do Simples Nacional");
    else toast("Dados preenchidos ✓ — confira e salve");
    render();
  } catch (e) { toast("CNPJ não encontrado na Receita"); }
}
async function salvarEmitenteFiscal() {
  const d = {
    cnpj: cnpjLimpo(val("emCnpjF")), razao: val("emRazaoF"), fantasia: val("emFantF"), ie: soDig(val("emIeF")), crt: val("emCrtF"),
    fone: soDig(val("emFoneF")), cep: soDig(val("emCepF")), numero: val("emNumF"), logradouro: val("emRuaF"), complemento: val("emComplF"),
    bairro: val("emBairroF"), xMun: val("emCidadeF"), uf: val("emUfF"), cMun: soDig(val("emIbgeF")),
    email: val("emEmailF"), rtCnpj: cnpjLimpo(val("emRtCnpjF")), rtContato: val("emRtContF"), rtEmail: val("emRtEmailF"), rtFone: soDig(val("emRtFoneF")),
  };
  if (d.cMun.length !== 7 && d.xMun && d.uf) { try { d.cMun = await codigoIbge(d.xMun, d.uf); } catch (e) {} }
  try {
    await nfeApi("emitente", { metodo: "POST", corpo: d });
    emitenteRascunho = null; toast("Empresa emitente salva ✓");
    await nfeAtualizarStatus(); render();
  } catch (e) { emitenteRascunho = d; toast(e.message); render(); }
}
async function salvarNumeracaoFiscal(amb) {
  const serie = parseInt(soDig(val("nsSerie_" + amb)) || "0", 10), proximo = parseInt(soDig(val("nsProx_" + amb)) || "0", 10);
  if (!proximo) { toast("Informe o próximo número"); return; }
  if (amb === "producao" && !confirm("Produção: a próxima NF-e com valor fiscal sairá com o número " + proximo + " da série " + serie + ".\n\nConfira no Bling: o último número emitido nessa série precisa ser " + (proximo - 1) + ".\n\nConfirmar?")) return;
  try { await nfeApi("numeracao", { metodo: "POST", corpo: { ambiente: amb, serie, proximo } }); toast("Numeração salva ✓"); await nfeAtualizarStatus(); render(); }
  catch (e) { toast(e.message); }
}
async function trocarAmbienteFiscal(amb) {
  if (!ehAdmin) { toast("Somente o administrador"); return; }
  if (amb === "producao") {
    const c = cfgFiscal(), n = (nfeStatus && nfeStatus.numeracao && nfeStatus.numeracao.producao) || {};
    if (!c.conferido) { toast("Antes, marque \"Regras conferidas pelo contador\" em Regras fiscais"); return; }
    if (!(Number(n.proximo) >= 1)) { toast("Antes, informe a série e o próximo número de produção em Numeração"); return; }
    if (!confirm("Mudar para PRODUÇÃO?\n\nA partir de agora toda NF-e emitida vale na SEFAZ (série " + n.serie + ", próximo número " + n.proximo + ").\nNota errada só se corrige com carta de correção ou cancelamento em até 24 horas.")) return;
  } else if (!confirm("Voltar para HOMOLOGAÇÃO (teste)?\n\nAs próximas notas saem sem valor fiscal, na série de teste.")) return;
  try { await nfeApi("ambiente", { metodo: "POST", corpo: { ambiente: amb } }); await nfeAtualizarStatus(); toast(nfeAmb() === "producao" ? "Emissor em PRODUÇÃO ✓" : "Emissor em HOMOLOGAÇÃO ✓"); render(); }
  catch (e) { toast(e.message); }
}
async function inutilizarNumero(serie, ini, fim) {
  serie = parseInt(serie, 10); ini = parseInt(ini, 10); fim = parseInt(fim || ini, 10);
  if (isNaN(serie) || !(ini > 0) || !(fim >= ini)) { toast("Informe série, de e até"); return; }
  const j = prompt("Motivo da inutilização (mínimo 15 letras). Ex.: Numeracao pulada por falha no sistema emissor", "Numeracao pulada por falha no sistema emissor");
  if (j === null) return;
  if (!confirm("Inutilizar na SEFAZ a série " + serie + ", números " + ini + (fim !== ini ? " a " + fim : "") + "? Esses números nunca mais poderão ser usados.")) return;
  try { const d = await nfeApi("inutilizar", { metodo: "POST", corpo: { serie, ini, fim, justificativa: j } }); toast("Inutilização homologada ✓ " + (d.nProt || "")); await nfeAtualizarStatus(); render(); }
  catch (e) { toast(e.message); }
}
async function baixarZipMes() {
  const mes = val("nfeMesZip");
  if (!/^\d{4}-\d{2}$/.test(mes)) { toast("Escolha o mês"); return; }
  toast("Preparando ZIP…");
  try {
    const r = await nfeApi("zip?mes=" + mes + "&ambiente=" + nfeAmb(), { bruto: true });
    const qtd = r.headers.get("x-quantidade");
    baixarArquivo(await r.blob(), "NFe-EikoVida-" + mes + ".zip");
    toast((qtd || "0") + " nota(s) no ZIP");
  } catch (e) { toast(e.message); }
}
function trocarTribFederal(v) {
  const t = TRIB_FEDERAL[v]; if (!t) return;
  const a = document.getElementById("fsPPis"), b = document.getElementById("fsPCof");
  if (a) a.value = t.pPIS; if (b) b.value = t.pCOFINS;
}
function salvarRegrasFiscais() {
  const c = cfgFiscal();
  const num = (id, padrao) => { const el = document.getElementById(id); return el ? String(el.value || "").replace(",", ".").trim() : padrao; };
  const o = Object.assign({}, c, {
    natureza: val("fsNat") || FISCAL_PADRAO.natureza,
    cfopDentro: soDig(val("fsC1")), cfopFora: soDig(val("fsC2")), cfopForaNaoContrib: soDig(val("fsC3")),
    cfopStDentro: soDig(val("fsC4")), cfopStFora: soDig(val("fsC5")),
    origem: val("fsOri"), modalidadeFrete: val("fsFre"), presenca: val("fsPre"), infCompl: val("fsInf"),
    pTribAprox: num("fsTrib12741", c.pTribAprox), fonteTribAprox: val("fsTribFonte") || "IBPT",
    ufsSemRetencaoSt: String(val("fsUfsSt") || "").toUpperCase().split(/[^A-Z]+/).filter((u) => UFS.includes(u)).join(", "),
    conferido: !!(document.getElementById("fsOk") || {}).checked,
    servidor: (fiscalCfg || {}).servidor || servidorFiscal(),
  });
  if (document.getElementById("fsSit")) {
    o.icmsSit = val("fsSit");
    o.pisCst = soDig(val("fsPis")).padStart(2, "0"); o.cofinsCst = soDig(val("fsCof")).padStart(2, "0");
  }
  if (document.getElementById("fsCst")) {
    Object.assign(o, {
      tribFederal: val("fsTrib"), icmsCst: val("fsCst"), aliqInterna: num("fsAliq", c.aliqInterna), fcp: num("fsFcp", c.fcp) || "0",
      reducaoBase: num("fsRed", c.reducaoBase) || "0", pisCstN: val("fsPisN"), pPIS: num("fsPPis", c.pPIS), pCOFINS: num("fsPCof", c.pCOFINS),
      excluirIcms: !!(document.getElementById("fsExcl") || {}).checked,
      ibsCst: soDig(val("fsIbsCst")).padStart(3, "0"), cClassTrib: soDig(val("fsClass")).padStart(6, "0"),
      pIBSUF: num("fsIbsUf", c.pIBSUF), pIBSMun: num("fsIbsMun", c.pIBSMun), pCBS: num("fsCbs", c.pCBS),
    });
    if (["00", "20"].includes(o.icmsCst) && !(Number(o.aliqInterna) > 0)) { toast("Informe a alíquota interna de ICMS"); return; }
  }
  if (o.pTribAprox && !(Number(o.pTribAprox) > 0 && Number(o.pTribAprox) < 100)) { toast("Tributos aproximados: informe um % entre 0 e 100"); return; }
  const ruins = ["cfopDentro", "cfopFora", "cfopForaNaoContrib", "cfopStDentro", "cfopStFora"].filter((k) => !/^\d{4}$/.test(o[k]));
  if (ruins.length) { toast("CFOP precisa ter 4 dígitos"); return; }
  if (!nuvemOk()) { toast("Precisa de internet para salvar"); return; }
  o.atualizadoEm = new Date().toISOString();
  db.ref("config/fiscal").set(o).then(() => toast("Regras fiscais salvas ✓")).catch(() => toast("Não foi possível salvar"));
  fiscalCfg = o; LS.set("fiscal", o);
}
function salvarFiscalProd(id, campo, valor) {
  let v = String(valor || "").trim();
  if (campo === "ncm" || campo === "cest") v = soDig(v);
  if (campo === "ncm" && v && v.length !== 8) { toast("NCM tem 8 dígitos"); return; }
  if (campo === "cest" && v && v.length !== 7) { toast("CEST tem 7 dígitos"); return; }
  if (!nuvemOk()) { toast("Precisa de internet para salvar"); return; }
  const p = produtos.find((x) => x.id === id); if (p) p[campo] = v;
  db.ref("produtos/" + id).update({ [campo]: v || null }).then(() => toast("Salvo ✓")).catch(() => toast("Não foi possível salvar"));
}

// ao abrir a tela fiscal, ja conecta sozinho se houver servidor e senha neste aparelho
(function () {
  const irOrig = typeof irPara === "function" ? irPara : null;
  if (!irOrig) return;
  window.irPara = function (v) {
    irOrig(v);
    if (v === "fiscal" && ehAdmin && chaveFiscal() && servidorFiscal() && !nfeStatus) nfeAtualizarStatus().then(() => { if (viewAtual === "fiscal") render(); }).catch(() => {});
  };
})();
