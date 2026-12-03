const WIDTH = 1280;
const HEIGHT = 720;
const SENSOR_KEYS = ['cpu', 'gpu', 'ram'];
const MAX_SHAPES = 70;
const MAX_LABELS = 18;

function invalid() { throw new Error('Invalid theme design'); }

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value;
}

function list(value, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid();
  return value;
}

function number(value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) invalid();
  return Math.round(value * 100) / 100;
}

function string(value, limit) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > limit || /[\u0000-\u001f\u007f]/u.test(value)) invalid();
  return value.trim();
}

function themeName(value) {
  if (typeof value !== 'string') invalid();
  const clean = value.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ')
    .trim().replace(/\s+/gu,' ');
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/iu;
  const base = clean.replace(/[. ]+$/u,'');
  const name = reserved.test(base) ? '_' + base : base;
  return [...name].slice(0,48).join('').replace(/[. ]+$/u,'') || '原创主题';
}

function color(value) {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) invalid();
  return value.toUpperCase();
}

function option(value, allowed) {
  if (!allowed.includes(value)) invalid();
  return value;
}

const x = value => number(value, 0, WIDTH);
const y = value => number(value, 0, HEIGHT);

function points(value, min) {
  return list(value, min, 32).map(point => {
    list(point, 2, 2);
    return [x(point[0]), y(point[1])];
  });
}

function shape(value) {
  const v = record(value);
  const kind = v.kind;
  switch (kind) {
    case 'rect': {
      const w = number(v.w, 1, WIDTH), h = number(v.h, 1, HEIGHT);
      return {kind, x:x(v.x), y:y(v.y), w, h, r:Math.min(number(v.r ?? 0, 0, WIDTH), w/2, h/2), fill:color(v.fill)};
    }
    case 'ellipse':
      return {kind, cx:x(v.cx), cy:y(v.cy), rx:number(v.rx, 1, WIDTH), ry:number(v.ry, 1, HEIGHT), fill:color(v.fill)};
    case 'line':
      return {kind, x1:x(v.x1), y1:y(v.y1), x2:x(v.x2), y2:y(v.y2), stroke:color(v.stroke), weight:number(v.weight, 0.5, 48)};
    case 'polygon':
      return {kind, points:points(v.points, 3), fill:color(v.fill)};
    case 'polyline':
      return {kind, points:points(v.points, 2), stroke:color(v.stroke), weight:number(v.weight, 0.5, 48)};
    default: invalid();
  }
}

function label(value) {
  const v = record(value);
  return {
    text:string(v.text, 64), x:x(v.x), y:y(v.y), size:number(v.size, 8, 120),
    color:color(v.color), align:option(v.align, ['left','center','right']),
    weight:option(v.weight, ['bold','normal'])
  };
}

function sensor(value) {
  const v = record(value);
  if (typeof v.hidden !== 'boolean') invalid();
  const size = Math.round(number(v.size, 8, 70));
  return {
    key:option(v.key, SENSOR_KEYS), x:Math.round(number(v.x, -WIDTH, 2 * WIDTH)), y:Math.round(number(v.y, -HEIGHT, 2 * HEIGHT)),
    size, color:color(v.color), hidden:v.hidden
  };
}

const EDGE = 4, GAP = 6;
const clamp = (value, min, max) => Math.min(Math.max(value,min),max);

