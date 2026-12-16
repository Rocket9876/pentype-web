/* ============================================================
   capture.js — der Schreibblock, auf dem einzelne Zeichen
   erfasst werden, plus die Vorschau-Miniaturen.
   ============================================================ */

import { EM, smooth, strokesBounds, paintStroke, resample, makePen } from './strokes.js';
import { notePointer, isPalm } from './pointer.js';

/* Innenmaße des Erfassungs-Canvas (CSS-px, DPR kommt oben drauf). */
/*
 * Der Block zeigt eine Zeile linierten Papiers, nicht einen Setzkasten:
 * zwei graue Linien im echten Abstand, dazwischen wird geschrieben. Vorher
 * standen hier vier gestrichelte Linien mit den Beschriftungen Oberlänge,
 * x-Höhe, Grundlinie, Unterlänge — fachlich richtig und trotzdem unbrauchbar,
 * weil niemand beim Schreiben an Unterlängen denkt. Wer auf Papier schreibt,
 * sieht eine Linie und weiß Bescheid.
 *
 * Die Grundlinie sitzt bei 255 + 0,74 · 318 = 490, die Zeile darüber im
 * Abstand einer Papierzeile. Darunter bleibt Platz für Unterlängen.
 */
const CAP = { w: 640, h: 620, originX: 64, originY: 255, em: 318 };

/* Farbe und Stärke der GoodNotes-Linien, aus deren Vorlagen ausgemessen. */
/*
 * Tinte und Linien kommen aus dem Stilbogen, nicht aus fest verdrahteten
 * Werten: die Leinwände sind durchsichtig und liegen auf der Flächenfarbe
 * des gewählten Designs. Ein festes Dunkelblau war auf dunklem Grund schon
 * vorher kaum zu sehen — mit mehreren Designs wäre es unbrauchbar.
 */
function token(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
const glyphInk = () => token('--glyph-ink', '#1c3f7a');
const ruleColor = () => token('--glyph-rule', 'rgba(208,210,211,1)');

/* Zeilenabstand der GoodNotes-Vorlage „liniert": 25 pt. */
const RULING_MM = 25 * 25.4 / 72;

/* Seitenabstand links/rechts einer Glyphe, in em. */
const SIDE_BEARING = 0.042;

/* Punktabstand gespeicherter Glyphen, in em. Bei 8 mm em sind das 0,1 mm. */
const GLYPH_SPACING = 0.0125;
const MIN_ADVANCE = 0.17;

/* ---------- Druck ---------- */

/**
 * Apple Pencil liefert echten Druck. Finger und Maus liefern 0 oder konstant
 * 0.5 — dann leiten wir die Strichstärke aus der Geschwindigkeit ab
 * (langsam = fest aufgedrückt), was von Hand geschrieben deutlich echter wirkt.
 */
function derivePressure(raw) {
  const vals = raw.map((p) => p.pressure ?? 0);
  const mean = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length || 1);

  if (variance > 0.0015 && mean > 0.01) {
    return raw.map((p) => ({ x: p.x, y: p.y, p: Math.min(1, Math.max(0.15, p.pressure)) }));
  }

  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[Math.max(0, i - 1)];
    const b = raw[Math.min(raw.length - 1, i + 1)];
    const dt = Math.max(1, (b.t ?? 0) - (a.t ?? 0));
    const speed = Math.hypot(b.x - a.x, b.y - a.y) / dt; // px/ms
    const p = 1 - Math.min(1, speed / 1.6);
    out.push({ x: raw[i].x, y: raw[i].y, p: 0.32 + 0.58 * p });
  }
  // Anlauf und Auslauf dünner — wie beim Absetzen der Feder.
  const fade = Math.min(4, Math.floor(out.length / 4));
  for (let i = 0; i < fade; i++) {
    const k = (i + 1) / (fade + 1);
    out[i].p *= 0.45 + 0.55 * k;
    out[out.length - 1 - i].p *= 0.45 + 0.55 * k;
  }
  return out;
}

/* ---------- Normalisierung ---------- */

