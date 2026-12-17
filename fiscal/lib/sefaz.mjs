// Conversa direta com a SEFAZ: SOAP 1.2 sobre TLS mutuo (o certificado A1 da empresa
// se identifica na conexao). Confia no servidor da SEFAZ pela cadeia ICP-Brasil + raizes publicas.
import https from "node:https";
import tls from "node:tls";
import { constants } from "node:crypto";
import { CADEIA_ICP } from "./cadeia-icp.mjs";
import { WEBSERVICES } from "./webservices.mjs";
import { tag, bloco } from "./xml.mjs";
import { NS_NFE } from "./assinatura.mjs";

const SERVICO = {
  aut: ["NFeAutorizacao4", "nfeAutorizacaoLote"],
  cons: ["NFeConsultaProtocolo4", "nfeConsultaNF"],
  stat: ["NFeStatusServico4", "nfeStatusServicoNF"],
  evt: ["NFeRecepcaoEvento4", "nfeRecepcaoEvento"],
  inut: ["NFeInutilizacao4", "nfeInutilizacaoNF"],
  cad: ["CadConsultaCadastro4", "consultaCadastro"],
};

// Consulta cadastro de contribuinte (IE do cliente) — so as UF que oferecem o servico.
// Usa sempre o cadastro REAL (producao): e so leitura e o de homologacao nem sempre existe.
const CADASTRO = {
  PE: "https://nfe.sefaz.pe.gov.br/nfe-service/services/CadConsultaCadastro4",
  BA: "https://nfe.sefaz.ba.gov.br/webservices/CadConsultaCadastro4/CadConsultaCadastro4.asmx",
  GO: "https://nfe.sefaz.go.gov.br/nfe/services/CadConsultaCadastro4",
  MG: "https://nfe.fazenda.mg.gov.br/nfe2/services/CadConsultaCadastro4",
  MS: "https://nfe.sefaz.ms.gov.br/ws/CadConsultaCadastro4",
  MT: "https://nfe.sefaz.mt.gov.br/nfews/v2/services/CadConsultaCadastro4",
  PR: "https://nfe.sefa.pr.gov.br/nfe/CadConsultaCadastro4",
  SP: "https://nfe.fazenda.sp.gov.br/ws/cadconsultacadastro4.asmx",
  RS: "https://cad.svrs.rs.gov.br/ws/cadconsultacadastro/cadconsultacadastro4.asmx",
};
const CADASTRO_SVRS = ["AC", "PB", "RN", "SC"];
export function urlCadastro(uf, sobrescrever) {
  if (sobrescrever) return sobrescrever.replace(/\/$/, "") + "/cad";
  uf = String(uf || "").toUpperCase();
  if (CADASTRO[uf]) return CADASTRO[uf];
  if (CADASTRO_SVRS.includes(uf)) return "https://cad.svrs.rs.gov.br/ws/cadconsultacadastro/cadconsultacadastro4.asmx";
  return "";
}
let CAS = null;
function cas(extra) {
  if (!CAS) CAS = [...tls.rootCertificates, ...CADEIA_ICP];
  return extra ? CAS.concat(extra) : CAS;
}

export function urlServico(uf, ambiente, servico, sobrescrever) {
  if (sobrescrever) return sobrescrever.replace(/\/$/, "") + "/" + servico;
  const u = ((WEBSERVICES[ambiente] || {})[uf] || {})[servico];
  if (!u) throw new Error("Webservice da SEFAZ não encontrado para " + uf);
  return u;
}

export function soap(servico, xml) {
  const [ns] = SERVICO[servico];
  return '<?xml version="1.0" encoding="UTF-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/' + ns + '">' + xml + "</nfeDadosMsg></soap12:Body></soap12:Envelope>";
}

export function chamar({ url, servico, xml, cert, timeoutMs = 7000, caExtra }) {
  const [ns, op] = SERVICO[servico];
  const corpo = soap(servico, xml);
  const u = new URL(url);
  return new Promise((ok, erro) => {
    // limite TOTAL da chamada (o "timeout" do https so conta tempo parado; resposta pingada passaria dele)
    const relogioTotal = setTimeout(() => req.destroy(Object.assign(new Error("A SEFAZ não respondeu a tempo"), { rede: true, timeout: true })), timeoutMs);
    const fim = (f) => (v) => { clearTimeout(relogioTotal); f(v); };
    ok = fim(ok); erro = fim(erro);
    const req = https.request({
      method: "POST", hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
      key: cert.chavePem, cert: cert.cadeiaPem || cert.certPem, ca: cas(caExtra),
      minVersion: "TLSv1.2", ciphers: "DEFAULT@SECLEVEL=1",
      secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
      servername: u.hostname,
      headers: {
        "Content-Type": 'application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/' + ns + "/" + op + '"',
        "Content-Length": Buffer.byteLength(corpo),
      },
      timeout: timeoutMs,
    }, (res) => {
      const partes = [];
      res.on("data", (c) => partes.push(c));
      res.on("end", () => {
        const txt = Buffer.concat(partes).toString("utf8");
        if (res.statusCode >= 400 && !/cStat/.test(txt)) {
          const e = new Error("SEFAZ respondeu HTTP " + res.statusCode + (tag(txt, "Text") ? ": " + tag(txt, "Text") : ""));
          e.rede = true; return erro(e);
        }
        ok(txt);
      });
    });
    req.on("timeout", () => { req.destroy(Object.assign(new Error("A SEFAZ não respondeu a tempo"), { rede: true, timeout: true })); });
    req.on("error", (e) => erro(Object.assign(new Error(e.timeout ? e.message : "Falha de conexão com a SEFAZ: " + (e.code || e.message)), { rede: true, timeout: !!e.timeout })));
    req.end(corpo);
  });
}

