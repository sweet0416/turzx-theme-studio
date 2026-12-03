// The renderer measures each label using the actual browser font. When an AI
// puts a label over a live value, move the label to the closest clear position.
export function placeLabel(label, obstacles, width = 1280, height = 720) {
  const clamp = (x, max) => Math.max(0, Math.min(x, max));
  const snap = (x, y) => ({ ...label, x: clamp(x, width - label.w), y: clamp(y, height - label.h) });
  const start = snap(label.x, label.y);
  const overlaps = (a,b) => a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y;
  if (!obstacles.some(o => overlaps(start,o))) return start;
  const xs = [start.x], ys = [start.y];
  for (const o of obstacles) {
    xs.push(o.x-label.w-5, o.x+o.w+5);
    ys.push(o.y-label.h-5, o.y+o.h+5);
  }
  let best = start, distance = Infinity;
  for (const x of xs) for (const y of ys) {
    const pos = snap(x,y);
    const d = (pos.x-start.x)**2 + (pos.y-start.y)**2;
    if (d < distance && !obstacles.some(o => overlaps(pos,o))) { best = pos; distance = d; }
  }
  return best;
}
