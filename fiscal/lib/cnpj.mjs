// CNPJ alfanumerico (NT 2026.004 da NF-e; Receita Federal, a partir de jul/2026).
// 14 posicoes: 12 letras maiusculas ou numeros + 2 digitos verificadores numericos.
// Cada caractere vale o codigo ASCII menos 48 (0-9 = 0-9, A = 17, B = 18 ...),
// modulo 11 com pesos 2 a 9 da direita para a esquerda. CNPJ so com numeros da o
// mesmo resultado de sempre, entao os CNPJs antigos continuam validos.

export const limparCnpj = (v) => String(v == null ? "" : v).toUpperCase().replace(/[^0-9A-Z]/g, "");

// documento de pessoa: CNPJ (com ou sem letras) ou CPF (so numeros)
export const limparDoc = (v) => {
  const c = limparCnpj(v);
  return /[A-Z]/.test(c) ? c : c.replace(/\D/g, "");
};

// modulo 11 sobre texto com letras (serve para o CNPJ e para a chave de acesso)
export function mod11(base) {
  let s = 0, p = 2;
  for (let i = base.length - 1; i >= 0; i--) { s += (base.charCodeAt(i) - 48) * p; p = p === 9 ? 2 : p + 1; }
  const r = s % 11;
  return r < 2 ? 0 : 11 - r;
}

export function cnpjValido(v) {
  const c = limparCnpj(v);
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const d1 = mod11(c.slice(0, 12));
  return d1 === +c[12] && mod11(c.slice(0, 12) + d1) === +c[13];
}

export const temLetra = (v) => /[A-Z]/.test(limparCnpj(v));
