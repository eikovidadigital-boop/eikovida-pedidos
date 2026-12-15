// Assinatura digital XMLDSig no padrao da NF-e:
// RSA-SHA1, C14N 1.0 (inclusivo), transformacao enveloped, referencia ao atributo Id.
import { createHash, createSign } from "node:crypto";

export const NS_NFE = "http://www.portalfiscal.inf.br/nfe";
const NS_DSIG = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

// forma canonica do elemento assinado: o namespace herdado aparece no proprio
// elemento e os atributos ficam em ordem alfabetica (regra do C14N)
export function canonico(elemento, ns) {
  const m = /^<([A-Za-z][\w]*)((?:\s+[\w:]+="[^"]*")*)\s*>/.exec(elemento);
  if (!m) throw new Error("Elemento a assinar mal formado");
  const nome = m[1];
  const attrs = [];
  const re = /\s+([\w:]+)="([^"]*)"/g;
  let a;
  while ((a = re.exec(m[2]))) if (a[1] !== "xmlns") attrs.push([a[1], a[2]]);
  attrs.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const abertura = "<" + nome + ' xmlns="' + ns + '"' + attrs.map(([k, v]) => " " + k + '="' + v + '"').join("") + ">";
  return abertura + elemento.slice(m[0].length);
}

function signedInfo(id, digest, comNs) {
  return (
    "<SignedInfo" + (comNs ? ' xmlns="' + NS_DSIG + '"' : "") + ">" +
    '<CanonicalizationMethod Algorithm="' + C14N + '"></CanonicalizationMethod>' +
    '<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></SignatureMethod>' +
    '<Reference URI="#' + id + '"><Transforms>' +
    '<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>' +
    '<Transform Algorithm="' + C14N + '"></Transform>' +
    "</Transforms>" +
    '<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></DigestMethod>' +
    "<DigestValue>" + digest + "</DigestValue></Reference></SignedInfo>"
  );
}

// devolve o bloco <Signature> para colocar logo depois do elemento assinado
export function assinar(elemento, id, chavePem, certBase64, ns = NS_NFE) {
  const digest = createHash("sha1").update(canonico(elemento, ns), "utf8").digest("base64");
  const si = signedInfo(id, digest, true);
  const valor = createSign("RSA-SHA1").update(si, "utf8").sign(chavePem, "base64");
  return (
    '<Signature xmlns="' + NS_DSIG + '">' + signedInfo(id, digest, false) +
    "<SignatureValue>" + valor + "</SignatureValue>" +
    "<KeyInfo><X509Data><X509Certificate>" + certBase64 + "</X509Certificate></X509Data></KeyInfo></Signature>"
  );
}
