/* App de campo — Vistoria de OAE (UL Palmas).
 * Funciona sem internet: dados das OAEs e vistorias ficam no próprio celular (IndexedDB).
 * A vistoria é exportada no formato JSON lido pelo gerar.py (ficha, relatório fotográfico e croqui).
 *
 * Parte 1: dados das OAEs, escolha da OAE (mais próxima pelo GPS), abertura da vistoria e tela de etapas.
 * Parte 2: roteiro de fotos — câmera do celular, GPS, bússola e posição no mini-croqui.
 * Parte 3: fotos de dano — vinculadas a um elemento, com posição e direção marcadas no croqui; tiradas da
 *          própria foto do roteiro ("+ Dano aqui") ou avulsas. No relatório, cada foto de dano vem logo depois
 *          da foto do roteiro em que foi tirada; as avulsas vão para o fim.
 * Cartilha (0.8.0): danos e EC pela Cartilha de Bolso do IPR, com a página do dano em tela cheia (📖), também sem sinal.
 * 0.8.3 (26/11/2026): os critérios da Cartilha vêm com o app (cartilha.json), e não mais no pacote da UL; "Exportar
 *          várias" salva de uma vez as vistorias marcadas; as fotos vão sempre na qualidade original.
 * 0.9.0 (23/12/2026): o próprio app carimba as fotos (coordenadas, data, OAE e rodovia; a original fica guardada) e gera
 *          a ficha e o relatório fotográfico, em PDF e planilha (documentos.js). Mostra a última inspeção e a situação de
 *          cada OAE, confere um a um os danos da vistoria anterior e tem o painel da campanha.
 */
"use strict";

const VERSAO_APP = "0.9.0";

/* ---------- armazenamento (IndexedDB) ---------- */
const BD = {
  _bd: null,
  abrir() {
    if (this._bd) return Promise.resolve(this._bd);
    return new Promise((ok, erro) => {
      const r = indexedDB.open("vistoria-oae", 1);
      r.onupgradeneeded = () => {
        const bd = r.result;
        bd.createObjectStore("chaves");                            // pacote de dados e preferências
        bd.createObjectStore("vistorias", { keyPath: "id" });
        bd.createObjectStore("fotos", { keyPath: "id" });           // usado a partir da parte 2
      };
      r.onsuccess = () => { this._bd = r.result; ok(this._bd); };
      r.onerror = () => erro(r.error);
    });
  },
  async _op(loja, modo, fn) {
    const bd = await this.abrir();
    return new Promise((ok, erro) => {
      const t = bd.transaction(loja, modo);
      const r = fn(t.objectStore(loja));
      t.oncomplete = () => ok(r && "result" in r ? r.result : undefined);
      t.onerror = () => erro(erroBD(t.error));
      t.onabort = () => erro(erroBD(t.error));   // celular sem espaço: a gravação é cancelada sem passar pelo onerror
    });
  },
  ler(loja, chave) { return this._op(loja, "readonly", s => s.get(chave)); },
  todos(loja) { return this._op(loja, "readonly", s => s.getAll()); },
  gravar(loja, valor, chave) { return this._op(loja, "readwrite", s => chave === undefined ? s.put(valor) : s.put(valor, chave)); },
  apagar(loja, chave) { return this._op(loja, "readwrite", s => s.delete(chave)); },
  // só as fotos de uma vistoria (0.9.0): com a campanha inteira no celular, ler todas a cada tela ficaria lento
  fotosDe(vid) { return this._op("fotos", "readonly", s => s.getAll(faixaFotos(vid))); },
  apagarFotosDe(vid) { return this._op("fotos", "readwrite", s => s.delete(faixaFotos(vid))); },
  // lê, altera e grava o registro de uma vez só; fn devolve o registro alterado, ou null para não gravar
  async atualizar(loja, id, fn) {
    const bd = await this.abrir();
    return new Promise((ok, erro) => {
      const t = bd.transaction(loja, "readwrite"), s = t.objectStore(loja), r = s.get(id);
      let novo = null;
      r.onsuccess = () => { novo = r.result ? fn(r.result) : null; if (novo) s.put(novo); };
      t.oncomplete = () => ok(novo);
      t.onerror = t.onabort = () => erro(erroBD(t.error));
    });
  },
};
/* as chaves da loja "fotos" começam pela vistoria: "<vistoria>#R5", "<vistoria>#D2" e a cópia carimbada, "…#R5@c" */
const faixaFotos = vid => IDBKeyRange.bound(`${vid}#`, `${vid}$`, false, true);
const erroBD = e => e?.name === "QuotaExceededError"
  ? new Error("o celular está sem espaço livre. Exporte as vistorias, mande para o computador e exclua as antigas do celular.")
  : e || new Error("a gravação foi cancelada pelo celular.");

/* ---------- utilidades ---------- */
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, casas = 2) => v == null || v === "" ? "–" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const hoje = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const dataBR = iso => iso ? iso.split("-").reverse().join("/") : "";
const dataHoraBR = t => String(t || "").replace(/^(\d{4}-\d\d-\d\d)/, d => dataBR(d));   // "2026-12-22 16:10"
const pad = n => String(n).padStart(2, "0");
const enc = encodeURIComponent;
/* endereços das imagens da tela atual: são soltos quando a tela muda (0.9.0), para as fotos não ficarem na memória */
const Urls = {
  _u: [],
  nova(blob) { const u = URL.createObjectURL(blob); this._u.push(u); return u; },
  soltar() { this._u.splice(0).forEach(u => URL.revokeObjectURL(u)); },
};

