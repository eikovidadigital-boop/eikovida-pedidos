# CLAUDE.md — Ecossistema EIKO VIDA

Este arquivo é lido pelo Claude Code no início de toda sessão. Ele vale para TODOS os repositórios da conta `eikovidadigital-boop`. A mesma cópia fica na raiz de cada repositório.

---

## 1. Sobre o negócio

- **Empresa:** Eiko Vida, venda no **atacado** de cosméticos e óleos para a pele.
- **Clientes:** lojistas e revendedores (B2B), não o consumidor final.
- **Dono:** Paulo. Toca tudo sozinho.
- **Representadas:** a principal é a EIKO VIDA (fixa no código, não pode ser excluída). As outras existem enquanto tiverem cadastro ou produto. A Mel Raiz ainda tem logotipo e arquivo de tabela no repositório, mas o Paulo decidiu tirá-la do sistema (11/11/2026).

## 2. Quem dá os comandos (leia com atenção)

- Paulo **não é programador**. Trabalha só pela interface web do GitHub.
- Responda **sempre em Português (Brasil)**, direto ao ponto, com bullets curtos.
- **Não mostre código na conversa.** Faça a alteração no repositório e explique o resultado em linguagem de negócio (o que muda para o lojista, o que muda para o Paulo).
- Se o pedido for ambíguo ou arriscado, pergunte antes de alterar.
- Avalie criticamente o pedido: se houver falha escondida ou solução melhor, aponte antes de executar.

## 3. Mapa dos repositórios

| Repositório | Visibilidade | Função | Hospedagem |
|---|---|---|---|
| `eikovida-pedidos` | Privado (após migração) | **App principal**: login de vendedor/usuário, catálogo, pedidos e gestão de clientes (PWA instalável) | Cloudflare Pages: `eikovida-pedidos.pages.dev`, com domínio próprio `app.eikovida.com` (endereço oficial) |
| `pix` | Privado (após migração) | Página de pagamento via Pix (PWA) | Cloudflare Pages: `pix-37i.pages.dev` |
| `atendimento` | Privado (após migração) | Página de atendimento | Cloudflare Pages: `atendimento-2nq.pages.dev` |
| `imagens` | **Público** (de propósito) | Imagens usadas pelos apps e pelas redes sociais | Links diretos do GitHub |
| `meu-agente-social` | Privado (após migração) | Automação de Instagram/Facebook em Python, roda por GitHub Actions | GitHub Actions |

- O repositório `imagens` fica público porque os apps e o Instagram carregam as fotos por link direto. Se ficar privado, as imagens somem. Nunca colocar nada além de imagens de produto/marca nele.
- **Domínio próprio do app: `app.eikovida.com`** (domínio `eikovida.com` registrado na HostGator, DNS na HostGator; a raiz e o `www` apontam para a loja Shopify). O registro CNAME `app` aponta para `eikovida-pedidos.pages.dev`. O app rodava no GitHub Pages (desligado) e hoje roda no Cloudflare Pages. `pix` e `atendimento` continuam só nos endereços `.pages.dev`.
- O arquivo `CNAME` no `eikovida-pedidos` contém `app.eikovida.com`. Só o GitHub Pages usa esse arquivo; no Cloudflare ele não tem efeito e o `_redirects` impede que seja aberto pelo site.
- **Não mexer no Worker `eikovida-dm`** (conta Cloudflare). Ele já existia antes da migração e não faz parte dos sites.
- Cada sessão do Claude Code trabalha em um repositório. Se a tarefa exigir mudança em outro repositório, **avise o Paulo** e indique em qual repositório abrir a próxima sessão.

## 4. Regras de ouro (nunca quebrar)

