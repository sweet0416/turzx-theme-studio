import { drawTheme, getKind, normalizedBackground, decodeImage, imageHeader, toPng } from './canvas.js';

const el = id => document.getElementById(id);
const canvas = el('canvas');
const context = canvas.getContext('2d');
const MAX_THEME = 40 * 1024 * 1024;
const fresh = () => ({ layers: {}, background: null });
let model = null, documentId = null, filename = '', selectedId = null;
let edits = fresh(), saved = fresh(), history = [], future = [], images = new Map(), bounds = new Map();
let busy = false, preview = false, grid = false, zoomFactor = 1, drag = null, building = false;
let imageWarnings = 0, worker = null, sequence = 0;
const requests = new Map();

function centeredName(file) { return file.replace(/\.turtheme$/i, ''); }
function status(value) { el('status').textContent = value; }
function note(value) { el('notice-text').textContent = value; el('notice').hidden = false; }
function fail(error) { note(error instanceof Error ? error.message : String(error)); }
function waitState(value, message) {
  busy = value;
  if (message) status(message);
  updateButtons();
  if (model) refreshInspector();
}
function hasChanges() { return Boolean(edits.background || Object.keys(edits.layers).length); }
function unsaved() {
  return edits.background !== saved.background || JSON.stringify(edits.layers) !== JSON.stringify(saved.layers);
}
function settled() { return (unsaved() ? '有待导出的修改' : '就绪') + (model ? ' · ' + filename : ''); }

function rpc(payload, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type:'module' });
    worker.onmessage = ({ data }) => {
      const pending = requests.get(data.id);
      if (!pending) return;
      requests.delete(data.id);
      data.error ? pending.reject(new Error(data.error)) : pending.resolve(data);
    };
    worker.onerror = () => {
      for (const pending of requests.values()) pending.reject(new Error('主题解析器异常，请重新打开文件'));
      requests.clear();
      worker?.terminate();
      worker = null;
      documentId = null;
      updateButtons();
    };
  }
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    requests.set(id, {resolve, reject});
    try { worker.postMessage({ ...payload, id }, transfer); }
    catch (error) { requests.delete(id); reject(error); }
  });
}

async function loadImages(layers) {
  const result = new Map(), cache = new Map();
  let pixels = 0, skipped = 0;
  for (const layer of layers) {
    if (!layer.image?.length) continue;
    try {
      let image = cache.get(layer.image);
      if (!image) {
        const header = imageHeader(layer.image);
        pixels += header.width * header.height;
        if (pixels > 48 * 1024 * 1024) throw new Error('预览图像总尺寸超过限制');
        image = await decodeImage(layer.image, header);
        cache.set(layer.image, image);
      }
      result.set(layer.id, image);
    } catch { skipped++; }
  }
  return {result, skipped};
}

async function openTheme(getFile, force = false) {
  if (busy || building) return;
  if (!force && unsaved() && !window.confirm('当前修改尚未另存。要打开其他主题吗？')) return;
  waitState(true, '正在读取主题…');
  try {
    const file = await getFile();
    if (!file || !/\.turtheme$/i.test(file.name)) throw new Error('请选择 .turtheme 文件');
    if (!file.size || file.size > MAX_THEME) throw new Error('主题文件须在 1 字节到 40 MiB 之间');
    const bytes = await file.arrayBuffer();
    const opened = await rpc({ action:'open', bytes }, [bytes]);
    model = opened.model;
    documentId = opened.documentId;
    filename = file.name;
    images = new Map();
    edits = fresh(); saved = edits; history = []; future = []; bounds = new Map();
    selectedId = (model.layers.find(layer => layer.kind === 'data' && !layer.hidden) || model.layers[0])?.id ?? null;
    preview = false; zoomFactor = 1; drag = null;
    el('search').value = '';
    el('preview').setAttribute('aria-pressed','false');
    el('preview').querySelector('span:last-child').textContent = '预览';
    el('notice').hidden = true;
    status('正在准备图层预览…');
    const loaded = await loadImages(model.layers);
    images = loaded.result; imageWarnings = loaded.skipped;
    refreshDocument();
    status(settled());
    if (loaded.skipped) note(loaded.skipped + ' 个图层的图像无法预览，原始数据会保留。');
  } catch (error) {
    fail(error);
    status(model ? settled() : '等待打开主题');
  } finally { waitState(false); }
}