function distanciaM(lat1, lon1, lat2, lon2) {
  const R = 6371000, r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const textoDist = m => m == null ? "" : m < 1000 ? `${Math.round(m)} m` : `${num(m / 1000, m < 10000 ? 1 : 0)} km`;
/* distância da foto até a coordenada cadastrada da OAE; acima do limite (o mesmo do gerar.py), avisa */
const LIMITE_FOTO_M = 400;
const distFoto = (o, f) => f && f.lat != null && o.lat ? distanciaM(f.lat, f.lon, o.lat, o.lon) : null;

/* escolha numa janela sobre a tela: devolve a opção (ou o texto escrito em "Outro") ou null se cancelar */
function escolher(titulo, opcoes, outro = "Outro (escrever)") {
  return new Promise(ok => {
    const j = document.createElement("div");
    j.className = "janela";
    j.innerHTML = `<div class="cartao" role="dialog" aria-modal="true"><h3>${esc(titulo)}</h3>
      ${opcoes.map((t, i) => `<button class="botao secundario" data-i="${i}">${esc(t)}</button>`).join("")}
      ${outro ? `<button class="botao secundario" data-outro="1">${esc(outro)}</button>` : ""}
      <button class="botao" data-cancelar="1">Cancelar</button></div>`;
    const fim = val => { j.remove(); ok(val); };
    j.onclick = ev => {
      const b = ev.target.closest("button");
      if (ev.target === j || b?.dataset.cancelar) return fim(null);
      if (!b) return;
      if (b.dataset.outro) {
        const t = (prompt("Descreva:") || "").trim();
        if (t) fim(t);
        return;
      }
      fim(opcoes[Number(b.dataset.i)]);
    };
    document.body.appendChild(j);
  });
}

/* janela com a lista do que falta preencher; devolve o índice do botão tocado (0 = o primeiro) ou, no toque fora,
 * `fora` */
function janelaFaltas(titulo, itens, botoes = ["Preencher agora"], fora = 0) {
  return new Promise(ok => {
    const j = document.createElement("div");
    j.className = "janela";
    j.innerHTML = `<div class="cartao" role="alertdialog" aria-modal="true"><h3>${esc(titulo)}</h3>
      <ul class="faltas">${itens.map(t => `<li>${esc(t)}</li>`).join("")}</ul>
      ${botoes.map((t, i) => `<button class="botao ${i ? "secundario" : ""}" data-i="${i}">${esc(t)}</button>`).join("")}</div>`;
    j.onclick = ev => {
      const b = ev.target.closest("button");
      if (ev.target !== j && !b) return;
      j.remove();
      ok(b ? Number(b.dataset.i) : fora);
    };
    document.body.appendChild(j);
  });
}

/* janela com caixas de marcar, em grupos: itens [{v, t, grupo, marcado}], botao(n) dá o texto do botão com n marcados e
 * opcao {t, marcado} é uma caixa à parte. Devolve {marcados: [v…], opcao} ou null (Cancelar ou toque fora). */
function janelaMarcar({ titulo, texto, itens, botao, opcao = null }) {
  return new Promise(ok => {
    const j = document.createElement("div");
    j.className = "janela";
    let g = null;
    j.innerHTML = `<div class="cartao" role="dialog" aria-modal="true"><h3>${esc(titulo)}</h3><p class="suave">${esc(texto)}</p>
      <div class="linha"><button class="ver-mini" data-todos="1">Marcar todos</button><button class="ver-mini" data-todos="">Desmarcar todos</button></div>
      <div class="marcar">${itens.map((x, k) => `${x.grupo && x.grupo !== g ? `<h4>${esc(g = x.grupo)}</h4>` : ""}
        <label><input type="checkbox" data-k="${k}" ${x.marcado ? "checked" : ""}><span>${esc(x.t)}</span></label>`).join("")}</div>
      ${opcao ? `<label class="marcar-opcao"><input type="checkbox" data-opcao ${opcao.marcado ? "checked" : ""}><span>${esc(opcao.t)}</span></label>` : ""}
      <button class="botao" data-ok></button><button class="botao secundario" data-cancelar>Cancelar</button></div>`;
    const caixas = [...j.querySelectorAll("[data-k]")], bt = j.querySelector("[data-ok]");
    const contar = () => { const n = caixas.filter(c => c.checked).length; bt.textContent = botao(n); bt.disabled = !n; };
    const fim = r => { j.remove(); ok(r); };
    j.onchange = contar;
    j.onclick = ev => {
      const b = ev.target.closest("button");
      if (ev.target === j || b?.hasAttribute("data-cancelar")) return fim(null);
      if (!b) return;
      if (b.dataset.todos !== undefined) { caixas.forEach(c => { c.checked = !!b.dataset.todos; }); return contar(); }
      fim({ marcados: caixas.filter(c => c.checked).map(c => itens[Number(c.dataset.k)].v), opcao: !!j.querySelector("[data-opcao]")?.checked });
    };
    contar();
    document.body.appendChild(j);
  });
}

function avisar(msg, ms = 3500) {
  const el = $("#aviso");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(avisar._t);
  avisar._t = setTimeout(() => { el.hidden = true; }, ms);
}

/* ---------- GPS ---------- */
// posição da foto (usuário, 15/10/2026): meta de 5 m; até 15 m vale a posição da própria foto; acima disso, a última
// posição de até 5 m dos últimos 2 min (ver posicaoAgora)
const GPS_META_M = 5, GPS_LIMITE_M = 15, GPS_ESPERA_MS = 10000, GPS_BOA_IDADE_MS = 120000;
const GPS = {
  pos: null, boa: null, erro: null, negado: false, _id: null, _parada: null, _ouvintes: new Set(),
  iniciar() {
    clearTimeout(this._parada);
    if (this._id !== null || !("geolocation" in navigator)) return;
    this._id = navigator.geolocation.watchPosition(
      p => {
        this.pos = { lat: p.coords.latitude, lon: p.coords.longitude, prec: p.coords.accuracy, t: p.timestamp };
        if (this.pos.prec <= GPS_META_M) this.boa = this.pos;   // última posição boa, para quando o sinal piorar
        this.erro = null; this.negado = false; this._avisar();
      },
      e => { this.negado = e.code === 1; this.erro = this.negado ? "Permissão de localização negada" : "GPS indisponível"; this._avisar(); },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  },
  // tela sem GPS (avaliação, anotações…): desliga 30 s depois, para gastar menos bateria e esquentar menos o
  // celular no sol (campo, 15/10/2026); as telas de foto ligam de novo com iniciar()
  pararDepois(ms = 30000) {
    clearTimeout(this._parada);
    this._parada = setTimeout(() => {
      if (this._id !== null) { navigator.geolocation.clearWatch(this._id); this._id = null; }
      this.pos = null;
    }, ms);
  },
  ouvir(fn) { this._ouvintes.add(fn); return () => this._ouvintes.delete(fn); },
  _avisar() { this._ouvintes.forEach(fn => fn(this)); },
  html() {
    if (this.erro) return `<div class="gps"><span class="ponto"></span>${esc(this.erro)}</div>`;
    if (!this.pos) return `<div class="gps"><span class="ponto"></span>Procurando sinal de GPS…</div>`;
    const fraco = this.pos.prec > 30;
    return `<div class="gps ${fraco ? "fraco" : "ativo"}"><span class="ponto"></span>GPS ${fraco ? "fraco" : "ativo"} · precisão ${Math.round(this.pos.prec)} m</div>`;
  },
};

/* ---------- estado ---------- */
const Estado = { pacote: null, oaes: new Map(), ul: null, cartilha: null };

async function carregarPacote() {
  const p = await BD.ler("chaves", "pacote");
  Estado.pacote = p || null;
  Estado.oaes = new Map((p?.oaes || []).map(o => [o.id, o]));
  Estado.ul = p ? unidadeDe(p) : null;
  for (const v of p ? await BD.todos("vistorias") : []) {   // vistorias feitas com outra lista de elementos
    const o = ulDe(v) === Estado.ul && Estado.oaes.get(v.oae);
    const m = o && realinhar(v, o.elementos);
    if (!m) continue;
    await BD.atualizar("vistorias", v.id, vv => ({ ...vv, ...realinhar(vv, o.elementos) }));
    if (m.avaliacao || m.anterior_base) await BD.apagar("chaves", `docs:${v.id}`);   // os documentos já gerados estavam com a lista antiga
  }
}

/* unidade (UL) do pacote: "pacote-oaes-ulgurupi" → "ulgurupi" (UL Gurupi). Desde 16/10/2026 o app aceita o pacote de
 * qualquer UL, um por vez. Cada vistoria guarda a sua UL (sem ela, é da UL Palmas): os códigos das OAEs se repetem
 * entre ULs (corrego-grotao, rio-tocantins), então a vistoria de outra UL não abre com o pacote carregado. */
const unidadeDe = p => (p?.tipo || "").replace(/^pacote-oaes-/, "");
const nomeUnidade = ul => /^ul./.test(ul || "") ? `UL ${ul[2].toUpperCase()}${ul.slice(3)}` : (ul || "").toUpperCase();
const ulDe = v => v.ul || "ulpalmas";
/* cada vistoria guarda a "vistoria anterior" com que começou (anterior_base): o pacote carregado depois pode trazer outra,
 * ou até ela mesma, já processada no computador, e as respostas da conferência perderiam o sentido */
const oaeDe = v => {
  const o = v && ulDe(v) === Estado.ul ? Estado.oaes.get(v.oae) : undefined;
  if (!o) return undefined;
  // ate: das fotos anteriores, só as de antes desta vistoria; roteiro_base: o roteiro com que ela começou, se o pacote mudou no meio
  return { ...o, ate: v.data, anterior: v.anterior_base || (o.anterior?.data >= v.data ? null : o.anterior), roteiro: v.roteiro_base || o.roteiro };
};
/* o "indice" da avaliação e da foto é a posição na lista de elementos com que a vistoria foi feita (elementos_base). O pacote
 * novo pode trazer elemento a mais ou a menos, e a posição passaria a ser de outro: tudo segue o código e o tramo (23/12/2026).
 * Igual ao comum.py do computador: código repetido no tramo casa pela ordem; o que só mudou de número (T1 → T4), pela posição */
function deParaElementos(antes, depois) {
  const conta = l => l.reduce((m, c) => (c && m.set(c, (m.get(c) || 0) + 1), m), new Map()), qa = conta(antes), qd = conta(depois);
  const pos = new Map(), vez = new Map(), res = new Array(antes.length).fill(null), tipo = c => c.replace(/\d+(?=\|)/, "");
  depois.forEach((c, i) => pos.set(c, [...(pos.get(c) || []), i]));
  for (let k = 0; k < antes.length; k++) {
    const c = antes[k];
    if (c && qa.get(c) === qd.get(c)) { const n = vez.get(c) || 0; res[k] = pos.get(c)[n]; vez.set(c, n + 1); }
  }
  const usado = new Set(res.filter(i => i != null)), livre = i => i >= 0 && i < depois.length && !usado.has(i);
  let desl = 0;
  for (let k = 0; k < antes.length; k++) {
    const c = antes[k];
    if (res[k] != null) { desl = res[k] - k; continue; }
    if (!c) continue;
    let i = [k + desl, ...(pos.get(c) || [])].find(i => livre(i) && depois[i] === c);
    if (i == null && livre(k + desl) && tipo(depois[k + desl]) === tipo(c)) i = k + desl;
    if (i != null) { res[k] = i; desl = i - k; usado.add(i); }
  }
  return res;
}
function realinhar(v, els) {   // só o que muda na vistoria para a lista de elementos de hoje, ou null
  const depois = els.map(chaveEl), regs = [...(v.avaliacao || []), ...(v.fotos || []).filter(f => f.elemento)].filter(r => r.indice != null);
  const antes = v.elementos_base || regs.reduce((l, r) => { l[r.indice] ??= chaveEl(r); return l; }, []);
  if (v.elementos_base && antes.length === depois.length && antes.every((c, i) => c === depois[i])) return null;
  const muda = { elementos_base: depois };
  if (Array.from(antes).some((c, i) => c && c !== depois[i])) {
    const para = deParaElementos(Array.from(antes, c => c || null), depois), novo = r => r.indice == null ? r : { ...r, indice: para[r.indice] ?? null };
    muda.avaliacao = (v.avaliacao || []).map(novo); muda.fotos = (v.fotos || []).map(novo);
  }
  const b = v.anterior_base?.elementos;
  if (b && (b.length !== depois.length || b.some((e, i) => chaveEl(e) !== depois[i]))) {
    const para = deParaElementos(b.map(chaveEl), depois), l = els.map(e => ({ tramo: e.tramo, elemento: e.elemento, nota: null }));
    b.forEach((e, k) => { if (para[k] != null) l[para[k]] = { ...e, tramo: els[para[k]].tramo, elemento: els[para[k]].elemento }; });
    muda.anterior_base = { ...v.anterior_base, elementos: l };
  }
  return muda;
}

function validarPacote(p) {
  if (!p || !/^pacote-oaes-[a-z0-9]+$/.test(p.tipo || "") || !Array.isArray(p.oaes) || !p.oaes.length)
    throw new Error("Arquivo não é um pacote de OAEs válido (gerado pelo exportar_app.py).");
  return p;
}

async function instalarPacote(p) {
  validarPacote(p);
  const nova = unidadeDe(p);
  if (Estado.pacote && Estado.ul !== nova) {
    const vs = (await BD.todos("vistorias")).filter(v => ulDe(v) === Estado.ul);
    const pend = vs.filter(naoExportada).length;
    if (!confirm(`O celular está com o pacote da ${nomeUnidade(Estado.ul)}. Carregar o da ${nomeUnidade(nova)} troca a lista de OAEs.\n\n`
      + `As ${vs.length} vistoria(s) da ${nomeUnidade(Estado.ul)} continuam guardadas e voltam a abrir quando você carregar de novo o pacote dela.`
      + (pend ? `\n\nAtenção: ${pend} delas ainda não foram exportadas.` : "") + "\n\nTrocar de UL?"))
      throw new Error("Pacote não carregado.");
  }
  // a vistoria começada com o pacote que sai fica com a "anterior" dele (as da 0.8.3 ainda não a guardavam)
  // (e com o roteiro dele, se as fotos do novo forem outras: a numeração das já tiradas continua a mesma)
  for (const v of await BD.todos("vistorias")) {
    const o = oaeDe(v), o2 = o && nova === Estado.ul ? p.oaes.find(x => x.id === v.oae) : null, guarda = {};
    if (!o) continue;
    if (!v.anterior_base && o.anterior) guarda.anterior_base = o.anterior;
    if (!v.roteiro_base && o2 && JSON.stringify(o2.roteiro) !== JSON.stringify(o.roteiro)) guarda.roteiro_base = o.roteiro;
    if (Object.keys(guarda).length) await BD.atualizar("vistorias", v.id, vv => ({ ...vv, ...guarda }));
  }
  await BD.gravar("chaves", p, "pacote");
  await carregarPacote();
  baixarCartilha().catch(e => console.warn("cartilha:", e));   // pacote com a Cartilha: as páginas dela, para o 📖
  avisar(`${nomeUnidade(nova)}: ${p.oaes.length} OAEs carregadas (pacote de ${dataHoraBR(p.gerado_em)}).`);
}

/* ---------- navegação ---------- */
let desligarGPS = null;
function cabecalho(titulo, subtitulo, voltar) {
  $("#titulo").textContent = titulo;
  $("#subtitulo").textContent = subtitulo || "";
  const b = $("#voltar");
  b.hidden = !voltar;
  b.onclick = voltar ? () => { location.hash = voltar; } : null;
}

async function rotear() {
  if (desligarGPS) { desligarGPS(); desligarGPS = null; }
  GPS.pararDepois();   // a tela nova chama GPS.iniciar() se precisar
  Bussola.parar();
  Urls.soltar();
  window.scrollTo(0, 0);
  const partes = location.hash.replace(/^#\/?/, "").split("/");
  const [rota, arg] = partes;
  try {
    if (!Estado.pacote && rota !== "dados") return telaDados(true);
    if (rota === "nova") return arg ? formNova(decodeURIComponent(arg)) : telaNova();
    if (rota === "campanha") return telaCampanha();
    if (rota === "vistoria" && arg) return telaVistoria(decodeURIComponent(arg));
    if (rota === "roteiro" && arg) return telaRoteiro(decodeURIComponent(arg));
    if (rota === "foto" && arg) return telaFoto(decodeURIComponent(arg), Number(partes[2]));
    if (rota === "danos" && arg) return telaDanos(decodeURIComponent(arg));
    // #/dano/<vistoria>/<nº do dano ou "novo">[/<foto do roteiro em que foi visto>]
    // (com /-/<i>: foto de dano nova já com o elemento i, aberta pela avaliação do elemento; /-/<i>/<dano>: com o dano já
    // marcado, pelo tipo dele nesta vistoria ou "ant:<j>", o dano j da vistoria anterior)
    if (rota === "dano" && arg) return telaDano(decodeURIComponent(arg), partes[2], partes[3] && partes[3] !== "-" ? Number(partes[3]) : null,
      false, partes[4] != null ? Number(partes[4]) : null, partes[5] ? decodeURIComponent(partes[5]) : null);
    if (rota === "avaliacao" && arg) return telaAvaliacao(decodeURIComponent(arg));
    if (rota === "anotacoes" && arg) return telaAnotacoes(decodeURIComponent(arg));
    if (rota === "exportar" && arg) return telaExportar(decodeURIComponent(arg));
    if (rota === "exportar-varias") return telaExportarVarias();
    if (rota === "elemento" && arg) return telaElemento(decodeURIComponent(arg), Number(partes[2]));
    // #/extra/<vistoria>/novo[/<foto do roteiro>]: foto extra (vista complementar, sem dano)
    if (rota === "extra" && arg) return telaDano(decodeURIComponent(arg), "novo", partes[3] ? Number(partes[3]) : null, true);
    if (rota === "dados") return telaDados(false);
    return telaInicio();
  } catch (e) {
    console.error(e);
    $("#tela").innerHTML = `<div class="cartao"><h3>Erro</h3><p>${esc(e.message)}</p></div>`;
  }
}

/* ---------- tela: dados das OAEs ---------- */
function telaDados(primeiroUso) {
  cabecalho("Dados das OAEs", "Pacote do cadastro", primeiroUso ? null : "#/");
  const p = Estado.pacote;
  $("#tela").innerHTML = `
    ${primeiroUso ? `<div class="cartao"><h3>Primeiro uso</h3>
      <p>Carregue o pacote das OAEs da sua UL (ex.: <b>oaes_ulpalmas.json</b>, <b>oaes_ulgurupi.json</b>), gerado no computador
      pelo <code>exportar_app.py</code>. Depois disso o app funciona sem internet.</p></div>` : ""}
    ${p ? `<div class="cartao"><h3>Pacote atual</h3>
      <p><b>${esc(nomeUnidade(Estado.ul))}</b> · ${p.oaes.length} OAEs · gerado em ${esc(dataHoraBR(p.gerado_em))}</p>
      <p class="suave">Carregar um pacote novo substitui os dados das OAEs. As vistorias já feitas não são apagadas;
      as de outra UL ficam guardadas e abrem quando o pacote dela for carregado.</p></div>` : ""}
    ${cartilha() ? `<div class="cartao"><h3>Cartilha de Bolso</h3>
      <p class="suave">${esc(textoCriterios())}</p>
      <p class="suave" id="cartilha-status">Páginas: conferindo no aparelho…</p></div>` : ""}
    ${p ? `<div class="cartao"><h3>Fotos dos danos da vistoria anterior (opcional)</h3>
      <p class="suave">Com o arquivo <b>fotos_anteriores_….zip</b> da sua UL (feito no computador), a foto de cada dano da vistoria
        anterior aparece na avaliação do elemento, também sem internet. Só há fotos das OAEs já vistoriadas com o aplicativo.</p>
      <p id="ant-status" class="suave">Conferindo…</p>
      <div class="botoes"><label class="botao secundario">Carregar as fotos dos danos
        <input id="arq-ant" type="file" accept=".zip,application/zip" hidden></label>
        <button id="ant-apagar" class="botao perigo" hidden>Tirar essas fotos do celular</button></div></div>
    <div class="cartao"><h3>Espaço no celular</h3><p id="espaco" class="suave">Conferindo…</p></div>` : ""}
    <div class="botoes">
      <label class="botao">Escolher arquivo do pacote
        <input id="arquivo" type="file" accept=".json,application/json" hidden></label>
      ${/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? `<button id="servidor" class="botao secundario">Carregar do servidor</button>` : ""}
    </div>
    ${primeiroUso ? `<p class="suave">Para levar o arquivo ao celular: WhatsApp, Google Drive ou cabo USB. No celular ele costuma ficar na pasta Downloads.</p>` : ""}`;
  // páginas da Cartilha no aparelho: quantas já estão e, depois de baixar as que faltam, de novo
  const st = $("#cartilha-status");
  if (st) (async () => {
    if ("caches" in window) st.textContent = textoCartilha(PAGINAS_CARTILHA.length - (await faltamCartilha(await caches.open(CACHE_CARTILHA))).length);
    const n = await baixarCartilha();
    if (document.body.contains(st)) st.textContent = textoCartilha(n);
  })().catch(e => console.warn("cartilha:", e));
  if (p) {
    const statusAnteriores = async () => {
      const z = await FotosAnteriores.abrir(), st = $("#ant-status");
      if (!st) return;
      const fs = z ? Object.entries(z.indice.oaes).filter(([id]) => Estado.oaes.has(id)) : [];
      st.innerHTML = !z ? "Nenhuma foto carregada." : fs.length
        ? `<b>${fs.reduce((s, [, l]) => s + l.length, 0)} fotos de ${fs.length} OAEs</b> neste celular (${mb(z.blob.size)}, arquivo de ${esc(dataHoraBR(z.indice.gerado_em))}).`
        : `<span style="color:var(--alerta)">As fotos carregadas são de outra UL.</span>`;
      $("#ant-apagar").hidden = !z;
    };
    const espaco = async () => {
      const e = await navigator.storage?.estimate?.().catch(() => null), el = $("#espaco");
      if (el) el.textContent = e?.quota ? `O app usa ${mb(e.usage)}; ainda cabem cerca de ${num((e.quota - e.usage) / 1073741824, 1)} GB. `
        + "Uma vistoria com 70 fotos ocupa por volta de 300 MB." : "O celular não informa o espaço livre.";
    };
    $("#arq-ant").onchange = async ev => {
      const f = ev.target.files[0];
      if (!f) return;
      try {
        const itens = await indiceZip(f), ind = itens.get("indice.json");
        if (!ind || !JSON.parse(await (await itemZip(f, ind)).text()).oaes) throw new Error("este .zip não é o das fotos dos danos da vistoria anterior.");
        await BD.gravar("chaves", { blob: new Blob([await f.arrayBuffer()], { type: "application/zip" }), nome: f.name }, "fotos_anteriores");
        FotosAnteriores.esquecer();
        avisar("Fotos dos danos da vistoria anterior carregadas.");
        statusAnteriores(); espaco();
      } catch (e) { console.error(e); avisar("Não foi possível carregar: " + e.message, 6000); }
    };
    $("#ant-apagar").onclick = async () => {
      if (!confirm("Tirar do celular as fotos da vistoria anterior? As vistorias feitas não mudam, e o arquivo pode ser carregado de novo.")) return;
      await BD.apagar("chaves", "fotos_anteriores");
      FotosAnteriores.esquecer();
      statusAnteriores(); espaco();
    };
    statusAnteriores(); espaco();
  }
  $("#arquivo").onchange = async ev => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      await instalarPacote(JSON.parse(await f.text()));
      location.hash = "#/";
      rotear();
    } catch (e) { avisar(e.message, 6000); }
  };
  if ($("#servidor")) $("#servidor").onclick = async () => {
    try {
      const r = await fetch("dados/oaes_ulpalmas.json", { cache: "no-store" });
      if (!r.ok) throw new Error("Pacote não encontrado no servidor.");
      await instalarPacote(await r.json());
      location.hash = "#/";
      rotear();
    } catch (e) { avisar(e.message, 6000); }
  };
}

/* ---------- tela: início ---------- */
/* alterações feitas depois da última exportação (item 7, 05/10/2026): até exportar, a vistoria só existe neste celular */
const naoExportada = v => !!(v.fotos?.length || v.avaliacao?.length || v.anotacoes)
  && (!v.exportada_em || (v.atualizado_em || "") > v.exportada_em);

/* ---------- histórico, situação e campanha (0.9.0) ----------
 * O pacote traz de cada OAE as inspeções já feitas (da mais nova à mais antiga), a situação do tráfego e a campanha em
 * curso (nome e início). O que foi feito neste celular conta na hora, antes mesmo de o pacote novo chegar. */
const textoInspecao = x => [dataBR(x.data), x.tipo, x.nota != null ? `nota ${x.nota}` : ""].filter(Boolean).join(" · ");
const ultimaDe = o => o.historico?.ultima || (o.anterior ? { data: o.anterior.data, tipo: o.anterior.tipo } : null);
const seloSituacao = o => {
  const s = o.historico?.situacao;
  return s && s.nivel !== "normal" ? `<span class="selo ${/interditada|fora_de_uso/.test(s.nivel) ? "erro" : "alerta"}">${esc(s.situacao)}</span>` : "";
};
const TIPO_CAMPANHA = /^(rotineira|cadastral)/i;   // a extraordinária não conta para a campanha (mesma regra do historico.py)
/* a OAE na campanha: {s: "falta" | "andamento" | "concluida", feita: inspeção do histórico, v: vistoria deste celular} */
function situacaoCampanha(o, vs) {
  const c = Estado.pacote.campanha;
  if (!c) return null;
  const dentro = (data, tipo) => data >= c.inicio && (!c.fim || data <= c.fim) && TIPO_CAMPANHA.test(tipo);
  const feita = (o.historico?.inspecoes || []).find(x => dentro(x.data, x.tipo));
  const v = vs.filter(x => x.oae === o.id && dentro(x.data, x.tipo_inspecao)).sort((a, b) => b.data.localeCompare(a.data))[0];
  return { s: feita || (v?.exportada_em && !naoExportada(v)) ? "concluida" : v ? "andamento" : "falta", feita, v };
}
/* exportada pela 0.9.0 em diante e ainda não marcada como enviada ao computador */
const aguardaEnvio = v => !!v.exportacao?.app && !v.enviada_em && !naoExportada(v);
const marcarEnviada = vid => BD.atualizar("vistorias", vid, v => ({ ...v, enviada_em: new Date().toISOString() }));
const barra = frac => `<div class="barra-prog"><div style="width:${Math.round(frac * 100)}%"></div></div>`;

async function telaInicio() {
  cabecalho("Vistoria OAE", Estado.ul === "ulpalmas" ? "UL Palmas · Consórcio Houer-Consane" : nomeUnidade(Estado.ul), null);
  const todas = (await BD.todos("vistorias")).sort((a, b) => (b.atualizado_em || "").localeCompare(a.atualizado_em || ""));
  const pendentes = todas.filter(naoExportada);   // de todas as ULs: até exportar, só existem neste celular
  const vs = todas.filter(v => ulDe(v) === Estado.ul);
  const enviar = vs.filter(v => oaeDe(v) && aguardaEnvio(v));
  // vistorias de outra UL: guardadas, só abrem com o pacote dela
  const outras = todas.filter(v => ulDe(v) !== Estado.ul).map(v => `<div class="lista-item" style="opacity:.75">
      <div class="linha"><span class="nome">${esc(v.oae)}</span><span class="selo">${esc(nomeUnidade(ulDe(v)))}</span></div>
      <div class="detalhe">${dataBR(v.data)} · ${v.fotos.length} foto(s) · ${esc(v.tipo_inspecao)}</div>
      ${naoExportada(v) ? `<div class="detalhe" style="color:var(--alerta);font-weight:600">⚠ ${v.exportada_em ? "alterações depois da última exportação" : "ainda não exportada"}</div>` : ""}
    </div>`).join("");
  const itens = vs.map(v => {
    const o = oaeDe(v);
    return `<button class="lista-item" data-id="${esc(v.id)}">
      <div class="linha"><span class="nome">${esc(o ? `${o.item}. ${o.nome}` : v.oae)}</span>
        <span class="selo">${esc(v.tipo_inspecao)}</span></div>
      <div class="detalhe">${dataBR(v.data)} · ${v.fotos.length} foto(s) · ${v.avaliacao.filter(a => a.nota != null).length} elemento(s) avaliado(s)${v.enviada_em && !naoExportada(v) ? " · enviada" : ""}</div>
      ${naoExportada(v) ? `<div class="detalhe" style="color:var(--alerta);font-weight:600">⚠ ${v.exportada_em ? "alterações depois da última exportação" : "ainda não exportada"}</div>` : ""}
    </button>`;
  }).join("");
  const camp = Estado.pacote.campanha, sit = [...Estado.oaes.values()].map(o => situacaoCampanha(o, vs)?.s);
  const nc = sit.filter(s => s === "concluida").length, na = sit.filter(s => s === "andamento").length;
  $("#tela").innerHTML = `
    ${pendentes.length ? `<div class="cartao" style="border-color:var(--alerta)"><p><b>${pendentes.length} vistoria(s) com alterações não exportadas.</b>
      Até exportar, elas só existem neste celular: exporte ao fim de cada OAE (o arquivo também serve de cópia de segurança).</p></div>` : ""}
    ${enviar.length ? `<div class="cartao" style="border-color:var(--azul)"><p><b>${enviar.length} vistoria(s) para enviar ao computador</b> quando houver internet:</p>
      ${enviar.map(v => `<div class="linha doc"><a href="#/exportar/${enc(v.id)}">${esc(`${oaeDe(v).item}. ${oaeDe(v).nome}`)} · ${dataBR(v.data)}</a>
        <button class="ver-mini" data-enviada="${esc(v.id)}">Já enviei</button></div>`).join("")}</div>` : ""}
    <div class="botoes"><a class="botao" href="#/nova">Nova vistoria</a>${vs.length > 1
      ? `<a class="botao secundario" href="#/exportar-varias">Exportar várias</a>` : ""}</div>
    <h2>${camp ? "Campanha" : "OAEs"}</h2>
    <a class="lista-item" href="#/campanha"><span class="nome">${camp ? esc(camp.nome) : "Últimas inspeções e situação"} ›</span>
      <span class="detalhe" style="display:block">${camp ? `${nc} de ${sit.length} OAEs inspecionadas${na ? ` · ${na} em andamento` : ""} · faltam ${sit.length - nc - na}`
        : `Data, tipo e nota da última inspeção das ${sit.length} OAEs`}</span>${camp ? barra(sit.length ? nc / sit.length : 0) : ""}</a>
    <h2>Vistorias neste celular</h2>
    ${itens || `<div class="vazio">Nenhuma vistoria ainda.</div>`}
    ${outras ? `<h2>De outra UL (carregue o pacote dela para abrir)</h2>${outras}` : ""}
    <h2>Dados</h2>
    <a class="lista-item" href="#/dados"><span class="nome">Dados das OAEs</span>
      <div class="detalhe">${esc(nomeUnidade(Estado.ul))} · ${Estado.oaes.size} OAEs · pacote de ${esc(dataHoraBR(Estado.pacote.gerado_em))}</div></a>
    <p class="suave" style="text-align:center">Versão ${VERSAO_APP}</p>`;
  $("#tela").querySelectorAll("[data-id]").forEach(b => b.onclick = () => { location.hash = `#/vistoria/${encodeURIComponent(b.dataset.id)}`; });
  $("#tela").querySelectorAll("[data-enviada]").forEach(b => b.onclick = async () => { await marcarEnviada(b.dataset.enviada); rotear(); });
}

/* ---------- tela: painel da campanha (0.9.0) ----------
 * Todas as OAEs da UL: o que falta inspecionar, o que está em andamento neste celular e o que já foi feito, com a última
 * inspeção, a nota, a situação do tráfego e os documentos gerados. Sem campanha no pacote, só a relação. */
let filtroCampanha = null;
async function telaCampanha() {
  const camp = Estado.pacote.campanha, vs = (await BD.todos("vistorias")).filter(v => ulDe(v) === Estado.ul);
  cabecalho(camp ? "Painel da campanha" : "Últimas inspeções", camp ? `${camp.nome} · ${nomeUnidade(Estado.ul)}` : nomeUnidade(Estado.ul), "#/");
  const linhas = [...Estado.oaes.values()].sort((x, y) => x.item - y.item).map(o => ({ o, c: situacaoCampanha(o, vs) }));
  const n = s => linhas.filter(x => x.c?.s === s).length;
  const ABAS = { falta: "Faltam", andamento: "Em andamento", concluida: "Concluídas", todas: "Todas" };
  const cor = { falta: "", andamento: "alerta", concluida: "ok" }, nomeS = { falta: "a inspecionar", andamento: "em andamento", concluida: "concluída" };
  if (!ABAS[filtroCampanha]) filtroCampanha = camp ? (n("falta") ? "falta" : "todas") : "todas";
  const docs = v => [v.documentos ? "ficha e relatório gerados" : "", v.enviada_em && !naoExportada(v) ? "enviada ao computador"
    : v.exportada_em && !naoExportada(v) ? "exportada" : "falta exportar"].filter(Boolean).join(" · ");
  const desenhar = () => {
    const mostra = linhas.filter(({ c }) => !camp || filtroCampanha === "todas" || c.s === filtroCampanha);
    $("#tela").innerHTML = `
      ${camp ? `<div class="cartao"><div class="linha"><strong>${n("concluida")} de ${linhas.length} OAEs inspecionadas</strong>
        <span class="suave">desde ${dataBR(camp.inicio)}</span></div>${barra(linhas.length ? n("concluida") / linhas.length : 0)}</div>
      <div class="respostas">${Object.entries(ABAS).map(([k, t]) => `<button data-aba="${k}" class="${k === filtroCampanha ? "marcada" : ""}">${t} (${k === "todas" ? linhas.length : n(k)})</button>`).join("")}</div>` : ""}
      <div style="margin-top:12px">${mostra.map(({ o, c }) => {
        const u = ultimaDe(o);
        return `<a class="lista-item" href="${c?.v && c.s === "andamento" ? `#/vistoria/${enc(c.v.id)}` : `#/nova/${enc(o.id)}`}">
          <div class="linha"><span class="nome">${o.item}. ${esc(o.nome)}</span>${c ? `<span class="selo ${cor[c.s]}">${nomeS[c.s]}</span>` : ""}</div>
          <div class="detalhe">${esc(o.rodovia)} km ${num(o.km)} ${seloSituacao(o)}</div>
          <div class="detalhe">${u ? `Última: ${esc(textoInspecao(u))}` : "Sem inspeção registrada"}</div>
          ${c?.v ? `<div class="detalhe"><b>Neste celular:</b> ${dataBR(c.v.data)} · ${c.v.fotos.length} foto(s) · ${docs(c.v)}</div>` : ""}</a>`;
      }).join("") || `<div class="vazio">Nenhuma OAE aqui.</div>`}</div>
      ${camp ? `<p class="suave">Contam as inspeções rotineiras e cadastrais. O que foi feito em outro celular aparece quando o pacote de dados novo for carregado.</p>` : ""}`;
    $("#tela").querySelectorAll("[data-aba]").forEach(b => { b.onclick = () => { filtroCampanha = b.dataset.aba; desenhar(); }; });
  };
  desenhar();
}

/* ---------- tela: nova vistoria ---------- */
function telaNova() {
  cabecalho("Nova vistoria", "Escolha a OAE", "#/");
  GPS.iniciar();
  $("#tela").innerHTML = `
    <div id="gps"></div>
    <input id="busca" type="search" placeholder="Buscar por nome, item, rodovia ou km" autocomplete="off">
    <div id="lista"></div>`;
  let filtro = "", toque = 0, vs = [], ultimo = "";
  const linha = ({ o, d }, perto) => {
    const u = ultimaDe(o), c = situacaoCampanha(o, vs);
    return `<button class="lista-item" data-oae="${esc(o.id)}" ${perto ? `style="border:2px solid var(--ok)"` : ""}>
        <div class="linha"><span class="nome">${o.item}. ${esc(o.nome)}</span>
          ${d != null ? `<span class="selo ${perto ? "ok" : ""}">${textoDist(d)}</span>` : ""}</div>
        <div class="detalhe">${esc(o.rodovia)} km ${num(o.km)} · ${esc(o.cidade || "")} · ${num(o.comprimento_m, 1)} m</div>
        <div class="detalhe">${u ? `Última: ${esc(textoInspecao(u))}` : "Sem inspeção registrada"} ${seloSituacao(o)}${
          c && c.s !== "falta" ? ` <span class="selo ${c.s === "concluida" ? "ok" : "alerta"}">${c.s === "concluida" ? "feita na campanha" : "em andamento"}</span>` : ""}</div>
      </button>`;
  };
  const desenhar = () => {
    $("#gps").innerHTML = GPS.html();
    if (Date.now() - toque < 800) return;   // dedo na lista: não troca as linhas de lugar no meio do toque
    const pos = GPS.pos;
    let oaes = [...Estado.oaes.values()].map(o => ({ o, d: pos && o.lat ? distanciaM(pos.lat, pos.lon, o.lat, o.lon) : null }));
    if (filtro) {
      const f = filtro.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
      oaes = oaes.filter(({ o }) => `${o.item} ${o.nome} ${o.rodovia} ${o.km} ${num(o.km)} ${o.cidade}`
        .toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").includes(f));
    }
    oaes.sort((a, b) => a.d != null && b.d != null ? a.d - b.d : a.o.item - b.o.item);
    // a OAE em que você está, pelo GPS (pontes gêmeas, LD e LE, aparecem juntas)
    const perto = filtro ? [] : oaes.filter(x => x.d != null && x.d < 500), resto = oaes.slice(perto.length);
    const html = `${perto.length ? `<h2>Você está aqui</h2>${perto.map(x => linha(x, true)).join("")}` : ""}
      <h2>${perto.length ? "As outras OAEs" : pos ? "OAEs — mais próximas primeiro" : "OAEs — pela ordem do contrato"}</h2>
      ${resto.map(x => linha(x, false)).join("") || `<div class="vazio">Nenhuma OAE encontrada.</div>`}`;
    if (html !== ultimo) $("#lista").innerHTML = ultimo = html;
  };
  $("#lista").onpointerdown = () => { toque = Date.now(); };
  $("#lista").onclick = ev => {
    const b = ev.target.closest("[data-oae]");
    if (b) location.hash = `#/nova/${enc(b.dataset.oae)}`;
  };
  $("#busca").oninput = ev => { filtro = ev.target.value.trim(); toque = 0; desenhar(); };
  desligarGPS = GPS.ouvir(desenhar);
  desenhar();
  BD.todos("vistorias").then(x => { vs = x; if ($("#lista")) desenhar(); });
}

async function formNova(oaeId) {
  const o = Estado.oaes.get(oaeId);
  if (!o) { location.hash = "#/nova"; return; }
  cabecalho("Nova vistoria", `${o.item}. ${o.nome}`, "#/nova");
  const [vs, equipe] = await Promise.all([BD.todos("vistorias"), BD.ler("chaves", "equipe")]);
  const minhas = vs.filter(v => v.oae === o.id).sort((a, b) => b.data.localeCompare(a.data));
  const d = GPS.pos && o.lat ? distanciaM(GPS.pos.lat, GPS.pos.lon, o.lat, o.lon) : null;
  $("#tela").innerHTML = `
    ${cartaoOAE(o, d)}
    ${minhas.length ? `<div class="cartao" style="border-color:var(--alerta)"><p><b>Esta OAE já tem vistoria neste celular.</b> Para continuar, toque nela:</p>
      ${minhas.map(v => `<p><a href="#/vistoria/${enc(v.id)}">${dataBR(v.data)} · ${esc(v.tipo_inspecao)} · ${v.fotos.length} foto(s)</a></p>`).join("")}</div>` : ""}
    <label class="campo"><span>Data da vistoria</span><input id="data" type="date" value="${hoje()}"></label>
    <div class="campo"><span>Tipo de inspeção</span>
      <div class="opcoes tres">
        ${["Rotineira", "Cadastral", "Extraordinária"].map((t, k) => `<label><input type="radio" name="tipo" value="${t}" ${k ? "" : "checked"}><span>${t}</span></label>`).join("")}
      </div>
      <p class="suave">Rotineira e Extraordinária: ficha só com o Anexo B. Cadastral: Anexos A e B.</p>
    </div>
    <label id="cx-motivo" class="campo" hidden><span>Motivo (opcional)</span><input id="motivo" type="text" placeholder="Ex.: acidente, cheia, pedido do DNIT"></label>
    <label class="campo"><span>Equipe (opcional)</span><input id="equipe" type="text" value="${esc(equipe || "")}" placeholder="Nomes de quem está na vistoria"></label>
    <div class="botoes"><button id="iniciar" class="botao">Iniciar vistoria</button></div>`;
  const tipo = () => $("input[name=tipo]:checked").value;
  document.querySelectorAll("input[name=tipo]").forEach(r => { r.onchange = () => { $("#cx-motivo").hidden = tipo() !== "Extraordinária"; }; });
  $("#iniciar").onclick = async () => {
    const data = $("#data").value;
    if (!data) return avisar("Informe a data da vistoria.");
    $("#iniciar").disabled = true;   // dois toques seguidos abriam duas vistorias
    const existentes = new Set((await BD.todos("vistorias")).map(v => v.id));
    let id = `${o.id}_${data}`, n = 2;
    while (existentes.has(id)) id = `${o.id}_${data}_${n++}`;
    const agora = new Date().toISOString(), motivo = tipo() === "Extraordinária" ? $("#motivo").value.trim() : "";
    const v = {
      id, ul: Estado.ul, oae: o.id, data, tipo_inspecao: tipo(), ...(motivo ? { motivo } : {}),
      equipe: $("#equipe").value.trim(), pasta_fotos: null,
      fotos: [], avaliacao: [], aspectos_especiais: "", deficiencias_funcionais: [],
      observacao_anexo_b: "", observacoes: "", laudo: "", ...(o.anterior ? { anterior_base: o.anterior } : {}), elementos_base: o.elementos.map(chaveEl),
      origem: `app de campo v${VERSAO_APP}`, criado_em: agora, atualizado_em: agora,
    };
    try {
      await BD.gravar("vistorias", v);
      await BD.gravar("chaves", v.equipe, "equipe");   // a próxima vistoria já vem com a mesma equipe
    } catch (e) { $("#iniciar").disabled = false; return avisar("Não foi possível abrir a vistoria: " + e.message, 6000); }
    if (navigator.storage?.persist) navigator.storage.persist();   // evita que o sistema apague os dados
    location.replace(`#/vistoria/${enc(id)}`);   // o "voltar" do celular não traz de novo este formulário
  };
}

function cartaoOAE(o, dist) {
  const tramos = o.tramos.map(t => num(t.extensao_m, 2)).join(" · ");
  const u = ultimaDe(o), hist = o.historico?.inspecoes || [], sit = seloSituacao(o);
  return `<div class="cartao">
    <h3>${o.item}. ${esc(o.nome)}</h3>
    <p class="suave">${esc(o.rodovia)} km ${num(o.km)} · ${esc(o.cidade || "")}${o.codigo_sge ? ` · SGE ${esc(o.codigo_sge)}` : ""}</p>
    ${sit ? `<p style="margin-top:6px">${sit} <span class="suave">${esc(o.historico.situacao.texto || "")}</span></p>` : ""}
    <div class="dados-oae">
      <div><b>Comprimento</b>${num(o.comprimento_m, 2)} m</div>
      <div><b>Largura</b>${num(o.largura_m, 2)} m</div>
      <div><b>Tramos</b>${o.tramos.length}${o.extensao_estimada ? " (extensões estimadas)" : ""}</div>
      <div><b>Elementos</b>${o.elementos.length}</div>
      <div style="grid-column:1/-1"><b>Extensões (m)</b>${tramos}</div>
      ${u ? `<div style="grid-column:1/-1"><b>Última inspeção</b>${esc(textoInspecao(u))}</div>` : ""}
      ${u && hist[0]?.data > u.data ? `<div style="grid-column:1/-1"><b>Visita mais recente</b>${esc(textoInspecao(hist[0]))}</div>` : ""}
      ${dist != null ? `<div style="grid-column:1/-1"><b>Distância até a OAE</b>${textoDist(dist)}</div>` : ""}
    </div>
    ${hist.length > 1 ? `<details><summary>Histórico (${hist.length} inspeções)</summary><ul class="faltas">${hist.map(x =>
      `<li>${esc(textoInspecao(x))}${x.motivo ? `<br><span class="suave">${esc(x.motivo)}</span>` : ""}</li>`).join("")}</ul></details>` : ""}</div>`;
}

/* ---------- tela: vistoria (etapas) ---------- */
async function telaVistoria(id) {
  const v = await BD.ler("vistorias", id);
  if (!v) { avisar("Vistoria não encontrada."); location.hash = "#/"; return; }
  const o = oaeDe(v);
  if (!o) { $("#tela").innerHTML = `<div class="cartao"><p>${ulDe(v) !== Estado.ul
    ? `Esta vistoria é da ${esc(nomeUnidade(ulDe(v)))}: carregue o pacote dessa UL para abri-la.`
    : `A OAE ${esc(v.oae)} não está no pacote de dados atual.`}</p></div>`; return; }
  if (o.anterior && !v.anterior_base)   // vistoria aberta na 0.8.3 (não conta como alteração)
    BD.atualizar("vistorias", id, vv => ({ ...vv, anterior_base: o.anterior })).catch(e => console.warn("vistoria anterior:", e));
  cabecalho(`${o.item}. ${o.nome}`, `${v.tipo_inspecao} · ${dataBR(v.data)}`, "#/");
  GPS.iniciar();
  const st = v.roteiro_status || {};
  const feitas = o.roteiro.filter(r => st[r.n]).length;
  const nExtras = v.fotos.filter(f => f.dano && ehExtra(f)).length, nDanos = v.fotos.filter(f => f.dano).length - nExtras;
  // avaliado = completo (nota e campos obrigatórios dos danos); os que têm nota mas falta dado aparecem à parte
  const nAvaliados = o.elementos.filter((e, i) => elementoCompleto(v, o, i)).length;
  const nFaltaDado = o.elementos.filter((e, i) => avaliacaoDe(v, o, i)?.nota != null && !elementoCompleto(v, o, i)).length;
  const an = v.anotacoes || {};
  const temAnotacoes = !!(an.aspectos?.length || an.deficiencias?.length || an.aspectos_texto || an.deficiencias_texto || an.observacoes);
  const nSem = semResposta(v, o).length, tudoAvaliado = nAvaliados === o.elementos.length && !nSem;
  Estado.avaliacaoEm = null;   // aberta daqui, a lista da avaliação começa do alto
  // [título, texto, parte futura, link, selo, selo ok?]
  const etapas = [
    ["Roteiro de fotos", `${feitas} de ${o.roteiro.length} fotos padrão do protocolo`, null, `#/roteiro/${enc(v.id)}`,
      feitas === o.roteiro.length ? "concluído" : "abrir ›", feitas === o.roteiro.length],
    ["Fotos de dano e extras", `${nDanos} de dano · ${nExtras} extra(s)`, null, `#/danos/${enc(v.id)}`, "abrir ›", false],
    ["Avaliação dos elementos", `${nAvaliados} de ${o.elementos.length} elementos avaliados · nota e danos${nFaltaDado
      ? ` · <b style="color:var(--alerta)">${nFaltaDado} com dado faltando</b>` : ""}${nSem ? ` · ${nSem} dano(s) da anterior a conferir` : ""}`, null,
      `#/avaliacao/${enc(v.id)}`, tudoAvaliado ? "concluído" : "abrir ›", tudoAvaliado],
    ["Anotações de campo", "Aspectos especiais, deficiências e observações (os textos da ficha são redigidos depois)", null,
      `#/anotacoes/${enc(v.id)}`, temAnotacoes ? "anotado" : "abrir ›", temAnotacoes],
    ["Finalizar e exportar", naoExportada(v) ? (v.exportada_em ? "Há alterações depois da última exportação: exporte de novo (o arquivo é a cópia de segurança)"
      : "Gera a ficha e o relatório fotográfico e salva o arquivo. Até exportar, a vistoria só existe neste celular") : v.enviada_em
      ? `Enviada ao computador em ${horaLocal(v.enviada_em)}` : "Ficha, relatório fotográfico e arquivo .zip para o computador",
      null, `#/exportar/${enc(v.id)}`,
      naoExportada(v) ? "exportar ›" : v.exportada_em ? `exportada ${new Date(v.exportada_em).toLocaleDateString("pt-BR")}` : "abrir ›",
      !naoExportada(v) && !!v.exportada_em],
  ];
  // a tela se desenha uma vez; o GPS só atualiza a linha dele (até a 0.8.3 ela era refeita a cada posição, no meio do toque)
  $("#tela").innerHTML = `
      ${cartaoOAE(o)}
      <div id="gps"></div>
      <h2>Etapas da vistoria</h2>
      ${etapas.map(([t, s, parte, link, selo, ok], k) => link ? `
        <a class="cartao etapa lista-item" href="${link}"><span class="num">${k + 1}</span>
          <div class="texto"><strong>${t}</strong><div class="suave">${s}</div></div>
          <span class="selo ${ok ? "ok" : ""}">${selo}</span></a>` : `
        <div class="cartao etapa futura"><span class="num">${k + 1}</span>
          <div class="texto"><strong>${t}</strong><div class="suave">${s}</div></div>
          <span class="selo alerta">${parte}</span></div>`).join("")}
      <div class="botoes">
        <button id="excluir" class="botao perigo">Excluir vistoria</button>
      </div>`;
  $("#excluir").onclick = async () => {
    const aviso = v.exportada_em ? `Excluir esta vistoria do celular, com todas as fotos? (exportada em ${horaLocal(v.exportada_em)}; o que foi feito depois disso se perde)`
      : "ATENÇÃO: esta vistoria AINDA NÃO FOI EXPORTADA. Excluir do celular, com todas as fotos? Isso não pode ser desfeito.";
    if (!confirm(aviso)) return;
    await BD.apagarFotosDe(v.id);
    await BD.apagar("chaves", chaveDocs(v.id));
    await BD.apagar("vistorias", v.id);
    avisar("Vistoria excluída.");
    location.hash = "#/";
  };
  const desenharGPS = () => {
    const d = GPS.pos && o.lat ? distanciaM(GPS.pos.lat, GPS.pos.lon, o.lat, o.lon) : null;
    $("#gps").innerHTML = `${GPS.html()}${d == null ? "" : d > 500
      ? `<div class="cartao" style="border-color:var(--alerta)"><p><b>Atenção:</b> você está a ${textoDist(d)} da coordenada cadastrada desta OAE. Confira se é a OAE certa.</p></div>`
      : `<p class="suave">Você está a ${textoDist(d)} da coordenada da OAE.</p>`}`;
  };
  desligarGPS = GPS.ouvir(desenharGPS);
  desenharGPS();
}

/* ---------- bússola: azimute para onde aponta a câmera traseira ---------- */
const Bussola = {
  azimute: null, confiavel: false, _evento: null, _fn: null,
  iniciar() {
    if (this._fn) return;
    const tratar = (e, absoluto) => {
      if (e.alpha == null) return;
      const r = Math.PI / 180, a = e.alpha * r, b = (e.beta || 0) * r, g = (e.gamma || 0) * r;
      // vetor da câmera traseira (-Z do aparelho) no referencial Leste-Norte-Cima
      const vx = -(Math.cos(a) * Math.sin(g) + Math.cos(g) * Math.sin(a) * Math.sin(b));
      const vy = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.cos(g) * Math.sin(b));
      if (Math.hypot(vx, vy) < 0.3) { this.confiavel = false; return; }   // celular deitado: câmera para baixo
      this.azimute = (Math.atan2(vx, vy) / r + 360) % 360;
      this.confiavel = absoluto;
    };
    const absoluto = "ondeviceorientationabsolute" in window;
    this._evento = absoluto ? "deviceorientationabsolute" : "deviceorientation";
    this._fn = absoluto ? e => tratar(e, true) : e => tratar(e, !!e.absolute);
    window.addEventListener(this._evento, this._fn);
  },
  // fora das telas de foto os sensores ficam desligados (menos bateria e menos calor)
  parar() {
    if (this._fn) { window.removeEventListener(this._evento, this._fn); this._fn = null; }
    this.azimute = null;
    this.confiavel = false;
  },
};
const rumo = az => az == null ? "" : `${Math.round(az)}° ${["N", "NE", "L", "SE", "S", "SO", "O", "NO"][Math.round(az / 45) % 8]}`;

/* coordenada no padrão dos relatórios: 9°48'33,030" S */
function dms(graus, eixo) {
  const h = eixo === "lat" ? (graus < 0 ? "S" : "N") : (graus < 0 ? "W" : "E");
  const g = Math.abs(graus), gi = Math.floor(g);
  let m = Math.floor((g - gi) * 60), s = (g - gi - m / 60) * 3600;
  if (Math.round(s * 1000) / 1000 >= 60) { m += 1; s = 0; }
  return `${gi}°${m}'${s.toFixed(3).padStart(6, "0").replace(".", ",")}" ${h}`;
}

/* Posição da foto. Em 08/10/2026 a F47 (R25, embaixo do tabuleiro) ficou a 474 m da ponte com precisão de 82 m e o
 * app aceitou. Agora (usuário, 15/10/2026):
 * - precisão até 5 m: usa na hora;
 * - pior: espera até 10 s por uma de até 5 m, guardando a melhor que aparecer;
 * - se a melhor ficar até 15 m, usa ela (é a posição da própria foto);
 * - acima de 15 m (ou sem sinal): usa a última posição de até 5 m dos últimos 2 min, marcada com `fonte`;
 *   sem ela, a melhor que houver (a precisão fica gravada). */
async function posicaoAgora() {
  const recente = p => p && Date.now() - p.t < 20000 ? p : null;
  let melhor = recente(GPS.pos);
  if (melhor && melhor.prec <= GPS_META_M) return melhor;
  if (!("geolocation" in navigator) || GPS.negado) return melhor;
  GPS.iniciar();
  // janela que segura a tela durante a espera (no máximo 10 s): a foto só é gravada no fim, e sair antes para a
  // próxima foto (câmera aberta) podia fazer o Android fechar a página e perder a gravação. "Gravar já" encerra.
  const j = document.createElement("div");
  j.className = "janela";
  j.innerHTML = `<div class="cartao" role="dialog" aria-modal="true"><h3>Aguardando o GPS</h3>
    <p id="gps-espera" style="font-weight:600"></p>
    <p class="suave">Fique nesta tela: a foto é gravada assim que a precisão chegar a ${GPS_META_M} m (no máximo ${GPS_ESPERA_MS / 1000} s).</p>
    <button class="botao secundario" id="gps-ja">Gravar já</button></div>`;
  document.body.appendChild(j);
  const t0 = Date.now();
  melhor = await new Promise(ok => {
    let m = melhor, sair = () => {}, feito = false;
    const mostrar = () => {
      const s = Math.max(0, Math.ceil((GPS_ESPERA_MS - (Date.now() - t0)) / 1000));
      j.querySelector("#gps-espera").textContent = `Precisão agora: ${m ? `±${Math.round(m.prec)} m` : "sem sinal"} · ${s} s`;
    };
    const relogio = setInterval(mostrar, 500);
    const terminar = () => {
      if (feito) return;
      feito = true;
      clearTimeout(fim); clearInterval(relogio); sair(); j.remove(); ok(m);
    };
    const fim = setTimeout(terminar, GPS_ESPERA_MS);
    j.querySelector("#gps-ja").onclick = terminar;
    sair = GPS.ouvir(g => {
      if (!g.pos) return;
      if (!m || g.pos.prec < m.prec) m = g.pos;
      if (m.prec <= GPS_META_M) terminar(); else mostrar();
    });
    mostrar();
  });
  if (melhor && melhor.prec <= GPS_LIMITE_M) return melhor;
  const boa = GPS.boa && Date.now() - GPS.boa.t < GPS_BOA_IDADE_MS ? GPS.boa : null;
  if (boa) return { ...boa, fonte: "ultima_boa", idade_s: Math.round((Date.now() - boa.t) / 1000), prec_atual: melhor ? melhor.prec : null };
  return melhor;
}

/* observação gravada na foto quando a posição não é a do momento da foto */
const obsGPS = pos => pos && pos.fonte === "ultima_boa"
  ? `GPS fraco na hora da foto (${pos.prec_atual != null ? `±${Math.round(pos.prec_atual)} m` : "sem sinal"}): usada a última posição boa, de ${pos.idade_s} s antes`
  : null;

async function miniatura(blob, lado = 320) {
  const img = await createImageBitmap(blob);
  const k = lado / Math.max(img.width, img.height);
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.7);
}

/* foto que não pôde ser gravada: sem este aviso, a tela só voltava ao que era antes e parecia que a foto tinha ficado */
function fotoNaoSalva(ev, e) {
  console.error(e);
  ev.target.value = "";
  avisar(e?.name === "QuotaExceededError"
    ? "A foto NÃO foi salva: o celular está sem espaço. Libere espaço (ou apague do aplicativo uma vistoria já enviada) e tire de novo."
    : "A foto NÃO foi salva. Tire de novo.", 9000);
}

const DIRECAO = { 0: "no sentido crescente", 90: "para o lado LD", 180: "no sentido decrescente", 270: "para o lado LE" };
/* direção marcada no croqui (de 5 em 5 graus): a do eixo mais próximo ou, no meio do caminho, a diagonal */
function textoDirecao(d) {
  if (d == null) return "não identificável";
  const q = Math.round(d / 45) * 45 % 360;
  return DIRECAO[q] || `${DIRECAO[q > 90 && q < 270 ? 180 : 0]}, em diagonal para o ${q < 180 ? "LD" : "LE"}`;
}
/* foto do roteiro tirada de outro lugar ou em outra direção (usuário, 23/12/2026): a posição marcada nesta vistoria
 * (v.roteiro_posicoes) entra no croqui no lugar da do cadastro, que não muda */
const posicaoDaFoto = (v, r) => {
  const m = v.roteiro_posicoes?.[r.n], p = m || r;
  return { x: p.x, y: p.y, direcao: p.direcao, ...(m ? { posicao_ajustada: true } : {}) };
};
const naPosicao = (v, r) => ({ ...r, ...posicaoDaFoto(v, r) });
function textoPosicao(r, L) {
  const lado = r.y < 0 ? "fora do tabuleiro, do lado LE" : r.y > 1 ? "fora do tabuleiro, do lado LD"
    : r.y < 0.3 ? "junto ao lado LE" : r.y > 0.7 ? "junto ao lado LD" : "no eixo";
  const onde = Math.abs(r.x) < 0.5 ? "no início do tabuleiro, junto ao Encontro 01"
    : Math.abs(r.x - L) < 0.5 ? "no fim do tabuleiro, junto ao Encontro 02"
    : r.x < 0 ? `${num(-r.x, 0)} m antes do Encontro 01` : r.x > L ? `${num(r.x - L, 0)} m depois do Encontro 02`
    : `a ${num(r.x, 0)} m do Encontro 01`;
  return `${onde}, ${lado}`;
}

/* mini-croqui: LE em cima, LD embaixo, sentido crescente para a direita (mesma convenção do croqui.py).
 * geoCroqui: escala do desenho (px/py: metros e fração da largura -> tela; ix/iy: o inverso, para o toque). */
function geoCroqui(o, pontos, { H = 165, yt = 50, yb = 116 } = {}) {
  const ext = o.tramos.map(t => t.extensao_m || 0), L = ext.reduce((a, b) => a + b, 0) || o.comprimento_m || 10;
  const W = 340, x0 = 40, x1 = W - 40;
  const xs = pontos.map(r => r.x).filter(x => x != null);
  const xmin = Math.min(-12, ...xs), xmax = Math.max(L + 12, ...xs);
  return {
    ext, L, W, H, yt, yb,
    px: x => x0 + (x - xmin) / (xmax - xmin) * (x1 - x0), py: y => yt + (yb - yt) * y,
    ix: X => xmin + (X - x0) / (x1 - x0) * (xmax - xmin), iy: Y => (Y - yt) / (yb - yt),
  };
}

function fundoCroqui(g) {
  let apoios = "", acum = 0;
  g.ext.slice(0, -1).forEach(e => { acum += e; apoios += `<line x1="${g.px(acum)}" y1="${g.yt}" x2="${g.px(acum)}" y2="${g.yb}" stroke="#8a94a3" stroke-dasharray="3 3"/>`; });
  return `<text x="${g.W / 2}" y="18" text-anchor="middle" font-size="11" fill="#5a6472">sentido crescente →</text>
    <rect x="${g.px(0)}" y="${g.yt}" width="${g.px(g.L) - g.px(0)}" height="${g.yb - g.yt}" fill="#eef2f7" stroke="#14181f"/>
    ${apoios}
    <text x="${g.px(0) - 4}" y="${g.yt - 6}" font-size="10" text-anchor="end" fill="#5a6472">E1</text>
    <text x="${g.px(g.L) + 4}" y="${g.yt - 6}" font-size="10" fill="#5a6472">E2</text>
    <text x="8" y="${g.yt + 4}" font-size="11" font-weight="700" fill="#5a6472">LE</text>
    <text x="8" y="${g.yb + 4}" font-size="11" font-weight="700" fill="#5a6472">LD</text>`;
}

