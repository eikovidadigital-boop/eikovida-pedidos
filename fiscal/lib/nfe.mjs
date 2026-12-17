// Monta o XML da NF-e modelo 55, leiaute 4.00 (emitente do Simples Nacional).
import { t, g, limpo, dec, decVar } from "./xml.mjs";
import { assinar, NS_NFE } from "./assinatura.mjs";
import { randomInt } from "node:crypto";
import { limparCnpj, cnpjValido, mod11 } from "./cnpj.mjs";

export const CUF = { RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35, PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53 };
const FUSO = { AC: "-05:00", AM: "-04:00", RO: "-04:00", RR: "-04:00", MT: "-04:00", MS: "-04:00" };
export const NOME_HOMOLOG = "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";
const so = (v) => String(v == null ? "" : v).replace(/\D/g, "");

export function dataHora(uf, quando = new Date()) {
  const fuso = FUSO[uf] || "-03:00";
  const min = (fuso[0] === "-" ? -1 : 1) * (parseInt(fuso.slice(1, 3), 10) * 60 + parseInt(fuso.slice(4), 10));
  return new Date(quando.getTime() + min * 60000).toISOString().slice(0, 19) + fuso;
}

// DV da chave: modulo 11 com cada caractere valendo ASCII - 48 (NT 2026.004),
// igual ao calculo antigo quando a chave so tem numeros
export const dvChave = (c43) => mod11(String(c43));
export function montarChave({ uf, quando, cnpj, serie, numero, tpEmis = 1, cNF }) {
  const aamm = dataHora(uf, quando).slice(2, 4) + dataHora(uf, quando).slice(5, 7);
  const base = String(CUF[uf]) + aamm + limparCnpj(cnpj).padStart(14, "0") + "55" + String(serie).padStart(3, "0") + String(numero).padStart(9, "0") + String(tpEmis) + String(cNF).padStart(8, "0");
  return base + dvChave(base);
}
export function cNFAleatorio(numero) {
  let c;
  do { c = String(randomInt(0, 99999999)).padStart(8, "0"); } while (c === String(numero).padStart(8, "0").slice(-8));
  return c;
}

function falha(m) { const e = new Error(m); e.validacao = true; return e; }

function endereco(tagNome, e, fone) {
  return g(tagNome,
    t("xLgr", limpo(e.logradouro, 60)) + t("nro", limpo(e.numero || "S/N", 60)) + t("xCpl", limpo(e.complemento, 60)) +
    t("xBairro", limpo(e.bairro, 60)) + t("cMun", so(e.cMun)) + t("xMun", limpo(e.xMun, 60)) + t("UF", e.uf) +
    t("CEP", so(e.cep)) + t("cPais", "1058") + t("xPais", "Brasil") + t("fone", fone));
}

const r2 = (v) => Math.round((Number(v) || 0) * 100 + 1e-9) / 100;
const pct = (v) => Number(v) || 0;

