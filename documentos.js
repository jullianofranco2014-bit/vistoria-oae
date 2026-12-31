/* Documentos da vistoria, gerados no próprio celular (0.9.0), sem internet e sem biblioteca de fora:
 *  - carimbo nas cópias das fotos (coordenada, data, OAE e rodovia, com a logo do Consórcio), no padrão dos relatórios;
 *  - croqui de localização das fotos (o mesmo desenho do croqui.py do computador);
 *  - ficha da norma DNIT 010/2024 – PRO e relatório fotográfico, em PDF e em planilha (.xlsx).
 *
 * A ficha e o relatório são montados uma vez só, como "folhas" (colunas, linhas e células, já com as quebras de página);
 * cada folha vira página de PDF e aba de planilha, e por isso os dois saem iguais. O leiaute é o dos documentos do
 * computador (ficha.py, relatorio_fotografico.py e excel_ficha.ps1), e as abas e os rótulos têm os nomes do modelo da
 * norma, para o computador conseguir ler a ficha do app na conferência (ficha_mapa.py).
 * O que o app não sabe (observação, laudo, insuficiência e causa de dano novo) fica em branco: é do escritório.
 *
 * Este arquivo não mexe nos dados da vistoria: recebe a vistoria, a OAE e as fotos, e devolve os arquivos prontos. */
"use strict";

