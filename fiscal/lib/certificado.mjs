// Certificado digital A1 (.pfx): leitura, conferencia e cofre cifrado.
// O .pfx e a senha ficam guardados CIFRADOS (AES-256-GCM). A chave do cofre sai de
// NFE_COFRE (so no Netlify, diferente da senha do app). Cofre antigo (v1, pela NFE_CHAVE)
// ainda abre e e trocado sozinho para v2 quando NFE_COFRE existe.
import forge from "node-forge";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

function abrirP12(asn1, senha) {
  try { return { p12: forge.pkcs12.pkcs12FromAsn1(asn1, senha) }; }
  catch (e) { return { erro: e }; }
}
export function lerPfx(pfxBase64, senha) {
  let asn1;
  try {
    const der = forge.util.decode64(String(pfxBase64 || ""));
    if (!der || der.charCodeAt(0) !== 0x30) throw new Error("nao-der");
    asn1 = forge.asn1.fromDer(der, false);
  } catch (e) {
    throw new Error("Este arquivo não é um certificado A1. Escolha o arquivo .pfx (ou .p12) que a certificadora entregou — não serve .cer, .crt, .zip nem print.");
  }
  const s = String(senha == null ? "" : senha);
  let r = abrirP12(asn1, s);
  // senha copiada com espaco ou quebra de linha no fim
  if (r.erro && s !== s.trim()) r = abrirP12(asn1, s.trim());
  if (r.erro) {
    if (/MAC|password/i.test(r.erro.message || "")) throw new Error("A senha do certificado não confere. Confira maiúsculas e minúsculas e se é a senha DESTE arquivo (cada certificado tem a sua).");
    throw new Error("Não consegui abrir o certificado (" + String(r.erro.message || "formato não suportado").slice(0, 120) + ").");
  }
  const p12 = r.p12;
  const chaves = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  if (!chaves.length || !chaves[0].key) throw new Error("O arquivo não tem a chave privada (exporte o certificado com a chave)");
  const chave = chaves[0].key;
  // certificado da empresa = o que combina com a chave privada
  const folha = certs.find((c) => c.publicKey && c.publicKey.n && c.publicKey.n.equals(chave.n)) || certs[0];
  if (!folha) throw new Error("Certificado não encontrado dentro do arquivo");
  const derFolha = forge.asn1.toDer(forge.pki.certificateToAsn1(folha)).getBytes();
  const cn = (folha.subject.getField("CN") || {}).value || "";
  let cnpj = "";
  const m1 = /:([0-9A-Z]{12}\d{2})\s*$/i.exec(cn);
  if (m1) cnpj = m1[1].toUpperCase();
  if (!cnpj) {
    // OID ICP-Brasil 2.16.76.1.3.3 = CNPJ da pessoa juridica
    const m2 = /\x06\x05\x60\x4c\x01\x03\x03[\s\S]{2,10}?([0-9A-Z]{12}\d{2})/.exec(derFolha);
    if (m2) cnpj = m2[1];
  }
  const outros = certs.filter((c) => c !== folha);
  return {
    chavePem: forge.pki.privateKeyToPem(chave),
    certPem: forge.pki.certificateToPem(folha),
    cadeiaPem: [folha, ...outros].map((c) => forge.pki.certificateToPem(c)).join(""),
    certBase64: forge.util.encode64(derFolha),
    cnpj,
    nome: cn.replace(/:\d{11,14}\s*$/, "").trim(),
    validoDe: folha.validity.notBefore.toISOString(),
    validoAte: folha.validity.notAfter.toISOString(),
  };
}

export function resumoCert(c) {
  const dias = Math.floor((new Date(c.validoAte).getTime() - Date.now()) / 864e5);
  return { cnpj: c.cnpj, nome: c.nome, validoDe: c.validoDe, validoAte: c.validoAte, diasRestantes: dias, vencido: dias < 0 };
}

// Cofre v1 (antigo): chave derivada da senha da area fiscal (NFE_CHAVE), a mesma que o app usa.
// Cofre v2: chave propria do cofre (NFE_COFRE), que so existe no Netlify e nunca vai ao aparelho.
// Assim, quem descobrir a senha do app nao consegue abrir o certificado.
const SAL_V1 = "eikovida-cofre-fiscal-v1";
function chaveDerivada(segredo, sal) {
  return scryptSync(String(segredo), sal, 32);
}
export function versaoCofre(caixa) {
  return caixa && Number(caixa.v) === 2 ? 2 : 1;
}
export function cifrar(obj, segredo, versao = 1) {
  const iv = randomBytes(12);
  const v2 = versao === 2;
  const sal = v2 ? randomBytes(16) : null;
  const c = createCipheriv("aes-256-gcm", chaveDerivada(segredo, v2 ? sal : SAL_V1), iv);
  if (v2) c.setAAD(Buffer.from("eikovida-cofre-v2"));
  const dados = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  const caixa = { v: v2 ? 2 : 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), dados: dados.toString("base64") };
  if (v2) caixa.sal = sal.toString("base64");
  return caixa;
}
export function decifrar(caixa, segredo) {
  const v2 = versaoCofre(caixa) === 2;
  try {
    const sal = v2 ? Buffer.from(caixa.sal, "base64") : SAL_V1;
    const d = createDecipheriv("aes-256-gcm", chaveDerivada(segredo, sal), Buffer.from(caixa.iv, "base64"));
    if (v2) d.setAAD(Buffer.from("eikovida-cofre-v2"));
    d.setAuthTag(Buffer.from(caixa.tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(caixa.dados, "base64")), d.final()]).toString("utf8"));
  } catch (e) {
    throw new Error(v2
      ? "Cofre do certificado não abre: a chave do cofre (NFE_COFRE) no Netlify mudou ou foi apagada. Volte o valor antigo ou envie o certificado de novo."
      : "Cofre do certificado não abre (a senha da área fiscal mudou?). Envie o certificado de novo.");
  }
}