1. **Nunca fazer push direto na `main`.** O Cloudflare Pages publica a `main` na hora para os clientes. Sempre criar branch, fazer commit e abrir Pull Request. O Cloudflare gera um **link de teste** para cada branch. Informe esse link ao Paulo para ele conferir antes do merge.
2. **Segredos:** nunca gravar senha, token, chave de API ou credencial em arquivo. Segredos ficam em GitHub Secrets (Actions) ou nas variáveis de ambiente do Cloudflare.
3. **Dados de clientes e pedidos:**
   - Ficam no Firebase Realtime Database (projeto `eiko-vida-app`). Os arquivos `clientes-seed.json`, `pedidos-seed.json` e `itens-pedidos.json` foram **retirados do repositório em 11/11/2026** (ficavam baixáveis pelo site). O histórico do Git ainda guarda as versões antigas.
   - **Nunca publicar arquivo com dados de clientes ou pedidos no repositório**: tudo que está no repositório abre pelo site. A ferramenta de itens do relatório lê o `itens-pedidos.json` escolhido no aparelho do administrador.
   - Ver seção 7 para o que ainda falta proteger.
   - A migração para banco de dados será feita junto com o módulo de nota fiscal.
4. **Não apagar nem reescrever arquivos de dados** (`*.json`) sem ordem explícita.
5. **Preços e tabelas:** qualquer alteração em preço, pedido mínimo ou desconto precisa ser confirmada com o Paulo antes do commit, com o resumo "antes → depois".
6. **PWA / cache:** ao alterar arquivos do app, verificar se o service worker (`sw.js`, `pix-sw.js`) precisa de nova versão de cache. Sem isso, os clientes continuam vendo a versão antiga.
7. **Redes sociais (`meu-agente-social`):** respeitar as políticas da Meta (Instagram/Facebook). Achou violação, corrija e informe.
8. **GitHub Actions (`meu-agente-social`):** repositório privado no plano gratuito tem limite mensal de minutos de Actions. Não aumentar a frequência das rotinas sem avisar o Paulo.

## 5. Fluxo de trabalho padrão

1. Ler o pedido e, se preciso, perguntar.
2. Ler os arquivos envolvidos antes de alterar.
3. Criar branch com nome descritivo (ex.: `ajuste-desconto-quantidade`).
4. Fazer as alterações e testar o que for possível.
5. Abrir Pull Request com descrição em português: o que mudou, onde e o que o Paulo deve conferir.
6. Responder ao Paulo com:
   - O que foi feito (em linguagem de negócio)
   - Link do Pull Request
   - Link de teste do Cloudflare
   - O que conferir antes do merge
   - Riscos, se houver

## 6. Migração em andamento (PRIORIDADE 1)

Situação em 17/09/2026:

- Feito: os 3 sites já estão no Cloudflare Pages (endereços na seção 3). O GitHub Pages ainda está ligado e os repositórios ainda estão públicos.
- Não há domínio próprio. Os endereços oficiais passam a ser os `.pages.dev`.
- Falta, nesta ordem:
  1. **Trocar links antigos:** procurar em todos os arquivos (incluindo `manifest.json`, `sw.js` e `pix-manifest.json`) qualquer endereço `github.io` ou `raw.githubusercontent.com` que aponte para `eikovida-pedidos`, `pix` ou `atendimento` e trocar pelo endereço novo do Cloudflare. Links para o repositório `imagens` continuam como estão.
  2. **Aviso aos vendedores:** quem instalou o app no celular pelo endereço antigo do GitHub vai perder o acesso quando o GitHub Pages for desligado. Colocar no app publicado no endereço ANTIGO um aviso fixo com o link novo e a instrução para instalar de novo (sem redirecionar automaticamente sem avisar). Paulo também envia o link novo aos vendedores.
  3. **Período de transição curto** (o Paulo define os dias). Durante esse período os dados continuam expostos no endereço antigo, então ele deve ser o menor possível.
  4. Paulo desliga o GitHub Pages e torna os repositórios privados (exceto `imagens`). **Só depois dos passos 1 a 3**, senão os botões de Pix e atendimento e o app instalado dos vendedores quebram.

## 7. Proteção dos dados de clientes e do login

Contexto: repositório privado protege o **código**, mas tudo que o site publica continua acessível pelo endereço do site. O app tem login com código de vendedor/usuário e senha de 4 dígitos. Em site estático, esse tipo de login costuma conferir a senha dentro do próprio navegador, com os dados de acesso num arquivo que qualquer pessoa pode baixar.

