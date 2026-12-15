// =====================================================================
// MODULO DE NOTA FISCAL (NF-e modelo 55) — EIKO VIDA
// Roda no Cloudflare Pages (Functions), nunca no navegador.
//
// O certificado digital NAO passa por aqui: ele fica guardado (criptografado)
// na conta da Focus NFe, que assina a nota e conversa com a SEFAZ.
// Este arquivo so guarda o caminho; os segredos ficam nas variaveis de
// ambiente do Cloudflare (Settings > Variables and Secrets):
//
//   NFE_CHAVE              senha da area fiscal (minimo 16 caracteres)        [Secret]
//   NFE_CNPJ_EMITENTE      CNPJ da Eiko Vida, so numeros                      [Text]
//   NFE_AMBIENTE           "homologacao" (teste, sem valor fiscal) ou "producao" [Text]
//   FOCUS_TOKEN_HOMOLOGACAO token de homologacao da Focus NFe                 [Secret]
//   FOCUS_TOKEN_PRODUCAO    token de producao da Focus NFe                    [Secret]
//
// Sem essas variaveis o modulo fica TRAVADO (nao emite nada).
// =====================================================================

const HOSTS = {
  homologacao: "https://homologacao.focusnfe.com.br",
  producao: "https://api.focusnfe.com.br",
};
const NOME_HOMOLOG = "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";
const PREFIXO = { homologacao: "h", producao: "p" };

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
const erro = (msg, status = 400, extra = {}) => json({ ok: false, erro: msg, ...extra }, status);

function ambienteAtual(env) {
  return String(env.NFE_AMBIENTE || "").trim().toLowerCase() === "producao" ? "producao" : "homologacao";
}
function tokenDo(env, amb) {
  return String((amb === "producao" ? env.FOCUS_TOKEN_PRODUCAO : env.FOCUS_TOKEN_HOMOLOGACAO) || "").trim();
}

// compara a senha sem vazar tempo de resposta
async function mesmaChave(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b))),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// ref sempre comeca com h- (homologacao) ou p- (producao): assim consulta/cancelamento
// usam o token certo mesmo depois que o ambiente for trocado
function ambienteDaRef(ref) {
  if (/^h-/.test(ref)) return "homologacao";
  if (/^p-/.test(ref)) return "producao";
  return null;
}
function refValida(ref) {
  return typeof ref === "string" && /^[hp]-[A-Za-z0-9_-]{3,60}$/.test(ref);
}

async function focus(env, amb, metodo, caminho, corpo) {
  const token = tokenDo(env, amb);
  if (!token) return { status: 503, dados: { ok: false, erro: "Token da Focus NFe (" + amb + ") nao configurado no Cloudflare" } };
  const init = {
    method: metodo,
    headers: { authorization: "Basic " + btoa(token + ":"), accept: "application/json" },
  };
  if (corpo !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(corpo);
  }
  let r;
  try {
    r = await fetch(HOSTS[amb] + caminho, init);
  } catch (e) {
    return { status: 502, dados: { ok: false, erro: "Focus NFe fora do ar. Tente de novo em alguns minutos." } };
  }
  const txt = await r.text();
  let dados;
  try { dados = txt ? JSON.parse(txt) : {}; } catch (_) { dados = { mensagem: txt.slice(0, 500) }; }
  return { status: r.status, dados };
}

