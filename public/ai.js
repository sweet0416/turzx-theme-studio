import { generateTheme } from './core/generate.js';
import { toPng } from './canvas.js';
import { placeLabel } from './core/layout.js';

const dialog = document.createElement('dialog');
dialog.className = 'ai-dialog';
dialog.setAttribute('aria-labelledby', 'ai-heading');
dialog.innerHTML = `
  <header><h2 id="ai-heading">AI 出主题</h2><button type="button" id="ai-close" aria-label="关闭 AI 出主题">×</button></header>
  <div class="ai-content">
    <form id="ai-form">
      <label for="ai-idea">你想让屏幕显示什么？</label>
      <textarea id="ai-idea" maxlength="800" required placeholder="例如：雨后的霓虹街巷，蓝紫色楼影和红色路牌，底部并排放 CPU、GPU、内存。"></textarea>
      <div class="ai-ideas" aria-label="试试这些想法"></div>
      <div class="ai-bottom">
        <p class="ai-note">仅创作描述会发送给 AI。<br><span id="ai-quota">正在连接设计服务…</span></p>
        <button type="submit" class="primary" id="ai-run">生成主题</button>
      </div>
    </form>
    <progress class="ai-progress" id="ai-progress" hidden aria-label="正在生成"></progress>
    <p class="ai-feedback" id="ai-feedback" role="status" aria-live="polite" hidden></p>
    <figure id="ai-result" hidden>
      <canvas id="ai-art" width="1280" height="720"></canvas><figcaption></figcaption>
      <div class="ai-result-actions"><button type="button" id="ai-save">下载原生主题</button><button type="button" id="ai-apply" class="primary">在工作台打开</button></div>
    </figure>
  </div>`;
document.body.append(dialog);
const el = id => dialog.querySelector('#' + id);
const suggest = {
  '江南夜航': '江南水乡的深夜，青黛色远山、一座月拱桥、河面上的月光倒影。用三枚橘红小船作点缀，底部展示 CPU、GPU 和内存。',
  '复古轨道站': '设计一个上世纪航天手册风格的轨道监测站。米白底，黑色轨道曲线、朱红色行星，CPU、GPU、内存排在右侧。',
  '日落公路': '橘粉色沙漠日落，远处的层叠山脊，一条透视公路伸向太阳。左侧以深色面板显示三个实时监控值。',
};
for (const [label, idea] of Object.entries(suggest)) {
  const button = document.createElement('button');
  button.type = 'button'; button.textContent = label;
  button.addEventListener('click', () => { el('ai-idea').value = idea; el('ai-idea').focus(); });
  dialog.querySelector('.ai-ideas').append(button);
}

const nativeKey = { cpu: 'CPULOAD', gpu: 'GPULOAD', ram: 'RAMLOAD' };
const sample = { cpu: '38%', gpu: '24%', ram: '56%' };
let working = false;
let configured = false;
let remaining = 0;
let file;
let filename;

function feedback(message, error = false) {
  const target = el('ai-feedback');
  target.textContent = message; target.hidden = !message; target.dataset.error = error ? 'yes' : 'no';
}

