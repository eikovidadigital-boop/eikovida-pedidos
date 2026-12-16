// Montagem de XML ja no formato canonico (C14N): sem espacos entre tags,
// texto e atributos escapados do mesmo jeito que o C14N escapa.
// Assim a assinatura digital pode ser calculada direto sobre a string.

export function escTexto(v) {
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r/g, "&#xD;");
}
export function escAttr(v) {
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#x9;")
    .replace(/\n/g, "&#xA;")
    .replace(/\r/g, "&#xD;");
}
// limpa texto livre: tira quebras, espacos duplos e caracteres que a SEFAZ recusa
export function limpo(v, max) {
  let s = String(v == null ? "" : v)
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (max) s = s.slice(0, max).trim();
  return s;
}
// <tag>valor</tag>; valor vazio/nulo => nada (tag opcional)
export function t(tag, valor) {
  if (valor === undefined || valor === null || valor === "") return "";
  return "<" + tag + ">" + escTexto(valor) + "</" + tag + ">";
}
// grupo com filhos ja montados
export function g(tag, conteudo, attrs) {
  if (!conteudo && !attrs) return "";
  return "<" + tag + attrsStr(attrs) + ">" + (conteudo || "") + "</" + tag + ">";
}
export function attrsStr(attrs) {
  if (!attrs) return "";
  return Object.entries(attrs).map(([k, v]) => " " + k + '="' + escAttr(v) + '"').join("");
}
export const dec = (v, casas) => (Math.round((Number(v) || 0) * 10 ** casas) / 10 ** casas).toFixed(casas);
// numero com ate N casas, sem zeros sobrando a direita alem do minimo
export function decVar(v, min, max) {
  let s = dec(v, max);
  if (max > min) s = s.replace(new RegExp("0{1," + (max - min) + "}$"), "");
  return s.replace(/\.$/, "");
}

// leitura simples do retorno da SEFAZ (tolera prefixos de namespace)
export function tag(xml, nome) {
  const m = new RegExp("<(?:\\w+:)?" + nome + "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?" + nome + ">").exec(xml || "");
  return m ? m[1] : "";
}
export function bloco(xml, nome) {
  const m = new RegExp("<(?:\\w+:)?" + nome + "(?:\\s[^>]*)?>[\\s\\S]*?</(?:\\w+:)?" + nome + ">").exec(xml || "");
  return m ? m[0] : "";
}
export function desescapa(s) {
  return String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
