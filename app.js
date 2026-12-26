import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
const { PDFDocument, degrees, rgb, BlendMode, PDFName, PDFHexString, LineCapStyle } = PDFLib;

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let docs = [];    // {bytes, js}
let pages = [];   // {doc, index, rot, items}
let fileName = 'document.pdf';
let tool = 'view', zoom = 1, selected = null, history = [], dirty = false, views = [];

const measure = document.createElement('canvas').getContext('2d');
function textSize(text, size) {
  measure.font = `${size}px DejaVu`;
  const lines = text.split('\n');
  return { w: Math.max(...lines.map(l => measure.measureText(l).width)) + 2, h: lines.length * size * 1.2 };
}

let hintTimer;
function hint(msg, ms = 3500) {
  $('hint').textContent = msg; $('hint').hidden = false;
  clearTimeout(hintTimer); hintTimer = setTimeout(() => $('hint').hidden = true, ms);
}

/* ---------- открытие ---------- */
async function loadDoc(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const js = await pdfjs.getDocument({ data: bytes.slice(), cMapUrl: 'vendor/cmaps/', cMapPacked: true, standardFontDataUrl: 'vendor/standard_fonts/' }).promise;
  await PDFDocument.load(bytes); // сразу отсеиваем файлы, которые не получится сохранить
  return { bytes, js };
}
const pagesOf = (d, i) => Array.from({ length: d.js.numPages }, (_, index) => ({ doc: i, index, rot: 0, items: [] }));
function openError(e) {
  console.error(e);
  alert(/encrypt|password/i.test(e.name + e.message) ? 'Этот PDF защищён паролем, изменить его не получится.' : 'Не удалось открыть файл. Возможно, это не PDF или он повреждён.');
}
async function open(file) {
  if (dirty && !confirm('Открыть другой файл? Несохранённые изменения пропадут.')) return;
  try {
    await document.fonts.load('16px DejaVu');
    const d = await loadDoc(file);
    docs = [d]; pages = pagesOf(d, 0); history = []; dirty = false; selected = null; zoom = 1;
    fileName = file.name || 'document.pdf';
    $('name').textContent = fileName;
    await renderAll();
  } catch (e) { openError(e); }
}

/* ---------- история ---------- */
const snapshot = () => JSON.stringify(pages);
function remember() { history.push(snapshot()); if (history.length > 60) history.shift(); dirty = true; }
async function undo() {
  if (!history.length) return hint('Отменять нечего');
  pages = JSON.parse(history.pop()); selected = null;
  await renderAll();
}

/* ---------- отрисовка ---------- */
async function pageInfo(p) {
  const jp = await docs[p.doc].js.getPage(p.index + 1);
  return { jp, rot: (jp.rotate + p.rot) % 360 };
}

let renderId = 0;
async function renderAll() {
  const id = ++renderId, main = $('pages'), top = main.scrollTop;
  observer.disconnect();
  const next = [];
  for (const p of pages) {
    const { jp, rot } = await pageInfo(p);
    const base = jp.getViewport({ scale: 1, rotation: rot });
    const scale = (main.clientWidth - 20) / base.width * zoom;
    const vp = jp.getViewport({ scale, rotation: rot });
    const box = el('div', 'page'), canvas = el('canvas'), layer = el('div', 'layer');
    box.style.width = vp.width + 'px'; box.style.height = vp.height + 'px';
    box.append(canvas, layer);
    // комментарии, которые уже есть в файле
    const notes = (await jp.getAnnotations()).filter(a => a.subtype === 'Text' && a.contentsObj?.str);
    next.push({ p, jp, vp, scale, rot, box, canvas, layer, notes });
  }
  if (id !== renderId) return;
  views = next;
  main.replaceChildren(...views.map(v => v.box));
  main.scrollTop = top;
  for (const v of views) { bindLayer(v); drawItems(v); observer.observe(v.box); }
  applyTool();
}

// холсты рисуем только для видимых страниц, чтобы не кончалась память телефона
const observer = new IntersectionObserver(entries => {
  for (const e of entries) {
    const v = views.find(x => x.box === e.target);
    if (!v) continue;
    if (e.isIntersecting && !v.drawn) {
      v.drawn = true;
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8e6 / (v.vp.width * v.vp.height)));
      v.canvas.width = v.vp.width * ratio; v.canvas.height = v.vp.height * ratio;
      v.task = v.jp.render({ canvasContext: v.canvas.getContext('2d'), viewport: v.vp, transform: [ratio, 0, 0, ratio, 0, 0] });
      v.task.promise.catch(() => {});
    } else if (!e.isIntersecting && v.drawn) {
      v.drawn = false; v.task.cancel(); v.canvas.width = v.canvas.height = 0;
    }
  }
}, { root: $('pages'), rootMargin: '600px' });