/* foto: ponto + seta de ponta cheia (mesmo símbolo do croqui da ficha); sem direção, só o ponto vazado */
function marcaFoto(g, r, cor) {
  const cx = g.px(r.x), cy = g.py(r.y);
  if (r.direcao == null) return `<circle cx="${cx}" cy="${cy}" r="5" fill="#fff" stroke="${cor}" stroke-width="2.5"/>`;
  const a = r.direcao * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const p = (u, v) => `${cx + u * c - v * s},${cy + u * s + v * c}`;
  return `<line x1="${cx}" y1="${cy}" x2="${cx + 24 * c}" y2="${cy + 24 * s}" stroke="${cor}" stroke-width="3"/>
    <polygon points="${p(34, 0)} ${p(22, -6)} ${p(22, 6)}" fill="${cor}"/>
    <circle cx="${cx}" cy="${cy}" r="5" fill="${cor}"/>`;
}

function miniCroqui(o, roteiro, atual, status) {
  const g = geoCroqui(o, roteiro);
  const pontos = roteiro.filter(r => r.n !== atual.n).map(r =>
    `<circle cx="${g.px(r.x)}" cy="${g.py(r.y)}" r="3.5" fill="${status[r.n] ? "#1d7a3e" : "#c3cad4"}"/>`).join("");
  return `<svg viewBox="0 0 ${g.W} ${g.H}" width="100%" role="img" aria-label="Posição da foto no croqui da OAE" style="background:#fff;border:1px solid var(--borda);border-radius:10px">
    ${fundoCroqui(g)}
    ${pontos}
    ${marcaFoto(g, atual, "#b42318")}
  </svg>`;
}

/* toque no croqui: o 1º diz onde a pessoa estava; o 2º, para onde a câmera apontou. Muda p (x, y, direcao) e devolve o
 * passo seguinte, ou o mesmo se o 2º toque foi perto demais do ponto */
function marcarNoCroqui(ev, g, p, modo, semDirecao) {
  const svg = ev.currentTarget, pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
  const t = pt.matrixTransform(svg.getScreenCTM().inverse());
  if (modo === "posicao") {
    p.x = Math.round(g.ix(t.x) * 10) / 10;
    p.y = Math.round(Math.min(1.5, Math.max(-0.5, g.iy(t.y))) * 100) / 100;
    p.direcao = null;
    return semDirecao ? "pronto" : "direcao";
  }
  const dx = t.x - g.px(p.x), dy = t.y - g.py(p.y);
  if (Math.hypot(dx, dy) < 10) { avisar("Toque um pouco mais longe do ponto, na direção da foto.", 2500); return modo; }
  p.direcao = (Math.round(((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360) / 5) * 5) % 360;
  return "pronto";
}

/* numeração das fotos no relatório: a ordem do roteiro, cada foto de dano logo depois da foto do roteiro em que
 * foi tirada (na ordem em que foram tiradas) e as fotos de dano avulsas no fim */
function renumerar(v, o) {
  const ordem = new Map(o.roteiro.map((r, i) => [r.n, i]));
  const chave = f => f.roteiro != null ? [ordem.get(f.roteiro) ?? 1e4, 0, 0]
    : [f.perto_de != null ? ordem.get(f.perto_de) ?? 1e4 : 1e5, 1, f.dano || 0];
  v.fotos.sort((a, b) => { const p = chave(a), q = chave(b); return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; });
  v.fotos.forEach((f, i) => { f.n = i + 1; });
}

/* ---------- carimbo das fotos (0.9.0) ----------
 * Cada foto tirada pelo app ganha uma cópia carimbada (coordenadas, data, OAE e rodovia, com a logo do Consórcio), no
 * padrão dos relatórios. A original fica guardada como a câmera entregou. A cópia é feita logo depois da foto, uma por
 * vez e em segundo plano, e refeita sozinha quando muda alguma coisa escrita nela (ex.: a foto foi refeita). */
const docPacote = () => Estado.pacote?.documentos || {};   // logo, empresa e contrato (pacotes desde 22/12/2026)
const idFotoDe = (vid, f) => `${vid}#${f.roteiro != null ? `R${f.roteiro}` : `D${f.dano}`}`;
let filaCarimbo = Promise.resolve();
function fotoCarimbada(v, o, f) {
  const p = filaCarimbo.then(async () => {
    const id = idFotoDe(v.id, f), r = await BD.ler("fotos", id);
    if (!r?.blob) return null;
    const c = Documentos.linhasCarimbo(f, o), logo = docPacote().logo_carimbo || docPacote().logo_houer;   // a do Consórcio (usuário, 23/12/2026)
    const ass = `${Documentos.assinatura(c)}|${logo ? logo.length : ""}|${r.criado_em}`;
    const tem = await BD.ler("fotos", `${id}@c`);
    if (tem?.ass === ass) return tem.blob;
    const b = await Documentos.carimbar(r.blob, c, logo);
    // sem espaço para guardar a cópia: ela ainda serve para os documentos
    await BD.gravar("fotos", { id: `${id}@c`, vistoria: v.id, blob: b, ass, criado_em: new Date().toISOString() })
      .catch(e => console.warn("carimbo:", e));
    return b;
  });
  filaCarimbo = p.catch(() => {});
  return p;
}
/* na tela, a foto aparece sem carimbo e é trocada pela carimbada assim que ela fica pronta */
function mostrarCarimbada(v, o, f, img) {
  if (!img) return;
  fotoCarimbada(v, o, f).then(b => { if (b && document.body.contains(img)) img.src = Urls.nova(b); })
    .catch(e => console.warn("carimbo:", e));
}
/* linha embaixo da foto: data e hora, coordenada, precisão do GPS e bússola */
const infoFoto = reg => `${esc(`${dataBR(reg.data_hora.slice(0, 10))} ${reg.data_hora.slice(11, 16)}`)} · ${reg.carimbo
  ? `${esc(reg.carimbo.lat)} ${esc(reg.carimbo.lon)} · GPS ±${Math.round(reg.precisao_gps)} m${reg.gps_obs ? ` · <span style="color:var(--alerta)">última posição boa (GPS fraco na foto)</span>` : ""}`
  : `<span style="color:var(--alerta)">sem GPS: a foto sai sem coordenadas no carimbo. Refaça com a localização ligada</span>`}${
  reg.azimute != null ? ` · bússola ${rumo(reg.azimute)}` : ""} · a original, sem carimbo, fica guardada`;

/* ---------- tela: roteiro de fotos ---------- */
async function telaRoteiro(vid) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Roteiro de fotos", `${o.item}. ${o.nome}`, `#/vistoria/${encodeURIComponent(vid)}`);
  GPS.iniciar();
  const st = v.roteiro_status || {};
  const fotos = new Map((await BD.fotosDe(vid)).filter(f => f.roteiro != null).map(f => [f.roteiro, f]));
  const feitas = o.roteiro.filter(r => st[r.n]).length;
  let grupo = null, html = "";
  for (const r of o.roteiro) {
    if (r.grupo !== grupo) { grupo = r.grupo; html += `<h2>${esc(grupo)}</h2>`; }
    const f = fotos.get(r.n), s = st[r.n];
    const aqui = v.fotos.filter(x => x.dano && x.perto_de === r.n), nx = aqui.filter(ehExtra).length, nd = aqui.length - nx;
    html += `<a class="lista-item linha" href="#/foto/${encodeURIComponent(vid)}/${r.n}" style="align-items:center">
      ${f ? `<img src="${f.miniatura}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:6px;flex:none">`
          : `<span style="width:64px;height:48px;border-radius:6px;flex:none;display:grid;place-items:center;background:#eef2f7;color:#5a6472;font-weight:700">R${String(r.n).padStart(2, "0")}</span>`}
      <span style="flex:1;min-width:0"><span class="nome" style="font-size:.92rem">${esc(nomeFoto(r))}</span>
        <span class="detalhe" style="display:block">${[r.titulo ? "" : textoDirecao(naPosicao(v, r).direcao), r.elemento ? `elemento ${esc(r.elemento)}` : "", v.roteiro_posicoes?.[r.n] ? "posição mudada" : "",
          nd ? `<b style="color:var(--erro)">${nd} dano(s)</b>` : "", nx ? `${nx} extra(s)` : ""].filter(Boolean).join(" · ")}</span></span>
      <span class="selo ${s === "feita" ? "ok" : s === "pulada" ? "alerta" : ""}">${s === "feita" ? "✓" : s === "pulada" ? "n/a" : "›"}</span></a>`;
  }
  const prox = o.roteiro.find(r => !st[r.n]);
  $("#tela").innerHTML = `
    <div class="cartao"><div class="linha"><strong>${feitas} de ${o.roteiro.length} fotos</strong>
      <span class="suave">${o.roteiro.length - feitas} pendente(s)</span></div>
      <div style="height:8px;background:#e5e9ef;border-radius:4px;margin-top:8px"><div style="height:8px;border-radius:4px;background:var(--ok);width:${Math.round(100 * feitas / o.roteiro.length)}%"></div></div></div>
    ${prox ? `<div class="botoes"><a class="botao" href="#/foto/${encodeURIComponent(vid)}/${prox.n}">Próxima pendente: R${String(prox.n).padStart(2, "0")}</a></div>` : ""}
    ${html}`;
}
/* nome da foto do roteiro na tela: o título curto (pacotes desde 27/10/2026); pacote antigo, a legenda do relatório */
const nomeFoto = r => r.titulo || r.legenda;

/* ---------- tela: uma foto do roteiro ---------- */
/* motivos rápidos do "não se aplica" (com "Outro (escrever)") */
const MOTIVOS_PULAR = ["OAE não tem este elemento", "Acesso impossível (vegetação, água ou altura)",
  "Já mostrado em outra foto do roteiro", "Risco à segurança"];

async function telaFoto(vid, n) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  const r = o && o.roteiro.find(x => x.n === n);
  if (!r) { location.hash = `#/roteiro/${encodeURIComponent(vid)}`; return; }
  const L = o.tramos.reduce((a, t) => a + (t.extensao_m || 0), 0) || o.comprimento_m;
  const idFoto = `${vid}#R${n}`;
  const st = v.roteiro_status || {};
  cabecalho(`R${String(n).padStart(2, "0")} · ${r.grupo}`, `${o.item}. ${o.nome}`, `#/roteiro/${encodeURIComponent(vid)}`);
  GPS.iniciar();
  Bussola.iniciar();
  const foto = await BD.ler("fotos", idFoto);
  const reg = v.fotos.find(f => f.roteiro === n);
  const i = o.roteiro.indexOf(r), ant = o.roteiro[i - 1], prox = o.roteiro[i + 1];
  // danos vistos nesta foto do roteiro (tirados pelo "+ Dano aqui")
  const danosAqui = v.fotos.filter(f => f.dano && f.perto_de === n);
  const minisDano = await Promise.all(danosAqui.map(d => BD.ler("fotos", `${vid}#D${d.dano}`)));
  const irPara = x => x ? `#/foto/${enc(vid)}/${x.n}` : `#/roteiro/${enc(vid)}`;
  const onde = `<div class="cartao"><h3>${foto ? "Posição no croqui" : esc(nomeFoto(r))}</h3><div id="onde"></div></div>`;
  const maisFotos = `<div class="opcoes">
        <a class="botao secundario" style="border-color:var(--erro);color:var(--erro)" href="#/dano/${enc(vid)}/novo/${n}">+ Dano aqui</a>
        <a class="botao secundario" href="#/extra/${enc(vid)}/novo/${n}">+ Foto extra aqui</a>
      </div>`;
  const danosDaFoto = danosAqui.length ? `<h2>Danos e fotos extras desta foto</h2>${danosAqui.map((d, j) => `
      <a class="lista-item linha" href="#/dano/${enc(vid)}/${d.dano}" style="align-items:center">
        <img src="${minisDano[j]?.miniatura || ""}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:6px;flex:none">
        <span style="flex:1;min-width:0"><span class="nome" style="font-size:.9rem">F${pad(d.n)} · ${esc(d.legenda || "(sem legenda)")}</span></span>
        <span class="selo">editar</span></a>`).join("")}` : "";
  const camera = texto => `<label class="botao ${foto ? "secundario" : ""}">${texto}
        <input id="camera" type="file" accept="image/*" capture="environment" hidden></label>`;
  const observacao = `<label class="campo"><span>Observação (opcional)</span>
      <textarea id="obs" rows="2" placeholder="Ex.: acesso difícil, foto tirada pelo LE">${esc(reg?.obs || "")}</textarea></label>`;
  const vizinhas = `<div class="opcoes">
        <a class="botao secundario" href="${irPara(ant)}">${ant ? "‹ Anterior" : "‹ Roteiro"}</a>
        <a class="botao secundario" href="${irPara(prox)}">${prox ? "Próxima ›" : "Roteiro ›"}</a>
      </div>`;
  // depois da foto (0.9.0): a foto carimbada e "Próxima foto" logo embaixo, para seguir com um toque só
  $("#tela").innerHTML = foto ? `
    <div class="cartao"><h3>${esc(nomeFoto(r))}</h3>
      <img id="foto-vista" src="${Urls.nova(foto.blob)}" alt="Foto R${n}" style="width:100%;border-radius:8px">
      <p class="suave">${reg ? infoFoto(reg) : ""}</p></div>
    <div class="botoes">
      <a class="botao" href="${irPara(prox)}">${prox ? `Próxima foto: R${pad(prox.n)} ›` : "Voltar ao roteiro"}</a>
      ${maisFotos}
    </div>
    ${danosDaFoto}
    <label class="campo"><span>Descrição da foto (legenda do relatório)</span>
      <textarea id="legenda" rows="2">${esc(reg?.legenda || r.legenda)}</textarea></label>
    <button id="leg-auto" class="botao secundario" ${reg?.legenda_editada ? "" : "hidden"}
      style="min-height:40px;padding:6px 14px;font-size:.9rem">Voltar à descrição do roteiro</button>
    ${onde}
    ${observacao}
    <div class="botoes">
      ${camera("Refazer foto")}
      <button id="excluir-foto" class="botao perigo">Excluir esta foto</button>
      ${vizinhas}
    </div>
    <div id="gps" style="margin-top:14px"></div>` : `
    ${onde}
    <div id="gps"></div>
    ${st[n] === "pulada" ? `<div class="cartao" style="border-color:var(--alerta)"><b>Marcada como não se aplica:</b> ${esc((v.roteiro_motivos || {})[n] || "")}</div>` : ""}
    <div class="botoes">
      ${camera("Tirar foto")}
      ${maisFotos}
    </div>
    ${danosDaFoto}
    ${observacao}
    <div class="botoes">
      ${st[n] !== "pulada" ? `<button id="pular" class="botao secundario">Não se aplica nesta OAE</button>` : ""}
      ${vizinhas}
    </div>`;
  /* posição e direção no croqui. Foto tirada de outro lugar ou em outra direção: "Mudar posição ou direção" e dois toques,
   * como na foto de dano. Só grava no fim: a foto do roteiro nunca fica sem posição */
  let marca = null;   // marcação em andamento: { x, y, direcao, modo }
  const gravarPosicao = async p => {
    const vv = await BD.atualizar("vistorias", vid, x => {
      const { [n]: _, ...pos } = x.roteiro_posicoes || {};
      if (p && !(p.x === r.x && p.y === r.y && p.direcao === r.direcao)) pos[n] = { x: p.x, y: p.y, direcao: p.direcao };
      if (Object.keys(pos).length) x.roteiro_posicoes = pos; else delete x.roteiro_posicoes;
      const rr = x.fotos.find(f => f.roteiro === n);
      if (rr) { delete rr.posicao_ajustada; Object.assign(rr, posicaoDaFoto(x, r)); }
      x.atualizado_em = new Date().toISOString();
      return x;
    });
    v.roteiro_posicoes = vv?.roteiro_posicoes;
    marca = null;
    if ($("#onde")) desenharOnde();
  };
  const salvarPosicao = p => gravarPosicao(p).then(() => avisar(p ? "Posição da foto mudada no croqui." : "Posição do roteiro de volta.", 2000))
    .catch(e => avisar("Não foi possível gravar: " + e.message, 5000));
  const desenharOnde = () => {
    const rot = o.roteiro.map(x => naPosicao(v, x)), p = naPosicao(v, r), mudou = p.posicao_ajustada;
    if (marca) {
      const g = geoCroqui(o, [...rot, marca], { H: 205, yt: 52, yb: 152 }), lugar = marca.modo === "posicao";
      $("#onde").innerHTML = `
        <p>${lugar ? "<b>1º toque:</b> onde você estava ao tirar a foto. Se foi no mesmo lugar, toque no círculo tracejado."
          : "<b>2º toque:</b> para onde a câmera apontou."}</p>
        <svg id="croqui-toque" viewBox="0 0 ${g.W} ${g.H}" width="100%" role="img" aria-label="Toque para marcar a foto no croqui"
          style="background:#fff;border:2px solid var(--erro);border-radius:10px;touch-action:manipulation">
          ${fundoCroqui(g)}
          ${rot.filter(x => x.n !== n).map(x => `<circle cx="${g.px(x.x)}" cy="${g.py(x.y)}" r="3" fill="${st[x.n] ? "#1d7a3e" : "#c3cad4"}"/>`).join("")}
          ${lugar ? `<circle cx="${g.px(p.x)}" cy="${g.py(p.y)}" r="9" fill="none" stroke="#b42318" stroke-width="2" stroke-dasharray="3 2"/>`
            : marcaFoto(g, { ...marca, direcao: null }, "#b42318")}</svg>
        <div class="opcoes" style="margin-top:10px">
          <button id="pos-cancelar" class="botao secundario pequeno">Cancelar</button>
          ${lugar ? "" : `<button id="pos-semdir" class="botao secundario pequeno">Direção não identificável</button>`}
        </div>`;
      $("#croqui-toque").onclick = ev => {
        const antes = marca.modo, pt = { ...marca }, modo = marcarNoCroqui(ev, g, pt, antes, false);
        if (modo === antes) return;
        // encostou na marca atual: o lugar é o mesmo, muda só a direção
        if (antes === "posicao" && Math.hypot(g.px(pt.x) - g.px(p.x), g.py(pt.y) - g.py(p.y)) <= 14) Object.assign(pt, { x: p.x, y: p.y });
        marca = { ...pt, modo };
        if (modo === "pronto") salvarPosicao(marca); else desenharOnde();
      };
      $("#pos-cancelar").onclick = () => { marca = null; desenharOnde(); };
      if (!lugar) $("#pos-semdir").onclick = () => salvarPosicao({ ...marca, direcao: null });
      return;
    }
    $("#onde").innerHTML = `
      <p><b>${mudou ? "Você estava" : "Onde ficar"}:</b> ${textoPosicao(p, L)}.</p>
      <p><b>${mudou ? "Câmera apontada" : "Para onde apontar"}:</b> ${textoDirecao(p.direcao)}${r.elemento ? ` · elemento <b>${esc(r.elemento)}</b>` : ""}.</p>
      ${miniCroqui(o, rot, p, st)}
      <div class="${mudou ? "opcoes" : ""}" style="margin-top:8px">
        <button id="pos-mudar" class="botao secundario pequeno">Mudar posição ou direção</button>
        ${mudou ? `<button id="pos-roteiro" class="botao secundario pequeno">Voltar à do roteiro</button>` : ""}
      </div>
      ${r.titulo && !foto ? `<p class="suave" style="margin-top:8px"><b>Descrição no relatório:</b> ${esc(r.legenda)}</p>` : ""}
      ${mudou && reg && !reg.legenda_editada ? `<p style="margin-top:8px"><b>Confira a descrição da foto:</b> ela continua a do roteiro.</p>` : ""}`;
    $("#pos-mudar").onclick = () => { marca = { x: p.x, y: p.y, direcao: p.direcao, modo: "posicao" }; desenharOnde(); };
    if (mudou) $("#pos-roteiro").onclick = () => salvarPosicao(null);
  };
  desenharOnde();
  if (foto && reg) {
    mostrarCarimbada(v, o, reg, $("#foto-vista"));
    // descrição escrita na hora: vai para a legenda do relatório; vazia, volta a do roteiro
    const gravarLegenda = async texto => {
      const t = texto.trim(), vv = await BD.atualizar("vistorias", vid, x => {
        const rr = x.fotos.find(f => f.roteiro === n);
        if (!rr) return null;
        rr.legenda = t || r.legenda;
        if (rr.legenda === r.legenda) delete rr.legenda_editada; else rr.legenda_editada = true;
        x.atualizado_em = new Date().toISOString();
        return x;
      });
      const rr = vv?.fotos.find(f => f.roteiro === n);
      if (!rr || !$("#legenda")) return;   // já saiu da tela
      $("#legenda").value = rr.legenda;
      $("#leg-auto").hidden = !rr.legenda_editada;
      reg.legenda_editada = rr.legenda_editada;
      if (!marca) desenharOnde();   // o aviso de conferir a descrição
    };
    $("#legenda").onchange = ev => gravarLegenda(ev.target.value).catch(e => avisar("Não foi possível gravar: " + e.message, 5000));
    $("#leg-auto").onclick = () => gravarLegenda("").catch(e => avisar("Não foi possível gravar: " + e.message, 5000));
  }
    const desenharGPS = () => { $("#gps").innerHTML = GPS.html() + (Bussola.azimute != null ? `<div class="gps"><span class="ponto" style="background:${Bussola.confiavel ? "var(--ok)" : "var(--alerta)"}"></span>Bússola: câmera apontando para ${rumo(Bussola.azimute)}</div>` : ""); };
  desligarGPS = GPS.ouvir(desenharGPS);
  desenharGPS();
  const intervalo = setInterval(() => { if (!document.body.contains($("#gps"))) return clearInterval(intervalo); desenharGPS(); }, 1500);

  $("#obs").onchange = async ev => {
    const vv = await BD.ler("vistorias", vid);
    const rr = vv.fotos.find(f => f.roteiro === n);
    if (rr) { rr.obs = ev.target.value.trim(); vv.atualizado_em = new Date().toISOString(); await BD.gravar("vistorias", vv); }
  };
  // foto tirada por engano: apaga e a foto do roteiro volta a ficar pendente (os danos ligados a ela ficam)
  const excluirFoto = $("#excluir-foto");
  if (excluirFoto) excluirFoto.onclick = async () => {
    if (!confirm(`Excluir a foto R${pad(n)}? Ela volta a ficar pendente no roteiro.`)) return;
    await BD.apagar("fotos", idFoto);
    await BD.apagar("fotos", `${idFoto}@c`);
    const vv = await BD.ler("vistorias", vid);
    vv.fotos = vv.fotos.filter(f => f.roteiro !== n);
    if (vv.roteiro_status) delete vv.roteiro_status[n];
    if (vv.roteiro_posicoes) delete vv.roteiro_posicoes[n];   // a posição marcada era a da foto apagada
    renumerar(vv, o);
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    avisar("Foto excluída.");
    rotear();
  };
  const pular = $("#pular");
  if (pular) pular.onclick = async () => {
    // motivo obrigatório (no teste de 02/10/2026, 5 fotos foram dispensadas sem motivo)
    const motivo = await escolher("Por que esta foto não se aplica?", MOTIVOS_PULAR);
    if (!motivo) return;
    const vv = await BD.ler("vistorias", vid);
    vv.roteiro_status = { ...(vv.roteiro_status || {}), [n]: "pulada" };
    vv.roteiro_motivos = { ...(vv.roteiro_motivos || {}), [n]: motivo.trim() };
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    location.hash = prox ? `#/foto/${encodeURIComponent(vid)}/${prox.n}` : `#/roteiro/${encodeURIComponent(vid)}`;
  };
  $("#camera").onchange = ev => salvarFoto(ev).catch(e => fotoNaoSalva(ev, e));
  const salvarFoto = async ev => {
    const arq = ev.target.files[0];
    if (!arq) return;
    avisar("Salvando a foto…", 1500);
    const azimute = Bussola.azimute, bussolaOk = Bussola.confiavel;
    const pos = await posicaoAgora();
    const vv = await BD.ler("vistorias", vid);
    const agora = new Date(); agora.setMinutes(agora.getMinutes() - agora.getTimezoneOffset());
    const nomeArq = `R${String(n).padStart(2, "0")}_${vv.oae}_${vv.data}.jpg`;
    await BD.gravar("fotos", { id: idFoto, vistoria: vid, roteiro: n, blob: arq, tipo: arq.type, miniatura: await miniatura(arq), criado_em: new Date().toISOString() });
    const de = vv.fotos.find(f => f.roteiro === n);   // refazer a foto mantém a descrição escrita à mão
    const registro = {
      n, roteiro: n, arquivo: nomeArq, legenda: de?.legenda_editada ? de.legenda : r.legenda,
      ...(de?.legenda_editada ? { legenda_editada: true } : {}), ...posicaoDaFoto(vv, r), elemento: r.elemento || null,
      lat: pos ? pos.lat : null, lon: pos ? pos.lon : null, precisao_gps: pos ? pos.prec : null, gps_obs: obsGPS(pos),
      carimbo: pos ? { lat: dms(pos.lat, "lat"), lon: dms(pos.lon, "lon") } : null,
      azimute: azimute != null ? Math.round(azimute) : null, bussola_confiavel: bussolaOk,
      data_hora: agora.toISOString().slice(0, 19), obs: $("#obs").value.trim(),
    };
    vv.fotos = [...vv.fotos.filter(f => f.roteiro !== n), registro];
    renumerar(vv, o);
    vv.roteiro_status = { ...(vv.roteiro_status || {}), [n]: "feita" };
    if (vv.roteiro_motivos) delete vv.roteiro_motivos[n];
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    fotoCarimbada(vv, o, registro).catch(e => console.warn("carimbo:", e));
    const dOAE = distFoto(o, registro);
    if (!pos) avisar("Foto salva, mas sem GPS. Confira a localização do celular.", 5000);
    else if (dOAE > LIMITE_FOTO_M) avisar(`Foto salva, mas a ${textoDist(dOAE)} da coordenada da OAE. Confira se está na OAE certa.`, 6000);
    else if (pos.fonte === "ultima_boa") avisar(`Foto salva. GPS fraco aqui: usada a última posição boa (de ${pos.idade_s} s antes).`, 5000);
    else if (pos.prec > GPS_LIMITE_M) avisar(`Foto salva com GPS fraco (±${Math.round(pos.prec)} m).`, 4000);
    else avisar("Foto salva.", 1500);
    // fica na mesma foto (para conferir e, se houver dano, usar o "+ Dano aqui"); "Próxima foto" segue o roteiro
    rotear();
  };
}

/* ---------- Cartilha de Bolso do IPR (0.8.0) ----------
 * Danos e EC pela Cartilha de Bolso de Inspeção de Pontes (regra cartilha-ec-dos-danos, 03/11/2026). Desde a 0.8.3
 * (26/11/2026) os critérios vêm com o app (cartilha.json, que o publicar_app.py gera do banco-app\cartilha.py da pasta
 * de consulta): a regra nova chega sozinha aos celulares das três ULs, sem pacote novo. O pacote da UL traz só os danos
 * principais de cada elemento (el.cartilha). A lógica é a do cartilha.py, com as mesmas regex sobre o texto sem acento:
 * o importar_vistoria.py e o checar_fichas.py conferem igual no escritório. EC que não combina com a Cartilha: o app só
 * avisa, não impede (usuário, 04/11/2026). Sem critério nenhum (app que nunca abriu com internet desde a 0.8.3 e pacote
 * antigo sem a Cartilha): ficam a lista de antes (DANOS_POR_TIPO) e os botões de EC sem critério. */
// critérios guardados no aparelho (loja "chaves", chave "cartilha"); os do pacote antigo, que ainda trazia a Cartilha,
// só valem enquanto o app não tiver os dele
const cartilha = () => Estado.cartilha || Estado.pacote?.cartilha || null;
async function atualizarCartilha() {
  try {
    const r = await fetch("cartilha.json", { cache: "no-cache" });
    if (!r.ok) return;
    const c = await r.json();
    if (c?.tipo !== "criterios-cartilha" || !Array.isArray(c.danos) || !c.danos.length) return;
    const primeira = !Estado.cartilha;
    Estado.cartilha = c;
    await BD.gravar("chaves", c, "cartilha");
    if (primeira) baixarCartilha().catch(e => console.warn("cartilha:", e));
  } catch (e) { console.warn("cartilha.json:", e); }   // sem rede: ficam os guardados no aparelho
}
const textoCriterios = () => Estado.cartilha?.atualizado_em
  ? `Critérios de EC de ${dataBR(Estado.cartilha.atualizado_em.slice(0, 10))} ${Estado.cartilha.atualizado_em.slice(11)}: vêm com o app e se atualizam sozinhos quando ele abre com internet.`
  : "Critérios de EC do pacote da UL: passam a vir com o app quando ele abrir com internet.";
const _regexCartilha = {};
const cartilhaRe = p => _regexCartilha[p] || (_regexCartilha[p] = new RegExp(p));
const cartilhaNormal = t => String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

/* danos da Cartilha reconhecidos no texto, pelo tipo e pela descrição do elemento (cartilha.achar) */
function cartilhaAchar(texto, el) {
  const C = cartilha();
  if (!C) return [];
  const tipo = tipoElemento(el), t = cartilhaNormal(texto), d = cartilhaNormal(el.detalhe);
  return C.danos.filter(x => (cartilhaRe(x.termo).test(t) || (x.ou_tipos || []).includes(tipo))
    && (!x.tipos || x.tipos.includes(tipo))
    && (!x.desc || cartilhaRe(x.desc).test(d))
    && !(x.nao_desc && cartilhaRe(x.nao_desc).test(d)));
}
/* EC que a Cartilha admite para o dano: os que têm critério, sem os que só valem para elemento complementar (no
 * estrutural) e cortados pela extensão nos danos medidos em % da superfície (cartilha.ecs_possiveis) */
function cartilhaEcs(x, extensao, el) {
  let ecs = [1, 2, 3, 4].filter(n => x.ec[n]);
  const corta = l => { const r = ecs.filter(n => l.includes(n)); if (r.length) ecs = r; };
  if (estrutural(el) && x.so_complementar) corta([1, 2, 3, 4].filter(n => !x.so_complementar.includes(n)));
  const porExtensao = cartilha().ec_por_extensao[extensao];
  if (x.por_extensao && porExtensao) corta(porExtensao);
  return ecs;
}
function cartilhaFaixa(ecs) {
  ecs = [...ecs].sort((a, b) => a - b);
  if (ecs.length === 1) return `EC ${ecs[0]} (${ECS_NORMA[ecs[0]]})`;
  return ecs.every((n, i) => n === ecs[0] + i) ? `EC ${ecs[0]} a ${ecs[ecs.length - 1]}` : `EC ${ecs.join(" ou ")}`;
}
// no campo, sem termo de escritório (usuário, 04/11/2026): a página fica no 📖 e o critério da equipe é "o critério adotado"
const cartilhaOrigem = x => x.criterio === "equipe" ? "o critério adotado" : "a Cartilha";
// o mesmo nas observações e nos avisos, que o cartilha.py escreve para o escritório
const cartilhaCampo = t => String(t ?? "").replace(/\b([Cc])ritério da equipe/g, "$1ritério adotado").replace(/\b([Ll])eitura da equipe/g, "$1eitura adotada");

/* entre os danos reconhecidos no texto, o mais restrito (o de menor EC máximo; cartilha.conferir): [dano, EC dele] */
function cartilhaMaisRestrito(es, extensao, el) {
  let [te, tecs] = [es[0], cartilhaEcs(es[0], extensao, el)];
  for (const x of es.slice(1)) {
    const p = cartilhaEcs(x, extensao, el);
    if (Math.max(...p) < Math.max(...tecs)) [te, tecs] = [x, p];
  }
  return [te, tecs];
}
/* EC melhor (número maior) que o maior EC que a Cartilha admite para o dano: o aviso; senão null. Com mais de um dano
 * reconhecido no texto, vale o mais restrito (cartilha.conferir) */
