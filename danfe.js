/* =====================================================================
   DANFE (retrato, A4) gerado no proprio aparelho a partir do XML autorizado.
   Usa o jsPDF que ja esta em lib/. Codigo de barras Code-128C da chave (128A/C quando a chave tem letras).
   ===================================================================== */

// tabela de barras do Code 128 (fonte: JsBarcode, licenca MIT)
const C128 = [11011001100, 11001101100, 11001100110, 10010011000, 10010001100, 10001001100, 10011001000, 10011000100, 10001100100, 11001001000, 11001000100, 11000100100, 10110011100, 10011011100, 10011001110, 10111001100, 10011101100, 10011100110, 11001110010, 11001011100, 11001001110, 11011100100, 11001110100, 11101101110, 11101001100, 11100101100, 11100100110, 11101100100, 11100110100, 11100110010, 11011011000, 11011000110, 11000110110, 10100011000, 10001011000, 10001000110, 10110001000, 10001101000, 10001100010, 11010001000, 11000101000, 11000100010, 10110111000, 10110001110, 10001101110, 10111011000, 10111000110, 10001110110, 11101110110, 11010001110, 11000101110, 11011101000, 11011100010, 11011101110, 11101011000, 11101000110, 11100010110, 11101101000, 11101100010, 11100011010, 11101111010, 11001000010, 11110001010, 10100110000, 10100001100, 10010110000, 10010000110, 10000101100, 10000100110, 10110010000, 10110000100, 10011010000, 10011000010, 10000110100, 10000110010, 11000010010, 11001010000, 11110111010, 11000010100, 10001111010, 10100111100, 10010111100, 10010011110, 10111100100, 10011110100, 10011110010, 11110100100, 11110010100, 11110010010, 11011011110, 11011110110, 11110110110, 10101111000, 10100011110, 10001011110, 10111101000, 10111100010, 11110101000, 11110100010, 10111011110, 10111101110, 11101011110, 11110101110, 11010000100, 11010010000, 11010011100, 1100011101011];
function barras128C(digitos) {
  const cod = [105];
  for (let i = 0; i < digitos.length; i += 2) cod.push(parseInt(digitos.substr(i, 2), 10));
  let soma = cod[0];
  for (let i = 1; i < cod.length; i++) soma += cod[i] * i;
  cod.push(soma % 103, 106);
  return cod.map((c) => String(C128[c])).join("");
}
// chave com letras (CNPJ alfanumerico, NT 2026.004): Code-128C nos trechos so com
// numeros e Code-128A nas letras, trocando de conjunto no meio do codigo
function barras128(txt) {
  txt = String(txt || "");
  if (/^(\d\d)+$/.test(txt)) return barras128C(txt);
  const cod = []; let conj = "", i = 0;
  const numeros = (k) => { let j = k; while (j < txt.length && txt[j] >= "0" && txt[j] <= "9") j++; return j - k; };
  while (i < txt.length) {
    const r = numeros(i);
    if (r >= 2 && (conj === "C" || conj === "" || r >= 4)) {
      if (conj !== "C") { cod.push(conj ? 99 : 105); conj = "C"; }
      for (let k = Math.floor(r / 2); k > 0; k--) { cod.push(parseInt(txt.substr(i, 2), 10)); i += 2; }
    } else {
      if (conj !== "A") { cod.push(conj ? 101 : 103); conj = "A"; }
      cod.push(txt.charCodeAt(i) - 32); i++;
    }
  }
  let soma = cod[0];
  for (let k = 1; k < cod.length; k++) soma += cod[k] * k;
  cod.push(soma % 103, 106);
  return cod.map((c) => String(C128[c])).join("");
}