// ICMS: Simples Nacional (CSOSN) ou regime normal (CST, com calculo)
function icms(sit, orig, crt, base, it) {
  if (crt !== "3") {
    if (["102", "103", "300", "400"].includes(sit)) return { xml: g("ICMSSN102", t("orig", orig) + t("CSOSN", sit)), vBC: 0, vICMS: 0, vFCP: 0 };
    if (sit === "500") return { xml: g("ICMSSN500", t("orig", orig) + t("CSOSN", "500")), vBC: 0, vICMS: 0, vFCP: 0 };
    throw falha("Situação de ICMS " + sit + " não suportada no Simples (use 102, 103, 300, 400 ou 500)");
  }
  if (sit === "00" || sit === "20") {
    const p = pct(it.icms_aliquota);
    if (!(p > 0)) throw falha("Alíquota de ICMS não informada: " + (it.descricao || ""));
    const pRed = sit === "20" ? pct(it.icms_reducao_base) : 0;
    if (sit === "20" && !(pRed > 0 && pRed < 100)) throw falha("CST 20 exige percentual de redução da base: " + (it.descricao || ""));
    const vBC = r2(base * (1 - pRed / 100)), vICMS = r2(vBC * p / 100);
    const pF = pct(it.fcp_percentual), vFCP = pF > 0 ? r2(vBC * pF / 100) : 0;
    const fcp = pF > 0 ? (sit === "20" ? t("vBCFCP", dec(vBC, 2)) : "") + t("pFCP", dec(pF, 4)) + t("vFCP", dec(vFCP, 2)) : "";
    const xml = sit === "00"
      ? g("ICMS00", t("orig", orig) + t("CST", "00") + t("modBC", "3") + t("vBC", dec(vBC, 2)) + t("pICMS", dec(p, 4)) + t("vICMS", dec(vICMS, 2)) + fcp)
      : g("ICMS20", t("orig", orig) + t("CST", "20") + t("modBC", "3") + t("pRedBC", dec(pRed, 4)) + t("vBC", dec(vBC, 2)) + t("pICMS", dec(p, 4)) + t("vICMS", dec(vICMS, 2)) + fcp);
    return { xml, vBC, vICMS, vFCP };
  }
  if (["40", "41", "50"].includes(sit)) return { xml: g("ICMS40", t("orig", orig) + t("CST", sit)), vBC: 0, vICMS: 0, vFCP: 0 };
  if (sit === "60") return { xml: g("ICMS60", t("orig", orig) + t("CST", "60")), vBC: 0, vICMS: 0, vFCP: 0 };
  throw falha("CST de ICMS " + sit + " não suportado no regime normal (use 00, 20, 40, 41, 50 ou 60)");
}
function pisCofins(grupo, cst, base, aliq) {
  const P = grupo === "PIS" ? "PIS" : "COFINS";
  if (cst === "01" || cst === "02") {
    const p = pct(aliq);
    if (!(p > 0)) throw falha("Alíquota de " + P + " não informada");
    const v = r2(base * p / 100);
    return { xml: g(P, g(P + "Aliq", t("CST", cst) + t("vBC", dec(base, 2)) + t("p" + P, dec(p, 4)) + t("v" + P, dec(v, 2)))), v };
  }
  return { xml: pisCofinsSemValor(P, cst), v: 0 };
}
function pisCofinsSemValor(P, cst) {
  if (["04", "05", "06", "07", "08", "09"].includes(cst)) return g(P, g(P + "NT", t("CST", cst)));
  if (["49", "50", "51", "52", "53", "54", "55", "56", "60", "61", "62", "63", "64", "65", "66", "67", "70", "71", "72", "73", "74", "75", "98", "99"].includes(cst))
    return g(P, g(P + "Outr", t("CST", cst) + t("vBC", "0.00") + t("p" + P, "0.0000") + t("v" + P, "0.00")));
  throw falha("CST de " + P + " " + cst + " não suportado (use 01, 02, 04 a 09, 49 ou 99)");
}

// IBS/CBS (reforma tributaria) — obrigatorio no regime normal
function ibsCbs(it, base) {
  const r = it.ibscbs || {};
  const cst = String(r.cst || "000").padStart(3, "0"), cClass = String(r.cClassTrib || "000001").padStart(6, "0");
  if (!/^\d{3}$/.test(cst) || !/^\d{6}$/.test(cClass)) throw falha("CST/cClassTrib de IBS/CBS inválido");
  const pUF = pct(r.pIBSUF), pMun = pct(r.pIBSMun), pCBS = pct(r.pCBS);
  const vBC = r2(Math.max(0, base)), vUF = r2(vBC * pUF / 100), vMun = r2(vBC * pMun / 100), vCBS = r2(vBC * pCBS / 100);
  const xml = g("IBSCBS", t("CST", cst) + t("cClassTrib", cClass) +
    g("gIBSCBS", t("vBC", dec(vBC, 2)) +
      g("gIBSUF", t("pIBSUF", dec(pUF, 4)) + t("vIBSUF", dec(vUF, 2))) +
      g("gIBSMun", t("pIBSMun", dec(pMun, 4)) + t("vIBSMun", dec(vMun, 2))) +
      t("vIBS", dec(r2(vUF + vMun), 2)) +
      g("gCBS", t("pCBS", dec(pCBS, 4)) + t("vCBS", dec(vCBS, 2)))));
  return { xml, vBC, vUF, vMun, vCBS };
}