// confere e completa a nota antes de mandar (o navegador monta, o servidor manda)
function prepararNota(nota, env, amb) {
  if (!nota || typeof nota !== "object") return "Nota vazia";
  if (!Array.isArray(nota.items) || nota.items.length === 0) return "Nota sem itens";
  if (nota.items.length > 990) return "Nota com itens demais (maximo 990)";
  for (const it of nota.items) {
    if (!/^\d{8}$/.test(String(it.codigo_ncm || ""))) return "Item sem NCM valido: " + (it.descricao || it.codigo_produto || "?");
    if (!/^\d{4}$/.test(String(it.cfop || ""))) return "Item sem CFOP valido: " + (it.descricao || "?");
    if (!(Number(it.quantidade_comercial) > 0)) return "Item com quantidade zerada: " + (it.descricao || "?");
    if (!(Number(it.valor_unitario_comercial) > 0)) return "Item com preco zerado: " + (it.descricao || "?");
  }
  const cnpj = String(env.NFE_CNPJ_EMITENTE || "").replace(/\D/g, "");
  if (cnpj.length !== 14) return "CNPJ da empresa (NFE_CNPJ_EMITENTE) nao configurado no Cloudflare";
  // o emitente e sempre o CNPJ configurado no servidor — ninguem troca pelo navegador
  for (const k of Object.keys(nota)) if (/_emitente$/.test(k)) delete nota[k];
  nota.cnpj_emitente = cnpj;
  if (amb === "homologacao") nota.nome_destinatario = NOME_HOMOLOG;
  return null;
}

