// SERVIDOR FISCAL DA EIKO VIDA (Netlify Functions, plano gratuito)
// Emite NF-e direto na SEFAZ com o certificado A1 da propria empresa — sem intermediario pago.
//
// Variaveis no Netlify (Project configuration › Environment variables):
//   NFE_CHAVE     senha da area fiscal (minimo 16 caracteres), a mesma digitada no app.
//   NFE_COFRE     chave propria do cofre do certificado (minimo 32, diferente da NFE_CHAVE).
//                 So existe aqui; sem ela o cofre antigo continua trancado pela NFE_CHAVE.
//   NFE_AMBIENTE  "homologacao" (teste, sem valor fiscal) ou "producao" (libera a producao;
//                 o botao do app escolhe entre os dois sem novo deploy)
//   NFE_ORIGENS   (opcional) enderecos do app autorizados, separados por virgula
import { createHash, timingSafeEqual } from "node:crypto";
import { armazemNetlify } from "../../lib/armazem.mjs";
import { criarServico } from "../../lib/servico.mjs";

const ORIGENS_PADRAO = ["https://app.eikovida.com", "https://eikovida-pedidos.pages.dev"];

function origemOk(origem, env) {
  if (!origem) return false;
  const lista = String(env.NFE_ORIGENS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const todas = lista.length ? lista : ORIGENS_PADRAO;
  if (todas.includes(origem)) return true;
  // links de teste das branches do Cloudflare (ex.: https://minha-branch.eikovida-pedidos.pages.dev)
  return /^https:\/\/[a-z0-9-]+\.eikovida-pedidos\.pages\.dev$/.test(origem);
}
function cabecalhos(origem, env, extra) {
  const h = { "cache-control": "no-store", vary: "Origin", ...(extra || {}) };
  if (origemOk(origem, env)) {
    h["access-control-allow-origin"] = origem;
    h["access-control-allow-headers"] = "content-type, x-chave-fiscal";
    h["access-control-allow-methods"] = "GET, POST, OPTIONS";
    h["access-control-max-age"] = "600";
    h["access-control-expose-headers"] = "x-quantidade";
  }
  return h;
}
const json = (obj, status, origem, env) =>
  new Response(JSON.stringify(obj), { status, headers: cabecalhos(origem, env, { "content-type": "application/json; charset=utf-8" }) });

function mesma(a, b) {
  const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(x, y);
}

// Netlify Free corta a funcao em 10 s: o servidor trabalha ate 8,5 s e devolve o que tiver.
const TEMPO_FUNCAO = 8500;

export default async (req) => {
  const limite = Date.now() + TEMPO_FUNCAO;
  const env = process.env;
  const url = new URL(req.url);
  const origem = req.headers.get("origin") || "";
  const rota = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecalhos(origem, env) });
  if (origem && !origemOk(origem, env)) return json({ ok: false, erro: "Origem não autorizada" }, 403, origem, env);

  const chaveCfg = String(env.NFE_CHAVE || "");
  if (chaveCfg.length < 16) return json({ ok: false, travado: true, erro: "Servidor fiscal travado: configure NFE_CHAVE (mínimo 16 caracteres) no Netlify" }, 503, origem, env);
  const chave = req.headers.get("x-chave-fiscal") || "";
  if (!chave || !mesma(chave, chaveCfg)) return json({ ok: false, senha: true, erro: "Senha da área fiscal incorreta" }, 401, origem, env);

  let corpo = {};
  if (req.method === "POST") { try { corpo = await req.json(); } catch (_) { corpo = {}; } }
  const q = (k) => url.searchParams.get(k) || "";

  try {
    const svc = criarServico({ arm: await armazemNetlify(), env });
    let r;
    if (rota === "status" && req.method === "GET") r = await svc.status({ sefaz: q("sefaz") === "1" });
    else if (rota === "certificado" && req.method === "POST") r = { ok: true, certificado: await svc.salvarCertificado(corpo) };
    else if (rota === "emitente" && req.method === "POST") r = { ok: true, emitente: await svc.salvarEmitente(corpo) };
    else if (rota === "ambiente" && req.method === "POST") r = await svc.trocarAmbiente(corpo);
    else if (rota === "numeracao" && req.method === "POST") r = { ok: true, numeracao: await svc.salvarNumeracao(corpo) };
    else if (rota === "emitir" && req.method === "POST") r = { ok: true, ...(await svc.emitir({ ref: corpo.ref, nota: corpo.nota, limite })) };
    else if (rota === "consultar" && req.method === "GET") r = { ok: true, ...(await svc.consultar({ ref: q("ref"), limite })) };
    else if (rota === "cancelar" && req.method === "POST") r = { ok: true, ...(await svc.cancelar({ ref: q("ref"), justificativa: corpo.justificativa })) };
    else if (rota === "cce" && req.method === "POST") r = { ok: true, ...(await svc.cce({ ref: q("ref"), correcao: corpo.correcao })) };
    else if (rota === "inutilizar" && req.method === "POST") r = await svc.inutilizar(corpo);
    else if (rota === "cadastro" && req.method === "GET") r = { ok: true, ...(await svc.cadastro({ uf: q("uf"), doc: q("doc") })) };
    else if (rota === "arquivo" && req.method === "GET") {
      const a = await svc.arquivo({ ref: q("ref"), tipo: q("tipo") || "xml" });
      return new Response(a.xml, { status: 200, headers: cabecalhos(origem, env, { "content-type": "application/xml; charset=utf-8", "content-disposition": 'attachment; filename="' + a.nome + '"' }) });
    } else if (rota === "zip" && req.method === "GET") {
      const z = await svc.zipMes({ mes: q("mes"), ambiente: q("ambiente") });
      return new Response(z.zip, { status: 200, headers: cabecalhos(origem, env, { "content-type": "application/zip", "content-disposition": 'attachment; filename="NFe-' + q("mes") + '.zip"', "x-quantidade": String(z.quantidade) }) });
    } else return json({ ok: false, erro: "Rota não encontrada" }, 404, origem, env);
    return json(r, 200, origem, env);
  } catch (e) {
    if (e.usuario || e.validacao || e.ocupado) return json({ ok: false, erro: e.message, rede: !!e.rede, naoEncontrada: !!e.naoEncontrada }, e.naoEncontrada ? 404 : 400, origem, env);
    if (e.rede) return json({ ok: false, rede: true, erro: e.message }, 502, origem, env);
    console.error(e);
    return json({ ok: false, erro: "Erro interno do servidor fiscal: " + e.message }, 500, origem, env);
  }
};

export const config = { path: "/api/*" };
