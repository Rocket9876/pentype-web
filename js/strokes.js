/* ============================================================
   strokes.js — Geometrie & Rendering einzelner Striche.

   Glyphen leben in einem normierten "em"-Koordinatensystem:
     y = 0.00  Oberlänge (ascender)
     y = 0.34  x-Höhe
     y = 0.74  Grundlinie (baseline)
     y = 1.00  Unterlänge (descender)
   x läuft im selben Maßstab, damit das Seitenverhältnis stimmt.

   Glyphen sind damit maßstabsfrei. Erst beim Setzen wird ein em in
   Millimeter umgerechnet (aus der gewünschten x-Höhe) und erst beim
   Malen in Pixel oder Punkte. Deshalb kennt diese Datei keine px.
   ============================================================ */

export const EM = {
  ascender: 0.00,
  xheight: 0.34,
  baseline: 0.74,
  descender: 1.00,
};

/* ---------- Zufall ---------- */

/** Deterministischer PRNG — gleiches Dokument sieht nach Reload gleich aus. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/* ---------- Punktverarbeitung ---------- */

/** Gleitender Mittelwert — entfernt das Zittern von Finger-Eingabe. */
export function smooth(points, passes = 2) {
  let pts = points;
  for (let p = 0; p < passes; p++) {
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      out.push({
        x: (a.x + 2 * b.x + c.x) / 4,
        y: (a.y + 2 * b.y + c.y) / 4,
        p: (a.p + 2 * b.p + c.p) / 4,
      });
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

/** Punkte auf gleichmäßigen Abstand bringen (lineare Interpolation). */
export function resample(points, spacing) {
  if (points.length < 2) return points.slice();
  const out = [points[0]];
  let prev = points[0];
  let carry = 0;

  for (let i = 1; i < points.length; i++) {
    const cur = points[i];
    let dx = cur.x - prev.x, dy = cur.y - prev.y;
    let dist = Math.hypot(dx, dy);
    if (dist < 1e-9) { prev = cur; continue; }

    let t = 0;
    while (carry + (dist - t) >= spacing) {
      const step = spacing - carry;
      t += step;
      const r = t / dist;
      const np = {
        x: prev.x + dx * r,
        y: prev.y + dy * r,
        p: prev.p + (cur.p - prev.p) * r,
      };
      out.push(np);
      carry = 0;
    }
    carry += dist - t;
    prev = cur;
  }
  const last = points[points.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > spacing * 0.4) out.push(last);
  return out;
}

/** Bounding-Box über alle Striche. */
export function strokesBounds(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    for (const pt of s) {
      if (pt.x < x0) x0 = pt.x;
      if (pt.y < y0) y0 = pt.y;
      if (pt.x > x1) x1 = pt.x;
      if (pt.y > y1) y1 = pt.y;
    }
  }
  if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0, empty: true };
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, empty: false };
}

/* ---------- Stifte ---------- */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Baut einen Stift. `width` ist die Strichbreite in der Einheit, in der
 * später gemalt wird (px auf dem Schirm, pt im PDF).
 *
 * Die drei Typen bilden die GoodNotes-Werkzeuge nach:
 *   ballpoint — Kugelschreiber, überall gleich dick, kein Druck
 *   fountain  — Füller, druckabhängig, Empfindlichkeit einstellbar
 *   brush     — Pinsel, stark druckabhängig
 *
 * Der Kugelschreiber ist kein Sonderfall der anderen: er wird als Pfad
 * mit fester Linienbreite gezeichnet statt als gefülltes Band. Das ist
 * schneller, im PDF um ein Vielfaches kleiner — und vor allem ist es
 * das, was einen Kugelschreiber ausmacht.
 */