Tarefa:

1. Descobrir como o login funciona e onde ficam os códigos e senhas.
2. Descobrir quais páginas usam `clientes-seed.json`, `pedidos-seed.json` e `itens-pedidos.json` e quem precisa deles (só o Paulo ou também o vendedor/lojista).
3. Verificar, pelo endereço publicado, se esses arquivos podem ser baixados sem login.
4. Propor ao Paulo a proteção gratuita adequada, usando **Cloudflare Access** (plano Zero Trust gratuito, até 50 usuários):
   - Área de gestão e arquivos de clientes/pedidos liberados só para o e-mail do Paulo (login por código enviado ao e-mail).
   - Vendedores e lojistas continuam usando o app normalmente.
   - Se o app do vendedor depender do arquivo de clientes inteiro, propor o ajuste mínimo, sem banco de dados.
5. Passar ao Paulo o passo a passo do que ele precisa clicar no painel do Cloudflare. Não executar mudanças que quebrem o pedido do vendedor/lojista.
6. Se encontrar **token, senha ou chave de API** gravados em qualquer arquivo, avisar o Paulo imediatamente.

## Tarefa inicial (primeira sessão)

1. Executar os passos 1 e 2 da seção 6 (troca de links e aviso aos vendedores), via branch e PR.
2. Executar o diagnóstico da seção 7 e relatar ao Paulo.
3. Analisar o repositório inteiro e preencher a seção 8 (mapa técnico).
4. Testar o fluxo completo: login → catálogo → pedido → gestão de clientes → pagamento (Pix) → atendimento.
5. Listar ao Paulo, em bullets, tudo que está quebrado ou funcionando errado, em ordem de gravidade.
6. Corrigir só depois que o Paulo aprovar a lista.

## 8. Mapa técnico (preenchido pelo Claude Code na primeira sessão)