// nota = objeto montado pelo app (mesmos nomes de campo do nfe.js)
// responsavel tecnico: o informado no cadastro ou, em branco, a propria empresa emitente
export function respTecnico(em) {
  const cnpj = cnpjValido(em.rtCnpj) ? limparCnpj(em.rtCnpj) : limparCnpj(em.cnpj);
  const contato = limpo(em.rtContato || em.razao || "", 60);
  const email = String(em.rtEmail || em.email || "").trim().slice(0, 60);
  let fone = so(em.rtFone || em.fone);
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length < 6) throw falha("Falta o e-mail da empresa (usado como responsável técnico da nota) em Menu › Nota Fiscal › Empresa emitente");
  if (fone.length < 6 || fone.length > 14) throw falha("Falta o telefone da empresa (usado como responsável técnico da nota) em Menu › Nota Fiscal › Empresa emitente");
  if (contato.length < 2) throw falha("Falta o nome de contato do responsável técnico");
  return { cnpj, contato, email, fone };
}

export function montarNFe({ nota, emitente, ambiente, serie, numero, quando = new Date(), cNF }) {
  const em = emitente || {};
  const uf = String(em.uf || "").toUpperCase();
  if (!CUF[uf]) throw falha("UF da empresa não configurada");
  if (limparCnpj(em.cnpj).length !== 14) throw falha("CNPJ da empresa não configurado");
  if (!cnpjValido(em.cnpj)) throw falha("CNPJ da empresa inválido: " + em.cnpj);
  if (so(em.cMun).length !== 7) throw falha("Código IBGE do município da empresa não configurado");
  if (!so(em.ie)) throw falha("Inscrição estadual da empresa não configurada");
  const crt = String(em.crt || "1");
  const tpAmb = ambiente === "producao" ? 1 : 2;
  const items = Array.isArray(nota.items) ? nota.items : [];
  if (!items.length) throw falha("Nota sem itens");
  if (items.length > 990) throw falha("Nota com itens demais");
  const destUf = String(nota.uf_destinatario || "").toUpperCase();
  if (!CUF[destUf]) throw falha("UF do cliente inválida");
  if (so(nota.codigo_municipio_destinatario).length !== 7) throw falha("Código IBGE do município do cliente não encontrado");

  const cnf = cNF || cNFAleatorio(numero);
  const chave = montarChave({ uf, quando, cnpj: em.cnpj, serie, numero, cNF: cnf });
  const id = "NFe" + chave;
  const indPres = Number(nota.presenca_comprador ?? 9);

  const ide =
    t("cUF", CUF[uf]) + t("cNF", cnf) + t("natOp", limpo(nota.natureza_operacao || "Venda de mercadoria", 60)) +
    t("mod", "55") + t("serie", String(Number(serie))) + t("nNF", String(Number(numero))) + t("dhEmi", dataHora(uf, quando)) +
    t("tpNF", "1") + t("idDest", nota.local_destino === 2 ? "2" : "1") + t("cMunFG", so(em.cMun)) + t("tpImp", "1") +
    t("tpEmis", "1") + t("cDV", chave.slice(-1)) + t("tpAmb", tpAmb) + t("finNFe", "1") +
    t("indFinal", nota.consumidor_final ? "1" : "0") + t("indPres", indPres) +
    ([2, 3, 4, 9].includes(indPres) ? t("indIntermed", "0") : "") +
    t("procEmi", "0") + t("verProc", "EikoVida-1.0");

  const emit =
    t("CNPJ", limparCnpj(em.cnpj)) + t("xNome", limpo(em.razao, 60)) + t("xFant", limpo(em.fantasia, 60)) +
    endereco("enderEmit", { ...em, xMun: em.xMun }, so(em.fone).length >= 6 ? so(em.fone).slice(0, 14) : "") +
    t("IE", so(em.ie)) + t("CRT", String(em.crt || "1"));

  const cnpjDest = limparCnpj(nota.cnpj_destinatario), cpfDest = so(nota.cpf_destinatario);
  if (!cnpjDest && !cpfDest) throw falha("Cliente sem CNPJ/CPF");
  if (cnpjDest && !cnpjValido(cnpjDest)) throw falha("CNPJ do cliente inválido: " + nota.cnpj_destinatario);
  const docDest = cnpjDest ? t("CNPJ", cnpjDest) : t("CPF", cpfDest);
  const indIE = Number(nota.indicador_inscricao_estadual_destinatario || 9);
  const dest =
    docDest + t("xNome", tpAmb === 2 ? NOME_HOMOLOG : limpo(nota.nome_destinatario, 60)) +
    endereco("enderDest", {
      logradouro: nota.logradouro_destinatario, numero: nota.numero_destinatario, complemento: nota.complemento_destinatario,
      bairro: nota.bairro_destinatario, cMun: nota.codigo_municipio_destinatario, xMun: nota.municipio_destinatario,
      uf: destUf, cep: nota.cep_destinatario,
    }, so(nota.telefone_destinatario).length >= 6 ? so(nota.telefone_destinatario).slice(0, 14) : "") +
    t("indIEDest", indIE) + (indIE === 1 ? t("IE", so(nota.inscricao_estadual_destinatario)) : "") +
    t("email", limpo(nota.email_destinatario, 60));

  if (crt === "3" && nota.local_destino === 2 && nota.consumidor_final && Number(nota.indicador_inscricao_estadual_destinatario || 9) === 9)
    throw falha("Regime normal: venda para consumidor final não contribuinte de outro estado exige DIFAL (grupo ICMSUFDest) — ainda não suportado. Fale com o contador.");
  let vProd = 0, vDesc = 0, vOutro = 0, vTotTrib = 0;
  const T = { vBC: 0, vICMS: 0, vFCP: 0, vPIS: 0, vCOFINS: 0, vBCIBS: 0, vIBSUF: 0, vIBSMun: 0, vCBS: 0 };
  const det = items.map((it, i) => {
    const qtd = Number(it.quantidade_comercial) || 0, vUn = Number(it.valor_unitario_comercial) || 0;
    const vp = Number(dec(it.valor_bruto ?? qtd * vUn, 2));
    const vd = Number(dec(it.valor_desconto || 0, 2)), vo = Number(dec(it.valor_outras_despesas || 0, 2));
    if (!(qtd > 0) || !(vUn > 0)) throw falha("Item com quantidade ou preço zerado: " + (it.descricao || ""));
    if (so(it.codigo_ncm).length !== 8) throw falha("Item sem NCM: " + (it.descricao || ""));
    vProd += vp; vDesc += vd; vOutro += vo;
    const gtin = [8, 12, 13, 14].includes(so(it.codigo_barras_comercial).length) ? so(it.codigo_barras_comercial) : "SEM GTIN";
    const u = limpo(it.unidade_comercial || "UN", 6) || "UN";
    const prod =
      t("cProd", limpo(it.codigo_produto, 60)) + t("cEAN", gtin) + t("xProd", limpo(it.descricao, 120)) + t("NCM", so(it.codigo_ncm)) +
      t("CEST", so(it.cest).length === 7 ? so(it.cest) : "") + t("CFOP", so(it.cfop)) + t("uCom", u) +
      t("qCom", decVar(qtd, 0, 4) || "0") + t("vUnCom", decVar(vUn, 2, 10)) + t("vProd", dec(vp, 2)) +
      t("cEANTrib", gtin) + t("uTrib", u) + t("qTrib", decVar(qtd, 0, 4)) + t("vUnTrib", decVar(vUn, 2, 10)) +
      (vd > 0 ? t("vDesc", dec(vd, 2)) : "") + (vo > 0 ? t("vOutro", dec(vo, 2)) : "") + t("indTot", "1");
    const base = r2(vp - vd + vo);
    const ic = icms(String(it.icms_situacao_tributaria || (crt === "3" ? "00" : "102")), String(it.icms_origem ?? "0"), crt, base, it);
    const basePC = r2(base - (it.excluir_icms_pis_cofins === false ? 0 : ic.vICMS));
    const pis = pisCofins("PIS", String(it.pis_situacao_tributaria || "49").padStart(2, "0"), basePC, it.pis_aliquota);
    const cof = pisCofins("COFINS", String(it.cofins_situacao_tributaria || "49").padStart(2, "0"), basePC, it.cofins_aliquota);
    T.vBC += ic.vBC; T.vICMS += ic.vICMS; T.vFCP += ic.vFCP; T.vPIS += pis.v; T.vCOFINS += cof.v;
    let rtc = "";
    if (crt === "3") {
      const ib = ibsCbs(it, base - ic.vICMS - ic.vFCP - pis.v - cof.v);
      T.vBCIBS += ib.vBC; T.vIBSUF += ib.vUF; T.vIBSMun += ib.vMun; T.vCBS += ib.vCBS;
      rtc = ib.xml;
    }
    // Lei 12.741 (venda a consumidor final): valor aproximado dos tributos do item
    const vTrib = Number(it.valor_total_tributos) > 0 ? Number(dec(it.valor_total_tributos, 2)) : 0;
    vTotTrib += vTrib;
    const imposto = (vTrib > 0 ? t("vTotTrib", dec(vTrib, 2)) : "") + g("ICMS", ic.xml) + pis.xml + cof.xml + rtc;
    return '<det nItem="' + (i + 1) + '">' + g("prod", prod) + g("imposto", imposto) + "</det>";
  }).join("");

  vProd = Number(dec(vProd, 2)); vDesc = Number(dec(vDesc, 2)); vOutro = Number(dec(vOutro, 2));
  const vNF = Number(dec(vProd - vDesc + vOutro, 2));
  const z = "0.00";
  for (const k of Object.keys(T)) T[k] = r2(T[k]);
  const ibscbsTot = crt === "3" ? g("IBSCBSTot", t("vBCIBSCBS", dec(T.vBCIBS, 2)) +
    g("gIBS", g("gIBSUF", t("vDif", z) + t("vDevTrib", z) + t("vIBSUF", dec(T.vIBSUF, 2))) +
      g("gIBSMun", t("vDif", z) + t("vDevTrib", z) + t("vIBSMun", dec(T.vIBSMun, 2))) +
      t("vIBS", dec(T.vIBSUF + T.vIBSMun, 2)) + t("vCredPres", z) + t("vCredPresCondSus", z)) +
    g("gCBS", t("vDif", z) + t("vDevTrib", z) + t("vCBS", dec(T.vCBS, 2)) + t("vCredPres", z) + t("vCredPresCondSus", z))) : "";
  const total = g("total", g("ICMSTot",
    t("vBC", dec(T.vBC, 2)) + t("vICMS", dec(T.vICMS, 2)) + t("vICMSDeson", z) + t("vFCP", dec(T.vFCP, 2)) + t("vBCST", z) + t("vST", z) + t("vFCPST", z) + t("vFCPSTRet", z) +
    t("vProd", dec(vProd, 2)) + t("vFrete", z) + t("vSeg", z) + t("vDesc", dec(vDesc, 2)) + t("vII", z) + t("vIPI", z) + t("vIPIDevol", z) +
    t("vPIS", dec(T.vPIS, 2)) + t("vCOFINS", dec(T.vCOFINS, 2)) + t("vOutro", dec(vOutro, 2)) + t("vNF", dec(vNF, 2)) +
    (vTotTrib > 0 ? t("vTotTrib", dec(vTotTrib, 2)) : "")) + ibscbsTot);

  const transp = g("transp", t("modFrete", String(nota.modalidade_frete ?? 9)));

  let cobr = "";
  if (Array.isArray(nota.duplicatas) && nota.duplicatas.length) {
    const dups = nota.duplicatas.slice(0, 120);
    const soma = Number(dec(dups.reduce((s, d) => s + Number(d.valor || 0), 0), 2));
    // com uma forma so, as duplicatas cobrem a nota toda; com o pagamento dividido
    // (ex.: parte no Pix, parte no boleto) cobrem so a parte a prazo. A fatura (vLiq)
    // e sempre a soma das duplicatas (regra 851 da SEFAZ).
    const umaForma = !Array.isArray(nota.formas_pagamento) || nota.formas_pagamento.length <= 1;
    if (umaForma ? Math.abs(soma - vNF) > 0.009 : !(soma > 0) || soma - vNF > 0.009) throw falha("Soma das duplicatas diferente do total da nota");
    cobr = g("cobr",
      g("fat", t("nFat", limpo(nota.numero_fatura || numero, 60)) + t("vOrig", dec(soma, 2)) + t("vDesc", z) + t("vLiq", dec(soma, 2))) +
      dups.map((d, k) => g("dup", t("nDup", String(k + 1).padStart(3, "0")) + t("dVenc", d.data_vencimento) + t("vDup", dec(d.valor, 2)))).join(""));
  }

  const fps = Array.isArray(nota.formas_pagamento) && nota.formas_pagamento.length ? nota.formas_pagamento : [{ forma_pagamento: "99", descricao_pagamento: "Outros" }];
  // uma forma: paga a nota toda (como sempre foi). Varias formas: cada uma com o seu
  // valor; a soma tem de fechar com o total (rejeicao 865 se faltar). Passar do total
  // so com dinheiro na conta, e a diferenca vira troco (vTroco).
  if (fps.length > 100) throw falha("No máximo 100 formas de pagamento por nota");
  const tpDe = (p) => String(p.forma_pagamento || "99").padStart(2, "0");
  const valores = fps.length === 1 ? [vNF] : fps.map((p) => Number(dec(p.valor_pagamento, 2)));
  let vTroco = 0;
  if (fps.length > 1) {
    if (valores.some((v) => !(v > 0))) throw falha("Forma de pagamento sem valor: informe quanto foi pago em cada forma");
    const somaPag = r2(valores.reduce((s, v) => s + v, 0));
    const brl = (v) => "R$ " + dec(v, 2).replace(".", ",");
    if (somaPag < vNF - 0.001) throw falha("As formas de pagamento somam " + brl(somaPag) + ", menos que o total da nota (" + brl(vNF) + ")");
    if (somaPag > vNF + 0.001) {
      if (!fps.some((p) => tpDe(p) === "01")) throw falha("As formas de pagamento somam " + brl(somaPag) + ", mais que o total da nota (" + brl(vNF) + "). Só pagamento em dinheiro pode ter troco.");
      vTroco = r2(somaPag - vNF);
    }
  }
  const pag = g("pag", fps.map((p, k) => {
    const tp = tpDe(p);
    return g("detPag",
      t("indPag", p.indicador_pagamento !== undefined ? String(p.indicador_pagamento) : "") + t("tPag", tp) +
      (tp === "99" ? t("xPag", limpo(p.descricao_pagamento || "Outros", 60)) : "") + t("vPag", dec(valores[k], 2)) +
      (["03", "04", "17", "18"].includes(tp) ? g("card", t("tpIntegra", "2")) : ""));
  }).join("") + (vTroco > 0 ? t("vTroco", dec(vTroco, 2)) : ""));

  const infAdic = nota.informacoes_adicionais_contribuinte ? g("infAdic", t("infCpl", limpo(nota.informacoes_adicionais_contribuinte, 5000))) : "";

  // responsavel tecnico (quem fez o sistema emissor): varias SEFAZ exigem (rejeicao 972)
  const rt = respTecnico(em);
  const infRespTec = g("infRespTec", t("CNPJ", rt.cnpj) + t("xContato", rt.contato) + t("email", rt.email) + t("fone", rt.fone));
  const infNFe = '<infNFe versao="4.00" Id="' + id + '">' + g("ide", ide) + g("emit", emit) + g("dest", dest) + det + total + transp + cobr + pag + infAdic + infRespTec + "</infNFe>";
  return { infNFe, chave, id, vNF, cNF: cnf, dhEmi: dataHora(uf, quando) };
}