function drawItems(v) {
  v.layer.replaceChildren();
  for (const n of v.notes) {
    const [x1, y1, x2, y2] = v.vp.convertToViewportRectangle(n.rect);
    const d = el('div', 'item note saved', '💬');
    Object.assign(d.style, { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px', fontSize: Math.abs(y2 - y1) * 0.7 + 'px' });
    d.onclick = e => { e.stopPropagation(); alert(n.contentsObj.str); };
    v.layer.append(d);
  }
  for (const it of v.p.items) {
    const s = v.scale, d = el('div', 'item');
    const [x, y] = v.vp.convertToViewportPoint(it.x, it.y);
    Object.assign(d.style, { left: x + 'px', top: y + 'px', width: it.w * s + 'px', height: it.h * s + 'px', transform: `rotate(${(v.rot - it.angle + 360) % 360}deg)` });
    if (it.type === 'text') {
      d.textContent = it.text; d.style.fontSize = it.size * s + 'px'; d.style.color = it.color || '#000';
      if (it.bg) d.style.background = it.bg;
    } else if (it.type === 'image') {
      const img = el('img'); img.src = it.data; d.append(img);
    } else if (it.type === 'mark') d.classList.add('mark');
    else if (it.type === 'note') { d.classList.add('note'); d.textContent = '💬'; d.style.fontSize = it.h * s * 0.7 + 'px'; }
    else if (it.type === 'pen') d.innerHTML = `<svg viewBox="0 0 ${it.w} ${it.h}" preserveAspectRatio="none"><polyline fill="none" stroke="#1537a8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${it.points.join(' ')}"/></svg>`;
    bindItem(v, it, d);
    v.layer.append(d);
    if (selected === it) { d.classList.add('sel'); showTools(v, it, d); }
  }
}
const redraw = () => views.forEach(drawItems);

function showTools(v, it, d) {
  const bar = el('div', 'tools');
  const add = (label, fn) => { const b = el('button', '', label); b.onpointerdown = e => e.stopPropagation(); b.onclick = e => { e.stopPropagation(); fn(); }; bar.append(b); };
  const resize = k => {
    remember(); it.w *= k; it.h *= k;
    if (it.size) it.size *= k;
    redraw();
  };
  if (it.type === 'text' || it.type === 'note') add('Изменить', () => editText(it));
  if (it.type === 'text' || it.type === 'image') { add('А−', () => resize(1 / 1.15)); add('А+', () => resize(1.15)); }
  add('Удалить', () => { remember(); v.p.items.splice(v.p.items.indexOf(it), 1); selected = null; redraw(); });
  v.layer.append(bar);
  const left = Math.max(2, Math.min(parseFloat(d.style.left), v.vp.width - bar.offsetWidth - 2));
  bar.style.left = left + 'px';
  bar.style.top = Math.max(2, parseFloat(d.style.top) - 42) + 'px';
}

function bindItem(v, it, d) {
  d.onpointerdown = e => {
    if (tool === 'mark' || tool === 'pen' || tool === 'edit') return;
    e.stopPropagation();
    d.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, [x0, y0] = v.vp.convertToViewportPoint(it.x, it.y);
    let moved = false, before;
    d.onpointermove = m => {
      const dx = m.clientX - sx, dy = m.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      if (!moved) { moved = true; before = snapshot(); }
      // замена текста двигается вместе с белой подложкой
      [it.x, it.y] = v.vp.convertToPdfPoint(x0 + dx, y0 + dy);
      d.style.left = x0 + dx + 'px'; d.style.top = y0 + dy + 'px';
    };
    d.onpointerup = d.onpointercancel = () => {
      d.onpointermove = d.onpointerup = d.onpointercancel = null;
      if (moved) { history.push(before); dirty = true; }
      selected = it; redraw();
    };
  };
  d.onclick = e => e.stopPropagation();
}

/* ---------- инструменты ---------- */
const HINTS = {
  view: '', sign: 'Коснитесь места для подписи', text: 'Коснитесь места для текста', date: 'Коснитесь места для даты',
  check: 'Коснитесь клетки, где нужна галочка', edit: 'Коснитесь строки, которую нужно изменить',
  mark: 'Проведите пальцем по тексту', pen: 'Рисуйте пальцем', note: 'Коснитесь места для комментария',
};
function applyTool() {
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === tool);
  for (const v of views) v.layer.classList.toggle('draw', tool === 'mark' || tool === 'pen');
  if (tool === 'edit') showHits(); else redraw();
}
function setTool(t) {
  if (!docs.length) return hint('Сначала откройте PDF');
  tool = t; selected = null; applyTool();
  if (HINTS[t]) hint(HINTS[t]); else $('hint').hidden = true;
  if (t === 'sign' && !localStorage.signature) openSig();
}

function place(v, x, y, item) {
  [item.x, item.y] = v.vp.convertToPdfPoint(x, y);
  item.angle = v.rot;
  v.p.items.push(item);
  return item;
}
const textItem = (text, size = 12) => ({ type: 'text', text, size, ...textSize(text, size) });
function done(item) { tool = 'view'; selected = item; $('hint').hidden = true; applyTool(); }

function bindLayer(v) {
  const point = e => { const r = v.layer.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  v.layer.onclick = async e => {
    const [x, y] = point(e), s = v.scale;
    if (tool === 'view') { if (selected) { selected = null; redraw(); } return; }
    if (tool === 'sign') {
      if (!localStorage.signature) return openSig();
      const data = localStorage.signature, img = new Image();
      img.src = data; await img.decode();
      const w = 140, h = w * img.height / img.width;
      remember(); done(place(v, x - w * s / 2, y - h * s / 2, { type: 'image', data, w, h }));
    } else if (tool === 'date') {
      const it = textItem(new Date().toLocaleDateString('ru-RU'));
      remember(); done(place(v, x, y - it.h * s / 2, it));
    } else if (tool === 'check') {
      const it = textItem('✓', 16);
      remember(); place(v, x - it.w * s / 2, y - it.h * s / 2, it); redraw(); // инструмент остаётся для следующих галочек
    } else if (tool === 'text' || tool === 'note') {
      const note = tool === 'note';
      const text = await ask(note ? 'Комментарий' : 'Текст', '');
      if (!text) return;
      remember();
      done(place(v, x, y - 10 * s, note ? { type: 'note', text, w: 22, h: 22 } : textItem(text)));
    }
  };
  v.layer.onpointerdown = e => {
    if (tool !== 'mark' && tool !== 'pen') return;
    e.preventDefault();
    v.layer.setPointerCapture(e.pointerId);
    const pts = [point(e)], s = v.scale;
    const ghost = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ghost.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none');
    const shape = document.createElementNS(ghost.namespaceURI, tool === 'pen' ? 'polyline' : 'rect');
    if (tool === 'pen') { shape.setAttribute('fill', 'none'); shape.setAttribute('stroke', '#1537a8'); shape.setAttribute('stroke-width', 2 * s); }
    else shape.setAttribute('fill', '#ffe60077');
    ghost.append(shape); v.layer.append(ghost);
    const bounds = () => {
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    };
    v.layer.onpointermove = m => {
      pts.push(point(m));
      if (tool === 'pen') shape.setAttribute('points', pts.join(' '));
      else { const b = bounds(); for (const [k, val] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h })) shape.setAttribute(k, val); }
    };
    v.layer.onpointerup = v.layer.onpointercancel = () => {
      v.layer.onpointermove = v.layer.onpointerup = v.layer.onpointercancel = null;
      ghost.remove();
      const b = bounds();
      if (b.w < 4 && b.h < 4) return;
      remember();
      if (tool === 'mark') {
        const h = Math.max(b.h, 12 * s);
        place(v, b.x, b.y - (h - b.h) / 2, { type: 'mark', w: b.w / s, h: h / s });
      } else {
        const w = Math.max(b.w, 1), h = Math.max(b.h, 1);
        place(v, b.x, b.y, { type: 'pen', w: w / s, h: h / s, points: pts.map(p => [+((p[0] - b.x) / s).toFixed(2), +((p[1] - b.y) / s).toFixed(2)]) });
      }
      redraw();
    };
  };
}