- **Tecnologias usadas:** site estático (HTML + JavaScript puro, sem etapa de build), PWA com service worker, Firebase Realtime Database + login anônimo do Firebase. Bibliotecas ficam na pasta `lib/` (Firebase 10.12.2, jsPDF 2.5.1, SheetJS 0.18.5, qrcodejs 1.0.0) — não carregar de CDN, senão o app não abre offline.
- **Onde ficam os dados (produtos, clientes, pedidos):** Firebase Realtime Database `eiko-vida-app` (nós `produtos`, `clientes`, `pedidos`, `vendedores`, `tabelas`, `representadas`, `transportadoras`, `fornecedores`, `agenda`, `empresa`, `catalogo`, `comissoes`, `config`, categorias). No aparelho: `localStorage` com prefixo `eiko_` (cópia para uso offline e a fila de envio `eiko_fila`).
- **Como o pedido chega ao Paulo:** gravado em `pedidos` no Firebase (aparece na Central de Pedidos) e, se o vendedor/cliente quiser, mensagem pelo WhatsApp.
- **Serviços externos e integrações:** Firebase, BrasilAPI (CNPJ e código IBGE de municípios), WhatsApp (`wa.me`), servidor fiscal próprio no Netlify (pasta `fiscal/`) que fala direto com a SEFAZ.
- **Arquivos principais e o que cada um faz:** `index.html` (app do vendedor e do administrador), `catalogo.html` (catálogo público onde o lojista faz pedido), `instalar.html` (página de instalação), `sw.js` (cache e funcionamento offline), `manifest.json` (dados do PWA), `lib/` (bibliotecas), `img/` e `logos/` (fotos), `fotos.json` (lista de fotos), `tabelas-mel-raiz.json` e `produtos-novos.json` (importações de preço/produto), `_redirects` (bloqueia arquivos internos no site).
- **Endereços no ar:** `https://app.eikovida.com` (oficial) e `https://eikovida-pedidos.pages.dev` (mesmo conteúdo). Usar e divulgar só o oficial: app instalado por endereços diferentes vira aplicativos separados.
- **Rotas protegidas pelo Cloudflare Access:** nenhuma.
- **Como funciona o envio (não quebrar):** toda gravação de pedido passa pela fila `filaPendentes` e só sai dela quando a nuvem confirma (`processarFila`). Registro novo é enviado por chave gerada uma única vez, então reenviar não duplica. A numeração de pedido sai do contador `config/seqPedido` (transação). A senha do administrador fica só como hash em `config/admHash`.
- **Envio do catálogo (não quebrar):** o pedido do lojista vai primeiro para a fila `eiko_cat_fila` no aparelho, é gravado na nuvem com chave fixa (confere se já existe antes de gravar, então reenviar não duplica nem desfaz aceite) e **só depois** abre o WhatsApp. Se a nuvem não confirmar em 15 s, a mensagem do WhatsApp sai com aviso de conexão fraca e a fila reenvia sozinha (ao voltar a internet, ao reabrir o catálogo e a cada 30 s).
- **Digitação sem internet (não quebrar):** o pedido em andamento (carrinho, cabeçalho, cliente, item aberto) fica guardado em `eiko_rascunho` a cada alteração (`salvarRascunho`, chamado no `render`, no `upd` e no `calcItem`) e volta ao reabrir o app (`restaurarRascunho`), até salvar ou cancelar. Dado novo da nuvem não redesenha a tela enquanto um campo de `#conteudo` tem foco (`reRender` adia até sair do campo): usar `reRender([...])`, nunca `render()` direto, dentro de ouvintes do Firebase. Cliente novo ou alterado sempre passa pela fila (`salvarCli`), e a lista mantém os que ainda não subiram (`comPendentes`). Login do vendedor espera a nuvem no máximo 10 s e depois confere com a cópia do aparelho. Fotos: o app guarda sozinho, uma vez por dia com internet, as que faltam no aparelho (`fotosAutomatico`); foto que não abriu não é pedida de novo na mesma sessão (`fotoRuim`). Service worker usa a cópia guardada depois de 3 s de sinal fraco.
- **Itens do pedido sempre em ordem alfabética** (decisão do Paulo, 15/12/2026): catálogo, Novo Pedido, Central, PDF e WhatsApp. No `index.html` passa por `itensDe()`/`linhasCarrinhoAlfa()`; no `catalogo.html` por `itensPedido()`/`ordenarItens()`. Não voltar para a ordem de digitação.
- **Óleo por pedido (só administrador vê, nunca na cópia do cliente):** Central de Pedidos mostra em cada pedido 3 colunas em ml — **Coco extra virgem** (coco 100/200/500 ml e spray 100 ml), **Óleo virgem** (coco virgem 1 litro) e **Óleos vegetais** (linhas de 30 e 120 ml) — e o somatório da lista filtrada (sem cancelados e orçamentos). Volume e categoria saem do nome do produto (`infoOleoProduto`); no cadastro do produto dá para fixar na mão (campos `oleoCat`: cocoev/virgem/vegetal/nao e `ml`). A tela Produtos avisa óleo sem categoria ou volume.
- **Nota fiscal (NF-e modelo 55) — emissor PRÓPRIO, sem mensalidade (decisão do Paulo, 15/12/2026: sair do Bling e não pagar Focus/API):**
  - Caminho: `nfe.js` (tela Menu › Nota Fiscal e painel da nota em cada pedido; monta a nota a partir do pedido) → **servidor fiscal** em `fiscal/` (Netlify Functions, plano Free, sem cartão, uso comercial permitido) → SEFAZ direto (SOAP 1.2 + TLS mútuo com o certificado A1). DANFE gerado no aparelho por `danfe.js` (jsPDF + Code-128C) a partir do XML.
  - Por que Netlify e não Cloudflare: o Worker do Cloudflare não aceita o certificado de servidor ICP-Brasil das SEFAZ (erro 526) e o Container/confiança personalizada é pago. GitHub Actions não pode ser usado como servidor (termos do GitHub proíbem uso como "serverless").
  - Certificado A1: enviado pelo app (Menu › Nota Fiscal), guardado **cifrado** (AES-256-GCM) no Netlify Blobs. Cofre v2: chave derivada de `NFE_COFRE` (só no Netlify, nunca no aparelho), então a senha do app não abre o certificado e trocar `NFE_CHAVE` não exige reenviar o certificado. Cofre v1 (antigo, pela `NFE_CHAVE`) ainda abre e passa sozinho para v2 na primeira leitura no servidor de produção com `NFE_COFRE` configurada (as prévias, em homologação, nunca regravam o cofre). Depois da troca não desfazer o PR `nfe-cofre-separado` nem apagar `NFE_COFRE`: o código antigo não abre o cofre v2. Nunca no Firebase, no aparelho ou no repositório.
  - Variáveis no Netlify: `NFE_CHAVE` (senha da área fiscal, mín. 16, a mesma digitada no app), `NFE_COFRE` (chave do cofre, mín. 32, diferente da `NFE_CHAVE`), `NFE_AMBIENTE` (`homologacao`|`producao`), `NFE_ORIGENS` opcional. Sem `NFE_CHAVE` o servidor fica travado. Troca para produção só pela variável.
  - Netlify Free: 300 créditos/mês; cada publicação gasta 15 (o `ignore` do `fiscal/netlify.toml` só publica quando `fiscal/` muda); função tem limite de 10 s (por isso a nota é gravada como "enviando" antes de ir à SEFAZ e a consulta recupera). O servidor trabalha no máximo 8,5 s por chamada (`TEMPO_FUNCAO` em `fiscal.mjs`): cada espera pela SEFAZ recebe só o tempo que sobra (no máximo 7 s, com limite total, não só de conexão parada); sem tempo para outra volta (ex.: vários números já usados no Bling), grava o ponto e devolve `continuar`, e o app chama de novo sozinho (mesma referência, nunca duplica). Resposta 5xx do Netlify (função cortada) vira "incerto" + consulta. Listas de notas e o ZIP leem os registros em lotes paralelos. Se estourar créditos, o Netlify pausa até o mês seguinte (não cobra).
  - Numeração: quadro série + próximo número por ambiente (`numeracao` no Blobs). Não deixa voltar para número já usado pelo sistema. Número já usado fora (Bling) → SEFAZ devolve 539 → o servidor pula sozinho e registra. Reenvio do mesmo pedido reaproveita número e chave (nunca duplica nota). Números reservados sem nota aparecem para inutilizar.
  - Guarda dos XML (5 anos): Netlify Blobs (`xml/<ambiente>/<chave>-nfe.xml`, `-canc.xml`, `-cceN.xml`, `inut-*.xml`) + ZIP mensal para o contador (Menu › Nota Fiscal). O cliente recebe DANFE + XML pelo botão de compartilhar.
  - Suporta: Simples Nacional (CRT 1/2: CSOSN 102/103/300/400/500) e **regime normal (CRT 3, Lucro Presumido ou Real)**: ICMS CST 00/20/40/41/50/60 com cálculo (alíquota interna configurável, FCP, interestadual automática 12/7/4%), PIS/COFINS CST 01/02 com alíquota (presumido 0,65/3,00; real 1,65/7,60; ICMS fora da base), monofásico 04 por produto, e grupo **IBS/CBS** (CST 000, cClassTrib 000001, 2026: IBS UF 0,1% e CBS 0,9%). Também cancelamento, carta de correção, inutilização, consulta, status da SEFAZ. **Não suporta ainda:** DIFAL (venda interestadual a consumidor final não contribuinte no regime normal — bloqueado), ICMS ST como substituto (CST 10/CSOSN 201/202), CSOSN 101/900, contingência (SVC), e-mail automático, NFC-e.
  - Produtos com NCM de cosmético/higiene (3303, 3304, 3305, 3307, 3401, 3402) costumam ser PIS/COFINS **monofásico**: a tela avisa para marcar CST 04 (no Simples isso também precisa ser segregado no PGDAS — falar com o contador).
  - Na tela fiscal, botão "Gerar" cria a senha da área fiscal e copia para colar no Netlify; endereço sugerido do servidor: `https://eikovida-fiscal.netlify.app`.
  - Manutenção: mudanças de leiaute da SEFAZ (Notas Técnicas) exigem atualizar `fiscal/lib/nfe.mjs`. Testes: `cd fiscal && npm i && node teste/rodar.mjs <pasta com ca.pem, srv.pem, srv.key, teste.pfx>` (sobe SEFAZ falsa com TLS mútuo). XML validado contra os XSD oficiais e assinatura conferida com biblioteca independente em 15/12/2026.
  - **Responsável técnico** (grupo `infRespTec`, exigido pela SEFAZ-PE — rejeição 972): sai do cadastro da empresa emitente (CNPJ, razão, e-mail, telefone) ou dos campos opcionais "Responsável técnico" da mesma tela. Sem e-mail e telefone a nota não sai.
  - Homologação da Eiko Vida: a série 1 já tem números usados em 2024 (testes antigos); os testes passaram a usar a **série 77** (16/12/2026). Produção continua série 1, próximo 525.
  - **Pagamento dividido** (mais de uma forma na mesma nota, ex.: parte no Pix e parte no boleto): botão "Dividir pagamento" no painel da nota; fica no pedido em `nfePag: [{cod, valor}]` (código tPag da NF-e). A soma tem de fechar com o total do pedido; passar do total só com dinheiro (vira troco, `vTroco`). Boleto a prazo no pagamento dividido: duplicatas só sobre o valor do boleto e a fatura (`vLiq`) é a soma das duplicatas (regra 851). Sem `nfePag` vale a forma única do pedido, como antes.
  - O servidor monta a nota inteira **antes** de reservar o número: erro de dados não gasta número (não abre buraco na numeração).
  - **CNPJ com letras** (CNPJ alfanumérico, NT 2026.004, em vigor desde jul/2026): cliente e empresa emitente podem ter CNPJ com letras (12 letras/números + 2 dígitos; cada caractere vale ASCII − 48 no cálculo do dígito). Funções: `fiscal/lib/cnpj.mjs` (servidor), `cnpjLimpo`/`docLimpo`/`cnpjOk` (`nfe.js`), `docId`/`cnpjLetrasOk` (`catalogo.html`). Nunca usar "só números" em campo de CNPJ. Com empresa de CNPJ com letras a chave de acesso também tem letras (DV pelo mesmo cálculo) e o código de barras do DANFE alterna Code-128C/128A (`barras128` no `danfe.js`). Teste da empresa com letras precisa de `teste-letras.pfx` na pasta dos certificados.
  - Código de barras (EAN) com dígito errado bloqueia a emissão com o nome do produto (SEFAZ rejeita com 611).
  - **Consulta da IE do cliente na SEFAZ** (rota `/api/cadastro`, serviço CadConsultaCadastro4, sempre no cadastro real): botão no painel da nota e conferência automática antes de emitir para cliente com CNPJ. IE ativa diferente do cadastro → oferece salvar no cliente (evita 232); nenhuma IE habilitada → avisa que a nota será denegada (evita perder número com 302). UF atendidas: PE, BA, GO, MG, MS, MT, PR, SP, RS e, pela SVRS, AC, PB, RN, SC; nas outras a conferência é pulada.
  - Homologação concluída em 15/12/2026 (série 77): autorização dentro e fora do estado, CPF, desconto, isento, carta de correção, cancelamento, inutilização, consulta, DANFE com logotipo, ZIP do mês.
  - Pedido guarda só o resumo da nota em `nfe` (produção) ou `nfeH` (teste); referência `p-`/`h-` + `ped<id>-<tentativa>` (tentativa só sobe depois de cancelada/denegada).
