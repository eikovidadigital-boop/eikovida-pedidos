/* =====================================================================
   NOTA FISCAL ELETRONICA (NF-e modelo 55) — modulo do administrador
   - O navegador monta a nota a partir do pedido e manda para /api/nfe
     (Cloudflare), que repassa para a Focus NFe. A Focus guarda o certificado
     digital, assina, transmite para a SEFAZ e guarda XML/DANFE por 5 anos.
   - Nenhum certificado, token ou senha fica no Firebase nem no repositorio.
   - A senha da area fiscal fica so no aparelho do administrador.
   - Pedido guarda a nota em "nfe" (producao) ou "nfeH" (homologacao/teste).
   ===================================================================== */

let fiscalCfg = {};
let nfeStatus = null;          // resposta de /api/nfe/status (ambiente, cnpj, tokens)
let nfeOcupado = false;

const FISCAL_PADRAO = {
  ufEmitente: "", regime: "1", natureza: "Venda de mercadoria",
  cfopDentro: "5102", cfopFora: "6102", cfopForaNaoContrib: "6108",
  cfopStDentro: "5405", cfopStFora: "6404",
  icmsSit: "102", origem: "0", pisCst: "49", cofinsCst: "49",
  modalidadeFrete: "9", presenca: "9",
  infCompl: "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.",
  conferido: false,
};
// situacoes de ICMS que o modulo sabe emitir sem calculo de imposto
const SIT_SIMPLES = { "101": "101 - Simples com crédito", "102": "102 - Simples sem crédito", "103": "103 - Simples isento (faixa)", "300": "300 - Imune", "400": "400 - Não tributada", "500": "500 - ICMS já cobrado por ST" };
const SIT_NORMAL = { "40": "40 - Isenta", "41": "41 - Não tributada", "60": "60 - ICMS já cobrado por ST" };
const SIT_ST = ["500", "60"];
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

function cfgFiscal() { return Object.assign({}, FISCAL_PADRAO, fiscalCfg || {}); }
function chaveFiscal() { return LS.get("nfe_chave", ""); }
function nfeAmb() { return (nfeStatus && nfeStatus.ambiente) || LS.get("nfe_amb", "homologacao"); }
function nfeCampo(amb) { return (amb || nfeAmb()) === "producao" ? "nfe" : "nfeH"; }
function nfeDoPedido(o, amb) { return (o && o[nfeCampo(amb)]) || null; }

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