async function lerCorpo(request) {
  try { return await request.json(); } catch (_) { return null; }
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const rota = (Array.isArray(params.rota) ? params.rota : [params.rota]).filter(Boolean).join("/");
  const url = new URL(request.url);

  // 1) modulo travado sem senha forte configurada
  const chaveCfg = String(env.NFE_CHAVE || "");
  if (chaveCfg.length < 16) return erro("Modulo fiscal travado: configure NFE_CHAVE (minimo 16 caracteres) no Cloudflare", 503, { travado: true });

  // 2) so aceita chamada do proprio app
  const origem = request.headers.get("origin");
  if (origem && origem !== url.origin) return erro("Origem nao autorizada", 403);

  // 3) senha da area fiscal
  const chave = request.headers.get("x-chave-fiscal") || "";
  if (!chave || !(await mesmaChave(chave, chaveCfg))) return erro("Senha da area fiscal incorreta", 401, { senha: true });

  const amb = ambienteAtual(env);

  // ---------- STATUS ----------
  if (rota === "status" && request.method === "GET") {
    const cnpj = String(env.NFE_CNPJ_EMITENTE || "").replace(/\D/g, "");
    return json({
      ok: true,
      ambiente: amb,
      prefixo: PREFIXO[amb],
      cnpj: cnpj.length === 14 ? cnpj : "",
      tokenHomologacao: !!tokenDo(env, "homologacao"),
      tokenProducao: !!tokenDo(env, "producao"),
    });
  }

  // ---------- EMITIR ----------
  if (rota === "emitir" && request.method === "POST") {
    const corpo = await lerCorpo(request);
    if (!corpo) return erro("Pedido invalido");
    const base = String(corpo.ref || "");
    if (!/^[A-Za-z0-9_-]{3,58}$/.test(base)) return erro("Referencia invalida");
    const ref = PREFIXO[amb] + "-" + base;
    const nota = corpo.nota;
    const falha = prepararNota(nota, env, amb);
    if (falha) return erro(falha);
    const r = await focus(env, amb, "POST", "/v2/nfe?ref=" + encodeURIComponent(ref), nota);
    return json({ ...r.dados, ok: r.status < 300, http: r.status, ref, ambiente: amb }, r.status >= 500 ? 502 : 200);
  }

  // daqui para baixo tudo usa uma ref ja existente
  const ref = url.searchParams.get("ref") || "";
  if (!refValida(ref)) return erro("Referencia invalida");
  const ambRef = ambienteDaRef(ref);

  // ---------- CONSULTAR ----------
  if (rota === "consultar" && request.method === "GET") {
    const r = await focus(env, ambRef, "GET", "/v2/nfe/" + encodeURIComponent(ref) + "?completa=0");
    return json({ ...r.dados, ok: r.status < 300, http: r.status, ref, ambiente: ambRef }, r.status >= 500 ? 502 : 200);
  }

  // ---------- CANCELAR ----------
  if (rota === "cancelar" && request.method === "POST") {
    const corpo = (await lerCorpo(request)) || {};
    const just = String(corpo.justificativa || "").trim();
    if (just.length < 15 || just.length > 255) return erro("Justificativa precisa ter de 15 a 255 caracteres");
    const r = await focus(env, ambRef, "DELETE", "/v2/nfe/" + encodeURIComponent(ref), { justificativa: just });
    return json({ ...r.dados, ok: r.status < 300, http: r.status, ref }, r.status >= 500 ? 502 : 200);
  }

  // ---------- CARTA DE CORRECAO ----------
  if (rota === "cce" && request.method === "POST") {
    const corpo = (await lerCorpo(request)) || {};
    const txt = String(corpo.correcao || "").trim();
    if (txt.length < 15 || txt.length > 1000) return erro("Correcao precisa ter de 15 a 1000 caracteres");
    const r = await focus(env, ambRef, "POST", "/v2/nfe/" + encodeURIComponent(ref) + "/carta_correcao", { correcao: txt });
    return json({ ...r.dados, ok: r.status < 300, http: r.status, ref }, r.status >= 500 ? 502 : 200);
  }

  // ---------- ENVIAR POR E-MAIL ----------
  if (rota === "email" && request.method === "POST") {
    const corpo = (await lerCorpo(request)) || {};
    const emails = (Array.isArray(corpo.emails) ? corpo.emails : [])
      .map((e) => String(e).trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 10);
    if (!emails.length) return erro("Informe ao menos um e-mail valido");
    const r = await focus(env, ambRef, "POST", "/v2/nfe/" + encodeURIComponent(ref) + "/email", { emails });
    return json({ ...r.dados, ok: r.status < 300, http: r.status, ref }, r.status >= 500 ? 502 : 200);
  }

  // ---------- BAIXAR DANFE / XML ----------
  if (rota === "arquivo" && request.method === "GET") {
    const tipo = url.searchParams.get("tipo") || "danfe";
    const c = await focus(env, ambRef, "GET", "/v2/nfe/" + encodeURIComponent(ref) + "?completa=0");
    if (c.status >= 300) return erro("Nota nao encontrada", 404);
    const d = c.dados || {};
    const caminho = {
      danfe: d.caminho_danfe,
      xml: d.caminho_xml_nota_fiscal,
      xmlcancelamento: d.caminho_xml_cancelamento,
      cce: d.caminho_pdf_carta_correcao,
      xmlcce: d.caminho_xml_carta_correcao,
    }[tipo];
    if (!caminho || typeof caminho !== "string") return erro("Arquivo ainda nao disponivel", 404);
    // so baixa de dentro da propria Focus (nunca de endereco vindo de fora)
    const alvo = /^https:\/\//.test(caminho) ? caminho : HOSTS[ambRef] + (caminho.startsWith("/") ? "" : "/") + caminho;
    if (!/^https:\/\/([a-z0-9-]+\.)*focusnfe\.com\.br\//.test(alvo)) return erro("Endereco de arquivo inesperado", 502);
    let r;
    try { r = await fetch(alvo); } catch (_) { return erro("Nao consegui baixar o arquivo", 502); }
    if (!r.ok) return erro("Nao consegui baixar o arquivo", 502);
    const ext = /xml/.test(tipo) ? "xml" : "pdf";
    const nome = (d.chave_nfe || ref) + (tipo === "danfe" ? "" : "-" + tipo) + "." + ext;
    return new Response(r.body, {
      status: 200,
      headers: {
        "content-type": ext === "pdf" ? "application/pdf" : "application/xml; charset=utf-8",
        "content-disposition": 'attachment; filename="' + nome.replace(/[^\w.-]/g, "") + '"',
        "cache-control": "no-store",
      },
    });
  }

  return erro("Rota nao encontrada", 404);
}