- **Pendência de segurança conhecida:** o login é conferido no navegador e o banco aceita o login anônimo do app; quem souber programar consegue ler os dados. A correção definitiva é login do Firebase com e-mail/senha + regras do banco por usuário (precisa do console do Firebase).

## 9. Histórico de decisões

- 17/09/2026: sites publicados no Cloudflare Pages (eikovida-pedidos, pix, atendimento). Migração do GitHub Pages em andamento (seção 6).
- 17/09/2026: sem domínio próprio; endereço oficial do app é `eikovida-pedidos.pages.dev`.
- 17/09/2026: repositórios passam a privados após a migração, exceto `imagens`.
- 17/09/2026: dados de clientes permanecem em JSON até o módulo de nota fiscal; acesso a ser protegido por Cloudflare Access.
- 11/11/2026: GitHub Pages já estava desligado; `app.eikovida.com` passou a apontar para o Cloudflare Pages (CNAME na HostGator) e é o endereço oficial do app.
- 11/11/2026: varredura do app. Senha padrão do administrador retirada do código (senha vira hash na nuvem), fila de envio à prova de perda, numeração por contador central, bibliotecas dentro do app, cache corrigido, catálogo identifica cliente só por CNPJ/CPF completo, arquivos de dados retirados do repositório.
- 11/11/2026 (mesmo dia, decisão do Paulo): o catálogo volta a aceitar **nome fantasia e razão social**, além do CNPJ/CPF — muito cliente não sabe o CNPJ e isso travava a venda. Regras da busca por nome (função `procurarClientes` no `catalogo.html`): nome igual entra direto; nome que serve para mais de uma loja mostra lista curta (até 6) para o cliente escolher; termo genérico não lista ninguém e pede o nome mais completo. Não voltar a exigir CNPJ sem falar com o Paulo.
- 11/11/2026: criado o botão **Excluir representada e produtos** (tela Representadas, só administrador). Apaga de uma vez os produtos, as tabelas de preço, a página de catálogo e a liberação dos vendedores daquela representada; **não apaga os pedidos** (histórico). Antes de apagar, guarda cópia no nó `lixeira` do Firebase e baixa um arquivo no aparelho; a mesma tela tem o botão de restaurar. A lista de representadas deixou de ser alimentada pelos pedidos antigos (`representadas()`); para relatório/comissão usar `representadasHist()`.
- 15/12/2026: pedido do catálogo chegou no WhatsApp e não entrou no sistema. Causa: o catálogo abria o WhatsApp antes de a nuvem confirmar a gravação; no celular a página ia para segundo plano e o pedido se perdia. Corrigido com fila no aparelho + confirmação antes do WhatsApp. No mesmo dia: itens de todo pedido passam a sair em ordem alfabética.
- 15/12/2026: criado o cálculo de ml de óleo por pedido em 3 categorias (coco extra virgem, óleo virgem, óleos vegetais), visível só para o administrador na Central de Pedidos.
- 15/12/2026: o PR #9 foi mesclado com a 1ª versão (Focus); o emissor próprio entrou pelo PR seguinte (`nfe-emissor-proprio`), que também tirou a função da Focus.
- 15/12/2026: módulo de nota fiscal (NF-e) com **emissor próprio** (sem Focus, sem mensalidade) no Netlify + quadro de numeração para continuar do Bling. Começa em homologação; produção só depois de o contador conferir as regras e o Paulo trocar `NFE_AMBIENTE` no Netlify.
- 17/12/2026: nota com mais de uma forma de pagamento (PR `nfe-varias-formas`); erro de dados não gasta mais número.
- 17/12/2026: CNPJ com letras aceito no cliente, na empresa, na chave, no DANFE e no catálogo (PR `nfe-cnpj-letras`).
- 17/12/2026: emissão cabe nos 10 s do Netlify mesmo com SEFAZ lenta (PR `nfe-tempo-netlify`).
- 17/12/2026: cofre do certificado com chave própria (`NFE_COFRE`), separada da senha do app (PR `nfe-cofre-separado`).
- 16/12/2026: digitação de pedido sem internet. Causas: pedido em andamento só na memória (o celular fecha o app e o pedido sumia), tela redesenhada no meio da digitação quando o sinal voltava, login travado com sinal fraco, cliente salvo direto na nuvem sem fila, fotos sem cópia no aparelho. Corrigido no PR `offline-digitacao-pedido`.