/* ---------- замена готового текста ---------- */
async function showHits() {
  redraw();
  let found = 0;
  for (const v of views) {
    const { items } = await v.jp.getTextContent();
    if (tool !== 'edit') return;
    for (const t of items) {
      if (!t.str.trim()) continue;
      const m = pdfjs.Util.transform(v.vp.transform, t.transform);
      const h = Math.hypot(m[2], m[3]), a = Math.atan2(m[1], m[0]);
      if (Math.abs(a) > 0.05) continue; // только горизонтальные на экране строки
      found++;
      const box = { x: m[4], y: m[5] - h * 0.92, w: t.width * v.scale, h: h * 1.2 };
      const hit = el('div', 'hit');
      Object.assign(hit.style, { left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' });
      hit.onclick = e => { e.stopPropagation(); replaceText(v, t.str, box, h); };
      v.layer.append(hit);
    }
  }
  if (!found) hint('В этом документе нет распознанного текста: похоже, это скан. Можно закрыть строку через «Текст».', 6000);
}
function colorsAt(v, box) {
  const ratio = v.canvas.width / v.vp.width;
  if (!ratio) return { bg: '#ffffff', fg: '#000000' };
  const data = v.canvas.getContext('2d').getImageData(Math.max(0, box.x * ratio), Math.max(0, box.y * ratio), Math.max(1, box.w * ratio), Math.max(1, box.h * ratio)).data;
  const count = new Map();
  let fg = [0, 0, 0], far = -1;
  for (let i = 0; i < data.length; i += 4) {
    const k = '#' + [0, 1, 2].map(j => data[i + j].toString(16).padStart(2, '0')).join('');
    count.set(k, (count.get(k) || 0) + 1);
  }
  const bg = [...count].sort((a, b) => b[1] - a[1])[0][0];
  const b = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16));
  for (let i = 0; i < data.length; i += 4) {
    const dist = Math.abs(data[i] - b[0]) + Math.abs(data[i + 1] - b[1]) + Math.abs(data[i + 2] - b[2]);
    if (dist > far) { far = dist; fg = [data[i], data[i + 1], data[i + 2]]; }
  }
  return { bg, fg: '#' + fg.map(n => n.toString(16).padStart(2, '0')).join('') };
}
async function replaceText(v, str, box, h) {
  const { bg, fg } = colorsAt(v, box);
  const text = await ask('Изменить строку', str);
  if (text === null || text === str) return;
  const s = v.scale, size = h / s;
  // размер подбираем так, чтобы старый текст занимал ту же ширину
  const fit = size * Math.min(1.1, Math.max(0.85, box.w / s / textSize(str, size).w));
  remember();
  const cover = place(v, box.x - 1, box.y, { type: 'text', text: '', size: fit, bg, w: box.w / s + 2 / s, h: box.h / s });
  cover.cover = true;
  const it = place(v, box.x, box.y, { ...textItem(text, fit), color: fg });
  done(it);
}

