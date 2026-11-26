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
 */
"use strict";

const VERSAO_APP = "0.8.3";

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
      t.onerror = () => erro(t.error);
    });
  },
  ler(loja, chave) { return this._op(loja, "readonly", s => s.get(chave)); },
  todos(loja) { return this._op(loja, "readonly", s => s.getAll()); },
  gravar(loja, valor, chave) { return this._op(loja, "readwrite", s => chave === undefined ? s.put(valor) : s.put(valor, chave)); },
  apagar(loja, chave) { return this._op(loja, "readwrite", s => s.delete(chave)); },
};

/* ---------- utilidades ---------- */
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, casas = 2) => v == null || v === "" ? "–" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const hoje = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const dataBR = iso => iso ? iso.split("-").reverse().join("/") : "";
const pad = n => String(n).padStart(2, "0");
const enc = encodeURIComponent;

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

/* janela com a lista do que falta preencher; devolve o índice do botão tocado (0 = o primeiro; tocar fora = 0) */
function janelaFaltas(titulo, itens, botoes = ["Preencher agora"]) {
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
      ok(b ? Number(b.dataset.i) : 0);
    };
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
  pararDepois() {
    clearTimeout(this._parada);
    this._parada = setTimeout(() => {
      if (this._id !== null) { navigator.geolocation.clearWatch(this._id); this._id = null; }
      this.pos = null;
    }, 30000);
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
}

/* unidade (UL) do pacote: "pacote-oaes-ulgurupi" → "ulgurupi" (UL Gurupi). Desde 16/10/2026 o app aceita o pacote de
 * qualquer UL, um por vez. Cada vistoria guarda a sua UL (sem ela, é da UL Palmas): os códigos das OAEs se repetem
 * entre ULs (corrego-grotao, rio-tocantins), então a vistoria de outra UL não abre com o pacote carregado. */
const unidadeDe = p => (p?.tipo || "").replace(/^pacote-oaes-/, "");
const nomeUnidade = ul => /^ul./.test(ul || "") ? `UL ${ul[2].toUpperCase()}${ul.slice(3)}` : (ul || "").toUpperCase();
const ulDe = v => v.ul || "ulpalmas";
const oaeDe = v => v && ulDe(v) === Estado.ul ? Estado.oaes.get(v.oae) : undefined;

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
  await BD.gravar("chaves", p, "pacote");
  await carregarPacote();
  baixarCartilha().catch(e => console.warn("cartilha:", e));   // pacote com a Cartilha: as páginas dela, para o 📖
  avisar(`${nomeUnidade(nova)}: ${p.oaes.length} OAEs carregadas (pacote de ${p.gerado_em}).`);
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
  window.scrollTo(0, 0);
  const partes = location.hash.replace(/^#\/?/, "").split("/");
  const [rota, arg] = partes;
  try {
    if (!Estado.pacote && rota !== "dados") return telaDados(true);
    if (rota === "nova") return telaNova();
    if (rota === "vistoria" && arg) return telaVistoria(decodeURIComponent(arg));
    if (rota === "roteiro" && arg) return telaRoteiro(decodeURIComponent(arg));
    if (rota === "foto" && arg) return telaFoto(decodeURIComponent(arg), Number(partes[2]));
    if (rota === "danos" && arg) return telaDanos(decodeURIComponent(arg));
    // #/dano/<vistoria>/<nº do dano ou "novo">[/<foto do roteiro em que foi visto>]
    // (com /-/<i>: foto de dano nova já com o elemento i, aberta pela avaliação do elemento)
    if (rota === "dano" && arg) return telaDano(decodeURIComponent(arg), partes[2], partes[3] && partes[3] !== "-" ? Number(partes[3]) : null,
      false, partes[4] != null ? Number(partes[4]) : null);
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
      <p><b>${esc(nomeUnidade(Estado.ul))}</b> · ${p.oaes.length} OAEs · gerado em ${esc(p.gerado_em)}</p>
      <p class="suave">Carregar um pacote novo substitui os dados das OAEs. As vistorias já feitas não são apagadas;
      as de outra UL ficam guardadas e abrem quando o pacote dela for carregado.</p></div>` : ""}
    ${cartilha() ? `<div class="cartao"><h3>Cartilha de Bolso</h3>
      <p class="suave">${esc(textoCriterios())}</p>
      <p class="suave" id="cartilha-status">Páginas: conferindo no aparelho…</p></div>` : ""}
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

async function telaInicio() {
  cabecalho("Vistoria OAE", Estado.ul === "ulpalmas" ? "UL Palmas · Consórcio Houer-Consane" : nomeUnidade(Estado.ul), null);
  const todas = (await BD.todos("vistorias")).sort((a, b) => (b.atualizado_em || "").localeCompare(a.atualizado_em || ""));
  const pendentes = todas.filter(naoExportada);   // de todas as ULs: até exportar, só existem neste celular
  const vs = todas.filter(v => ulDe(v) === Estado.ul);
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
      <div class="detalhe">${dataBR(v.data)} · ${v.fotos.length} foto(s) · ${v.avaliacao.filter(a => a.nota != null).length} elemento(s) avaliado(s)</div>
      ${naoExportada(v) ? `<div class="detalhe" style="color:var(--alerta);font-weight:600">⚠ ${v.exportada_em ? "alterações depois da última exportação" : "ainda não exportada"}</div>` : ""}
    </button>`;
  }).join("");
  $("#tela").innerHTML = `
    ${pendentes.length ? `<div class="cartao" style="border-color:var(--alerta)"><p><b>${pendentes.length} vistoria(s) com alterações não exportadas.</b>
      Até exportar, elas só existem neste celular: exporte ao fim de cada OAE (o arquivo também serve de cópia de segurança).</p></div>` : ""}
    <div class="botoes"><a class="botao" href="#/nova">Nova vistoria</a>${vs.length > 1
      ? `<a class="botao secundario" href="#/exportar-varias">Exportar várias</a>` : ""}</div>
    <h2>Vistorias neste celular</h2>
    ${itens || `<div class="vazio">Nenhuma vistoria ainda.</div>`}
    ${outras ? `<h2>De outra UL (carregue o pacote dela para abrir)</h2>${outras}` : ""}
    <h2>Dados</h2>
    <a class="lista-item" href="#/dados"><span class="nome">Dados das OAEs</span>
      <div class="detalhe">${esc(nomeUnidade(Estado.ul))} · ${Estado.oaes.size} OAEs · pacote de ${esc(Estado.pacote.gerado_em)}</div></a>
    <p class="suave" style="text-align:center">Versão ${VERSAO_APP}</p>`;
  $("#tela").querySelectorAll("[data-id]").forEach(b => b.onclick = () => { location.hash = `#/vistoria/${encodeURIComponent(b.dataset.id)}`; });
}