/**
 * Rechnet Canvas-Pixel in em-Koordinaten um und richtet die Glyphe so aus,
 * dass sie mit einem festen Seitenabstand an der Schreibposition sitzt.
 */
export function normalizeGlyph(strokesPx) {
  const em = CAP.em;
  let strokes = strokesPx.map((s) => {
    const norm = s.map((pt) => ({
      x: (pt.x - CAP.originX) / em,
      y: (pt.y - CAP.originY) / em,
      p: pt.p,
    }));
    // Auf festen em-Abstand ausdünnen: das hält die Datenbank klein und
    // sorgt dafür, dass jede Glyphe gleich dicht abgetastet ist —
    // unabhängig davon, wie schnell sie geschrieben wurde.
    return resample(norm, GLYPH_SPACING);
  });

  const b = strokesBounds(strokes);
  if (b.empty || (b.w < 0.004 && b.h < 0.004)) return null;

  const shift = SIDE_BEARING - b.x0;
  strokes = strokes.map((s) => s.map((pt) => ({ x: pt.x + shift, y: pt.y, p: pt.p })));

  const advance = Math.max(MIN_ADVANCE, b.w + SIDE_BEARING * 2);

  return {
    strokes,
    advance,
    lsb: SIDE_BEARING,
    height: b.h,
    createdAt: Date.now(),
  };
}

/* ---------- Miniatur einer Glyphe ---------- */

/**
 * Malt eine Variante in eine Zelle — bewusst NICHT formatfüllend.
 *
 * Alle Zeichen benutzen denselben em-Maßstab, damit das Raster die echten
 * Proportionen zeigt: „l“ ragt hoch, „a“ bleibt klein, „p“ hängt durch.
 * Genau daran erkennt man beim Schreiben, ob die Handschrift stimmig ist.
 */
export function paintGlyphPreview(canvas, variant, color = null) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 60;
  const h = canvas.clientHeight || 60;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!variant) return;

  const b = strokesBounds(variant.strokes);
  if (b.empty) return;

  // em-Kasten (Ober- bis Unterlänge) mittig in die Zelle legen.
  const em = Math.min(w, h) * 0.80;
  const top = (h - em) / 2;
  // Sehr breite Zeichen dürfen schrumpfen, damit sie nicht anstoßen.
  const squeeze = Math.min(1, (w * 0.86) / Math.max(b.w * em, 1e-6));
  const sc = em * squeeze;
  const ox = w / 2 - (b.x0 + b.w / 2) * sc;

  ctx.fillStyle = color || glyphInk();
  const pen = makePen('fountain', Math.max(0.7, sc * 0.030), 0.45);
  for (const s of variant.strokes) {
    const pts = s.map((pt) => ({ x: pt.x * sc + ox, y: pt.y * sc + top, p: pt.p }));
    paintStroke(ctx, pts, pen);
  }
}

/* ---------- Der Schreibblock ---------- */