async function openDemo() {
  await openTheme(async () => {
    const response = await fetch('./samples/relay.turtheme');
    if (!response.ok) throw new Error('原创示例未能加载，可以直接打开本机主题文件。');
    const blob = await response.blob();
    return new File([blob], 'relay.turtheme');
  });
}

function refreshDocument() {
  if (!model) return;
  el('doc-name').textContent = model.name || centeredName(filename);
  el('doc-meta').textContent = model.width + ' × ' + model.height + ' · ' + (model.width >= model.height ? '横屏' : '竖屏');
  el('canvas-size').textContent = model.width + ' × ' + model.height;
  el('layer-count').textContent = model.layers.length;
  el('resource-group').hidden = !model.videoName;
  el('video-name').textContent = model.videoName || '';
  canvas.width = model.width; canvas.height = model.height;
  el('mount').hidden = false; el('empty').hidden = true;
  const partial = model.layers.some(layer => !['text','data','bar','arc','image'].includes(layer.kind));
  el('canvas-note').textContent = model.videoName ? '静态布局预览 · 外部视频在客户端播放' :
    partial || imageWarnings ? '布局预览 · 部分组件仅在客户端渲染' : '预览使用示例数值';
  renderLayers(); refreshInspector(); resizeCanvas(); draw();
}

function updateButtons() {
  const ready = model && !busy && !building && documentId != null;
  el('open').disabled = busy || building;
  el('demo').disabled = busy || building;
  el('export').disabled = !ready;
  el('preview').disabled = !ready;
  el('undo').disabled = !ready || !history.length;
  el('redo').disabled = !ready || !future.length;
  el('reset').disabled = !ready || !hasChanges();
  for (const id of ['fit','zoom-out','zoom-in','grid']) el(id).disabled = !ready;
  el('layers').inert = !ready;
}
function localProps(layer) { return { ...layer, ...edits.layers[layer.id] }; }
function selectedLayer() { return model?.layers.find(layer => layer.id === selectedId); }

function renderLayers() {
  const list = el('layers');
  list.replaceChildren();
  const filter = el('search').value.trim().toLowerCase();
  const matches = model?.layers.filter(layer =>
    [layer.label, layer.sensor, getKind(layer.kind)[1]].some(value => String(value || '').toLowerCase().includes(filter))
  ).slice().reverse() || [];
  if (!matches.length) {
    const empty = document.createElement('p'); empty.className = 'filter-empty'; empty.textContent = '没有匹配的图层'; list.append(empty);
  }
  for (const layer of matches) {
    const props = localProps(layer), kind = getKind(layer.kind);
    const row = document.createElement('div');
    row.className = 'layer-row' + (selectedId === layer.id ? ' active' : '') + (props.hidden ? ' is-hidden' : '');
    const choose = document.createElement('button');
    choose.className = 'layer-btn'; choose.type = 'button';
    choose.setAttribute('aria-pressed', String(selectedId === layer.id)); choose.title = layer.label || kind[1];
    const icon = document.createElement('span'); icon.className = 'layer-icon'; icon.setAttribute('aria-hidden','true'); icon.textContent = kind[0];
    const name = document.createElement('span'); name.className = 'layer-name'; name.textContent = layer.label || kind[1];
    choose.append(icon, name); choose.onclick = () => select(layer.id, false);
    const toggle = document.createElement('button');
    toggle.className = 'eye-button'; toggle.type = 'button'; toggle.disabled = layer.canHide === false || preview;
    const label = (props.hidden ? '显示 ' : '隐藏 ') + name.textContent;
    toggle.setAttribute('aria-label', label); toggle.title = label;
    const eye = document.createElement('i'); eye.className = 'ico eye' + (props.hidden ? ' eye-off' : ''); toggle.append(eye);
    toggle.onclick = () => changeLayer(layer.id, { hidden: !props.hidden });
    row.append(choose,toggle); list.append(row);
  }
}