export function nfeAssinada({ infNFe, id }, cert) {
  return '<NFe xmlns="' + NS_NFE + '">' + infNFe + assinar(infNFe, id, cert.chavePem, cert.certBase64) + "</NFe>";
}

// ---------- eventos (cancelamento e carta de correcao) ----------
const COND_USO = "A Carta de Correcao e disciplinada pelo paragrafo 1o-A do art. 7o do Convenio S/N, de 15 de dezembro de 1970 e pode ser utilizada para regularizacao de erro ocorrido na emissao de documento fiscal, desde que o erro nao esteja relacionado com: I - as variaveis que determinam o valor do imposto tais como: base de calculo, aliquota, diferenca de preco, quantidade, valor da operacao ou da prestacao; II - a correcao de dados cadastrais que implique mudanca do remetente ou do destinatario; III - a data de emissao ou de saida.";

export function montarEvento({ chave, cnpj, ambiente, tipo, seq = 1, protocolo, texto, uf, quando = new Date() }) {
  const tpEvento = tipo === "cancelamento" ? "110111" : "110110";
  const id = "ID" + tpEvento + chave + String(seq).padStart(2, "0");
  const det = tipo === "cancelamento"
    ? g("detEvento", t("descEvento", "Cancelamento") + t("nProt", protocolo) + t("xJust", limpo(texto, 255)), { versao: "1.00" })
    : g("detEvento", t("descEvento", "Carta de Correcao") + t("xCorrecao", limpo(texto, 1000)) + t("xCondUso", COND_USO), { versao: "1.00" });
  const infEvento = '<infEvento Id="' + id + '">' +
    t("cOrgao", chave.slice(0, 2)) + t("tpAmb", ambiente === "producao" ? 1 : 2) + t("CNPJ", limparCnpj(cnpj)) + t("chNFe", chave) +
    t("dhEvento", dataHora(uf, quando)) + t("tpEvento", tpEvento) + t("nSeqEvento", String(seq)) + t("verEvento", "1.00") + det + "</infEvento>";
  return { infEvento, id, tpEvento };
}
export function eventoAssinado(ev, cert) {
  return '<evento xmlns="' + NS_NFE + '" versao="1.00">' + ev.infEvento + assinar(ev.infEvento, ev.id, cert.chavePem, cert.certBase64) + "</evento>";
}

// ---------- inutilizacao de numeracao ----------
export function montarInutilizacao({ uf, cnpj, ambiente, serie, ini, fim, justificativa, quando = new Date() }) {
  const ano = dataHora(uf, quando).slice(2, 4);
  const id = "ID" + CUF[uf] + ano + limparCnpj(cnpj) + "55" + String(serie).padStart(3, "0") + String(ini).padStart(9, "0") + String(fim).padStart(9, "0");
  const infInut = '<infInut Id="' + id + '">' + t("tpAmb", ambiente === "producao" ? 1 : 2) + t("xServ", "INUTILIZAR") + t("cUF", CUF[uf]) +
    t("ano", ano) + t("CNPJ", limparCnpj(cnpj)) + t("mod", "55") + t("serie", String(Number(serie))) + t("nNFIni", String(Number(ini))) +
    t("nNFFin", String(Number(fim))) + t("xJust", limpo(justificativa, 255)) + "</infInut>";
  return { infInut, id };
}
export function inutilizacaoAssinada(inu, cert) {
  return '<inutNFe xmlns="' + NS_NFE + '" versao="4.00">' + inu.infInut + assinar(inu.infInut, inu.id, cert.chavePem, cert.certBase64) + "</inutNFe>";
}
