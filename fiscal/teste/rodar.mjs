// Teste local do emissor (nao roda no Netlify).
// Uso: node teste/rodar.mjs <pasta com ca.pem, srv.pem, srv.key, teste.pfx> <pasta dos XSD>
// Sobe uma SEFAZ falsa com TLS mutuo e passa pelo ciclo: certificado, emitente,
// numeracao, emissao (com numero ja usado no Bling), consulta, carta de correcao,
// cancelamento, inutilizacao e ZIP do mes. Grava os XML gerados para conferencia.
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { armazemMemoria } from "../lib/armazem.mjs";
import { criarServico } from "../lib/servico.mjs";
import { tag } from "../lib/xml.mjs";

const [dirCert, saida = "/tmp/saida-fiscal"] = process.argv.slice(2);
fs.mkdirSync(saida, { recursive: true });
const ler = (f) => fs.readFileSync(path.join(dirCert, f));
const recebidos = [];
let numeroBling = null; // simula numero ja usado por outro sistema
let numeroInutilizado = null; // simula numero inutilizado por outro sistema
let numeroDenegado = null; // simula uso denegado (IE do cliente irregular)
const numerosBling = new Set(); // varios numeros seguidos ja usados fora
let atrasoAut = 0; // SEFAZ lenta (ms) na autorizacao

const autorizadas = new Map();
const srv = https.createServer({ key: ler("srv.key"), cert: ler("srv.pem"), ca: ler("ca.pem"), requestCert: true, rejectUnauthorized: true }, (req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    const servico = req.url.split("/").pop();
    const cliente = req.socket.getPeerCertificate();
    recebidos.push({ servico, corpo: b, cn: cliente && cliente.subject && cliente.subject.CN, action: req.headers["content-type"] });
    const env = (x) => '<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/X">' + x + "</nfeResultMsg></soap:Body></soap:Envelope>";
    let r = "";
    if (servico === "aut") {
      const chave = /Id="NFe([0-9A-Z]{44})"/.exec(b)[1];
      const nNF = Number(tag(b, "nNF"));
      fs.writeFileSync(path.join(saida, "enviada-" + nNF + ".xml"), b.replace(/^[\s\S]*?<enviNFe/, "<enviNFe").replace(/<\/nfeDadosMsg>[\s\S]*$/, ""));
      const cStat = nNF === numeroBling || numerosBling.has(nNF) ? "539" : nNF === numeroInutilizado ? "206" : nNF === numeroDenegado ? "302" : "100";
      const xM = cStat === "100" ? "Autorizado o uso da NF-e" : cStat === "302" ? "Uso Denegado: Irregularidade fiscal do destinatario" : cStat === "206" ? "Rejeicao: NF-e ja esta inutilizada na Base de dados da SEFAZ" : "Rejeicao: Duplicidade de NF-e com diferenca na Chave de Acesso";
      if (cStat === "100" || cStat === "302") autorizadas.set(chave, "135" + String(Date.now()).slice(-12));
      r = '<retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><verAplic>T</verAplic><cStat>104</cStat><xMotivo>Lote processado</xMotivo><cUF>25</cUF><dhRecbto>2026-12-15T20:00:00-03:00</dhRecbto><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>T</verAplic><chNFe>' + chave + "</chNFe><dhRecbto>2026-12-15T20:00:01-03:00</dhRecbto>" + (cStat === "100" || cStat === "302" ? "<nProt>" + autorizadas.get(chave) + "</nProt><digVal>AAAAAAAAAAAAAAAAAAAAAAAAAAA=</digVal>" : "") + "<cStat>" + cStat + "</cStat><xMotivo>" + xM + "</xMotivo></infProt></protNFe></retEnviNFe>";
    } else if (servico === "cons") {
      const chave = tag(b, "chNFe");
      r = autorizadas.has(chave)
        ? '<retConsSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>100</cStat><xMotivo>Autorizado</xMotivo><cUF>25</cUF><chNFe>' + chave + '</chNFe><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><chNFe>' + chave + "</chNFe><dhRecbto>2026-12-15T20:00:01-03:00</dhRecbto><nProt>" + autorizadas.get(chave) + "</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe></retConsSitNFe>"
        : '<retConsSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>217</cStat><xMotivo>Rejeicao: NF-e nao consta na base de dados da SEFAZ</xMotivo></retConsSitNFe>';
    } else if (servico === "evt") {
      fs.writeFileSync(path.join(saida, "evento-" + tag(b, "tpEvento") + "-" + tag(b, "nSeqEvento") + ".xml"), b.replace(/^[\s\S]*?<envEvento/, "<envEvento").replace(/<\/nfeDadosMsg>[\s\S]*$/, ""));
      r = '<retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>T</verAplic><cOrgao>25</cOrgao><cStat>128</cStat><xMotivo>Lote de Evento Processado</xMotivo><retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><verAplic>T</verAplic><cOrgao>25</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>' + tag(b, "chNFe") + "</chNFe><tpEvento>" + tag(b, "tpEvento") + "</tpEvento><nSeqEvento>" + tag(b, "nSeqEvento") + "</nSeqEvento><dhRegEvento>2026-12-15T20:01:00-03:00</dhRegEvento><nProt>9" + String(Date.now()).slice(-14) + "</nProt></infEvento></retEvento></retEnvEvento>";
    } else if (servico === "inut") {
      fs.writeFileSync(path.join(saida, "inutilizacao.xml"), b.replace(/^[\s\S]*?<inutNFe/, "<inutNFe").replace(/<\/nfeDadosMsg>[\s\S]*$/, ""));
      r = '<retInutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><infInut><tpAmb>2</tpAmb><verAplic>T</verAplic><cStat>102</cStat><xMotivo>Inutilizacao de numero homologado</xMotivo><cUF>25</cUF><nProt>325000000000001</nProt></infInut></retInutNFe>';
    } else if (servico === "cad") {
      fs.writeFileSync(path.join(saida, "conscad.xml"), b.replace(/^[\s\S]*?<ConsCad/, "<ConsCad").replace(/<\/nfeDadosMsg>[\s\S]*$/, ""));
      r = '<retConsCad xmlns="http://www.portalfiscal.inf.br/nfe" versao="2.00"><infCons><verAplic>T</verAplic><cStat>111</cStat><xMotivo>Consulta cadastro com uma ocorr&#xEA;ncia</xMotivo><UF>PE</UF><CNPJ>' + tag(b, "CNPJ") + '</CNPJ><dhCons>2026-12-15T20:00:00-03:00</dhCons><cUF>26</cUF><infCad><IE>066549914</IE><CNPJ>' + tag(b, "CNPJ") + '</CNPJ><UF>PE</UF><cSit>0</cSit><indCredNFe>0</indCredNFe><indCredCTe>0</indCredCTe><xNome>LOJA TESTE DE COSM&#xC9;TICOS</xNome><dUltSit>2026-01-10</dUltSit></infCad></infCons></retConsCad>';
    } else if (servico === "stat") {
      r = '<retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>107</cStat><xMotivo>Servico em Operacao</xMotivo></retConsStatServ>';
    }
    const responder = () => { if (res.destroyed) return; res.writeHead(200, { "content-type": "application/soap+xml" }); res.end(env(r)); };
    if (servico === "aut" && atrasoAut) setTimeout(responder, atrasoAut); else responder();
  });
});