function danfeLer(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const q = (sel, base) => (base || doc).getElementsByTagNameNS("*", sel);
  const v = (sel, base) => { const e = q(sel, base)[0]; return e ? e.textContent.trim() : ""; };
  const inf = q("infNFe")[0];
  if (!inf) throw new Error("XML sem NF-e");
  const prot = q("infProt")[0];
  const pega = (grupo, campos) => { const g = q(grupo, inf)[0]; const o = {}; campos.forEach((c) => (o[c] = g ? v(c, g) : "")); return o; };
  const ender = (g) => ({ xLgr: v("xLgr", g), nro: v("nro", g), xCpl: v("xCpl", g), xBairro: v("xBairro", g), xMun: v("xMun", g), UF: v("UF", g), CEP: v("CEP", g), fone: v("fone", g) });
  const emitG = q("emit", inf)[0], destG = q("dest", inf)[0];
  return {
    chave: (inf.getAttribute("Id") || "").replace(/^NFe/, ""),
    ide: pega("ide", ["natOp", "serie", "nNF", "dhEmi", "dhSaiEnt", "tpNF", "tpAmb"]),
    emit: { CNPJ: v("CNPJ", emitG), xNome: v("xNome", emitG), xFant: v("xFant", emitG), IE: v("IE", emitG), IEST: v("IEST", emitG), CRT: v("CRT", emitG), ...ender(q("enderEmit", emitG)[0]) },
    dest: { doc: v("CNPJ", destG) || v("CPF", destG), xNome: v("xNome", destG), IE: v("IE", destG), email: v("email", destG), ...ender(q("enderDest", destG)[0]) },
    tot: pega("ICMSTot", ["vBC", "vICMS", "vBCST", "vST", "vProd", "vFrete", "vSeg", "vDesc", "vIPI", "vOutro", "vNF", "vTotTrib"]),
    modFrete: v("modFrete", inf),
    dups: Array.from(q("dup", inf)).map((d) => ({ n: v("nDup", d), venc: v("dVenc", d), valor: v("vDup", d) })),
    itens: Array.from(q("det", inf)).map((d) => {
      const p = q("prod", d)[0], im = q("ICMS", d)[0];
      return { cProd: v("cProd", p), xProd: v("xProd", p), NCM: v("NCM", p), CFOP: v("CFOP", p), uCom: v("uCom", p), qCom: v("qCom", p), vUnCom: v("vUnCom", p), vProd: v("vProd", p), vDesc: v("vDesc", p), cst: (v("orig", im) || "0") + (v("CSOSN", im) || v("CST", im)), vBC: v("vBC", im), vICMS: v("vICMS", im), pICMS: v("pICMS", im) };
    }),
    infCpl: v("infCpl", inf),
    prot: prot ? { nProt: v("nProt", prot), dhRecbto: v("dhRecbto", prot) } : null,
  };
}