/* ---------- диалоги ---------- */
function ask(title, value) {
  return new Promise(resolve => {
    $('textTitle').textContent = title; $('textIn').value = value;
    const finish = r => { $('textDlg').close(); resolve(r); };
    $('textOk').onclick = () => finish($('textIn').value.replace(/\s+$/, ''));
    $('textCancel').onclick = () => finish(null);
    $('textDlg').oncancel = () => resolve(null);
    $('textDlg').showModal(); $('textIn').focus();
  });
}
async function editText(it) {
  const text = await ask(it.type === 'note' ? 'Комментарий' : 'Текст', it.text);
  if (text === null || (!text && it.type === 'note')) return;
  remember(); it.text = text;
  if (it.type === 'text') Object.assign(it, textSize(text, it.size));
  redraw();
}

const pad = $('sigPad'), pc = pad.getContext('2d');
let inked = false;
function clearPad() { pc.clearRect(0, 0, pad.width, pad.height); inked = false; }
function openSig() { clearPad(); $('sigDlg').showModal(); }
pad.onpointerdown = e => {
  pad.setPointerCapture(e.pointerId);
  const at = m => { const r = pad.getBoundingClientRect(); return [(m.clientX - r.left) * pad.width / r.width, (m.clientY - r.top) * pad.height / r.height]; };
  let last = at(e);
  Object.assign(pc, { strokeStyle: '#10247a', lineWidth: 6, lineCap: 'round', lineJoin: 'round' });
  pad.onpointermove = m => { const p = at(m); pc.beginPath(); pc.moveTo(...last); pc.lineTo(...p); pc.stroke(); last = p; inked = true; };
  pad.onpointerup = pad.onpointercancel = () => pad.onpointermove = null;
};
function trimmed(canvas) {
  const { width: w, height: h } = canvas, data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 20) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (x1 < 0) return null;
  const out = el('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}
$('sigClear').onclick = clearPad;
$('sigCancel').onclick = () => $('sigDlg').close();
$('sigOk').onclick = () => {
  const data = inked && trimmed(pad);
  if (!data) return hint('Сначала распишитесь');
  localStorage.signature = data; $('sigDlg').close(); hint(HINTS.sign);
};
$('sigPhoto').onclick = () => $('sigFile').click();
$('sigFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const img = await createImageBitmap(f), k = Math.min(1, 900 / img.width);
  const c = el('canvas'); c.width = img.width * k; c.height = img.height * k;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height);
  // белую бумагу делаем прозрачной
  for (let i = 0; i < d.data.length; i += 4) {
    const light = (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3;
    d.data[i + 3] = light > 160 ? 0 : light < 110 ? 255 : (160 - light) * 5.1;
  }
  g.putImageData(d, 0, 0);
  const data = trimmed(c);
  if (!data) return hint('Не нашёл подпись на фото. Снимите тёмной ручкой на белом листе.');
  localStorage.signature = data; $('sigDlg').close(); hint(HINTS.sign);
};

/* ---------- страницы ---------- */
async function showPages() {
  if (!docs.length) return hint('Сначала откройте PDF');
  const rows = [];
  for (const [i, p] of pages.entries()) {
    const { jp, rot } = await pageInfo(p);
    const base = jp.getViewport({ scale: 1, rotation: rot });
    const vp = jp.getViewport({ scale: 110 / Math.max(base.width, base.height), rotation: rot });
    const row = el('div', 'thumb'), pic = el('div', 'pic'), c = el('canvas');
    c.width = vp.width; c.height = vp.height;
    jp.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.catch(() => {});
    pic.append(c); row.append(pic, el('b', '', i + 1));
    const add = (label, title, fn, off) => {
      const b = el('button', '', label); b.title = title; b.disabled = off;
      b.onclick = async () => { remember(); fn(); selected = null; await showPages(); };
      row.append(b);
    };
    add('↑', 'Выше', () => pages.splice(i - 1, 0, ...pages.splice(i, 1)), i === 0);
    add('↓', 'Ниже', () => pages.splice(i + 1, 0, ...pages.splice(i, 1)), i === pages.length - 1);
    add('⟳', 'Повернуть', () => p.rot = (p.rot + 90) % 360);
    add('✕', 'Удалить', () => pages.splice(i, 1), pages.length === 1);
    rows.push(row);
  }
  const list = $('thumbs'), top = list.scrollTop;
  list.replaceChildren(...rows); list.scrollTop = top;
  if (!$('pagesDlg').open) $('pagesDlg').showModal();
}
$('pagesDlg').onclose = renderAll;
$('pagesClose').onclick = () => $('pagesDlg').close();
$('bMerge').onclick = () => $('merge').click();
$('merge').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) {
    try {
      const d = await loadDoc(f);
      remember(); pages.push(...pagesOf(d, docs.push(d) - 1));
    } catch (err) { openError(err); }
  }
  await showPages();
};