// ---- mensagens ----
export const msgAutorizacao = (nfeXml, idLote) =>
  '<enviNFe xmlns="' + NS_NFE + '" versao="4.00"><idLote>' + idLote + "</idLote><indSinc>1</indSinc>" + nfeXml + "</enviNFe>";
export const msgConsulta = (chave, tpAmb) =>
  '<consSitNFe xmlns="' + NS_NFE + '" versao="4.00"><tpAmb>' + tpAmb + "</tpAmb><xServ>CONSULTAR</xServ><chNFe>" + chave + "</chNFe></consSitNFe>";
export const msgStatus = (cUF, tpAmb) =>
  '<consStatServ xmlns="' + NS_NFE + '" versao="4.00"><tpAmb>' + tpAmb + "</tpAmb><cUF>" + cUF + "</cUF><xServ>STATUS</xServ></consStatServ>";
export const msgEvento = (eventoXml, idLote) =>
  '<envEvento xmlns="' + NS_NFE + '" versao="1.00"><idLote>' + idLote + "</idLote>" + eventoXml + "</envEvento>";

export const msgCadastro = (uf, doc) =>
  '<ConsCad xmlns="' + NS_NFE + '" versao="2.00"><infCons><xServ>CONS-CAD</xServ><UF>' + uf + "</UF>" +
  (String(doc).length === 14 ? "<CNPJ>" + doc + "</CNPJ>" : "<CPF>" + doc + "</CPF>") + "</infCons></ConsCad>";

// ---- leitura das respostas ----
// a SEFAZ manda acentos como entidade XML (Rejei&#xE7;&#xE3;o): devolve o texto legivel
export function desentidade(v) {
  return String(v || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
export function lerProtocolo(resp) {
  const prot = bloco(resp, "protNFe");
  const inf = prot ? tag(prot, "infProt") : "";
  return {
    cStatLote: tag(resp, "cStat"), xMotivoLote: desentidade(tag(resp, "xMotivo")),
    prot, cStat: inf ? tag(inf, "cStat") : "", xMotivo: inf ? desentidade(tag(inf, "xMotivo")) : "",
    nProt: inf ? tag(inf, "nProt") : "", dhRecbto: inf ? tag(inf, "dhRecbto") : "", chave: inf ? tag(inf, "chNFe") : "",
  };
}
export function lerEvento(resp) {
  const ret = bloco(resp, "retEvento");
  const inf = ret ? tag(ret, "infEvento") : "";
  return {
    cStatLote: tag(resp, "cStat"), xMotivoLote: desentidade(tag(resp, "xMotivo")), ret,
    cStat: inf ? tag(inf, "cStat") : "", xMotivo: inf ? desentidade(tag(inf, "xMotivo")) : "", nProt: inf ? tag(inf, "nProt") : "",
    dhRegEvento: inf ? tag(inf, "dhRegEvento") : "",
  };
}
// protNFe dentro do nfeProc precisa do namespace explicito quando vier com prefixo
export function nfeProc(nfeXml, protXml) {
  let p = protXml.replace(/<(\/?)\w+:/g, "<$1").replace(/\sxmlns:\w+="[^"]*"/g, "");
  if (!/^<protNFe[^>]*xmlns=/.test(p)) p = p.replace(/^<protNFe/, '<protNFe xmlns="' + NS_NFE + '"');
  return '<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="' + NS_NFE + '" versao="4.00">' + nfeXml + p + "</nfeProc>";
}
export function procEvento(eventoXml, retXml) {
  let r = retXml.replace(/<(\/?)\w+:/g, "<$1").replace(/\sxmlns:\w+="[^"]*"/g, "");
  if (!/^<retEvento[^>]*xmlns=/.test(r)) r = r.replace(/^<retEvento/, '<retEvento xmlns="' + NS_NFE + '"');
  return '<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="' + NS_NFE + '" versao="1.00">' + eventoXml + r + "</procEventoNFe>";
}

// resposta da consulta cadastro: lista de inscricoes do documento na UF
export function lerCadastro(resp) {
  const ret = bloco(resp, "retConsCad");
  const cons = tag(ret, "infCons");
  const lista = [];
  const re = /<(?:\w+:)?infCad>([\s\S]*?)<\/(?:\w+:)?infCad>/g; let m;
  while ((m = re.exec(cons))) {
    const c = m[1];
    lista.push({
      ie: tag(c, "IE"), cnpj: tag(c, "CNPJ"), cpf: tag(c, "CPF"), uf: tag(c, "UF"),
      situacao: tag(c, "cSit"), credNFe: tag(c, "indCredNFe"), nome: desentidade(tag(c, "xNome")),
      fantasia: desentidade(tag(c, "xFant")), regime: desentidade(tag(c, "xRegApur")),
      inicio: tag(c, "dIniAtiv"), ultSit: tag(c, "dUltSit"), baixa: tag(c, "dBaixa"),
      municipio: desentidade(tag(c, "xMun")), cMun: tag(c, "cMun"),
    });
  }
  return { cStat: tag(cons, "cStat") || tag(ret, "cStat"), xMotivo: desentidade(tag(cons, "xMotivo") || tag(ret, "xMotivo")), lista };
}