/* ---------- conversa com o servidor ---------- */
async function nfeApi(caminho, opcoes) {
  const o = opcoes || {};
  const ch = chaveFiscal();
  if (!ch) throw new Error("Cadastre a senha da área fiscal em Menu › Nota Fiscal");
  const init = { method: o.metodo || "GET", headers: { "x-chave-fiscal": ch }, cache: "no-store" };
  if (o.corpo !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(o.corpo); }
  let r;
  try { r = await fetch("/api/nfe/" + caminho, init); }
  catch (e) { throw new Error("Sem conexão com o servidor fiscal"); }
  if (o.arquivo) {
    if (!r.ok) { let m = "Arquivo indisponível"; try { m = (await r.json()).erro || m; } catch (_) {} throw new Error(m); }
    return r;
  }
  let d = {};
  try { d = await r.json(); } catch (e) {
    throw new Error(r.status === 404 ? "Servidor fiscal ainda não publicado (falta o merge)" : "Resposta inválida do servidor fiscal");
  }
  if (r.status === 401) throw new Error("Senha da área fiscal incorreta");
  if (r.status === 503 && d.travado) throw new Error("Módulo fiscal travado: falta configurar o Cloudflare");
  return d;
}
async function nfeAtualizarStatus() {
  const d = await nfeApi("status");
  if (!d.ok) throw new Error(d.erro || "Servidor fiscal com problema");
  nfeStatus = d; LS.set("nfe_amb", d.ambiente);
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
function cnpjOk(c) {
  c = soDig(c); if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
  const calc = (n) => { const p = n === 12 ? [5,4,3,2,9,8,7,6,5,4,3,2] : [6,5,4,3,2,9,8,7,6,5,4,3,2]; let s = 0; for (let i = 0; i < n; i++) s += +c[i] * p[i]; const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return calc(12) === +c[12] && calc(13) === +c[13];
}
const cent = (v) => Math.round((Number(v) || 0) * 100 + 1e-7) / 100;
function unidadeDe(p) { const u = String((p && p.embalagem) || "UN").split("/")[0].replace(/[^A-Za-z]/g, "").toUpperCase(); return (u || "UN").slice(0, 6); }
function gtinOk(g) { g = soDig(g); return [8, 12, 13, 14].includes(g.length) ? g : ""; }
function agoraComFuso() {
  const d = new Date(), off = -d.getTimezoneOffset(), p = (n) => String(Math.abs(n)).padStart(2, "0");
  const loc = new Date(d.getTime() + off * 60000).toISOString().slice(0, 19);
  return loc + (off >= 0 ? "+" : "-") + p(Math.trunc(off / 60)) + ":" + p(off % 60);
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
function diasDaCondicao(cond) { return String(cond || "").split("/").map((x) => parseInt(x, 10)).filter((n) => !isNaN(n) && n >= 0 && n <= 365); }
function dataMaisDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }

// monta a nota e devolve { nota, erros[], avisos[] }
function montarNota(o) {
  const erros = [], avisos = [], cfg = cfgFiscal();
  const cli = (typeof cliDoPedido === "function" ? cliDoPedido(o) : null) || {};
  const amb = nfeAmb();

  if (!o) return { erros: ["Pedido não encontrado"], avisos };
  if (/cancel/i.test(o.situacao || "")) erros.push("Pedido cancelado");
  const tipo = o.tipo || "Pedido";
  if (tipo !== "Pedido") erros.push("Pedido do tipo \"" + tipo + "\": o módulo emite só nota de venda. " + (tipo === "Orçamento" ? "Converta em pedido antes." : "Bonificação/troca precisam de CFOP próprio (fale com o contador)."));
  if (!UFS.includes(cfg.ufEmitente)) erros.push("Configure a UF da empresa em Menu › Nota Fiscal");
  if (amb === "producao" && !cfg.conferido) erros.push("Em produção: marque \"Regras conferidas pelo contador\" em Menu › Nota Fiscal");

  // destinatario
  if (!cli.id) erros.push("Cliente sem cadastro no sistema — cadastre o cliente e vincule ao pedido");
  const doc = soDig(cli.cnpj);
  const ehCnpj = doc.length === 14, ehCpf = doc.length === 11;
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

  const ieTxt = String(cli.ie || "").trim();
  let indIE = 9, ie = "";
  if (/isent/i.test(ieTxt)) indIE = ehCnpj ? 2 : 9;
  else if (soDig(ieTxt).length >= 2 && ehCnpj) { indIE = 1; ie = soDig(ieTxt); }
  if (ehCnpj && indIE === 9) avisos.push("Cliente com CNPJ e sem inscrição estadual: a nota sai como NÃO contribuinte (consumidor final). Se a loja tem IE, preencha no cadastro antes de emitir.");
  const consumidorFinal = indIE === 9 || !!o.consumidorFinal;
  const dentro = uf === cfg.ufEmitente;
  if (!dentro && consumidorFinal) avisos.push("Venda para outro estado a consumidor final: pode gerar DIFAL a recolher. Confirme com o contador.");

  // itens
  const sitPadrao = String(cfg.icmsSit || "");
  const validas = cfg.regime === "3" ? SIT_NORMAL : SIT_SIMPLES;
  const lista = itensDe(o).filter((i) => Number(i.qtd) > 0);
  if (!lista.length) erros.push("Pedido sem itens");
  const items = [];
  lista.forEach((i, n) => {
    const p = (typeof produtoDoItem === "function" ? produtoDoItem(i) : null) || {};
    const nome = String(i.nome || p.nome || "").trim();
    const ncm = soDig(p.ncm);
    if (!p.id) erros.push("Item sem cadastro de produto: " + nome);
    else if (ncm.length !== 8) erros.push("Produto sem NCM (8 dígitos): " + nome);
    const sit = String(p.icmsSit || sitPadrao);
    if (!validas[sit]) erros.push("Situação de ICMS \"" + sit + "\" não suportada para o regime escolhido: " + nome);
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
      unidade_comercial: unidadeDe(p), unidade_tributavel: unidadeDe(p),
      quantidade_comercial: qtd, quantidade_tributavel: qtd,
      valor_unitario_comercial: Math.round(preco * 1e6) / 1e6, valor_unitario_tributavel: Math.round(preco * 1e6) / 1e6,
      valor_bruto: cent(qtd * preco),
      inclui_no_total: 1,
      icms_origem: String(p.icmsOrigem || cfg.origem || "0"),
      icms_situacao_tributaria: sit,
      pis_situacao_tributaria: cfg.pisCst,
      cofins_situacao_tributaria: cfg.cofinsCst,
    };
    const gt = gtinOk(p.codbarras);
    if (gt) { it.codigo_barras_comercial = gt; it.codigo_barras_tributavel = gt; }
    if (soDig(p.cest).length === 7) it.cest = soDig(p.cest);
    else if (st) avisos.push("Produto com ICMS por ST sem CEST: " + nome);
    items.push(it);
  });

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

  const nota = {
    natureza_operacao: String(cfg.natureza || "Venda de mercadoria").slice(0, 60),
    data_emissao: agoraComFuso(),
    tipo_documento: 1,
    finalidade_emissao: 1,
    local_destino: dentro ? 1 : 2,
    consumidor_final: consumidorFinal ? 1 : 0,
    presenca_comprador: Number(cfg.presenca || 9),
    nome_destinatario: String(cli.nome || o.cliente || "").slice(0, 60),
    indicador_inscricao_estadual_destinatario: indIE,
    logradouro_destinatario: String(cli.endereco || "").slice(0, 60),
    numero_destinatario: String(cli.numero || "S/N").slice(0, 60),
    bairro_destinatario: String(cli.bairro || "").slice(0, 60),
    municipio_destinatario: String(cli.cidade || "").slice(0, 60),
    uf_destinatario: uf,
    cep_destinatario: cep,
    pais_destinatario: "Brasil",
    modalidade_frete: Number(cfg.modalidadeFrete || 9),
    formas_pagamento: [fp],
    items,
  };
  if (![0, 1, 5].includes(nota.presenca_comprador)) nota.indicador_intermediario = 0;
  if (ehCnpj) nota.cnpj_destinatario = doc; else if (ehCpf) nota.cpf_destinatario = doc;
  if (ie) nota.inscricao_estadual_destinatario = ie;
  if (cli.complemento) nota.complemento_destinatario = String(cli.complemento).slice(0, 60);
  if (soDig(cli.ibge).length === 7) nota.codigo_municipio_destinatario = soDig(cli.ibge);
  const fone = soDig(cli.telefone || cli.whatsapp).replace(/^55(?=\d{10,11}$)/, "");
  if (fone.length >= 10 && fone.length <= 11) nota.telefone_destinatario = fone;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(cli.email || "").trim())) nota.email_destinatario = String(cli.email).trim();

  // boleto a prazo: duplicatas pela condicao (ex.: 7/14/21)
  const dias = diasDaCondicao(o.cond);
  if (!aVista && pg.cod === "15" && dias.length) {
    let soma = 0;
    nota.duplicatas = dias.map((d, k) => {
      const v = k === dias.length - 1 ? cent(total - soma) : cent(total / dias.length);
      soma = cent(soma + v);
      return { numero: String(k + 1).padStart(3, "0"), data_vencimento: dataMaisDias(d), valor: v };
    });
    nota.numero_fatura = String(o.numero || "1");
    nota.valor_original_fatura = total;
    nota.valor_liquido_fatura = total;
  }
  const inf = [String(cfg.infCompl || "").trim(), o.numero ? "Pedido nº " + o.numero + "." : "", o.ordemCompra ? "Ordem de compra: " + o.ordemCompra + "." : ""].filter(Boolean).join(" ");
  if (inf) nota.informacoes_adicionais_contribuinte = inf.slice(0, 2000);

  return { nota, erros: [...new Set(erros)], avisos: [...new Set(avisos)], cli, total };
}