/* ---------- tela: nova vistoria ---------- */
function telaNova() {
  cabecalho("Nova vistoria", "Escolha a OAE", "#/");
  GPS.iniciar();
  $("#tela").innerHTML = `
    <div id="gps"></div>
    <input id="busca" type="search" placeholder="Buscar por nome, item, rodovia ou km" autocomplete="off">
    <h2 id="ordem">OAEs</h2>
    <div id="lista"></div>`;
  let filtro = "";
  const desenhar = () => {
    $("#gps").innerHTML = GPS.html();
    const pos = GPS.pos;
    let oaes = [...Estado.oaes.values()].map(o => ({ o, d: pos && o.lat ? distanciaM(pos.lat, pos.lon, o.lat, o.lon) : null }));
    if (filtro) {
      const f = filtro.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
      oaes = oaes.filter(({ o }) => `${o.item} ${o.nome} ${o.rodovia} ${o.km} ${num(o.km)} ${o.cidade}`
        .toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").includes(f));
    }
    oaes.sort((a, b) => a.d != null && b.d != null ? a.d - b.d : a.o.item - b.o.item);
    $("#ordem").textContent = pos ? "OAEs — mais próximas primeiro" : "OAEs — pela ordem do contrato";
    $("#lista").innerHTML = oaes.map(({ o, d }, k) => `
      <button class="lista-item" data-oae="${esc(o.id)}">
        <div class="linha"><span class="nome">${o.item}. ${esc(o.nome)}</span>
          ${d != null ? `<span class="selo ${k === 0 && d < 500 ? "ok" : ""}">${textoDist(d)}</span>` : ""}</div>
        <div class="detalhe">${esc(o.rodovia)} km ${num(o.km)} · ${esc(o.cidade || "")} · ${num(o.comprimento_m, 1)} m</div>
      </button>`).join("") || `<div class="vazio">Nenhuma OAE encontrada.</div>`;
    $("#lista").querySelectorAll("[data-oae]").forEach(b => b.onclick = () => formNova(b.dataset.oae));
  };
  $("#busca").oninput = ev => { filtro = ev.target.value.trim(); desenhar(); };
  desligarGPS = GPS.ouvir(() => { if (!filtro) desenhar(); else $("#gps").innerHTML = GPS.html(); });
  desenhar();
}

function formNova(oaeId) {
  const o = Estado.oaes.get(oaeId);
  cabecalho("Nova vistoria", `${o.item}. ${o.nome}`, "#/nova");
  if (desligarGPS) { desligarGPS(); desligarGPS = null; }
  $("#tela").innerHTML = `
    ${cartaoOAE(o)}
    <label class="campo"><span>Data da vistoria</span><input id="data" type="date" value="${hoje()}"></label>
    <div class="campo"><span>Tipo de inspeção</span>
      <div class="opcoes">
        <label><input type="radio" name="tipo" value="Rotineira" checked><span>Rotineira</span></label>
        <label><input type="radio" name="tipo" value="Cadastral"><span>Cadastral</span></label>
      </div>
      <p class="suave">Rotineira: ficha só com o Anexo B. Cadastral: Anexos A e B.</p>
    </div>
    <label class="campo"><span>Equipe (opcional)</span><input id="equipe" type="text" placeholder="Nomes de quem está na vistoria"></label>
    <div class="botoes"><button id="iniciar" class="botao">Iniciar vistoria</button></div>`;
  $("#iniciar").onclick = async () => {
    const data = $("#data").value;
    if (!data) return avisar("Informe a data da vistoria.");
    const existentes = new Set((await BD.todos("vistorias")).map(v => v.id));
    let id = `${o.id}_${data}`, n = 2;
    while (existentes.has(id)) id = `${o.id}_${data}_${n++}`;
    const agora = new Date().toISOString();
    const v = {
      id, ul: Estado.ul, oae: o.id, data, tipo_inspecao: $("input[name=tipo]:checked").value,
      equipe: $("#equipe").value.trim(), pasta_fotos: null,
      fotos: [], avaliacao: [], aspectos_especiais: "", deficiencias_funcionais: [],
      observacao_anexo_b: "", observacoes: "", laudo: "",
      origem: `app de campo v${VERSAO_APP}`, criado_em: agora, atualizado_em: agora,
    };
    await BD.gravar("vistorias", v);
    if (navigator.storage?.persist) navigator.storage.persist();   // evita que o sistema apague os dados
    location.hash = `#/vistoria/${encodeURIComponent(id)}`;
  };
}

function cartaoOAE(o, dist) {
  const tramos = o.tramos.map(t => num(t.extensao_m, 2)).join(" · ");
  return `<div class="cartao">
    <h3>${o.item}. ${esc(o.nome)}</h3>
    <p class="suave">${esc(o.rodovia)} km ${num(o.km)} · ${esc(o.cidade || "")}${o.codigo_sge ? ` · SGE ${esc(o.codigo_sge)}` : ""}</p>
    <div class="dados-oae">
      <div><b>Comprimento</b>${num(o.comprimento_m, 2)} m</div>
      <div><b>Largura</b>${num(o.largura_m, 2)} m</div>
      <div><b>Tramos</b>${o.tramos.length}${o.extensao_estimada ? " (extensões estimadas)" : ""}</div>
      <div><b>Elementos</b>${o.elementos.length}</div>
      <div style="grid-column:1/-1"><b>Extensões (m)</b>${tramos}</div>
      ${dist != null ? `<div style="grid-column:1/-1"><b>Distância até a OAE</b>${textoDist(dist)}</div>` : ""}
    </div></div>`;
}

/* ---------- tela: vistoria (etapas) ---------- */
async function telaVistoria(id) {
  const v = await BD.ler("vistorias", id);
  if (!v) { avisar("Vistoria não encontrada."); location.hash = "#/"; return; }
  const o = oaeDe(v);
  if (!o) { $("#tela").innerHTML = `<div class="cartao"><p>${ulDe(v) !== Estado.ul
    ? `Esta vistoria é da ${esc(nomeUnidade(ulDe(v)))}: carregue o pacote dessa UL para abri-la.`
    : `A OAE ${esc(v.oae)} não está no pacote de dados atual.`}</p></div>`; return; }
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
  // [título, texto, parte futura, link, selo, selo ok?]
  const etapas = [
    ["Roteiro de fotos", `${feitas} de ${o.roteiro.length} fotos padrão do protocolo`, null, `#/roteiro/${enc(v.id)}`,
      feitas === o.roteiro.length ? "concluído" : "abrir ›", feitas === o.roteiro.length],
    ["Fotos de dano e extras", `${nDanos} de dano · ${nExtras} extra(s)`, null, `#/danos/${enc(v.id)}`, "abrir ›", false],
    ["Avaliação dos elementos", `${nAvaliados} de ${o.elementos.length} elementos avaliados · nota e danos${nFaltaDado
      ? ` · <b style="color:var(--alerta)">${nFaltaDado} com dado faltando</b>` : ""}`, null,
      `#/avaliacao/${enc(v.id)}`, nAvaliados === o.elementos.length ? "concluído" : "abrir ›", nAvaliados === o.elementos.length],
    ["Anotações de campo", "Aspectos especiais, deficiências e observações (os textos da ficha são redigidos depois)", null,
      `#/anotacoes/${enc(v.id)}`, temAnotacoes ? "anotado" : "abrir ›", temAnotacoes],
    ["Exportar", naoExportada(v) ? (v.exportada_em ? "Há alterações depois da última exportação: exporte de novo (o arquivo é a cópia de segurança)"
      : "Ainda não exportada: até exportar, a vistoria só existe neste celular") : "Arquivo .zip com a vistoria e as fotos, para o computador",
      null, `#/exportar/${enc(v.id)}`,
      naoExportada(v) ? "exportar ›" : v.exportada_em ? `exportada ${new Date(v.exportada_em).toLocaleDateString("pt-BR")}` : "abrir ›",
      !naoExportada(v) && !!v.exportada_em],
  ];
  const desenhar = () => {
    const d = GPS.pos && o.lat ? distanciaM(GPS.pos.lat, GPS.pos.lon, o.lat, o.lon) : null;
    $("#tela").innerHTML = `
      ${cartaoOAE(o, d)}
      ${GPS.html()}
      ${d != null && d > 500 ? `<div class="cartao" style="border-color:var(--alerta)"><p><b>Atenção:</b> você está a ${textoDist(d)} da coordenada cadastrada desta OAE. Confira se é a OAE certa.</p></div>` : ""}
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
      for (const f of await BD.todos("fotos")) if (f.vistoria === v.id) await BD.apagar("fotos", f.id);
      await BD.apagar("vistorias", v.id);
      avisar("Vistoria excluída.");
      location.hash = "#/";
    };
  };
  desligarGPS = GPS.ouvir(desenhar);
  desenhar();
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

const DIRECAO = { 0: "no sentido crescente", 90: "para o lado LD", 180: "no sentido decrescente", 270: "para o lado LE" };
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

/* numeração das fotos no relatório: a ordem do roteiro, cada foto de dano logo depois da foto do roteiro em que
 * foi tirada (na ordem em que foram tiradas) e as fotos de dano avulsas no fim */
function renumerar(v, o) {
  const ordem = new Map(o.roteiro.map((r, i) => [r.n, i]));
  const chave = f => f.roteiro != null ? [ordem.get(f.roteiro) ?? 1e4, 0, 0]
    : [f.perto_de != null ? ordem.get(f.perto_de) ?? 1e4 : 1e5, 1, f.dano || 0];
  v.fotos.sort((a, b) => { const p = chave(a), q = chave(b); return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; });
  v.fotos.forEach((f, i) => { f.n = i + 1; });
}

/* ---------- tela: roteiro de fotos ---------- */
async function telaRoteiro(vid) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Roteiro de fotos", `${o.item}. ${o.nome}`, `#/vistoria/${encodeURIComponent(vid)}`);
  GPS.iniciar();
  const st = v.roteiro_status || {};
  const fotos = new Map((await BD.todos("fotos")).filter(f => f.vistoria === vid).map(f => [f.roteiro, f]));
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
        <span class="detalhe" style="display:block">${[r.titulo ? "" : DIRECAO[r.direcao], r.elemento ? `elemento ${esc(r.elemento)}` : "",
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
  const url = foto ? URL.createObjectURL(foto.blob) : null;
  // danos vistos nesta foto do roteiro (tirados pelo "+ Dano aqui")
  const danosAqui = v.fotos.filter(f => f.dano && f.perto_de === n);
  const minisDano = await Promise.all(danosAqui.map(d => BD.ler("fotos", `${vid}#D${d.dano}`)));
  $("#tela").innerHTML = `
    <div class="cartao">
      <h3>${esc(nomeFoto(r))}</h3>
      <p><b>Onde ficar:</b> ${textoPosicao(r, L)}.</p>
      <p><b>Para onde apontar:</b> ${DIRECAO[r.direcao] || "—"}${r.elemento ? ` · elemento <b>${esc(r.elemento)}</b>` : ""}.</p>
      ${miniCroqui(o, o.roteiro, r, st)}
      ${r.titulo ? `<p class="suave" style="margin-top:8px"><b>Legenda no relatório:</b> ${esc(r.legenda)}</p>` : ""}
    </div>
    <div id="gps"></div>
    ${foto ? `<div class="cartao"><img src="${url}" alt="Foto R${n}" style="width:100%;border-radius:8px">
      <p class="suave">${reg ? `${esc(reg.data_hora.replace("T", " ").slice(0, 16))} · ${reg.carimbo
        ? `${esc(reg.carimbo.lat)} ${esc(reg.carimbo.lon)} · GPS ±${Math.round(reg.precisao_gps)} m${reg.gps_obs ? ` · <span style="color:var(--alerta)">última posição boa (GPS fraco na foto)</span>` : ""}`
        : `<span style="color:var(--alerta)">sem GPS — refaça a foto com a localização ligada</span>`}${reg.azimute != null ? ` · bússola ${rumo(reg.azimute)}` : ""}` : ""}</p></div>` : ""}
    ${st[n] === "pulada" ? `<div class="cartao" style="border-color:var(--alerta)"><b>Marcada como não se aplica:</b> ${esc((v.roteiro_motivos || {})[n] || "")}</div>` : ""}
    <div class="botoes">
      <label class="botao ${foto ? "secundario" : ""}">${foto ? "Refazer foto" : "Tirar foto"}
        <input id="camera" type="file" accept="image/*" capture="environment" hidden></label>
      <div class="opcoes">
        <a class="botao secundario" style="border-color:var(--erro);color:var(--erro)" href="#/dano/${enc(vid)}/novo/${n}">+ Dano aqui</a>
        <a class="botao secundario" href="#/extra/${enc(vid)}/novo/${n}">+ Foto extra aqui</a>
      </div>
    </div>
    ${danosAqui.length ? `<h2>Danos e fotos extras desta foto</h2>${danosAqui.map((d, j) => `
      <a class="lista-item linha" href="#/dano/${enc(vid)}/${d.dano}" style="align-items:center">
        <img src="${minisDano[j]?.miniatura || ""}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:6px;flex:none">
        <span style="flex:1;min-width:0"><span class="nome" style="font-size:.9rem">F${pad(d.n)} · ${esc(d.legenda || "(sem legenda)")}</span></span>
        <span class="selo">editar</span></a>`).join("")}` : ""}
    <label class="campo"><span>Observação (opcional)</span>
      <textarea id="obs" rows="2" placeholder="Ex.: acesso difícil, foto tirada pelo LE">${esc(reg?.obs || "")}</textarea></label>
    <div class="botoes">
      ${st[n] !== "pulada" && !foto ? `<button id="pular" class="botao secundario">Não se aplica nesta OAE</button>` : ""}
      ${foto ? `<a class="botao" href="${prox ? `#/foto/${enc(vid)}/${prox.n}` : `#/roteiro/${enc(vid)}`}">${prox ? `Próxima foto: R${pad(prox.n)} ›` : "Voltar ao roteiro"}</a>` : ""}
      ${foto ? `<button id="excluir-foto" class="botao perigo">Excluir esta foto</button>` : ""}
      <div class="opcoes">
        <button class="botao secundario" ${ant ? "" : "disabled"} onclick="location.hash='#/foto/${encodeURIComponent(vid)}/${ant ? ant.n : n}'">‹ Anterior</button>
        <button class="botao secundario" ${prox ? "" : "disabled"} onclick="location.hash='#/foto/${encodeURIComponent(vid)}/${prox ? prox.n : n}'">Próxima ›</button>
      </div>
    </div>`;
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
    const vv = await BD.ler("vistorias", vid);
    vv.fotos = vv.fotos.filter(f => f.roteiro !== n);
    if (vv.roteiro_status) delete vv.roteiro_status[n];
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
  $("#camera").onchange = async ev => {
    const arq = ev.target.files[0];
    if (!arq) return;
    avisar("Salvando a foto…", 1500);
    const azimute = Bussola.azimute, bussolaOk = Bussola.confiavel;
    const pos = await posicaoAgora();
    const vv = await BD.ler("vistorias", vid);
    const agora = new Date(); agora.setMinutes(agora.getMinutes() - agora.getTimezoneOffset());
    const nomeArq = `R${String(n).padStart(2, "0")}_${vv.oae}_${vv.data}.jpg`;
    await BD.gravar("fotos", { id: idFoto, vistoria: vid, roteiro: n, blob: arq, tipo: arq.type, miniatura: await miniatura(arq), criado_em: new Date().toISOString() });
    const registro = {
      n, roteiro: n, arquivo: nomeArq, legenda: r.legenda, x: r.x, y: r.y, direcao: r.direcao, elemento: r.elemento || null,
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
function htmlListaCartilha(el, verMais, marcados = null) {
  const ls = cartilhaLista(el), m = marcados || [];
  const ids = el.cartilha?.principais || ls.map(x => x.id);
  const principais = ids.map(i => ls.find(x => x.id === i)).filter(Boolean), outros = ls.filter(x => !ids.includes(x.id));
  const marca = x => marcados ? m.includes(x.nome) : null;
  const escondidos = outros.filter(x => !m.includes(x.nome));
  const topo = verMais ? principais : [...principais, ...outros.filter(x => m.includes(x.nome))];
  return `<p class="suave">${outros.length ? "Principais danos deste elemento: os da vistoria anterior e os mais comuns nesta família. " : ""}${
      marcados ? "Toque para marcar (pode ser mais de um)" : "Toque no dano para registrar"}; 📖 mostra a página da Cartilha com as fotos de cada EC.</p>`
    + m.filter(t => !ls.some(x => x.nome === t)).map(t => itemAvulso(t, el)).join("")
    + (topo.map(x => itemCartilha(x, el, marca(x))).join("") || `<div class="vazio">Nenhum dano da Cartilha na lista deste elemento.</div>`)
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
  const d = danos.map(x => x.toUpperCase());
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
async function telaDano(vid, kArg, pertoArg, extraNovo = false, elArg = null) {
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
  const r = perto != null ? o.roteiro.find(x => x.n === perto) : null;
  // volta para onde veio: a avaliação do elemento (quando aberta por ela, mesmo que a foto tenha sido tirada junto a
  // uma foto do roteiro — campo, 15/10/2026), a foto do roteiro ou a lista de fotos de dano
  const voltar = elArg != null ? `#/elemento/${enc(vid)}/${elArg}` : r ? `#/foto/${enc(vid)}/${r.n}` : `#/danos/${enc(vid)}`;
  cabecalho(reg ? `${extra ? "Foto extra" : "Foto de dano"} F${pad(reg.n)}` : `Nova ${oQue}`,
    `${r ? `junto à R${pad(r.n)} · ` : ""}${o.item}. ${o.nome}`, voltar);
  GPS.iniciar();
  Bussola.iniciar();
  const foto = k ? await BD.ler("fotos", `${vid}#D${k}`) : null;
  const sug = sugestoes(o, r);
  const f = {
    el: reg ? elDoRegistro(o, reg) : elArg != null ? o.elementos[elArg] || null : sug.length === 1 ? sug[0] : null,
    danos: reg?.danos ? [...reg.danos] : [], onde: reg?.onde || "", obs: reg?.obs || "",
    legenda: reg?.legenda || "", editada: !!reg?.legenda_editada,
    // posição: a gravada; se não, a da foto do roteiro em que o dano foi visto (já aceita, pode remarcar)
    x: reg ? reg.x : r ? r.x : null, y: reg ? reg.y : r ? r.y : 0.5, direcao: reg ? reg.direcao : r ? r.direcao : null,
    semDirecao: !!reg?.sem_direcao, verTodos: false,
    reativar: [],   // tipos marcados agora na foto que tinham sido removidos na avaliação do elemento
  };
  let avLocal = null;   // avaliação do elemento da foto (só para mostrar a seção 5; grava-se campo a campo)
  let marcarFaltas = false;   // depois de tentar concluir com campo obrigatório vazio: campos vazios em vermelho
  let modo =(reg ? reg.posicao_marcada : !!r) ? "pronto" : "posicao";
  // a legenda leva a localização dos danos (seção 5); o campo "Onde no elemento" saiu em 15/10/2026 (usuário) e
  // só as fotos antigas ainda o têm (f.onde), usado quando não há localização
  const ondeLegenda = () => {
    const locs = [...new Set(f.danos.map(t => avLocal?.danos.find(d => d.tipo === t)?.localizacao).filter(Boolean))];
    return locs.length ? locs.join("; ") : f.onde;
  };
  const legendaAtual = () => f.editada ? f.legenda : montarLegenda(o, f.el, f.danos, ondeLegenda(), extra);
  const campos = () => ({
    tipo: extra ? "extra" : "dano",
    perto_de: perto ?? null, elemento: f.el ? f.el.elemento : null, tramo: f.el ? f.el.tramo : null,
    indice: f.el ? o.elementos.indexOf(f.el) : null,
    danos: f.danos, onde: f.onde.trim(), legenda: legendaAtual(), legenda_editada: f.editada, obs: f.obs.trim(),
    x: f.x, y: f.y, direcao: f.semDirecao ? null : f.direcao, sem_direcao: f.semDirecao, posicao_marcada: modo === "pronto",
  });
  let fila = Promise.resolve();
  const gravar = () => {
    if (!k) return Promise.resolve();
    fila = fila.then(async () => {
      const vv = await BD.ler("vistorias", vid);
      const rr = vv.fotos.find(x => x.dano === k);
      if (!rr) return;
      Object.assign(rr, campos());
      if (!extra) {   // cada tipo de dano marcado é uma linha da avaliação do elemento (seção 5)
        const a = ligarFotoAvaliacao(vv, o, k, f.el, f.danos, f.onde, f.reativar);
        f.reativar = [];
        avLocal = a ? JSON.parse(JSON.stringify(a)) : null;
      }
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
  const url = foto ? URL.createObjectURL(foto.blob) : null;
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
    ${foto ? `<div class="cartao"><img src="${url}" alt="Foto do dano" style="width:100%;border-radius:8px">
      <p class="suave">${esc(reg.data_hora.replace("T", " ").slice(0, 16))} · ${reg.carimbo
        ? `${esc(reg.carimbo.lat)} ${esc(reg.carimbo.lon)} · GPS ±${Math.round(reg.precisao_gps)} m${reg.gps_obs ? ` · <span style="color:var(--alerta)">última posição boa (GPS fraco na foto)</span>` : ""}`
        : `<span style="color:var(--alerta)">sem GPS</span>`}${reg.azimute != null ? ` · bússola ${rumo(reg.azimute)}` : ""}</p></div>` : ""}
    <div class="botoes"><label class="botao ${foto ? "secundario" : ""}">${foto ? "Refazer foto" : extra ? "Tirar foto extra" : "Tirar foto do dano"}
      <input id="camera" type="file" accept="image/*" capture="environment" hidden></label></div>
    <h2>3. Posição e direção no croqui</h2>
    <div class="cartao"><p id="instr"></p><div id="croqui"></div>
      <div class="opcoes" style="margin-top:10px">
        <button id="remarcar" class="botao secundario">Marcar de novo</button>
        <button id="semdir" class="botao secundario"></button>
      </div></div>
    ${extra ? "" : `<h2>4. Dano</h2>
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
    <label class="campo"><span>${extra ? "4. Legenda" : "Legenda"}</span>
      <textarea id="legenda" rows="3"></textarea></label>
    <div class="botoes" style="margin-top:0"><button id="leg-auto" class="botao secundario">Voltar à legenda automática</button></div>
    <label class="campo"><span>Observação (opcional)</span>
      <textarea id="obs" rows="2" placeholder="Ex.: dano visto só da margem LE">${esc(f.obs)}</textarea></label>
    <div class="botoes">
      <button id="concluir" class="botao">Concluir</button>
      ${reg ? `<button id="excluir" class="botao perigo">Excluir ${oQue}</button>` : ""}
    </div>`;

  const desenharLegenda = () => {
    $("#legenda").value = legendaAtual();
    $("#leg-auto").hidden = !f.editada;
  };
  const escolher = chave => {
    f.el = o.elementos[Number(chave)] || null;
    if (f.el && f.x == null) { f.x = centroTramo(o, f.el.tramo); f.y = 0.5; }   // sugestão: meio do tramo
    document.querySelectorAll("#sug input").forEach(i => { i.checked = !!f.el && i.value === chave; });
    $("#el-todos").value = f.el && !sug.includes(f.el) ? chave : "";
    f.verTodos = false;
    desenharDanos(); desenharLegenda(); desenharCroqui(); gravar().then(desenharAval);
    if ($("#outro")?.value) $("#outro-res").innerHTML = htmlTextoCartilha($("#outro").value, f.el);
  };
  // danos: só os do tipo do elemento escolhido (ou todos, a pedido), mais os já marcados e os escritos à mão. Com a
  // Cartilha (0.8.0), a lista dela para o elemento: os principais e o resto em "Ver mais" (toque no item marca/desmarca)
  const desenharDanos = () => {
    if (extra) return;
    if (cartilha()) {
      $("#ver-todos").hidden = true;
      $("#danos-tipo").hidden = !!f.el;
      $("#danos-tipo").textContent = "Escolha o elemento para ver os danos da Cartilha dele.";
      $("#danos").innerHTML = f.el ? htmlListaCartilha(f.el, f.verTodos, f.danos) : f.danos.map(t => itemAvulso(t, null)).join("");
      return;
    }
    const tipo = f.el ? tipoElemento(f.el) : null;
    const lista = [...new Set([...(!tipo || f.verTodos ? DANOS : DANOS_POR_TIPO[tipo]), ...f.danos])];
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
          <div class="linha"><strong>${esc(d.tipo)}</strong>${(d.fotos || []).length > 1 ? `<span class="suave">também em outra(s) foto(s)</span>` : ""}</div>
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
    const g = geoCroqui(o, [...o.roteiro, ...outros, ...(f.x != null ? [f] : [])], { H: 205, yt: 52, yb: 152 });
    const st = v.roteiro_status || {};
    const pts = o.roteiro.map(rr => `<circle cx="${g.px(rr.x)}" cy="${g.py(rr.y)}" r="3" fill="${st[rr.n] ? "#1d7a3e" : "#c3cad4"}"/>`).join("")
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
    const svg = $("#croqui-toque");
    svg.onclick = ev => {
      if (modo === "pronto") return avisar('Para mudar, toque em "Marcar de novo".', 2500);
      const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      if (modo === "posicao") {
        f.x = Math.round(g.ix(p.x) * 10) / 10;
        f.y = Math.round(Math.min(1.5, Math.max(-0.5, g.iy(p.y))) * 100) / 100;
        f.direcao = null;
        modo = f.semDirecao ? "pronto" : "direcao";
      } else {
        const dx = p.x - g.px(f.x), dy = p.y - g.py(f.y);
        if (Math.hypot(dx, dy) < 10) return avisar("Toque um pouco mais longe do ponto, na direção da foto.", 2500);
        f.direcao = (Math.round(((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360) / 5) * 5) % 360;
        modo = "pronto";
      }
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
      desenharDanos(); desenharLegenda(); gravar().then(desenharAval);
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

  $("#camera").onchange = async ev => {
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
      vv.fotos.push({ n: 0, ...base, ...campos() });
      if (!extra) ligarFotoAvaliacao(vv, o, kk, f.el, f.danos, f.onde, f.reativar);   // tipos já marcados antes da foto
    }
    renumerar(vv, o);
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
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
      .map(d => [d.tipo, faltasDano(d)]).filter(([, fs]) => fs.length).map(([t, fs]) => `${t}: ${listaE(fs)}`);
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
    const vv = await BD.ler("vistorias", vid);
    vv.fotos = vv.fotos.filter(x => x.dano !== k);
    ligarFotoAvaliacao(vv, o, k, null, []);   // tira a foto das linhas da avaliação (a linha só desta foto sai)
    renumerar(vv, o);
    vv.atualizado_em = new Date().toISOString();
    await BD.gravar("vistorias", vv);
    avisar(extra ? "Foto extra excluída." : "Foto de dano excluída.");
    location.hash = voltar;
  };

  desenharDanos();
  desenharLegenda();
  desenharCroqui();
  // seção 5 ao abrir: liga a foto à avaliação (fotos de antes da 0.7.6 ou tipos removidos/trocados) e só grava se mudou
  if (k && !extra) {
    const copia = JSON.parse(JSON.stringify(v));
    const a = ligarFotoAvaliacao(copia, o, k, f.el, f.danos, f.onde);
    avLocal = a ? JSON.parse(JSON.stringify(a)) : null;
    // grava se a ligação mudou ou se a legenda automática mudou (localização preenchida depois, na avaliação)
    if (JSON.stringify(copia.avaliacao) !== JSON.stringify(v.avaliacao) || (!f.editada && legendaAtual() !== reg.legenda))
      gravar().then(desenharAval);
    else desenharAval();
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
      return d.fotos.length > 0 || d.origem !== "foto";
    });
  }
  if (i < 0) return null;
  let a = vv.avaliacao.find(x => x.indice === i) || vv.avaliacao.find(doEl);
  if (!a) { a = { nota: null, danos: [], indice: i, tramo: el.tramo, elemento: el.elemento }; vv.avaliacao.push(a); }
  a.descartados = (a.descartados || []).filter(t => !reativar.includes(t));
  for (const tipo of tipos) {
    const linha = a.danos.find(d => d.tipo === tipo);
    if (linha) { if (!(linha.fotos || []).includes(k)) linha.fotos = [...(linha.fotos || []), k]; }
    else if (!a.descartados.includes(tipo))
      a.danos.push({ dano: tipo, quant: null, localizacao: (onde || "").trim() || null, extensao: null, ec: null,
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
  if (tipoElemento(e) === "drenagem" && (a?.existentes !== undefined ? a.existentes : e.quantidade ?? null) == null)
    res.push("quantidade de buzinotes existentes");
  return res;
}
const elementoCompleto = (v, o, i) => !faltasElemento(o, i, avaliacaoDe(v, o, i)).length;
const nomeCurto = (o, nomes, i) => `${nomes[i].split(" – ")[0]}${o.tramos.length > 1 ? ` (tramo ${o.elementos[i].tramo})` : ""}`;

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
  const prox = faltas.findIndex(f => f.length);
  const lacunas = o.elementos.map((e, i) => i).filter(i => semNotaAnterior(o, i));
  let html = "", grupo = null;
  o.elementos.forEach((e, i) => {
    const g = e.grupo || (o.tramos.length > 1 ? `Tramo ${e.tramo}` : "Elementos");   // DR1 (buzinotes): "Complementar"
    if (g !== grupo) { grupo = g; html += `<h2>${esc(g)}</h2>`; }
    const a = avs[i], ant = o.anterior?.elementos?.[i], nf = fotosDoElemento(v, o, i).length, nd = a?.danos?.length || 0;
    html += `<a class="lista-item linha" href="#/elemento/${enc(vid)}/${i}" style="align-items:center">
      <span style="flex:1;min-width:0"><span class="nome" style="font-size:.92rem">${esc(nomes[i])}</span>
        <span class="detalhe" style="display:block">${esc(e.regiao || "")} · ${a?.nota != null ? (nd ? `${nd} dano(s)` : "sem dano") : nd ? `${nd} dano(s), sem nota` : "a avaliar"}${nf ? ` · <b style="color:var(--erro)">${nf} foto(s) de dano</b>` : ""}${ant?.nota ? ` · anterior: nota ${ant.nota}` : semNotaAnterior(o, i) ? ` · <b style="color:var(--alerta)">sem nota na ficha anterior</b>` : ""}${a?.nota != null && faltas[i].length ? `<br><b style="color:var(--alerta)">Falta: ${esc(faltas[i].join("; "))}</b>` : ""}</span></span>
      <span class="selo ${a?.nota != null ? (a.nota <= 2 || faltas[i].length ? "alerta" : "ok") : ""}">${a?.nota != null ? `nota ${a.nota}${faltas[i].length ? " · falta dado" : ""}` : "›"}</span></a>`;
  });
  $("#tela").innerHTML = `
    <div class="cartao"><strong>${feitos} de ${o.elementos.length} elementos avaliados</strong>${nFaltaDado
      ? ` <span style="color:var(--alerta)">· ${nFaltaDado} com nota, mas com dado faltando</span>` : ""}
      <div style="height:8px;background:#e5e9ef;border-radius:4px;margin-top:8px"><div style="height:8px;border-radius:4px;background:var(--ok);width:${Math.round(100 * feitos / o.elementos.length)}%"></div></div>
      <p style="margin-top:10px">${final != null ? `<b>Nota final sugerida: ${final} – ${NOTAS_NORMA[final][0]}</b> (menor nota entre os elementos estruturais avaliados — sem juntas, guarda-corpo/guarda-rodas, pavimento e buzinotes — Anexo C).`
        : "A nota final sugerida aparece quando houver elementos estruturais avaliados."}</p>
      <p class="suave">${o.anterior ? `Vistoria anterior: ${dataBR(o.anterior.data)} (${esc(o.anterior.arquivo)}).` : "Sem a vistoria anterior no pacote."}</p>
      ${lacunas.length ? `<p style="color:var(--alerta)"><b>${lacunas.length} elemento(s) ficaram sem nota na ficha anterior</b>
        (${esc(lacunas.map(i => nomes[i].split(" – ")[0]).join(", "))}): avalie com atenção nesta vistoria.</p>` : ""}</div>
    ${prox >= 0 ? `<div class="botoes"><a class="botao" href="#/elemento/${enc(vid)}/${prox}">Próximo a avaliar: ${esc(nomes[prox].split(" – ")[0])}</a></div>` : ""}
    ${html}`;
}

/* avaliação de um elemento: danos (os das fotos de dano entram sozinhos), EC, extensão, nota e a vistoria anterior.
 * Cada mudança é gravada na hora. */
async function telaElemento(vid, i) {
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  const e = o && o.elementos[i];
  if (!e) { location.hash = o ? `#/avaliacao/${enc(vid)}` : "#/"; return; }
  const nomes = nomesElementos(o);
  cabecalho(`${nomes[i].split(" – ")[0]} · avaliação`, `${e.detalhe || ""}${o.tramos.length > 1 ? ` · tramo ${e.tramo}` : ""}`, `#/avaliacao/${enc(vid)}`);
  const ant = e.novo_desde ? null : o.anterior?.elementos?.[i] || null;   // elemento novo (DR1) não tem anterior
  const fotos = fotosDoElemento(v, o, i);
  const minis = await Promise.all(fotos.map(f => BD.ler("fotos", `${vid}#D${f.dano}`)));
  const a0 = avaliacaoDe(v, o, i);
  const av = a0 ? JSON.parse(JSON.stringify(a0)) : { nota: null, danos: [] };
  Object.assign(av, { indice: i, tramo: e.tramo, elemento: e.elemento });
  av.descartados = av.descartados || [];
  // buzinotes (DR1): quantidade existente (do SGE, quando houver) e danificada (usuário, 02/10/2026)
  const buzinote = tipoElemento(e) === "drenagem";
  if (buzinote && av.existentes === undefined) av.existentes = e.quantidade ?? null;
  const nFoto = k => v.fotos.find(f => f.dano === k)?.n;

  // cada tipo de dano marcado nas fotos deste elemento vira uma linha (uma vez; se você remover, não volta)
  const mesclarFotos = () => {
    let novos = 0;
    for (const f of fotos) for (const tipo of f.danos || []) {
      const linha = av.danos.find(d => d.tipo === tipo);
      if (linha) { if (!(linha.fotos || []).includes(f.dano)) linha.fotos = [...(linha.fotos || []), f.dano]; }
      else if (!av.descartados.includes(tipo)) {
        av.danos.push({ dano: tipo, quant: null, localizacao: f.onde || null, extensao: null, ec: null,
          insuficiencia: null, causa: null, fotos: [f.dano], origem: "foto", tipo });
        novos++;
      }
    }
    return novos;
  };
  let fila = Promise.resolve();
  const salvar = () => {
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
    });
    const ecs = reais.filter(d => d.ec != null).map(d => d.ec);
    if (av.nota != null && ecs.length && Math.min(...ecs) <= 2 && av.nota >= 4)
      alertas.push(`Dano com EC ${Math.min(...ecs)} e nota ${av.nota}: conferir a coerência (Anexos C e D).`);
    if (av.nota != null && av.nota <= 3 && !av.danos.some(d => d.insuficiencia))
      alertas.push("Nota 3 ou menor indica insuficiência estrutural: descreva-a no dano (pode ser depois, no escritório).");
    if (av.nota === 5 && reais.length) alertas.push("Nota 5 é sem danos (Anexo C), mas há danos registrados.");
    // sem dano, nota 4 ou 5 é escolha do vistoriador (4 = desgaste; usuário, 10/11/2026): não há alerta
    // "Manter como na anterior": sem dano nesta vistoria, copia a nota e o dano; com dano, junta o da anterior como mais
    // uma linha (uma vez) e não mexe no que já foi preenchido
    const podeCopiar = !!ant && (av.danos.length ? !!ant.dano && !av.danos.some(d => d.origem === "anterior") : ant.nota != null || !!ant.dano);
    if (buzinote) {
      if (av.existentes == null) alertas.push("Informe a quantidade de buzinotes existentes.");
      if (av.danificados != null && av.existentes != null && av.danificados > av.existentes)
        alertas.push("Há mais buzinotes danificados do que existentes.");
      if (av.danificados > 0 && !av.danos.length) alertas.push("Há buzinotes danificados: registre o dano (tipo) deles.");
    }
    $("#tela").innerHTML = `
      <div class="cartao">
        <h3>Vistoria anterior${o.anterior ? ` (${dataBR(o.anterior.data)})` : ""}</h3>
        ${ant && ant.nota == null ? `<p style="color:var(--alerta)"><b>Este elemento ficou sem nota na ficha anterior.</b>
          Registre a nota e os danos dele nesta vistoria (é a chance de completar a ficha).</p>` : ""}
        ${ant ? `<p>Nota: <b>${ant.nota != null ? `${ant.nota} – ${NOTAS_NORMA[ant.nota][0]}` : "não informada na ficha"}</b></p>
          ${ant.dano ? `<p>${esc(ant.dano.dano)}</p><p class="suave">${[ant.dano.quant != null ? `quant. ${ant.dano.quant}` : "", ant.dano.localizacao,
            ant.dano.extensao, ant.dano.ec ? `EC ${ant.dano.ec} - ${ECS_NORMA[ant.dano.ec]}` : ""].filter(Boolean).map(esc).join(" · ")}</p>`
            : `<p class="suave">Sem dano registrado.</p>`}
          ${podeCopiar ? `<div class="botoes"><button id="copiar" class="botao secundario">${av.danos.length
            ? "Juntar o dano da anterior aos desta vistoria" : "Manter como na anterior"}</button></div>`
            : ant.dano && av.danos.some(d => d.origem === "anterior") ? `<p class="suave">O dano da anterior já está entre os desta vistoria.</p>` : ""}`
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
          <button class="botao perigo" data-remover="${j}" style="min-height:40px;margin-top:6px">Remover este dano</button>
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
        <a class="botao secundario" href="#/avaliacao/${enc(vid)}">Voltar à lista</a>
      </div>`;

    document.querySelectorAll("[data-j]").forEach(cartao => {
      const d = av.danos[Number(cartao.dataset.j)];
      cartao.querySelectorAll("[data-campo]").forEach(c => {
        const campo = c.dataset.campo;
        if (c.tagName === "SELECT") c.onchange = () => { d[campo] = c.value || null; salvar(); desenhar(); };
        else {
          c.oninput = () => {
            d[campo] = campo === "quant" ? quant(c.value) : (c.value.trim() || null);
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
      $(id).oninput = ev => { const t = ev.target.value.trim(); av[campo] = /^\d+$/.test(t) ? Number(t) : null; };
      $(id).onchange = () => { salvar(); desenhar(); };
    }
    document.querySelectorAll("[data-remover]").forEach(b => {
      b.onclick = () => {
        const d = av.danos[Number(b.dataset.remover)];
        if (!confirm(`Remover o dano "${d.dano || ""}" deste elemento?`)) return;
        if (d.tipo) av.descartados.push(d.tipo);
        av.danos.splice(Number(b.dataset.remover), 1);
        salvar(); desenhar();
      };
    });
    // com a Cartilha, o dano sai da lista dela para o elemento (ou "Outro dano", escrito à mão)
    $("#add-dano").onclick = async () => {
      const nome = cartilha() ? await escolherDanoCartilha(e) : "";
      if (nome == null) return;
      av.danos.push({ dano: nome, quant: null, localizacao: null, extensao: null, ec: null, insuficiencia: null, causa: null, fotos: [], origem: "manual",
        ...(nome ? { tipo: nome } : {}) });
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
      // sem dano, 4 ou 5 valem (10/11/2026): o 4 já marcado fica; nota menor ou vazia vira 5
      if (av.nota == null || av.nota < 4) av.nota = 5;
      salvar(); desenhar();
    };
    document.querySelectorAll("[data-nota]").forEach(b => { b.onclick = () => { av.nota = Number(b.dataset.nota); salvar(); desenhar(); }; });
    if ($("#copiar")) $("#copiar").onclick = () => {
      // com dano já registrado nesta vistoria, junta: o dano da anterior entra como mais uma linha e o que foi preenchido
      // fica (até a 0.7.8 o botão trocava tudo e as linhas das fotos voltavam sem quantidade e extensão — campo,
      // 27/10/2026)
      if (av.danos.length) {
        av.danos.push({ ...ant.dano, fotos: [], origem: "anterior" });
        salvar(); desenhar();
        document.querySelector(`[data-j="${av.danos.length - 1}"]`)?.scrollIntoView({ behavior: "smooth" });
        return avisar("Dano da anterior juntado aos desta vistoria; o que já estava preenchido ficou. Se for o mesmo dano de "
          + "uma foto, complete a linha da foto e remova a da anterior.", 7000);
      }
      if (av.nota != null && !confirm(`Trocar a nota ${av.nota} pela da vistoria anterior?`)) return;
      // copia a nota da anterior também sem dano: 4 sem dano vale (desgaste; usuário, 10/11/2026, no lugar da regra de
      // 02/10/2026, que trocava por 5)
      av.nota = ant.nota;
      av.danos = ant.dano ? [{ ...ant.dano, fotos: [], origem: "anterior" }] : [];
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
      await salvar();
      const vv = await BD.ler("vistorias", vid);
      const falta = j => !elementoCompleto(vv, o, j);
      const prox = o.elementos.findIndex((x, j) => j > i && falta(j));
      const primeiro = o.elementos.findIndex((x, j) => falta(j));
      location.hash = prox >= 0 ? `#/elemento/${enc(vid)}/${prox}` : primeiro >= 0 ? `#/elemento/${enc(vid)}/${primeiro}` : `#/avaliacao/${enc(vid)}`;
    };
  };
  desenhar();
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
const mb = bytes => `${num(bytes / 1048576, bytes < 10485760 ? 1 : 0)} MB`;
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
  // dano copiado da vistoria anterior sem foto nova: conferir se continua (item 9)
  const copiados = o.elementos.map((e, i) => [e, avaliacaoDe(v, o, i), i])
    .filter(([e, a, i]) => a?.danos?.length && a.danos.every(d => d.origem === "anterior" && !d.fotos?.length) && !fotosDoElemento(v, o, i).length);
  const nomes = nomesElementos(o);
  add(!copiados.length, copiados.length ? `${copiados.length} elemento(s) com dano copiado da vistoria anterior, sem foto nova — confira se continuam: ${copiados.slice(0, 10).map(([, , i]) => nomes[i].split(" – ")[0]).join(", ")}${copiados.length > 10 ? "…" : ""}`
    : "Nenhum dano só copiado da vistoria anterior");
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

/* o .zip de uma vistoria: o JSON e as fotos, sempre na qualidade original (0.8.3). lojas: as fotos guardadas dela */
async function montarExportacao(v, lojas, passo) {
  const arquivos = v.fotos.map(f => ({ nome: `fotos/${f.arquivo}`, blob: blobFoto(v, lojas, f) })).filter(a => a.blob);
  const { id, criado_em, atualizado_em, ...saida } = v;
  const exportado_em = new Date().toISOString();
  const json = { ...saida, app_versao: VERSAO_APP, exportado_em, pasta_fotos: "fotos" };
  arquivos.unshift({ nome: `vistoria_${v.oae}_${v.data}.json`, blob: new Blob([JSON.stringify(json, null, 1)], { type: "application/json" }) });
  const zip = await montarZip(arquivos, (k, n) => passo?.(`montando o arquivo: ${k} de ${n}…`, k / n));
  return { arquivo: new File([zip], nomeZipDe(v), { type: "application/zip" }), exportado_em };
}

/* salva o .zip na pasta Downloads do celular e marca a vistoria como exportada (só isso muda nela) */
async function salvarExportacao(vid, r) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(r.arquivo);
  a.download = r.arquivo.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 300000);
  const vv = await BD.ler("vistorias", vid);
  vv.exportada_em = r.exportado_em;
  vv.exportacao = { arquivo: r.arquivo.name, como: "salvo no celular", tamanho: r.arquivo.size };
  await BD.gravar("vistorias", vv);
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
  const v = await BD.ler("vistorias", vid);
  const o = v && oaeDe(v);
  if (!o) { location.hash = "#/"; return; }
  cabecalho("Exportar vistoria", `${o.item}. ${o.nome}`, `#/vistoria/${enc(vid)}`);
  const conf = conferencia(v, o);
  const lojas = (await BD.todos("fotos")).filter(f => f.vistoria === vid);
  const nomeZip = nomeZipDe(v);
  $("#tela").innerHTML = `
    <div class="cartao"><h3>Conferência</h3>
      ${conf.map(c => `<p>${c.ok ? "✅" : "⚠️"} ${esc(c.texto)}</p>${c.lista.length
        ? `<ul class="faltas">${c.lista.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}`).join("")}
      <p class="suave">Pode exportar mesmo com pendências (por exemplo, como cópia de segurança no meio da vistoria).</p></div>
    <div class="cartao"><h3>Arquivo</h3>
      <p><b>${esc(nomeZip)}</b></p>
      <p class="suave">${v.fotos.length} foto(s) na qualidade original · ${mb(tamanhoFotos(v, lojas))}${v.exportada_em
        ? ` · última exportação: ${esc(horaLocal(v.exportada_em))}` : ""}</p></div>
    ${htmlProgresso()}
    <div class="botoes">
      <button id="salvar" class="botao">Salvar o arquivo no celular</button>
    </div>
    <div id="enviar" class="cartao" ${v.exportada_em ? "" : "hidden"}>${htmlEnviar([nomeZip])}</div>`;
  const botao = $("#salvar");
  botao.onclick = async () => {
    botao.disabled = true;
    try {
      const r = await montarExportacao(v, lojas, (txt, frac) => mostrarProgresso(txt[0].toUpperCase() + txt.slice(1), frac));
      mostrarProgresso(`Pronto: ${mb(r.arquivo.size)}`, 1);
      await salvarExportacao(vid, r);
      if (!document.body.contains(botao)) return;
      $("#enviar").hidden = false;
      $("#enviar").scrollIntoView({ behavior: "smooth" });
      avisar("Arquivo salvo na pasta Downloads. Agora mande para o computador.", 4000);
    } catch (e) { console.error(e); avisar("Não foi possível exportar: " + e.message, 6000); }
    finally { botao.disabled = false; }
  };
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
  const lojas = await BD.todos("fotos");
  const fotosDe = vid => lojas.filter(f => f.vistoria === vid);
  const itens = vs.map(v => {
    const o = oaeDe(v), pend = conferencia(v, o).filter(c => !c.ok).length;
    return `<label class="lista-item linha" style="align-items:flex-start;justify-content:flex-start">
      <input type="checkbox" value="${esc(v.id)}" ${naoExportada(v) ? "checked" : ""} style="width:24px;height:24px;flex:none;margin:2px 0 0">
      <div style="flex:1;min-width:0">
        <div class="linha"><span class="nome">${esc(`${o.item}. ${o.nome}`)}</span><span class="selo">${esc(v.tipo_inspecao)}</span></div>
        <div class="detalhe">${dataBR(v.data)} · ${v.fotos.length} foto(s) · ${mb(tamanhoFotos(v, fotosDe(v.id)))}</div>
        <div class="detalhe sit"${naoExportada(v) ? ` style="color:var(--alerta);font-weight:600"` : ""}>${esc(situacaoExport(v))}</div>
        ${pend ? `<div class="detalhe">Conferência: ${pend} ${pend === 1 ? "item pendente" : "itens pendentes"} ·
          <a href="#/exportar/${enc(v.id)}">ver</a></div>` : ""}
      </div></label>`;
  }).join("");
  $("#tela").innerHTML = `
    <div class="cartao"><p>Marque as vistorias e toque em <b>Salvar</b>: cada uma vira um arquivo .zip na pasta Downloads
      do celular, com as fotos na qualidade original. Já vêm marcadas as que têm alterações não exportadas.</p>
      <p class="suave">Na primeira vez, o Chrome pergunta se este site pode baixar vários arquivos: toque em <b>Permitir</b>.</p></div>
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
    const travar = sim => [botao, todas, ...caixas].forEach(b => { b.disabled = sim; });
    travar(true);
    const salvos = [];
    try {
      for (const [k, vid] of ids.entries()) {
        if (!document.body.contains(botao)) return;   // saiu da tela: para aqui (as já salvas ficam marcadas como exportadas)
        const v = vs.find(x => x.id === vid);
        const r = await montarExportacao(v, fotosDe(vid),
          (txt, frac) => mostrarProgresso(`Arquivo ${k + 1} de ${ids.length}: ${txt}`, (k + frac) / ids.length));
        if (salvos.length) await new Promise(ok => setTimeout(ok, 1200));   // um intervalo entre um download e o seguinte
        await salvarExportacao(vid, r);
        salvos.push(r.arquivo.name);
        const c = caixas.find(x => x.value === vid), sit = c.parentElement.querySelector(".sit");
        c.checked = false;
        sit.textContent = `salva agora (${mb(r.arquivo.size)})`;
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
carregarPacote().then(async () => {
  Estado.cartilha = (await BD.ler("chaves", "cartilha")) || null;   // critérios guardados: a tela abre sem esperar a rede
  atualizarCartilha();   // em segundo plano: os critérios do app publicado
  baixarCartilha().catch(e => console.warn("cartilha:", e));   // em segundo plano: as páginas que faltam no aparelho
  return rotear();
}).catch(e => {
  $("#tela").innerHTML = `<div class="cartao"><h3>Não foi possível abrir o armazenamento</h3><p>${esc(e.message)}</p></div>`;
});
// sinal de volta (ex.: celular saiu da área sem cobertura): critérios novos e páginas que faltam da Cartilha
window.addEventListener("online", () => { atualizarCartilha(); baixarCartilha().catch(e => console.warn("cartilha:", e)); });
