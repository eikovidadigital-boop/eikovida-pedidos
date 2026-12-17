# Servidor fiscal da Eiko Vida (NF-e própria, sem mensalidade)

Emite NF-e modelo 55 direto na SEFAZ com o certificado A1 da empresa. Roda no Netlify (plano Free).

## Ligar pela primeira vez (Paulo)

1. Criar conta em netlify.com (entrar com o GitHub). Plano **Free**, não pede cartão.
2. **Add new project → Import an existing project → GitHub →** `eikovida-pedidos`.
   - Branch: `main`
   - **Base directory: `fiscal`**
   - Build command e Publish directory: deixar como vierem (o `netlify.toml` define).
3. Antes de publicar, em **Environment variables** criar:
   - `NFE_CHAVE` = uma senha forte de 16+ caracteres (é a "senha da área fiscal" que vai no app). Marcar como secreta.
   - `NFE_AMBIENTE` = `homologacao`
   - `NFE_COFRE` = outra senha forte, de 32+ caracteres, diferente da `NFE_CHAVE` (botão "Gerar chave do cofre" no app). Tranca o certificado; não vai para o aparelho. Marcar como secreta. Nunca apagar nem trocar depois: sem ela o certificado precisa ser enviado de novo.
4. Publicar. Copiar o endereço do site (ex.: `https://eikovida-fiscal.netlify.app`). Dá para renomear em Site configuration › Change site name.
5. No app: Menu › Nota Fiscal → endereço do servidor + senha → **Salvar e conectar** → **Testar SEFAZ**.
6. Enviar o certificado (.pfx + senha), preencher a empresa emitente (botão Receita), numeração de teste, regras fiscais e NCM dos produtos.
7. Emitir notas de teste. Conferir DANFE.
8. Contador confere → marcar "Regras conferidas pelo contador" → informar série e **próximo número** de produção (último do Bling + 1) → no Netlify trocar `NFE_AMBIENTE` para `producao` → Deploys › Trigger deploy.

## Endpoints (todos pedem o cabeçalho `x-chave-fiscal`)

`GET /api/status[?sefaz=1]` · `POST /api/certificado` · `POST /api/emitente` · `POST /api/numeracao` · `POST /api/emitir` · `GET /api/consultar?ref=` · `POST /api/cancelar?ref=` · `POST /api/cce?ref=` · `POST /api/inutilizar` · `GET /api/arquivo?ref=&tipo=xml|xmlcancelamento|xmlcceN` · `GET /api/zip?mes=AAAA-MM&ambiente=`

## Teste local

`npm install && node teste/rodar.mjs <pasta com ca.pem, srv.pem, srv.key, teste.pfx>` — sobe uma SEFAZ falsa com TLS mútuo e passa por emissão, número já usado no Bling, queda de conexão, carta de correção, cancelamento, inutilização e ZIP.