export class GlyphPad {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    /*
     * Der Block zeigt den Strich so, wie er später gesetzt wird. Wer mit
     * Kugelschreiber schreibt, soll beim Erfassen keinen Füller sehen —
     * sonst wählt man Buchstabenformen, die nachher anders wirken.
     */
    this.pen = makePen('ballpoint', 3.4);
    this.xHeightMm = 2.5;   // bis setPen() das Set kennt
    this.refLine = null;    // gemessene Höhe der eigenen Zeichen
    this.refGlyph = null;   // Nachbarbuchstabe als Größenvergleich
    this.strokes = [];      // fertige Striche (px, mit p)
    this.current = null;    // laufender Strich (roh)
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.onChange = () => {};
    this._bind();
    this.resize();
  }

  resize() {
    const c = this.canvas;
    c.width = Math.round(CAP.w * this.dpr);
    c.height = Math.round(CAP.h * this.dpr);
    c.style.aspectRatio = `${CAP.w} / ${CAP.h}`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.draw();
  }

  _pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * CAP.w,
      y: ((e.clientY - r.top) / r.height) * CAP.h,
      pressure: e.pressure,
      t: e.timeStamp,
    };
  }

  _bind() {
    const c = this.canvas;

    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      notePointer(e);

      /*
       * Erst abfangen, dann aussteigen — nicht umgekehrt.
       *
       * Hier stand das preventDefault() UNTER der Handballenprüfung. Eine
       * aufliegende Hand wurde dadurch zwar nicht gezeichnet, aber auch
       * nicht geschluckt: Safari bekam die Berührung und machte einen
       * Langdruck daraus, mitsamt „Kopieren / Nachschlagen / Übersetzen".
       * Beim Schreiben einer Verbindung legt man die Hand für den zweiten
       * Buchstaben neu auf — genau dann kam es.
       */
      e.preventDefault();
      if (isPalm(e)) return;          // aufliegende Handkante
      try { c.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
      this.current = [this._pos(e)];
      this.draw();
    });

    c.addEventListener('pointermove', (e) => {
      if (!this.current) return;
      e.preventDefault();
      // Bei Apple Pencil liefert der Browser mehrere Zwischenpunkte pro Frame.
      const evts = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evts) this.current.push(this._pos(ev));
      this.draw();
    });

    const end = (e) => {
      if (!this.current) return;
      if (this.current.length) {
        const withP = derivePressure(this.current);
        this.strokes.push(smooth(withP, 2));
      }
      this.current = null;
      this.draw();
      this.onChange();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', end);
  }

  /**
   * Stellt den Stift ein. `widthMm` ist die Stiftgröße wie in GoodNotes,
   * `xHeightMm` die Höhe, in der später gesetzt wird — aus beidem ergibt
   * sich, wie dick der Strich im Verhältnis zur Schrift ist.
   */
  setPen(type, widthMm, sensitivity = 0.5, xHeightMm = 2.5) {
    this.xHeightMm = xHeightMm;           // bestimmt auch den Zeilenabstand
    const emMm = xHeightMm / (EM.baseline - EM.xheight);
    const pxPerMm = CAP.em / emMm;
    this.pen = makePen(type, Math.max(1, widthMm * pxPerMm), sensitivity);
    this.draw();
  }

  /**
   * Bezug aus der eigenen Handschrift: eine Höhenlinie und ein Nachbar.
   *
   * Der blasse Druckbuchstabe kann nicht als Maß dienen — er ist nicht die
   * Schrift des Schreibenden und stiftet mehr Verwirrung als Nutzen. Sobald
   * genug eigene Zeichen da sind, tritt an seine Stelle das, was wirklich
   * passen soll: die gemessene Höhe der schon geschriebenen Zeichen und ein
   * Nachbarbuchstabe daneben, wie beim Schreiben im Wort.
   *
   * @param {?number} lineY   Höhe der Linie in em-Koordinaten (0 = Oberlänge)
   * @param {?object} nachbar Glyphe {strokes} in em-Koordinaten
   * @param {?string} zeichen welches Zeichen der Nachbar ist
   */
  setReference(lineY, nachbar, zeichen = null) {
    this.refLine = lineY;
    this.refGlyph = nachbar;
    this.refChar = nachbar ? zeichen : null;
    this.draw();
  }

  clear() { this.strokes = []; this.current = null; this.draw(); this.onChange(); }
  undo() { this.strokes.pop(); this.draw(); this.onChange(); }
  isEmpty() { return this.strokes.length === 0; }

  /** Vorhandene Variante zum Nachbearbeiten laden. */
  load(variant) {
    this.strokes = [];
    if (variant) {
      this.strokes = variant.strokes.map((s) =>
        s.map((pt) => ({
          x: pt.x * CAP.em + CAP.originX,
          y: pt.y * CAP.em + CAP.originY,
          p: pt.p,
        })));
    }
    this.current = null;
    this.draw();
  }

  toGlyph() { return normalizeGlyph(this.strokes); }

  /** Hilfslinien + Geisterbuchstabe + bisherige Striche. */
  draw(ghostChar = this.ghostChar) {
    this.ghostChar = ghostChar;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, CAP.w, CAP.h);

    const { originX: ox, originY: oy, em } = CAP;
    const yAsc = oy + EM.ascender * em;
    const yBase = oy + EM.baseline * em;

    /*
     * Der Druckbuchstabe nur, solange es keinen eigenen Bezug gibt. Sobald
     * eigene Zeichen da sind, ist er überflüssig und stört bloß.
     */
    if (ghostChar && !this.refGlyph) {
      ctx.save();
      ctx.fillStyle = 'rgba(120,112,98,.20)';
      ctx.font = `${em * 0.74}px "Iowan Old Style", Georgia, serif`;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(ghostChar, ox + 6, yBase);
      ctx.restore();
    }

    /*
     * Zwei Papierlinien, wie im Heft: die zum Draufschreiben und die darüber.
     * Ihr Abstand ist der echte — bei 2,5 mm x-Höhe misst eine Zeile 8,8 mm,
     * also gut anderthalb em. Damit stimmt das Größenverhältnis, an das die
     * Hand vom Papier her gewöhnt ist.
     */
    /*
     * Dicke in Leinwandpunkten, damit auf dem Bildschirm immer rund ein
     * Punkt herauskommt: bei „winzig" wird die Leinwand auf ein Viertel
     * verkleinert, eine feste Linie von 1,6 wäre dort kaum zu sehen.
     */
    const linePx = Math.max(1.6, CAP.w / (this.canvas.clientWidth || CAP.w));
    const rule = (y) => {
      ctx.save();
      ctx.fillStyle = ruleColor();
      ctx.fillRect(0, Math.round(y), CAP.w, linePx);
      ctx.restore();
    };
    const emMm = this.xHeightMm / (EM.baseline - EM.xheight);
    const rulingPx = (RULING_MM / emMm) * em;
    rule(yBase);
    // Die Zeile darüber nur, wenn sie nicht in die Schrift hineinragt.
    if (yBase - rulingPx < yAsc - 6) rule(yBase - rulingPx);

    /*
     * Nachbarbuchstabe: blass, links vor der Schreibstelle, auf derselben
     * Grundlinie. Wer daneben schreibt, trifft die Größe von selbst — so
     * zeichnen Schriftgestalter jede Glyphe zwischen ein n und ein o.
     */
    if (this.refGlyph) {
      ctx.save();
      ctx.fillStyle = 'rgba(120,112,98,.22)';
      const b = strokesBounds(this.refGlyph.strokes);
      // Rechts daneben: links vom Schreibanfang sind nur 64 Punkte Platz,
      // ein Buchstabe braucht rund 170.
      const dx = ox + em * 0.95 - b.x0 * em;
      for (const st of this.refGlyph.strokes) {
        paintStroke(ctx, st.map((pt) => ({
          x: pt.x * em + dx, y: pt.y * em + oy, p: pt.p,
        })), this.pen);
      }
      ctx.restore();
    }

    /*
     * Eine einzige gestrichelte Linie, und zwar die, auf die es bei DIESEM
     * Zeichen ankommt: bei a die x-Höhe, bei h die Oberlänge, bei g die
     * Unterlänge. Ihre Höhe ist der Mittelwert der schon geschriebenen
     * Zeichen derselben Art — also die eigene Schrift, kein Sollwert.
     */
    if (this.refLine != null) {
      const y = oy + this.refLine * em;
      ctx.save();
      ctx.strokeStyle = 'rgba(120,112,98,.42)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = Math.max(1.2, linePx * 0.8);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(CAP.w, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // Tinte, mit dem eingestellten Stift — nicht mit einem festen.
    ctx.fillStyle = glyphInk();
    for (const s of this.strokes) paintStroke(ctx, s, this.pen);
    if (this.current && this.current.length) {
      const live = this.current.map((p) => ({ x: p.x, y: p.y, p: 0.7 }));
      paintStroke(ctx, resample(live, 1.2), this.pen);
    }
  }
}

export { CAP };