async function status() {
  try {
    const r = await fetch('./api/ai/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error();
    const data = await r.json();
    configured = data.configured;
    remaining = Math.min(data.quota.dailyRemaining, data.quota.hourlyRemaining);
    el('ai-quota').textContent = !configured ? '设计服务尚未配置 API 密钥' :
      '24 小时剩余 ' + data.quota.dailyRemaining + ' 次 · 1 小时剩余 ' + data.quota.hourlyRemaining + ' 次';
  } catch {
    configured = false;
    el('ai-quota').textContent = '暂时无法连接设计服务';
  }
  el('ai-run').disabled = working || !configured || remaining <= 0;
}

document.getElementById('ai-create')?.addEventListener('click', () => {
  dialog.showModal(); status();
});
el('ai-close').addEventListener('click', () => dialog.close());

function drawArtwork(ctx, design) {
  ctx.fillStyle = design.background;
  ctx.fillRect(0, 0, 1280, 720);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const s of design.shapes) {
    ctx.beginPath();
    if (s.kind === 'rect') {
      ctx.roundRect(s.x, s.y, s.w, s.h, s.r);
    } else if (s.kind === 'ellipse') {
      ctx.ellipse(s.cx, s.cy, s.rx, s.ry, 0, 0, Math.PI * 2);
    } else if (s.kind === 'line') {
      ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2);
    } else {
      s.points.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
      if (s.kind === 'polygon') ctx.closePath();
    }
    if (s.kind === 'line' || s.kind === 'polyline') {
      ctx.strokeStyle = s.stroke; ctx.lineWidth = s.weight; ctx.stroke();
    } else { ctx.fillStyle = s.fill; ctx.fill(); }
  }
  ctx.textBaseline = 'top';
  const occupied = design.sensors.filter(s => !s.hidden).map(s => {
    const px = s.size * 96 / 72;
    ctx.font = 'bold ' + px + 'px Consolas,monospace';
    return { x: s.x, y: s.y, w: Math.ceil(ctx.measureText('100%').width + px / 3), h: Math.ceil(px * 1.25) };
  });
  for (const l of design.labels) {
    ctx.textAlign = l.align;
    ctx.fillStyle = l.color;
    let px = l.size;
    const font = () => l.weight + ' ' + px + 'px "Segoe UI","Microsoft YaHei",sans-serif';
    ctx.font = font();
    let width = ctx.measureText(l.text).width;
    if (width > 1264) {
      px *= 1264 / width;
      ctx.font = font();
      width = ctx.measureText(l.text).width;
    }
    const before = l.align === 'right' ? width : l.align === 'center' ? width / 2 : 0;
    const box = placeLabel({ x: l.x - before, y: l.y, w: width, h: px * 1.3 }, occupied);
    occupied.push(box);
    ctx.fillText(l.text, box.x + before, box.y);
  }
}

async function build(design) {
  const canvas = el('ai-art');
  const ctx = canvas.getContext('2d');
  drawArtwork(ctx, design);
  const background = await toPng(canvas);
  ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  for (const s of design.sensors) {
    if (s.hidden) continue;
    ctx.fillStyle = s.color; ctx.font = 'bold ' + (s.size * 96 / 72) + 'px Consolas,monospace';
    ctx.fillText(sample[s.key], s.x, s.y);
  }
  const previewPng = await toPng(canvas);
  const r = await fetch('./samples/relay.turtheme', { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('读取原生主题模板失败');
  const bytes = generateTheme(new Uint8Array(await r.arrayBuffer()), {
    name: design.name, background, previewPng, sensors: design.sensors.map(s => ({ ...s, key: nativeKey[s.key] })),
  });
  return bytes;
}

el('ai-form').addEventListener('submit', async event => {
  event.preventDefault();
  const idea = el('ai-idea').value.trim();
  if (!idea || working || !configured) return;
  working = true; file = undefined;
  el('ai-run').disabled = true; el('ai-progress').hidden = false; el('ai-result').hidden = true;
  feedback('AI 正在绘制背景并安排传感器，通常需要一至三分钟。');
  try {
    const r = await fetch('./api/ai/theme', { method: 'POST', signal: AbortSignal.timeout(255000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idea }) });
    let response;
    try { response = await r.json(); } catch { throw new Error('设计服务连接中断，请查看剩余额度后重试'); }
    if (!r.ok || !response.design) throw new Error(response.error || 'AI 未返回有效设计');
    file = await build(response.design);
    filename = (response.design.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 64).trim() || 'AI-theme') + '.turtheme';
    dialog.querySelector('figcaption').textContent = response.design.name + ' · 1280 × 720';
    el('ai-result').hidden = false;
    feedback('原生主题已生成，可直接下载或进入工作台微调。');
  } catch (error) {
    feedback(error.name === 'TimeoutError' ? '等待服务响应超时。请查看剩余额度后再试。' : error.message || '生成失败', true);
  }
  finally { working = false; el('ai-progress').hidden = true; status(); }
});
el('ai-apply').addEventListener('click', () => {
  if (!file) return;
  dialog.close();
  document.dispatchEvent(new CustomEvent('studio:open-generated', { detail: { bytes: file.slice().buffer, filename } }));
});
el('ai-save').addEventListener('click', () => {
  if (!file) return;
  const url = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
  const link = document.createElement('a'); link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});