export function makePen(type, width, sensitivity = 0.5) {
  const w = Math.max(0.05, width);
  let widthFn;

  if (type === 'brush') {
    widthFn = (p) => w * (0.25 + 1.5 * clamp01(p ?? 0.5));
  } else if (type === 'fountain') {
    const s = clamp01(sensitivity);
    widthFn = (p) => w * ((1 - s) + s * (0.45 + 1.05 * clamp01(p ?? 0.5)));
  } else {
    widthFn = () => w;
  }

  return { type, width: w, constant: type === 'ballpoint', widthFn };
}

/* ---------- Umriss ---------- */

/**
 * Berechnet den Umriss eines Strichs mit veränderlicher Breite: ein
 * geschlossenes Band plus die beiden runden Kappen.
 *
 * Canvas und PDF benutzen dieselbe Funktion — so kann die Vorschau
 * gar nicht anders aussehen als der Export.
 */
export function strokeOutline(pts, pen, step) {
  const P = resample(pts, step);
  if (P.length < 2) return null;

  const left = [], right = [];
  for (let i = 0; i < P.length; i++) {
    const prev = P[Math.max(0, i - 1)];
    const next = P[Math.min(P.length - 1, i + 1)];
    let tx = next.x - prev.x, ty = next.y - prev.y;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len; ty /= len;
    const nx = -ty, ny = tx;
    const hw = pen.widthFn(P[i].p) / 2;
    left.push({ x: P[i].x + nx * hw, y: P[i].y + ny * hw });
    right.push({ x: P[i].x - nx * hw, y: P[i].y - ny * hw });
  }

  return {
    left,
    right,
    capA: { x: P[0].x, y: P[0].y, r: pen.widthFn(P[0].p) / 2 },
    capB: { x: P[P.length - 1].x, y: P[P.length - 1].y, r: pen.widthFn(P[P.length - 1].p) / 2 },
  };
}

/* ---------- Zeichnen ---------- */

/**
 * Malt einen Strich. Erwartet Punkte in Gerätekoordinaten.
 * Die Farbe kommt aus ctx.fillStyle bzw. ctx.strokeStyle.
 */
export function paintStroke(ctx, pts, pen) {
  if (!pts.length) return;

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, pen.widthFn(pts[0].p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Kugelschreiber: einfach den Mittelpfad ziehen.
  if (pen.constant) {
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = pen.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const o = strokeOutline(pts, pen, Math.max(0.6, pen.width * 0.55));
  if (!o) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, pen.widthFn(pts[0].p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(o.left[0].x, o.left[0].y);
  for (let i = 1; i < o.left.length; i++) ctx.lineTo(o.left[i].x, o.left[i].y);
  for (let i = o.right.length - 1; i >= 0; i--) ctx.lineTo(o.right[i].x, o.right[i].y);
  ctx.closePath();
  ctx.fill();

  for (const c of [o.capA, o.capB]) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

/* ---------- Transformation ---------- */

/**
 * Baut eine 2x3-Matrix, die Glyphen-em-Koordinaten auf die Seite abbildet.
 * Der Ursprung (0, baseline) landet bei (x, y).
 */
export function glyphMatrix({ x, y, size, rot = 0, sx = 1, sy = 1, slant = 0 }) {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const sh = Math.tan(slant);
  const ax = size * sx, ay = size * sy;

  // local = (gx*ax, (gy - baseline)*ay)  ->  shear  ->  rotate  ->  translate
  // shear:  x' = x - y*sh ;  y' = y
  // rotate: x'' = x'cos - y'sin ; y'' = x'sin + y'cos
  return {
    apply(gx, gy) {
      const lx = gx * ax;
      const ly = (gy - EM.baseline) * ay;
      const shx = lx - ly * sh;
      return {
        x: x + shx * cos - ly * sin,
        y: y + shx * sin + ly * cos,
      };
    },
  };
}

/** Wendet eine Matrix auf alle Striche an und liefert Gerätekoordinaten. */
export function mapStrokes(strokes, m) {
  return strokes.map((s) => s.map((pt) => {
    const q = m.apply(pt.x, pt.y);
    return { x: q.x, y: q.y, p: pt.p };
  }));
}