function select(id, scroll) {
  if (selectedId === id) return;
  selectedId = id; renderLayers(); refreshInspector(); outline();
  if (scroll) {
    const list = el('layers'), item = list.querySelector('.active');
    if (item) {
      const y = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < 0 || y + item.offsetHeight > list.clientHeight) list.scrollTop += y - list.clientHeight / 2;
    }
  }
}
function refreshInspector() {
  const layer = selectedLayer(), disabled = busy || building || preview || documentId == null;
  el('properties').hidden = !layer; el('inspect-empty').hidden = !!layer;
  if (!layer) return;
  const props = localProps(layer), kind = getKind(layer.kind);
  el('prop-icon').textContent = kind[0]; el('prop-type').textContent = kind[1];
  el('prop-name').textContent = layer.label || kind[1];
  el('pos-x').value = props.x; el('pos-y').value = props.y;
  el('pos-x').disabled = el('pos-y').disabled = disabled || layer.movable === false;
  el('visible').checked = !props.hidden; el('visible').disabled = disabled || layer.canHide === false;
  el('sensor-group').hidden = !layer.sensor;
  el('prop-sensor').textContent = layer.sensor || '—'; el('prop-value').textContent = layer.text || '—';
  el('appearance-group').hidden = !layer.fontSize || !['text','data'].includes(layer.kind);
  el('prop-font').textContent = layer.fontName || '系统字体'; el('prop-font-size').textContent = (layer.fontSize || 0) + ' pt';
  el('image-group').hidden = layer.kind !== 'image';
  if (layer.kind === 'image') {
    const replaced = edits.background?.id === layer.id;
    el('image-meta').textContent = (replaced ? model.width : layer.w || '—') + ' × ' + (replaced ? model.height : layer.h || '—') + ' px';
    el('replace').disabled = disabled || !layer.replaceable;
    el('image-help').textContent = layer.replaceable ? 'PNG / JPEG，居中裁切至画布比例。' : '此图层保留原图。请选择可替换的静态背景。';
  }
}

function resizeCanvas() {
  if (!model) return;
  const scroller = el('stage-scroll'), style = getComputedStyle(scroller);
  const maxWidth = scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const maxHeight = scroller.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const fitScale = Math.max(.01, Math.min(maxWidth / model.width, maxHeight / model.height));
  const scale = fitScale * zoomFactor;
  el('mount').style.width = Math.max(1,Math.round(model.width * scale)) + 'px';
  el('mount').style.height = Math.max(1,Math.round(model.height * scale)) + 'px';
  el('zoom-level').textContent = Math.round(scale * 100) + '%';
  outline();
}
function draw() {
  if (!model) return;
  bounds = drawTheme(context,model,edits,images,grid && !preview);
  outline();
}
function outline() {
  const box = bounds.get(selectedId), marker = el('selection');
  marker.hidden = !box || preview || box.hidden;
  if (marker.hidden) return;
  marker.style.left = 100 * box.x / model.width + '%'; marker.style.top = 100 * box.y / model.height + '%';
  marker.style.width = 100 * box.w / model.width + '%'; marker.style.height = 100 * box.h / model.height + '%';
}