/* ---------- selo na Central de Pedidos ---------- */
const NFE_ROTULO = {
  autorizado: ["🧾", "#15803d", "NF-e"], cancelado: ["🧾", "#888", "NF-e cancelada"],
  processando_autorizacao: ["⏳", "#b45309", "NF-e processando"], enviando: ["⏳", "#b45309", "NF-e enviando"],
  erro_autorizacao: ["⚠️", "#d33", "NF-e com erro"], denegado: ["⛔", "#d33", "NF-e denegada"], rejeitada: ["⚠️", "#d33", "NF-e com erro"],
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
  if (n.status === "autorizado") return "Nota fiscal nº " + (n.numero || "") + " (DANFE, cancelar…)";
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

async function abrirNFe(id) {
  if (!ehAdmin) { toast("Somente o administrador"); return; }
  if (typeof fecharSheet === "function") fecharSheet();
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  if (o._pendente) { toast("Pedido ainda não sincronizado"); return; }
  caixaNFe("Nota fiscal · pedido " + esc(o.numero || ""), esc(o.cliente || ""), `<div style="text-align:center;padding:20px;color:var(--cinza)">Conferindo…</div>`);
  if (!chaveFiscal()) {
    document.getElementById("nfeCorpo").innerHTML = `<div style="font-size:13px;margin-bottom:10px">Cadastre a senha da área fiscal neste aparelho para emitir notas.</div>
      <button class="btn btn-v" style="width:100%" onclick="fecharNFe();irPara('fiscal')">Abrir configuração fiscal</button>`;
    return;
  }
  try { await nfeAtualizarStatus(); }
  catch (e) {
    document.getElementById("nfeCorpo").innerHTML = `<div style="color:#d33;font-weight:700;margin-bottom:8px">${esc(e.message)}</div>
      <button class="btn btn-g" style="width:100%" onclick="fecharNFe();irPara('fiscal')">Abrir configuração fiscal</button>`;
    return;
  }
  const n = nfeDoPedido(o);
  if (n && ["processando_autorizacao", "enviando"].includes(n.status)) { await consultarNFe(id, true); return; }
  desenharNFe(id);
}

function desenharNFe(id) {
  const el = document.getElementById("nfeCorpo"); if (!el) return;
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb(), n = nfeDoPedido(o);
  let h = faixaAmbiente(amb);

  if (n && n.status === "autorizado") {
    h += `<div class="card" style="border:2px solid #22c55e;background:#f0fdf4">
      <div style="font-weight:800;color:#15803d">✓ Nota autorizada nº ${esc(n.numero || "")} · série ${esc(n.serie || "")}</div>
      <div style="font-size:11px;color:#555;word-break:break-all;margin-top:4px">Chave: ${esc(n.chave || "")}</div>
      <div style="font-size:11px;color:#555;margin-top:2px">${n.quando ? "Autorizada em " + esc(new Date(n.quando).toLocaleString("pt-BR")) : ""}</div></div>
      <div class="row"><button class="btn btn-v btn-sm" style="flex:1" onclick="baixarArqNFe('${id}','danfe')">📄 DANFE (PDF)</button>
      <button class="btn btn-g btn-sm" style="flex:1" onclick="baixarArqNFe('${id}','xml')">🗂️ XML</button></div>
      <div class="row" style="margin-top:6px"><button class="btn btn-w btn-sm" style="flex:1" onclick="compartilharDanfe('${id}')">📎 Enviar DANFE</button>
      <button class="btn btn-o btn-sm" style="flex:1" onclick="emailNFe('${id}')">✉️ Por e-mail</button></div>
      <div class="row" style="margin-top:6px"><button class="btn btn-g btn-sm" style="flex:1" onclick="cceNFe('${id}')">✏️ Carta de correção</button>
      <button class="btn btn-r btn-sm" style="flex:1" onclick="cancelarNFe('${id}')">🚫 Cancelar nota</button></div>
      ${(n.cce || []).length ? `<div style="font-size:12px;color:#555;margin-top:8px">${n.cce.length} carta(s) de correção · <a href="#" onclick="baixarArqNFe('${id}','cce');return false">baixar a última</a></div>` : ""}`;
    el.innerHTML = h; return;
  }

  if (n && n.status === "cancelado") {
    h += `<div class="card" style="background:#f6f6f6"><b>Nota nº ${esc(n.numero || "")} cancelada</b>
      <div style="font-size:12px;color:#555;margin-top:4px">${esc(n.justificativa || "")}</div>
      <div class="row" style="margin-top:8px"><button class="btn btn-g btn-sm" style="flex:1" onclick="baixarArqNFe('${id}','xmlcancelamento')">XML do cancelamento</button></div></div>`;
  }
  if (n && /erro|rejeit|denegado/.test(n.status || "")) {
    h += `<div class="card" style="border:2px solid #d33;background:#fff5f5"><b style="color:#d33">A SEFAZ não autorizou a última tentativa</b>
      <div style="font-size:13px;margin-top:6px;white-space:pre-wrap">${esc(n.mensagem || "")}</div>
      <div style="font-size:12px;color:#555;margin-top:6px">Corrija o que a mensagem pede (cadastro do cliente, NCM do produto ou regras fiscais) e emita de novo.</div></div>`;
  }

  const m = montarNota(o);
  if (m.erros.length) {
    h += `<div class="card" style="border:2px solid var(--dourado);background:#fffdf5"><b>Falta resolver antes de emitir:</b>
      <ul style="margin:6px 0 0 18px;padding:0;font-size:13px">${m.erros.map((x) => `<li style="margin:3px 0">${esc(x)}</li>`).join("")}</ul></div>`;
    const cli = m.cli || {};
    h += `<div class="row">${cli.id ? `<button class="btn btn-g btn-sm" style="flex:1" onclick="fecharNFe();abrirCadastroCliente('${cli.id}')">👤 Cadastro do cliente</button>` : ""}
      ${cli.id && soDig(cli.cnpj).length === 14 ? `<button class="btn btn-o btn-sm" style="flex:1" onclick="completarClienteCnpj('${cli.id}','${id}')">🔍 Completar pelo CNPJ</button>` : ""}</div>
      <button class="btn btn-g btn-sm" style="width:100%;margin-top:6px" onclick="fecharNFe();irPara('fiscal')">⚙️ Regras fiscais e NCM dos produtos</button>`;
    el.innerHTML = h; return;
  }
  const nota = m.nota;
  h += `<div class="card"><div style="font-size:13px"><b>${esc(m.cli.nome || "")}</b><br>${esc(nota.cnpj_destinatario ? "CNPJ " + nota.cnpj_destinatario : "CPF " + (nota.cpf_destinatario || ""))}
      ${nota.inscricao_estadual_destinatario ? " · IE " + esc(nota.inscricao_estadual_destinatario) : nota.indicador_inscricao_estadual_destinatario === 2 ? " · IE isento" : " · não contribuinte"}<br>
      ${esc(nota.municipio_destinatario)}/${esc(nota.uf_destinatario)} · ${nota.local_destino === 1 ? "dentro do estado" : "outro estado"}</div>
      <div style="font-size:13px;margin-top:8px">${nota.items.length} item(ns) · CFOP ${[...new Set(nota.items.map((i) => i.cfop))].join(", ")}</div>
      <div style="font-size:18px;font-weight:800;margin-top:6px">${brl(m.total)}</div>
      ${nota.duplicatas ? `<div style="font-size:12px;color:#555">${nota.duplicatas.length} duplicata(s): ${nota.duplicatas.map((d) => dataBr(d.data_vencimento + "T12:00:00")).join(", ")}</div>` : ""}</div>`;
  if (m.avisos.length) h += `<div class="card" style="background:#fffbeb;border-color:#f59e0b"><b style="font-size:13px">Atenção</b><ul style="margin:6px 0 0 18px;padding:0;font-size:12px">${m.avisos.map((x) => `<li style="margin:3px 0">${esc(x)}</li>`).join("")}</ul></div>`;
  h += `<button class="btn btn-v" style="width:100%" id="btnEmitirNFe" onclick="emitirNFe('${id}')">🧾 ${amb === "producao" ? "Emitir NF-e" : "Emitir NF-e de teste"}</button>`;
  el.innerHTML = h;
}

async function salvarNFePedido(id, dados, amb) {
  const campo = nfeCampo(amb);
  const o = pedidos.find((x) => x.id === id);
  const atual = (o && o[campo]) || {};
  const novo = limparNFe(Object.assign({}, atual, dados));
  gravarPedido(id, { [campo]: novo });
  return novo;
}
function limparNFe(o) { Object.keys(o).forEach((k) => { if (o[k] === undefined || o[k] === null) delete o[k]; }); return o; }
function mensagemFocus(d) {
  if (!d) return "";
  if (Array.isArray(d.erros) && d.erros.length) return d.erros.map((e) => (e.campo ? e.campo + ": " : "") + (e.mensagem || "")).join("\n");
  return [d.status_sefaz ? "SEFAZ " + d.status_sefaz : "", d.mensagem_sefaz || d.mensagem || d.erro || ""].filter(Boolean).join(" — ");
}
function dadosAutorizada(d) {
  return { status: "autorizado", numero: d.numero || "", serie: d.serie || "", chave: d.chave_nfe || "", mensagem: d.mensagem_sefaz || "", quando: new Date().toISOString() };
}

async function emitirNFe(id) {
  if (nfeOcupado) return;
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb();
  const m = montarNota(o);
  if (m.erros.length) { desenharNFe(id); return; }
  if (m.avisos.length && !confirm("Atenção:\n\n• " + m.avisos.join("\n• ") + "\n\nEmitir mesmo assim?")) return;
  if (amb === "producao" && !confirm("Emitir NF-e com VALOR FISCAL para " + (m.cli.nome || "") + " no valor de " + brl(m.total) + "?")) return;

  const ant = nfeDoPedido(o, amb) || {};
  // nova tentativa so depois de nota cancelada ou denegada; erro de autorizacao reaproveita a mesma referencia
  let tentativa = Number(ant.tentativa) || 1;
  if (["cancelado", "denegado"].includes(ant.status)) tentativa++;
  const base = ("ped" + String(id).replace(/[^A-Za-z0-9_-]/g, "")).slice(0, 52) + "-" + tentativa;
  const ref = (amb === "producao" ? "p-" : "h-") + base;

  nfeOcupado = true;
  const b = document.getElementById("btnEmitirNFe"); if (b) { b.disabled = true; b.textContent = "Enviando para a SEFAZ…"; }
  // grava antes de enviar: se o app fechar no meio, a consulta acha a nota pela referencia
  await salvarNFePedido(id, { ref, tentativa, status: "enviando", ambiente: amb, mensagem: "" }, amb);
  try {
    const d = await nfeApi("emitir", { metodo: "POST", corpo: { ref: base, nota: m.nota } });
    if (d.status === "autorizado") { await salvarNFePedido(id, dadosAutorizada(d), amb); toast("NF-e autorizada ✓"); }
    else if (d.status === "processando_autorizacao" || d.codigo === "already_processed" || d.codigo === "pending_operation") { nfeOcupado = false; await consultarNFe(id, true); return; }
    else if (d.status === "erro_autorizacao" || d.status === "denegado") await salvarNFePedido(id, { status: d.status, mensagem: mensagemFocus(d) }, amb);
    else await salvarNFePedido(id, { status: "rejeitada", mensagem: mensagemFocus(d) || "Erro ao enviar a nota" }, amb);
  } catch (e) {
    toast(e.message);
    await salvarNFePedido(id, { status: "processando_autorizacao", mensagem: "Sem resposta do servidor — toque em Atualizar" }, amb);
  }
  nfeOcupado = false;
  render(); desenharNFe(id);
}

async function consultarNFe(id, aguardar) {
  const o = pedidos.find((x) => x.id === id); if (!o) return;
  const amb = nfeAmb(); const n = nfeDoPedido(o, amb); if (!n || !n.ref) { desenharNFe(id); return; }
  const el = document.getElementById("nfeCorpo");
  const tentativas = aguardar ? 15 : 1;
  for (let k = 0; k < tentativas; k++) {
    if (el) el.innerHTML = faixaAmbiente(amb) + `<div style="text-align:center;padding:20px;color:var(--cinza)">Aguardando a SEFAZ… ${k ? "(" + k * 3 + " s)" : ""}</div>`;
    let d;
    try { d = await nfeApi("consultar?ref=" + encodeURIComponent(n.ref)); }
    catch (e) { toast(e.message); break; }
    if (d.http === 404) { await salvarNFePedido(id, { status: "rejeitada", mensagem: "A nota não chegou à Focus NFe. Pode emitir de novo." }, amb); break; }
    if (d.status === "autorizado") { await salvarNFePedido(id, dadosAutorizada(d), amb); toast("NF-e autorizada ✓"); break; }
    if (d.status === "cancelado") { await salvarNFePedido(id, { status: "cancelado", numero: d.numero || n.numero, chave: d.chave_nfe || n.chave }, amb); break; }
    if (d.status === "erro_autorizacao" || d.status === "denegado") { await salvarNFePedido(id, { status: d.status, mensagem: mensagemFocus(d) }, amb); break; }
    if (d.status === "processando_autorizacao") {
      await salvarNFePedido(id, { status: "processando_autorizacao" }, amb);
      if (k < tentativas - 1) { await new Promise((r) => setTimeout(r, 3000)); continue; }
    }
    break;
  }
  render();
  const atual = nfeDoPedido(pedidos.find((x) => x.id === id), amb);
  if (atual && atual.status === "processando_autorizacao" && el) {
    el.innerHTML = faixaAmbiente(amb) + `<div class="card" style="background:#fffbeb"><b>A SEFAZ ainda está processando.</b><div style="font-size:12px;margin-top:4px">Isso acontece quando a SEFAZ está lenta. Não emita de novo: toque em Atualizar daqui a pouco.</div></div>
      <button class="btn btn-v" style="width:100%" onclick="consultarNFe('${id}',true)">🔄 Atualizar</button>`;
  } else desenharNFe(id);
}

async function obterArquivo(id, tipo) {
  const o = pedidos.find((x) => x.id === id); const n = nfeDoPedido(o);
  if (!n || !n.ref) throw new Error("Nota não encontrada");
  const r = await nfeApi("arquivo?ref=" + encodeURIComponent(n.ref) + "&tipo=" + tipo, { arquivo: true });
  const blob = await r.blob();
  const ext = /xml/.test(tipo) ? "xml" : "pdf";
  const nome = "NFe-" + (n.numero || o.numero || "") + (tipo === "danfe" ? "" : "-" + tipo) + "." + ext;
  return { blob, nome };
}
async function baixarArqNFe(id, tipo) {
  toast("Baixando…");
  try {
    const { blob, nome } = await obterArquivo(id, tipo);
    const u = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = u; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  } catch (e) { toast(e.message); }
}
async function compartilharDanfe(id) {
  toast("Preparando DANFE…");
  try {
    const { blob, nome } = await obterArquivo(id, "danfe");
    const f = new File([blob], nome, { type: "application/pdf" });
    if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: nome });
    else { toast("Este aparelho não compartilha arquivo — baixando"); baixarArqNFe(id, "danfe"); }
  } catch (e) { if (e && e.name !== "AbortError") toast(e.message || "Não foi possível compartilhar"); }
}
async function emailNFe(id) {
  const o = pedidos.find((x) => x.id === id); const cli = cliDoPedido(o) || {};
  const em = prompt("Enviar XML e DANFE para o e-mail:", cli.email || "");
  if (!em) return;
  try {
    const d = await nfeApi("email?ref=" + encodeURIComponent(nfeDoPedido(o).ref), { metodo: "POST", corpo: { emails: em.split(/[,; ]+/) } });
    toast(d.ok ? "E-mail enviado ✓" : (d.erro || mensagemFocus(d) || "Não foi possível enviar"));
  } catch (e) { toast(e.message); }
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
    if (d.status === "cancelado") { await salvarNFePedido(id, { status: "cancelado", justificativa: j.trim(), canceladaEm: new Date().toISOString() }, amb); toast("Nota cancelada ✓"); }
    else toast(mensagemFocus(d) || "A SEFAZ não aceitou o cancelamento");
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
    if (d.status === "autorizado" || d.ok) {
      await salvarNFePedido(id, { cce: (n.cce || []).concat([{ texto: t.trim(), quando: new Date().toISOString() }]) }, amb);
      toast("Carta de correção registrada ✓");
    } else toast(mensagemFocus(d) || "A SEFAZ não aceitou a correção");
  } catch (e) { toast(e.message); }
  render(); desenharNFe(id);
}
async function completarClienteCnpj(cliId, pedId) {
  const c = clientes.find((x) => x.id === cliId); if (!c) return;
  toast("Buscando CNPJ…");
  try {
    const r = await fetch("https://brasilapi.com.br/api/cnpj/v1/" + soDig(c.cnpj));
    if (!r.ok) throw new Error();
    const d = await r.json();
    const novo = {};
    const pode = (k, v) => { if (v && !String(c[k] || "").trim()) novo[k] = String(v).trim(); };
    pode("endereco", [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(" "));
    pode("numero", d.numero); pode("bairro", d.bairro); pode("cidade", d.municipio);
    pode("uf", d.uf); pode("cep", d.cep); pode("complemento", d.complemento);
    if (d.codigo_municipio_ibge) novo.ibge = String(d.codigo_municipio_ibge);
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
function viewFiscal() {
  if (!ehAdmin) return `<div class="vazio">Somente o administrador.</div>`;
  const c = cfgFiscal();
  const st = nfeStatus;
  const opt = (obj, v) => Object.entries(obj).map(([k, t]) => `<option value="${k}" ${String(v) === k ? "selected" : ""}>${esc(t)}</option>`).join("");
  const sits = c.regime === "3" ? SIT_NORMAL : SIT_SIMPLES;
  const conexao = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:6px">🔐 Conexão com o emissor</div>
    <div style="font-size:12px;color:#555;margin-bottom:8px">A senha da área fiscal fica só neste aparelho. O certificado digital fica guardado na Focus NFe, nunca aqui.</div>
    <label class="lb">Senha da área fiscal</label>
    <input class="inp" id="nfeChave" type="password" autocomplete="off" value="${esc(chaveFiscal())}" placeholder="a mesma cadastrada no Cloudflare"/>
    <div class="row" style="margin-top:8px"><button class="btn btn-v btn-sm" style="flex:1" onclick="salvarChaveFiscal()">Salvar e testar</button>
    ${chaveFiscal() ? `<button class="btn btn-r btn-sm" onclick="LS.set('nfe_chave','');nfeStatus=null;render()">Esquecer</button>` : ""}</div>
    <div id="nfeConexao" style="margin-top:10px;font-size:13px">${st ? `${faixaAmbiente(st.ambiente)}CNPJ emitente: <b>${esc(st.cnpj || "não configurado")}</b><br>Token teste: ${st.tokenHomologacao ? "✓" : "✗"} · Token produção: ${st.tokenProducao ? "✓" : "✗"}` : ""}</div>
  </div>`;
  const regras = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">📐 Regras fiscais padrão</div>
    <div style="font-size:12px;color:#b45309;margin-bottom:8px">Valores sugeridos para comércio atacadista no Simples Nacional. <b>Confira cada campo com o contador</b> antes de ir para produção.</div>
    <div class="fgrid"><div><label class="lb">UF da empresa</label><select class="inp" id="fsUf"><option value="">—</option>${UFS.map((u) => `<option ${c.ufEmitente === u ? "selected" : ""}>${u}</option>`).join("")}</select></div>
    <div><label class="lb">Regime</label><select class="inp" id="fsReg">${opt({ "1": "Simples Nacional", "3": "Regime normal" }, c.regime)}</select></div></div>
    <label class="lb" style="margin-top:8px;display:block">Natureza da operação</label><input class="inp" id="fsNat" value="${esc(c.natureza)}"/>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP dentro do estado</label><input class="inp" id="fsC1" inputmode="numeric" value="${esc(c.cfopDentro)}"/></div>
    <div><label class="lb">CFOP outro estado</label><input class="inp" id="fsC2" inputmode="numeric" value="${esc(c.cfopFora)}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP outro estado · não contribuinte</label><input class="inp" id="fsC3" inputmode="numeric" value="${esc(c.cfopForaNaoContrib)}"/></div>
    <div><label class="lb">ICMS padrão (CSOSN/CST)</label><select class="inp" id="fsSit">${opt(sits, c.icmsSit)}</select></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CFOP com ST · dentro</label><input class="inp" id="fsC4" inputmode="numeric" value="${esc(c.cfopStDentro)}"/></div>
    <div><label class="lb">CFOP com ST · outro estado</label><input class="inp" id="fsC5" inputmode="numeric" value="${esc(c.cfopStFora)}"/></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">Origem</label><select class="inp" id="fsOri">${opt({ "0": "0 - Nacional", "1": "1 - Importação direta", "2": "2 - Importado no mercado interno" }, c.origem)}</select></div>
    <div><label class="lb">Frete</label><select class="inp" id="fsFre">${opt({ "9": "9 - Sem frete", "0": "0 - Por conta do emitente (CIF)", "1": "1 - Por conta do cliente (FOB)" }, c.modalidadeFrete)}</select></div></div>
    <div class="fgrid" style="margin-top:8px"><div><label class="lb">CST PIS</label><input class="inp" id="fsPis" inputmode="numeric" value="${esc(c.pisCst)}"/></div>
    <div><label class="lb">CST COFINS</label><input class="inp" id="fsCof" inputmode="numeric" value="${esc(c.cofinsCst)}"/></div></div>
    <label class="lb" style="margin-top:8px;display:block">Presença do comprador</label><select class="inp" id="fsPre">${opt({ "9": "9 - Não presencial (vendedor externo / WhatsApp)", "1": "1 - Presencial", "2": "2 - Internet" }, c.presenca)}</select>
    <label class="lb" style="margin-top:8px;display:block">Informações complementares (saem em toda nota)</label><textarea class="inp" id="fsInf" rows="3">${esc(c.infCompl)}</textarea>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:13px;font-weight:700"><input type="checkbox" id="fsOk" ${c.conferido ? "checked" : ""}/> Regras conferidas pelo contador</label>
    <button class="btn btn-v" style="width:100%;margin-top:10px" onclick="salvarRegrasFiscais()">Salvar regras fiscais</button>
  </div>`;

  const ativos = produtos.filter((p) => p.ativo !== false && (p.marca || "EIKO VIDA") === "EIKO VIDA").sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || "")));
  const semNcm = ativos.filter((p) => soDig(p.ncm).length !== 8);
  const mostra = filtroFiscalProd === "pendentes" ? semNcm : ativos;
  const linhas = mostra.slice(0, 200).map((p) => `<div style="border-bottom:1px solid #eee;padding:8px 0">
      <div style="font-size:13px;font-weight:700">${esc(p.nome || "")} <span style="color:#999;font-weight:400">${esc(p.codigo || "")}</span></div>
      <div style="display:grid;grid-template-columns:1.3fr 1fr 1.4fr;gap:6px;margin-top:4px">
        <input class="inp" style="margin:0;padding:8px;${soDig(p.ncm).length === 8 ? "" : "border-color:#d33"}" placeholder="NCM" inputmode="numeric" value="${esc(p.ncm || "")}" onchange="salvarFiscalProd('${p.id}','ncm',this.value)"/>
        <input class="inp" style="margin:0;padding:8px" placeholder="CEST" inputmode="numeric" value="${esc(p.cest || "")}" onchange="salvarFiscalProd('${p.id}','cest',this.value)"/>
        <select class="inp" style="margin:0;padding:8px" onchange="salvarFiscalProd('${p.id}','icmsSit',this.value)"><option value="">ICMS: padrão</option>${opt(sits, p.icmsSit || "")}</select>
      </div></div>`).join("");
  const prods = `<div class="card">
    <div style="font-weight:700;font-size:14px;margin-bottom:4px">📦 Dados fiscais dos produtos</div>
    <div style="font-size:12px;color:#555;margin-bottom:8px">${semNcm.length ? `<b style="color:#d33">${semNcm.length}</b> produto(s) sem NCM — sem NCM a nota não sai.` : "Todos os produtos ativos têm NCM ✓"} O NCM e o CEST de cada produto vêm da nota de compra do fornecedor ou do contador. Salva sozinho ao sair do campo.</div>
    <div class="chips"><button class="chip ${filtroFiscalProd === "pendentes" ? "on" : ""}" onclick="filtroFiscalProd='pendentes';render()">Sem NCM (${semNcm.length})</button>
    <button class="chip ${filtroFiscalProd === "todos" ? "on" : ""}" onclick="filtroFiscalProd='todos';render()">Todos (${ativos.length})</button></div>
    ${linhas || '<div style="font-size:13px;color:var(--cinza);padding:8px 0">Nada pendente.</div>'}
  </div>`;
  return `<h2 class="tit">Nota Fiscal (NF-e)</h2>${conexao}${regras}${prods}`;
}
async function salvarChaveFiscal() {
  const v = String(val("nfeChave") || "").trim();
  if (v.length < 16) { toast("A senha tem no mínimo 16 caracteres"); return; }
  LS.set("nfe_chave", v);
  const el = document.getElementById("nfeConexao"); if (el) el.textContent = "Testando…";
  try { await nfeAtualizarStatus(); toast("Conectado ✓"); render(); }
  catch (e) { if (el) el.innerHTML = `<b style="color:#d33">${esc(e.message)}</b>`; }
}
function salvarRegrasFiscais() {
  const o = {
    ufEmitente: val("fsUf"), regime: val("fsReg"), natureza: val("fsNat") || FISCAL_PADRAO.natureza,
    cfopDentro: soDig(val("fsC1")), cfopFora: soDig(val("fsC2")), cfopForaNaoContrib: soDig(val("fsC3")),
    cfopStDentro: soDig(val("fsC4")), cfopStFora: soDig(val("fsC5")),
    icmsSit: val("fsSit"), origem: val("fsOri"), modalidadeFrete: val("fsFre"),
    pisCst: soDig(val("fsPis")).padStart(2, "0"), cofinsCst: soDig(val("fsCof")).padStart(2, "0"),
    presenca: val("fsPre"), infCompl: val("fsInf"),
    conferido: !!(document.getElementById("fsOk") || {}).checked,
  };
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