/* ---------- сохранение ---------- */
const hex = c => rgb(...[1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255));

async function build() {
  const out = await PDFDocument.load(docs[0].bytes);
  out.registerFontkit(window.fontkit);
  const originals = out.getPages();
  const copies = new Map();
  for (let d = 1; d < docs.length; d++) {
    const used = pages.filter(p => p.doc === d);
    if (!used.length) continue;
    const src = await PDFDocument.load(docs[d].bytes);
    const got = await out.copyPages(src, used.map(p => p.index));
    used.forEach((p, i) => copies.set(`${d}:${p.index}`, got[i]));
  }
  const final = pages.map(p => p.doc === 0 ? originals[p.index] : copies.get(`${p.doc}:${p.index}`));
  // переставляем страницы только если порядок изменился: так сохраняются формы и закладки
  if (final.length !== originals.length || final.some((pg, i) => pg !== originals[i])) {
    for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
    final.forEach(pg => out.addPage(pg));
  }

  let font;
  if (pages.some(p => p.items.some(i => i.type === 'text' && i.text))) {
    const bytes = await (await fetch('vendor/DejaVuSans.ttf')).arrayBuffer();
    font = await out.embedFont(bytes, { subset: true });
  }
  const images = new Map();

  for (const [n, p] of pages.entries()) {
    const page = final[n];
    if (p.rot) page.setRotation(degrees((page.getRotation().angle + p.rot) % 360));
    for (const it of p.items) {
      const a = it.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
      // точка внутри элемента (вправо, вниз) -> координаты PDF
      const at = (dx, dy) => ({ x: it.x + dx * cos + dy * sin, y: it.y + dx * sin - dy * cos });
      const rotate = degrees(it.angle);
      if (it.type === 'text') {
        if (it.bg) page.drawRectangle({ ...at(0, it.h), width: it.w, height: it.h, rotate, color: hex(it.bg) });
        it.text.split('\n').forEach((line, i) => {
          if (line) page.drawText(line, { ...at(0, it.size * (0.95 + i * 1.2)), size: it.size, font, rotate, color: hex(it.color || '#000000') });
        });
      } else if (it.type === 'image') {
        if (!images.has(it.data)) images.set(it.data, await out.embedPng(it.data));
        page.drawImage(images.get(it.data), { ...at(0, it.h), width: it.w, height: it.h, rotate });
      } else if (it.type === 'mark') {
        page.drawRectangle({ ...at(0, it.h), width: it.w, height: it.h, rotate, color: rgb(1, 0.9, 0), blendMode: BlendMode.Multiply });
      } else if (it.type === 'pen') {
        for (let i = 1; i < it.points.length; i++) page.drawLine({ start: at(...it.points[i - 1]), end: at(...it.points[i]), thickness: 2, color: hex('#1537a8'), lineCap: LineCapStyle.Round });
      } else if (it.type === 'note') {
        const c = [at(0, 0), at(it.w, it.h)];
        const note = out.context.obj({
          Type: 'Annot', Subtype: 'Text', Name: 'Comment', C: [1, 0.85, 0.3],
          Rect: [Math.min(c[0].x, c[1].x), Math.min(c[0].y, c[1].y), Math.max(c[0].x, c[1].x), Math.max(c[0].y, c[1].y)],
        });
        note.set(PDFName.of('Contents'), PDFHexString.fromText(it.text));
        page.node.addAnnot(out.context.register(note));
      }
    }
  }
  return out.save();
}