function withLayer(state,id,patch) {
  const layer = model.layers.find(item => item.id === id);
  if (!layer) return state;
  const changed = { ...state.layers[id], ...patch };
  for (const key of Object.keys(changed)) if (changed[key] === layer[key]) delete changed[key];
  const layers = { ...state.layers };
  if (Object.keys(changed).length) layers[id] = changed;
  else delete layers[id];
  return { ...state, layers };
}
function pruneHistory(stack) {
  if (stack.length > 60) stack.splice(0, stack.length - 60);
  const unique = new Set();
  let cost = 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    const bg = stack[i].background;
    if (bg && !unique.has(bg)) {
      unique.add(bg);
      cost += bg.png.byteLength + model.width * model.height * 4;
      if (cost > 72 * 1024 * 1024) { stack.splice(0,i + 1); break; }
    }
  }
}
function pushUndo(old) { history.push(old); pruneHistory(history); future = []; }
function afterEdit() { renderLayers(); refreshInspector(); draw(); updateButtons(); status(settled()); }
function changeLayer(id,patch) {
  if (busy || building || preview) return;
  const before = edits, current = localProps(model.layers.find(item => item.id === id));
  if (Object.entries(patch).every(([key,value]) => current[key] === value)) return;
  edits = withLayer(edits,id,patch); pushUndo(before); afterEdit();
}
function moveHistory(undo) {
  if (busy || building || !model || drag) return;
  const from = undo ? history : future, to = undo ? future : history;
  if (!from.length) return;
  to.push(edits); pruneHistory(to); edits = from.pop(); afterEdit();
}
function coordChanged(key) {
  const input = el('pos-' + key);
  const value = input.valueAsNumber;
  if (!Number.isInteger(value) || value < -32768 || value > 32767) {
    note('请输入 -32768 到 32767 之间的整数坐标'); refreshInspector(); return;
  }
  changeLayer(selectedId,{[key]:value});
}
const clamp = n => Math.max(-32768, Math.min(32767,Math.round(n)));

function eventPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {x:(event.clientX - rect.left) * model.width / rect.width, y:(event.clientY - rect.top) * model.height / rect.height};
}
function hitTest(pt) {
  const inside = box => box && !box.hidden && pt.x >= box.x && pt.x <= box.x + box.w && pt.y >= box.y && pt.y <= box.y + box.h;
  for (let i = model.layers.length - 1; i >= 0; i--) {
    const layer = model.layers[i];
    if (inside(bounds.get(layer.id))) return layer;
  }
  return null;
}
canvas.onpointerdown = event => {
  if (event.button !== 0 || busy || building || preview || !model || drag) return;
  const point = eventPoint(event), layer = hitTest(point);
  if (!layer) return;
  canvas.focus({preventScroll:true}); select(layer.id,true);
  if (layer.movable === false) return;
  const props = localProps(layer);
  drag = {id:layer.id,pointer:event.pointerId,point,x:props.x,y:props.y,old:edits};
  canvas.setPointerCapture(event.pointerId);
};
canvas.onpointermove = event => {
  if (!model) return;
  const point = eventPoint(event);
  el('position').textContent = 'X ' + Math.round(point.x) + '   Y ' + Math.round(point.y);
  if (!drag || drag.pointer !== event.pointerId) return;
  const x = clamp(drag.x + point.x - drag.point.x), y = clamp(drag.y + point.y - drag.point.y);
  edits = withLayer(drag.old,drag.id,{x,y});
  draw(); el('pos-x').value = x; el('pos-y').value = y;
};
function endDrag(event,cancel) {
  if (!drag || event.pointerId !== drag.pointer) return;
  const active = drag; drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  const final = localProps(selectedLayer());
  if (cancel || (final.x === active.x && final.y === active.y)) edits = active.old;
  else pushUndo(active.old);
  afterEdit();
}
canvas.onpointerup = e => endDrag(e,false);
canvas.onpointercancel = canvas.onlostpointercapture = e => endDrag(e,true);
canvas.onpointerleave = () => { if (!drag) el('position').textContent = ''; };
canvas.onkeydown = event => {
  const layer = selectedLayer();
  if (!layer || layer.movable === false || !event.key.startsWith('Arrow') || preview || busy || building) return;
  const deltas = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
  const delta = deltas[event.key]; if (!delta) return;
  event.preventDefault();
  const p = localProps(layer), step = event.shiftKey ? 10 : 1;
  changeLayer(layer.id,{x:clamp(p.x + delta[0]*step),y:clamp(p.y + delta[1]*step)});
};
document.addEventListener('keydown', event => {
  if (event.target.closest('input,textarea') || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
  event.preventDefault(); moveHistory(!event.shiftKey);
});

async function replaceBackground(file) {
  const layer = selectedLayer();
  if (!file || !layer?.replaceable || busy || building) return;
  if (edits.background && edits.background.id !== layer.id &&
      !window.confirm('当前主题已有其他背景替换。要改为替换此图层吗？')) return;
  waitState(true,'正在处理背景图…');
  try {
    const background = {id:layer.id,...await normalizedBackground(file,model.width,model.height)};
    const old = edits;
    edits = { ...withLayer(edits,layer.id,{x:0,y:0}), background };
    pushUndo(old); afterEdit();
  } catch(error) { fail(error); status(settled()); }
  finally { waitState(false); }
}

function saveFile(bytes) {
  const anchor = document.createElement('a');
  const base = centeredName(filename).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0,120) || 'theme';
  const url = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
  anchor.href = url; anchor.download = base + '-edited.turtheme';
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}
async function exportFile() {
  if (!model || busy || building || documentId == null) return;
  building = true; waitState(false,'正在生成原生主题…');
  try {
    const payload = {layers:edits.layers};
    if (edits.background) payload.background = {id:edits.background.id,png:edits.background.png};
    // Keep vendor snapshots for themes with external/unknown rendering components.
    const complete = !model.videoName && !imageWarnings && model.layers.every(layer =>
      ['image','text','data','bar','arc'].includes(layer.kind));
    if (hasChanges() && complete && model.canUpdatePreview) {
      const resultCanvas = document.createElement('canvas'); resultCanvas.width = model.width; resultCanvas.height = model.height;
      drawTheme(resultCanvas.getContext('2d'),model,edits,images);
      payload.previewPng = await toPng(resultCanvas);
    }
    const result = await rpc({action:'export',documentId,edits:payload});
    if (result.documentId !== documentId) throw new Error('文档已切换，请重新导出');
    saveFile(result.bytes); saved = edits; status('已导出 ' + centeredName(filename) + '-edited.turtheme');
  } catch(error) { fail(error); status(settled()); }
  finally { building = false; waitState(false); }
}