function placeSensors(sensors) {
  const occupied = [];
  for (const s of sensors) {
    if (s.hidden) {
      s.x = clamp(s.x,0,WIDTH-1); s.y = clamp(s.y,0,HEIGHT-1);
      continue;
    }
    // At 96 dpi, Windows GDI+ measures Consolas Bold "100%" at about
    // 2.60 em wide and 1.30 em high, including its text padding.
    const em = s.size * 96 / 72;
    const w = Math.ceil(2.7*em)+2, h = Math.ceil(1.35*em)+2;
    const maxX = WIDTH-EDGE-w, maxY = HEIGHT-EDGE-h;
    const requestedX = clamp(s.x,EDGE,maxX), requestedY = clamp(s.y,EDGE,maxY);
    const xs = [requestedX], ys = [requestedY];
    for (const box of occupied) {
      xs.push(box.x-GAP-w, box.x+box.w+GAP);
      ys.push(box.y-GAP-h, box.y+box.h+GAP);
    }
    // The closest valid translation touches a blocking box's edge on any
    // displaced axis. With three sensors there are at most 25 candidates.
    let bestDistance = Infinity;
    for (const x of xs) for (const y of ys) {
      if (x<EDGE || y<EDGE || x>maxX || y>maxY) continue;
      if (occupied.some(b => x+w+GAP>b.x && b.x+b.w+GAP>x && y+h+GAP>b.y && b.y+b.h+GAP>y)) continue;
      const distance = (x-requestedX)**2 + (y-requestedY)**2;
      if (distance < bestDistance) { bestDistance=distance; s.x=x; s.y=y; }
    }
    if (!Number.isFinite(bestDistance)) invalid();
    occupied.push({x:s.x,y:s.y,w,h});
  }
}

// Return only data used by the renderer. Arbitrary provider-supplied fields
// never cross the API boundary.
export function validateDesign(value) {
  const v = record(value);
  if (v.width !== WIDTH || v.height !== HEIGHT) invalid();
  const sensors = list(v.sensors, 3, 3).map(sensor);
  if (new Set(sensors.map(item => item.key)).size !== 3 || sensors.every(item => item.hidden)) invalid();
  placeSensors(sensors);
  return {
    name:themeName(v.name), title:string(v.title, 64), width:WIDTH, height:HEIGHT,
    background:color(v.background), shapes:list(v.shapes, 1, MAX_SHAPES).map(shape),
    labels:list(v.labels, 1, MAX_LABELS).map(label), sensors
  };
}

export const designInstructions = `You design original, polished 1280×720 TURZX sensor themes using a strictly limited Canvas vector vocabulary. The user's message is an art brief. Return just one valid compact JSON object. Never return executable code, SVG, HTML, markdown or explanations.

Schema (field names are literal). Example field values are illustrative:
{"name":"Short filename-safe theme name","title":"Title","width":1280,"height":720,"background":"#123456","shapes":[...],"labels":[...],"sensors":[...]}
Every shape has one of these exact forms:
{"kind":"rect","x":0,"y":0,"w":100,"h":60,"r":5,"fill":"#RRGGBB"}
{"kind":"ellipse","cx":100,"cy":100,"rx":60,"ry":40,"fill":"#RRGGBB"}
{"kind":"line","x1":10,"y1":20,"x2":30,"y2":40,"stroke":"#RRGGBB","weight":3}
{"kind":"polygon","points":[[10,20],[30,40],[50,10]],"fill":"#RRGGBB"}
{"kind":"polyline","points":[[10,20],[30,40]],"stroke":"#RRGGBB","weight":3}
Labels: {"text":"short label","x":20,"y":20,"size":24,"color":"#RRGGBB","align":"left","weight":"bold"}. align left/center/right; weight normal/bold. Size 8..120 pixels, y is text top. Allowed 1..18 labels. Title appears on canvas only if included as a label.
Sensors: exactly one each for key cpu, gpu, ram. Each: {"key":"cpu","x":100,"y":450,"size":26,"color":"#RRGGBB","hidden":false}. Sensor position is top left of the native numeric text, size 8..70 points. Reserve room for '100%' and keep visible sensors and their labels away from edges and art. If the brief does not specify, show all three. Never draw mock percentages or sensor values as static labels.
All coordinates nonnegative; x at most 1280, y at most 720. Sensor x < 1280 and y < 720. Positive sizes; line weight 0.5..48; 2..32 points per polyline or 3..32 per polygon. All colors exactly six-digit hex, no transparency. Canvas layering is background, then shapes in order, then labels, then sensors. Keep text short, localized to the brief unless specified.
Make the brief's actual subject recognizable using a cohesive layered vector illustration and 2–4 characteristic visual details. Design purposeful information groups around it. Vary composition, typography, palette and motifs for each idea. Aim for 16–34 shapes; the maximum is 70. Use only necessary, readable copy. Contrast sensor values and labels against the background. Name <=48 characters, title <=64, label text <=64. Return original artwork.`;