function gerarDanfe(xml, opcoes) {
  const op = opcoes || {};
  const JS = (window.jspdf || {}).jsPDF;
  if (!JS) throw new Error("Biblioteca de PDF não carregada");
  const n = danfeLer(xml);
  const pdf = new JS({ unit: "mm", format: "a4" });
  const M = 5, W = 200;
  const num = (s) => Number(s || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const qtd = (s) => Number(s || 0).toLocaleString("pt-BR", { maximumFractionDigits: 4 });
  const unit = (s) => Number(s || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 10 });
  const fdoc = (d) => (d.length === 14 ? d.replace(/([0-9A-Z]{2})([0-9A-Z]{3})([0-9A-Z]{3})([0-9A-Z]{4})(\d{2})/, "$1.$2.$3/$4-$5") : d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4"));
  const fcep = (c) => String(c || "").replace(/(\d{5})(\d{3})/, "$1-$2");
  const fdata = (d) => (d ? d.slice(8, 10) + "/" + d.slice(5, 7) + "/" + d.slice(0, 4) : "");
  const fhora = (d) => (d && d.length > 16 ? d.slice(11, 19) : "");
  const chaveF = n.chave.replace(/(.{4})/g, "$1 ").trim();
  const nNF = String(n.ide.nNF).padStart(9, "0").replace(/(\d{3})(\d{3})(\d{3})/, "$1.$2.$3");
  const modF = { 0: "0-Por conta do Remetente", 1: "1-Por conta do Destinatário", 2: "2-Por conta de Terceiros", 3: "3-Próprio por conta do Remetente", 4: "4-Próprio por conta do Destinatário", 9: "9-Sem Ocorrência de Transporte" }[n.modFrete] || n.modFrete;

  function caixa(x, y, w, h, rotulo, valor, o) {
    const c = o || {};
    pdf.setLineWidth(0.2); pdf.rect(x, y, w, h);
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(5); pdf.text(String(rotulo || "").toUpperCase(), x + 0.8, y + 2.2);
    if (valor !== undefined && valor !== null && valor !== "") {
      pdf.setFont("helvetica", c.negrito ? "bold" : "normal"); pdf.setFontSize(c.tam || 7.5);
      const txt = pdf.splitTextToSize(String(valor), w - 1.6)[0];
      if (c.dir) pdf.text(txt, x + w - 0.8, y + h - 1.2, { align: "right" });
      else if (c.centro) pdf.text(txt, x + w / 2, y + h - 1.2, { align: "center" });
      else pdf.text(txt, x + 0.8, y + h - 1.2);
    }
  }
  function titulo(y, txt) { pdf.setFont("helvetica", "bold"); pdf.setFontSize(6); pdf.text(txt, M, y - 0.6); }
  function marcaDagua() {
    const txt = op.cancelada ? "NF-e CANCELADA" : n.ide.tpAmb === "2" ? "SEM VALOR FISCAL" : "";
    if (!txt) return;
    pdf.saveGraphicsState && pdf.saveGraphicsState();
    try { pdf.setGState(new pdf.GState({ opacity: 0.18 })); } catch (_) {}
    pdf.setTextColor(200, 0, 0); pdf.setFont("helvetica", "bold"); pdf.setFontSize(48);
    pdf.text(txt, 105, 170, { align: "center", angle: 35 });
    pdf.setTextColor(0, 0, 0);
    pdf.restoreGraphicsState && pdf.restoreGraphicsState();
  }

  function cabecalho(pagina, total, completo) {
    let y = M;
    if (completo) {
      // canhoto
      pdf.rect(M, y, 160, 8); pdf.setFont("helvetica", "normal"); pdf.setFontSize(6);
      pdf.text(pdf.splitTextToSize("RECEBEMOS DE " + n.emit.xNome + " OS PRODUTOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. EMISSÃO: " + fdata(n.ide.dhEmi) + " VALOR TOTAL: R$ " + num(n.tot.vNF) + " DESTINATÁRIO: " + n.dest.xNome, 158), M + 1, y + 2.6);
      caixa(M, y + 8, 40, 8, "Data de recebimento");
      caixa(M + 40, y + 8, 120, 8, "Identificação e assinatura do recebedor");
      pdf.rect(M + 160, y, 40, 16); pdf.setFont("helvetica", "bold"); pdf.setFontSize(10);
      pdf.text("NF-e", M + 180, y + 5, { align: "center" }); pdf.setFontSize(8);
      pdf.text("Nº " + nNF, M + 180, y + 10, { align: "center" }); pdf.text("SÉRIE " + String(n.ide.serie).padStart(3, "0"), M + 180, y + 14, { align: "center" });
      y += 18; pdf.setLineDashPattern([1, 1], 0); pdf.line(M, y - 1, M + W, y - 1); pdf.setLineDashPattern([], 0);
    }
    // emitente (com logotipo a esquerda, se houver)
    pdf.rect(M, y, 80, 32);
    const lg = op.logo && op.logo.data ? op.logo : null;
    let cx = M + 40, lt = 76;
    if (lg) {
      const caixaL = 27, esc = Math.min((caixaL - 2) / lg.w, (32 - 4) / lg.h), iw = lg.w * esc, ih = lg.h * esc;
      try { pdf.addImage(lg.data, lg.tipo || "PNG", M + 1 + (caixaL - iw) / 2, y + (32 - ih) / 2, iw, ih); cx = M + 28 + 25.5; lt = 50; } catch (_) {}
    }
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(lg ? 8 : 9);
    const nomeL = pdf.splitTextToSize(n.emit.xNome, lt).slice(0, 3);
    pdf.text(nomeL, cx, y + 6, { align: "center" });
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(lg ? 6.5 : 7);
    const end = [n.emit.xLgr + ", " + n.emit.nro + (n.emit.xCpl ? " " + n.emit.xCpl : ""), n.emit.xBairro + " - " + fcep(n.emit.CEP), n.emit.xMun + " - " + n.emit.UF, n.emit.fone ? "Fone: " + n.emit.fone : ""].filter(Boolean)
      .flatMap((l) => pdf.splitTextToSize(l, lt));
    pdf.text(end, cx, y + 8 + nomeL.length * 3.6, { align: "center" });
    // DANFE
    pdf.rect(M + 80, y, 34, 32);
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(12); pdf.text("DANFE", M + 97, y + 5, { align: "center" });
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(6);
    pdf.text(["Documento Auxiliar da", "Nota Fiscal Eletrônica"], M + 97, y + 8.5, { align: "center" });
    pdf.text(["0 - ENTRADA", "1 - SAÍDA"], M + 84, y + 15);
    pdf.rect(M + 104, y + 12.5, 6, 5); pdf.setFontSize(10); pdf.text(n.ide.tpNF || "1", M + 107, y + 16.4, { align: "center" });
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(8);
    pdf.text("Nº " + nNF, M + 97, y + 22, { align: "center" });
    pdf.text("SÉRIE " + String(n.ide.serie).padStart(3, "0"), M + 97, y + 26, { align: "center" });
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(7); pdf.text("FOLHA " + pagina + "/" + total, M + 97, y + 30, { align: "center" });
    // chave + barras
    pdf.rect(M + 114, y, 86, 32);
    const bits = barras128(n.chave), larg = 80 / bits.length;
    for (let i = 0; i < bits.length; i++) if (bits[i] === "1") pdf.rect(M + 117 + i * larg, y + 2, larg, 11, "F");
    caixa(M + 114, y + 14, 86, 7, "Chave de acesso", chaveF, { tam: 7.2, negrito: true, centro: true });
    pdf.setFontSize(6.5);
    pdf.text(["Consulta de autenticidade no portal nacional da NF-e", "www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora"], M + 157, y + 25, { align: "center" });
    y += 32;
    caixa(M, y, 114, 7, "Natureza da operação", n.ide.natOp);
    caixa(M + 114, y, 86, 7, "Protocolo de autorização de uso", n.prot ? n.prot.nProt + " - " + fdata(n.prot.dhRecbto) + " " + fhora(n.prot.dhRecbto) : "", { centro: true });
    y += 7;
    caixa(M, y, 70, 7, "Inscrição estadual", n.emit.IE);
    caixa(M + 70, y, 60, 7, "Insc. estadual do subst. trib.", n.emit.IEST);
    caixa(M + 130, y, 70, 7, "CNPJ", fdoc(n.emit.CNPJ));
    return y + 9;
  }

  // paginacao dos itens
  const linhas = n.itens.map((it) => ({ it, desc: pdf.setFontSize(6) && pdf.splitTextToSize(it.xProd, 58) }));
  const alturaItem = (l) => Math.max(1, l.desc.length) * 2.6 + 1.2;
  const ESPACO_P1 = 297 - M - 205, ESPACO_PN = 297 - M - 66;
  const paginas = [[]]; let livre = ESPACO_P1 - (n.dups.length ? 9 : 0);
  linhas.forEach((l) => { const h = alturaItem(l); if (h > livre && paginas[paginas.length - 1].length) { paginas.push([]); livre = ESPACO_PN; } paginas[paginas.length - 1].push(l); livre -= h; });
  const total = paginas.length;

  paginas.forEach((pg, ip) => {
    if (ip) pdf.addPage();
    marcaDagua();
    let y = cabecalho(ip + 1, total, ip === 0);
    if (ip === 0) {
      titulo(y + 2, "DESTINATÁRIO / REMETENTE"); y += 2;
      caixa(M, y, 120, 7, "Nome / razão social", n.dest.xNome);
      caixa(M + 120, y, 50, 7, "CNPJ / CPF", fdoc(n.dest.doc), { centro: true });
      caixa(M + 170, y, 30, 7, "Data da emissão", fdata(n.ide.dhEmi), { centro: true }); y += 7;
      caixa(M, y, 100, 7, "Endereço", n.dest.xLgr + ", " + n.dest.nro + (n.dest.xCpl ? " " + n.dest.xCpl : ""));
      caixa(M + 100, y, 45, 7, "Bairro / distrito", n.dest.xBairro);
      caixa(M + 145, y, 25, 7, "CEP", fcep(n.dest.CEP), { centro: true });
      caixa(M + 170, y, 30, 7, "Data da saída", fdata(n.ide.dhSaiEnt), { centro: true }); y += 7;
      caixa(M, y, 75, 7, "Município", n.dest.xMun);
      caixa(M + 75, y, 35, 7, "Fone / fax", n.dest.fone);
      caixa(M + 110, y, 12, 7, "UF", n.dest.UF, { centro: true });
      caixa(M + 122, y, 48, 7, "Inscrição estadual", n.dest.IE);
      caixa(M + 170, y, 30, 7, "Hora da saída", fhora(n.ide.dhSaiEnt), { centro: true }); y += 9;
      if (n.dups.length) {
        titulo(y + 2, "FATURA / DUPLICATAS"); y += 2;
        const lw = W / Math.min(6, n.dups.length);
        n.dups.slice(0, 6).forEach((d, k) => { caixa(M + k * lw, y, lw, 7, "Nº " + d.n + "  venc. " + fdata(d.venc), "R$ " + num(d.valor), { centro: true }); });
        y += 9;
      }
      titulo(y + 2, "CÁLCULO DO IMPOSTO"); y += 2;
      const c1 = W / 5;
      [["Base de cálc. do ICMS", n.tot.vBC], ["Valor do ICMS", n.tot.vICMS], ["Base de cálc. ICMS S.T.", n.tot.vBCST], ["Valor do ICMS subst.", n.tot.vST], ["Valor total dos produtos", n.tot.vProd]]
        .forEach(([r, val], k) => caixa(M + k * c1, y, c1, 7, r, num(val), { dir: true }));
      y += 7;
      const c2 = W / 6;
      [["Valor do frete", n.tot.vFrete], ["Valor do seguro", n.tot.vSeg], ["Desconto", n.tot.vDesc], ["Outras despesas", n.tot.vOutro], ["Valor do IPI", n.tot.vIPI], ["Valor total da nota", n.tot.vNF]]
        .forEach(([r, val], k) => caixa(M + k * c2, y, c2, 7, r, num(val), { dir: true, negrito: k === 5 }));
      y += 9;
      titulo(y + 2, "TRANSPORTADOR / VOLUMES TRANSPORTADOS"); y += 2;
      caixa(M, y, 120, 7, "Razão social", "");
      caixa(M + 120, y, 80, 7, "Frete por conta", modF); y += 9;
    }
    // itens
    titulo(y + 2, "DADOS DOS PRODUTOS / SERVIÇOS"); y += 2;
    const cols = [["Código", 16], ["Descrição do produto / serviço", 60], ["NCM/SH", 13], ["O/CSOSN", 11], ["CFOP", 9], ["UN", 8], ["Quant.", 14], ["Valor unit.", 15], ["Desconto", 13], ["Valor total", 15], ["BC ICMS", 9], ["V. ICMS", 9], ["Alíq.", 8]];
    let x = M; pdf.setFont("helvetica", "normal"); pdf.setFontSize(5);
    cols.forEach(([r, w]) => { pdf.rect(x, y, w, 4); pdf.text(r.toUpperCase(), x + w / 2, y + 2.7, { align: "center" }); x += w; });
    y += 4;
    const topo = y;
    pdf.setFontSize(6);
    pg.forEach((l) => {
      const h = alturaItem(l), it = l.it;
      const vals = [it.cProd, null, it.NCM, it.cst, it.CFOP, it.uCom, qtd(it.qCom), unit(it.vUnCom), it.vDesc ? num(it.vDesc) : "0,00", num(it.vProd), num(it.vBC), num(it.vICMS), it.pICMS ? num(it.pICMS) : "0,00"];
      let cx = M;
      cols.forEach(([, w], k) => {
        if (k === 1) pdf.text(l.desc, cx + 0.8, y + 2.6);
        else pdf.text(pdf.splitTextToSize(String(vals[k] || ""), w - 1)[0], k >= 6 ? cx + w - 0.8 : cx + w / 2, y + 2.6, { align: k >= 6 ? "right" : "center" });
        cx += w;
      });
      y += h;
      pdf.setDrawColor(220); pdf.line(M, y, M + W, y); pdf.setDrawColor(0);
    });
    const fimItens = ip === 0 ? 297 - M - 33 : 297 - M;
    x = M; cols.forEach(([, w]) => { pdf.rect(x, topo, w, fimItens - topo); x += w; });
    if (ip === 0) {
      const yA = 297 - M - 31;
      titulo(yA, "DADOS ADICIONAIS");
      pdf.rect(M, yA, 140, 31); pdf.rect(M + 140, yA, 60, 31);
      pdf.setFontSize(5); pdf.text("INFORMAÇÕES COMPLEMENTARES", M + 0.8, yA + 2.2); pdf.text("RESERVADO AO FISCO", M + 140.8, yA + 2.2);
      pdf.setFontSize(6.5);
      const inf = [n.infCpl, n.dest.email ? "E-mail do destinatário: " + n.dest.email : "", n.ide.tpAmb === "2" ? "NF-e emitida em ambiente de homologação - sem valor fiscal." : ""].filter(Boolean).join(" ");
      pdf.text(pdf.splitTextToSize(inf, 137).slice(0, 10), M + 0.8, yA + 5);
    }
  });
  return pdf;
}