el('open').onclick = () => el('file').click();
el('file').onchange = e => { const file = e.target.files[0]; e.target.value = ''; if (file) openTheme(() => file); };
el('demo').onclick = openDemo;
el('export').onclick = exportFile;
el('replace').onclick = () => el('image-file').click();
el('image-file').onchange = e => { const file = e.target.files[0]; e.target.value = ''; replaceBackground(file); };
el('dismiss').onclick = () => { el('notice').hidden = true; };
el('search').oninput = renderLayers;
el('pos-x').onchange = () => coordChanged('x'); el('pos-y').onchange = () => coordChanged('y');
for (const key of ['x','y']) el('pos-' + key).onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
el('visible').onchange = e => changeLayer(selectedId,{hidden:!e.target.checked});
el('undo').onclick = () => moveHistory(true); el('redo').onclick = () => moveHistory(false);
el('reset').onclick = () => { if (hasChanges()) { pushUndo(edits); edits = fresh(); afterEdit(); } };
el('grid').onclick = () => { grid = !grid; el('grid').setAttribute('aria-pressed',String(grid)); draw(); };
el('preview').onclick = () => {
  preview = !preview; el('preview').setAttribute('aria-pressed',String(preview));
  el('preview').querySelector('span:last-child').textContent = preview ? '退出预览' : '预览';
  renderLayers(); refreshInspector(); draw();
};
el('fit').onclick = () => { zoomFactor = 1; resizeCanvas(); };
el('zoom-in').onclick = () => { zoomFactor = Math.min(4,zoomFactor * 1.25); resizeCanvas(); };
el('zoom-out').onclick = () => { zoomFactor = Math.max(.4,zoomFactor / 1.25); resizeCanvas(); };
new ResizeObserver(resizeCanvas).observe(el('stage'));
el('stage').ondragover = event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); };
el('stage').ondrop = event => {
  event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) openTheme(() => file);
};
document.addEventListener('studio:open-generated', event => {
  const detail = event.detail;
  if (!(detail?.bytes instanceof ArrayBuffer) || !detail.bytes.byteLength) { note('生成的主题数据为空'); return; }
  if (busy || building) { note('当前文档正在处理，请稍后打开生成结果'); return; }
  const name = String(detail.filename || 'AI-theme.turtheme');
  openTheme(() => new File([detail.bytes], /\.turtheme$/i.test(name) ? name : name + '.turtheme'));
});
openDemo();