const Documentos = (() => {

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro",
  "novembro", "dezembro"];
const NOTAS = { 5: "5 - Excelente", 4: "4 - Boa", 3: "3 - Regular", 2: "2 - Ruim", 1: "1 - Crítica" };
const NOTA_FINAL = { 5: "5 – Excelente", 4: "4 – Boa", 3: "3 – Regular", 2: "2 – Ruim", 1: "1 – Crítica" };
const ECS = { 4: "4 - Bom", 3: "3 - Razoável", 2: "2 - Ruim", 1: "1 - Severo" };
const ROTULOS_LAUDO = [["problemas", "Problemas principais observados:"], ["riscos", "Riscos da não intervenção:"],
  ["recomendacoes", "Recomendações:"], ["nota_final", "Nota final:"]];

const temTexto = v => v != null && String(v).trim() !== "";
const ehNum = v => typeof v === "number" && isFinite(v);
const dataBR = iso => iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "";
const p2 = n => String(n).padStart(2, "0");
const virgula = v => String(v).replace(".", ",");
const soma = xs => xs.reduce((s, x) => s + x, 0);
const kmTexto = o => o.km == null ? o.rodovia || "" : `${o.rodovia} KM ${virgula(Number(o.km).toFixed(2))}`;
/* graus -> 9°48'33,030" S (como no carimbo e na tabela do relatório) */
function dms(graus, eixo) {
  const a = Math.abs(graus), g = Math.floor(a), m = Math.floor((a - g) * 60);
  let s = ((a - g) * 60 - m) * 60, mm = m, gg = g;
  if (s >= 59.9995) { s = 0; if (++mm === 60) { mm = 0; gg++; } }
  return `${gg}°${p2(mm)}'${virgula(s.toFixed(3)).padStart(6, "0")}" ${eixo === "lat" ? (graus < 0 ? "S" : "N") : (graus < 0 ? "W" : "E")}`;
}

/* ---------- a vistoria nos termos da ficha (mesmas regras do ficha.py) ---------- */
/* avaliação de cada elemento, na ordem do pacote: pela posição; registro sem posição, por código + tramo */
function avaliacoes(v, o) {
  const por = new Map((v.avaliacao || []).filter(a => a.indice != null).map(a => [a.indice, a]));
  const soltas = (v.avaliacao || []).filter(a => a.indice == null);
  return o.elementos.map((e, i) => {
    if (por.has(i)) return por.get(i);
    const k = soltas.findIndex(a => a.elemento === e.elemento && a.tramo === e.tramo);
    return k < 0 ? null : soltas.splice(k, 1)[0];
  });
}
/* junta textos; o que já termina em ponto continua só com espaço */
function juntar(partes, sep = "; ") {
  const p = partes.filter(temTexto).map(x => String(x).trim());
  return p.length ? p.slice(1).reduce((t, x) => t + (/[.;]$/.test(t) ? " " : sep) + x, p[0]) : null;
}
function consolidar(danos) {
  const q = danos.map(d => d.quant).filter(ehNum), ec = danos.map(d => d.ec).filter(ehNum);
  const j = (c, sep) => juntar(danos.map(d => d[c]), sep);
  return { dano: j("dano"), quant: q.length ? soma(q) : null, localizacao: j("localizacao"), extensao: j("extensao", " / "),
    ec: ec.length ? Math.min(...ec) : null, insuficiencia: j("insuficiencia", " "), causa: j("causa", " ") };
}
/* linhas do elemento nos itens 3 e 4 da ficha: uma por dano; sem dano, uma linha vazia ([null]); buzinotes, uma linha só,
 * com quantos estão danificados de quantos existem */
function linhasDanos(a) {
  const danos = a?.danos || [];
  if (!danos.length) return [null];
  if (a.existentes != null) {
    const c = consolidar(danos);
    if (a.danificados != null) c.quant = a.danificados;
    c.localizacao = [c.localizacao, `${a.danificados ?? "?"} de ${a.existentes} buzinotes ${a.rotulo_danificados || "danificados"}`]
      .filter(Boolean).join("; ");
    return [c];
  }
  return danos.map(d => ({ dano: d.dano, quant: ehNum(d.quant) ? d.quant : null, localizacao: d.localizacao, x: d.x, y: d.y,
    z: d.z, extensao: d.extensao, ec: d.ec ?? null, causa: d.causa,
    insuficiencia: temTexto(d.insuficiencia) ? d.insuficiencia : null }));
}
const avaliado = a => !!a && (a.nota != null || !!(a.danos || []).length);
/* menor nota dos elementos estruturais; só quando todos eles têm nota (com algum sem nota, não dá para afirmar) */
function notaFinal(v, o) {
  const avs = avaliacoes(v, o), est = o.elementos.map((e, i) => e.estrutural === false ? null : { a: avs[i] }).filter(Boolean);
  if (!est.length || est.some(x => x.a?.nota == null)) return null;
  return Math.min(...est.map(x => x.a.nota));
}
/* laudo guardado na vistoria (texto ou {problemas, riscos, recomendacoes, nota_final}) em trechos, com os rótulos em negrito */
function trechosLaudo(v, o) {
  const l = v.laudo, n = notaFinal(v, o);
  if (typeof l === "string" && temTexto(l)) return { trechos: [{ t: l }], vazio: false };
  const txt = l && typeof l === "object" ? l : {};
  const vazio = !ROTULOS_LAUDO.some(([k]) => temTexto(txt[k]));
  const res = [];
  for (const [k, rot] of ROTULOS_LAUDO) {
    const t = temTexto(txt[k]) ? txt[k] : k === "nota_final" && n ? NOTA_FINAL[n] : "";
    if (!vazio && !temTexto(t)) continue;
    res.push({ t: (res.length ? "\n" : "") + rot, n: true }, { t: " " + t + (vazio && k !== "nota_final" ? "\n\n" : "") });
  }
  return { trechos: res, vazio };
}

/* ---------- nome da OAE e linhas do carimbo ---------- */
const MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e", "o", "a", "os", "as", "sobre", "em", "no", "na"]);
/* "PONTE SOBRE O CÓRREGO SANT'ANA" -> "Ponte sobre o Córrego Sant'ana" (nome_carimbo, do computador) */
function nomeCarimbo(nome) {
  return String(nome || "").split(/\s+/).filter(Boolean).map((p, k) => {
    const nucleo = p.replace(/^[()]+|[()]+$/g, ""), n = nucleo.toUpperCase();
    if (/\d/.test(p) || (/^([IVX]+|LD|LE|BR|TO|KM)$/.test(n) && n !== "E")) return n === "KM" ? p.replace(nucleo, "Km") : p;
    if (k && MINUSCULAS.has(p.toLowerCase())) return p.toLowerCase();
    return p[0].toUpperCase() + p.slice(1).toLowerCase();
  }).join(" ");
}
/* o que vai escrito no carimbo, linha por linha: coordenadas, data, nome da OAE e rodovia com o km. O tramo e a descrição
 * da foto não entram (usuário, 23/12/2026): a descrição fica na legenda do relatório fotográfico. */
function linhasCarimbo(f, o) {
  const c = f.carimbo || {}, junto = s => s.replace(/"\s+([NSEW])/g, '"$1');
  const lat = c.lat || (f.lat != null ? dms(f.lat, "lat") : null), lon = c.lon || (f.lon != null ? dms(f.lon, "lon") : null);
  const [a, m, d] = String(f.data_hora || "").slice(0, 10).split("-").map(Number);
  return [lat && lon ? `${junto(lat)} ${junto(lon)}` : null, d ? `${d} de ${MESES[m - 1]} de ${a}` : null, nomeCarimbo(o.nome),
    o.rodovia && o.km != null ? `${o.rodovia}/${o.anexo_a?.uf || "TO"} Km ${virgula(Number(o.km).toFixed(2))}` : null].filter(Boolean);
}
/* muda quando muda alguma coisa escrita no carimbo: é o que diz se a cópia guardada ainda serve */
const assinatura = linhas => `2|${linhas.join("|")}`;

/* ---------- imagens (canvas) ---------- */
const IMAGENS = new Map();   // logos, por endereço
function carregarImagem(src) {
  if (!src) return Promise.resolve(null);
  if (!IMAGENS.has(src)) IMAGENS.set(src, new Promise(ok => {
    const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src;
  }));
  return IMAGENS.get(src);
}
function tela(w, h) {
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  return [cv, cv.getContext("2d")];
}
function salvarTela(cv, tipo, q) {
  return new Promise((ok, erro) => cv.toBlob(b => { cv.width = cv.height = 0; b ? ok(b) : erro(new Error("O celular não conseguiu gravar a imagem.")); }, tipo, q));
}
async function abrirFoto(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch { return createImageBitmap(blob); }
}
/* Cópia da foto com o carimbo: logo do Consórcio no canto superior direito e texto branco com sombra leve no canto inferior
 * direito, como nos relatórios (carimbar, em relatorio_fotografico.py). A logo vai transparente, nas cores dela, sem placa nem
 * contorno, mesmo que em alguma foto fique ruim de ver (usuário, 23/12/2026). A foto original não muda. */
async function carimbar(blob, linhas, logoSrc, lado = 1600) {
  const [bmp, logo] = [await abrirFoto(blob), await carregarImagem(logoSrc)];
  const esc = Math.min(1, lado / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * esc), h = Math.round(bmp.height * esc), [cv, g] = tela(w, h);
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  if (logo) {
    const l = Math.round(w * 0.23), m = Math.round(w * 0.025);
    g.drawImage(logo, w - l - m, m, l, Math.round(logo.height * l / logo.width));
  }
  const tam = Math.max(14, Math.floor(w / 36)), margem = Math.round(w * 0.025);
  g.font = `${tam}px "Segoe UI", Roboto, Arial, sans-serif`;
  g.textAlign = "right"; g.textBaseline = "alphabetic"; g.fillStyle = "#fff";
  const y = h - Math.round(tam * 0.9) - Math.round(tam * 0.22), passo = Math.round(tam * 1.27);
  // duas passadas: um halo escuro e difuso, para o texto se ler também sobre concreto claro e céu, e a sombra curta do modelo
  for (const [cor, desfoque, desl] of [["rgba(0,0,0,.6)", tam * 0.55, 0], ["rgba(0,0,0,.8)", Math.max(2, tam / 9), Math.max(1, tam / 22)]]) {
    g.shadowColor = cor; g.shadowBlur = desfoque; g.shadowOffsetX = g.shadowOffsetY = desl;
    linhas.forEach((t, i) => g.fillText(t, w - margem, y - (linhas.length - 1 - i) * passo));
  }
  return salvarTela(cv, "image/jpeg", 0.85);
}
/* cópia menor de uma foto, para dentro dos documentos -> {blob, w, h} */
async function reduzir(blob, lado, q) {
  const bmp = await abrirFoto(blob), esc = Math.min(1, lado / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * esc), h = Math.round(bmp.height * esc), [cv, g] = tela(w, h);
  g.imageSmoothingQuality = "high"; g.drawImage(bmp, 0, 0, w, h); bmp.close?.();
  return { blob: await salvarTela(cv, "image/jpeg", q), w, h, ext: "jpeg" };
}
/* logo do cabeçalho: JPEG sobre branco para o PDF e o PNG de origem para a planilha */
async function prepararLogo(src) {
  const i = await carregarImagem(src);
  if (!i) return null;
  const [cv, g] = tela(i.width, i.height);
  g.fillStyle = "#fff"; g.fillRect(0, 0, i.width, i.height); g.drawImage(i, 0, 0);
  const w = i.width, h = i.height, blob = await salvarTela(cv, "image/jpeg", 0.95);
  return { blob, w, h, ext: "png", planilha: await (await fetch(src)).blob() };
}

/* ---------- croqui de localização das fotos (porte do croqui.py) ----------
 * x em metros a partir do Encontro 01; y de 0 (LE) a 1 (LD); direção 0 = sentido crescente, 90 = para o LD. */
const PRETO = "#000", CINZA = "rgb(110,110,110)", AZUL = "rgb(24,70,150)", VERMELHO = "rgb(190,30,30)", SETA = 44;
const LIMITE_DUAS_FAIXAS = 300;   // m: OAE mais longa sai em duas faixas (hoje, uma só)

function extensoes(o) {
  const ts = o.tramos?.length ? o.tramos : [{ numero: 1 }], ext = ts.map(t => t.extensao_m);
  if (ext.every(e => ehNum(e) && e > 0)) return [ext, !!o.extensao_estimada];
  const total = o.comprimento_m || 10 * ts.length;
  return [ts.map(() => total / ts.length), true];
}
/* pilares de cada apoio, do LE para o LD: 0 = Encontro 01, 1..n-1 = apoios intermediários, n = Encontro 02 */
function pilaresPorApoio(o, n) {
  if (o.pilares_por_apoio) return new Map(Object.entries(o.pilares_por_apoio).filter(([k]) => k !== "fonte")
    .map(([k, v]) => [k === "E1" ? 0 : k === "E2" ? n : +k, v]));
  const res = new Map(), vistos = new Set();
  if (n > 1) for (const e of [...o.elementos].sort((a, b) => (a.tramo || 1) - (b.tramo || 1))) {
    const p = e.elemento;
    if (!/^P\d+$/.test(p) || vistos.has(p) || !(e.detalhe || "PILAR").toUpperCase().includes("PILAR")) continue;
    vistos.add(p);
    const a = Math.min(e.tramo || 1, n - 1);
    res.set(a, [...(res.get(a) || []), p]);
  }
  for (const [k, v] of res) res.set(k, v.sort((a, b) => a.slice(1) - b.slice(1)));
  return res;
}
async function croqui(o, fotos) {
  const L_IMG = 2400, [ext, estimado] = extensoes(o), L = soma(ext), acum = [0];
  for (const e of ext) acum.push(acum[acum.length - 1] + e);
  let faixas = [[0, L, 0, L, 300, 780]];   // de, até: metros da faixa; início, fim desenhados; bordas LE e LD
  if (L > LIMITE_DUAS_FAIXAS && acum.length > 2) {
    const corte = acum.slice(1, -1).reduce((m, a) => Math.abs(a - L / 2) < Math.abs(m - L / 2) ? a : m), folga = 0.03 * L;
    faixas = [[0, corte, 0, corte + folga, 300, 700], [corte, L, corte - folga, L, 940, 1340]];
  }
  const alt = faixas[faixas.length - 1][5] + 300, [cv, g] = tela(L_IMG, alt);
  g.fillStyle = "#fff"; g.fillRect(0, 0, L_IMG, alt); g.lineJoin = "round";
  const mx = 260, enc = 34, xLeg = mx + enc;
  let x0 = xLeg, x1 = L_IMG - xLeg;
  if (o.roteiro_inferior === "tunel" && ext.length === 1) { x0 = L_IMG / 2 - 320; x1 = L_IMG / 2 + 320; }
  const faixaDe = x => faixas.length === 1 || x < faixas[0][1] ? 0 : 1;
  const px = (x, k = faixaDe(x)) => {
    const [, , va, vb] = faixas[k], esc = (x1 - x0) / (vb - va);
    return x < 0 ? x0 + Math.min(esc, 30) * x : x > L ? x1 + Math.min(esc, 30) * (x - L) : x0 + esc * (x - va);
  };
  const py = (y, k = 0) => faixas[k][4] + (faixas[k][5] - faixas[k][4]) * y;
  // foto marcada longe da OAE (posição escolhida no celular): o ponto fica na beirada, sem sair da imagem nem cobrir o
  // título e a legenda. As posições do roteiro estão todas dentro destes limites (croqui.py, na_imagem)
  const naImagem = (x, y, k, ang) => {
    const sobe = Math.max(0, -SETA * Math.sin(rad(ang ?? 90))), meio = faixas.length > 1 ? (faixas[0][5] + faixas[1][4]) / 2 : 0;
    const cima = k ? meio + 8 : Math.abs(x - L_IMG / 2) < 240 ? 200 + sobe : 164, baixo = k < faixas.length - 1 ? meio - 8 : alt - 145;
    return [Math.min(Math.max(x, 70), L_IMG - 70), Math.min(Math.max(y, cima), baixo)];
  };

  const fonte = (tam, neg) => { g.font = `${neg ? "bold " : ""}${tam}px Arial, "Liberation Sans", Roboto, sans-serif`; };
  const texto = (t, x, y, tam, neg, cor, al = "center") => {
    fonte(tam, neg); g.fillStyle = cor; g.textAlign = al; g.textBaseline = "middle";
    const ls = String(t).split("\n"), alt1 = tam * 0.905 + 4;
    ls.forEach((l, i) => g.fillText(l, x, y + (i - (ls.length - 1) / 2) * alt1));
  };
  const caixaTexto = (t, x, y, tam, neg, al = "center") => {
    fonte(tam, neg);
    const ls = String(t).split("\n"), w = Math.max(...ls.map(l => g.measureText(l).width)), h = tam * 0.74 + (ls.length - 1) * (tam * 0.905 + 4);
    const e = al === "center" ? x - w / 2 : al === "right" ? x - w : x;
    return [e, y - h / 2, e + w, y + h / 2];
  };
  const linha = (pts, cor, w) => { g.strokeStyle = cor; g.lineWidth = w; g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
  const ret = (a, b, c, d, { cor, w = 1, fundo } = {}) => {
    if (fundo) { g.fillStyle = fundo; g.fillRect(a, b, c - a, d - b); }
    if (cor) { g.strokeStyle = cor; g.lineWidth = w; g.strokeRect(a + w / 2, b + w / 2, c - a - w, d - b - w); }
  };
  const circ = (x, y, r, { cor, w = 1, fundo } = {}) => {
    g.beginPath(); g.arc(x, y, cor ? r - w / 2 : r, 0, 2 * Math.PI);
    if (fundo) { g.fillStyle = fundo; g.fill(); }
    if (cor) { g.strokeStyle = cor; g.lineWidth = w; g.stroke(); }
  };
  const vertical = (t, x, y, tam, cor) => { g.save(); g.translate(x, y); g.rotate(-Math.PI / 2); texto(t, 0, 0, tam, true, cor); g.restore(); };
  const tracejado = ([xa, ya], [xb, yb], cor, passo = 10) => {
    const n = Math.max(1, Math.floor(Math.hypot(xb - xa, yb - ya) / passo));
    for (let i = 0; i < n; i += 2) {
      const a = i / n, b = Math.min(1, (i + 1) / n);
      linha([[xa + (xb - xa) * a, ya + (yb - ya) * a], [xa + (xb - xa) * b, ya + (yb - ya) * b]], cor, 2);
    }
  };
  const rad = a => a * Math.PI / 180;
  const setaCheia = (x, y, ang, comp, cor, w = 5) => {
    const c = Math.cos(rad(ang)), s = Math.sin(rad(ang)), pos = (a, b) => [x + a * c - b * s, y + a * s + b * c];
    linha([[x, y], pos(comp - 20, 0)], cor, w);
    g.fillStyle = cor; g.beginPath(); [pos(comp, 0), pos(comp - 24, -11), pos(comp - 24, 11)].forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p));
    g.closePath(); g.fill();
    return pos(comp, 0);
  };
  const bate = (c, o2) => c[0] < o2[2] && c[2] > o2[0] && c[1] < o2[3] && c[3] > o2[1];

  // título e sentido
  texto(`CROQUI DE LOCALIZAÇÃO DAS FOTOS — ${o.nome}`, L_IMG / 2, 40, 40, true, PRETO);
  texto(`${o.rodovia} km ${virgula(o.km)}  ·  planta esquemática, sem escala transversal`, L_IMG / 2, 95, 26, false, CINZA);
  linha([[L_IMG / 2 - 170, 170], [L_IMG / 2 + 170, 170]], PRETO, 4);
  for (const l of [150, -150]) linha([[L_IMG / 2 + 170, 170], [L_IMG / 2 + 170 + 16 * Math.cos(rad(l)), 170 + 16 * Math.sin(rad(l))]], PRETO, 4);
  texto("Crescente", L_IMG / 2, 140, 30, true, PRETO);

  const tramos = o.tramos?.length ? o.tramos : [{ numero: 1 }], porApoio = pilaresPorApoio(o, ext.length);
  const cxPilares = [], cxEncontros = [], pilares = [], rotTramo = [];
  faixas.forEach(([de, ate, va, vb, yt, yb], k) => {
    const dentro = x => va - 1e-6 <= x && x <= vb + 1e-6;
    ret(x0, yt, x1, yb, { cor: PRETO, w: 4 });
    for (const [xa, rot, tem] of [[x0 - enc, "ENCONTRO 01", de === 0], [x1, "ENCONTRO 02", ate === L]]) {
      if (!tem) continue;
      ret(xa, yt - 30, xa + enc, yb + 30, { cor: PRETO, w: 4, fundo: "rgb(235,235,235)" });
      cxEncontros.push([xa, yt - 30, xa + enc, yb + 30]);
      vertical(rot, xa + enc / 2, (yt + yb) / 2, 22, PRETO);
    }
    texto("LE", x0 - enc - 20, yt - 60, 28, true, CINZA); texto("LD", x0 - enc - 20, yb + 60, 28, true, CINZA);
    if (faixas.length > 1) {
      const n = acum.indexOf(faixas[0][1]);
      texto(k ? `PARTE 2 DE 2 — DO APOIO ${n} AO ENCONTRO 02` : `PARTE 1 DE 2 — DO ENCONTRO 01 AO APOIO ${n}`, L_IMG / 2, yt - 70, 28, true, PRETO);
      if (k) texto("continuação\nda parte 1", x0 - 30, (yt + yb) / 2, 22, false, CINZA, "right");
      else texto("continua na\nparte 2", x1 + 30, (yt + yb) / 2, 22, false, CINZA, "left");
    }
    for (const xa of acum.slice(1, -1)) if (dentro(xa)) tracejado([px(xa, k), yt], [px(xa, k), yb], CINZA, 14);
    tramos.forEach((t, i) => {
      if (!(de - 1e-6 <= acum[i] && acum[i + 1] <= ate + 1e-6)) return;
      const xa = px(acum[i], k), xb = px(acum[i + 1], k), xm = (xa + xb) / 2, medida = estimado ? "" : `${virgula(ext[i].toFixed(2))} m`;
      const op = [[`TRAMO ${t.numero}${medida && ` — ${medida}`}`, 24], [`TRAMO ${t.numero}${medida && `\n${medida}`}`, 24],
        [`T${t.numero}${medida && `\n${medida}`}`, 22], [`T${t.numero}`, 22], [`${t.numero}`, 18]];
      const [rot, tam] = op.find(([r, c]) => { const b = caixaTexto(r, 0, 0, c, false); return b[2] - b[0] <= xb - xa - 10; }) || op[4];
      rotTramo.push([xm, yb + 110, rot, tam, xa, xb]);
      const vigas = o.elementos.filter(e => e.tramo === t.numero && /^V\d+$/.test(e.elemento));
      vigas.forEach((v, j) => {
        const yv = py((j + 1) / (vigas.length + 1), k);
        tracejado([xa + 12, yv], [xb - 12, yv], "rgb(150,150,150)", 8);
        ret(xm - 34, yv - 14, xm + 34, yv + 14, { fundo: "#fff" });
        texto(v.elemento, xm, yv, 20, false, CINZA);
      });
    });
    if (o.roteiro_inferior === "tunel") {   // túnel em arcos sob a pista: arcos, portais e parede central
      const meia = 0.8, elem = (t, ...ps) => o.elementos.find(e => e.tramo === t && ps.every(p => (e.detalhe || "").toUpperCase().includes(p)))?.elemento;
      const ya = py(-0.04, k), yf = py(1.04, k), n = ext.length;
      for (let i = 0; i < n; i++) {
        const arco = elem(i + 1, "ARCO");
        if (!arco) continue;
        const xa = px(acum[i] + (i ? meia : 0), k), xb = px(acum[i + 1] - (i < n - 1 ? meia : 0), k);
        tracejado([xa, ya], [xa, yf], AZUL, 12); tracejado([xb, ya], [xb, yf], AZUL, 12);
        const rot = `ARCO ${i + 1} (${arco})`, cx = (xa + xb) / 2, cy = py(0.5, k), c = caixaTexto(rot, cx, cy, 24, true);
        const cc = [c[0] - 6, c[1] - 4, c[2] + 6, c[3] + 4];
        ret(...cc, { fundo: "#fff" }); texto(rot, cx, cy, 24, true, AZUL); cxEncontros.push(cc);
        for (const [lado, yp, yr] of [["LE", ya, py(0.07, k)], ["LD", yf, py(0.93, k)]]) {
          linha([[xa, yp], [xb, yp]], AZUL, 7);
          const el = elem(i + 1, "PORTAL", lado);
          if (!el) continue;
          const t = `${el} – PORTAL ${lado}`, b = caixaTexto(t, xa + 14, yr, 20, true, "left");
          texto(t, xa + 14, yr, 20, true, AZUL, "left"); cxEncontros.push([b[0] - 4, b[1] - 2, b[2] + 4, b[3] + 2]);
        }
      }
      for (let j = 1; j < n; j++) {
        const xa = px(acum[j] - meia, k), xb = px(acum[j] + meia, k);
        ret(xa, ya, xb, yf, { fundo: "rgb(232,232,232)", cor: CINZA, w: 2 });
        vertical("PAREDE CENTRAL", (xa + xb) / 2, (ya + yf) / 2, 22, CINZA);
      }
    }
    const corta = x => {   // linha de interrupção, na ponta que continua na outra faixa
      const ym = (yt + yb) / 2;
      linha([[x, yt], [x, yb]], "#fff", 8);
      linha([[x, yt - 25], [x, ym - 30], [x - 16, ym - 10], [x + 16, ym + 10], [x, ym + 30], [x, yb + 25]], PRETO, 3);
    };
    if (de > 0) corta(x0);
    if (ate < L) corta(x1);
    for (const [a, nomes] of porApoio) {
      if (!dentro(acum[a])) continue;
      const xa = px(acum[a], k) + (a === 0 ? 34 : a === acum.length - 1 ? -34 : 0);
      nomes.forEach((p, j) => {
        const cy = py((j + 1) / (nomes.length + 1), k);
        cxPilares.push([xa - 30, cy - 30, xa + 30, cy + 30]); pilares.push([xa, cy, p]);
      });
    }
  });

  // fotos: primeiro as setas, depois os rótulos (desviando de encontros, pilares, rótulos e setas já desenhados)
  const ocupado = [...cxPilares, ...cxEncontros, [L_IMG / 2 - 190, 115, L_IMG / 2 + 190, 185]], marcas = [], posicoes = [];
  const caixaMarca = (cx, cy, ang) => {
    if (ang == null) return [cx - 14, cy - 14, cx + 14, cy + 14];
    const xe = cx + SETA * Math.cos(rad(ang)), ye = cy + SETA * Math.sin(rad(ang));
    return [Math.min(cx, xe) - 10, Math.min(cy, ye) - 10, Math.max(cx, xe) + 10, Math.max(cy, ye) + 10];
  };
  const centros = cxPilares.map(q => [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2]);
  for (const f of fotos) {
    if (f.x == null) continue;
    const ang = f.direcao ?? null, k = faixaDe(f.x);
    let [cx, cy] = naImagem(px(f.x), py(f.y ?? 0.5, k), k, ang), comp = SETA;
    if (ang != null) {   // seta que entraria num pilar: recua o ponto da foto e, se faltar espaço, encurta a seta
      const ux = Math.cos(rad(ang)), uy = Math.sin(rad(ang));
      const eixo = ([qx, qy]) => [(qx - cx) * ux + (qy - cy) * uy, Math.abs((qx - cx) * uy - (qy - cy) * ux)];
      let recuo = 0;
      for (const q of centros) { const [t, p] = eixo(q); if (t > 0 && p < 41) recuo = Math.max(recuo, SETA + 4 - (t - Math.sqrt(41 ** 2 - p ** 2))); }
      while (recuo > 0 && centros.some(([qx, qy]) => Math.hypot(cx - recuo * ux - qx, cy - recuo * uy - qy) < 36)) recuo -= 4;
      if (recuo > 0) { cx -= recuo * ux; cy -= recuo * uy; }
      for (const q of centros) { const [t, p] = eixo(q); if (t > 0 && p < 30) comp = Math.min(comp, Math.max(32, t - Math.sqrt(30 ** 2 - p ** 2) - 2)); }
    }
    // duas fotos no mesmo lugar: esta vai um pouco para o lado, até ficar livre
    if (marcas.some(m => bate(caixaMarca(cx, cy, ang), m))) {
      const p = rad((ang ?? 0) + 90);
      for (const passo of [26, -26, 52, -52, 78, -78, 104, -104]) {
        const nx = cx + passo * Math.cos(p), ny = cy + passo * Math.sin(p);
        if (nx < 30 || nx > L_IMG - 30 || ny < 120 || ny > alt - 110) continue;
        if (!marcas.some(m => bate(caixaMarca(nx, ny, ang), m))) { cx = nx; cy = ny; break; }
      }
    }
    marcas.push(caixaMarca(cx, cy, ang));
    if (ang == null) {   // direção não identificável: só o ponto, sem seta
      circ(cx, cy, 11, { cor: VERMELHO, w: 4, fundo: "#fff" });
      ocupado.push([cx - 14, cy - 14, cx + 14, cy + 14]); posicoes.push([f, cx, cy, 90]);
      continue;
    }
    const [xe, ye] = setaCheia(cx, cy, ang, comp, VERMELHO);
    circ(cx, cy, 7, { fundo: VERMELHO });
    ocupado.push([Math.min(cx, xe) - 6, Math.min(cy, ye) - 6, Math.max(cx, xe) + 6, Math.max(cy, ye) + 6]);
    posicoes.push([f, cx, cy, ang]);
  }
  for (const [cx, cy, p] of pilares) { circ(cx, cy, 30, { cor: PRETO, w: 3, fundo: "#fff" }); texto(p, cx, cy, 22, true, PRETO); }
  for (const [xm, yr, rot, tam, xa, xb] of rotTramo) {   // no meio do tramo; se uma foto cair em cima, desliza
    const cx = dx => caixaTexto(rot, xm + dx, yr, tam, false);
    const dx = [0, 70, -70, 140, -140, 210, -210, 280, -280, 350, -350]
      .find(d => cx(d)[0] >= xa && cx(d)[2] <= xb && !marcas.some(m => bate(cx(d), m))) ?? 0;
    texto(rot, xm + dx, yr, tam, false, CINZA); ocupado.push(cx(dx));
  }
  const CAND = [[0, 38], [60, 42], [-60, 42], [120, 44], [-120, 44], [90, 50], [-90, 50], [0, 70], [90, 80], [-90, 80], [60, 75],
    [-60, 75], [90, 110], [-90, 110]];
  for (const [f, cx, cy, ang] of posicoes) {
    const rot = `F${p2(f.n)}`, mxs = cx + SETA / 2 * Math.cos(rad(ang)), mys = cy + SETA / 2 * Math.sin(rad(ang));
    const doPonto = ([desvio, d]) => [cx + d * Math.cos(rad(ang + 180 + desvio)), cy + d * Math.sin(rad(ang + 180 + desvio))];
    const pontos = CAND.slice(0, 7).map(doPonto);
    for (const l of [90, -90]) for (const d of [24, 34]) pontos.push([mxs + d * Math.cos(rad(ang + l)), mys + d * Math.sin(rad(ang + l))]);
    pontos.push(...CAND.slice(7).map(doPonto));
    const cxr = ([x, y]) => { const c = caixaTexto(rot, x, y, 24, true); return [c[0] - 4, c[1] - 2, c[2] + 4, c[3] + 2]; };
    const [lx, ly] = pontos.find(p => !ocupado.some(q => bate(cxr(p), q))) || pontos[0], c = cxr([lx, ly]);
    ocupado.push(c);
    if (Math.hypot(lx - cx, ly - cy) > 60)   // rótulo afastado (região cheia): linha fina até o ponto da foto
      linha([[cx, cy], [Math.min(Math.max(cx, c[0]), c[2]), Math.min(Math.max(cy, c[1]), c[3])]], VERMELHO, 2);
    texto(rot, lx, ly, 24, true, VERMELHO);
  }
  // legenda dos símbolos
  const yl = alt - 70, x2 = xLeg + 480;
  setaCheia(xLeg + 20, yl, 0, SETA, VERMELHO); circ(xLeg + 20, yl, 7, { fundo: VERMELHO });
  texto("posição e direção da foto", xLeg + 90, yl, 22, false, PRETO, "left");
  circ(x2 + 20, yl, 11, { cor: VERMELHO, w: 4, fundo: "#fff" });
  texto("posição da foto (direção não identificável)", x2 + 50, yl, 22, false, PRETO, "left");
  if (estimado) texto("Extensão dos tramos não informada na ficha: tramos desenhados com extensões iguais.", L_IMG / 2, alt - 25, 22, false, VERMELHO);
  const png = await new Promise(ok => cv.toBlob(ok, "image/png"));
  return { blob: await salvarTela(cv, "image/jpeg", 0.9), planilha: png, w: L_IMG, h: alt, ext: "png" };
}

/* ---------- medida e quebra de texto (métricas das fontes padrão do PDF) ----------
 * TR/TB: Times normal e negrito (as mesmas larguras da Times New Roman); HR/HB: Helvetica (as da Arial). */
const AFM = Object.fromEntries(Object.entries({
  TR: "250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541 0 500 0 333 500 444 1000 500 500 333 1000 556 333 889 0 611 0 0 333 333 444 444 350 500 1000 333 980 389 333 722 0 444 722 250 333 500 500 500 500 200 500 333 760 276 500 564 333 760 333 400 564 300 300 333 500 453 250 333 300 310 500 750 750 750 444 722 722 722 722 722 722 889 667 611 611 611 611 333 333 333 333 722 722 722 722 722 722 722 564 722 722 722 722 722 722 556 500 444 444 444 444 444 444 667 444 444 444 444 444 278 278 278 278 500 500 500 500 500 500 500 564 500 500 500 500 500 500 500 500",
  TB: "250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520 0 500 0 333 500 500 1000 500 500 333 1000 556 333 1000 0 667 0 0 333 333 500 500 350 500 1000 333 1000 389 333 722 0 444 722 250 333 500 500 500 500 220 500 333 747 300 500 570 333 747 333 400 570 300 300 333 556 540 250 333 300 330 500 750 750 750 500 722 722 722 722 722 722 1000 722 667 667 667 667 389 389 389 389 722 722 778 778 778 778 778 570 778 722 722 722 722 722 611 556 500 500 500 500 500 500 722 444 444 444 444 444 278 278 278 278 500 556 500 500 500 500 500 570 500 556 556 556 556 500 556 500",
  HR: "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 0 556 0 222 556 333 1000 556 556 333 1000 667 333 1000 0 611 0 0 222 222 333 333 350 556 1000 333 1000 500 333 944 0 500 667 278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500",
  HB: "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 0 556 0 278 556 500 1000 556 556 333 1000 667 333 1000 0 611 0 0 278 278 500 500 350 556 1000 333 1000 556 333 944 0 500 667 278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556"
}).map(([k, s]) => [k, s.split(" ").map(Number)]));
const CP = { "€": 128, "‚": 130, "ƒ": 131, "„": 132, "…": 133, "†": 134, "‡": 135, "ˆ": 136, "‰": 137, "Š": 138, "‹": 139, "Œ": 140,
  "Ž": 142, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "˜": 152, "™": 153, "š": 154, "›": 155, "œ": 156,
  "ž": 158, "Ÿ": 159 };
const SIMBOLOS = { "≤": [0xA3, 549], "≥": [0xB3, 549], "−": [0x2D, 549], "≠": [0xB9, 549], "≈": [0xBB, 549], "→": [0xAE, 987],
  "φ": [0x66, 521], "Φ": [0x46, 763], "√": [0xD6, 549], "∞": [0xA5, 713], "Δ": [0x44, 612], "π": [0x70, 549] };
/* texto em códigos da fonte: [{s: fonte Symbol? (null = caixa de marcar), b: códigos, w: largura em milésimos do corpo, esp: nº de espaços}] */
function codificar(t, fonte) {
  const res = [], poe = (s, b, w) => {
    let u = res[res.length - 1];
    if (!u || u.s !== s) res.push(u = { s, b: "", w: 0, esp: 0 });
    u.b += String.fromCharCode(b); u.w += w; if (b === 32) u.esp++;
  };
  for (const ch of String(t).normalize("NFC")) {
    if (ch === "☑" || ch === "☐") { res.push({ s: null, marcada: ch === "☑", b: "", w: 2400, esp: 0 }); continue; }   // desenhada em desenharPagina
    if (SIMBOLOS[ch]) { poe(true, ...SIMBOLOS[ch]); continue; }
    let c = ch.codePointAt(0);
    if (/\s/.test(ch)) c = 32;
    if (c > 255 || (c > 126 && c < 160)) c = CP[ch] || (c => c > 32 && c < 127 ? c : 0)(ch.normalize("NFD").charCodeAt(0));
    if (c >= 32) poe(false, c, AFM[fonte][c - 32]);   // o que a fonte não tem (emoji) não sai
  }
  return res;
}
const LARGURAS = new Map();
function medir(t, fonte) {
  const k = fonte + t; let w = LARGURAS.get(k);
  if (w == null) { if (LARGURAS.size > 20000) LARGURAS.clear(); LARGURAS.set(k, w = soma(codificar(t, fonte).map(x => x.w))); }
  return w;
}
/* trechos [{t, n: negrito}] em linhas de até `larg` pt -> [{tr: trechos da linha, w: largura, esp: nº de espaços, fim: fim do parágrafo}] */
function quebrar(trechos, larg, tam, fam) {
  const F = n => fam + (n ? "B" : "R"), k = tam / 1000, ESP = medir(" ", F(false)) * k;
  const pars = [[]]; let pal = null;
  const fecha = () => { if (pal) { pars[pars.length - 1].push(pal); pal = null; } };
  for (const tr of trechos) for (const p of String(tr.t ?? "").split(/(\n|[^\S\n]+)/)) {
    if (!p) continue;
    if (p === "\n") { fecha(); pars.push([]); } else if (/^\s+$/.test(p)) fecha(); else (pal ||= []).push({ t: p, n: !!tr.n });
  }
  fecha();
  const linhas = [];
  for (const par of pars) {
    let lin = [], w = 0;
    const emite = fim => {
      const tr = [];
      lin.forEach((p, i) => p.forEach((x, j) => {
        const t = (i && !j ? " " : "") + x.t, u = tr[tr.length - 1];
        if (u && u.n === x.n) u.t += t; else if (u && t[0] === " ") { u.t += " "; tr.push({ t: x.t, n: x.n }); } else tr.push({ t, n: x.n });
      }));
      linhas.push({ tr, w, esp: Math.max(0, lin.length - 1), fim }); lin = []; w = 0;
    };
    for (let p of par) {
      let wp = soma(p.map(x => medir(x.t, F(x.n)))) * k;
      while (wp > larg && p.length === 1 && p[0].t.length > 1) {   // palavra maior que a célula: parte por letra
        if (lin.length) emite(false);
        let n = 1; while (n < p[0].t.length && medir(p[0].t.slice(0, n + 1), F(p[0].n)) * k <= larg) n++;
        lin = [[{ t: p[0].t.slice(0, n), n: p[0].n }]]; w = medir(p[0].t.slice(0, n), F(p[0].n)) * k; emite(false);
        p = [{ t: p[0].t.slice(n), n: p[0].n }]; if (!p[0].t) break;
        wp = medir(p[0].t, F(p[0].n)) * k;
      }
      if (!p[0].t) continue;
      if (lin.length && w + ESP + wp > larg) emite(false);
      w += (lin.length ? ESP : 0) + wp; lin.push(p);
    }
    emite(true);
  }
  return linhas;
}

/* ---------- folhas ----------
 * folha: {nome, paisagem, fam: "T" (Times) | "H" (Helvetica), col: [px], c0, l0 (1ª coluna e 1ª linha na planilha), margens: {e, d, s, i} em pt,
 *         linhas: [{h (pt), cel: [célula], quebra (começa página)}], caixas: [[linha, linha]] (contorno grosso), imgs, rodape: {e, d}}
 * célula: {c, n (colunas), v (linhas), t (texto ou trechos), num, data, neg, tam, al: e|c|d|j, va: m|t, rec, qb (quebra), enc (encolhe),
 *          b: "c" (contorno) | "h" (em cima e embaixo) | "e" (sem o lado direito) | "d" (sem o esquerdo) | "s" (só em cima) | "i" (só embaixo) | "",
 *          fundo, fam (outra fonte que não a da folha)} */
const PT = 0.75, A4 = [595.28, 841.89], PAD = 2.6, RECUO = 9;
function novaFolha(p) {
  const f = { c0: 2, l0: 1, paisagem: false, fam: "T", linhas: [], caixas: [], imgs: [], rodape: null, margens: { e: 34.02, d: 34.02, s: 42.52, i: 42.52 }, ...p };
  [f.lp, f.ap] = f.paisagem ? [A4[1], A4[0]] : A4;
  f.larg = soma(f.col) * PT;
  f.esc = Math.min(1, Math.floor((f.lp - f.margens.e - f.margens.d) / f.larg * 100) / 100);
  f.util = (f.ap - f.margens.s - f.margens.i) / f.esc;   // altura útil da página, em pt da planilha
  return f;
}
const largCel = (f, x) => soma(f.col.slice(x.c, x.c + (x.n || 1))) * PT;
const textoCel = x => x.num != null ? virgula(x.num) : x.data ? dataBR(x.data) : x.t;
function dispor(f, x) {
  if (x._d) return x._d;
  const fam = x.fam || f.fam, larg = largCel(f, x) - 2 * PAD - (x.rec ? RECUO : 0), t = textoCel(x);
  const tr = Array.isArray(t) ? t : [{ t: t ?? "", n: x.neg }];
  let tam = x.tam || 12, linhas = quebrar(tr, x.qb ? larg : Infinity, tam, fam);
  if (x.enc && !x.qb && linhas[0].w > larg) { tam *= larg / linhas[0].w; linhas = quebrar(tr, Infinity, tam, fam); }
  return x._d = { linhas, tam, larg, alt: tam * (fam === "T" ? 1.27 : 1.3) };
}
const linhasDe = (f, x) => temTexto(textoCel(x)) || Array.isArray(x.t) ? dispor(f, x).linhas.length : 0;
const poeLinha = (f, h, cel, extra) => { f.linhas.push({ h, cel, ...extra }); return f.linhas.length - 1; };
function poeFigura(f, midias, id, l, x, y, w, h, nome) {   // centralizada na caixa (px da planilha, a partir da linha l), sem deformar
  const m = midias[id]; if (!m) return;
  const e = Math.min(w / m.w, h / m.h);
  f.imgs.push({ id, l, nome, w: m.w * e, h: m.h * e, x: x + (w - m.w * e) / 2, y: y + (h - m.h * e) / 2 });
}

/* espessura de cada lado de cada casa da grade: 0 nada, 1 fina, 2 grossa -> [linha][coluna] = [cima, direita, baixo, esquerda] */
function bordas(f) {
  const nl = f.linhas.length, nc = f.col.length, g = f.linhas.map(() => f.col.map(() => [0, 0, 0, 0]));
  const um = (l, c, k, v) => { if (l >= 0 && l < nl && c >= 0 && c < nc && v > g[l][c][k]) g[l][c][k] = v; };
  const lado = (l, c, k, v) => {
    um(l, c, k, v);
    if (k === 0 && !f.linhas[l].quebra) um(l - 1, c, 2, v);
    if (k === 2 && f.linhas[l + 1] && !f.linhas[l + 1].quebra) um(l + 1, c, 0, v);
    if (k === 1) um(l, c + 1, 3, v);
    if (k === 3) um(l, c - 1, 1, v);
  };
  f.linhas.forEach((lin, l) => lin.cel.forEach(x => {
    const b = x.b ?? "c", l1 = l + (x.v || 1) - 1, c1 = x.c + (x.n || 1) - 1;
    if (!b) return;
    for (let c = x.c; c <= c1; c++) { if (b !== "i") lado(l, c, 0, 1); if (b !== "s") lado(l1, c, 2, 1); }
    for (let m = l; m <= l1; m++) { if (b === "c" || b === "e") lado(m, x.c, 3, 1); if (b === "c" || b === "d") lado(m, c1, 1, 1); }
  }));
  for (const [a, b] of f.caixas) for (let l = a; l <= b; l++) {
    lado(l, 0, 3, 2); lado(l, nc - 1, 1, 2);
    for (let c = 0; c < nc; c++) { if (l === a || f.linhas[l].quebra) lado(l, c, 0, 2); if (l === b || f.linhas[l + 1].quebra) lado(l, c, 2, 2); }
  }
  return g;
}

/* ---------- PDF ---------- */
const FONTES_PDF = { TR: "F1", TB: "F2", HR: "F3", HB: "F4" };
const n2 = v => String(Math.round(v * 100) / 100);
const escPdf = b => b.replace(/[\\()]/g, "\\$&");
const bytes = s => Uint8Array.from(s, c => c.charCodeAt(0));
const utf16 = s => "<FEFF" + [...Array(s.length).keys()].map(i => s.charCodeAt(i).toString(16).padStart(4, "0")).join("").toUpperCase() + ">";
async function comprimir(u8, formato) {
  if (typeof CompressionStream === "undefined") return null;
  try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream(formato))).arrayBuffer()); } catch { return null; }
}
function desenharPagina(f, g, de, ate, pag, total, idImg) {
  const c = [], H = f.ap, e = f.esc, x0 = (f.lp - f.larg * e) / 2, xs = [x0];
  for (const w of f.col) xs.push(xs[xs.length - 1] + w * PT * e);
  const ys = [f.margens.s];
  for (let l = de; l < ate; l++) ys.push(ys[ys.length - 1] + f.linhas[l].h * e);
  const Y = l => ys[l - de];
  const escreve = (tr, x, y, tam, fam, tw) => {
    for (const t of tr) {
      const fonte = fam + (t.n ? "B" : "R");
      for (const s of codificar(t.t, fonte)) {
        if (s.s === null) {   // caixa de marcar: o quadrado e, se marcada, o traço
          const l = tam * 0.74, bx = x + tam * 1.55, by = H - y - tam * 0.04;
          c.push(`0.5 w 0 J ${n2(bx)} ${n2(by)} ${n2(l)} ${n2(l)} re S`);
          if (s.marcada) c.push(`${n2(tam * 0.13)} w 1 J ${n2(bx + l * 0.2)} ${n2(by + l * 0.52)} m ${n2(bx + l * 0.42)} ${n2(by + l * 0.25)} l ${n2(bx + l * 0.82)} ${n2(by + l * 0.8)} l S`);
        } else c.push(`BT /${s.s ? "F5" : FONTES_PDF[fonte]} ${n2(tam)} Tf ${s.s && t.n ? `2 Tr ${n2(tam * 0.03)} w` : "0 Tr"} ${tw ? n2(tw) : 0} Tw ${n2(x)} ${n2(H - y)} Td (${escPdf(s.b)}) Tj ET`);
        x += s.w * tam / 1000 + s.esp * tw;
      }
    }
  };
  // fundos, imagens, linhas da grade e textos, nesta ordem
  for (let l = de; l < ate; l++) for (const x of f.linhas[l].cel) if (x.fundo)
    c.push(`${x.fundo} g ${n2(xs[x.c])} ${n2(H - Y(l + (x.v || 1)))} ${n2(xs[x.c + (x.n || 1)] - xs[x.c])} ${n2(Y(l + (x.v || 1)) - Y(l))} re f 0 g`);
  for (const i of f.imgs) if (i.l >= de && i.l < ate)
    c.push(`q ${n2(i.w * PT * e)} 0 0 ${n2(i.h * PT * e)} ${n2(x0 + i.x * PT * e)} ${n2(H - Y(i.l) - (i.y + i.h) * PT * e)} cm /${idImg(i.id)} Do Q`);
  const seg = [[], [], []], nc = f.col.length;
  for (let l = de; l <= ate; l++) for (let k = 0, a = 0; k <= nc; k = a) {   // horizontais, juntando os trechos seguidos
    const v = k < nc ? (l < ate ? g[l][k][0] : g[l - 1][k][2]) : 0; a = k + 1;
    if (!v) continue;
    while (a < nc && (l < ate ? g[l][a][0] : g[l - 1][a][2]) === v) a++;
    seg[v].push([xs[k], Y(l), xs[a], Y(l)]);
  }
  for (let k = 0; k <= nc; k++) for (let l = de, a = 0; l < ate; l = a) {   // verticais
    const v = k < nc ? g[l][k][3] : g[l][k - 1][1]; a = l + 1;
    if (!v) continue;
    while (a < ate && (k < nc ? g[a][k][3] : g[a][k - 1][1]) === v) a++;
    seg[v].push([xs[k], Y(l), xs[k], Y(a)]);
  }
  for (const v of [1, 2]) if (seg[v].length)
    c.push(`${v === 1 ? 0.72 : 1.7} w 2 J`, ...seg[v].map(([a, b, d, h]) => `${n2(a)} ${n2(H - b)} m ${n2(d)} ${n2(H - h)} l S`));
  for (let l = de; l < ate; l++) for (const x of f.linhas[l].cel) {
    if (!linhasDe(f, x)) continue;
    const d = dispor(f, x), tam = d.tam * e, alt = d.alt * e, xa = xs[x.c], xb = xs[x.c + (x.n || 1)], y1 = Y(l), y2 = Y(l + (x.v || 1));
    const topo = x.va === "t" ? y1 + 1.4 * e : (y1 + y2 - alt * d.linhas.length) / 2, base = (alt - tam * 1.107) / 2 + tam * 0.891;
    d.linhas.forEach((li, i) => {
      const w = li.w * e, esq = xa + (PAD + (x.rec ? RECUO : 0)) * e;
      const tw = x.al === "j" && !li.fim && li.esp ? Math.max(0, d.larg * e - w) / li.esp : 0;
      escreve(li.tr, x.al === "c" ? (xa + xb - w) / 2 : x.al === "d" ? xb - PAD * e - w : esq, topo + i * alt + base, tam, x.fam || f.fam, tw);
    });
  }
  if (f.rodape) {
    const y = H - 19.8, dir = `${f.rodape.d}     Página ${pag} de ${total}`;
    escreve([{ t: f.rodape.e }], f.margens.e + 1, y, 7, "T", 0);
    escreve([{ t: dir }], f.lp - f.margens.d - 1 - medir(dir, "TR") * 0.007, y, 7, "T", 0);
  }
  return c.join("\n");
}
async function paraPdf(folhas, midias, meta) {
  const objs = [], novo = (...p) => objs.push(p), dic = s => [bytes(s)];   // cada objeto: partes (bytes ou Blob)
  const pags = [];
  for (const f of folhas) {
    const g = bordas(f);
    for (let l = 1, de = 0; l <= f.linhas.length; l++) if (l === f.linhas.length || f.linhas[l].quebra) { pags.push({ f, g, de, ate: l }); de = l; }
  }
  novo(...dic("<< /Type /Catalog /Pages 2 0 R /Lang (pt-BR) >>"));
  novo();   // 2: páginas (preenchido no fim)
  for (const b of ["Times-Roman", "Times-Bold", "Helvetica", "Helvetica-Bold", "Symbol"])
    novo(...dic(`<< /Type /Font /Subtype /Type1 /BaseFont /${b}${b === "Symbol" ? "" : " /Encoding /WinAnsiEncoding"} >>`));
  const d = new Date(), quando = `D:${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  novo(...dic(`<< /Title ${utf16(meta.titulo)} /Subject ${utf16(meta.assunto || "")} /Creator ${utf16(meta.programa)} /Producer ${utf16(meta.programa)} /CreationDate (${quando}) >>`));
  const nImg = {};
  for (const f of folhas) for (const i of f.imgs) if (!nImg[i.id]) {
    const m = midias[i.id];
    nImg[i.id] = novo(bytes(`<< /Type /XObject /Subtype /Image /Width ${m.w} /Height ${m.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${m.blob.size} >>\nstream\n`),
      m.blob, bytes("\nendstream"));
  }
  const filhos = [];
  for (const [k, p] of pags.entries()) {
    const usadas = new Set(), txt = bytes(desenharPagina(p.f, p.g, p.de, p.ate, k + 1, pags.length, id => { usadas.add(id); return `I${nImg[id]}`; }));
    const z = await comprimir(txt, "deflate"), cont = z || txt;
    const nc = novo(bytes(`<< /Length ${cont.length}${z ? " /Filter /FlateDecode" : ""} >>\nstream\n`), cont, bytes("\nendstream"));
    filhos.push(novo(...dic(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.f.lp} ${p.f.ap}] /Contents ${nc} 0 R /Resources << /ProcSet [/PDF /Text /ImageC] /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /F5 7 0 R >>`
      + `${usadas.size ? ` /XObject << ${[...usadas].map(id => `/I${nImg[id]} ${nImg[id]} 0 R`).join(" ")} >>` : ""} >> >>`)));
  }
  objs[1] = dic(`<< /Type /Pages /Count ${filhos.length} /Kids [${filhos.map(n => `${n} 0 R`).join(" ")}] >>`);
  const partes = [bytes("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")], pos = []; let n = partes[0].length;
  const poe = p => { partes.push(p); n += p.size ?? p.length; };
  objs.forEach((o, i) => { pos.push(n); poe(bytes(`${i + 1} 0 obj\n`)); o.forEach(poe); poe(bytes("\nendobj\n")); });
  const xref = n;
  poe(bytes(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${pos.map(p => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}`
    + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return { blob: new Blob(partes, { type: "application/pdf" }), paginas: pags.length };
}

/* ---------- planilha (.xlsx) ---------- */
const xml = s => String(s ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const letra = n => { let s = ""; while (n > 0) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
const XMLH = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = "http://schemas.openxmlformats.org", REL = `${NS}/officeDocument/2006/relationships`, PKG = `${NS}/package/2006`;
const FAMILIA = { T: ["Times New Roman", 1], H: ["Arial", 2] };
async function paraXlsx(folhas, midias, meta) {
  const listas = { fontes: [], fundos: ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'],
    bordas: ["<border><left/><right/><top/><bottom/><diagonal/></border>"], xfs: [], textos: [] };
  const mapas = {}, idx = (lista, s) => { const m = mapas[lista] ||= new Map(listas[lista].map((x, i) => [x, i])); if (!m.has(s)) { m.set(s, listas[lista].length); listas[lista].push(s); } return m.get(s); };
  const fonte = (fam, tam, neg) => idx("fontes", `<font>${neg ? "<b/>" : ""}<sz val="${tam}"/><color rgb="FF000000"/><name val="${FAMILIA[fam][0]}"/><family val="${FAMILIA[fam][1]}"/></font>`);
  fonte("T", 12, false);   // fonte padrão da pasta: 1 caractere = 8 px na tela e na impressão, e as colunas saem do tamanho certo
  const EST = ["", "thin", "medium"], lado = (nome, v) => v ? `<${nome} style="${EST[v]}"><color auto="1"/></${nome}>` : `<${nome}/>`;
  const estilo = (f, x, b) => {
    const al = { e: "left", c: "center", d: "right", j: "justify" }[x.al || "e"];
    const fi = fonte(x.fam || f.fam, x.tam || 12, !!x.neg), fu = x.fundo ? idx("fundos", `<fill><patternFill patternType="solid"><fgColor rgb="FF${Math.round(x.fundo * 255).toString(16).padStart(2, "0").repeat(3).toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const bo = idx("bordas", `<border>${lado("left", b[3])}${lado("right", b[1])}${lado("top", b[0])}${lado("bottom", b[2])}<diagonal/></border>`);
    return idx("xfs", `<xf numFmtId="${x.data ? 164 : 0}" fontId="${fi}" fillId="${fu}" borderId="${bo}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${al}" vertical="${x.va === "t" ? "top" : "center"}"${x.qb ? ' wrapText="1"' : ""}${x.rec ? ' indent="1"' : ""}${x.enc && !x.qb ? ' shrinkToFit="1"' : ""}/></xf>`);
  };
  idx("xfs", '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
  let nTextos = 0;
  const texto = (f, x) => {
    nTextos++;
    const sp = t => `<t xml:space="preserve">${xml(t)}</t>`;
    if (!Array.isArray(x.t)) return idx("textos", `<si>${sp(x.t)}</si>`);
    const [nome, fa] = FAMILIA[x.fam || f.fam];
    return idx("textos", `<si>${x.t.filter(t => t.t !== "").map(t => `<r><rPr>${t.n ? "<b/>" : ""}<sz val="${x.tam || 12}"/><color rgb="FF000000"/><rFont val="${nome}"/><family val="${fa}"/></rPr>${sp(t.t)}</r>`).join("")}</si>`);
  };
  const arq = [], poe = (nome, s, tipo) => arq.push({ nome, blob: s instanceof Blob ? s : new Blob([XMLH + s]), tipo });
  const nomesMidia = new Map();
  folhas.forEach((f, k) => {
    const g = bordas(f), nc = f.col.length, linhas = [], mesclas = [], usadas = f.linhas.map(() => new Set());
    const ref = (l, c) => `${letra(f.c0 + c)}${f.l0 + l}`;
    const casas = f.linhas.map(() => []);
    f.linhas.forEach((lin, l) => lin.cel.forEach(x => {
      const n = x.n || 1, v = x.v || 1;
      if (n > 1 || v > 1) mesclas.push(`${ref(l, x.c)}:${ref(l + v - 1, x.c + n - 1)}`);
      for (let m = 0; m < v; m++) for (let c = 0; c < n; c++) {
        usadas[l + m].add(x.c + c);
        const s = estilo(f, x, g[l + m][x.c + c]), r = ref(l + m, x.c + c), t = !m && !c;
        let cel = `<c r="${r}" s="${s}"/>`;
        if (t && x.num != null) cel = `<c r="${r}" s="${s}"><v>${x.num}</v></c>`;
        else if (t && x.data) cel = `<c r="${r}" s="${s}"><v>${Math.round(Date.parse(`${x.data.slice(0, 10)}T00:00:00Z`) / 864e5) + 25569}</v></c>`;
        else if (t && (Array.isArray(x.t) ? x.t.length : temTexto(x.t))) cel = `<c r="${r}" s="${s}" t="s"><v>${texto(f, x)}</v></c>`;
        casas[l + m].push([x.c + c, cel]);
      }
    }));
    f.linhas.forEach((lin, l) => {
      for (let c = 0; c < nc; c++) if (!usadas[l].has(c) && g[l][c].some(Boolean)) casas[l].push([c, `<c r="${ref(l, c)}" s="${estilo(f, {}, g[l][c])}"/>`]);
      casas[l].sort((a, b) => a[0] - b[0]);
      linhas.push(`<row r="${f.l0 + l}" ht="${n2(lin.h)}" customHeight="1">${casas[l].map(x => x[1]).join("")}</row>`);
    });
    const quebras = f.linhas.flatMap((lin, l) => l && lin.quebra ? [`<brk id="${f.l0 + l - 1}" max="16383" man="1"/>`] : []);
    const pol = v => (v / 72).toFixed(4), M = f.margens;
    const ro = f.rodape && `&L&"Times New Roman,Regular"&7${f.rodape.e.replace(/&/g, "&&")}&R&"Times New Roman,Regular"&7${f.rodape.d.replace(/&/g, "&&")}     Página &P de &N`;
    poe(`xl/worksheets/sheet${k + 1}.xml`, `<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`
      + `<dimension ref="${ref(0, 0)}:${ref(f.linhas.length - 1, nc - 1)}"/><sheetViews><sheetView showGridLines="0"${k ? "" : ' tabSelected="1"'} workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15.75"/>`
      + `<cols>${f.c0 > 1 ? `<col min="1" max="${f.c0 - 1}" width="3" customWidth="1"/>` : ""}${f.col.map((w, i) => `<col min="${f.c0 + i}" max="${f.c0 + i}" width="${w / 8}" customWidth="1"/>`).join("")}</cols>`
      + `<sheetData>${linhas.join("")}</sheetData>${mesclas.length ? `<mergeCells count="${mesclas.length}">${mesclas.map(m => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}`
      + `<printOptions horizontalCentered="1"/><pageMargins left="${pol(M.e)}" right="${pol(M.d)}" top="${pol(M.s)}" bottom="${pol(M.i)}" header="0.2362" footer="0.2362"/>`
      + `<pageSetup paperSize="9" orientation="${f.paisagem ? "landscape" : "portrait"}" fitToHeight="0"/>${ro ? `<headerFooter scaleWithDoc="0"><oddFooter>${xml(ro)}</oddFooter></headerFooter>` : ""}`
      + `${quebras.length ? `<rowBreaks count="${quebras.length}" manualBreakCount="${quebras.length}">${quebras.join("")}</rowBreaks>` : ""}${f.imgs.length ? '<drawing r:id="rId1"/>' : ""}</worksheet>`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml");
    if (!f.imgs.length) return;
    // imagens presas às células (âncora de duas células): acompanham o tamanho real delas na tela e na impressão
    const rels = new Map(), casa = (x, y, l) => {
      let c = 0, r = l; while (c < nc - 1 && x >= f.col[c]) x -= f.col[c++];
      while (r < f.linhas.length - 1 && y >= f.linhas[r].h / PT) y -= f.linhas[r++].h / PT;
      return `<xdr:col>${f.c0 - 1 + c}</xdr:col><xdr:colOff>${Math.round(x * 9525)}</xdr:colOff><xdr:row>${f.l0 - 1 + r}</xdr:row><xdr:rowOff>${Math.round(y * 9525)}</xdr:rowOff>`;
    };
    const figs = f.imgs.map((i, j) => {
      if (!nomesMidia.has(i.id)) {
        const m = midias[i.id], nome = `image${nomesMidia.size + 1}.${m.ext}`;
        nomesMidia.set(i.id, nome); poe(`xl/media/${nome}`, m.planilha || m.blob);
      }
      if (!rels.has(i.id)) rels.set(i.id, `rId${rels.size + 1}`);
      return `<xdr:twoCellAnchor editAs="twoCell"><xdr:from>${casa(i.x, i.y, i.l)}</xdr:from><xdr:to>${casa(i.x + i.w, i.y + i.h, i.l)}</xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${j + 2}" name="${xml(i.nome || `Imagem ${j + 1}`)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
        + `<xdr:blipFill><a:blip r:embed="${rels.get(i.id)}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(i.w * 9525)}" cy="${Math.round(i.h * 9525)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
    });
    poe(`xl/drawings/drawing${k + 1}.xml`, `<xdr:wsDr xmlns:xdr="${NS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${REL}">${figs.join("")}</xdr:wsDr>`, "application/vnd.openxmlformats-officedocument.drawing+xml");
    poe(`xl/drawings/_rels/drawing${k + 1}.xml.rels`, `<Relationships xmlns="${PKG}/relationships">${[...rels].map(([id, r]) => `<Relationship Id="${r}" Type="${REL}/image" Target="../media/${nomesMidia.get(id)}"/>`).join("")}</Relationships>`);
    poe(`xl/worksheets/_rels/sheet${k + 1}.xml.rels`, `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing${k + 1}.xml"/></Relationships>`);
  });
  const area = f => `'${f.nome}'!$${letra(f.c0)}$${f.l0}:$${letra(f.c0 + f.col.length - 1)}$${f.l0 + f.linhas.length - 1}`;
  poe("xl/workbook.xml", `<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>`
    + `<sheets>${folhas.map((f, k) => `<sheet name="${xml(f.nome)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join("")}</sheets>`
    + `<definedNames>${folhas.map((f, k) => `<definedName name="_xlnm.Print_Area" localSheetId="${k}">${xml(area(f))}</definedName>`).join("")}</definedNames></workbook>`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml");
  const n = folhas.length, L = listas;
  poe("xl/_rels/workbook.xml.rels", `<Relationships xmlns="${PKG}/relationships">${folhas.map((f, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join("")}`
    + `<Relationship Id="rId${n + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  poe("xl/styles.xml", `<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="${L.fontes.length}">${L.fontes.join("")}</fonts><fills count="${L.fundos.length}">${L.fundos.join("")}</fills>`
    + `<borders count="${L.bordas.length}">${L.bordas.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${L.xfs.length}">${L.xfs.join("")}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>', "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml");
  poe("xl/sharedStrings.xml", `<sst xmlns="${NS}/spreadsheetml/2006/main" count="${nTextos}" uniqueCount="${L.textos.length}">${L.textos.join("")}</sst>`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml");
  const agora = new Date().toISOString().slice(0, 19) + "Z";
  poe("docProps/core.xml", `<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(meta.titulo)}</dc:title><dc:subject>${xml(meta.assunto || "")}</dc:subject><dc:creator>${xml(meta.programa)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${agora}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${agora}</dcterms:modified></cp:coreProperties>`, "application/vnd.openxmlformats-package.core-properties+xml");
  poe("_rels/.rels", `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  const tipos = `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>`
    + `${arq.filter(a => a.tipo).map(a => `<Override PartName="/${a.nome}" ContentType="${a.tipo}"/>`).join("")}</Types>`;
  arq.unshift({ nome: "[Content_Types].xml", blob: new Blob([XMLH + tipos]) });
  const zip = await montarZip(arq);   // do app.js (sem compressão: as fotos já são JPEG)
  return new Blob([zip], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/* ---------- ficha DNIT 010/2024 – PRO, Anexo B ---------- */
const VAO = 15.75;   // linha em branco entre dois tramos
const FOLGA = 0.95;  // parte da página que se ocupa: o Excel de cada computador varia um pouco a escala da impressão
const altLinha = n => 15.6 * n + 14;
/* Monta uma tabela por tramo, com as quebras de página do excel_ficha.ps1: o tramo que não cabe no resto da página começa
 * na seguinte (se couber inteiro nela, ou se a página já passou da metade); o que não cabe em página nenhuma quebra entre dois
 * elementos, repetindo "N° do Tramo: N (continuação)" e o cabeçalho; cada tramo tem a própria caixa de contorno grosso.
 * blocos: [{tramo, grupos: [[linha, …], …]}]; grupo = linhas de um elemento, que nunca se separam.
 * estilo: do título e do cabeçalho; faixa(número): células da linha do tramo, quando não é a do Anexo B. */
function tabelaTramos(f, blocos, { titulo, hTitulo = 15, cab, hCab = 15, estilo = {}, faixa = null }) {
  const alt = ls => soma(ls.map(l => l.h)), capFim = f.util - 10 / f.esc, cap = FOLGA * capFim;
  const hTopo = 15 + hCab, H = blocos.map(b => hTopo + soma(b.grupos.map(alt)));
  const adiante = i => soma(H.slice(i + 1)) + VAO * (H.length - 1 - i);   // tudo o que vem depois do bloco i
  let usado = alt(f.linhas);
  const topo = (t, cont, quebra) => {
    const num = cont ? { t: `${t} (continuação)` } : { num: t };
    const l = poeLinha(f, 15, faixa ? faixa(num) : [{ c: 0, t: "N° do Tramo:", b: "h" }, { c: 1, n: f.col.length - 1, ...num, neg: true, b: "h" }], { quebra });
    poeLinha(f, hCab, cab.map((t, c) => ({ c, t, al: "c", qb: true, ...estilo })));
    usado += hTopo;
    return l;
  };
  blocos.forEach((b, i) => {
    const ht = i ? 0 : hTitulo, vao = i ? VAO : 0;
    const cabe = usado + vao + ht + H[i] <= cap || usado + vao + ht + H[i] + adiante(i) <= capFim;
    const nova = usado > 0 && !cabe && (ht + H[i] <= cap || usado > 0.5 * cap);
    if (nova) usado = 0; else if (i) { poeLinha(f, VAO, []); usado += VAO; }
    let ini = null;
    if (!i) { ini = poeLinha(f, hTitulo, [{ c: 0, n: f.col.length, t: titulo, neg: true, b: "h", ...estilo }], { quebra: nova }); usado += hTitulo; }
    const l0 = topo(b.tramo, false, nova && i > 0);
    ini ??= l0;
    let falta = soma(b.grupos.map(alt)), naPagina = 0;
    for (const gr of b.grupos) {
      const h = alt(gr);
      if (naPagina && usado + h > cap && usado + falta + adiante(i) > capFim) { usado = 0; naPagina = 0; topo(b.tramo, true, true); }
      for (const l of gr) poeLinha(f, l.h, l.cel);
      usado += h; falta -= h; naPagina++;
    }
    f.caixas.push([ini, f.linhas.length - 1]);
  });
}
/* grupos de linhas de um elemento: família, região e código mesclados na vertical quando há mais de um dano; o elemento com
 * tantos danos que não caberia numa página é dividido */
function gruposElemento(f, e, linhas, colunas) {
  const fixas = v => [{ c: 0, v, t: e.regiao || "", neg: true, al: "c", enc: true }, { c: 1, v, t: e.familia || e.detalhe || "", neg: true, qb: true },
    { c: 2, v, t: e.elemento, neg: true, al: "c", enc: true }];
  const max = FOLGA * (f.util - 10 / f.esc) - 60, nFam = linhasDe(f, fixas(1)[1]), grupos = [];
  let g = [], h = 0;
  for (const d of linhas) {
    const cel = colunas(d), longa = cel.some(x => !Array.isArray(x.t) && String(x.t ?? "").length > 14), n = Math.max(1, ...cel.map(x => linhasDe(f, x)));
    const hl = Math.min(400, n > 1 || longa ? altLinha(n) : 15);
    if (g.length && h + hl > max) { grupos.push(g); g = []; h = 0; }
    g.push({ h: hl, cel }); h += hl;
  }
  grupos.push(g);
  for (const gr of grupos) {
    const falta = (nFam > 1 ? altLinha(nFam) : 15) - soma(gr.map(l => l.h));
    if (falta > 0) gr.forEach(l => { l.h += falta / gr.length; });
    gr[0].cel = [...fixas(gr.length), ...gr[0].cel];
  }
  return grupos;
}
function folhasAnexoB(v, o) {
  const avs = avaliacoes(v, o), els = o.elementos.map((e, i) => ({ e, a: avs[i], ld: linhasDanos(avs[i]) }));
  const tramos = [...new Set(o.elementos.map(e => e.tramo))].sort((a, b) => a - b);
  const blocos = (f, linhas, colunas) => tramos.map(t => ({ tramo: t, grupos: els.filter(x => x.e.tramo === t).flatMap(x => gruposElemento(f, x.e, linhas(x), d => colunas(d, x))) }));
  const cent = (c, t, extra) => ({ c, t: t ?? "", neg: true, al: "c", ...extra }), esq = (c, t) => ({ c, t: t ?? "", neg: true, rec: true, qb: true });

  // 1. Dados básicos e 2. Nota técnica
  const t6 = novaFolha({ nome: "Table 6", col: [126, 318, 146, 213] });
  poeLinha(t6, 13.8, []);
  poeLinha(t6, 16.2, [{ c: 0, n: 4, t: "Anexo B (normativo) — Ficha de inspeção rotineira expedita de pontes, viadutos ou passarelas", al: "c", b: "" }]);
  poeLinha(t6, 15.6, [{ c: 0, n: 4, t: "1. Dados básicos:", neg: true, b: "h" }]);
  poeLinha(t6, 15, [{ c: 0, t: "Data da inspeção:", b: "h" }, { c: 1, n: 3, data: v.data, neg: true, b: "h" }]);
  poeLinha(t6, 15, [{ c: 0, n: 4, t: "Observação:", b: "s" }]);
  const obs = { c: 0, n: 4, t: v.observacao_anexo_b || "", neg: true, al: "j", va: "t", qb: true, b: "i" };
  poeLinha(t6, Math.min(400, Math.max(90, 15.24 * linhasDe(t6, obs) + 16)), [obs]);
  t6.caixas.push([2, 5]);
  tabelaTramos(t6, blocos(t6, () => [0], (d, x) => [cent(3, x.a?.nota ? NOTAS[x.a.nota] : "")]),
    { titulo: "2. Nota técnica", cab: ["Região", "Família de Elementos", "Elemento Individual", "Nota Técnica"] });

  // 3. Danos aos elementos
  const p2_ = novaFolha({ nome: "Planilha2", l0: 2, paisagem: true, col: [112, 312, 88, 150, 54, 164, 67, 67, 67, 104, 104] });
  tabelaTramos(p2_, blocos(p2_, x => x.ld, (d, x) => [esq(3, d?.dano), { ...cent(4), num: d?.quant ?? null }, esq(5, d?.localizacao), cent(6, d?.x), cent(7, d?.y), cent(8, d?.z),
    cent(9, d?.extensao, { qb: true }), cent(10, d ? ECS[d.ec] : avaliado(x.a) ? ECS[4] : "")]),
    { titulo: "3. Danos aos Elementos", hTitulo: 24, hCab: 31, cab: ["Região", "Família de Elementos", "Elemento Individual", "Dano", "Quant.", "Localização", "Coord. X", "Coord. Y", "Coord. Z", "Extensão Relativa", "Estado de Condição"] });

  // 4. Insuficiências estruturais
  const t7 = novaFolha({ nome: "Table 7", paisagem: true, col: [115, 314, 146, 332, 325] });
  tabelaTramos(t7, blocos(t7, x => x.ld, d => [esq(3, d?.insuficiencia), esq(4, d?.causa)]),
    { titulo: "4. Insuficiências estruturais", cab: ["Região", "Família de Elementos", "Elemento Individual", "Insuficiência Estrutural", "Causa Provável"] });

  // 5. Laudo especializado
  const p3 = novaFolha({ nome: "Planilha3", l0: 2, paisagem: true, col: [124, 952] });
  poeLinha(p3, 15.6, [{ c: 0, n: 2, t: "5.    Laudo Especializado", neg: true, b: "h" }]);
  poeLinha(p3, 20.8, [{ c: 0, t: "Data do Laudo:", b: "h" }, { c: 1, data: v.data, neg: true, b: "h" }]);
  poeLinha(p3, 15, [{ c: 0, n: 2, t: "Laudo:", b: "h" }]);
  // o laudo ocupa a página (duas linhas mescladas, porque o Excel não passa de 409 pt por linha); o comprido sai com letra menor
  const alto = p3.util - 51.4 - 22, laudo = { c: 0, n: 2, v: 2, t: trechosLaudo(v, o).trechos, al: "j", va: "t", qb: true, b: "h", tam: 12 };
  while (laudo.tam > 7 && dispor(p3, laudo).alt * laudo._d.linhas.length > alto - 6) { laudo.tam -= 0.5; laudo._d = null; }
  poeLinha(p3, alto / 2, [laudo]); poeLinha(p3, alto / 2, []);
  p3.caixas.push([0, 4]);
  return [t6, p2_, t7, p3];
}

/* ---------- ficha DNIT 010/2024 – PRO, Anexo A (só na inspeção cadastral) ----------
 * Os dados são os do cadastro da OAE. Ficam em branco, para o computador completar: os desenhos (esquema longitudinal e
 * seção transversal), que estão só na ficha-base, e os aspectos, as deficiências e as observações, que são redigidos lá. */
const FUNDO = "0.961", FUNDO2 = "0.851", PRO = "NORMA DNIT 010/2024 — PRO";
const NOTA_1 = "NOTA 1: os códigos, os tipos de estruturas, sistemas construtivos, elementos, danos, aspectos especiais, deficiências funcionais, insuficiências estruturais e causas prováveis constam na documentação do Sistema de Gerenciamento de Estruturas - SGE/DNIT.";
const numero = t => t !== "" && !isNaN(t) ? Number(t) : t;
const ehCadastral = v => /^cadastr/i.test(v.tipo_inspecao || "");
const marcar = (rotulo, opcoes, q) => [rotulo, ...opcoes.map(t => `${t.toLowerCase() === String(q ?? "").trim().toLowerCase() ? "☑" : "☐"} ${t}`)].filter(Boolean).join("     ");
/* rótulo do modelo lido como se fosse a descrição da rota (fichas antigas): campo em branco */
const rotaDescrita = t => /^(\d+\.?\s*)?(rotas? alternativas?|descrição da rota alternativa:?|(projeto de )?substituição)?\s*$/i.test(String(t ?? "")) ? "" : t;
function folhasAnexoA(v, o, doc, midias) {
  const A = o.anexo_a || {}, H = { fam: "H", tam: 9 }, S = { fam: "H", tam: 9.5 };
  const valor = q => ehNum(q) ? { num: q } : { t: q ?? "" };
  const rot = (c, n, t, x) => ({ c, n, t, ...H, enc: true, b: "e", ...x });   // o valor vem na célula seguinte
  const val = (c, n, q, x) => ({ c, n, ...valor(q), neg: true, tam: 10, al: "c", enc: true, b: "d", ...x });
  const faixa = (c, n, t, x) => ({ c, n, t, ...H, fundo: FUNDO, ...x });
  const folha = (nome, col, x) => novaFolha({ nome, l0: 2, paisagem: true, col, ...x });
  const titulo = (n, t) => ({ c: 0, n, t: [{ t: `${PRO}\n` }, { t, n: true }], ...H, qb: true });

  // 1. Identificação
  const f1 = folha("Table 1", [120, 66, 130, 104, 42, 36, 125, 84, 137, 118, 155]);
  const um = (...cel) => poeLinha(f1, 20.7, cel);
  poeLinha(f1, 44.25, [{ c: 0, n: 11, t: [{ t: "NORMA DNIT 010/2024 – PRO\n" }, { t: "Anexo A (normativo) – Ficha de inspeção cadastral de pontes, viadutos ou passarelas\n1.    Identificação", n: true }], ...H, qb: true }]);
  um(faixa(0, 9, "DADOS BÁSICOS"), rot(9, 1, "Data da Inspeção:"), { c: 10, data: v.data, neg: true, ...H, al: "c", b: "d" });
  um(rot(0, 1, "Código da Estrutura:"), val(1, 2, o.codigo_sge), rot(3, 1, "Nome:"), val(4, 7, o.nome));
  um(rot(0, 1, "Comprimento (m):"), val(1, 2, o.comprimento_m), rot(3, 1, "Largura (m):"), val(4, 3, o.largura_m), rot(7, 1, "Trem-Tipo:"), val(8, 1, numero(String(o.trem_tipo ?? "").replace(/^classe\s*/i, ""))), rot(9, 1, "Ano de Construção:"), val(10, 1, o.ano_construcao));
  um(faixa(0, 11, "LOCALIZAÇÃO"));
  um(rot(0, 1, "UF:"), val(1, 2, A.uf), rot(3, 2, "Local na via (km):"), val(5, 2, o.km), rot(7, 1, "Cidade Próx.:"), val(8, 3, o.cidade));
  um(rot(0, 1, "Rodovia: BR-"), val(1, 2, String(o.rodovia || "").replace(/^BR-/i, "")), rot(3, 2, "Código SNV:"), val(5, 2, o.snv), rot(7, 1, "Versão SNV:"), val(8, 3, A.versao_snv));
  um(faixa(0, 11, "COORDENADAS GEOGRÁFICAS"));
  um(rot(0, 1, "Latitude:"), val(1, 2, A.latitude), rot(3, 1, "Longitude:"), val(4, 3, A.longitude), rot(7, 1, "Altitude (m):"), val(8, 3, A.altitude_m));
  um(faixa(0, 11, "RESPONSÁVEIS"));
  um({ c: 0, n: 3, v: 2, t: `Superintendência Regional: ${A.superintendencia || doc.superintendencia || ""}`, ...H }, rot(3, 1, "Projetista:"), val(4, 7, A.projetista, { al: "e" }));
  um(rot(3, 1, "Construtor:"), val(4, 7, A.construtor, { al: "e" }));
  um({ c: 0, n: 3, v: 2, t: marcar("Administração DNIT?", ["SIM", "NÃO"], A.administracao_dnit), ...H }, rot(3, 1, "Administrador:"), val(4, 7, A.administrador, { al: "e" }));
  um({ c: 3, n: 8, t: "(Em caso de Não ser administração DNIT)", ...H });
  um(faixa(0, 11, "DOCUMENTOS"));
  um(rot(0, 2, "Local. Projeto:"), val(2, 9, A.local_projeto, { al: "e" }));
  um(rot(0, 2, "Local. Doc. Construção:"), val(2, 9, A.local_doc_construcao, { al: "e" }));
  um(rot(0, 2, "Local. Doc. Diversos:"), val(2, 9, A.local_doc_diversos, { al: "e" }));
  um(faixa(0, 11, "INSPEÇÃO"));
  um(rot(0, 1, "Período (anos):"), val(1, 2, A.periodo_anos), rot(3, 3, "Equipamento Necessário:"), val(6, 5, A.equipamento));
  um(rot(0, 2, "Melhor Época Inicial (em meses):"), val(2, 1, A.epoca_inicial), rot(3, 3, "Melhor Época Final (em meses):"), val(6, 5, A.epoca_final));
  poeLinha(f1, 9, []);
  poeLinha(f1, 27, [{ c: 0, n: 11, t: NOTA_1, ...H, qb: true, b: "" }]);

  // 2. Características funcionais
  const f2 = folha("Table 2", [146, 51, 240, 101, 73, 137, 139, 183, 194]), T = { fam: "T", tam: 10 };
  poeLinha(f2, 22.5, [{ c: 0, n: 9, t: "2.    Características funcionais", neg: true, tam: 10 }]);
  poeLinha(f2, 20.7, [faixa(0, 9, "CARACTERÍSTICAS", S)]);
  poeLinha(f2, 30, [{ c: 0, n: 6, t: marcar("Atendimento ao SNV:", ["Em serviço", "Demolida", "Inconclusa", "Inservível"], A.atendimento_snv), ...S },
    { c: 6, n: 3, t: marcar("Tipo de Região:", ["Plana", "Montanhosa", "Ondulada"], A.tipo_regiao), ...S }]);
  poeLinha(f2, 30, [{ c: 0, n: 3, t: marcar("Tipo de Traçado:", ["Curva", "Tangente"], A.tipo_tracado), ...S }, rot(3, 2, "Rampa Máxima (%):", S), val(5, 2, A.rampa_max_graus),
    rot(7, 1, "Raio da Curva (m):", S), val(8, 1, A.raio_curva_m)]);
  poeLinha(f2, 20.7, [faixa(0, 9, "DIMENSÕES", { ...S, al: "c" })]);
  [["N° de Faixas:", A.n_faixas, "Acostamento Direito (m):", A.acostamento_dir_m, "Calçada Direita (m):", A.calcada_dir_m],
    ["Largura da Faixa (m):", A.largura_faixa_m, "Acostamento Esquerdo (m):", A.acostamento_esq_m, "Calçada Esquerda (m):", A.calcada_esq_m],
    ["Gabarito Horizontal (m):", A.gabarito_horizontal_m, "Largura da Pista Antes da Estrutura (m):", A.pista_antes_m],
    ["Gabarito Vertical (m):", A.gabarito_vertical_m, "Largura da Pista Depois da Estrutura (m):", A.pista_depois_m]].forEach(([a, qa, b, qb, c, qc], i) =>
    poeLinha(f2, 22, [rot(0, 1, a, T), val(1, 1, qa), rot(2, 1, b, T), val(3, 1, qb), ...(c ? [rot(4, 2, c, T), val(6, 1, qc)] : [{ c: 4, n: 3, t: "" }]), ...(i ? [] : [{ c: 7, n: 2, v: 4, t: "" }])]));
  let ini = 0;   // primeira linha da página
  const cabTramos = quebra => {
    const l = poeLinha(f2, 20.7, [faixa(0, 7, `CARACTERIZAÇÃO DOS TRAMOS${quebra ? " (continuação)" : ""}`, S), rot(7, 1, "N° de Tramos:", S), val(8, 1, o.tramos.length)], { quebra });
    if (quebra) ini = l;
    poeLinha(f2, 36, [["Tramo", 0, 2], ["Tipo de Estrutura", 2, 1], ["Sistema Construtivo", 3, 2], ["Extensão (m)", 5, 1], ["Altura Mínima (m)", 6, 1], ["Altura Máxima (m)", 7, 1],
      ["Continuidade\nc/ Próximo Tramo", 8, 1]].map(([t, c, n]) => ({ c, n, t, ...S, al: "c", qb: true })));
  };
  cabTramos(false);
  for (const t of o.tramos) {
    if (soma(f2.linhas.slice(ini).map(l => l.h)) + 20.5 > FOLGA * f2.util) cabTramos(true);
    poeLinha(f2, 20.5, [[t.numero, 0, 2], [t.tipo_estrutura, 2, 1], [t.sistema_construtivo, 3, 2], [o.extensao_estimada ? null : t.extensao_m, 5, 1], [t.altura_min_m, 6, 1], [t.altura_max_m, 7, 1],
      [t.continuidade, 8, 1]].map(([q, c, n]) => ({ c, n, ...valor(q), neg: true, al: "c", enc: true })));
  }
  poeLinha(f2, 9, []);
  poeLinha(f2, 30, [{ c: 0, n: 9, t: NOTA_1, ...S, al: "c", qb: true, b: "" }]);

  // 3. Elementos componentes
  const p1 = novaFolha({ nome: "Planilha1", l0: 2, col: [300, 165, 78, 88, 78, 84, 88] });
  const nome = t => ({ t: t || "", tam: 10, qb: true });
  const linha = e => {
    const cel = [{ c: 0, ...nome(e.familia || e.detalhe) }, { c: 1, ...nome(e.familia ? e.det : ""), neg: true }, { c: 2, t: e.elemento, tam: 10, neg: true, al: "c", enc: true }, ...[3, 4, 5, 6].map(c => ({ c, t: "" }))];
    return [{ h: 12.75 * Math.max(1, ...cel.map(x => linhasDe(p1, x))) + 1, cel }];
  };
  tabelaTramos(p1, [...new Set(o.elementos.map(e => e.tramo))].sort((a, b) => a - b).map(t => ({ tramo: t, grupos: o.elementos.filter(e => e.tramo === t).map(linha) })), {
    titulo: "3. Elementos componentes", hTitulo: 25.5, hCab: 27.6, estilo: { tam: 10 },
    cab: ["Família de\nElementos", "Detalhe", "Elemento\nIndividual", "Comprimento\n(m)", "Largura\n(m)", "Altura (m)", "Espessura\n(cm)"],
    faixa: num => [{ c: 0, n: 5, t: "CARACTERIZAÇÃO DOS ELEMENTOS", tam: 10, fundo: FUNDO2 }, { c: 5, t: "N° do Tramo:", tam: 10, fundo: FUNDO2, enc: true }, { c: 6, ...num, neg: true, tam: 10, fundo: FUNDO2, al: "c", enc: true }] });

  // 4. Aspectos especiais, 5. Deficiências funcionais, 6. Rotas alternativas e 7. Substituição
  const f3 = folha("Table 3", [202, 496, 190, 205]);
  const cabe = h => { let k = f3.linhas.length - 1, s = h; for (; k >= 0; k--) { s += f3.linhas[k].h; if (f3.linhas[k].quebra) break; } return s <= FOLGA * f3.util; };   // h ainda cabe na página da vez
  const itens = x => {
    const ts = (Array.isArray(x) ? x : String(x || "").split("\n")).filter(temTexto);
    for (const t of ts.length ? ts : [""]) {
      const cel = { c: 0, n: 4, t, tam: 10, rec: true, qb: true }, h = t ? Math.min(400, Math.max(24, 12.75 * linhasDe(f3, cel) + 8)) : 40;
      poeLinha(f3, h, [cel], { quebra: !cabe(h) });
    }
  };
  poeLinha(f3, 36, [titulo(4, "4.    Aspectos especiais")]);
  poeLinha(f3, 24, [faixa(0, 4, "CÓDIGOS", S)]); itens(v.aspectos_especiais);
  poeLinha(f3, 24, [{ c: 0, n: 4, t: "5.    Deficiências funcionais", neg: true, ...H }], { quebra: !cabe(90) });
  poeLinha(f3, 24, [faixa(0, 4, "CÓDIGOS", S)]); itens(v.deficiencias_funcionais);
  const obsSub = { c: 0, n: 4, t: `Observações: ${A.substituicao_obs || ""}`, ...S, qb: true }, custo = A.substituicao_custo;
  const resto = [
    [30, [{ c: 0, n: 4, t: "6.    Rotas alternativas", neg: true, ...H }]],
    [24, [faixa(0, 2, "ROTAS ALTERNATIVAS", S), { c: 2, n: 2, t: marcar("", ["Existe", "Não Existe"], A.rota_alternativa), ...S }]],
    [24, [{ c: 0, t: "Descrição da Rota Alternativa:", ...S, enc: true }, { c: 1, t: "" }, rot(2, 1, "Acréscimo de Distância (km):", S), val(3, 1, A.rota_acrescimo_km, { tam: 12 })]],
    [24, [{ c: 0, n: 4, t: String(rotaDescrita(A.rota_descricao) ?? ""), neg: true, al: "c", enc: true }]],
    [24, [{ c: 0, n: 4, t: "7.    Substituição", neg: true, ...H }]],
    [24, [faixa(0, 2, "PROJETO DE SUBSTITUIÇÃO", S), { c: 2, n: 2, t: marcar("", ["Existe Projeto", "Não Existe Projeto"], A.projeto_substituicao), ...S }]],
    [24, [{ c: 0, n: 2, t: `Custo Estimado (R$): ${ehNum(custo) ? custo.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : custo || ""}`, ...S }, { c: 2, n: 2, t: `Processo SEI: ${A.substituicao_sei || ""}`, ...S, enc: true }]],
    [Math.max(24, 12.4 * linhasDe(f3, obsSub) + 8), [obsSub]]];
  const quebra = !cabe(soma(resto.map(r => r[0])));
  resto.forEach(([h, cel], i) => poeLinha(f3, h, cel, { quebra: quebra && !i }));

  // 8. Esquemas / croquis
  const f4 = folha("Table 4", [560, 560]), vazia = (c, n) => ({ c, n, t: "" });
  poeLinha(f4, 30.75, [titulo(2, "8.    Esquemas / croquis")]);
  poeLinha(f4, 18, [faixa(0, 2, "ESQUEMA LONGITUDINAL")]); poeLinha(f4, 180, [vazia(0, 2)]);
  poeLinha(f4, 18, [faixa(0, 2, "SEÇÃO TRANSVERSAL")]);
  poeLinha(f4, 18, ["Meio do Tramo", "Apoio"].map((t, c) => ({ c, t, ...H, al: "c" }))); poeLinha(f4, 180, [vazia(0, 1), vazia(1, 1)]);
  poeLinha(f4, 20.25, [faixa(0, 2, "DETALHES ADICIONAIS")], { quebra: true });
  poeFigura(f4, midias, "croqui", poeLinha(f4, 400, [vazia(0, 2)]), 5, 5, 1110, 400 / PT - 10, "Croqui de localização das fotos");

  // 9. Observações
  const f5 = folha("Table 5", [1120]), obs = { c: 0, t: v.observacoes || "", neg: true, tam: 12, al: "j", va: "t", qb: true };
  poeLinha(f5, 29.25, [titulo(1, "9.    Observações")]);
  poeLinha(f5, 20.25, [faixa(0, 1, "OBSERVAÇÕES", { fundo: FUNDO2 })]);
  while (obs.tam > 7 && dispor(f5, obs).alt * obs._d.linhas.length > 392) { obs.tam -= 0.5; obs._d = null; }
  poeLinha(f5, Math.min(400, Math.max(120, dispor(f5, obs).alt * obs._d.linhas.length + 8)), [obs]);
  return [f1, f2, p1, f3, f4, f5];
}
function folhasFicha(v, o, doc = {}, midias = {}) {
  const A = ehCadastral(v) ? folhasAnexoA(v, o, doc, midias) : [], B = folhasAnexoB(v, o);
  const esq = `${o.nome} · ${o.rodovia} km ${virgula(o.km)} · Inspeção ${(v.tipo_inspecao || "Rotineira").toLowerCase()} de ${dataBR(v.data)}`;
  for (const [x, fs] of [["A", A], ["B", B]]) fs.forEach((f, k) => { f.rodape = { e: esq, d: `/Anexo ${x} (${k === fs.length - 1 ? "Fim" : "continuação"})` }; });
  return [...A, ...B];
}

/* ---------- relatório fotográfico ---------- */
const POR_PAGINA = 6;
function folhaRelatorio(v, o, doc, midias) {
  const f = novaFolha({ nome: "Relatório fotográfico", fam: "H", c0: 1, col: [85, 85, 85, 85, 85, 15, 85, 85, 85, 85, 85], margens: { e: 28.8, d: 28.8, s: 28.8, i: 28.8 } });
  const inicio = c => soma(f.col.slice(0, c));
  const rot = (c, t, n = 1, extra) => ({ c, n, t, neg: true, tam: 9, qb: true, ...extra }), val = (c, t, n, extra) => ({ c, n, t: t || "", tam: 9, qb: true, ...extra });
  const figura = (...a) => poeFigura(f, midias, ...a);
  const cabecalho = (pag, quebra) => {
    const l = poeLinha(f, 48, [], { quebra });
    figura("logo_dnit", l, 0, 0, 190, 58, "DNIT"); figura("logo_houer", l, inicio(9), 0, 120, 58, "Houer");
    const ini = poeLinha(f, 18, [{ c: 0, n: 11, t: "RELATÓRIO FOTOGRÁFICO", neg: true, al: "c" }]);
    for (const [r1, v1, r2, v2] of [["EMPRESA:", doc.empresa, "SEGMENTO:", o.nome], ["CONTRATO:", doc.contrato, "PÁGINA:", String(pag)], ["RODOVIA:", o.rodovia]])
      poeLinha(f, 15, [rot(0, r1), val(1, v1, 4), ...(r2 ? [rot(6, r2), val(7, v2, 4)] : [])]);
    return ini;
  };
  const fotos = [...v.fotos].sort((a, b) => a.n - b.n);
  let pag = 0;
  for (let i = 0; i < fotos.length; i += POR_PAGINA) {
    const ini = cabecalho(++pag, i > 0);
    for (let j = i; j < Math.min(i + POR_PAGINA, fotos.length); j += 2) {
      const linhas = [14, 14, 14, 182, 26].map(h => poeLinha(f, h, []));
      [[0, fotos[j]], [6, j + 1 < fotos.length && j + 1 < i + POR_PAGINA ? fotos[j + 1] : null]].forEach(([c, x]) => {
        if (!x) return;
        const [a, b, d, e, g] = linhas.map(l => f.linhas[l].cel), k = x.carimbo || {};
        a.push(rot(c, "COORDENADA", 3, { al: "c" }), rot(c + 3, "km", 2, { al: "c" }));
        b.push(rot(c, "Latitude:"), val(c + 1, k.lat || (x.lat != null ? dms(x.lat, "lat") : "—"), 2, { al: "c" }), val(c + 3, kmTexto(o), 2, { al: "c", v: 2 }));
        d.push(rot(c, "Longitude:"), val(c + 1, k.lon || (x.lon != null ? dms(x.lon, "lon") : "—"), 2, { al: "c" }));
        e.push({ c, n: 5, t: "" });
        figura(`foto${x.n}`, linhas[3], inicio(c) + 5, 5, 415, 182 / PT - 10, `Foto ${p2(x.n)}`);
        const t = `FOTO: ${p2(x.n)} - ${String(x.legenda || "").toUpperCase()}`;
        g.push(rot(c, t, 5, { tam: t.length <= 100 ? 9 : t.length <= 130 ? 7.5 : 6.5 }));
      });
    }
    f.caixas.push([ini, f.linhas.length - 1]);
  }
  if (midias.croqui) {
    const ini = cabecalho(++pag, fotos.length > 0);
    poeLinha(f, 18, [{ c: 0, n: 11, t: "CROQUI DE LOCALIZAÇÃO DAS FOTOS", neg: true, tam: 9, al: "c" }]);
    const l = poeLinha(f, 330, [{ c: 0, n: 11, t: "" }]);
    figura("croqui", l, 5, 5, inicio(11) - 10, 430, "Croqui de localização das fotos");
    f.caixas.push([ini, l]);
  }
  return f;
}

/* ---------- geração ---------- */
const nomeArquivo = s => String(s).replace(/[\\/:*?"<>|]/g, "-");
/* Gera os quatro arquivos da vistoria: ficha e relatório fotográfico, em PDF e em planilha.
 * foto(f) devolve (ou promete) a cópia carimbada da foto f, ou null se ela não estiver no celular; passo(texto, fração). */
async function gerar({ v, o, doc = {}, programa = "Vistoria OAE", foto, passo }) {
  const midias = {}, fotos = [...v.fotos].sort((a, b) => a.n - b.n), semFoto = [];
  for (const [i, f] of fotos.entries()) {
    passo?.(`preparando as fotos: ${i + 1} de ${fotos.length}…`, i / (fotos.length + 4));
    const b = await foto(f);
    if (b) midias[`foto${f.n}`] = await reduzir(b, 1000, 0.8); else semFoto.push(f.n);
  }
  const fim = (k, t) => passo?.(t, (fotos.length + k) / (fotos.length + 4));
  fim(0, "desenhando o croqui…");
  midias.croqui = await croqui(o, fotos);
  for (const [id, src] of [["logo_dnit", doc.logo_dnit], ["logo_houer", doc.logo_houer]]) { const m = await prepararLogo(src); if (m) midias[id] = m; }
  const nome = nomeArquivo(o.nome), base = [`Ficha DNIT 010-2024 (${ehCadastral(v) ? "Anexos A e B" : "Anexo B"}) - ${nome} - ${v.data}`, `Relatório fotográfico - ${nome} - ${v.data}`];
  const meta = t => ({ titulo: t, assunto: `Vistoria ${v.id || `${v.oae}_${v.data}`} – documento gerado pelo aplicativo, antes da conferência`, programa });
  const arquivos = [];
  fim(1, "montando a ficha…");
  const ficha = folhasFicha(v, o, doc, midias), a = await paraPdf(ficha, midias, meta(base[0]));
  arquivos.push({ papel: "ficha_pdf", nome: `${base[0]}.pdf`, blob: a.blob, paginas: a.paginas },
    { papel: "ficha_xlsx", nome: `${base[0]}.xlsx`, blob: await paraXlsx(ficha, midias, meta(base[0])) });
  fim(2, "montando o relatório fotográfico…");
  if (!fotos.length) { fim(4, "pronto"); return { arquivos, semFoto }; }   // sem fotos, não há relatório fotográfico
  const rf = [folhaRelatorio(v, o, doc, midias)], b = await paraPdf(rf, midias, meta(base[1]));
  arquivos.push({ papel: "rf_pdf", nome: `${base[1]}.pdf`, blob: b.blob, paginas: b.paginas },
    { papel: "rf_xlsx", nome: `${base[1]}.xlsx`, blob: await paraXlsx(rf, midias, meta(base[1])) });
  fim(4, "pronto");
  return { arquivos, semFoto };
}

return { gerar, carimbar, linhasCarimbo, assinatura, nomeCarimbo, notaFinal, avaliacoes, linhasDanos, croqui, reduzir, folhasFicha, folhaRelatorio, paraPdf, paraXlsx };
})();