function cartilhaConferir(texto, ec, extensao, el) {
  if (ec == null) return null;
  const es = cartilhaAchar(texto, el);
  if (!es.length) return null;
  const [te, tecs] = cartilhaMaisRestrito(es, extensao, el);
  if (ec <= Math.max(...tecs)) return null;
  let ext = te.por_extensao && cartilha().ec_por_extensao[extensao] ? ` com extensão ${extensao}` : "";
  if (estrutural(el) && te.so_complementar) ext = " em elemento estrutural";
  return `EC ${ec}, mas ${cartilhaOrigem(te)} põe "${te.nome}"${ext} em ${cartilhaFaixa(tecs)}`;
}
/* partes do texto que não são dano ou não usam o nome do dano da Cartilha: os avisos (cartilha.nao_e_dano) */
function cartilhaNaoDano(texto, el) {
  const C = cartilha();
  if (!C) return [];
  const tipo = tipoElemento(el), t = cartilhaNormal(texto);
  const out = C.nao_dano.filter(n => n.todo && cartilhaRe(n.termo).test(t) && (!n.tipos || n.tipos.includes(tipo)));
  // a barra não separa: "drenos obstruídos/danificados" é um dano só
  for (let parte of t.split(/[,;]| e /)) {
    parte = parte.replace(/^[ .]+|[ .]+$/g, "");
    if (!parte || cartilhaAchar(parte, el).length) continue;
    const n = C.nao_dano.find(n => !n.todo && cartilhaRe(n.termo).test(parte) && (!n.tipos || n.tipos.includes(tipo)));
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
/* danos da Cartilha oferecidos na lista do app para o elemento, na ordem da lista (cartilha.lista) */
function cartilhaLista(el) {
  const C = cartilha();
  if (!C) return [];
  const tipo = tipoElemento(el), d = cartilhaNormal(el.detalhe);
  const porId = Object.fromEntries(C.danos.map(x => [x.id, x]));
  return (C.lista[tipo] || []).map(i => porId[i]).filter(x => x
    && !(x.tipos && !x.tipos.includes(tipo) && !(x.ou_tipos || []).includes(tipo))
    && ![x.desc, C.lista_desc[x.id]].some(f => f && !cartilhaRe(f).test(d))
    && ![x.nao_desc, C.lista_nao_desc[x.id]].some(f => f && cartilhaRe(f).test(d)));
}
/* texto que não é dano (sujidade, vegetação, desgaste sem perda…): o app avisa e ele não conta para a nota sugerida.
 * Dano escrito sem o nome da Cartilha ("armadura exposta", "danificado"; dano=True no cartilha.py) também é avisado,
 * mas conta. */
function cartilhaNaoConta(d, el) {
  const t = d.dano || d.tipo || "", ns = cartilhaNaoDano(t, el);
  return ns.length > 0 && !ns.some(n => n.dano) && !cartilhaAchar(t, el).length;
}
/* a Cartilha numa linha de dano: o dano dela (entre os reconhecidos no texto, o escolhido na lista, que dá o nome à
 * linha; escrito à mão, o mais restrito, o mesmo do aviso), os EC que ela admite e o único aviso que vale — EC fora da
 * Cartilha, senão texto que não é dano, senão dano fora da Cartilha (usuário, 04/11/2026: uma mensagem só, e só quando
 * algo pede atenção) */
function cartilhaDoDano(d, el) {
  if (!cartilha()) return null;
  const texto = d.dano || d.tipo || "";
  const es = cartilhaAchar(texto, el), ns = cartilhaNaoDano(texto, el);
  const x = es.find(y => y.nome === d.tipo) || (es.length ? cartilhaMaisRestrito(es, d.extensao, el)[0] : null);
  const conf = cartilhaConferir(texto, d.ec, d.extensao, el);
  return {
    x, ecs: x ? cartilhaEcs(x, d.extensao, el) : [1, 2, 3, 4],
    pedeExtensao: !!(x?.por_extensao && !d.extensao),   // o EC sai da extensão: ela vem antes
    aviso: conf ? `⚠ ${conf}` : ns.length ? `⚠ ${cartilhaCampo(ns[0].aviso)}` : null,
    fora: !x && !!texto.trim(),
  };
}

/* campo do EC de uma linha de dano (avaliação do elemento e seção 5 da foto de dano). Com a Cartilha: o pedido da
 * extensão quando o EC depende dela, o 📖, o critério embaixo de cada botão (apagados, mas marcáveis, os EC que ela
 * não admite), as observações em "Mais detalhes" e o aviso. */
function htmlEC(d, el, mf) {
  const c = cartilhaDoDano(d, el), x = c?.x;
  return `${c?.pedeExtensao ? `<p style="color:var(--alerta);margin:4px 0 0">Escolha a extensão: o EC deste dano depende dela.</p>` : ""}
    ${x?.pag ? `<button class="botao secundario ver-cartilha" data-ver="${x.id}">📖 Ver na Cartilha (${esc(rotuloPaginas(x))}): fotos de cada EC</button>` : ""}
    <div class="campo${classeFalta(mf, d.ec)}"><span>${rotuloCampo("Estado de condição (EC)", true)}</span><div class="ecs${x ? " criterios" : ""}">${[4, 3, 2, 1].map(n =>
      `<button class="ec${d.ec === n ? " marcada" : ""}${x && !c.ecs.includes(n) ? " fora" : ""}" data-ec="${n}">${n} - ${ECS_NORMA[n]}${x
        ? `<small>${esc(x.ec[n] || "Não previsto na Cartilha.")}</small>` : ""}</button>`).join("")}</div></div>
    ${x?.obs ? `<details><summary>Mais detalhes</summary><p class="suave">${esc(cartilhaCampo(x.obs))}</p></details>` : ""}
    ${c?.aviso ? `<p style="color:var(--alerta)">${esc(c.aviso)}</p>`
      : c?.fora ? `<p class="suave">Fora da Cartilha: o app aceita o texto, mas não confere o EC.</p>` : ""}`;
}

/* um dano da lista da Cartilha: o nome, o selo quando a Cartilha limita o EC ("só EC 1", "EC 1 a 3"), a marca "na
 * vistoria anterior" e o 📖 com a página. `marcado` (foto de dano): true/false; na janela do dano sem foto, null. */
function itemCartilha(x, el, marcado) {
  const ecs = cartilhaEcs(x, null, el), naAnterior = (el.cartilha?.anterior || []).includes(x.id);
  return `<div class="lista-linha"><button class="lista-item${marcado ? " marcada" : ""}" data-dano="${esc(x.nome)}"${marcado != null
      ? ` aria-pressed="${marcado}"` : ""}>${ecs.length < 4 ? `<span class="selo faixa">${ecs.length === 1 ? `só EC ${ecs[0]}` : esc(cartilhaFaixa(ecs))}</span>` : ""}<span
      class="nome">${marcado ? "✓ " : ""}${esc(x.nome)}</span>${naAnterior ? `<br><span class="detalhe"><b style="color:var(--azul)">na vistoria anterior</b></span>` : ""}</button>${x.pag
      ? `<button class="ver" data-ver="${x.id}" aria-label="Ver ${esc(x.nome)} na Cartilha">📖<br>${esc(rotuloPaginas(x))}</button>` : ""}</div>`;
}
/* dano marcado na foto que não está na lista do elemento: texto escrito à mão ou nome de antes da 0.8.0 */
function itemAvulso(t, el) {
  const es = el ? cartilhaAchar(t, el) : [], x = es.length ? cartilhaMaisRestrito(es, null, el)[0] : null;
  const ns = el && !x ? cartilhaNaoDano(t, el) : [];
  const det = !el ? "" : x ? `na Cartilha: ${x.nome}` : ns.some(n => n.dano) ? "sem o nome do dano da Cartilha"
    : ns.length ? "não é dano da Cartilha" : "fora da Cartilha";
  return `<div class="lista-linha"><button class="lista-item marcada" data-dano="${esc(t)}" aria-pressed="true"><span class="nome">✓ ${esc(t)}</span>${det
      ? `<br><span class="detalhe">${esc(det)}</span>` : ""}</button>${x?.pag
      ? `<button class="ver" data-ver="${x.id}" aria-label="Ver ${esc(x.nome)} na Cartilha">📖<br>${esc(rotuloPaginas(x))}</button>` : ""}</div>`;
}
/* lista de danos da Cartilha do elemento (usuário, 04/11/2026: a tela do dano não pode ficar grande): os principais —
 * os da vistoria anterior e os mais comuns na família, do exportar_app.py (cartilha.principais) — e os demais em "Ver
 * mais", com o número dos escondidos. Na foto de dano, `marcados` são os nomes marcados: ficam sempre à vista, e os de
 * fora da lista vêm primeiro. */
function htmlListaCartilha(el, verMais, marcados = null, noTopo = []) {
  // `noTopo`: textos dos danos que o elemento já tem, mostrados antes desta lista (0.9.0). Os de mesmo nome saem daqui, e
  // os da Cartilha citados neles passam para o "Ver mais"
  const ls = cartilhaLista(el).filter(x => !noTopo.includes(x.nome)), m = (marcados || []).filter(t => !noTopo.includes(t));
  const citados = noTopo.flatMap(t => cartilhaAchar(t, el).map(x => x.id));
  const ids = (el.cartilha?.principais || ls.map(x => x.id)).filter(id => !citados.includes(id));
  const principais = ids.map(i => ls.find(x => x.id === i)).filter(Boolean), outros = ls.filter(x => !ids.includes(x.id));
  const marca = x => marcados ? m.includes(x.nome) : null;
  const escondidos = outros.filter(x => !m.includes(x.nome));
  const topo = verMais ? principais : [...principais, ...outros.filter(x => m.includes(x.nome))];
  return `<p class="suave">${noTopo.length ? "Outro dano: " : outros.length ? "Principais danos deste elemento: os da vistoria anterior e os mais comuns nesta família. " : ""}${
      marcados ? `${noTopo.length ? "toque" : "Toque"} para marcar (pode ser mais de um)` : "Toque no dano para registrar"}; 📖 mostra a página da Cartilha com as fotos de cada EC.</p>`
    + m.filter(t => !ls.some(x => x.nome === t)).map(t => itemAvulso(t, el)).join("")
    + (topo.map(x => itemCartilha(x, el, marca(x))).join("") || (noTopo.length ? "" : `<div class="vazio">Nenhum dano da Cartilha na lista deste elemento.</div>`))
    + (verMais && outros.length ? `<p class="suave" style="margin:14px 0 8px"><b>Demais danos da Cartilha (${outros.length})</b></p>`
      + outros.map(x => itemCartilha(x, el, marca(x))).join("") : "")
    + (verMais && outros.length ? `<div class="botoes" style="margin-bottom:8px"><button class="botao secundario" data-mais="1">Ver menos</button></div>`
      : escondidos.length ? `<div class="botoes" style="margin-bottom:8px"><button class="botao secundario" data-mais="1">Ver mais (${escondidos.length} danos da Cartilha)</button></div>` : "");
}
/* texto escrito à mão: em qual dano da Cartilha ele cai (ou o aviso que vale), enquanto se escreve */
function htmlTextoCartilha(texto, el) {
  if (!el || !cartilha() || !texto.trim()) return "";
  const es = cartilhaAchar(texto, el), ns = cartilhaNaoDano(texto, el);
  const aviso = ns.length ? `<p style="color:var(--alerta)">⚠ ${esc(cartilhaCampo(ns[0].aviso))}</p>` : "";
  return es.length ? `<p style="color:var(--ok)">✔ Na Cartilha: ${es.map(x => `<b>${esc(x.nome)}</b>${x.pag
      ? `<button class="ver-mini" data-ver="${x.id}" aria-label="Ver ${esc(x.nome)} na Cartilha">📖</button>` : ""}`).join("; ")}</p>${aviso}`
    : aviso || `<p class="suave">Fora da Cartilha: o app aceita o texto, mas não confere o EC.</p>`;
}
/* "+ Dano sem foto" com a Cartilha: a lista do elemento numa janela (o 📖 abre a página por cima dela). Devolve o nome
 * do dano escolhido, "" para escrever outro ou null (cancelou). */
function escolherDanoCartilha(el) {
  return new Promise(ok => {
    let verMais = false;
    const j = document.createElement("div");
    j.className = "janela";
    const desenhar = () => {
      const topo = j.firstElementChild?.scrollTop || 0;   // "Ver mais" fica onde estava
      j.innerHTML = `<div class="cartao" role="dialog" aria-modal="true"><h3>Dano sem foto</h3>${htmlListaCartilha(el, verMais)}
        <button class="botao secundario" data-outro="1">Outro dano (escrever)</button>
        <button class="botao" data-cancelar="1">Cancelar</button></div>`;
      j.firstElementChild.scrollTop = topo;
    };
    const fim = val => { j.remove(); ok(val); };
    j.onclick = ev => {
      if (ev.target.closest("[data-ver]")) return;
      const b = ev.target.closest("button");
      if (ev.target === j || b?.dataset.cancelar) return fim(null);
      if (!b) return;
      if (b.dataset.mais) { verMais = !verMais; return desenhar(); }
      fim(b.dataset.outro ? "" : b.dataset.dano);
    };
    desenhar();
    document.body.appendChild(j);
  });
}

/* página da Cartilha em tela cheia ("Ver na Cartilha", usuário, 04/11/2026): a página do dano, com as fotos de exemplo
 * de cada EC; ‹ › folheia a Cartilha e tocar na imagem amplia. As páginas 16 a 64 vão com o app (cartilha/pNN.jpg, do
 * ferramentas\cartilha_imagens.py) e ficam guardadas no aparelho (baixarCartilha). O "voltar" do celular fecha a
 * página, não a tela. */
const PAGINAS_CARTILHA = Array.from({ length: 49 }, (_, i) => 16 + i);
const CACHE_CARTILHA = "cartilha-ipr-2025";   // o mesmo do sw.js
const imagemPagina = p => `cartilha/p${pad(p)}.jpg`;
const paginasDe = x => x?.pag ? [x.pag, ...(cartilha()?.paginas_ver?.[x.id] || [])] : [];
const rotuloPaginas = x => `p. ${paginasDe(x).join(" e ")}`;
let visor = null;   // { x, p } enquanto a página está aberta

function verCartilha(id) {
  const x = cartilha()?.danos.find(y => y.id === id);
  if (!paginasDe(x).length) return;
  if (!visor) history.pushState({ cartilha: true }, "");
  visor = { x, p: paginasDe(x)[0] };
  mostrarPagina();
}
function mostrarPagina() {
  const { x, p } = visor, i = PAGINAS_CARTILHA.indexOf(p), doDano = paginasDe(x).includes(p);
  let t = $(".cartilha-tela");
  if (!t) {
    t = document.createElement("div");
    t.className = "cartilha-tela";
    t.setAttribute("role", "dialog");
    t.setAttribute("aria-modal", "true");
    document.body.appendChild(t);
    document.body.style.overflow = "hidden";
  }
  t.classList.remove("ampliada");
  const falta = `<div class="falta">A imagem da p. ${p} não está no aparelho. As páginas da Cartilha são baixadas quando o app abre com internet.</div>`;
  t.innerHTML = `<div class="barra">
      <button data-ir="-1" ${i <= 0 ? "disabled" : ""} aria-label="Página anterior">‹</button>
      <b>${doDano ? esc(x.nome) : "Cartilha de Bolso"}<small>Cartilha p. ${p}${doDano && x.criterio === "equipe" ? " · dano parecido (a Cartilha não traz este)" : ""}</small></b>
      <button data-ir="1" ${i < 0 || i >= PAGINAS_CARTILHA.length - 1 ? "disabled" : ""} aria-label="Próxima página">›</button>
      <button data-fechar aria-label="Fechar">✕</button>
    </div>
    <div class="pagina">${i < 0 ? falta : `<img src="${imagemPagina(p)}" alt="Cartilha de Bolso, p. ${p}">`}</div>
    <div class="dica">Toque na página para ampliar · ‹ › folheia a Cartilha</div>`;
  const img = t.querySelector("img");
  if (img) {
    img.onclick = () => t.classList.toggle("ampliada");
    img.onerror = () => { t.querySelector(".pagina").innerHTML = falta; };
  }
  t.querySelectorAll("[data-ir]").forEach(b => { b.onclick = () => { visor.p = PAGINAS_CARTILHA[i + Number(b.dataset.ir)]; mostrarPagina(); }; });
  t.querySelector("[data-fechar]").onclick = () => history.back();
  [PAGINAS_CARTILHA[i - 1], PAGINAS_CARTILHA[i + 1]].forEach(q => { if (q) new Image().src = imagemPagina(q); });   // folhear sem espera
}
function fecharCartilha() {
  $(".cartilha-tela")?.remove();
  document.body.style.overflow = "";
  visor = null;
}
window.addEventListener("popstate", () => { if (visor) fecharCartilha(); });
document.addEventListener("keydown", ev => { if (visor && ev.key === "Escape") history.back(); });
// o 📖 (data-ver), em qualquer tela ou janela, abre a página do dano
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-ver]");
  if (b) { ev.preventDefault(); verCartilha(b.dataset.ver); }
});

/* páginas da Cartilha no aparelho, para o 📖 funcionar sem sinal: as que faltam são baixadas em segundo plano quando o
 * app abre com internet (5,6 MB na primeira vez), num cache à parte que não se perde a cada versão nova do app.
 * Devolve quantas estão guardadas (null se o navegador não guarda). */
async function faltamCartilha(c) {
  const faltam = [];
  for (const p of PAGINAS_CARTILHA) if (!(await c.match(imagemPagina(p), { ignoreVary: true }))) faltam.push(p);
  return faltam;
}
async function baixarCartilha() {
  if (!cartilha() || !("caches" in window)) return null;
  if (!baixarCartilha.indo) baixarCartilha.indo = (async () => {
    const c = await caches.open(CACHE_CARTILHA);
    const faltam = await faltamCartilha(c);
    let n = PAGINAS_CARTILHA.length - faltam.length;
    for (const p of faltam) {
      try {
        const r = await fetch(imagemPagina(p));
        if (!r.ok) break;
        await c.put(imagemPagina(p), r);
        n++;
      } catch (e) { break; }   // sem rede: as que faltam vêm na próxima vez
    }
    return n;
  })().finally(() => { baixarCartilha.indo = null; });
  return baixarCartilha.indo;
}
const textoCartilha = n => n == null ? "Páginas: este navegador não as guarda no aparelho; o 📖 precisa de internet."
  : n >= PAGINAS_CARTILHA.length ? `Páginas: as ${PAGINAS_CARTILHA.length} estão no aparelho (o 📖 funciona sem sinal).`
  : `Páginas: ${n} de ${PAGINAS_CARTILHA.length} no aparelho. As que faltam baixam sozinhas quando o app abre com internet (5,6 MB ao todo).`;

/* ---------- fotos de dano ---------- */
// tipos de dano por tipo de elemento (termos da planilha de patologias da equipe; o usuário pediu a lista filtrada
// pelo elemento escolhido, com "ver todos" e "outro dano" escrito à mão). Desde a 0.8.0, só para pacote sem a Cartilha.
const CONCRETO = ["Fissuras", "Trincas", "Armadura exposta", "Corrosão de armadura", "Desagregação", "Desplacamento",
  "Lixiviação/eflorescência", "Infiltração/umidade", "Manchas", "Carbonatação", "Ninhos de concretagem", "Sujidade",
  "Vegetação", "Pichação"];
const DANOS_POR_TIPO = {
  concreto_super: [...CONCRETO, "Colisão"],
  concreto_meso: [...CONCRETO, "Colisão", "Erosão", "Solapamento/fundação exposta", "Recalque"],
  aparelho: ["Deformação excessiva", "Rasgos/fissuras no neoprene", "Deslocamento/fora de posição", "Ausência do aparelho",
    "Corrosão das chapas", "Sujidade/obstrução"],
  junta: ["Junta danificada", "Vedação ausente ou rompida", "Obstrução/acúmulo de detritos", "Degrau/desnível", "Infiltração/umidade"],
  pavimento: ["Desgaste", "Panelas/buracos", "Trincas", "Fissuras", "Remendos", "Afundamento", "Obstrução de drenos/buzinotes",
    "Acúmulo de água"],
  protecao: ["Guarda-corpo danificado", "Ausência de trechos", "Fissuras", "Armadura exposta", "Desagregação", "Desplacamento",
    "Corrosão", "Colisão", "Sujidade", "Vegetação", "Pichação"],
  acesso: ["Erosão", "Recalque/degrau na transição", "Defensa danificada/ausente", "Sinalização deficiente", "Trincas no pavimento",
    "Obstrução de drenagem", "Vegetação"],
  madeira: ["Apodrecimento", "Ataque de cupins/insetos", "Fissuras/rachaduras", "Peças soltas ou faltando", "Desgaste", "Umidade", "Fungos"],
  metalico: ["Corrosão", "Perda de seção", "Pintura deteriorada", "Deformação/amassamento", "Ligações/parafusos soltos", "Colisão", "Sujidade"],
  drenagem: ["Obstruído/entupido", "Danificado/quebrado", "Ausente", "Tubo curto (água escorre na estrutura)",
    "Manchas/infiltração no entorno", "Vegetação"],
};
const NOME_TIPO = { concreto_super: "superestrutura de concreto", concreto_meso: "meso/infraestrutura de concreto",
  aparelho: "aparelho de apoio", junta: "junta", pavimento: "pavimento", protecao: "guarda-corpo, barreira e calçada",
  acesso: "acesso/aterro", madeira: "madeira", metalico: "elemento metálico", drenagem: "buzinote/dreno" };
const DANOS = [...new Set(Object.values(DANOS_POR_TIPO).flat())];   // todos ("ver todos")

/* tipo do elemento: vem calculado no pacote (exportar_app.py, comum.tipo_elemento — regra única, desde a 0.7.0);
 * a regra abaixo só vale para pacotes antigos, sem o campo "tipo" */
function tipoElemento(e) {
  if (e.tipo) return e.tipo;
  const c = e.elemento.replace(/\d.*$/, ""), d = (e.detalhe || "").toUpperCase();
  if (/^DR$/.test(c) || /BUZINOTE|DRENO/.test(d)) return "drenagem";
  if (/MADEIRA/.test(d)) return "madeira";
  if (/^J$/.test(c) || /JUNTA/.test(d)) return "junta";
  // descrição antes do código: há "NEW JERSEY LD/LE" com código N (que seria neoprene)
  if (/GUARDA|NEW JERSEY|BARREIRA|CAL[ÇC]ADA|PASSARELA|RODEIRO|DEFENSA/.test(d)) return "protecao";
  if (/^N$/.test(c) || /NEOPRENE|APARELHO/.test(d)) return "aparelho";
  if (/^PV$/.test(c) || /PAVIMENTO/.test(d)) return "pavimento";
  if (/^(G|GC|GR|BR|NJ|CC|PP)$/.test(c)) return "protecao";
  if (/ATERRO|ACESSO|TRANSI/.test(d) || e.regiao === "Transição") return "acesso";
  if (/MET[ÁA]LIC|\bA[ÇC]O\b/.test(d)) return "metalico";
  if (/^(P|VT|B|BL|E|M|VB|R)$/.test(c) || e.regiao === "Mesoestrutura" || e.regiao === "Infraestrutura") return "concreto_meso";
  return "concreto_super";
}
const REGIOES = ["Superestrutura", "Mesoestrutura", "Infraestrutura", "Transição"];
const chaveEl = e => `${e.elemento}|${e.tramo}`;
/* elemento de um registro (foto ou avaliação): pela posição na lista da ficha (há códigos repetidos no mesmo tramo,
 * ex.: T1 a T3 de cada viga do Córrego Aroeira) ou, em registros antigos, por código + tramo */
const elDoRegistro = (o, d) => (d.indice != null && o.elementos[d.indice]) || o.elementos.find(e => e.elemento === d.elemento && e.tramo === d.tramo) || null;
/* nome do elemento para listas: "T1 – TRANSVERSINA (tramo 2)"; códigos repetidos ganham a ordem ("2º T1") */
function nomesElementos(o) {
  const vezes = {}, multi = o.tramos.length > 1;
  const total = o.elementos.reduce((m, e) => (m[chaveEl(e)] = (m[chaveEl(e)] || 0) + 1, m), {});
  return o.elementos.map(e => {
    const k = chaveEl(e), n = (vezes[k] = (vezes[k] || 0) + 1);
    return `${total[k] > 1 ? `${n}º ` : ""}${e.elemento} – ${e.detalhe || ""}${multi ? ` (tramo ${e.tramo})` : ""}`;
  });
}

function tramoDe(o, x) {
  let acum = 0;
  for (const t of o.tramos) { acum += t.extensao_m || 0; if (x < acum) return t.numero; }
  return o.tramos.length ? o.tramos[o.tramos.length - 1].numero : 1;
}
function centroTramo(o, numero) {
  let acum = 0;
  for (const t of o.tramos) { if (t.numero === numero) return acum + (t.extensao_m || 0) / 2; acum += t.extensao_m || 0; }
  return acum / 2;
}

/* elementos sugeridos para um dano visto numa foto do roteiro: os códigos citados na legenda (ex.: "APOIO 1: P1 E P2")
 * e, se a foto é de um tramo, a laje, as longarinas e as transversinas dele */
function sugestoes(o, r) {
  if (!r) return [];
  const t = tramoDe(o, Math.max(0, r.x));
  const lista = [];
  for (const c of new Set(`${r.legenda} ${r.elemento || ""}`.match(/\b[A-Z]{1,3}\d+\b/g) || [])) {
    const es = o.elementos.filter(e => e.elemento === c);
    if (es.length) lista.push(es.find(e => e.tramo === t) || es[0]);
  }
  const m = /TRAMO (\d+)/.exec(r.legenda);
  if (m) lista.push(...o.elementos.filter(e => e.tramo === Number(m[1]) && /^(L|V|T)\d+$/.test(e.elemento)));
  const vistos = new Set();
  return lista.filter(e => !vistos.has(chaveEl(e)) && vistos.add(chaveEl(e))).slice(0, 10);
}

/* legenda automática: "PILAR EM COLUNAS DE CONCRETO ARMADO (P1, TRAMO 1): ARMADURA EXPOSTA E CORROSÃO – FACE DO LD";
 * foto extra (vista complementar, sem dano): "VISTA COMPLEMENTAR – PILAR EM COLUNAS DE CONCRETO ARMADO (P1, TRAMO 1)" */
function montarLegenda(o, el, danos, onde, extra = false) {
  const tramo = el && o.tramos.length > 1 && el.tramo ? `, TRAMO ${el.tramo}` : "";
  const nome = el ? `${el.detalhe ? `${el.detalhe.toUpperCase()} ` : ""}(${el.elemento}${tramo})` : "";
  if (extra) return `VISTA COMPLEMENTAR${nome ? ` – ${nome}` : ""}`;
  if (!el) return "";
  const d = [...new Set(danos.map(x => nomeDano(x).toUpperCase()))];
  const lista = d.length > 1 ? `${d.slice(0, -1).join(", ")} E ${d[d.length - 1]}` : d.join("");
  return `${nome}${lista ? `: ${lista}` : ""}` + (onde.trim() ? ` – ${onde.trim().toUpperCase()}` : "");
}

const ehExtra = d => d.tipo === "extra";
const danoCompleto = d => d.posicao_marcada && (ehExtra(d) ? !!d.legenda : d.elemento && (d.danos?.length || d.legenda));

async function telaDanos(vid) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Fotos de dano e extras", `${o.item}. ${o.nome}`, `#/vistoria/${enc(vid)}`);
  const danos = v.fotos.filter(f => f.dano).sort((a, b) => a.n - b.n);
  const minis = await Promise.all(danos.map(d => BD.ler("fotos", `${vid}#D${d.dano}`)));
  const nExtras = danos.filter(ehExtra).length;
  $("#tela").innerHTML = `
    <div class="opcoes" style="margin-top:12px">
      <a class="botao" href="#/dano/${enc(vid)}/novo">+ Foto de dano</a>
      <a class="botao secundario" href="#/extra/${enc(vid)}/novo">+ Foto extra</a>
    </div>
    <p class="suave">Durante o roteiro, use "+ Dano aqui" ou "+ Foto extra aqui" na própria foto do roteiro — a foto
      fica logo depois dela no relatório. Aqui ficam também as tiradas fora do roteiro (vão para o fim).</p>
    <h2>${danos.length - nExtras} foto(s) de dano${nExtras ? ` · ${nExtras} extra(s)` : ""}</h2>
    ${danos.map((d, j) => `
      <a class="lista-item linha" href="#/dano/${enc(vid)}/${d.dano}" style="align-items:center">
        <img src="${minis[j]?.miniatura || ""}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:6px;flex:none">
        <span style="flex:1;min-width:0"><span class="nome" style="font-size:.92rem">F${pad(d.n)} · ${esc(d.legenda || "(sem legenda)")}</span>
          <span class="detalhe" style="display:block">${ehExtra(d) ? "foto extra · " : ""}${d.perto_de != null ? `junto à foto R${pad(d.perto_de)} do roteiro` : "fora do roteiro"}</span></span>
        <span class="selo ${danoCompleto(d) ? "ok" : "alerta"}">${danoCompleto(d) ? "✓" : "falta dado"}</span></a>`).join("")
      || `<div class="vazio">Nenhuma foto de dano ou extra ainda.</div>`}`;
}

/* uma foto de dano: elemento, foto, posição e direção no croqui (dois toques), danos e legenda.
 * Antes da foto, o que for preenchido fica só na tela; depois da foto, cada mudança é gravada na hora. */