const ok = (cond, msg) => { if (!cond) { console.error("FALHOU:", msg); process.exitCode = 1; } else console.log("ok -", msg); };

srv.listen(0, async () => {
  const porta = srv.address().port;
  const arm = armazemMemoria();
  const env = { NFE_CHAVE: "senha-da-area-fiscal-123", NFE_AMBIENTE: "homologacao" };
  const svc = criarServico({ arm, env, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
  try {
    // certificado
    let erro = "";
    try { await svc.salvarCertificado({ pfxBase64: ler("teste.pfx").toString("base64"), senha: "errada" }); } catch (e) { erro = e.message; }
    ok(/senha do certificado não confere/.test(erro), "recusa senha errada do certificado com mensagem clara");
    const c = await svc.salvarCertificado({ pfxBase64: ler(process.env.PFX || "teste.pfx").toString("base64"), senha: "senha123" });
    ok(c.cnpj === "12345678000195", "le o CNPJ do certificado: " + c.cnpj);
    const cofre = await arm.getJSON("cofre/certificado");
    ok(cofre && cofre.dados && !JSON.stringify(cofre).includes("senha123"), "certificado guardado cifrado (senha nao aparece)");

    // emitente
    erro = "";
    try { await svc.salvarEmitente({ cnpj: "99999999000191", razao: "X", ie: "1", logradouro: "R", bairro: "B", cMun: "2507507", xMun: "Joao Pessoa", uf: "PB", cep: "58000000", fone: "83999990000", email: "a@b.com" }); } catch (e) { erro = e.message; }
    ok(/diferente do certificado/.test(erro), "recusa emitente com CNPJ diferente do certificado");
    await svc.salvarEmitente({ cnpj: "12345678000195", razao: "EIKO VIDA TESTE LTDA", fantasia: "EIKO VIDA", ie: "16.123.456-7", crt: "1", logradouro: "Rua das Flores", numero: "100", bairro: "Centro", cMun: "2507507", xMun: "João Pessoa", uf: "PB", cep: "58010-000", fone: "83999990000", email: "fiscal@eikovida.com" });

    // numeracao: proximo 1050, e o 1050 ja foi usado no Bling
    await svc.salvarNumeracao({ ambiente: "homologacao", serie: 1, proximo: 1050 });
    numeroBling = 1050;
    const nota = JSON.parse(fs.readFileSync(new URL("./nota-exemplo.json", import.meta.url), "utf8"));
    const r1 = await svc.emitir({ ref: "ped-Nabc-1", nota });
    ok(r1.status === "autorizado", "nota autorizada: " + r1.status + " " + (r1.xMotivo || ""));
    ok(r1.numero === 1051 && r1.pulados.length === 1 && r1.pulados[0].numero === 1050, "pulou o numero 1050 ja usado no Bling e saiu com 1051");
    ok(r1.chave.length === 44 && r1.chave.slice(25, 34) === "000001051", "chave de acesso com o numero certo");
    ok(recebidos.every((x) => x.cn === "EIKO VIDA TESTE LTDA:12345678000195"), "SEFAZ recebeu o certificado da empresa na conexao (TLS mutuo)");
    ok(/action="http:\/\/www.portalfiscal.inf.br\/nfe\/wsdl\/NFeAutorizacao4\/nfeAutorizacaoLote"/.test(recebidos[0].action), "SOAP 1.2 com action correta");
    const r1b = await svc.emitir({ ref: "ped-Nabc-1", nota });
    ok(r1b.numero === 1051 && recebidos.filter((x) => x.servico === "aut").length === 2, "reenviar o mesmo pedido nao gera outra nota");
    const proc = (await svc.arquivo({ ref: r1.ref, tipo: "xml" })).xml;
    fs.writeFileSync(path.join(saida, "nfeProc.xml"), proc);
    ok(/<nfeProc[^>]*><NFe[\s\S]*<\/NFe><protNFe/.test(proc), "XML autorizado (nfeProc) guardado");

    // numero nao pode voltar
    erro = "";
    try { await svc.salvarNumeracao({ ambiente: "homologacao", serie: 1, proximo: 1051 }); } catch (e) { erro = e.message; }
    ok(/já foi usado/.test(erro), "numeracao nao deixa voltar para numero ja usado");

    // carta de correcao e cancelamento
    const cc = await svc.cce({ ref: r1.ref, correcao: "Endereco de entrega: Rua das Palmeiras, 200, fundos" });
    ok(cc.cce.length === 1, "carta de correcao registrada");
    const cn = await svc.cancelar({ ref: r1.ref, justificativa: "Pedido cancelado pelo cliente antes da saida" });
    ok(cn.status === "cancelado", "cancelamento registrado");

    // queda de conexao durante o envio: fica incerto e a consulta resolve
    const svcFora = criarServico({ arm, env, sefazBase: "https://localhost:1", caExtra: [] });
    const r2 = await svcFora.emitir({ ref: "ped-Nxyz-1", nota });
    ok(r2.status === "incerto" && r2.numero === 1052, "sem SEFAZ: nota fica 'incerto' com numero reservado");
    const r2b = await svc.consultar({ ref: r2.ref });
    ok(r2b.status === "rejeitada", "consulta: SEFAZ nao recebeu -> pode emitir de novo");
    const r2c = await svc.emitir({ ref: "ped-Nxyz-1", nota });
    ok(r2c.status === "autorizado" && r2c.numero === 1052 && r2c.chave === r2.chave, "reemissao usa o mesmo numero e a mesma chave");

    // numero inutilizado em outro sistema (rejeicao 206): pula e sai com o seguinte
    numeroInutilizado = 1053;
    const r3 = await svc.emitir({ ref: "ped-Ninu-1", nota });
    ok(r3.status === "autorizado" && r3.numero === 1054 && r3.pulados.length === 1 && r3.pulados[0].numero === 1053, "pulou o numero 1053 inutilizado em outro sistema e saiu com 1054");

    // uso denegado: guarda o XML com o protocolo da denegacao (guarda de 5 anos)
    numeroDenegado = 1055;
    const r4 = await svc.emitir({ ref: "ped-Nden-1", nota });
    ok(r4.status === "denegado" && r4.numero === 1055 && r4.nProt, "nota denegada registrada com protocolo");
    const procDen = (await svc.arquivo({ ref: r4.ref, tipo: "xml" })).xml;
    ok(/<nfeProc[^>]*><NFe[\s\S]*<\/NFe><protNFe[\s\S]*<cStat>302<\/cStat>/.test(procDen), "XML da nota denegada (nfeProc com cStat 302) guardado");

    // venda a consumidor final com valor aproximado dos tributos (Lei 12.741)
    const notaTrib = JSON.parse(JSON.stringify(nota));
    notaTrib.items.forEach((it) => { it.valor_total_tributos = Math.round(it.valor_bruto * 0.3 * 100) / 100; });
    const vTribEsperado = notaTrib.items.reduce((t, it) => t + it.valor_total_tributos, 0).toFixed(2);
    const r5 = await svc.emitir({ ref: "ped-Ntrib-1", nota: notaTrib });
    ok(r5.status === "autorizado" && r5.numero === 1056, "nota com tributos aproximados autorizada");
    const xTrib = fs.readFileSync(path.join(saida, "enviada-1056.xml"), "utf8");
    ok(/<imposto><vTotTrib>[\d.]+<\/vTotTrib><ICMS>/.test(xTrib), "vTotTrib do item vem primeiro dentro de imposto");
    ok(new RegExp("<vNF>[\\d.]+</vNF><vTotTrib>" + vTribEsperado + "</vTotTrib></ICMSTot>").test(xTrib), "vTotTrib total depois do vNF: " + vTribEsperado);
    const xSem = fs.readFileSync(path.join(saida, "enviada-1054.xml"), "utf8");
    ok(!/vTotTrib/.test(xSem), "sem o % informado, a nota sai sem vTotTrib");

    // inutilizacao
    erro = "";
    try { await svc.inutilizar({ serie: 1, ini: 1051, fim: 1051, justificativa: "Numero pulado por falha no sistema" }); } catch (e) { erro = e.message; }
    ok(/não pode inutilizar/.test(erro), "nao inutiliza numero que tem nota");
    const inu = await svc.inutilizar({ serie: 1, ini: 1060, fim: 1062, justificativa: "Numeros pulados por falha no sistema" });
    ok(inu.cStat === "102", "inutilizacao homologada");

    const st = await svc.status({ sefaz: true });
    ok(st.sefaz && st.sefaz.cStat === "107", "status da SEFAZ: " + (st.sefaz && st.sefaz.xMotivo));
    const cad = await svc.cadastro({ uf: "PE", doc: "24402090000105" });
    ok(cad.disponivel && cad.lista.length === 1 && cad.lista[0].ie === "066549914" && cad.lista[0].situacao === "0" && cad.ativas.length === 0 && /COSMÉTICOS/.test(cad.lista[0].nome), "consulta cadastro: IE e situacao do cliente");
    const { urlCadastro } = await import("../lib/sefaz.mjs");
    ok(urlCadastro("AM") === "" && /svrs/.test(urlCadastro("PB")) && /sefaz\.pe/.test(urlCadastro("PE")), "consulta cadastro: PE direto, PB pela SVRS, UF sem servico avisa");
    const z = await svc.zipMes({ mes: r1.dhEmi.slice(0, 7), ambiente: "homologacao" });
    fs.writeFileSync(path.join(saida, "mes.zip"), z.zip);
    ok(z.quantidade === 5, "ZIP do mes para o contador com " + z.quantidade + " notas (inclui a denegada)");
    const nomesZip = (await import("fflate")).unzipSync(new Uint8Array(z.zip));
    ok(Object.keys(nomesZip).includes(r4.chave + "-nfe.xml"), "ZIP traz o XML da nota denegada");

    // copia de seguranca: mes encerrado sem ZIP baixado aparece como pendente
    const mesNotas = r1.dhEmi.slice(0, 7);
    const [ano, m] = mesNotas.split("-").map(Number);
    const mesSeguinte = new Date(Date.UTC(m === 12 ? ano + 1 : ano, m === 12 ? 0 : m, 10, 15));
    await arm.del("backup/zips");
    const svcDepois = criarServico({ arm, env, sefazBase: "https://localhost:" + porta, caExtra: [], agora: () => mesSeguinte });
    const stDepois = await svcDepois.status({});
    ok(stDepois.backup.pendentes.includes(mesNotas), "mes encerrado sem ZIP baixado aparece como pendente: " + JSON.stringify(stDepois.backup));
    await svcDepois.zipMes({ mes: mesNotas, ambiente: "homologacao" });
    const stDepois2 = await svcDepois.status({});
    ok(!stDepois2.backup.pendentes.includes(mesNotas) && stDepois2.backup.ultimo === mesNotas, "depois de baixar o ZIP o aviso some");

    // botao de ambiente: NFE_AMBIENTE=producao libera; o app escolhe; homologacao no Netlify trava
    ok(st.producaoLiberada === false && (await svc.ambienteAtual()) === "homologacao", "com NFE_AMBIENTE=homologacao o servidor fica em homologacao");
    erro = "";
    try { await svc.trocarAmbiente({ ambiente: "producao" }); } catch (e) { erro = e.message; }
    ok(/não está liberada/.test(erro), "botao nao vira producao se o Netlify nao liberou");
    const armP = armazemMemoria();
    for (const k of await arm.list("cofre/")) await armP.setText(k, await arm.getText(k));
    const svcP = criarServico({ arm: armP, env: { ...env, NFE_AMBIENTE: "producao" }, sefazBase: "https://localhost:" + porta, caExtra: [] });
    ok((await svcP.ambienteAtual()) === "producao", "NFE_AMBIENTE=producao sem escolha gravada: producao");
    const h = await svcP.trocarAmbiente({ ambiente: "homologacao" });
    ok(h.ambiente === "homologacao" && h.producaoLiberada === true, "botao volta para homologacao sem novo deploy");
    erro = "";
    try { await svcP.trocarAmbiente({ ambiente: "producao" }); } catch (e) { erro = e.message; }
    ok(/próximo número de produção/.test(erro), "botao nao vira producao sem numeracao de producao");
    await svcP.salvarNumeracao({ ambiente: "producao", serie: 1, proximo: 525 });
    const p2 = await svcP.trocarAmbiente({ ambiente: "producao" });
    ok(p2.ambiente === "producao", "botao vira producao com numeracao informada");

    // cofre do certificado com chave propria (NFE_COFRE), separada da senha do app (NFE_CHAVE)
    const { decifrar } = await import("../lib/certificado.mjs");
    const COFRE = "chave-propria-do-cofre-0123456789-abcdefghij";
    const copiar = async (de) => { const a = armazemMemoria(); for (const k of [...(await de.list("cofre/")), ...(await de.list("config/")), "numeracao"]) { const t = await de.getText(k); if (t) await a.setText(k, t); } return a; };
    const armC = await copiar(arm);
    ok(Number((await armC.getJSON("cofre/certificado")).v) === 1, "cofre atual (antigo) trancado pela senha do app");
    // previa do Netlify (homologacao) com NFE_COFRE: le, mas nao mexe no cofre de producao
    const svcPrev = criarServico({ arm: armC, env: { ...env, NFE_COFRE: COFRE }, sefazBase: "https://localhost:" + porta, caExtra: [] });
    const stPrev = await svcPrev.status({});
    ok(stPrev.certificado && Number((await armC.getJSON("cofre/certificado")).v) === 1 && stPrev.cofre.separado === false, "previa (homologacao) nao troca o cofre de producao");
    // producao com NFE_COFRE: na primeira leitura o cofre passa para a chave propria
    const envC = { ...env, NFE_AMBIENTE: "producao", NFE_COFRE: COFRE };
    const svcC = criarServico({ arm: armC, env: envC, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
    const stC = await svcC.status({});
    const caixaNova = await armC.getJSON("cofre/certificado");
    ok(stC.certificado && stC.certificado.cnpj === "12345678000195", "certificado continua abrindo durante a troca");
    ok(Number(caixaNova.v) === 2 && stC.cofre.separado === true, "cofre passou para a chave propria (v2)");
    erro = "";
    try { decifrar(caixaNova, env.NFE_CHAVE); } catch (e) { erro = e.message; }
    ok(!!erro, "a senha do app NAO abre mais o certificado");
    ok(!JSON.stringify(caixaNova).includes("senha123"), "cofre novo continua cifrado");
    await svcC.trocarAmbiente({ ambiente: "homologacao" });
    const rC = await svcC.emitir({ ref: "ped-Ncofre-1", nota });
    ok(rC.status === "autorizado", "emite nota normalmente com o cofre novo");
    // trocar a senha do app nao exige reenviar o certificado
    const svcC2 = criarServico({ arm: armC, env: { ...envC, NFE_CHAVE: "outra-senha-do-app-987654" }, sefazBase: "https://localhost:" + porta, caExtra: [] });
    ok((await svcC2.status({})).certificado, "trocar a senha do app nao tranca o certificado");
    // sem NFE_COFRE depois da troca: mensagem clara
    const svcSem = criarServico({ arm: armC, env: { ...env, NFE_AMBIENTE: "producao" }, sefazBase: "https://localhost:" + porta, caExtra: [] });
    const stSem = await svcSem.status({});
    ok(!stSem.certificado && /NFE_COFRE/.test(stSem.erroCert), "sem NFE_COFRE o aviso diz o que fazer: " + stSem.erroCert);
    // NFE_COFRE igual a senha do app: nao serve
    const armI = await copiar(arm);
    const svcI = criarServico({ arm: armI, env: { ...env, NFE_AMBIENTE: "producao", NFE_COFRE: env.NFE_CHAVE + "-".repeat(0) }, sefazBase: "https://localhost:" + porta, caExtra: [] });
    const stI = await svcI.status({});
    ok(Number((await armI.getJSON("cofre/certificado")).v) === 1 && /igual/.test(stI.cofre.aviso), "NFE_COFRE igual a senha do app e recusada");
    // certificado enviado de novo em producao ja vai para o cofre novo
    const armN = await copiar(arm);
    const svcN = criarServico({ arm: armN, env: envC, sefazBase: "https://localhost:" + porta, caExtra: [] });
    await svcN.salvarCertificado({ pfxBase64: ler("teste.pfx").toString("base64"), senha: "senha123" });
    ok(Number((await armN.getJSON("cofre/certificado")).v) === 2, "certificado novo ja vai para o cofre com chave propria");

    // tempo da funcao no Netlify (10 s): o servidor nunca passa do limite que recebeu
    const armT = await copiar(arm);
    const svcT = criarServico({ arm: armT, env, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
    atrasoAut = 6000;
    let t0 = Date.now();
    const rT = await svcT.emitir({ ref: "ped-Nlenta-1", nota, limite: Date.now() + 3500 });
    const gasto = Date.now() - t0;
    ok(rT.status === "incerto" && gasto < 3600, "SEFAZ lenta: devolve 'incerto' dentro do limite (" + gasto + " ms) em vez de estourar");
    await new Promise((r) => setTimeout(r, 3000)); // a SEFAZ falsa termina de processar (autoriza)
    atrasoAut = 0;
    const rT2 = await svcT.consultar({ ref: rT.ref, limite: Date.now() + 8500 });
    ok(rT2.status === "autorizado" && rT2.numero === rT.numero && rT2.chave === rT.chave, "consulta depois acha a nota autorizada, mesmo numero e chave (sem duplicar)");
    // varios numeros ja usados fora com pouco tempo: para no meio e continua na proxima chamada
    const nAtual = (await armT.getJSON("numeracao")).homologacao.proximo;
    [0, 1, 2, 3].forEach((k) => numerosBling.add(nAtual + k));
    atrasoAut = 900;
    t0 = Date.now();
    const rP = await svcT.emitir({ ref: "ped-Npula-1", nota, limite: Date.now() + 5000 });
    ok(rP.continuar === true && rP.status === "pular" && Date.now() - t0 < 5100, "pouco tempo e numeros usados fora: para no limite e pede para continuar (" + (Date.now() - t0) + " ms)");
    atrasoAut = 0;
    let rP2 = rP;
    for (let k = 0; k < 5 && rP2.continuar; k++) rP2 = await svcT.emitir({ ref: "ped-Npula-1", nota, limite: Date.now() + 8500 });
    ok(rP2.status === "autorizado" && rP2.numero === nAtual + 4 && rP2.pulados.length === 4, "continua e sai com o numero " + rP2.numero + " depois de pular 4");
    const autorizadasPula = [...autorizadas.keys()].filter((ch) => Number(ch.slice(25, 34)) >= nAtual && Number(ch.slice(25, 34)) <= nAtual + 4);
    ok(autorizadasPula.length === 1, "uma unica nota autorizada para o pedido");
    // trava ocupada: espera so o que cabe
    await armT.setJSON("trava/emissao-homologacao", { ate: Date.now() + 25000 });
    t0 = Date.now(); erro = "";
    try { await svcT.emitir({ ref: "ped-Ntrava-1", nota, limite: Date.now() + 6000 }); } catch (e) { erro = e.message; }
    ok(/Outra nota/.test(erro) && Date.now() - t0 < 6000, "outra nota em andamento: avisa sem estourar o tempo (" + (Date.now() - t0) + " ms)");
    await armT.del("trava/emissao-homologacao");

    // CNPJ alfanumerico (NT 2026.004): cliente e empresa com letras no CNPJ
    const { cnpjValido, mod11 } = await import("../lib/cnpj.mjs");
    const { dvChave } = await import("../lib/nfe.mjs");
    ok(cnpjValido("12.ABC.345/01DE-35") && !cnpjValido("12ABC34501DE36") && cnpjValido("11.444.777/0001-61") && !cnpjValido("11444777000162"),
      "valida CNPJ com letras (exemplo da Receita 12.ABC.345/01DE-35) e continua validando os so com numeros");
    const dvAntigo = (c43) => { let s2 = 0, p2 = 2; for (let i = c43.length - 1; i >= 0; i--) { s2 += +c43[i] * p2; p2 = p2 === 9 ? 2 : p2 + 1; } const r2 = s2 % 11; return r2 < 2 ? 0 : 11 - r2; };
    let igual = true;
    for (let k = 0; k < 2000; k++) { let c43 = ""; for (let i = 0; i < 43; i++) c43 += Math.floor(Math.random() * 10); if (dvChave(c43) !== dvAntigo(c43)) igual = false; }
    ok(igual, "digito da chave com so numeros continua igual ao calculo de antes (2000 chaves)");
    const armL = await copiar(arm);
    const svcL = criarServico({ arm: armL, env, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
    const notaL = { ...nota, cnpj_destinatario: "12.ABC.345/01DE-35" };
    const rL = await svcL.emitir({ ref: "ped-Nletra-1", nota: notaL });
    const envL = fs.readFileSync(path.join(saida, "enviada-" + rL.numero + ".xml"), "utf8");
    ok(rL.status === "autorizado" && /<dest><CNPJ>12ABC34501DE35<\/CNPJ>/.test(envL), "cliente com CNPJ com letras: nota autorizada e CNPJ vai com as letras no XML");
    erro = "";
    try { await svcL.emitir({ ref: "ped-Nletra-2", nota: { ...nota, cnpj_destinatario: "12ABC34501DE36" } }); } catch (e) { erro = e.message; }
    ok(/CNPJ do cliente inválido/.test(erro), "CNPJ com letras e digito errado: recusa antes de gastar numero");
    const cadL = await svcL.cadastro({ uf: "PE", doc: "12.ABC.345/01DE-35" });
    ok(cadL.disponivel && /<CNPJ>12ABC34501DE35<\/CNPJ>/.test(fs.readFileSync(path.join(saida, "conscad.xml"), "utf8")), "consulta de inscricao estadual aceita CNPJ com letras");

    // empresa emitente com CNPJ alfanumerico (certificado novo)
    if (fs.existsSync(path.join(dirCert, "teste-letras.pfx"))) {
      const armE = armazemMemoria();
      const svcE = criarServico({ arm: armE, env, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
      const cE = await svcE.salvarCertificado({ pfxBase64: ler("teste-letras.pfx").toString("base64"), senha: "senha123" });
      ok(cE.cnpj === "12ABC34501DE35", "le o CNPJ com letras do certificado: " + cE.cnpj);
      const dadosE = { cnpj: "12.ABC.345/01DE-35", razao: "EIKO LETRAS LTDA", ie: "16.123.456-7", crt: "1", logradouro: "Rua A", numero: "1", bairro: "Centro", cMun: "2507507", xMun: "João Pessoa", uf: "PB", cep: "58010-000", fone: "83999990000", email: "fiscal@eikovida.com" };
      erro = "";
      try { await svcE.salvarEmitente({ ...dadosE, cnpj: "12ABC34501DE36" }); } catch (e) { erro = e.message; }
      ok(/CNPJ válido/.test(erro), "empresa com CNPJ de digito errado e recusada");
      await svcE.salvarEmitente(dadosE);
      await svcE.salvarNumeracao({ ambiente: "homologacao", serie: 1, proximo: 10 });
      const rE = await svcE.emitir({ ref: "ped-Nemit-1", nota });
      ok(rE.status === "autorizado" && /^[0-9]{6}12ABC34501DE35[0-9]{24}$/.test(rE.chave) && String(mod11(rE.chave.slice(0, 43))) === rE.chave[43],
        "empresa com letras no CNPJ: chave de acesso com letras e digito certo (" + rE.chave + ")");
      const envE = fs.readFileSync(path.join(saida, "enviada-" + rE.numero + ".xml"), "utf8");
      ok(/<emit><CNPJ>12ABC34501DE35<\/CNPJ>/.test(envE) && envE.includes('Id="NFe' + rE.chave + '"'), "XML da empresa leva o CNPJ e a chave com letras");
      const cnE = await svcE.cancelar({ ref: rE.ref, justificativa: "Pedido cancelado pelo cliente antes da saida" });
      const evE = fs.readFileSync(path.join(saida, "evento-110111-1.xml"), "utf8");
      ok(cnE.status === "cancelado" && evE.includes("<CNPJ>12ABC34501DE35</CNPJ><chNFe>" + rE.chave + "</chNFe>"), "cancelamento sai com CNPJ e chave com letras");
      const inuE = await svcE.inutilizar({ serie: 1, ini: 20, fim: 20, justificativa: "Numero pulado por falha no sistema" });
      const xInu = fs.readFileSync(path.join(saida, "inutilizacao.xml"), "utf8");
      ok(inuE && /Id="ID25\d\d12ABC34501DE3555001000000020000000020"/.test(xInu) && xInu.includes("<CNPJ>12ABC34501DE35</CNPJ>"), "inutilizacao sai com CNPJ com letras");
    } else console.log("pulado - empresa com CNPJ com letras (falta teste-letras.pfx na pasta dos certificados)");

    // varias formas de pagamento na mesma nota (ex.: parte no Pix, parte no boleto)
    const armF = await copiar(arm);
    const svcF = criarServico({ arm: armF, env, sefazBase: "https://localhost:" + porta, caExtra: [fs.readFileSync(path.join(dirCert, "ca.pem"), "utf8")] });
    const vNF = Number(rL.valor);
    ok(vNF > 1, "total da nota de exemplo: " + vNF);
    const umaEnv = fs.readFileSync(path.join(saida, "enviada-" + rL.numero + ".xml"), "utf8");
    ok((umaEnv.match(/<detPag>/g) || []).length === 1 && umaEnv.includes("<vPag>" + vNF.toFixed(2) + "</vPag>"), "uma forma so: continua igual (um pagamento com o total da nota)");
    const parte = Math.round(vNF * 40) / 100, resto = Math.round((vNF - parte) * 100) / 100;
    const notaF = { ...nota, formas_pagamento: [
      { indicador_pagamento: "0", forma_pagamento: "20", valor_pagamento: parte },
      { indicador_pagamento: "1", forma_pagamento: "15", valor_pagamento: resto }],
      duplicatas: [{ numero: "001", data_vencimento: "2027-01-20", valor: Math.round(resto * 50) / 100 }, { numero: "002", data_vencimento: "2027-02-20", valor: Math.round((resto - Math.round(resto * 50) / 100) * 100) / 100 }], numero_fatura: "77" };
    const rF = await svcF.emitir({ ref: "ped-Nforma-1", nota: notaF });
    const envF = fs.readFileSync(path.join(saida, "enviada-" + rF.numero + ".xml"), "utf8");
    ok(rF.status === "autorizado" && (envF.match(/<detPag>/g) || []).length === 2 && envF.includes("<tPag>20</tPag><vPag>" + parte.toFixed(2) + "</vPag>") && envF.includes("<tPag>15</tPag><vPag>" + resto.toFixed(2) + "</vPag>"),
      "Pix " + parte.toFixed(2) + " + boleto " + resto.toFixed(2) + ": nota autorizada com as duas formas e o valor de cada uma");
    ok(envF.includes("<vLiq>" + resto.toFixed(2) + "</vLiq>") && !envF.includes("<vTroco>"), "boleto do pagamento dividido: fatura e duplicatas so da parte a prazo");
    const proxAntes = (await armF.getJSON("numeracao")).homologacao.proximo;
    erro = "";
    try { await svcF.emitir({ ref: "ped-Nforma-2", nota: { ...notaF, duplicatas: undefined, formas_pagamento: [{ forma_pagamento: "20", valor_pagamento: parte }, { forma_pagamento: "03", valor_pagamento: 1 }] } }); } catch (e) { erro = e.message; }
    ok(/somam R\$ [\d,]+, menos que o total/.test(erro) && (await armF.getJSON("numeracao")).homologacao.proximo === proxAntes, "pagamento que nao fecha o total: recusa antes de gastar numero (" + erro + ")");
    erro = "";
    try { await svcF.emitir({ ref: "ped-Nforma-3", nota: { ...notaF, duplicatas: undefined, formas_pagamento: [{ forma_pagamento: "20", valor_pagamento: vNF }, { forma_pagamento: "03", valor_pagamento: 10 }] } }); } catch (e) { erro = e.message; }
    ok(/mais que o total/.test(erro), "pagamento acima do total sem dinheiro: recusa");
    const rT3 = await svcF.emitir({ ref: "ped-Nforma-4", nota: { ...notaF, duplicatas: undefined, formas_pagamento: [{ indicador_pagamento: "0", forma_pagamento: "01", valor_pagamento: 50 }, { indicador_pagamento: "0", forma_pagamento: "20", valor_pagamento: Math.round((vNF - 40) * 100) / 100 }] } });
    const envT = fs.readFileSync(path.join(saida, "enviada-" + rT3.numero + ".xml"), "utf8");
    ok(rT3.status === "autorizado" && envT.includes("<vTroco>10.00</vTroco>"), "dinheiro a mais: sai com troco de R$ 10,00");
  } catch (e) {
    console.error("ERRO", e);
    process.exitCode = 1;
  }
  srv.close();
});