async function save() {
  if (!docs.length) return hint('Сначала откройте PDF');
  $('bSave').disabled = true;
  try {
    const bytes = await build();
    const name = fileName.replace(/\.pdf$/i, '') + '-готово.pdf';
    const file = new File([bytes], name, { type: 'application/pdf' });
    // на телефоне открываем меню «Поделиться»: там есть «Сохранить в Файлы», почта и мессенджеры
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); dirty = false; return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = el('a'); a.href = URL.createObjectURL(file); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    dirty = false; hint('Сохранено в «Загрузки»: ' + name);
  } catch (e) {
    console.error(e); alert('Не получилось сохранить: ' + e.message);
  } finally { $('bSave').disabled = false; }
}

/* ---------- запуск ---------- */
$('bOpen').onclick = $('bOpen2').onclick = () => $('file').click();
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) open(f); };
$('bSave').onclick = save;
$('bUndo').onclick = undo;
$('bPages').onclick = showPages;
$('bZoomIn').onclick = () => { if (docs.length) { zoom = Math.min(4, zoom * 1.4); renderAll(); } };
$('bZoomOut').onclick = () => { if (docs.length) { zoom = Math.max(0.5, zoom / 1.4); renderAll(); } };
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
let width = innerWidth;
addEventListener('resize', () => { if (innerWidth !== width && docs.length) { width = innerWidth; renderAll(); } });
addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
// файл, присланный через «Поделиться» (Android)
if (new URLSearchParams(location.search).has('shared')) {
  const cache = await caches.open('shared'), res = await cache.match('shared.pdf');
  if (res) {
    await cache.delete('shared.pdf');
    await open(new File([await res.blob()], decodeURIComponent(res.headers.get('x-name') || 'document.pdf'), { type: 'application/pdf' }));
  }
  history.length = 0;
  window.history.replaceState(null, '', './');
}