async function telaDano(vid, kArg, pertoArg, extraNovo = false, elArg = null, tipoArg = null) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  const k = kArg === "novo" ? null : Number(kArg);
  const reg = k ? v.fotos.find(f => f.dano === k) : null;
  if (k && !reg) { location.hash = `#/danos/${enc(vid)}`; return; }
  // foto extra: vista complementar sem dano (elemento opcional, legenda livre)
  const extra = reg ? ehExtra(reg) : extraNovo;
  const oQue = extra ? "foto extra" : "foto de dano";
  const perto = reg ? reg.perto_de : pertoArg;
  const r = perto != null ? o.roteiro.find(x => x.n === perto) : null, rp = r && naPosicao(v, r);
  // volta para onde veio: a avaliação do elemento (quando aberta por ela, mesmo que a foto tenha sido tirada junto a
  // uma foto do roteiro — campo, 15/10/2026), a foto do roteiro ou a lista de fotos de dano
  const voltar = elArg != null ? `#/elemento/${enc(vid)}/${elArg}` : r ? `#/foto/${enc(vid)}/${r.n}` : `#/danos/${enc(vid)}`;
  cabecalho(reg ? `${extra ? "Foto extra" : "Foto de dano"} F${pad(reg.n)}` : `Nova ${oQue}`,
    `${r ? `junto à R${pad(r.n)} · ` : ""}${o.item}. ${o.nome}`, voltar);
  GPS.iniciar();
  Bussola.iniciar();
  const foto = k ? await BD.ler("fotos", `${vid}#D${k}`) : null;
  const sug = sugestoes(o, r);
  const jAnt = /^ant:\d+$/.test(tipoArg || "") ? Number(tipoArg.slice(4)) : null;   // o dano da anterior que se vai fotografar
  const f = {
    el: reg ? elDoRegistro(o, reg) : elArg != null ? o.elementos[elArg] || null : sug.length === 1 ? sug[0] : null,
    danos: reg?.danos ? [...reg.danos] : tipoArg && jAnt == null ? [tipoArg] : [], onde: reg?.onde || "", obs: reg?.obs || "",
    legenda: reg?.legenda || "", editada: !!reg?.legenda_editada,
    // posição: a gravada; se não, a da foto do roteiro em que o dano foi visto (já aceita, pode remarcar)
    x: reg ? reg.x : r ? rp.x : null, y: reg ? reg.y : r ? rp.y : 0.5, direcao: reg ? reg.direcao : r ? rp.direcao : null,
    semDirecao: reg ? !!reg.sem_direcao : !!r && rp.direcao == null, verTodos: false,
    reativar: [],   // tipos marcados agora na foto que tinham sido removidos na avaliação do elemento
    anteriores: new Set(jAnt != null && !reg ? [jAnt] : []),   // danos da vistoria anterior marcados agora, que ainda não estão na avaliação (posição lá)
  };
  let avLocal = null;   // avaliação do elemento da foto (só para mostrar a seção 5; grava-se campo a campo)
  let marcarFaltas = false;   // depois de tentar concluir com campo obrigatório vazio: campos vazios em vermelho
  let modo =(reg ? reg.posicao_marcada : !!r) ? "pronto" : "posicao";
  // a legenda leva a localização dos danos (seção 5); o campo "Onde no elemento" saiu em 15/10/2026 (usuário) e
  // só as fotos antigas ainda o têm (f.onde), usado quando não há localização
  const iEl = () => f.el ? o.elementos.indexOf(f.el) : -1;
  const dsAnt = () => f.el ? danosAnteriores(anteriorDe(o, iEl())) : [];
  // avaliação do elemento da foto: a desta tela ou, antes da primeira gravação, a da vistoria
  const avAtual = () => { const i = iEl(); return i < 0 ? null : avLocal?.indice === i ? avLocal : avaliacaoDe(v, o, i) || null; };
  const ondeLegenda = () => {
    const a = avAtual(), ds = dsAnt();
    const locs = [...new Set([...f.danos.map(t => a?.danos.find(d => d.tipo === t)?.localizacao), ...[...f.anteriores].map(j => ds[j]?.localizacao)].filter(Boolean))];
    return locs.length ? locs.join("; ") : f.onde;
  };
  const danosLegenda = () => { const ds = dsAnt(); return [...f.danos, ...[...f.anteriores].map(j => ds[j]?.dano).filter(Boolean)]; };
  const legendaAtual = () => f.editada ? f.legenda : montarLegenda(o, f.el, danosLegenda(), ondeLegenda(), extra);
  /* o que o elemento já tem, para ligar a foto à linha certa, com os dados já preenchidos (0.9.0): as linhas da avaliação
   * (da anterior, de outra foto ou sem foto) e os danos da vistoria anterior ainda sem resposta */
  const jaTem = () => {
    const a = avAtual(), ds = dsAnt();
    return [
      ...(a?.danos || []).filter(d => d.tipo && (d.origem !== "foto" || (d.fotos || []).some(x => x !== k)))
        .map(d => ({ tipo: d.tipo, dano: d.dano || nomeDano(d.tipo), det: descricaoDano(d), anterior: d.anterior != null || d.origem === "anterior", marcado: f.danos.includes(d.tipo) })),
      ...ds.map((dd, j) => ({ j, dano: dd.dano, det: descricaoDano(dd), anterior: true, marcado: f.anteriores.has(j) }))
        .filter(x => !a?.anteriores?.[x.j] && !linhaDaAnterior(a, ds, x.j)),
    ];
  };
  // os danos da anterior marcados na foto entram na avaliação do elemento já preenchidos: a foto mostra que continuam lá
  const trazerAnteriores = vv => {
    const ds = dsAnt();
    for (const j of f.anteriores) {
      const linha = linhaDaAnterior(responderAnterior(vv, o, iEl(), j, "permanece", true), ds, j);
      if (linha?.tipo && !f.danos.includes(linha.tipo)) f.danos = [...f.danos, linha.tipo];
    }
    f.anteriores.clear();
  };
  const campos = () => ({
    tipo: extra ? "extra" : "dano",
    perto_de: perto ?? null, elemento: f.el ? f.el.elemento : null, tramo: f.el ? f.el.tramo : null,
    indice: f.el ? o.elementos.indexOf(f.el) : null,
    danos: f.danos, onde: f.onde.trim(), legenda: legendaAtual(), legenda_editada: f.editada, obs: f.obs.trim(),
    x: f.x, y: f.y, direcao: f.semDirecao ? null : f.direcao, sem_direcao: f.semDirecao, posicao_marcada: modo === "pronto",
  });
  let imgFoto = null;
  let fila = Promise.resolve();
  const gravar = () => {
    if (!k) return Promise.resolve();
    fila = fila.then(async () => {
      const vv = await BD.ler("vistorias", vid);
      const rr = vv.fotos.find(x => x.dano === k);
      if (!rr) return;
      if (!extra) {   // cada tipo de dano marcado é uma linha da avaliação do elemento (seção 5)
        trazerAnteriores(vv);
        const a = ligarFotoAvaliacao(vv, o, k, f.el, f.danos, f.onde, f.reativar);
        f.reativar = [];
        avLocal = a ? JSON.parse(JSON.stringify(a)) : null;
      }
      Object.assign(rr, campos());   // depois da avaliação: a legenda leva a localização dos danos
      renumerar(vv, o);
      vv.atualizado_em = new Date().toISOString();
      await BD.gravar("vistorias", vv);
    }).catch(e => { console.error(e); avisar("Não foi possível gravar: " + e.message, 5000); });
    return fila;
  };
  // seção 5: um campo da linha do dano (tipo) na avaliação do elemento, gravado direto lá
  const alterarLinha = (tipo, campo, valor) => {
    const l = avLocal?.danos.find(d => d.tipo === tipo);
    if (l) l[campo] = valor;
    fila = fila.then(async () => {
      const vv = await BD.ler("vistorias", vid);
      const i = f.el ? o.elementos.indexOf(f.el) : -1;
      const a = i >= 0 ? avaliacaoDe(vv, o, i) : null;
      const d = a?.danos.find(x => x.tipo === tipo);
      if (!d) return;
      d[campo] = valor;
      if (campo === "quant") igualarBuzinotes(f.el, a, true);
      revisarRespostas(a, o, i);
      a.atualizado_em = vv.atualizado_em = new Date().toISOString();
      await BD.gravar("vistorias", vv);
    }).catch(e => { console.error(e); avisar("Não foi possível gravar: " + e.message, 5000); });
    return fila;
  };

  const multiTramo = o.tramos.length > 1;
  const nomes = nomesElementos(o);
  const ch = e => String(o.elementos.indexOf(e));   // chave do elemento: posição na lista da ficha
  const nomeEl = e => nomes[o.elementos.indexOf(e)];
  const porRegiao = [...REGIOES, null].map(rg => [rg, o.elementos.filter(e => rg ? e.regiao === rg : !REGIOES.includes(e.regiao))])
    .filter(([, es]) => es.length);
  $("#tela").innerHTML = `
    ${r ? `<div class="cartao"><p class="suave">${extra ? "Foto extra junto à" : "Dano visto na"} foto do roteiro:</p><p><b>R${pad(r.n)}</b> · ${esc(nomeFoto(r))}</p></div>` : ""}
    <h2>1. Elemento${extra ? " (opcional)" : ""}</h2>
    ${sug.length ? `<div class="fichas" id="sug">${sug.map(e => `
      <label><input type="radio" name="sug" value="${ch(e)}" ${f.el === e ? "checked" : ""}><span>${esc(e.elemento)}${multiTramo ? ` · T${e.tramo}` : ""}</span></label>`).join("")}</div>
      <p class="suave">Ou escolha na lista completa:</p>` : ""}
    <select id="el-todos">
      <option value="">${sug.length ? "Outro elemento…" : "Escolha o elemento…"}</option>
      ${porRegiao.map(([rg, es]) => `<optgroup label="${esc(rg || "Outros")}">${es.map(e =>
        `<option value="${ch(e)}" ${f.el === e && !sug.includes(e) ? "selected" : ""}>${esc(nomeEl(e))}</option>`).join("")}</optgroup>`).join("")}
    </select>
    <h2>2. Foto</h2>
    <div id="gps"></div>
    ${foto ? `<div class="cartao"><img id="foto-vista" src="${Urls.nova(foto.blob)}" alt="Foto do dano" style="width:100%;border-radius:8px">
      <p class="suave">${infoFoto(reg)}</p></div>` : ""}
    <div class="botoes"><label class="botao ${foto ? "secundario" : ""}">${foto ? "Refazer foto" : extra ? "Tirar foto extra" : "Tirar foto do dano"}
      <input id="camera" type="file" accept="image/*" capture="environment" hidden></label></div>
    <h2>3. Posição e direção no croqui</h2>
    <div class="cartao"><p id="instr"></p><div id="croqui"></div>
      <div class="opcoes" style="margin-top:10px">
        <button id="remarcar" class="botao secundario">Marcar de novo</button>
        <button id="semdir" class="botao secundario"></button>
      </div></div>
    ${extra ? "" : `<h2>4. Dano</h2>
    <div id="anterior-el"></div>
    <div id="ja-tem"></div>
    <p class="suave" id="danos-tipo"></p>
    <div class="${cartilha() ? "" : "fichas"}" id="danos"></div>
    <button id="ver-todos" class="botao secundario" style="min-height:40px;padding:6px 14px;width:auto;font-size:.9rem"></button>
    <div class="linha" style="margin-top:10px">
      <input id="outro" type="text" placeholder="Outro dano…">
      <button id="add-outro" class="botao" style="width:auto;min-height:48px;padding:8px 14px">Adicionar</button>
    </div>
    <div id="outro-res"></div>
    <h2>5. Avaliação do dano</h2>
    <div id="aval"></div>`}
    <label class="campo"><span>${extra ? "4. Descrição" : "Descrição"} da foto (legenda do relatório)</span>
      <textarea id="legenda" rows="3"></textarea></label>
    <div class="botoes" style="margin-top:0"><button id="leg-auto" class="botao secundario">Voltar à descrição automática</button></div>
    <label class="campo"><span>Observação (opcional)</span>
      <textarea id="obs" rows="2" placeholder="Ex.: dano visto só da margem LE">${esc(f.obs)}</textarea></label>
    <div class="botoes">
      <button id="concluir" class="botao">Concluir</button>
      ${reg ? `<button id="excluir" class="botao perigo">Excluir ${oQue}</button>` : ""}
    </div>`;

  imgFoto = $("#foto-vista");
  // o que a vistoria anterior dizia deste elemento, fechado, para não alongar a tela (0.9.0)
  const desenharAnterior = () => {
    const cx = $("#anterior-el");
    if (!cx) return;
    cx.innerHTML = f.el ? htmlAnterior(o, o.elementos.indexOf(f.el)) : "";
    porFotosAnteriores(o, cx);
  };
  const desenharLegenda = () => {
    $("#legenda").value = legendaAtual();
    $("#leg-auto").hidden = !f.editada;
  };
  const escolher = chave => {
    // os danos marcados que eram do elemento de antes não vão para o novo (a não ser que ele tenha o mesmo)
    const deAntes = new Set(jaTem().map(x => x.tipo).filter(Boolean));
    f.el = o.elementos[Number(chave)] || null;
    f.anteriores.clear();
    const deAgora = new Set(jaTem().map(x => x.tipo));
    f.danos = f.danos.filter(t => !deAntes.has(t) || deAgora.has(t));
    if (f.el && f.x == null) { f.x = centroTramo(o, f.el.tramo); f.y = 0.5; }   // sugestão: meio do tramo
    document.querySelectorAll("#sug input").forEach(i => { i.checked = !!f.el && i.value === chave; });
    $("#el-todos").value = f.el && !sug.includes(f.el) ? chave : "";
    f.verTodos = false;
    desenharAnterior(); desenharDanos(); desenharLegenda(); desenharCroqui(); gravar().then(depoisDeGravar);
    if ($("#outro")?.value) $("#outro-res").innerHTML = htmlTextoCartilha($("#outro").value, f.el);
  };
  // danos: só os do tipo do elemento escolhido (ou todos, a pedido), mais os já marcados e os escritos à mão. Com a
  // Cartilha (0.8.0), a lista dela para o elemento: os principais e o resto em "Ver mais" (toque no item marca/desmarca)
  const desenharDanos = () => {
    if (extra) return;
    const topo = jaTem(), noTopo = topo.flatMap(x => [x.tipo, x.dano]).filter(Boolean);
    $("#ja-tem").innerHTML = topo.length ? `<p class="suave">Este elemento já tem ${topo.length > 1 ? "estes danos. Toque se a foto for de um deles" : "este dano. Toque se a foto for dele"}: os dados já vêm preenchidos.</p>`
      + topo.map(x => `<div class="lista-linha"><button class="lista-item${x.marcado ? " marcada" : ""}" ${x.j != null ? `data-antj="${x.j}"` : `data-dano="${esc(x.tipo)}"`} aria-pressed="${x.marcado}">
        <span class="nome">${x.marcado ? "✓ " : ""}${esc(x.dano)}</span><br><span class="detalhe">${[x.anterior ? `<b style="color:var(--azul)">da vistoria anterior</b>` : "", esc(x.det)].filter(Boolean).join(" · ")}</span></button></div>`).join("") : "";
    if (cartilha()) {
      $("#ver-todos").hidden = true;
      $("#danos-tipo").hidden = !!f.el;
      $("#danos-tipo").textContent = "Escolha o elemento para ver os danos da Cartilha dele.";
      $("#danos").innerHTML = f.el ? htmlListaCartilha(f.el, f.verTodos, f.danos, noTopo) : f.danos.map(t => itemAvulso(t, null)).join("");
      return;
    }
    const tipo = f.el ? tipoElemento(f.el) : null;
    const lista = [...new Set([...(!tipo || f.verTodos ? DANOS : DANOS_POR_TIPO[tipo]), ...f.danos])].filter(t => !noTopo.includes(t));
    $("#danos").innerHTML = lista.map(d => `
      <label><input type="checkbox" value="${esc(d)}" ${f.danos.includes(d) ? "checked" : ""}><span>${esc(d)}</span></label>`).join("");
    $("#danos-tipo").textContent = !tipo ? "Escolha o elemento para ver só os danos do tipo dele."
      : f.verTodos ? "Mostrando todos os tipos de dano." : `Danos de ${NOME_TIPO[tipo]}:`;
    $("#ver-todos").hidden = !tipo;
    $("#ver-todos").textContent = f.verTodos && tipo ? `Mostrar só os de ${NOME_TIPO[tipo]}` : "Ver todos os tipos de dano";
    document.querySelectorAll("#danos input").forEach(i => {
      i.onchange = () => {
        f.danos = i.checked ? [...f.danos, i.value] : f.danos.filter(x => x !== i.value);
        if (i.checked) f.reativar.push(i.value);
        desenharLegenda(); gravar().then(desenharAval);
      };
    });
  };
  const depoisDeGravar = () => { desenharDanos(); desenharAval(); };
  // 5. avaliação do dano: os mesmos campos da avaliação do elemento (usuário, 15/10/2026: é mais fácil preencher na
  // hora da foto), um cartão por tipo de dano marcado; tudo é gravado na avaliação do elemento (a nota fica lá)
  const desenharAval = () => {
    const caixa = $("#aval");
    if (extra || !caixa) return;
    desenharLegenda();   // a legenda leva a localização dos danos
    if (!k) { caixa.innerHTML = `<p class="suave">Tire a foto para preencher quantidade, extensão e EC do dano.</p>`; return; }
    if (!f.el || !f.danos.length) { caixa.innerHTML = `<p class="suave">Escolha o elemento e marque o dano para preencher quantidade, extensão e EC.</p>`; return; }
    const linhas = f.danos.map(t => avLocal?.danos.find(d => d.tipo === t)).filter(Boolean);
    const fora = f.danos.filter(t => !linhas.some(d => d.tipo === t));
    const mf = marcarFaltas;
    caixa.innerHTML = `<p class="suave">Os mesmos campos da avaliação do ${esc(f.el.elemento)}: o que você preencher aqui aparece lá.
        Os campos com <span class="obrig">*</span> são obrigatórios. A nota do elemento fica na avaliação. A localização
        entra na legenda da foto.</p>`
      + linhas.map(d => {
        const aq = alertaQuant(f.el, d);
        return `<div class="cartao" data-tipo="${esc(d.tipo)}">
          <div class="linha"><strong>${esc(nomeDano(d.tipo))}</strong>${(d.fotos || []).length > 1 ? `<span class="suave">também em outra(s) foto(s)</span>` : ""}</div>
          <label class="campo${classeFalta(mf, d.dano)}"><span>${rotuloCampo("Dano (descrição)", true)}</span><textarea data-campo="dano" rows="2">${esc(d.dano || "")}</textarea></label>
          <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px">
            <label class="campo${classeFalta(mf, d.quant)}" style="margin:0"><span>${rotuloCampo("Quant.", true)}</span><input type="text" inputmode="decimal" data-campo="quant" value="${esc(d.quant ?? "")}"></label>
            <label class="campo${classeFalta(mf, d.localizacao)}" style="margin:0"><span>${rotuloCampo("Localização", true)}</span><input type="text" data-campo="localizacao" value="${esc(d.localizacao || "")}"></label>
          </div>
          ${aq ? `<p style="color:var(--alerta)">⚠ ${esc(aq)} — confira a quantidade.</p>` : ""}
          <label class="campo${classeFalta(mf, d.extensao)}"><span>${rotuloCampo("Extensão relativa", true)}</span><select data-campo="extensao"><option value="">—</option>
            ${EXTENSOES.map(x => `<option ${d.extensao === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label>
          ${htmlEC(d, f.el, mf)}
          <details ${d.insuficiencia || d.causa ? "open" : ""}><summary>Insuficiência estrutural e causa provável (opcional)</summary>
            <label class="campo"><span>Insuficiência estrutural</span><textarea data-campo="insuficiencia" rows="2">${esc(d.insuficiencia || "")}</textarea></label>
            <label class="campo"><span>Causa provável</span><textarea data-campo="causa" rows="2">${esc(d.causa || "")}</textarea></label>
          </details></div>`;
      }).join("")
      + (fora.length ? `<p class="suave">${esc(fora.join(", "))}: removido(s) na avaliação do elemento; para voltar, desmarque e marque de novo aqui.</p>` : "");
    caixa.querySelectorAll("[data-tipo]").forEach(cartao => {
      const tipo = cartao.dataset.tipo;
      const linha = () => avLocal?.danos.find(d => d.tipo === tipo);
      cartao.querySelectorAll("[data-campo]").forEach(c => {
        const campo = c.dataset.campo;
        const valor = () => campo === "quant" ? lerQuant(c.value) : (c.value.trim() || null);
        // campo vazio marcado em vermelho: sai do vermelho ao ser preenchido (sem redesenhar, para não perder o foco)
        const marca = () => { if (marcarFaltas) c.closest(".campo")?.classList.toggle("falta", vazio(c.value)); };
        // a extensão muda os EC que a Cartilha admite nos danos medidos em % da superfície: redesenha
        if (c.tagName === "SELECT") c.onchange = () => { marca(); alterarLinha(tipo, campo, c.value || null); if (cartilha()) desenharAval(); };
        else {
          c.oninput = () => { marca(); const l = linha(); if (l) l[campo] = valor(); if (campo === "localizacao") desenharLegenda(); };
          // quantidade e localização mudam o aviso de quantidade (redesenha ao sair do campo); a localização também
          // muda a legenda, gravada na foto; a descrição muda o dano da Cartilha e o aviso dela
          c.onchange = () => {
            const p = alterarLinha(tipo, campo, valor());
            if (campo === "localizacao") gravar().then(desenharAval);
            else if (campo === "quant" || (campo === "dano" && cartilha())) p.then(desenharAval);
          };
        }
      });
      cartao.querySelectorAll("[data-ec]").forEach(b => {
        b.onclick = () => { alterarLinha(tipo, "ec", Number(b.dataset.ec)); desenharAval(); };
      });
    });
  };
  document.querySelectorAll("#sug input").forEach(i => { i.onchange = () => escolher(i.value); });
  $("#el-todos").onchange = ev => { if (ev.target.value) escolher(ev.target.value); };

  // croqui: 1º toque = onde estava; 2º toque = para onde a câmera apontou
  const desenharCroqui = () => {
    const outros = v.fotos.filter(x => x.dano && x.dano !== k && x.x != null);
    const rot = o.roteiro.map(x => naPosicao(v, x));
    const g = geoCroqui(o, [...rot, ...outros, ...(f.x != null ? [f] : [])], { H: 205, yt: 52, yb: 152 });
    const st = v.roteiro_status || {};
    const pts = rot.map(rr => `<circle cx="${g.px(rr.x)}" cy="${g.py(rr.y)}" r="3" fill="${st[rr.n] ? "#1d7a3e" : "#c3cad4"}"/>`).join("")
      + outros.map(d => `<circle cx="${g.px(d.x)}" cy="${g.py(d.y)}" r="3.5" fill="#e07b1a"/>`).join("");
    let marca = "";
    if (f.x != null) {
      marca = modo === "posicao"
        ? `<circle cx="${g.px(f.x)}" cy="${g.py(f.y)}" r="7" fill="none" stroke="#b42318" stroke-width="2" stroke-dasharray="3 2"/>`
        : marcaFoto(g, { x: f.x, y: f.y, direcao: modo === "pronto" && !f.semDirecao ? f.direcao : null }, "#b42318");
    }
    $("#croqui").innerHTML = `<svg id="croqui-toque" viewBox="0 0 ${g.W} ${g.H}" width="100%" role="img" aria-label="Toque para marcar a foto no croqui"
      style="background:#fff;border:2px solid ${modo === "pronto" ? "var(--borda)" : "var(--erro)"};border-radius:10px;touch-action:manipulation">
      ${fundoCroqui(g)}${pts}${marca}</svg>`;
    $("#instr").innerHTML = modo === "posicao"
      ? `<b>1º toque:</b> onde você estava ao tirar a foto.${f.x != null ? " O círculo tracejado é a sugestão pelo elemento." : ""}`
      : modo === "direcao" ? `<b>2º toque:</b> para onde a câmera apontou.`
      : `<b>Marcado:</b> ${textoPosicao(f, g.L)}${f.semDirecao ? " · direção não identificável" : f.direcao != null ? ` · direção ${f.direcao}°` : ""}.`;
    $("#semdir").textContent = f.semDirecao ? "Marcar a direção" : "Direção não identificável";
    $("#croqui-toque").onclick = ev => {
      if (modo === "pronto") return avisar('Para mudar, toque em "Marcar de novo".', 2500);
      const novo = marcarNoCroqui(ev, g, f, modo, f.semDirecao);
      if (novo === modo) return;
      modo = novo;
      desenharCroqui(); gravar();
    };
  };
  $("#remarcar").onclick = () => { modo = "posicao"; desenharCroqui(); gravar(); };
  $("#semdir").onclick = () => {
    f.semDirecao = !f.semDirecao;
    modo = f.semDirecao ? (f.x != null ? "pronto" : "posicao") : (f.x != null ? "direcao" : "posicao");
    desenharCroqui(); gravar();
  };

  if (!extra) {
    $("#ver-todos").onclick = () => { f.verTodos = !f.verTodos; desenharDanos(); };
    // lista da Cartilha: "Ver mais"/"Ver menos" e o toque no dano (o 📖 abre a página, no ouvinte geral)
    $("#danos").onclick = ev => {
      if (!cartilha() || ev.target.closest("[data-ver]")) return;
      const b = ev.target.closest("button");
      if (b?.dataset.mais) { f.verTodos = !f.verTodos; return desenharDanos(); }
      const t = b?.dataset.dano;
      if (t == null) return;
      const marcado = f.danos.includes(t);
      f.danos = marcado ? f.danos.filter(x => x !== t) : [...f.danos, t];
      if (!marcado) f.reativar.push(t);
      desenharDanos(); desenharLegenda(); gravar().then(depoisDeGravar);
    };
    // o que o elemento já tem (linha da avaliação ou dano da anterior ainda sem resposta)
    $("#ja-tem").onclick = ev => {
      const b = ev.target.closest("button");
      if (!b) return;
      if (b.dataset.antj != null) {
        const j = Number(b.dataset.antj);
        if (!f.anteriores.delete(j)) f.anteriores.add(j);
      } else {
        const t = b.dataset.dano, marcado = f.danos.includes(t);
        f.danos = marcado ? f.danos.filter(x => x !== t) : [...f.danos, t];
        if (!marcado) f.reativar.push(t);
      }
      desenharDanos(); desenharLegenda(); gravar().then(depoisDeGravar);
    };
    $("#add-outro").onclick = () => {
      const t = $("#outro").value.trim();
      if (!t) return avisar("Escreva o dano no campo ao lado.");
      if (!f.danos.some(d => d.toLowerCase() === t.toLowerCase())) { f.danos.push(t); f.reativar.push(t); }
      $("#outro").value = "";
      $("#outro-res").innerHTML = "";
      desenharDanos(); desenharLegenda(); gravar().then(desenharAval);
    };
    $("#outro").onkeydown = ev => { if (ev.key === "Enter") { ev.preventDefault(); $("#add-outro").click(); } };
    // texto escrito à mão: em qual dano da Cartilha ele cai, enquanto se escreve
    $("#outro").oninput = () => { $("#outro-res").innerHTML = htmlTextoCartilha($("#outro").value, f.el); };
  }
  $("#legenda").oninput = ev => { f.legenda = ev.target.value; f.editada = true; $("#leg-auto").hidden = false; };
  $("#legenda").onchange = gravar;
  $("#leg-auto").onclick = () => { f.editada = false; desenharLegenda(); gravar(); };
  $("#obs").onchange = ev => { f.obs = ev.target.value; gravar(); };

  const desenharGPS = () => { $("#gps").innerHTML = GPS.html() + (Bussola.azimute != null ? `<div class="gps"><span class="ponto" style="background:${Bussola.confiavel ? "var(--ok)" : "var(--alerta)"}"></span>Bússola: câmera apontando para ${rumo(Bussola.azimute)}</div>` : ""); };
  desligarGPS = GPS.ouvir(desenharGPS);
  desenharGPS();
  const intervalo = setInterval(() => { if (!document.body.contains($("#gps"))) return clearInterval(intervalo); desenharGPS(); }, 1500);

  $("#camera").onchange = ev => salvarFoto(ev).catch(e => fotoNaoSalva(ev, e));
  const salvarFoto = async ev => {
    const arq = ev.target.files[0];
    if (!arq) return;
    avisar("Salvando a foto…", 1500);
    const azimute = Bussola.azimute, bussolaOk = Bussola.confiavel;
    const pos = await posicaoAgora();
    await fila;
    const vv = await BD.ler("vistorias", vid);
    const agora = new Date(); agora.setMinutes(agora.getMinutes() - agora.getTimezoneOffset());
    let kk = k;
    if (!kk) { kk = (vv.dano_seq || 0) + 1; vv.dano_seq = kk; }
    await BD.gravar("fotos", { id: `${vid}#D${kk}`, vistoria: vid, dano: kk, blob: arq, tipo: arq.type, miniatura: await miniatura(arq), criado_em: new Date().toISOString() });
    const base = {
      roteiro: null, dano: kk, arquivo: `${extra ? "X" : "D"}${pad(kk)}_${vv.oae}_${vv.data}.jpg`,
      lat: pos ? pos.lat : null, lon: pos ? pos.lon : null, precisao_gps: pos ? pos.prec : null, gps_obs: obsGPS(pos),
      carimbo: pos ? { lat: dms(pos.lat, "lat"), lon: dms(pos.lon, "lon") } : null,
      azimute: azimute != null ? Math.round(azimute) : null, bussola_confiavel: bussolaOk,
      data_hora: agora.toISOString().slice(0, 19),
    };
    const existente = vv.fotos.find(x => x.dano === kk);
    if (existente) Object.assign(existente, base);
    else {
      if (!extra) {   // danos já marcados antes da foto
        trazerAnteriores(vv);
        const a = ligarFotoAvaliacao(vv, o, kk, f.el, f.danos, f.onde, f.reativar);
        avLocal = a ? JSON.parse(JSON.stringify(a)) : null;
      }
      vv.fotos.push({ n: 0, ...base, ...campos() });
    }
    renumerar(vv, o);
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    fotoCarimbada(vv, o, vv.fotos.find(x => x.dano === kk)).catch(e => console.warn("carimbo:", e));
    const dOAE = distFoto(o, base);
    if (!pos) avisar("Foto salva, mas sem GPS. Confira a localização do celular.", 5000);
    else if (dOAE > LIMITE_FOTO_M) avisar(`Foto salva, mas a ${textoDist(dOAE)} da coordenada da OAE. Confira se está na OAE certa.`, 6000);
    else if (pos.fonte === "ultima_boa") avisar(`Foto salva. GPS fraco aqui: usada a última posição boa (de ${pos.idade_s} s antes).`, 5000);
    else if (pos.prec > GPS_LIMITE_M) avisar(`Foto salva com GPS fraco (±${Math.round(pos.prec)} m).`, 4000);
    else avisar("Foto salva.", 1500);
    // (aberta pela avaliação do elemento: continua lembrando de onde veio, para voltar para lá)
    if (k) rotear(); else location.hash = `#/dano/${enc(vid)}/${kk}${elArg != null ? `/-/${elArg}` : ""}`;
  };

  $("#concluir").onclick = async () => {
    if (!k) return avisar(`Tire a ${oQue} antes de concluir.`);
    if (!extra && !f.el) return avisar("Escolha o elemento do dano.");
    if (modo !== "pronto") return avisar('Marque no croqui onde você estava e para onde a câmera apontou (ou "Direção não identificável").', 5000);
    if (extra ? !legendaAtual().trim() : !f.danos.length && !(f.editada && f.legenda.trim()))
      return avisar(extra ? "Escreva a legenda da foto." : "Marque o tipo de dano ou escreva a legenda.");
    await fila;
    // campos obrigatórios da seção 5 (usuário, 27/10/2026): diz quais faltam; na foto dá para deixar para a avaliação
    // do elemento, que só conclui com tudo preenchido
    const faltas = extra ? [] : f.danos.map(t => avLocal?.danos.find(d => d.tipo === t)).filter(Boolean)
      .map(d => [nomeDano(d.tipo), faltasDano(d)]).filter(([, fs]) => fs.length).map(([t, fs]) => `${t}: ${listaE(fs)}`);
    if (faltas.length) {
      const r5 = await janelaFaltas("Falta preencher na avaliação do dano", faltas,
        ["Preencher agora", `Deixar para a avaliação do ${f.el.elemento}`]);
      if (r5 === 0) {
        marcarFaltas = true;
        desenharAval();
        const campo = document.querySelector("#aval .campo.falta");
        campo?.scrollIntoView({ behavior: "smooth", block: "center" });
        campo?.querySelector("input, textarea, select")?.focus({ preventScroll: true });
        return;
      }
    }
    location.hash = voltar;
  };
  if ($("#excluir")) $("#excluir").onclick = async () => {
    if (!confirm(`Excluir esta ${oQue}? Isso não pode ser desfeito.`)) return;
    await fila;
    await BD.apagar("fotos", `${vid}#D${k}`);
    await BD.apagar("fotos", `${vid}#D${k}@c`);
    const vv = await BD.ler("vistorias", vid);
    vv.fotos = vv.fotos.filter(x => x.dano !== k);
    ligarFotoAvaliacao(vv, o, k, null, []);   // tira a foto das linhas da avaliação (a linha só desta foto sai)
    renumerar(vv, o);
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    avisar(extra ? "Foto extra excluída." : "Foto de dano excluída.");
    location.hash = voltar;
  };

  desenharAnterior();
  desenharDanos();
  desenharLegenda();
  desenharCroqui();
  if (foto && reg) mostrarCarimbada(v, o, reg, imgFoto);
  // seção 5 ao abrir: liga a foto à avaliação (fotos de antes da 0.7.6 ou tipos removidos/trocados) e só grava se mudou
  if (k && !extra) {
    const copia = JSON.parse(JSON.stringify(v));
    const a = ligarFotoAvaliacao(copia, o, k, f.el, f.danos, f.onde);
    avLocal = a ? JSON.parse(JSON.stringify(a)) : null;
    // grava se a ligação mudou ou se a legenda automática mudou (localização preenchida depois, na avaliação)
    if (JSON.stringify(copia.avaliacao) !== JSON.stringify(v.avaliacao) || (!f.editada && legendaAtual() !== reg.legenda))
      gravar().then(depoisDeGravar);
    else depoisDeGravar();
  } else desenharAval();
}

/* ---------- avaliação dos elementos (Anexo B) ---------- */
// Anexo C da DNIT 010/2024-PRO (texto da aba Table 8 da ficha): nota de cada elemento, de 1 a 5
const NOTAS_NORMA = {
  5: ["Excelente", "Não há danos nem insuficiência estrutural. Nada a fazer."],
  4: ["Boa", "Há alguns danos, mas não há sinais de que estejam gerando insuficiência estrutural. Nada a fazer, apenas serviços de manutenção."],
  3: ["Regular", "Há danos gerando alguma insuficiência estrutural, mas não há sinais de comprometimento da estabilidade da estrutura. A recuperação pode ser postergada, com o problema em observação sistemática."],
  2: ["Ruim", "Há danos gerando significativa insuficiência estrutural, porém ainda sem risco tangível de colapso. A recuperação (geralmente com reforço estrutural) deve ser feita a curto prazo."],
  1: ["Crítica", "Há danos gerando grave insuficiência estrutural; o elemento está em estado crítico, com risco tangível de colapso. A recuperação (ou a substituição) deve ser feita sem tardar."],
};
const ECS_NORMA = { 4: "Bom", 3: "Razoável", 2: "Ruim", 1: "Severo" };   // Anexo D: estado de condição do dano
const EXTENSOES = ["≤20%", ">20% e ≤40%", ">40% e ≤60%", ">60% e ≤80%", ">80%"];
/* elementos da nota final da OAE (usuário, 02/10/2026, como nas fichas de jul/2026): ficam fora juntas, guarda-corpo/
 * guarda-rodas/barreiras/calçadas, pavimento e buzinotes; entram os demais, inclusive aparelhos de apoio e acessos
 * (mesma regra do `estrutural` no comum.py) */
const NAO_ESTRUTURAIS = ["drenagem", "junta", "pavimento", "protecao"];
const estrutural = e => typeof e.estrutural === "boolean" ? e.estrutural   // do pacote (regra única)
  : e.grupo !== "Complementar" && !NAO_ESTRUTURAIS.includes(tipoElemento(e));

/* nota sugerida (mesma regra do gerar.py): sem dano, 5; com dano, o menor EC (no máximo 4); faltando EC, nenhuma.
 * Sem dano, a nota 4 também vale (desgaste da estrutura; usuário, 10/11/2026): a sugestão é 5, mas o 4 não é erro.
 * Com a Cartilha (0.8.0), texto que não é dano (sujidade, vegetação…) não conta: o app avisa para tirá-lo. */
function notaSugerida(a, el) {
  const ds = (a?.danos || []).filter(d => !cartilhaNaoConta(d, el));
  if (!ds.length) return 5;
  return ds.some(d => d.ec == null) ? null : Math.min(4, ...ds.map(d => d.ec));
}
/* avaliação do elemento i (pela posição na lista da ficha; registros antigos por código + tramo) */
const avaliacaoDe = (v, o, i) => v.avaliacao.find(a => a.indice === i)
  || v.avaliacao.find(a => a.indice == null && a.elemento === o.elementos[i].elemento && a.tramo === o.elementos[i].tramo);
const fotosDoElemento = (v, o, i) => v.fotos.filter(f => f.dano && !ehExtra(f) && elDoRegistro(o, f) === o.elementos[i]);
/* quantidade digitada: número (vírgula ou ponto) ou texto livre */
const lerQuant = t => /^\s*\d+([.,]\d+)?\s*$/.test(t) ? Number(t.replace(",", ".")) : (t.trim() || null);
/* buzinotes (DR1) com um dano só: a quantidade do dano e os danificados são o mesmo número (é o dos danificados que vai
 * para a ficha), então um acompanha o outro. doDano: a quantidade do dano foi a digitada; senão, a dos danificados */
function igualarBuzinotes(e, a, doDano) {
  if (tipoElemento(e) !== "drenagem" || a?.danos?.length !== 1) return;
  const d = a.danos[0];
  if (doDano) { if (Number.isInteger(d.quant)) a.danificados = d.quant; }
  else if (a.danificados != null) d.quant = a.danificados;
}

/* liga a foto de dano k às linhas da avaliação (usuário, 15/10/2026: preencher o dano na hora da foto). Cada tipo de
 * dano marcado na foto é uma linha da avaliação do elemento dela (criada se faltar, a não ser que tenha sido removida
 * lá — `reativar` desfaz isso para o tipo marcado agora na foto). A foto sai das linhas de outro elemento (elemento
 * trocado) e dos tipos desmarcados; a linha criada por foto que fica sem nenhuma foto sai junto.
 * Devolve a avaliação do elemento da foto (ou null). */
function ligarFotoAvaliacao(vv, o, k, el, tipos, onde, reativar = []) {
  const i = el ? o.elementos.indexOf(el) : -1;
  const doEl = a => i >= 0 && (a.indice === i || (a.indice == null && a.elemento === el.elemento && a.tramo === el.tramo));
  for (const a of vv.avaliacao) {
    a.danos = (a.danos || []).filter(d => {
      if (!(d.fotos || []).includes(k) || (doEl(a) && tipos.includes(d.tipo))) return true;
      d.fotos = d.fotos.filter(x => x !== k);
      if (!d.fotos.length && d.pela_foto) {   // dano da anterior trazido só por esta foto: a resposta dele é desfeita
        if (a.anteriores) delete a.anteriores[d.anterior];
        if (a.nota_copiada) { a.nota = null; delete a.nota_copiada; }
        return false;
      }
      return d.fotos.length > 0 || d.origem !== "foto";
    });
  }
  if (i < 0) return null;
  let a = vv.avaliacao.find(x => x.indice === i) || vv.avaliacao.find(doEl);
  if (!a) { a = { nota: null, danos: [], indice: i, tramo: el.tramo, elemento: el.elemento }; vv.avaliacao.push(a); }
  a.descartados = (a.descartados || []).filter(t => !reativar.includes(t));
  for (const tipo of tipos) {
    const linha = a.danos.find(d => d.tipo === tipo);
    if (linha) {
      if (!(linha.fotos || []).includes(k)) linha.fotos = [...(linha.fotos || []), k];
      if (linha.anterior != null && a.anteriores?.[linha.anterior] === "nao_visto") a.anteriores[linha.anterior] = "permanece";   // fotografado: foi visto
    } else if (!a.descartados.includes(tipo))
      a.danos.push({ dano: nomeDano(tipo), quant: null, localizacao: (onde || "").trim() || null, extensao: null, ec: null,
        insuficiencia: null, causa: null, fotos: [k], origem: "foto", tipo });
  }
  return a;
}
/* elemento que ficou sem nota na ficha anterior (lacuna: ex. Aroeira E1, Paraíso C1–C4) — não vale para elemento novo
 * (DR1, A1/A2 desde 02/10/2026), que nem estava na ficha (item 16) */
const semNotaAnterior = (o, i) => !!o.anterior && !o.elementos[i].novo_desde && o.anterior.elementos?.[i]?.nota == null;

/* quantidade a conferir (item 8; no teste de 02/10/2026 a J1 ficou com 11 e "Toda extensão"): mais de 1 com
 * "toda extensão", ou em junta e guarda-rodas/guarda-corpo (elemento único). Em laje e encontro a quantidade costuma
 * ser de ocorrências (ex.: 3 fissuras): só avisa junto com "toda extensão". */
const TIPOS_UNICOS = ["junta", "protecao"];
function alertaQuant(e, d) {
  const q = typeof d.quant === "number" ? d.quant : null;
  if (q == null || q <= 1) return null;
  if (/toda (a )?extens/i.test(d.localizacao || "")) return `quant. ${num(q, 0)} com "${d.localizacao}"`;
  if (TIPOS_UNICOS.includes(tipoElemento(e))) return `quant. ${num(q, 0)} em elemento único (${NOME_TIPO[tipoElemento(e)]})`;
  return null;
}
function alertasQuant(v, o) {
  const nomes = nomesElementos(o), res = [];
  o.elementos.forEach((e, i) => (avaliacaoDe(v, o, i)?.danos || []).forEach(d => {
    const t = alertaQuant(e, d);
    if (t) res.push(`${nomes[i].split(" – ")[0]}: ${t}`);
  }));
  return res;
}

/* campos obrigatórios de cada dano (usuário, 27/10/2026): ao concluir, o app diz qual ficou vazio — a ficha não sai
 * com quantidade, extensão etc. em branco. Insuficiência e causa continuam opcionais (redigidas no escritório). */
const OBRIGATORIOS = [["dano", "descrição"], ["quant", "quantidade"], ["localizacao", "localização"], ["extensao", "extensão"], ["ec", "EC"]];
const vazio = x => x == null || (typeof x === "string" && !x.trim());
const faltasDano = d => OBRIGATORIOS.filter(([c]) => vazio(d[c])).map(([, nome]) => nome);
const listaE = xs => xs.length > 1 ? `${xs.slice(0, -1).join(", ")} e ${xs[xs.length - 1]}` : xs.join("");
const rotuloDano = (d, j) => {
  const t = (d.tipo || d.dano || "").trim();
  return `Dano ${j + 1}${t ? ` (${t.length > 40 ? `${t.slice(0, 38)}…` : t})` : ""}`;
};
/* rótulo com "*" (campo obrigatório) e, depois de uma tentativa de concluir, a marca do campo vazio */
const rotuloCampo = (texto, obrigatorio) => `${esc(texto)}${obrigatorio ? ` <span class="obrig">*</span>` : ""}`;
const classeFalta = (marcar, valor) => marcar && vazio(valor) ? " falta" : "";
/* o que falta para o elemento i ficar completo: nota, campos obrigatórios dos danos e, nos buzinotes, a quantidade
 * existente (a do SGE vale até ser trocada) */
function faltasElemento(o, i, a) {
  const e = o.elementos[i], res = [];
  if (a?.nota == null) res.push("nota do elemento");
  (a?.danos || []).forEach((d, j) => {
    const f = faltasDano(d);
    if (f.length) res.push(`${rotuloDano(d, j)}: ${listaE(f)}`);
  });
  if (tipoElemento(e) === "drenagem" && (a?.existentes !== undefined ? a.existentes : anteriorDe(o, i)?.existentes ?? e.quantidade ?? null) == null)
    res.push("quantidade de buzinotes existentes");
  return res;
}
const elementoCompleto = (v, o, i) => !faltasElemento(o, i, avaliacaoDe(v, o, i)).length;
const nomeCurto = (o, nomes, i) => `${nomes[i].split(" – ")[0]}${o.tramos.length > 1 ? ` (tramo ${o.elementos[i].tramo})` : ""}`;

/* ---------- vistoria anterior e fotos dela (0.9.0) ---------- */
/* avaliação do elemento i na vistoria anterior (do pacote); elemento novo na ficha (DR1, DM1) só tem se já foi avaliado numa
 * vistoria do aplicativo */
const anteriorDe = (o, i) => {
  const e = o.elementos[i], as = o.anterior?.elementos;
  if (!as) return null;
  const mesmo = a => a && (a.elemento == null || (a.elemento === e.elemento && a.tramo === e.tramo));
  const a = mesmo(as[i]) ? as[i] : as.find(mesmo) || null;   // a lista de elementos pode ter mudado de um pacote para o outro
  return a && e.novo_desde && a.nota == null && !danosAnteriores(a).length ? null : a;
};
const danosAnteriores = a => a?.danos || (a?.dano ? [a.dano] : []);   // pacote de até 22/12/2026: só um dano por elemento
const descricaoDano = d => [d.quant != null ? `quant. ${String(d.quant).replace(".", ",")}` : "", d.localizacao, d.extensao,
  d.ec ? `EC ${d.ec} - ${ECS_NORMA[d.ec]}` : ""].filter(Boolean).join(" · ");
const danosDaAnterior = o => o.anterior ? o.elementos.flatMap((e, i) => danosAnteriores(anteriorDe(o, i)).map((dd, j) => ({ i, j, dd }))) : [];

/* índice de um .zip sem compressão, lido do fim do arquivo: Map nome -> {ini, tam} (posição do cabeçalho e tamanho) */
async function indiceZip(blob) {
  const cauda = new DataView(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  let p = cauda.byteLength - 22;
  while (p >= 0 && cauda.getUint32(p, true) !== 0x06054b50) p--;
  if (p < 0) throw new Error("o arquivo não é um .zip.");
  const n = cauda.getUint16(p + 10, true), tam = cauda.getUint32(p + 12, true), ini = cauda.getUint32(p + 16, true);
  const d = new DataView(await blob.slice(ini, ini + tam).arrayBuffer()), itens = new Map();
  for (let q = 0, k = 0; k < n; k++) {
    if (d.getUint32(q, true) !== 0x02014b50) throw new Error("o índice do .zip está danificado.");
    if (d.getUint16(q + 10, true)) throw new Error("o .zip precisa ser sem compressão.");
    const l = d.getUint16(q + 28, true);
    itens.set(new TextDecoder().decode(new Uint8Array(d.buffer, q + 46, l)), { ini: d.getUint32(q + 42, true), tam: d.getUint32(q + 24, true) });
    q += 46 + l + d.getUint16(q + 30, true) + d.getUint16(q + 32, true);
  }
  return itens;
}
async function itemZip(blob, it, tipo) {
  const c = new DataView(await blob.slice(it.ini, it.ini + 30).arrayBuffer()), p = it.ini + 30 + c.getUint16(26, true) + c.getUint16(28, true);
  return blob.slice(p, p + it.tam, tipo);
}
/* Fotos dos danos da vistoria anterior no celular (opcional, em "Dados das OAEs"): o arquivo fotos_anteriores_<ul>.zip, feito
 * no computador com as fotos reduzidas, fica guardado inteiro e é lido aos pedaços. Só tem as OAEs já vistoriadas com o
 * aplicativo, em que a foto está ligada ao dano (usuário, 23/12/2026). Dentro dele, o indice.json diz de que dano é cada
 * foto: {gerado_em, oaes: {<oae>: [{a: arquivo, l: legenda, d: data, p: {"V1|2": [[dano, localização], …]}}]}} */
const FotosAnteriores = {
  _aberto: null,
  abrir() {
    if (!this._aberto) this._aberto = (async () => {
      const r = await BD.ler("chaves", "fotos_anteriores");
      if (!r?.blob) return null;
      const itens = await indiceZip(r.blob);
      return { blob: r.blob, itens, indice: JSON.parse(await (await itemZip(r.blob, itens.get("indice.json"))).text()) };
    })().catch(e => { console.warn("fotos da anterior:", e); return null; });
    return this._aberto;
  },
  esquecer() { this._aberto = null; },
  /* fotos do dano j da anterior no elemento i: as da linha de mesmo texto (com dois danos de mesmo texto no elemento, a de
   * mesma localização) ou, se o texto mudou na revisão, a do mesmo dano da Cartilha */
  async doDano(o, i, j) {
    const z = await this.abrir(), e = o.elementos[i], ds = danosAnteriores(anteriorDe(o, i)), igual = (x, y) => cartilhaNormal(x) === cartilhaNormal(y);
    if (!z || !ds[j]) return [];
    const doDano = ([texto, onde]) => {
      const iguais = ds.map((_, n) => n).filter(n => igual(ds[n].dano, texto)), noLocal = iguais.filter(n => igual(ds[n].localizacao, onde));
      const quais = noLocal.length ? noLocal : iguais.length ? iguais : ds.map((_, n) => n).filter(n => mesmoDano({ dano: texto }, ds[n], e));
      return quais.includes(j);
    };
    return (z.indice.oaes?.[o.id] || []).filter(f => (!o.ate || !f.d || f.d < o.ate) && (f.p?.[`${e.elemento}|${e.tramo}`] || []).some(doDano));
  },
  async url(f) {
    const z = await this.abrir(), it = z?.itens.get(f.a);
    return it ? Urls.nova(await itemZip(z.blob, it, "image/jpeg")) : null;
  },
};
/* põe as miniaturas das fotos nas caixas data-ant="<elemento>" data-dano="<posição do dano na anterior>" */
async function porFotosAnteriores(o, raiz = document) {
  for (const cx of raiz.querySelectorAll("[data-ant]:empty")) {
    const fs = await FotosAnteriores.doDano(o, Number(cx.dataset.ant), Number(cx.dataset.dano));
    if (!fs.length || !document.body.contains(cx)) continue;
    const urls = await Promise.all(fs.map(f => FotosAnteriores.url(f)));
    cx.innerHTML = fs.map((f, k) => urls[k] ? `<a href="#" data-k="${k}"><img src="${urls[k]}" alt="${esc(f.l || "")}" loading="lazy"><span>${esc(dataBR(f.d || o.anterior?.data).slice(0, 5))}</span></a>` : "").join("");
    cx.onclick = ev => {
      const l = ev.target.closest("[data-k]");
      if (l) { ev.preventDefault(); verFotosAnteriores(fs, Number(l.dataset.k)); }
    };
  }
}
/* foto da anterior em tela cheia (a mesma janela da Cartilha; o "voltar" do celular fecha) */
async function verFotosAnteriores(fotos, k) {
  if (!visor) history.pushState({ cartilha: true }, "");
  visor = { fotos, k };
  const f = fotos[k], src = await FotosAnteriores.url(f);
  if (visor?.fotos !== fotos || visor.k !== k) return;   // fechada ou trocada enquanto abria
  let t = $(".cartilha-tela");
  if (!t) {
    t = document.createElement("div");
    t.className = "cartilha-tela";
    t.setAttribute("role", "dialog");
    t.setAttribute("aria-modal", "true");
    document.body.appendChild(t);
    document.body.style.overflow = "hidden";
  }
  t.classList.remove("ampliada");
  t.innerHTML = `<div class="barra">
      <button data-ir="-1" ${k ? "" : "disabled"} aria-label="Foto anterior">‹</button>
      <b>${esc(f.l || "Foto")}<small>Vistoria de ${esc(dataBR(f.d))} · foto ${k + 1} de ${fotos.length}</small></b>
      <button data-ir="1" ${k < fotos.length - 1 ? "" : "disabled"} aria-label="Próxima foto">›</button>
      <button data-fechar aria-label="Fechar">✕</button>
    </div>
    <div class="pagina foto">${src ? `<img src="${src}" alt="${esc(f.l || "")}">` : `<div class="falta">A foto não abriu.</div>`}</div>
    <div class="dica">Toque na foto para ampliar · ‹ › mostra as outras</div>`;
  const img = t.querySelector("img");
  if (img) img.onclick = () => t.classList.toggle("ampliada");
  t.querySelectorAll("[data-ir]").forEach(b => { b.onclick = () => verFotosAnteriores(fotos, k + Number(b.dataset.ir)); });
  t.querySelector("[data-fechar]").onclick = () => history.back();
}
/* resumo do elemento i na vistoria anterior, numa linha que abre com o toque */
function htmlAnterior(o, i) {
  const x = anteriorDe(o, i), ds = danosAnteriores(x);
  if (!x) return "";
  return `<details class="anterior"><summary>Na vistoria anterior (${dataBR(o.anterior.data)}): ${x.nota != null ? `nota ${x.nota}` : "sem nota"} · ${ds.length ? `${ds.length} dano(s)` : "sem dano"}</summary>
    ${ds.map((d, j) => `<p><b>${esc(d.dano)}</b><br><span class="suave">${esc(descricaoDano(d))}</span></p>
      <div class="miniaturas" data-ant="${i}" data-dano="${j}"></div>`).join("")}</details>`;
}

/* ---------- danos da vistoria anterior (0.9.0) ----------
 * Na avaliação do elemento, cada dano da anterior aparece com a foto dele (nas OAEs já vistoriadas com o aplicativo), e o
 * vistoriador diz se permanece, piorou, foi reparado ou não deu para ver (usuário, 23/12/2026: tudo na avaliação, sem etapa à
 * parte). A resposta fica em a.anteriores ({posição do dano na anterior: resposta}; "evoluiu" = piorou), e o dano que
 * permanece, piorou ou não foi visto passa para esta vistoria já preenchido (linha com `anterior`, a posição dele lá). Os
 * elementos que estavam sem dano se confirmam de uma vez, numa lista. */
const RESPOSTAS = { permanece: "Permanece", evoluiu: "Piorou", reparado: "Reparado", nao_visto: "Não deu para ver" };
const semResposta = (v, o) => danosDaAnterior(o).filter(({ i, j }) => !avaliacaoDe(v, o, i)?.anteriores?.[j]);
/* a linha d desta vistoria é o dano dd da anterior? Mesmo texto, ou já traz todos os danos da Cartilha citados nele */
function mesmoDano(d, dd, e) {
  const t = d.dano || d.tipo || "";
  if (cartilhaNormal(t) === cartilhaNormal(dd.dano)) return true;
  const tem = cartilhaAchar(t, e).map(x => x.id), quer = cartilhaAchar(dd.dano, e).map(x => x.id);
  return quer.length > 0 && quer.every(id => tem.includes(id));
}
/* linha desta vistoria que representa o dano j da anterior (as copiadas até a 0.8.3 não têm a posição, só a origem) */
const linhaDaAnterior = (a, ds, j) => (a?.danos || []).find(d => d.anterior === j)
  || (a?.danos || []).find(d => d.anterior == null && d.origem === "anterior" && cartilhaNormal(d.dano) === cartilhaNormal(ds[j].dano));
/* linhas desta vistoria que podem ser o dano j da anterior, mas só o vistoriador sabe: as que ainda não são de nenhum dano dela,
 * menos as que têm o nome de outro. A foto costuma levar o nome da Cartilha ("Lixiviação"), e a ficha anterior junta vários
 * ("Manchas de umidade, lixiviação e carbonatação"). Vazia = sem dúvida: a linha já é dele, há uma só com o nome dele ou nenhuma */
function linhasEmDuvida(a, ds, j, e) {
  if (linhaDaAnterior(a, ds, j)) return [];
  const daFoto = (a?.danos || []).filter(d => d.anterior == null && d.origem !== "anterior");
  if (!daFoto.length) return [];
  const ids = t => cartilhaAchar(t, e).map(x => x.id);
  const livres = ds.map((_, k) => k).filter(k => k === j || !linhaDaAnterior(a, ds, k));
  const soltas = daFoto.map(d => {
    const tem = ids(d.dano || d.tipo || "");
    return { d, de: livres.filter(k => mesmoDano(d, ds[k], e)), parte: livres.filter(k => ids(ds[k].dano).some(id => tem.includes(id))) };
  });
  const dele = soltas.filter(x => x.de.includes(j));
  if (dele.length === 1 && dele[0].de.length === 1 && dele[0].parte.every(k => k === j)) return [];
  return soltas.filter(x => !x.de.length || x.de.includes(j) || x.parte.includes(j)).map(x => x.d);
}
/* a foto se liga à linha do dano pelo tipo: dois danos de mesmo nome no elemento ganham um número ("Erosão · 2"), que não
 * aparece na legenda nem nos documentos */
const nomeDano = t => String(t || "").replace(/ · \d+$/, "");
function tipoLivre(danos, t) {
  let r = t, n = 1;
  while (t && (danos || []).some(d => d.tipo === r)) r = `${t} · ${++n}`;
  return r;
}
const copiaDaAnterior = (dd, j, danos) => ({ ...dd, tipo: tipoLivre(danos, dd.tipo || dd.dano), fotos: [], origem: "anterior", anterior: j });
/* dano que "permanece" e teve o EC, a extensão ou a quantidade piorados na avaliação passa a "Piorou"; a nota copiada cai */
function revisarRespostas(a, o, i) {
  const ant = anteriorDe(o, i), ds = danosAnteriores(ant);
  for (const d of a?.danos || []) {
    const dd = ds[d.anterior];
    if (!dd || a.anteriores?.[d.anterior] !== "permanece") continue;
    const pior = (d.ec && dd.ec && d.ec < dd.ec)
      || (dd.extensao && EXTENSOES.indexOf(d.extensao) > EXTENSOES.indexOf(dd.extensao))
      || (typeof d.quant === "number" && typeof dd.quant === "number" && d.quant > dd.quant) || a.danificados > ant.danificados;
    if (!pior) continue;
    a.anteriores[d.anterior] = "evoluiu";
    if (a.nota_copiada) { a.nota = null; delete a.nota_copiada; }
  }
}
/* dita: a linha desta vistoria que o vistoriador disse ser este dano, ou null = nenhuma (entra uma linha nova) */
function responderAnterior(vv, o, i, j, r, pelaFoto = false, dita = undefined) {
  const e = o.elementos[i], ant = anteriorDe(o, i), ds = danosAnteriores(ant), dd = ds[j];
  let x = avaliacaoDe(vv, o, i);
  if (!x) { x = { nota: null, danos: [], descartados: [] }; vv.avaliacao.push(x); }
  Object.assign(x, { indice: i, tramo: e.tramo, elemento: e.elemento, atualizado_em: new Date().toISOString() });
  x.danos = x.danos || [];
  const eraReparado = x.anteriores?.[j] === "reparado";
  x.anteriores = { ...(x.anteriores || {}), [j]: r };
  const linha = linhaDaAnterior(x, ds, j) || (dita !== undefined ? dita : x.danos.find(d => d.anterior == null && mesmoDano(d, dd, e)));
  if (r === "reparado") {   // o dano copiado sai; o que tem foto desta vistoria fica, para o vistoriador decidir
    if (linha?.origem === "anterior" && !(linha.fotos || []).length) x.danos = x.danos.filter(d => d !== linha);
  } else if (linha) {   // já registrado nesta vistoria (ex.: pela foto): só completa o que está vazio
    linha.anterior = j;
    if (!linha.tipo) linha.tipo = tipoLivre(x.danos, dd.tipo || linha.dano || dd.dano);   // é pelo tipo que a foto se liga à linha
    for (const c of ["quant", "localizacao", "extensao", "ec", "insuficiencia", "causa"]) if (vazio(linha[c]) && !vazio(dd[c])) linha[c] = dd[c];
    if (!pelaFoto) delete linha.pela_foto;
  } else x.danos.push({ ...copiaDaAnterior(dd, j, x.danos), ...(pelaFoto ? { pela_foto: true } : {}) });
  if (ant.existentes != null) {   // buzinotes: a contagem também
    if (r === "reparado") { if (!x.danos.length) x.danificados = 0; }
    else {
      if (eraReparado && x.danificados === 0) x.danificados = null;
      for (const c of ["danificados", "existentes", "rotulo_danificados"]) if (vazio(x[c]) && !vazio(ant[c])) x[c] = ant[c];
    }
  }
  // tudo permanece: a nota também (dá para trocar na avaliação do elemento); se um deles muda, a nota copiada cai
  const igual = ds.every((_, k) => x.anteriores[k] === "permanece");
  if (x.nota == null && ant.nota != null && igual) { x.nota = ant.nota; x.nota_copiada = true; }
  else if (x.nota_copiada && !igual) { x.nota = null; delete x.nota_copiada; }
  return x;
}
/* elementos sem dano na anterior (nota 4 ou 5) e ainda sem nada registrado nesta vistoria */
const semDanoNaAnterior = (v, o) => o.elementos.map((e, i) => i).filter(i => {
  const ant = anteriorDe(o, i), x = avaliacaoDe(v, o, i);
  return ant?.nota >= 4 && !danosAnteriores(ant).length && x?.nota == null && !x?.danos?.length && !fotosDoElemento(v, o, i).length;
});
const grupoElemento = (o, i) => o.elementos[i].grupo || (o.tramos.length > 1 ? `Tramo ${o.elementos[i].tramo}` : "Elementos");

/* lista dos elementos: o que falta avaliar, o que falta conferir da anterior e as fotos que faltam (ele avalia ao lado da
 * ponte; usuário, 23/12/2026) */
async function telaAvaliacao(vid) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Avaliação dos elementos", `${o.item}. ${o.nome}`, `#/vistoria/${enc(vid)}`);
  const nomes = nomesElementos(o);
  const avs = o.elementos.map((e, i) => avaliacaoDe(v, o, i));
  // completo = nota e campos obrigatórios dos danos (0.7.9); com nota mas faltando dado, conta como pendente
  const faltas = o.elementos.map((e, i) => faltasElemento(o, i, avs[i]));
  const feitos = faltas.filter(f => !f.length).length;
  const nFaltaDado = avs.filter((a, i) => a?.nota != null && faltas[i].length).length;
  const estr = o.elementos.map((e, i) => estrutural(e) ? avs[i]?.nota : null).filter(n => n != null);
  const final = estr.length ? Math.min(...estr) : null;
  const lacunas = o.elementos.map((e, i) => i).filter(i => semNotaAnterior(o, i));
  // danos da vistoria anterior: quantos faltam responder em cada elemento
  const sem = semResposta(v, o), nAnt = danosDaAnterior(o).length, semDo = {};
  sem.forEach(({ i }) => { semDo[i] = (semDo[i] || 0) + 1; });
  // confirmar juntos: só os danos sem dúvida (o elemento com foto de dano de outro nome se responde na avaliação dele)
  const livres = semDanoNaAnterior(v, o), doGrupo = g => sem.filter(({ i, j }) => grupoElemento(o, i) === g
    && !linhasEmDuvida(avs[i], danosAnteriores(anteriorDe(o, i)), j, o.elementos[i]).length);
  const prox = faltas.findIndex((f, i) => f.length || semDo[i]);
  const st = v.roteiro_status || {}, nRoteiro = o.roteiro.filter(r => !st[r.n]).length, nFotos = v.fotos.filter(f => f.dano && !danoCompleto(f)).length;
  let html = "", grupo = null;
  o.elementos.forEach((e, i) => {
    const g = grupoElemento(o, i);   // DR1 (buzinotes): "Complementar"
    if (g !== grupo) {
      grupo = g;
      html += `<div class="linha titulo-grupo" data-titulo="${esc(g)}"><h2>${esc(g)}</h2>${doGrupo(g).length > 1 ? `<button class="botao pequeno secundario" data-permanecem="${esc(g)}">Permanecem…</button>` : ""}</div>`;
    }
    const a = avs[i], ant = anteriorDe(o, i), nf = fotosDoElemento(v, o, i).length, nd = a?.danos?.length || 0;
    html += `<a class="lista-item linha" href="#/elemento/${enc(vid)}/${i}" style="align-items:center" data-el="${i}" data-g="${esc(g)}" data-f="${faltas[i].length ? "avaliar" : ""} ${semDo[i] ? "anterior" : ""}">
      <span style="flex:1;min-width:0"><span class="nome" style="font-size:.92rem">${esc(nomes[i])}</span>
        <span class="detalhe" style="display:block">${esc(e.regiao || "")} · ${a?.nota != null ? (nd ? `${nd} dano(s)` : "sem dano") : nd ? `${nd} dano(s), sem nota` : "a avaliar"}${nf ? ` · <b style="color:var(--erro)">${nf} foto(s) de dano</b>` : ""}${ant?.nota ? ` · anterior: nota ${ant.nota}` : semNotaAnterior(o, i) ? ` · <b style="color:var(--alerta)">sem nota na ficha anterior</b>` : ""}${semDo[i]
          ? `<br><b style="color:var(--azul)">${semDo[i]} dano(s) da anterior a conferir</b>` : ""}${a?.nota != null && faltas[i].length ? `<br><b style="color:var(--alerta)">Falta: ${esc(faltas[i].join("; "))}</b>` : ""}</span></span>
      <span class="selo ${a?.nota != null ? (a.nota <= 2 || faltas[i].length ? "alerta" : "ok") : ""}">${a?.nota != null ? `nota ${a.nota}${faltas[i].length ? " · falta dado" : ""}` : "›"}</span></a>`;
  });
  const pendencia = (href, texto) => `<a class="lista-item linha" href="${href}" style="align-items:center"><span class="nome" style="font-size:.92rem">${texto}</span><span class="selo alerta">abrir ›</span></a>`;
  const filtros = [["", "Todos", o.elementos.length], ["avaliar", "A avaliar", o.elementos.length - feitos], ...(nAnt ? [["anterior", "Da anterior, a conferir", Object.keys(semDo).length]] : [])];
  $("#tela").innerHTML = `
    <div class="cartao"><strong>${feitos} de ${o.elementos.length} elementos avaliados</strong>${nFaltaDado
      ? ` <span style="color:var(--alerta)">· ${nFaltaDado} com nota, mas com dado faltando</span>` : ""}
      <div style="height:8px;background:#e5e9ef;border-radius:4px;margin-top:8px"><div style="height:8px;border-radius:4px;background:var(--ok);width:${Math.round(100 * feitos / o.elementos.length)}%"></div></div>
      ${nAnt ? `<p style="margin-top:10px"><b>${nAnt - sem.length} de ${nAnt} danos da vistoria anterior</b> conferidos.</p>` : ""}
      <p style="margin-top:10px">${final != null ? `<b>Nota final sugerida: ${final} – ${NOTAS_NORMA[final][0]}</b> (menor nota entre os elementos estruturais avaliados — sem juntas, guarda-corpo/guarda-rodas, pavimento e buzinotes — Anexo C).`
        : "A nota final sugerida aparece quando houver elementos estruturais avaliados."}</p>
      <p class="suave">${o.anterior ? `Vistoria anterior: ${dataBR(o.anterior.data)} (${esc(o.anterior.arquivo)}).` : "Sem a vistoria anterior no pacote."}</p>
      ${lacunas.length ? `<p style="color:var(--alerta)"><b>${lacunas.length} elemento(s) ficaram sem nota na ficha anterior</b>
        (${esc(lacunas.map(i => nomes[i].split(" – ")[0]).join(", "))}): avalie com atenção nesta vistoria.</p>` : ""}</div>
    ${nRoteiro ? pendencia(`#/roteiro/${enc(vid)}`, `Faltam ${nRoteiro} foto(s) do roteiro`) : ""}
    ${nFotos ? pendencia(`#/danos/${enc(vid)}`, `${nFotos} foto(s) de dano ou extra com dado faltando`) : ""}
    ${prox >= 0 || livres.length ? `<div class="botoes">
      ${prox >= 0 ? `<a class="botao" href="#/elemento/${enc(vid)}/${prox}">Próximo a avaliar: ${esc(nomes[prox].split(" – ")[0])}</a>` : ""}
      ${livres.length ? `<button id="livres" class="botao secundario">Continuam sem dano… (${livres.length})</button>` : ""}</div>` : ""}
    <div class="opcoes ${filtros.length > 2 ? "tres" : ""}" id="filtros" style="margin-top:14px">${filtros.map(([f, nome, n]) => `
      <label><input type="radio" name="filtro" value="${f}"><span>${nome} (${n})</span></label>`).join("")}</div>
    ${html}`;
  // lista filtrada: fica como estava ao voltar de um elemento
  const itens = [...document.querySelectorAll("[data-el]")];
  const filtrar = f => {
    Estado.avaliacaoFiltro = { vid, f };
    document.querySelector(`#filtros input[value="${f}"]`).checked = true;
    itens.forEach(x => { x.hidden = !!f && !x.dataset.f.split(" ").includes(f); });
    document.querySelectorAll("[data-titulo]").forEach(g => { g.hidden = !itens.some(x => !x.hidden && x.dataset.g === g.dataset.titulo); });
  };
  document.querySelectorAll("#filtros input").forEach(x => { x.onchange = () => filtrar(x.value); });
  const guardado = Estado.avaliacaoFiltro?.vid === vid ? Estado.avaliacaoFiltro.f : "";
  filtrar(filtros.some(([f, , n]) => f === guardado && n) ? guardado : "");
  if (Estado.avaliacaoEm != null) {   // volta para o elemento de onde saiu (ou o seguinte, se ele saiu da lista filtrada)
    const vistos = itens.filter(x => !x.hidden);
    (vistos.find(x => Number(x.dataset.el) >= Estado.avaliacaoEm) || vistos[vistos.length - 1])?.scrollIntoView({ block: "center" });
  }
  // grava na vistoria (lida de novo na hora) e refaz a lista sem sair do lugar
  const mudar = async (fn, aviso) => {
    try { await BD.atualizar("vistorias", vid, vv => { fn(vv); vv.atualizado_em = new Date().toISOString(); return vv; }); }
    catch (e) { console.error(e); return avisar("Não foi possível gravar: " + e.message, 5000); }
    const y = window.scrollY;
    Estado.avaliacaoEm = null;
    await telaAvaliacao(vid);
    window.scrollTo(0, y);
    avisar(aviso, 4000);
  };
  if ($("#livres")) $("#livres").onclick = async () => {
    const r = await janelaMarcar({
      titulo: "Continuam sem dano", texto: "Estavam sem dano na vistoria anterior e não têm nada registrado nesta. Desmarque o que você não viu ou o que tem dano novo.",
      itens: livres.map(i => ({ v: i, t: `${nomes[i]} · nota ${anteriorDe(o, i).nota}`, grupo: grupoElemento(o, i), marcado: true })),
      botao: n => n ? `Vi e continuam sem dano (${n})` : "Marque os elementos",
    });
    if (r) await mudar(vv => {
      for (const i of r.marcados) {
        const e = o.elementos[i], x = avaliacaoDe(vv, o, i) || { danos: [], descartados: [] };
        if (x.nota != null || x.danos?.length) continue;
        if (!vv.avaliacao.includes(x)) vv.avaliacao.push(x);
        Object.assign(x, { indice: i, tramo: e.tramo, elemento: e.elemento, nota: anteriorDe(o, i).nota, atualizado_em: new Date().toISOString() });
      }
    }, `${r.marcados.length} elemento(s) sem dano, com a nota da vistoria anterior.`);
  };
  // vários danos do mesmo tramo que continuam iguais: uma lista para confirmar de uma vez
  document.querySelectorAll("[data-permanecem]").forEach(b => {
    b.onclick = async () => {
      const g = b.dataset.permanecem;
      const r = await janelaMarcar({
        titulo: `${g}: permanecem como na anterior`, texto: "Desmarque o que piorou, foi reparado ou você não viu.",
        itens: doGrupo(g).map(({ i, j, dd }) => ({ v: `${i}|${j}`, t: `${nomes[i].split(" – ")[0]} – ${dd.dano} · ${descricaoDano(dd)}`, marcado: true })),
        botao: n => n ? `Vi e permanecem (${n})` : "Marque os danos",
      });
      if (r) await mudar(vv => { for (const x of r.marcados) { const [i, j] = x.split("|").map(Number); responderAnterior(vv, o, i, j, "permanece"); } },
        `${r.marcados.length} dano(s) já estão nesta vistoria. Faltam as fotos deles.`);
    };
  });
}

/* avaliação de um elemento: danos (os das fotos de dano entram sozinhos), EC, extensão, nota e a vistoria anterior.
 * Cada mudança é gravada na hora. */
async function telaElemento(vid, i) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  const e = o && o.elementos[i];
  if (!e) { location.hash = o ? `#/avaliacao/${enc(vid)}` : "#/"; return; }
  const nomes = nomesElementos(o);
  const lista = `#/avaliacao/${enc(vid)}`;
  Estado.avaliacaoEm = i;   // a lista volta para este elemento
  cabecalho(`${nomes[i].split(" – ")[0]} · avaliação`, `${e.detalhe || ""}${o.tramos.length > 1 ? ` · tramo ${e.tramo}` : ""}`, lista);
  const ant = anteriorDe(o, i), dsAnt = danosAnteriores(ant);
  const fotos = fotosDoElemento(v, o, i);
  const minis = await Promise.all(fotos.map(f => BD.ler("fotos", `${vid}#D${f.dano}`)));
  const a0 = avaliacaoDe(v, o, i);
  const av = a0 ? JSON.parse(JSON.stringify(a0)) : { nota: null, danos: [] };
  Object.assign(av, { indice: i, tramo: e.tramo, elemento: e.elemento });
  av.descartados = av.descartados || [];
  // buzinotes (DR1): quantidade existente (a contada na vistoria anterior ou a do SGE, quando houver) e danificada
  // (usuário, 02/10/2026)
  const buzinote = tipoElemento(e) === "drenagem";
  if (buzinote && av.existentes === undefined) av.existentes = ant?.existentes ?? e.quantidade ?? null;
  if (av.danificados == null) igualarBuzinotes(e, av, true);
  const nFoto = k => v.fotos.find(f => f.dano === k)?.n;

  // cada tipo de dano marcado nas fotos deste elemento vira uma linha (uma vez; se você remover, não volta)
  const mesclarFotos = () => {
    let novos = 0;
    for (const f of fotos) for (const tipo of f.danos || []) {
      const linha = av.danos.find(d => d.tipo === tipo);
      if (linha) { if (!(linha.fotos || []).includes(f.dano)) linha.fotos = [...(linha.fotos || []), f.dano]; }
      else if (!av.descartados.includes(tipo)) {
        av.danos.push({ dano: nomeDano(tipo), quant: null, localizacao: f.onde || null, extensao: null, ec: null,
          insuficiencia: null, causa: null, fotos: [f.dano], origem: "foto", tipo });
        novos++;
      }
    }
    return novos;
  };
  let fila = Promise.resolve();
  const salvar = () => {
    revisarRespostas(av, o, i);
    fila = fila.then(async () => {
      const vv = await BD.ler("vistorias", vid);
      av.atualizado_em = new Date().toISOString();
      vv.avaliacao = [...vv.avaliacao.filter(x => !(x.indice === i
        || (x.indice == null && x.elemento === e.elemento && x.tramo === e.tramo))), JSON.parse(JSON.stringify(av))];
      // a legenda automática das fotos deste elemento leva a localização dos danos (0.7.7): acompanha a mudança aqui
      for (const fo of vv.fotos) {
        if (!fo.dano || ehExtra(fo) || fo.legenda_editada || elDoRegistro(o, fo) !== e) continue;
        const locs = [...new Set((fo.danos || []).map(t => av.danos.find(d => d.tipo === t)?.localizacao).filter(Boolean))];
        fo.legenda = montarLegenda(o, e, fo.danos || [], locs.length ? locs.join("; ") : (fo.onde || ""));
      }
      vv.atualizado_em = av.atualizado_em;
      await BD.gravar("vistorias", vv);
    }).catch(err => { console.error(err); avisar("Não foi possível gravar: " + err.message, 5000); });
    return fila;
  };
  if (mesclarFotos()) salvar();

  const origem = d => d.fotos?.length ? `das fotos ${d.fotos.map(k => nFoto(k) ? `F${pad(nFoto(k))}` : "(excluída)").join(", ")}`
    : d.origem === "anterior" ? "da vistoria anterior" : "sem foto";
  const quant = lerQuant;
  let marcarFaltas = false;   // depois de tentar concluir com campo obrigatório vazio: campos vazios em vermelho
  // danos da vistoria anterior: a linha de cada um nesta vistoria (ou a que parece ser dele) e os que faltam responder
  const linhaDoAnterior = j => linhaDaAnterior(av, dsAnt, j) || (av.anteriores?.[j] ? null : av.danos.find(d => d.anterior == null && mesmoDano(d, dsAnt[j], e)));
  const semRespostaAqui = () => dsAnt.map((_, j) => j).filter(j => !av.anteriores?.[j]);
  const fotosDaLinha = d => (d?.fotos || []).map(k => nFoto(k)).filter(Boolean).map(x => `F${pad(x)}`).join(", ");
  /* grava a resposta dos danos js; na dúvida, pergunta se o dano já está nesta vistoria. false = desistiu (toque fora) */
  const responder = async (js, r) => {
    let ok = true;
    for (const j of js) {
      let dita = r === "nao_visto" ? null : undefined;
      const duvida = r === "permanece" || r === "evoluiu" ? linhasEmDuvida(av, dsAnt, j, e) : [];
      if (duvida.length) {
        const n = await janelaFaltas("Este dano já está nesta vistoria?", [`Na anterior: ${dsAnt[j].dano} · ${descricaoDano(dsAnt[j])}`],
          [...duvida.map(d => `Sim, é o ${fotosDaLinha(d) ? `da foto ${fotosDaLinha(d)}` : `Dano ${av.danos.indexOf(d) + 1}`}: ${d.dano || nomeDano(d.tipo)}`), "Não, é outro dano"], null);
        if (n == null) { ok = false; break; }
        dita = duvida[n] || null;
      }
      responderAnterior({ avaliacao: [av] }, o, i, j, r, false, dita);
    }
    salvar(); desenhar();
    return ok;
  };
  const htmlDanoAnterior = (dd, j) => {
    const r = av.anteriores?.[j], linha = linhasEmDuvida(av, dsAnt, j, e).length ? null : linhaDoAnterior(j), n = av.danos.indexOf(linha) + 1;
    const fs = fotosDaLinha(linha);
    return `<div class="dano-ant" data-dano-ant="${j}"><p><b>${esc(dd.dano)}</b></p><p class="suave">${esc(descricaoDano(dd))}</p>
      <div class="miniaturas" data-ant="${i}" data-dano="${j}"></div>
      <div class="respostas">${Object.entries(RESPOSTAS).map(([k, t]) => `<button class="${r === k ? "marcada" : ""}" aria-pressed="${r === k}" data-resp="${k}" data-do="${j}">${t}</button>`).join("")}</div>
      ${!linha ? "" : `<p class="suave">${r === "reparado" ? `O Dano ${n} desta vistoria ainda tem foto dele (${fs}). Se foi reparado, remova-o.`
        : `${r ? "É o" : "Parece ser o"} Dano ${n} desta vistoria${fs ? ` (${fs})` : r === "nao_visto" ? "" : ", ainda sem foto"}.`}</p>`}
      ${r === "reparado" || fs ? "" : `<a class="botao pequeno secundario" href="#/dano/${enc(vid)}/novo/-/${i}/${linha?.tipo ? enc(linha.tipo) : `ant:${j}`}">Tirar foto do dano</a>`}</div>`;
  };
  let prontas = null, desenhada = false;   // as fotos da anterior já abertas nesta tela não se abrem de novo a cada toque (a tela não pula)

  const desenhar = () => {
    const sug = notaSugerida(av, e);
    const alertas = [];
    const mf = marcarFaltas;
    const reais = av.danos.filter(d => !cartilhaNaoConta(d, e));   // sem o texto que não é dano (Cartilha)
    av.danos.forEach((d, j) => {
      const fs = faltasDano(d);
      if (fs.length) alertas.push(`${rotuloDano(d, j)}: falta ${listaE(fs)}.`);
      const q = alertaQuant(e, d);
      if (q) alertas.push(`Dano ${j + 1}: ${q} — confira a quantidade.`);
      if (cartilhaNaoConta(d, e))
        alertas.push(`Dano ${j + 1}: o texto não é dano da Cartilha e não conta para a nota sugerida. Tire-o ou troque pelo dano da Cartilha.`);
      const dd = dsAnt[d.anterior];
      if (dd && av.anteriores?.[d.anterior] === "evoluiu" && ["quant", "localizacao", "extensao", "ec"].every(c => String(d[c] ?? "") === String(dd[c] ?? ""))
        && (ant.danificados ?? null) === (av.danificados ?? null))
        alertas.push(`Dano ${j + 1}: piorou, mas está com os mesmos dados da vistoria anterior. Acerte a quantidade, a extensão ou o EC.`);
    });
    const ecs = reais.filter(d => d.ec != null).map(d => d.ec);
    if (av.nota != null && ecs.length && Math.min(...ecs) <= 2 && av.nota >= 4)
      alertas.push(`Dano com EC ${Math.min(...ecs)} e nota ${av.nota}: conferir a coerência (Anexos C e D).`);
    if (av.nota != null && av.nota <= 3 && !av.danos.some(d => d.insuficiencia))
      alertas.push("Nota 3 ou menor indica insuficiência estrutural: descreva-a no dano (pode ser depois, no escritório).");
    if (av.nota === 5 && reais.length) alertas.push("Nota 5 é sem danos (Anexo C), mas há danos registrados.");
    // sem dano, nota 4 ou 5 é escolha do vistoriador (4 = desgaste; usuário, 10/11/2026): não há alerta
    // "Manter como na anterior": os danos dela sem resposta permanecem (entram completos ou completam a linha que já é deles)
    // e a nota vem junto; elemento sem dano na anterior e nesta vistoria: só a nota
    const podeManter = !!ant && (dsAnt.length ? semRespostaAqui().length > 0 : !av.danos.length && ant.nota != null && av.nota !== ant.nota);
    if (buzinote) {
      if (av.existentes == null) alertas.push("Informe a quantidade de buzinotes existentes.");
      if (av.danificados != null && av.existentes != null && av.danificados > av.existentes)
        alertas.push("Há mais buzinotes danificados do que existentes.");
      if (av.danificados > 0 && !av.danos.length) alertas.push("Há buzinotes danificados: registre o dano (tipo) deles.");
      if (av.danificados == null && av.danos.length) alertas.push("Informe quantos buzinotes estão danificados.");
      else if (av.danos.length === 1 && Number.isInteger(av.danos[0].quant) && av.danos[0].quant !== av.danificados)
        alertas.push(`A quantidade do dano (${av.danos[0].quant}) está diferente dos danificados (${av.danificados}), que é o número que vai para a ficha. Acerte um dos dois.`);
    }
    const abertas = desenhada ? [...document.querySelectorAll("#tela [data-ant]")].filter(c => c.childElementCount) : [];
    $("#tela").innerHTML = `
      <div class="cartao">
        <h3>Vistoria anterior${o.anterior ? ` (${dataBR(o.anterior.data)})` : ""}</h3>
        ${ant && ant.nota == null ? `<p style="color:var(--alerta)"><b>Este elemento ficou sem nota na ficha anterior.</b>
          Registre a nota e os danos dele nesta vistoria (é a chance de completar a ficha).</p>` : ""}
        ${ant ? `<p>Nota: <b>${ant.nota != null ? `${ant.nota} – ${NOTAS_NORMA[ant.nota][0]}` : "não informada na ficha"}</b>${ant.existentes != null
            ? ` · ${ant.danificados ?? "?"} de ${ant.existentes} buzinotes ${esc(ant.rotulo_danificados || "danificados")}` : ""}</p>
          ${dsAnt.length ? dsAnt.map(htmlDanoAnterior).join("") : `<p class="suave">Sem dano registrado.</p>`}
          ${podeManter ? `<div class="botoes"><button id="copiar" class="botao secundario">Manter como na anterior</button></div>` : ""}`
          : `<p class="suave">${e.novo_desde ? "Elemento novo: entra na ficha a partir desta vistoria." : "Este elemento não está na ficha anterior."}</p>`}
      </div>
      ${buzinote ? `<div class="cartao"><h3>Quantidade de buzinotes</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <label class="campo${classeFalta(mf, av.existentes)}" style="margin:0"><span>${rotuloCampo(`Existentes${e.quantidade ? ` (SGE: ${e.quantidade})` : ""}`, true)}</span>
            <input id="bz-exist" type="text" inputmode="numeric" value="${esc(av.existentes ?? "")}"></label>
          <label class="campo" style="margin:0"><span>Danificados</span>
            <input id="bz-dan" type="text" inputmode="numeric" value="${esc(av.danificados ?? "")}"></label>
        </div></div>` : ""}
      <h2>Fotos de dano deste elemento</h2>
      ${fotos.length ? `<div class="miniaturas">${fotos.map((f, j) => `<a href="#/dano/${enc(vid)}/${f.dano}/-/${i}"><img src="${minis[j]?.miniatura || ""}" alt="F${pad(f.n)}"><span>F${pad(f.n)}</span></a>`).join("")}</div>` : `<p class="suave">Nenhuma foto de dano deste elemento.</p>`}
      <div class="botoes"><a class="botao secundario" href="#/dano/${enc(vid)}/novo/-/${i}">+ Foto de dano deste elemento</a></div>
      <h2>Danos nesta vistoria</h2>
      ${av.danos.length ? `<p class="suave">Os campos com <span class="obrig">*</span> são obrigatórios.</p>` : ""}
      ${av.danos.map((d, j) => `
        <div class="cartao" data-j="${j}">
          <div class="linha"><strong>Dano ${j + 1}</strong><span class="suave">${esc(origem(d))}</span></div>
          <label class="campo${classeFalta(mf, d.dano)}"><span>${rotuloCampo("Dano", true)}</span><textarea data-campo="dano" rows="2">${esc(d.dano || "")}</textarea></label>
          <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px">
            <label class="campo${classeFalta(mf, d.quant)}" style="margin:0"><span>${rotuloCampo("Quant.", true)}</span><input type="text" inputmode="decimal" data-campo="quant" value="${esc(d.quant ?? "")}"></label>
            <label class="campo${classeFalta(mf, d.localizacao)}" style="margin:0"><span>${rotuloCampo("Localização", true)}</span><input type="text" data-campo="localizacao" value="${esc(d.localizacao || "")}"></label>
          </div>
          <label class="campo${classeFalta(mf, d.extensao)}"><span>${rotuloCampo("Extensão relativa", true)}</span><select data-campo="extensao"><option value="">—</option>
            ${EXTENSOES.map(x => `<option ${d.extensao === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label>
          ${htmlEC(d, e, mf)}
          <details ${d.insuficiencia || d.causa ? "open" : ""}><summary>Insuficiência estrutural e causa provável (opcional)</summary>
            <label class="campo"><span>Insuficiência estrutural</span><textarea data-campo="insuficiencia" rows="2">${esc(d.insuficiencia || "")}</textarea></label>
            <label class="campo"><span>Causa provável</span><textarea data-campo="causa" rows="2">${esc(d.causa || "")}</textarea></label>
          </details>
          <div class="opcoes" style="margin-top:6px"><button class="botao secundario" data-repetir="${j}" style="min-height:44px;font-size:.92rem">Repetir em outros</button>
            <button class="botao perigo" data-remover="${j}" style="min-height:44px;font-size:.92rem">Remover</button></div>
        </div>`).join("") || `<div class="vazio">Nenhum dano registrado neste elemento.</div>`}
      <div class="opcoes"><button id="add-dano" class="botao secundario">+ Dano sem foto</button><button id="sem-dano" class="botao secundario">Sem dano</button></div>
      <h2>Nota do elemento <span class="obrig">*</span></h2>
      <p class="suave">${sug != null ? `Sugerida: <b>${sug} – ${NOTAS_NORMA[sug][0]}</b> ${reais.length ? "(menor EC dos danos, no máximo 4)" : "(sem dano; 4 se a estrutura tiver desgaste)"}.`
        : "Preencha o EC dos danos para ver a nota sugerida."}</p>
      <div class="notas${mf && av.nota == null ? " falta" : ""}">${[5, 4, 3, 2, 1].map(n => `<button class="nota ${av.nota === n ? "marcada" : ""}" data-nota="${n}"><b>${n}</b><span>${NOTAS_NORMA[n][0]}</span></button>`).join("")}</div>
      <p class="suave" style="margin-top:8px">${av.nota != null ? `<b>${av.nota} – ${NOTAS_NORMA[av.nota][0]}:</b> ${NOTAS_NORMA[av.nota][1]}` : "Toque na nota (Anexo C da DNIT 010/2024-PRO)."}</p>
      ${alertas.length ? `<div class="cartao" style="border-color:var(--alerta)">${alertas.map(t => `<p>⚠ ${esc(t)}</p>`).join("")}</div>` : ""}
      <div class="botoes">
        <button id="concluir" class="botao">Concluir e ir ao próximo</button>
        <a class="botao secundario" href="${lista}">Voltar à lista</a>
      </div>`;
    abertas.forEach(c => document.querySelector(`#tela [data-ant="${i}"][data-dano="${c.dataset.dano}"]`)?.replaceWith(c));
    desenhada = true;
    prontas = porFotosAnteriores(o);

    // como o dano da anterior está hoje: o que permanece, piorou ou não foi visto entra nos danos desta vistoria
    document.querySelectorAll("[data-resp]").forEach(b => {
      b.onclick = async () => {
        const j = Number(b.dataset.do), r = b.dataset.resp;
        if (!await responder([j], r)) return;
        const linha = linhaDaAnterior(av, dsAnt, j);
        if (r === "evoluiu") {
          document.querySelector(`#tela [data-j="${av.danos.indexOf(linha)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
          avisar("O dano já vem com os dados da vistoria anterior: acerte a quantidade, a extensão e o EC.", 5000);
        } else if (r === "permanece" && av.anteriores?.[j] === "evoluiu")
          avisar("A quantidade, a extensão ou o EC deste dano está pior que na vistoria anterior, então ele fica como \"Piorou\".", 6000);
        else if (r === "reparado" && linha)
          avisar("Este dano tem foto nesta vistoria, então ele continua no elemento. Se foi reparado, remova o dano ou exclua a foto.", 7000);
      };
    });

    document.querySelectorAll("[data-j]").forEach(cartao => {
      const d = av.danos[Number(cartao.dataset.j)];
      cartao.querySelectorAll("[data-campo]").forEach(c => {
        const campo = c.dataset.campo;
        if (c.tagName === "SELECT") c.onchange = () => { d[campo] = c.value || null; salvar(); desenhar(); };
        else {
          c.oninput = () => {
            d[campo] = campo === "quant" ? quant(c.value) : (c.value.trim() || null);
            if (campo === "quant") igualarBuzinotes(e, av, true);
            // campo vazio marcado em vermelho: sai do vermelho ao ser preenchido (sem redesenhar, para não perder o foco)
            if (marcarFaltas) c.closest(".campo")?.classList.toggle("falta", vazio(d[campo]));
          };
          // quantidade e localização mudam os avisos (item 8), e a descrição muda o dano da Cartilha e o aviso dela:
          // redesenha ao sair do campo
          c.onchange = ["quant", "localizacao", ...(cartilha() ? ["dano"] : [])].includes(campo) ? () => { salvar(); desenhar(); } : salvar;
        }
      });
      cartao.querySelectorAll("[data-ec]").forEach(b => { b.onclick = () => { d.ec = Number(b.dataset.ec); salvar(); desenhar(); }; });
    });
    if (buzinote) for (const [id, campo] of [["#bz-exist", "existentes"], ["#bz-dan", "danificados"]]) {
      $(id).oninput = ev => {
        const t = ev.target.value.trim(); av[campo] = /^\d+$/.test(t) ? Number(t) : null;
        if (campo === "danificados") igualarBuzinotes(e, av, false);
      };
      $(id).onchange = () => { salvar(); desenhar(); };
    }
    document.querySelectorAll("[data-remover]").forEach(b => {
      b.onclick = () => {
        const d = av.danos[Number(b.dataset.remover)];
        if (!confirm(`Remover o dano "${d.dano || ""}" deste elemento?`)) return;
        if (d.tipo) av.descartados.push(d.tipo);
        if (d.anterior != null && av.anteriores) delete av.anteriores[d.anterior];   // volta a pedir a resposta
        av.danos.splice(Number(b.dataset.remover), 1);
        salvar(); desenhar();
      };
    });
    // o mesmo dano em vários elementos iguais (ex.: armadura sem cobrimento em todas as vigas): copia a linha (0.9.0)
    document.querySelectorAll("[data-repetir]").forEach(b => {
      b.onclick = async () => {
        const d = av.danos[Number(b.dataset.repetir)], fs = faltasDano(d);
        if (fs.length) return avisar(`Preencha antes: ${listaE(fs)}.`);
        const letras = x => x.elemento.replace(/\d.*$/, "");
        const iguais = o.elementos.map((x, j) => j).filter(j => j !== i && tipoElemento(o.elementos[j]) === tipoElemento(e) && letras(o.elementos[j]) === letras(e));
        if (!iguais.length) return avisar("A OAE não tem outro elemento deste tipo.");
        await fila;
        const vv = await BD.ler("vistorias", vid);
        const tem = j => (avaliacaoDe(vv, o, j)?.danos || []).some(x => cartilhaNormal(x.dano) === cartilhaNormal(d.dano));
        const itens = iguais.filter(j => !tem(j)).map(j => ({ v: j, t: nomes[j], grupo: grupoElemento(o, j), marcado: false }));
        if (!itens.length) return avisar("Os outros elementos deste tipo já têm este dano.");
        const r = await janelaMarcar({
          titulo: "Repetir este dano em…", texto: `${d.dano} · ${descricaoDano(d)}. Confira depois a quantidade e a localização de cada um.`, itens,
          botao: n => n ? `Repetir em ${n} elemento(s)` : "Marque os elementos",
          opcao: av.nota != null ? { t: `Dar também a nota ${av.nota} aos que ainda não têm nota`, marcado: true } : null,
        });
        if (!r) return;
        await BD.atualizar("vistorias", vid, x => {
          for (const j of r.marcados) {
            const ej = o.elementos[j], y = avaliacaoDe(x, o, j) || { nota: null, danos: [], descartados: [] };
            if (!x.avaliacao.includes(y)) x.avaliacao.push(y);
            const { fotos: _f, anterior: _a, pela_foto: _p, ...linha } = d;
            y.danos = [...(y.danos || []), { ...linha, tipo: tipoLivre(y.danos, nomeDano(d.tipo) || d.dano), fotos: [], origem: "manual" }];
            if (y.nota == null && r.opcao) y.nota = av.nota;
            Object.assign(y, { indice: j, tramo: ej.tramo, elemento: ej.elemento, atualizado_em: new Date().toISOString() });
          }
          x.atualizado_em = new Date().toISOString();
          return x;
        });
        avisar(`Dano repetido em ${r.marcados.length} elemento(s).`);
      };
    });
    // com a Cartilha, o dano sai da lista dela para o elemento (ou "Outro dano", escrito à mão)
    $("#add-dano").onclick = async () => {
      const nome = cartilha() ? await escolherDanoCartilha(e) : "";
      if (nome == null) return;
      av.danos.push({ dano: nome, quant: null, localizacao: null, extensao: null, ec: null, insuficiencia: null, causa: null, fotos: [], origem: "manual",
        ...(nome ? { tipo: tipoLivre(av.danos, nome) } : {}) });
      avisar("Dano sem foto: se possível, registre também a foto do dano.", 4000);
      salvar(); desenhar();
      const novo = document.querySelector(`[data-j="${av.danos.length - 1}"]`);
      novo?.scrollIntoView({ behavior: "smooth" });
      if (!nome) novo?.querySelector('[data-campo="dano"]')?.focus({ preventScroll: true });
    };
    $("#sem-dano").onclick = () => {
      if (fotos.length && !confirm("Este elemento tem foto de dano. Marcar mesmo como sem dano?")) return;
      if (av.danos.length && !fotos.length && !confirm("Remover os danos registrados e marcar como sem dano?")) return;
      av.descartados = [...new Set([...av.descartados, ...av.danos.map(d => d.tipo).filter(Boolean)])];
      av.danos = [];
      if (dsAnt.length) av.anteriores = Object.fromEntries(dsAnt.map((_, j) => [j, "reparado"]));
      // sem dano, 4 ou 5 valem (10/11/2026): o 4 já marcado fica; nota menor ou vazia vira 5
      if (av.nota == null || av.nota < 4) av.nota = 5;
      salvar(); desenhar();
    };
    document.querySelectorAll("[data-nota]").forEach(b => { b.onclick = () => { av.nota = Number(b.dataset.nota); delete av.nota_copiada; salvar(); desenhar(); }; });
    // a volta da foto do dano cai no mesmo dano
    document.querySelectorAll("#tela .dano-ant a.botao").forEach(a => {
      a.onclick = () => { Estado.elementoEm = { vid, i, j: a.closest("[data-dano-ant]").dataset.danoAnt }; };
    });
    if ($("#copiar")) $("#copiar").onclick = async () => {
      // o que já foi preenchido nesta vistoria fica (até a 0.7.8 o botão trocava tudo e as linhas das fotos voltavam sem
      // quantidade e extensão — campo, 27/10/2026)
      if (dsAnt.length && !await responder(semRespostaAqui(), "permanece")) return;
      // a nota também, inclusive sem dano: 4 sem dano vale (desgaste; usuário, 10/11/2026)
      const igual = dsAnt.every((_, j) => av.anteriores[j] === "permanece") && av.danos.length === dsAnt.length;
      if (igual && ant.nota != null && av.nota !== ant.nota && (av.nota == null || confirm(`Trocar a nota ${av.nota} pela da vistoria anterior (${ant.nota})?`))) av.nota = ant.nota;
      salvar(); desenhar();
      avisar("Copiado da vistoria anterior. Confira e ajuste o que mudou.", 4000);
    };
    $("#concluir").onclick = async () => {
      // campos obrigatórios (usuário, 27/10/2026): não conclui e diz qual falta; os vazios ficam em vermelho
      const faltas = faltasElemento(o, i, av);
      if (faltas.length) {
        await janelaFaltas(`Falta preencher no ${nomes[i].split(" – ")[0]}`, faltas);
        marcarFaltas = true;
        desenhar();
        const campo = document.querySelector(".campo.falta, .notas.falta");
        campo?.scrollIntoView({ behavior: "smooth", block: "center" });
        campo?.querySelector?.("input, textarea, select")?.focus({ preventScroll: true });
        return;
      }
      // dano da anterior sem resposta: lembra, mas não impede
      const sem = semRespostaAqui();
      if (sem.length && !await janelaFaltas(`Falta dizer como ${sem.length > 1 ? "estão estes danos" : "está este dano"} da vistoria anterior`,
        sem.map(j => dsAnt[j].dano), ["Responder agora", "Concluir assim mesmo"])) {
        document.querySelector(`[data-dano-ant="${sem[0]}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      await salvar();
      const vv = await BD.ler("vistorias", vid), semDe = new Set(semResposta(vv, o).map(x => x.i));
      const falta = j => j !== i && (semDe.has(j) || !elementoCompleto(vv, o, j));
      const prox = o.elementos.findIndex((x, j) => j > i && falta(j));
      const primeiro = o.elementos.findIndex((x, j) => falta(j));
      location.hash = prox >= 0 ? `#/elemento/${enc(vid)}/${prox}` : primeiro >= 0 ? `#/elemento/${enc(vid)}/${primeiro}` : `#/avaliacao/${enc(vid)}`;
    };
  };
  desenhar();
  const em = Estado.elementoEm;
  Estado.elementoEm = null;
  const irAoDano = () => document.querySelector(`[data-dano-ant="${em.j}"]`)?.scrollIntoView({ block: "start" });
  if (em?.vid === vid && em.i === i) { irAoDano(); prontas.then(irAoDano); }   // de novo com as fotos abertas, que empurram a tela
}

/* ---------- anotações de campo (parte 5) ----------
 * Só o que precisa ser visto no local. Os textos da ficha (observação do Anexo B, aspectos especiais, deficiências
 * funcionais e laudo com a nota final) são redigidos depois, no computador, a partir da vistoria exportada
 * (decisão do usuário, 02/10/2026). Ficam em v.anotacoes, separados dos campos finais da ficha. */
const ASPECTOS = ["Acesso difícil", "Nível d'água alto", "Vegetação densa", "Elemento encoberto ou sem acesso",
  "Obras próximas", "Tráfego intenso", "Chuva durante a vistoria"];
const DEFICIENCIAS = ["Ponte sem acostamento", "Pista mais estreita que a rodovia", "Calçada para pedestres inexistente",
  "Guarda-corpo ausente ou inadequado", "Defensa ausente nos acessos", "Sinalização deficiente",
  "Gabarito insuficiente", "Drenagem da pista deficiente (acúmulo de água)", "Degrau/recalque na transição com o aterro",
  "Iluminação inexistente ou deficiente"];

async function telaAnotacoes(vid) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Anotações de campo", `${o.item}. ${o.nome}`, `#/vistoria/${enc(vid)}`);
  const a = { aspectos: [], aspectos_texto: "", deficiencias: [], deficiencias_texto: "", observacoes: "", ...(v.anotacoes || {}) };
  let fila = Promise.resolve();
  const salvar = () => {
    fila = fila.then(async () => {
      const vv = await BD.ler("vistorias", vid);
      vv.anotacoes = { ...a, atualizado_em: new Date().toISOString() };
      vv.atualizado_em = vv.anotacoes.atualizado_em;
      await BD.gravar("vistorias", vv);
    }).catch(e => { console.error(e); avisar("Não foi possível gravar: " + e.message, 5000); });
  };
  const fichas = (id, lista, marcados) => `<div class="fichas" id="${id}">${[...new Set([...lista, ...marcados])].map(t => `
    <label><input type="checkbox" value="${esc(t)}" ${marcados.includes(t) ? "checked" : ""}><span>${esc(t)}</span></label>`).join("")}</div>`;
  const ant = o.anterior;
  $("#tela").innerHTML = `
    <div class="cartao"><p>Anote aqui só o que precisa ser visto no local. Os textos da ficha (observação, aspectos
      especiais, deficiências e o laudo com a nota final) serão redigidos depois, no computador, a partir da vistoria
      exportada. O ditado por voz do teclado funciona nos campos de texto.</p></div>
    <h2>Aspectos especiais</h2>
    ${fichas("aspectos", ASPECTOS, a.aspectos)}
    <label class="campo"><span>Detalhes (opcional)</span>
      <textarea id="aspectos-texto" rows="2" placeholder="Ex.: encontro E1 encoberto por solo; acesso ao LD só pela margem">${esc(a.aspectos_texto)}</textarea></label>
    <h2>Deficiências funcionais</h2>
    ${fichas("deficiencias", DEFICIENCIAS, a.deficiencias)}
    <div id="defensa"></div>
    <label class="campo"><span>Outras / detalhes (opcional)</span>
      <textarea id="deficiencias-texto" rows="2" placeholder="Ex.: defensa ausente só no acesso do E2, lado LD">${esc(a.deficiencias_texto)}</textarea></label>
    <h2>Observações para o laudo</h2>
    <label class="campo"><span>O que você quer que conste no laudo (opcional)</span>
      <textarea id="observacoes" rows="4" placeholder="Ex.: erosão no aterro do A2 avançou desde a vistoria anterior">${esc(a.observacoes)}</textarea></label>
    ${ant ? `<h2>Vistoria anterior (${dataBR(ant.data)})</h2>
      <details class="cartao"><summary>Observação do Anexo B</summary><p style="white-space:pre-wrap">${esc(ant.observacao || "—")}</p></details>
      <details class="cartao"><summary>Laudo</summary><p style="white-space:pre-wrap">${esc(ant.laudo || "—")}</p></details>` : ""}
    <div class="botoes"><a class="botao" href="#/vistoria/${enc(vid)}">Concluir</a></div>`;
  // falta de defensa: o dano fica em A1/A2 (combinado com o usuário); se marcada aqui, oferece registrar lá (item 7)
  const acessos = o.elementos.map((e, i) => ({ e, i })).filter(({ e }) => /^A\d+$/.test(e.elemento) && tipoElemento(e) === "acesso");
  const desenharDefensa = async () => {
    const caixa = $("#defensa");
    if (!caixa) return;
    const vv = await BD.ler("vistorias", vid);
    const faltam = acessos.filter(({ i }) => !(avaliacaoDe(vv, o, i)?.danos || []).some(d => /defensa/i.test(d.dano || "")));
    caixa.innerHTML = a.deficiencias.includes("Defensa ausente nos acessos") && acessos.length
      ? faltam.length
        ? `<div class="cartao" style="border-color:var(--alerta)"><p>A falta de defensa é registrada como dano nos acessos
            (${acessos.map(x => x.e.elemento).join(" e ")}), na avaliação dos elementos.</p>
            <div class="botoes"><button id="reg-defensa" class="botao secundario">Registrar em ${faltam.map(x => x.e.elemento).join(" e ")}</button></div></div>`
        : `<p class="suave">✅ Defensa ausente já registrada em ${acessos.map(x => x.e.elemento).join(" e ")}.</p>`
      : "";
    const b = $("#reg-defensa");
    if (b) b.onclick = async () => {
      await fila;
      const v2 = await BD.ler("vistorias", vid);
      for (const { e, i } of faltam) {
        const av = avaliacaoDe(v2, o, i) || { nota: null, danos: [], descartados: [] };
        Object.assign(av, { indice: i, tramo: e.tramo, elemento: e.elemento, atualizado_em: new Date().toISOString() });
        av.danos = [...(av.danos || []), { dano: "Defensa ausente", quant: null, localizacao: "LD e LE", extensao: ">80%", ec: 3,
          insuficiencia: null, causa: null, fotos: [], origem: "anotacao" }];
        v2.avaliacao = [...v2.avaliacao.filter(x => !(x.indice === i || (x.indice == null && x.elemento === e.elemento && x.tramo === e.tramo))), av];
      }
      v2.atualizado_em = new Date().toISOString();
      await BD.gravar("vistorias", v2);
      avisar(`Registrado em ${faltam.map(x => x.e.elemento).join(" e ")} (EC 3, >80%, LD e LE). Confira a nota na avaliação.`, 5000);
      desenharDefensa();
    };
  };
  desenharDefensa();
  for (const [id, campo] of [["aspectos", "aspectos"], ["deficiencias", "deficiencias"]]) {
    document.querySelectorAll(`#${id} input`).forEach(i => {
      i.onchange = () => {
        a[campo] = [...document.querySelectorAll(`#${id} input:checked`)].map(x => x.value);
        salvar();
        if (campo === "deficiencias") desenharDefensa();
      };
    });
  }
  for (const [id, campo] of [["#aspectos-texto", "aspectos_texto"], ["#deficiencias-texto", "deficiencias_texto"], ["#observacoes", "observacoes"]]) {
    $(id).oninput = ev => { a[campo] = ev.target.value; };
    $(id).onchange = salvar;
  }
  // a placa da OAE (ano de construção e trem-tipo, desde 05/10/2026) saiu em 27/10/2026, a pedido do usuário; o que
  // já foi anotado em vistorias antigas continua em v.anotacoes.placa e o importar_vistoria.py ainda o usa
}

/* ---------- exportar (parte 6.1) ----------
 * Um .zip por vistoria, com a vistoria (JSON no formato do gerar.py) e as fotos na qualidade original (a opção de
 * reduzi-las saiu na 0.8.3), salvo na pasta Downloads do celular e mandado ao PC pelo WhatsApp ou pelo OneDrive. Uma
 * vistoria por vez ou várias de uma vez ("Exportar várias", 0.8.3). Montado aqui mesmo, sem internet: zip sem
 * compressão (as fotos já são JPEG), com CRC32. */
const CRC_TAB = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TAB[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/* arquivos: [{nome, blob}] -> Blob .zip (método "stored"; nomes em UTF-8) */
async function montarZip(arquivos, progresso) {
  const agora = new Date();
  const hora = (agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1);
  const dia = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
  const te = new TextEncoder(), partes = [], central = [];
  let pos = 0, tamCentral = 0;
  for (const [i, a] of arquivos.entries()) {
    const dados = new Uint8Array(await a.blob.arrayBuffer());
    const crc = crc32(dados), nome = te.encode(a.nome), n = dados.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, hora, true); lh.setUint16(12, dia, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, n, true); lh.setUint32(22, n, true); lh.setUint16(26, nome.length, true); lh.setUint16(28, 0, true);
    partes.push(lh.buffer, nome, a.blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, hora, true); ch.setUint16(14, dia, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, n, true); ch.setUint32(24, n, true); ch.setUint16(28, nome.length, true);
    ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true); ch.setUint32(42, pos, true);
    central.push(ch.buffer, nome);
    pos += 30 + nome.length + n;
    tamCentral += 46 + nome.length;
    progresso?.(i + 1, arquivos.length);
  }
  const fim = new DataView(new ArrayBuffer(22));
  fim.setUint32(0, 0x06054b50, true); fim.setUint16(4, 0, true); fim.setUint16(6, 0, true);
  fim.setUint16(8, arquivos.length, true); fim.setUint16(10, arquivos.length, true);
  fim.setUint32(12, tamCentral, true); fim.setUint32(16, pos, true); fim.setUint16(20, 0, true);
  return new Blob([...partes, ...central, fim.buffer], { type: "application/zip" });
}
const mb = bytes => bytes < 943718 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${num(bytes / 1048576, bytes < 10485760 ? 1 : 0)} MB`;
const horaLocal = iso => new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

/* conferência antes de exportar: o que falta (pode exportar assim mesmo, ex.: cópia de segurança) */
function conferencia(v, o) {
  const st = v.roteiro_status || {};
  const itens = [];
  const add = (ok, texto, lista = []) => itens.push({ ok, texto, lista });
  const pend = o.roteiro.filter(r => !st[r.n]);
  add(!pend.length, pend.length ? `Roteiro: ${pend.length} foto(s) pendente(s) (${pend.slice(0, 6).map(r => `R${pad(r.n)}`).join(", ")}${pend.length > 6 ? "…" : ""})` : "Roteiro completo");
  const inc = v.fotos.filter(f => f.dano && !danoCompleto(f));
  add(!inc.length, inc.length ? `Fotos de dano/extras com dado faltando: ${inc.map(f => `F${pad(f.n)}`).join(", ")}` : "Fotos de dano e extras completas");
  const naoAv = o.elementos.filter((e, i) => avaliacaoDe(v, o, i)?.nota == null);
  add(!naoAv.length, naoAv.length ? `Avaliação: ${naoAv.length} de ${o.elementos.length} elemento(s) sem nota` : "Todos os elementos avaliados");
  const saiu = v.avaliacao.filter(a => a.indice == null && a.nota != null && !o.elementos.some(e => chaveEl(e) === chaveEl(a)));   // o pacote novo não tem mais o elemento
  if (saiu.length) add(false, `${saiu.length} elemento(s) avaliado(s) que saíram do cadastro e não entram na ficha:`, saiu.map(a => `${a.elemento} (tramo ${a.tramo}) – nota ${a.nota}`));
  // campos obrigatórios (0.7.9): elemento por elemento, o que falta (os sem nota já estão na linha de cima)
  const nomesC = nomesElementos(o);
  const faltando = o.elementos.map((e, i) => [i, faltasElemento(o, i, avaliacaoDe(v, o, i)).filter(t => t !== "nota do elemento")])
    .filter(([, fs]) => fs.length);
  add(!faltando.length, faltando.length ? `Falta preencher campo obrigatório em ${faltando.length} elemento(s):`
    : "Danos com todos os campos obrigatórios (quantidade, localização, extensão e EC)",
    faltando.map(([i, fs]) => `${nomeCurto(o, nomesC, i)} – ${fs.join("; ")}`));
  const semGps = v.fotos.filter(f => f.lat == null);
  add(!semGps.length, semGps.length ? `${semGps.length} foto(s) sem GPS: ${semGps.slice(0, 8).map(f => `F${pad(f.n)}`).join(", ")}` : "Todas as fotos com GPS");
  // fotos longe da OAE (no teste de 02/10/2026, fotos a 234 km só foram percebidas no computador)
  const longe = v.fotos.filter(f => distFoto(o, f) > LIMITE_FOTO_M);
  add(!longe.length, longe.length ? `${longe.length} foto(s) a mais de ${LIMITE_FOTO_M} m da coordenada da OAE (a ${textoDist(Math.max(...longe.map(f => distFoto(o, f))))} no máximo): ${longe.slice(0, 8).map(f => `F${pad(f.n)}`).join(", ")}${longe.length > 8 ? "…" : ""}`
    : "Fotos tiradas junto à OAE");
  const nomes = nomesElementos(o), nome = i => nomeCurto(o, nomes, i);
  const corta = l => l.slice(0, 12).concat(l.length > 12 ? [`e mais ${l.length - 12}`] : []);
  if (o.anterior) {   // danos da vistoria anterior (0.9.0)
    const sem = semResposta(v, o), nv = danosDaAnterior(o).filter(({ i, j }) => avaliacaoDe(v, o, i)?.anteriores?.[j] === "nao_visto");
    add(!sem.length, sem.length ? `Vistoria anterior: ${sem.length} dano(s) sem dizer se permanecem, pioraram ou foram reparados:`
      : "Danos da vistoria anterior todos conferidos", corta(sem.map(({ i, dd }) => `${nome(i)} – ${dd.dano}`)));
    if (nv.length) add(false, `Não deu para ver ${nv.length} dano(s) da vistoria anterior:`, corta(nv.map(({ i, dd }) => `${nome(i)} – ${dd.dano}`)));
    // nota que melhorou sem nenhum dano marcado como reparado
    const sobe = o.elementos.map((e, i) => i).filter(i => {
      const x = avaliacaoDe(v, o, i), y = anteriorDe(o, i);
      return x?.nota != null && y?.nota != null && x.nota > y.nota && danosAnteriores(y).length && !Object.values(x.anteriores || {}).includes("reparado");
    });
    if (sobe.length) add(false, "Nota melhor que a da vistoria anterior sem dano reparado:",
      corta(sobe.map(i => `${nome(i)} – era ${anteriorDe(o, i).nota}, agora ${avaliacaoDe(v, o, i).nota}`)));
  }
  // dano que veio da anterior e continua, sem foto desta vistoria
  const semFoto = o.elementos.flatMap((e, i) => (avaliacaoDe(v, o, i)?.danos || []).filter(d => d.origem === "anterior" && !d.fotos?.length
    && avaliacaoDe(v, o, i).anteriores?.[d.anterior] !== "nao_visto").map(d => `${nome(i)} – ${d.dano}`));
  if (semFoto.length) add(false, `${semFoto.length} dano(s) da vistoria anterior que continuam, sem foto de dano nesta vistoria:`, corta(semFoto));
  // nota que não combina com o dano registrado (0.9.0)
  const notas = [];
  o.elementos.forEach((e, i) => {
    const x = avaliacaoDe(v, o, i), ecs = (x?.danos || []).map(d => d.ec).filter(Boolean), pior = ecs.length ? Math.min(...ecs) : null;
    if (x?.nota == null) return;
    if (x.nota <= 3 && !x.danos?.length) notas.push(`${nome(i)} – nota ${x.nota} sem nenhum dano`);
    else if (x.nota === 5 && x.danos?.length) notas.push(`${nome(i)} – nota 5 com dano registrado`);
    else if (pior != null && pior <= 2 && x.nota >= 4) notas.push(`${nome(i)} – nota ${x.nota} com dano de EC ${pior}`);
    else if (pior != null && x.nota <= pior - 2) notas.push(`${nome(i)} – nota ${x.nota}, mas o pior dano tem EC ${pior}`);
  });
  add(!notas.length, notas.length ? "Nota a conferir com o dano registrado:" : "Notas coerentes com os danos", corta(notas));
  // quantidades estranhas (item 8)
  const quants = alertasQuant(v, o);
  add(!quants.length, quants.length ? `Quantidades a conferir: ${quants.slice(0, 4).join("; ")}${quants.length > 4 ? "…" : ""}` : "Quantidades coerentes");
  // EC e texto do dano pela Cartilha (0.8.0): o app só avisa; o importar_vistoria.py confere igual no escritório
  if (cartilha()) {
    const cart = [];
    o.elementos.forEach((e, i) => (avaliacaoDe(v, o, i)?.danos || []).forEach(d => {
      const t = d.dano || d.tipo || "";
      const aviso = cartilhaConferir(t, d.ec, d.extensao, e) || cartilhaCampo(cartilhaNaoDano(t, e)[0]?.aviso);
      if (aviso) cart.push(`${nomeCurto(o, nomesC, i)} – ${aviso}`);
    }));
    add(!cart.length, cart.length ? `Cartilha: ${cart.length} dano(s) a conferir (o app só avisa):` : "EC dos danos de acordo com a Cartilha", cart);
  }
  const an = v.anotacoes || {};
  add(true, an.aspectos?.length || an.deficiencias?.length || an.aspectos_texto || an.deficiencias_texto || an.observacoes
    ? "Anotações de campo preenchidas" : "Sem anotações de campo (opcional)");
  return itens;
}

/* nome do .zip de uma vistoria (o importar_vistoria.py procura vistoria_*.zip) */
const nomeZipDe = v => `vistoria_${v.oae}_${v.data}.zip`;
/* foto f da vistoria v entre as guardadas no aparelho (loja "fotos": uma por foto do roteiro e por foto de dano ou extra) */
const blobFoto = (v, lojas, f) => lojas.find(x => x.id === (f.roteiro != null ? `${v.id}#R${f.roteiro}` : `${v.id}#D${f.dano}`))?.blob;
const tamanhoFotos = (v, lojas) => v.fotos.reduce((s, f) => s + (blobFoto(v, lojas, f)?.size || 0), 0);

/* ---------- ficha e relatório fotográfico (0.9.0) ----------
 * O app monta os dois, em PDF e em planilha, com o que foi registrado (documentos.js); o que não foi preenchido sai em
 * branco. Ficam guardados no aparelho até a vistoria mudar, e vão no .zip junto com os originais. */
const chaveDocs = vid => `docs:${vid}`;
/* valem enquanto não mudarem a vistoria, o app nem o pacote (nome da OAE, contrato, logo) */
const pacoteDe = () => Estado.pacote?.gerado_em ?? null;
const docsEmDia = (docs, v) => !!docs && docs.base === v.atualizado_em && docs.app === VERSAO_APP && docs.pacote === pacoteDe();
async function gerarDocumentos(v, o, passo) {
  const r = await Documentos.gerar({ v, o, doc: docPacote(), programa: `Vistoria OAE ${VERSAO_APP}`, foto: f => fotoCarimbada(v, o, f), passo });
  const docs = { gerados_em: new Date().toISOString(), base: v.atualizado_em, app: VERSAO_APP, pacote: pacoteDe(), arquivos: r.arquivos, semFoto: r.semFoto };
  await BD.gravar("chaves", docs, chaveDocs(v.id));
  // só anota na vistoria que os documentos existem: não conta como alteração (senão ela voltaria a pedir exportação)
  await BD.atualizar("vistorias", v.id, vv => ({ ...vv, documentos: { gerados_em: docs.gerados_em, base: docs.base, app: VERSAO_APP } }));
  return docs;
}
const NOME_DOC = { ficha_pdf: "Ficha de inspeção (PDF)", ficha_xlsx: "Ficha de inspeção (planilha)",
  rf_pdf: "Relatório fotográfico (PDF)", rf_xlsx: "Relatório fotográfico (planilha)" };
const arquivoDe = d => new File([d.blob], d.nome, { type: d.blob.type });
const podeCompartilhar = f => { try { return !!navigator.canShare?.({ files: [f] }); } catch { return false; } };
function baixar(blob, nome) {
  const l = document.createElement("a");
  l.href = URL.createObjectURL(blob);
  l.download = nome;
  l.click();
  setTimeout(() => URL.revokeObjectURL(l.href), 300000);
}
/* tela acesa enquanto fn roda: com ela apagada, o celular para a montagem dos documentos no meio */
async function telaAcesa(fn) {
  const trava = await navigator.wakeLock?.request("screen").catch(() => null);
  try { return await fn(); } finally { trava?.release().catch(() => {}); }
}

/* o .zip de uma vistoria: o JSON e as fotos, sempre na qualidade original (0.8.3). lojas: as fotos guardadas dela. Com
 * docs, vão também as fotos carimbadas e a ficha e o relatório gerados (0.9.0) */
async function montarExportacao(v, o, lojas, passo, docs = null) {
  const arquivos = v.fotos.map(f => ({ nome: `fotos/${f.arquivo}`, blob: blobFoto(v, lojas, f) })).filter(a => a.blob);
  if (docs) {
    for (const f of v.fotos) {
      const b = await fotoCarimbada(v, o, f).catch(e => { console.warn("carimbo:", e); return null; });
      if (b) arquivos.push({ nome: `fotos_carimbadas/${f.arquivo}`, blob: b });
    }
    docs.arquivos.forEach(d => arquivos.push({ nome: `documentos/${d.nome}`, blob: d.blob }));
  }
  const { id, criado_em, atualizado_em, documentos: _d, enviada_em: _e, ...saida } = v;
  const exportado_em = new Date().toISOString();
  const json = { ...saida, app_versao: VERSAO_APP, exportado_em, pasta_fotos: "fotos",
    ...(docs ? { documentos_app: { gerados_em: docs.gerados_em, arquivos: docs.arquivos.map(d => ({ papel: d.papel, nome: d.nome })) } } : {}) };
  arquivos.unshift({ nome: `vistoria_${v.oae}_${v.data}.json`, blob: new Blob([JSON.stringify(json, null, 1)], { type: "application/json" }) });
  const zip = await montarZip(arquivos, (k, n) => passo?.(`montando o arquivo: ${k} de ${n}…`, k / n));
  return { arquivo: new File([zip], nomeZipDe(v), { type: "application/zip" }), exportado_em };
}
/* documentos em dia (gera se faltarem ou se a vistoria mudou) e o .zip; passo(texto, fração) */
async function prepararExportacao(vid, comDocs, passo) {
  const v = await BD.ler("vistorias", vid), o = oaeDe(v);
  let docs = comDocs ? await BD.ler("chaves", chaveDocs(vid)) : null;
  let aviso = "";
  if (comDocs && !docsEmDia(docs, v)) {
    try { docs = await gerarDocumentos(v, o, (t, f) => passo(t, f * 0.8)); }
    catch (e) {   // os dados e as fotos saem de qualquer jeito
      console.error("documentos:", e);
      docs = null;
      aviso = `A ficha e o relatório não puderam ser gerados neste celular (${e.message}). O arquivo leva os dados e as fotos originais.`;
    }
  }
  const r = await montarExportacao(v, o, await BD.fotosDe(vid), (t, f) => passo(t, comDocs ? 0.8 + f * 0.2 : f), docs);
  return { ...r, base: v.atualizado_em, aviso };
}

/* salva o .zip na pasta Downloads do celular e marca a vistoria como exportada (só isso muda nela) */
async function salvarExportacao(vid, r) {
  baixar(r.arquivo, r.arquivo.name);
  await BD.atualizar("vistorias", vid, vv => {
    const { enviada_em: _e, ...x } = vv;   // arquivo novo: precisa ser enviado de novo
    // vale a hora em que a vistoria foi lida: o que mudou durante a montagem continua "não exportado"
    x.exportada_em = vv.atualizado_em === r.base ? r.exportado_em : r.base;
    x.exportacao = { arquivo: r.arquivo.name, como: "salvo no celular", tamanho: r.arquivo.size, app: VERSAO_APP };
    return x;
  });
}

/* como mandar ao computador o que foi salvo. O Chrome não deixa o app compartilhar arquivo .zip (bloqueio de segurança
 * dele): o envio é pelo WhatsApp ou pelo app do OneDrive ou do Google Drive. No PC, o importar_vistoria.py acha os zips
 * na pasta de vistorias recebidas e na pasta Downloads */
function htmlEnviar(nomes) {
  const um = nomes.length === 1, quais = um ? `<b>${esc(nomes[0])}</b>` : `os ${nomes.length} arquivos`;
  return `<h3>Enviar para o computador</h3>
    <p>${um ? "O arquivo fica" : "Os arquivos ficam"} na pasta <b>Downloads</b> do celular${um ? "." : ":"}</p>
    ${um ? "" : `<ul class="faltas">${nomes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>`}
    <p><b>Pelo WhatsApp:</b> na conversa com o escritório, toque no clipe 📎 → <b>Documento</b> → Downloads →
      ${um ? quais : `${quais} (toque e segure para marcar vários)`}.</p>
    <p><b>Pelo OneDrive ou Google Drive:</b> no app, abra a pasta das vistorias recebidas${Estado.ul === "ulpalmas"
      ? " (OneDrive da empresa: <b>Claude Code › outputs › Vistoria OAE › vistorias recebidas</b>)" : ""} → <b>+</b> →
      <b>Carregar</b> → Downloads → ${quais}.</p>
    <p class="suave">O Chrome não deixa o app compartilhar arquivo .zip direto (bloqueio de segurança dele), por isso o
      envio é feito por um desses apps. ${um ? "A vistoria continua" : "As vistorias continuam"} neste celular até você
      ${um ? "excluí-la" : "excluí-las"}.</p>`;
}
const htmlProgresso = () => `<div id="progresso" class="cartao" hidden><p id="prog-txt"></p>
  <div style="height:8px;background:#e5e9ef;border-radius:4px"><div id="prog-barra" style="height:8px;border-radius:4px;background:var(--azul);width:0"></div></div></div>`;
const mostrarProgresso = (txt, frac) => {
  const p = $("#progresso");
  if (!p) return;   // saiu da tela
  p.hidden = false;
  $("#prog-txt").textContent = txt;
  $("#prog-barra").style.width = `${Math.round(frac * 100)}%`;
};

async function telaExportar(vid) {
  let v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Finalizar e exportar", `${o.item}. ${o.nome}`, `#/vistoria/${enc(vid)}`);
  const conf = conferencia(v, o), lojas = await BD.fotosDe(vid), nomeZip = nomeZipDe(v);
  let docs = await BD.ler("chaves", chaveDocs(vid));
  $("#tela").innerHTML = `
    <div class="cartao"><h3>Conferência</h3>
      ${conf.map(c => `<p>${c.ok ? "✅" : "⚠️"} ${esc(c.texto)}</p>${c.lista.length
        ? `<ul class="faltas">${c.lista.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}`).join("")}
      <p class="suave">Pode exportar mesmo com pendências (por exemplo, como cópia de segurança no meio da vistoria).</p></div>
    <div id="docs" class="cartao"></div>
    <div class="cartao"><h3>Arquivo para o computador</h3>
      <p><b>${esc(nomeZip)}</b></p>
      <p class="suave">${v.fotos.length} foto(s) na qualidade original · ${mb(tamanhoFotos(v, lojas))}${v.exportada_em
        ? ` · última exportação: ${esc(horaLocal(v.exportada_em))}` : ""}</p>
      <label class="marcar-opcao"><input id="com-docs" type="checkbox" checked><span>Levar também a ficha, o relatório fotográfico e as fotos carimbadas</span></label></div>
    ${htmlProgresso()}
    <div class="botoes">
      <button id="salvar" class="botao"></button>
    </div>
    <div id="enviar" class="cartao" ${v.exportada_em ? "" : "hidden"}></div>`;
  const botao = $("#salvar"), comDocs = $("#com-docs"), naTela = () => document.body.contains(botao);
  const rotulo = () => { botao.textContent = comDocs.checked && !docsEmDia(docs, v) ? "Gerar os documentos e salvar no celular" : "Salvar o arquivo no celular"; };
  const desenharEnvio = () => {
    $("#enviar").innerHTML = `${htmlEnviar([nomeZip])}<div class="botoes">${v.enviada_em
      ? `<p class="suave">✅ Marcada como enviada em ${esc(horaLocal(v.enviada_em))}.</p>`
      : `<button id="enviada" class="botao secundario">Já enviei ao computador</button>`}</div>`;
    if ($("#enviada")) $("#enviada").onclick = async () => { v = await marcarEnviada(vid); desenharEnvio(); };
  };
  const travar = sim => { [botao, comDocs, ...$("#docs").querySelectorAll("button")].forEach(b => { b.disabled = sim; }); };
  const andamento = (txt, frac) => mostrarProgresso(txt[0].toUpperCase() + txt.slice(1), frac);
  const desenharDocs = () => {
    const emDia = docsEmDia(docs, v), arqs = docs?.arquivos.map(arquivoDe) || [];
    $("#docs").innerHTML = `<h3>Ficha e relatório fotográfico</h3>
      <p class="suave">${!docs ? "O app monta os dois com o que foi registrado. O que não foi preenchido sai em branco, para completar no computador."
        : emDia ? `Gerados em ${esc(horaLocal(docs.gerados_em))}.` : `<b style="color:var(--alerta)">A vistoria ou os dados das OAEs mudaram depois que estes documentos foram gerados.</b> Gere de novo.`}${
        docs?.semFoto?.length ? ` <span style="color:var(--alerta)">Sem a imagem: ${docs.semFoto.map(n => `F${pad(n)}`).join(", ")}.</span>` : ""}</p>
      ${docs ? docs.arquivos.map((d, k) => `<div class="linha doc"><span><b>${NOME_DOC[d.papel]}</b><br><span class="suave">${d.paginas ? `${d.paginas} página${d.paginas > 1 ? "s" : ""} · ` : ""}${mb(d.blob.size)}</span></span>
        <span>${podeCompartilhar(arqs[k]) ? `<button class="ver-mini" data-comp="${k}">Compartilhar</button>` : ""}<button class="ver-mini" data-baixar="${k}">Salvar</button></span></div>`).join("") : ""}
      ${emDia ? "" : `<div class="botoes"><button id="gerar" class="botao secundario">Gerar só os documentos</button></div>`}`;
    $("#docs").querySelectorAll("[data-comp]").forEach(b => { b.onclick = () => navigator.share({ files: [arqs[Number(b.dataset.comp)]] })
      .catch(e => { if (e.name !== "AbortError") avisar("O celular não deixou compartilhar. Use o Salvar.", 5000); }); });
    $("#docs").querySelectorAll("[data-baixar]").forEach(b => { b.onclick = () => {
      const f = arqs[Number(b.dataset.baixar)];
      baixar(f, f.name);
      avisar("Salvo na pasta Downloads.");
    }; });
    if ($("#gerar")) $("#gerar").onclick = () => executar(async () => {
      await telaAcesa(() => gerarDocumentos(v, o, andamento));
      if (naTela()) mostrarProgresso("Documentos prontos", 1);
    }, "gerar os documentos");
    rotulo();
  };
  // trava os botões, executa e desenha de novo o que mudou
  const executar = async (fn, oque) => {
    travar(true);
    try { await fn(); }
    catch (e) { console.error(e); avisar(`Não foi possível ${oque}: ${e.message}`, 7000); }
    if (!naTela()) return;
    travar(false);
    [v, docs] = [await BD.ler("vistorias", vid), await BD.ler("chaves", chaveDocs(vid))];
    desenharDocs();
    desenharEnvio();
  };
  comDocs.onchange = rotulo;
  botao.onclick = () => executar(async () => {
    const r = await telaAcesa(() => prepararExportacao(vid, comDocs.checked, andamento));
    if (naTela()) mostrarProgresso(`Pronto: ${mb(r.arquivo.size)}`, 1);
    await salvarExportacao(vid, r);
    if (!naTela()) return;
    $("#enviar").hidden = false;
    $("#enviar").scrollIntoView({ behavior: "smooth" });
    if (r.aviso) avisar(r.aviso, 9000);
    else avisar("Arquivo salvo na pasta Downloads. Agora mande para o computador.", 4000);
  }, "exportar");
  desenharDocs();
  desenharEnvio();
}

/* ---------- exportar várias (0.8.3) ----------
 * As vistorias marcadas, cada uma no seu .zip, igual ao da tela de uma vistoria (o importar_vistoria.py lê igual), uma
 * depois da outra. Um arquivo por vistoria, e não um só com todas: cada um cabe no WhatsApp (até 2 GB) e no zip sem
 * ZIP64 (até 4 GB), e o celular monta um de cada vez. Vêm marcadas as que têm alterações não exportadas. Do segundo
 * arquivo em diante, o Chrome pede na primeira vez a permissão de baixar vários arquivos (fica valendo para o site). */
const situacaoExport = v => naoExportada(v)
  ? (v.exportada_em ? "⚠ alterações depois da última exportação" : "⚠ ainda não exportada")
  : v.exportada_em ? `exportada em ${horaLocal(v.exportada_em)}` : "sem fotos nem avaliação";

async function telaExportarVarias() {
  cabecalho("Exportar várias", nomeUnidade(Estado.ul), "#/");
  const vs = (await BD.todos("vistorias")).filter(v => ulDe(v) === Estado.ul && oaeDe(v))
    .sort((a, b) => (b.atualizado_em || "").localeCompare(a.atualizado_em || ""));
  if (!vs.length) { location.hash = "#/"; return; }
  const tam = new Map();
  for (const v of vs) tam.set(v.id, tamanhoFotos(v, await BD.fotosDe(v.id)));
  const itens = vs.map(v => {
    const o = oaeDe(v), pend = conferencia(v, o).filter(c => !c.ok).length;
    return `<label class="lista-item linha" style="align-items:flex-start;justify-content:flex-start">
      <input type="checkbox" value="${esc(v.id)}" ${naoExportada(v) ? "checked" : ""} style="width:24px;height:24px;flex:none;margin:2px 0 0">
      <div style="flex:1;min-width:0">
        <div class="linha"><span class="nome">${esc(`${o.item}. ${o.nome}`)}</span><span class="selo">${esc(v.tipo_inspecao)}</span></div>
        <div class="detalhe">${dataBR(v.data)} · ${v.fotos.length} foto(s) · ${mb(tam.get(v.id))}</div>
        <div class="detalhe sit"${naoExportada(v) ? ` style="color:var(--alerta);font-weight:600"` : ""}>${esc(situacaoExport(v))}</div>
        ${pend ? `<div class="detalhe">Conferência: ${pend} ${pend === 1 ? "item pendente" : "itens pendentes"} ·
          <a href="#/exportar/${enc(v.id)}">ver</a></div>` : ""}
      </div></label>`;
  }).join("");
  $("#tela").innerHTML = `
    <div class="cartao"><p>Marque as vistorias e toque em <b>Salvar</b>: cada uma vira um arquivo .zip na pasta Downloads
      do celular, com as fotos na qualidade original. Já vêm marcadas as que têm alterações não exportadas.</p>
      <p class="suave">Na primeira vez, o Chrome pergunta se este site pode baixar vários arquivos: toque em <b>Permitir</b>.</p></div>
    <label class="marcar-opcao"><input id="com-docs" type="checkbox" checked><span>Gerar a ficha e o relatório fotográfico de cada uma e levar também as fotos carimbadas</span></label>
    <div class="botoes"><button id="todas" class="botao secundario"></button></div>
    <div id="lista" style="margin-top:12px">${itens}</div>
    ${htmlProgresso()}
    <div class="botoes"><button id="salvar" class="botao"></button></div>
    <div id="enviar" class="cartao" hidden></div>`;
  const caixas = [...document.querySelectorAll("#lista input")];
  const botao = $("#salvar"), todas = $("#todas");
  const marcadas = () => caixas.filter(c => c.checked).map(c => c.value);
  const atualizar = () => {
    const n = marcadas().length;
    botao.textContent = n ? `Salvar ${n === 1 ? "1 arquivo" : `${n} arquivos`} no celular` : "Marque as vistorias acima";
    botao.disabled = !n;
    todas.textContent = n === caixas.length ? "Desmarcar todas" : "Marcar todas";
  };
  caixas.forEach(c => { c.onchange = atualizar; });
  todas.onclick = () => {
    const marcar = marcadas().length !== caixas.length;
    caixas.forEach(c => { c.checked = marcar; });
    atualizar();
  };
  atualizar();
  botao.onclick = async () => {
    const ids = marcadas();
    if (!ids.length) return;
    const comDocs = $("#com-docs");
    const travar = sim => [botao, todas, comDocs, ...caixas].forEach(b => { b.disabled = sim; });
    travar(true);
    const salvos = [];
    try {
      for (const [k, vid] of ids.entries()) {
        if (!document.body.contains(botao)) return;   // saiu da tela: para aqui (as já salvas ficam marcadas como exportadas)
        const r = await telaAcesa(() => prepararExportacao(vid, comDocs.checked,
          (txt, frac) => mostrarProgresso(`Arquivo ${k + 1} de ${ids.length}: ${txt}`, (k + frac) / ids.length)));
        if (salvos.length) await new Promise(ok => setTimeout(ok, 1200));   // um intervalo entre um download e o seguinte
        await salvarExportacao(vid, r);
        salvos.push(r.arquivo.name);
        const c = caixas.find(x => x.value === vid), sit = c.parentElement.querySelector(".sit");
        c.checked = false;
        sit.textContent = `salva agora (${mb(r.arquivo.size)})${r.aviso ? ", sem a ficha e o relatório" : ""}`;
        sit.style.color = "var(--ok)";
      }
      mostrarProgresso(`Pronto: ${salvos.length === 1 ? "1 arquivo" : `${salvos.length} arquivos`} na pasta Downloads`, 1);
      avisar(`${salvos.length === 1 ? "Arquivo salvo" : `${salvos.length} arquivos salvos`} na pasta Downloads. Agora mande para o computador.`, 4000);
    } catch (e) {
      console.error(e);
      avisar(`Não foi possível exportar${salvos.length ? ` (${salvos.length} já salva${salvos.length > 1 ? "s" : ""})` : ""}: ${e.message}`, 6000);
    } finally {
      if (document.body.contains(botao)) {
        travar(false);
        atualizar();
        if (salvos.length) {
          $("#enviar").innerHTML = htmlEnviar(salvos);
          $("#enviar").hidden = false;
          $("#enviar").scrollIntoView({ behavior: "smooth" });
        }
      }
    }
  };
}

/* ---------- instalação e modo offline ---------- */
let pedidoInstalar = null;
window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  pedidoInstalar = e;
  $("#instalar").hidden = false;
});
$("#instalar").onclick = async () => {
  if (!pedidoInstalar) return;
  pedidoInstalar.prompt();
  await pedidoInstalar.userChoice;
  pedidoInstalar = null;
  $("#instalar").hidden = true;
};
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(e => console.warn("service worker:", e));
}

/* ---------- início ---------- */
window.addEventListener("hashchange", rotear);
// atualização com o sinal caindo: a página antiga, guardada no aparelho, abre este código novo sem o documentos.js, que ela não cita
const comDocumentos = typeof Documentos !== "undefined" ? null : new Promise(ok => {
  const s = document.createElement("script");
  s.src = "documentos.js"; s.onload = s.onerror = ok;
  document.head.append(s);
});
carregarPacote().then(async () => {
  await comDocumentos;
  Estado.cartilha = (await BD.ler("chaves", "cartilha")) || null;   // critérios guardados: a tela abre sem esperar a rede
  atualizarCartilha();   // em segundo plano: os critérios do app publicado
  baixarCartilha().catch(e => console.warn("cartilha:", e));   // em segundo plano: as páginas que faltam no aparelho
  return rotear();
}).catch(e => {
  $("#tela").innerHTML = `<div class="cartao"><h3>Não foi possível abrir o armazenamento</h3><p>${esc(e.message)}</p></div>`;
});
// sinal de volta (ex.: celular saiu da área sem cobertura): critérios novos e páginas que faltam da Cartilha
window.addEventListener("online", async () => {
  atualizarCartilha();
  baixarCartilha().catch(e => console.warn("cartilha:", e));
  const n = (await BD.todos("vistorias")).filter(aguardaEnvio).length;   // lembrete: exportadas sem sinal, ainda não enviadas
  if (n) avisar(`A internet voltou: ${n} vistoria(s) para enviar ao computador (veja na tela inicial).`, 8000);
});
