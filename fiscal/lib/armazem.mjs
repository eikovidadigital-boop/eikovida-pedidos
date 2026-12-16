// Armazenamento do servidor fiscal (Netlify Blobs): certificado cifrado, numeracao,
// registro de cada nota e os XML autorizados (guarda obrigatoria de 5 anos).
// Em teste usa memoria.

export function armazemMemoria() {
  const m = new Map(); let v = 0;
  return {
    async getJSON(k) { const x = m.get(k); return x ? JSON.parse(x.d) : null; },
    async getJSONEtag(k) { const x = m.get(k); return x ? { data: JSON.parse(x.d), etag: x.e } : { data: null, etag: null }; },
    async setJSON(k, val, c = {}) {
      const x = m.get(k);
      if (c.onlyIfNew && x) return { modified: false };
      if (c.onlyIfMatch && (!x || x.e !== c.onlyIfMatch)) return { modified: false };
      m.set(k, { d: JSON.stringify(val), e: "e" + ++v }); return { modified: true };
    },
    async getText(k) { const x = m.get(k); return x ? x.d : null; },
    async setText(k, s) { m.set(k, { d: s, e: "e" + ++v }); },
    async del(k) { m.delete(k); },
    async list(prefixo) { return [...m.keys()].filter((k) => k.startsWith(prefixo)).sort(); },
  };
}

export async function armazemNetlify() {
  const { getStore } = await import("@netlify/blobs");
  const s = getStore({ name: "fiscal", consistency: "strong" });
  return {
    async getJSON(k) { return (await s.get(k, { type: "json" })) ?? null; },
    async getJSONEtag(k) { const r = await s.getWithMetadata(k, { type: "json" }); return r ? { data: r.data, etag: r.etag } : { data: null, etag: null }; },
    async setJSON(k, val, c = {}) { const r = await s.setJSON(k, val, c); return { modified: r && r.modified !== undefined ? r.modified : true }; },
    async getText(k) { return (await s.get(k, { type: "text" })) ?? null; },
    async setText(k, txt) { await s.set(k, txt); },
    async del(k) { await s.delete(k); },
    async list(prefixo) {
      const out = [];
      for await (const pag of s.list({ prefix: prefixo, paginate: true })) for (const b of pag.blobs) out.push(b.key);
      return out.sort();
    },
  };
}

// trava simples para uma emissao de cada vez (numeracao nunca duplica)
export async function comTrava(arm, nome, fn, esperaMs = 15000) {
  const k = "trava/" + nome;
  const fim = Date.now() + esperaMs;
  for (;;) {
    const r = await arm.setJSON(k, { ate: Date.now() + 25000 }, { onlyIfNew: true });
    if (r.modified) break;
    const atual = await arm.getJSONEtag(k);
    if (atual.data && atual.data.ate < Date.now()) {
      // trava vencida (funcao caiu no meio): toma o lugar
      const t = await arm.setJSON(k, { ate: Date.now() + 25000 }, { onlyIfMatch: atual.etag });
      if (t.modified) break;
    }
    if (Date.now() > fim) throw Object.assign(new Error("Outra nota está sendo emitida agora. Tente de novo em alguns segundos."), { ocupado: true });
    await new Promise((r) => setTimeout(r, 600));
  }
  try { return await fn(); } finally { try { await arm.del(k); } catch (_) {} }
}
