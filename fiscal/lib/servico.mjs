// Regras do emissor: certificado, emitente, numeracao e o ciclo de vida de cada nota.
import { lerPfx, resumoCert, cifrar, decifrar, versaoCofre } from "./certificado.mjs";
import { montarNFe, nfeAssinada, montarEvento, eventoAssinado, montarInutilizacao, inutilizacaoAssinada, CUF } from "./nfe.mjs";
import { chamar, urlServico, msgAutorizacao, msgConsulta, msgStatus, msgEvento, lerProtocolo, lerEvento, nfeProc, procEvento, desentidade, urlCadastro, msgCadastro, lerCadastro } from "./sefaz.mjs";
import { comTrava } from "./armazem.mjs";
import { tag, bloco } from "./xml.mjs";
import { zipSync, strToU8 } from "fflate";
import { limparCnpj, limparDoc, cnpjValido } from "./cnpj.mjs";

const so = (v) => String(v == null ? "" : v).replace(/\D/g, "");
const AUTORIZADA = ["100", "150"];
const DENEGADA = ["110", "205", "301", "302", "303"];
const CANCELADA = ["101", "151", "155"];
function erroUsuario(m, extra) { return Object.assign(new Error(m), { usuario: true }, extra || {}); }

export function criarServico({ arm, env, sefazBase, caExtra, agora = () => new Date() }) {
  // NFE_AMBIENTE=producao no Netlify LIBERA a producao; dentro disso, o botao do app escolhe
  // (config/ambiente). Sem escolha gravada vale o Netlify. Com NFE_AMBIENTE=homologacao
  // (ex.: deploy preview) e sempre homologacao, qualquer que seja o botao.
  const producaoLiberada = () => String(env.NFE_AMBIENTE || "").toLowerCase() === "producao";
  async function ambienteAtual() {
    if (!producaoLiberada()) return "homologacao";
    const esc = await arm.getJSON("config/ambiente");
    return esc && esc.ambiente === "homologacao" ? "homologacao" : "producao";
  }
  async function trocarAmbiente({ ambiente }) {
    const novo = String(ambiente || "");
    if (!["homologacao", "producao"].includes(novo)) throw erroUsuario("Ambiente inválido");
    if (novo === "producao") {
      if (!producaoLiberada()) throw erroUsuario("Produção não está liberada neste servidor: no Netlify, a variável NFE_AMBIENTE precisa estar como producao.");
      const n = await numeracao();
      if (!(n.producao && Number(n.producao.proximo) >= 1)) throw erroUsuario("Antes de ir para produção, informe a série e o próximo número de produção em Numeração.");
      await cert();
    }
    const atual = (await arm.getJSON("config/ambiente")) || {};
    const historico = (atual.historico || []).concat([{ quando: agora().toISOString(), de: await ambienteAtual(), para: novo }]).slice(-50);
    await arm.setJSON("config/ambiente", { ambiente: novo, em: agora().toISOString(), historico });
    return status();
  }
  const prefixo = (amb) => (amb === "producao" ? "p" : "h");
  const ambDaRef = (ref) => (/^p-/.test(ref) ? "producao" : /^h-/.test(ref) ? "homologacao" : null);
  const tpAmb = (amb) => (amb === "producao" ? 1 : 2);
  let certCache = null;

  // chave propria do cofre (NFE_COFRE): precisa ter 32+ caracteres e ser diferente da senha do app
  const chaveCofre = () => {
    const k = String(env.NFE_COFRE || "");
    return k.length >= 32 && k !== String(env.NFE_CHAVE || "") ? k : "";
  };
  function avisoCofre() {
    const k = String(env.NFE_COFRE || "");
    if (!k) return "";
    if (k === String(env.NFE_CHAVE || "")) return "NFE_COFRE está igual à senha da área fiscal. Ela precisa ser outra (use o botão Gerar chave do cofre).";
    if (k.length < 32) return "NFE_COFRE precisa ter pelo menos 32 caracteres (use o botão Gerar chave do cofre).";
    return "";
  }
  // so troca o cofre de lugar no servidor de producao (as previas do Netlify usam o mesmo armazenamento
  // e rodam codigo que ainda nao foi para o ar)
  const podeMigrar = () => !!chaveCofre() && producaoLiberada();

  async function cert() {
    const r = await arm.getJSONEtag("cofre/certificado");
    if (!r.data) throw erroUsuario("Certificado digital ainda não enviado (Menu › Nota Fiscal › Certificado)");
    if (certCache && certCache.etag === r.etag) return certCache.c;
    let segredo;
    if (versaoCofre(r.data) === 2) {
      segredo = chaveCofre();
      if (!segredo) throw erroUsuario("O certificado está trancado com a chave do cofre (NFE_COFRE), mas ela não está no Netlify. Volte a variável NFE_COFRE com o mesmo valor e publique de novo.");
    } else segredo = env.NFE_CHAVE;
    const guardado = decifrar(r.data, segredo);
    const c = lerPfx(guardado.pfx, guardado.senha);
    if (versaoCofre(r.data) === 1 && podeMigrar()) {
      // tranca de novo com a chave propria do cofre; a copia antiga (pela senha do app) e substituida
      const nova = cifrar(guardado, chaveCofre(), 2);
      decifrar(nova, chaveCofre()); // confere antes de gravar
      await arm.setJSON("cofre/certificado", nova, { onlyIfMatch: r.etag });
      certCache = null;
      return c;
    }
    certCache = { etag: r.etag, c };
    return c;
  }
  async function estadoCofre() {
    const r = await arm.getJSON("cofre/certificado");
    const separado = !!r && versaoCofre(r) === 2;
    return { separado, chaveConfigurada: !!chaveCofre(), aviso: avisoCofre() };
  }
  async function emitente() {
    const e = await arm.getJSON("config/emitente");
    if (!e) throw erroUsuario("Dados da empresa emitente não configurados (Menu › Nota Fiscal)");
    return e;
  }
  const url = (uf, amb, servico) => urlServico(uf, amb, servico, sefazBase);
  const enviar = (uf, amb, servico, xml, c, timeoutMs) => chamar({ url: url(uf, amb, servico), servico, xml, cert: c, caExtra, timeoutMs });
  // Netlify Free corta a funcao em 10 s. O app manda o pedido e o servidor reparte o tempo que sobra:
  // a SEFAZ nunca recebe uma espera maior do que cabe, e o que nao cabe fica para a proxima chamada.
  const TEMPO_SEFAZ = 7000;   // espera maxima por uma resposta da SEFAZ
  const FOLGA = 900;          // tempo para gravar o resultado depois da resposta
  const MINIMO_ENVIO = 2500;  // abaixo disso nem tenta enviar: deixa para a proxima chamada
  const relogio = (limite) => () => (limite ? limite - Date.now() : Infinity);
  const esperaSefaz = (resta) => Math.max(1000, Math.min(TEMPO_SEFAZ, resta() - FOLGA));

  // ---------- certificado ----------
  async function salvarCertificado({ pfxBase64, senha }) {
    if (!pfxBase64) throw erroUsuario("Arquivo do certificado não recebido");
    const c = lerPfx(pfxBase64, senha);
    const resumo = resumoCert(c);
    if (resumo.vencido) throw erroUsuario("Este certificado venceu em " + new Date(c.validoAte).toLocaleDateString("pt-BR"));
    if (limparCnpj(c.cnpj).length !== 14) throw erroUsuario("Este não é um certificado de empresa (e-CNPJ). A NF-e precisa do e-CNPJ A1 da empresa emitente.");
    const e = await arm.getJSON("config/emitente");
    if (e && limparCnpj(e.cnpj) && limparCnpj(e.cnpj).slice(0, 8) !== limparCnpj(c.cnpj).slice(0, 8)) throw erroUsuario("O certificado é do CNPJ " + c.cnpj + ", diferente da empresa configurada (" + e.cnpj + ")");
    const guardar = { pfx: pfxBase64, senha: String(senha || "") };
    // com NFE_COFRE no servidor de producao: cofre v2 (chave propria); senao, o formato antigo
    await arm.setJSON("cofre/certificado", podeMigrar() ? cifrar(guardar, chaveCofre(), 2) : cifrar(guardar, env.NFE_CHAVE, 1));
    certCache = null;
    return resumo;
  }

  // ---------- emitente ----------
  async function salvarEmitente(d) {
    const e = {
      cnpj: limparCnpj(d.cnpj), razao: String(d.razao || "").trim(), fantasia: String(d.fantasia || "").trim(), ie: so(d.ie),
      crt: String(d.crt || "1"), logradouro: String(d.logradouro || "").trim(), numero: String(d.numero || "").trim() || "S/N",
      complemento: String(d.complemento || "").trim(), bairro: String(d.bairro || "").trim(), cMun: so(d.cMun),
      xMun: String(d.xMun || "").trim(), uf: String(d.uf || "").toUpperCase(), cep: so(d.cep), fone: so(d.fone),
      email: String(d.email || "").trim().slice(0, 60),
      rtCnpj: limparCnpj(d.rtCnpj), rtContato: String(d.rtContato || "").trim().slice(0, 60),
      rtEmail: String(d.rtEmail || "").trim().slice(0, 60), rtFone: so(d.rtFone),
    };
    const faltam = [];
    if (!cnpjValido(e.cnpj)) faltam.push(e.cnpj ? "CNPJ válido (confira os números e letras)" : "CNPJ");
    if (!e.razao) faltam.push("razão social");
    if (!e.ie) faltam.push("inscrição estadual");
    if (!e.logradouro) faltam.push("rua");
    if (!e.bairro) faltam.push("bairro");
    if (e.cMun.length !== 7) faltam.push("código IBGE do município");
    if (!e.xMun) faltam.push("cidade");
    if (!CUF[e.uf]) faltam.push("UF");
    if (e.cep.length !== 8) faltam.push("CEP");
    if (!["1", "2", "3"].includes(e.crt)) faltam.push("regime");
    if (!/^\S+@\S+\.\S+$/.test(e.email)) faltam.push("e-mail");
    if (e.fone.length < 10) faltam.push("telefone com DDD");
    if (e.rtCnpj && !cnpjValido(e.rtCnpj)) faltam.push("CNPJ do responsável técnico (válido ou em branco)");
    if (e.rtEmail && !/^\S+@\S+\.\S+$/.test(e.rtEmail)) faltam.push("e-mail do responsável técnico");
    if (faltam.length) throw erroUsuario("Falta: " + faltam.join(", "));
    try { const c = await cert(); if (limparCnpj(c.cnpj).slice(0, 8) !== e.cnpj.slice(0, 8)) throw erroUsuario("CNPJ diferente do certificado (" + c.cnpj + ")"); }
    catch (x) { if (x.usuario && /diferente/.test(x.message)) throw x; }
    e.atualizadoEm = agora().toISOString();
    await arm.setJSON("config/emitente", e);
    return e;
  }

  // ---------- numeracao ----------
  async function numeracao() {
    return (await arm.getJSON("numeracao")) || { homologacao: { serie: 1, proximo: 1 }, producao: { serie: 1, proximo: null }, historico: [] };
  }
  async function maiorUsado(amb, serie) {
    let maior = 0;
    for (const r of await notas(amb)) {
      if (Number(r.serie) === Number(serie) && r.numero && r.status !== "rejeitada") maior = Math.max(maior, Number(r.numero));
    }
    return maior;
  }
  async function salvarNumeracao({ ambiente, serie, proximo }) {
    const amb = ambiente === "producao" ? "producao" : "homologacao";
    const s = Number(serie), p = Number(proximo);
    if (!Number.isInteger(s) || s < 0 || s > 889) throw erroUsuario("Série precisa ser um número de 0 a 889");
    if (!Number.isInteger(p) || p < 1 || p > 999999999) throw erroUsuario("Próximo número precisa ser de 1 a 999.999.999");
    return comTrava(arm, "emissao-" + amb, async () => {
      const usado = await maiorUsado(amb, s);
      if (p <= usado) throw erroUsuario("O número " + usado + " da série " + s + " já foi usado por este sistema. O próximo precisa ser maior que " + usado + ".");
      const n = await numeracao();
      const antes = n[amb] || {};
      n[amb] = { ...antes, serie: s, proximo: p };
      n.historico = (n.historico || []).concat([{ quando: agora().toISOString(), ambiente: amb, de: antes.serie + "/" + antes.proximo, para: s + "/" + p }]).slice(-50);
      await arm.setJSON("numeracao", n);
      return n;
    });
  }
  async function reservarNumero(amb) {
    const n = await numeracao();
    const cfg = n[amb] || {};
    if (!cfg.proximo) throw erroUsuario(amb === "producao" ? "Antes da primeira nota em produção, informe a série e o próximo número (o do Bling) em Menu › Nota Fiscal › Numeração" : "Numeração de teste não configurada");
    const numero = Number(cfg.proximo);
    n[amb] = { ...cfg, proximo: numero + 1 };
    await arm.setJSON("numeracao", n);
    return { serie: Number(cfg.serie), numero };
  }

  // ---------- emissao ----------
  const chaveRegistro = (amb, ref) => "nota/" + amb + "/" + ref;
  async function gravar(amb, rec) { rec.atualizadoEm = agora().toISOString(); await arm.setJSON(chaveRegistro(amb, rec.ref), rec); return rec; }

  async function aplicarConsulta(amb, rec, c, timeoutMs) {
    const resp = await enviar((await emitente()).uf, amb, "cons", msgConsulta(rec.chave, tpAmb(amb)), c, timeoutMs);
    const cStat = tag(resp, "cStat");
    const prot = bloco(resp, "protNFe");
    const inf = prot ? tag(prot, "infProt") : "";
    const cProt = inf ? tag(inf, "cStat") : "";
    if (AUTORIZADA.includes(cProt) || (AUTORIZADA.includes(cStat) && prot)) {
      const assinada = await arm.getText("xml/" + amb + "/" + rec.chave + "-assinada.xml");
      if (assinada) await arm.setText("xml/" + amb + "/" + rec.chave + "-nfe.xml", nfeProc(assinada, prot));
      Object.assign(rec, { status: "autorizado", cStat: cProt || cStat, xMotivo: desentidade(tag(inf, "xMotivo")), nProt: tag(inf, "nProt"), dhRecbto: tag(inf, "dhRecbto") });
    } else if (CANCELADA.includes(cStat)) {
      Object.assign(rec, { status: "cancelado", cStat, xMotivo: desentidade(tag(resp, "xMotivo")) });
      if (prot && !rec.nProt) rec.nProt = tag(inf, "nProt");
    } else if (DENEGADA.includes(cStat) || DENEGADA.includes(cProt)) {
      // nota denegada tambem tem guarda de 5 anos: XML com o protocolo da denegacao
      const assinada = prot ? await arm.getText("xml/" + amb + "/" + rec.chave + "-assinada.xml") : "";
      if (assinada) await arm.setText("xml/" + amb + "/" + rec.chave + "-nfe.xml", nfeProc(assinada, prot));
      Object.assign(rec, { status: "denegado", cStat: cProt || cStat, xMotivo: desentidade(tag(inf, "xMotivo") || tag(resp, "xMotivo")) });
      if (prot) Object.assign(rec, { nProt: tag(inf, "nProt") || rec.nProt, dhRecbto: tag(inf, "dhRecbto") || rec.dhRecbto });
    } else if (cStat === "217") {
      Object.assign(rec, { status: "rejeitada", cStat, xMotivo: "A nota não chegou à SEFAZ. Pode emitir de novo (mesmo número)." });
    } else {
      Object.assign(rec, { status: rec.status === "enviando" ? "incerto" : rec.status, cStat, xMotivo: desentidade(tag(resp, "xMotivo")) });
    }
    return gravar(amb, rec);
  }

  async function emitir({ ref: base, nota, limite }) {
    const resta = relogio(limite);
    if (!/^[A-Za-z0-9_-]{3,58}$/.test(String(base || ""))) throw erroUsuario("Referência inválida");
    const amb = await ambienteAtual();
    const ref = prefixo(amb) + "-" + base;
    const [c, em] = [await cert(), await emitente()];
    if (limparCnpj(c.cnpj).slice(0, 8) !== limparCnpj(em.cnpj).slice(0, 8)) throw erroUsuario("Certificado não pertence à empresa emitente");
    if (resumoCert(c).vencido) throw erroUsuario("Certificado digital vencido. Envie o certificado novo.");
    // confere a nota inteira ANTES de reservar numero: um erro de dados (pagamento que nao
    // fecha, CNPJ invalido, item sem NCM...) nao pode gastar numero, senao fica um buraco
    // na numeracao que precisaria ser inutilizado
    montarNFe({ nota, emitente: em, ambiente: amb, serie: 1, numero: 1, quando: agora() });
    // espera pela trava so o que cabe no tempo da funcao
    const esperaTrava = Math.max(0, Math.min(15000, resta() - MINIMO_ENVIO - 1500));
    return comTrava(arm, "emissao-" + amb, async () => {
      let rec = (await arm.getJSON(chaveRegistro(amb, ref))) || { ref, ambiente: amb, tentativas: 0, pulados: [], criadoEm: agora().toISOString() };
      if (["autorizado", "cancelado", "denegado"].includes(rec.status)) return rec;
      if (["enviando", "incerto", "processando"].includes(rec.status) && rec.chave) {
        if (resta() < MINIMO_ENVIO) return { ...rec, continuar: true };
        try { rec = await aplicarConsulta(amb, rec, c, esperaSefaz(resta)); } catch (e) { if (e.rede) throw erroUsuario("SEFAZ fora do ar agora. Tente em alguns minutos.", { rede: true }); throw e; }
        if (rec.status !== "rejeitada") return rec;
      }
      for (let volta = 0; volta < 6; volta++) {
        // sem tempo para mais uma volta: nada foi enviado nesta volta; o app chama de novo e continua daqui
        if (resta() < MINIMO_ENVIO) {
          if (rec.status === "pular") await gravar(amb, rec);
          return { ...rec, continuar: true };
        }
        if (!rec.numero || rec.status === "pular") {
          const r = await reservarNumero(amb);
          rec.numero = r.numero; rec.serie = r.serie; rec.cNF = null; rec.chave = null;
        }
        const quando = agora();
        const xml = montarNFe({ nota, emitente: em, ambiente: amb, serie: rec.serie, numero: rec.numero, quando, cNF: rec.cNF || undefined });
        // mesma referencia + mesmo numero no mesmo mes => mesma chave (reenvio nunca duplica nota)
        rec.cNF = xml.cNF; rec.chave = xml.chave; rec.dhEmi = xml.dhEmi; rec.valor = xml.vNF;
        rec.cliente = String(nota.nome_destinatario || "").slice(0, 60);
        rec.doc = limparDoc(nota.cnpj_destinatario || nota.cpf_destinatario);
        rec.status = "enviando"; rec.tentativas = (rec.tentativas || 0) + 1;
        const assinada = nfeAssinada(xml, c);
        await arm.setText("xml/" + amb + "/" + rec.chave + "-assinada.xml", assinada);
        await gravar(amb, rec);
        let resp;
        try {
          resp = await enviar(em.uf, amb, "aut", msgAutorizacao(assinada, String(Date.now()).slice(-15)), c, esperaSefaz(resta));
        } catch (e) {
          if (!e.rede) throw e;
          rec.status = "incerto"; rec.xMotivo = e.message;
          return gravar(amb, rec);
        }
        const p = lerProtocolo(resp);
        rec.cStat = p.cStat || p.cStatLote; rec.xMotivo = p.xMotivo || p.xMotivoLote;
        if (AUTORIZADA.includes(p.cStat)) {
          await arm.setText("xml/" + amb + "/" + rec.chave + "-nfe.xml", nfeProc(assinada, p.prot));
          Object.assign(rec, { status: "autorizado", nProt: p.nProt, dhRecbto: p.dhRecbto });
          return gravar(amb, rec);
        }
        if (["103", "105"].includes(p.cStatLote) && !p.cStat) { rec.status = "processando"; return gravar(amb, rec); }
        if (p.cStat === "204" || p.cStatLote === "204") { return aplicarConsulta(amb, rec, c); }
        if (["539", "206"].includes(p.cStat) || ["539", "206"].includes(p.cStatLote)) {
          // numero ja usado (539) ou ja inutilizado (206) por outro sistema (ex.: Bling): pula e tenta o seguinte
          rec.pulados = (rec.pulados || []).concat([{ numero: rec.numero, serie: rec.serie, motivo: rec.xMotivo }]);
          rec.status = "pular";
          await gravar(amb, rec);
          continue;
        }
        if (DENEGADA.includes(p.cStat)) {
          // nota denegada tambem tem guarda de 5 anos: XML com o protocolo da denegacao
          if (p.prot) await arm.setText("xml/" + amb + "/" + rec.chave + "-nfe.xml", nfeProc(assinada, p.prot));
          Object.assign(rec, { status: "denegado", nProt: p.nProt, dhRecbto: p.dhRecbto });
          return gravar(amb, rec);
        }
        rec.status = "rejeitada";
        return gravar(amb, rec);
      }
      rec.status = "rejeitada"; rec.xMotivo = "Vários números seguidos já usados ou inutilizados por outro sistema. Confira o próximo número em Menu › Nota Fiscal › Numeração.";
      return gravar(amb, rec);
    }, esperaTrava);
  }

  async function registro(ref) {
    const amb = ambDaRef(ref);
    if (!amb) throw erroUsuario("Referência inválida");
    const rec = await arm.getJSON(chaveRegistro(amb, ref));
    if (!rec) throw erroUsuario("Nota não encontrada", { naoEncontrada: true });
    return { amb, rec };
  }

  async function consultar({ ref, limite }) {
    const resta = relogio(limite);
    const { amb, rec } = await registro(ref);
    if (["enviando", "incerto", "processando"].includes(rec.status) && rec.chave) {
      try { return await aplicarConsulta(amb, rec, await cert(), esperaSefaz(resta)); }
      catch (e) { if (e.rede) return { ...rec, aviso: "SEFAZ sem resposta agora" }; throw e; }
    }
    return rec;
  }

  async function cancelar({ ref, justificativa }) {
    const j = String(justificativa || "").trim();
    if (j.length < 15 || j.length > 255) throw erroUsuario("O motivo precisa ter de 15 a 255 caracteres");
    const { amb, rec } = await registro(ref);
    if (rec.status === "cancelado") return rec;
    if (rec.status !== "autorizado") throw erroUsuario("Só dá para cancelar nota autorizada");
    const [c, em] = [await cert(), await emitente()];
    const ev = montarEvento({ chave: rec.chave, cnpj: em.cnpj, ambiente: amb, tipo: "cancelamento", seq: 1, protocolo: rec.nProt, texto: j, uf: em.uf, quando: agora() });
    const evXml = eventoAssinado(ev, c);
    const resp = await enviar(em.uf, amb, "evt", msgEvento(evXml, String(Date.now()).slice(-15)), c);
    const r = lerEvento(resp);
    if (["135", "155"].includes(r.cStat) || (r.cStat === "573")) {
      if (r.ret) await arm.setText("xml/" + amb + "/" + rec.chave + "-canc.xml", procEvento(evXml, r.ret));
      Object.assign(rec, { status: "cancelado", justificativa: j, canceladaEm: agora().toISOString(), protCanc: r.nProt });
      return gravar(amb, rec);
    }
    throw erroUsuario("A SEFAZ não aceitou o cancelamento: " + (r.cStat || r.cStatLote) + " — " + (r.xMotivo || r.xMotivoLote));
  }

  async function cce({ ref, correcao }) {
    const txt = String(correcao || "").trim();
    if (txt.length < 15 || txt.length > 1000) throw erroUsuario("A correção precisa ter de 15 a 1000 caracteres");
    const { amb, rec } = await registro(ref);
    if (rec.status !== "autorizado") throw erroUsuario("Carta de correção só para nota autorizada");
    const seq = (rec.cce || []).length + 1;
    if (seq > 20) throw erroUsuario("Limite de 20 cartas de correção por nota");
    const [c, em] = [await cert(), await emitente()];
    const ev = montarEvento({ chave: rec.chave, cnpj: em.cnpj, ambiente: amb, tipo: "cce", seq, texto: txt, uf: em.uf, quando: agora() });
    const evXml = eventoAssinado(ev, c);
    const r = lerEvento(await enviar(em.uf, amb, "evt", msgEvento(evXml, String(Date.now()).slice(-15)), c));
    if (["135", "136"].includes(r.cStat)) {
      if (r.ret) await arm.setText("xml/" + amb + "/" + rec.chave + "-cce" + seq + ".xml", procEvento(evXml, r.ret));
      rec.cce = (rec.cce || []).concat([{ seq, texto: txt, quando: agora().toISOString(), nProt: r.nProt }]);
      return gravar(amb, rec);
    }
    throw erroUsuario("A SEFAZ não aceitou a correção: " + (r.cStat || r.cStatLote) + " — " + (r.xMotivo || r.xMotivoLote));
  }

  async function inutilizar({ serie, ini, fim, justificativa }) {
    const amb = await ambienteAtual();
    const s = Number(serie), a = Number(ini), b = Number(fim || ini);
    if (!(a >= 1 && b >= a && b - a < 1000)) throw erroUsuario("Faixa de números inválida");
    const j = String(justificativa || "").trim();
    if (j.length < 15) throw erroUsuario("O motivo precisa ter pelo menos 15 caracteres");
    for (const r of await notas(amb)) {
      if (Number(r.serie) === s && r.numero >= a && r.numero <= b && ["autorizado", "cancelado", "denegado", "enviando", "incerto", "processando"].includes(r.status))
        throw erroUsuario("O número " + r.numero + " tem nota (" + r.status + ") neste sistema — não pode inutilizar");
    }
    const [c, em] = [await cert(), await emitente()];
    const inu = montarInutilizacao({ uf: em.uf, cnpj: em.cnpj, ambiente: amb, serie: s, ini: a, fim: b, justificativa: j, quando: agora() });
    const xml = inutilizacaoAssinada(inu, c);
    const resp = await enviar(em.uf, amb, "inut", xml, c);
    const cStat = tag(resp, "cStat"), xMotivo = desentidade(tag(resp, "xMotivo"));
    if (cStat === "102") {
      await arm.setText("xml/" + amb + "/inut-" + s + "-" + a + "-" + b + ".xml", '<?xml version="1.0" encoding="UTF-8"?><procInutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">' + xml + bloco(resp, "retInutNFe").replace(/<(\/?)\w+:/g, "<$1") + "</procInutNFe>");
      const n = await numeracao();
      n.inutilizadas = (n.inutilizadas || []).concat([{ ambiente: amb, serie: s, ini: a, fim: b, quando: agora().toISOString(), nProt: tag(resp, "nProt") }]);
      await arm.setJSON("numeracao", n);
      return { ok: true, cStat, xMotivo, nProt: tag(resp, "nProt") };
    }
    throw erroUsuario("A SEFAZ não aceitou a inutilização: " + cStat + " — " + xMotivo);
  }

  // le varias chaves ao mesmo tempo (em lotes): com centenas de notas, ler uma por uma estoura os 10 s
  async function lerLotes(chaves, ler, lote = 25) {
    const out = [];
    for (let i = 0; i < chaves.length; i += lote) out.push(...(await Promise.all(chaves.slice(i, i + lote).map(ler))));
    return out;
  }
  async function notas(amb) {
    return (await lerLotes(await arm.list("nota/" + amb + "/"), (k) => arm.getJSON(k))).filter(Boolean);
  }
  // numeros reservados por este sistema que ficaram sem nota (precisam ser inutilizados)
  async function buracos(amb, lista) {
    lista = lista || (await notas(amb));
    return lista.filter((r) => r.status === "rejeitada" && r.numero && r.atualizadoEm && Date.now() - new Date(r.atualizadoEm).getTime() > 864e5)
      .map((r) => ({ serie: r.serie, numero: r.numero, ref: r.ref, motivo: r.xMotivo }));
  }

  async function status({ sefaz } = {}) {
    const amb = await ambienteAtual();
    let certificado = null, erroCert = "";
    try { certificado = resumoCert(await cert()); } catch (e) { erroCert = e.message; }
    const em = await arm.getJSON("config/emitente");
    const lista = await notas(amb);
    const out = { ok: true, ambiente: amb, producaoLiberada: producaoLiberada(), certificado, erroCert, cofre: await estadoCofre(), emitente: em, numeracao: await numeracao(), buracos: await buracos(amb, lista), backup: await backupPendente(amb, lista) };
    if (sefaz && certificado && em) {
      try {
        const resp = await enviar(em.uf, amb, "stat", msgStatus(CUF[em.uf], tpAmb(amb)), await cert());
        out.sefaz = { cStat: tag(resp, "cStat"), xMotivo: desentidade(tag(resp, "xMotivo")) };
      } catch (e) { out.sefaz = { erro: e.message }; }
    }
    return out;
  }

  async function arquivo({ ref, tipo }) {
    const { amb, rec } = await registro(ref);
    if (!rec.chave) throw erroUsuario("Nota sem chave");
    const suf = { xml: "-nfe.xml", xmlcancelamento: "-canc.xml" }[tipo] || (/^xmlcce\d+$/.test(tipo) ? "-cce" + tipo.slice(6) + ".xml" : null);
    if (!suf) throw erroUsuario("Tipo de arquivo inválido");
    const xml = await arm.getText("xml/" + amb + "/" + rec.chave + suf);
    if (!xml) throw erroUsuario("Arquivo ainda não disponível");
    return { xml, nome: rec.chave + suf };
  }

  // copia de seguranca: meses ja encerrados com nota cujo ZIP nunca foi baixado
  const FINAL = ["autorizado", "cancelado", "denegado"];
  async function backupPendente(amb, lista) {
    const baixados = (await arm.getJSON("backup/zips")) || {};
    const mesAtual = new Date(agora().getTime() - 3 * 3600e3).toISOString().slice(0, 7);
    const meses = new Set(lista.filter((r) => FINAL.includes(r.status) && r.dhEmi).map((r) => String(r.dhEmi).slice(0, 7)));
    const pendentes = [...meses].filter((m) => m < mesAtual && !baixados[amb + ":" + m]).sort();
    return { pendentes, ultimo: Object.keys(baixados).filter((k) => k.startsWith(amb + ":")).sort().pop()?.split(":")[1] || "" };
  }

  // XMLs de um mes (para o contador), em ZIP
  async function zipMes({ mes, ambiente }) {
    const amb = ambiente === "homologacao" ? "homologacao" : "producao";
    if (!/^\d{4}-\d{2}$/.test(String(mes))) throw erroUsuario("Mês inválido (AAAA-MM)");
    const arquivos = {};
    const resumo = [];
    const doMes = (await notas(amb)).filter((r) => r.chave && String(r.dhEmi || "").startsWith(mes) && ["autorizado", "cancelado", "denegado"].includes(r.status));
    const nomes = doMes.flatMap((r) => ["-nfe.xml", "-canc.xml", ...(r.cce || []).map((x) => "-cce" + x.seq + ".xml")].map((suf) => r.chave + suf));
    const textos = await lerLotes(nomes, (n) => arm.getText("xml/" + amb + "/" + n));
    nomes.forEach((n, i) => { if (textos[i]) arquivos[n] = strToU8(textos[i]); });
    for (const r of doMes) {
      resumo.push([r.serie, r.numero, r.dhEmi, r.status, r.doc, '"' + String(r.cliente || "").replace(/"/g, "'") + '"', Number(r.valor || 0).toFixed(2).replace(".", ","), r.chave].join(";"));
    }
    for (const k of await arm.list("xml/" + amb + "/inut-")) { const x = await arm.getText(k); if (x) arquivos[k.split("/").pop()] = strToU8(x); }
    if (resumo.length) {
      const baixados = (await arm.getJSON("backup/zips")) || {};
      baixados[amb + ":" + mes] = agora().toISOString();
      await arm.setJSON("backup/zips", baixados);
    }
    arquivos["resumo-" + mes + ".csv"] = strToU8("serie;numero;emissao;situacao;cnpj_cpf;cliente;valor;chave\n" + resumo.sort().join("\n") + "\n");
    return { zip: zipSync(arquivos), quantidade: resumo.length };
  }

  // ---------- consulta cadastro (IE do cliente na SEFAZ) ----------
  async function cadastro({ uf, doc }) {
    uf = String(uf || "").toUpperCase(); doc = limparDoc(doc);
    if (!(doc.length === 14 && cnpjValido(doc)) && !/^\d{11}$/.test(doc)) throw erroUsuario("Informe CNPJ ou CPF completo");
    const u = urlCadastro(uf, sefazBase);
    if (!u) return { disponivel: false, uf, mensagem: "A SEFAZ de " + (uf || "?") + " não oferece consulta de inscrição estadual por sistema. Confira no Sintegra." };
    const c = await cert();
    let resp;
    try { resp = await chamar({ url: u, servico: "cad", xml: msgCadastro(uf, doc), cert: c, caExtra, timeoutMs: 8000 }); }
    catch (e) { if (e.rede) return { disponivel: false, uf, mensagem: "Consulta da SEFAZ fora do ar agora: " + e.message }; throw e; }
    const r = lerCadastro(resp);
    const ativas = r.lista.filter((x) => x.situacao === "1" && x.ie && !/ISENT/i.test(x.ie));
    return { disponivel: true, uf, cStat: r.cStat, xMotivo: r.xMotivo, lista: r.lista, ativas, naoEncontrado: r.cStat === "259" || (!r.lista.length && /n[aã]o cadastrado/i.test(r.xMotivo)) };
  }

  return { ambienteAtual, trocarAmbiente, salvarCertificado, salvarEmitente, salvarNumeracao, emitir, consultar, cancelar, cce, inutilizar, status, arquivo, zipMes, cert, cadastro };
}
