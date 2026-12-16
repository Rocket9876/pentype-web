/* ============================================================
   zeichnung.js — Schaubilder aus Excalidraw

   Excalidraw kann Kästen, Kreise und Pfeile zeichnen, PenType kann die
   Handschrift. Hier kommt beides zusammen: eine .excalidraw-Datei (oder
   das, was Excalidraw beim Kopieren in die Zwischenablage legt) wird zu

     formen    Rechteck, Ellipse, Vieleck (Raute, gedrehtes Rechteck)
     pfeile    Linien und Pfeile, gerade oder gebogen
     striche   Freihandlinien
     texte     Beschriftungen — gesetzt werden sie im Renderer, in der
               Handschrift des Nutzers

   alles in Millimetern auf der Seite.

   Aussehen wie in GoodNotes, nicht wie in Excalidraw: gerade Linien,
   saubere Ecken. Die Wackeligkeit von Excalidraw gehört zu Excalidraw;
   in GoodNotes werden daraus echte Formen und echte Pfeile, die man dort
   verschieben, größer ziehen und umfärben kann (siehe goodnotes.js).

   Dieses Modul kennt den Renderer nicht — der Renderer kennt es. Sonst
   importierten sich die beiden gegenseitig.
   ============================================================ */

/* Excalidraws Grundfarbe für Striche und Text. Text in dieser Farbe
 * bekommt die Tintenfarbe des Nutzers — wer blau schreibt, will auch die
 * Beschriftung blau. Formen behalten sie. */
const GRUNDFARBEN = new Set(['#1e1e1e', '#000000', '#000', '#343a40', '#1b1b1f']);

/** Bis hierhin gilt eine Schrift als Freihandtext, nicht als Beschriftung. */
const ART_FORM = new Set(['rectangle', 'ellipse', 'diamond']);
const ART_LINIE = new Set(['arrow', 'line']);

/* Excalidraw setzt gebundenen Text 5 px vom Rand seines Behälters. */
const TEXT_RAND = 5;

/* Wie groß die x-Höhe der Handschrift gegenüber Excalidraws Schriftgröße
 * ist. Eine Druckschrift hat Großbuchstaben von etwa 0,7 der
 * Schriftgröße; die Handschrift reicht 1,85 x-Höhen über die Grundlinie. */
const XH_JE_SCHRIFTGROESSE = 0.46;

/** Die kleinste Beschriftung — kleiner liest sie niemand mehr. */
export const BESCHRIFTUNG_MIN_XH = 1.0;

/* ---------- Einlesen ---------- */

/**
 * Liest eine Excalidraw-Szene.
 *
 * Nimmt die gespeicherte Datei ({type:"excalidraw"}) genauso wie das, was
 * Excalidraw beim Kopieren in die Zwischenablage legt
 * ({type:"excalidraw/clipboard"}). Auf dem iPad ist das der kürzere Weg:
 * in Excalidraw alles auswählen, kopieren, in PenType einfügen.
 *
 * @returns {{elemente: object[], box: {x,y,w,h}}}
 * @throws {Error} mit einer Meldung, die man dem Nutzer zeigen kann
 */
export function excalidrawLesen(text) {
  let d;
  try {
    d = JSON.parse(String(text || '').trim());
  } catch {
    throw new Error('Das ist keine Excalidraw-Zeichnung.');
  }
  const roh = Array.isArray(d) ? d : d && Array.isArray(d.elements) ? d.elements : null;
  if (!roh || (d.type && !/^excalidraw/.test(d.type))) throw new Error('Das ist keine Excalidraw-Zeichnung.');
  const liste = kurzformAufloesen(roh);

  const elemente = [];
  for (const e of liste) {
    if (!e || e.isDeleted || typeof e.type !== 'string') continue;
    if (!ART_FORM.has(e.type) && !ART_LINIE.has(e.type) && e.type !== 'text' && e.type !== 'freedraw') continue;
    const zahl = (v, s = 0) => (Number.isFinite(+v) ? +v : s);
    const el = {
      id: String(e.id || elemente.length),
      type: e.type,
      x: zahl(e.x), y: zahl(e.y),
      width: zahl(e.width), height: zahl(e.height),
      angle: zahl(e.angle),
      strokeColor: e.strokeColor, backgroundColor: e.backgroundColor,
      fillStyle: e.fillStyle, strokeWidth: zahl(e.strokeWidth, 2),
      strokeStyle: e.strokeStyle, opacity: zahl(e.opacity, 100),
      roundness: e.roundness && typeof e.roundness === 'object' ? { type: zahl(e.roundness.type) } : null,
    };
    if (ART_LINIE.has(e.type) || e.type === 'freedraw') {
      el.points = (Array.isArray(e.points) ? e.points : [])
        .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
        .map((p) => [+p[0], +p[1]]);
      if (el.points.length < 2) continue;
      el.startArrowhead = e.startArrowhead || null;
      el.endArrowhead = e.type === 'arrow' && e.endArrowhead === undefined ? 'arrow' : (e.endArrowhead || null);
      el.elbowed = !!e.elbowed;
    }
    if (e.type === 'text') {
      el.text = String(e.text ?? '');
      el.originalText = String(e.originalText ?? e.text ?? '');
      el.fontSize = zahl(e.fontSize, 20);
      el.textAlign = e.textAlign || 'left';
      el.verticalAlign = e.verticalAlign || 'top';
      el.containerId = e.containerId || null;
      if (!el.originalText.trim()) continue;
    }
    elemente.push(el);
  }
  if (!elemente.length) throw new Error('In der Zeichnung ist nichts, was PenType übernehmen kann.');

  const box = rahmen(elemente);
  return { elemente, box };
}

/*
 * Claudes Excalidraw-Werkzeug schreibt eine Kurzform: die Beschriftung
 * steht als `label` direkt am Kasten oder Pfeil, freier Text kommt ohne
 * Breite und Höhe, dazwischen stehen Kamerafahrten und Löschbefehle.
 * Excalidraw selbst macht daraus beim Öffnen eine vollständige Szene —
 * hier geschieht dasselbe, damit Claude die Zeichnung auch direkt an
 * PenType schicken kann, wie sie ist.
 */
function kurzformAufloesen(roh) {
  const geloescht = new Set();
  for (const e of roh) {
    if (e && e.type === 'delete') String(e.ids || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => geloescht.add(x));
  }
  const out = [];
  for (const e of roh) {
    if (!e || typeof e !== 'object' || /^(cameraUpdate|delete|restoreCheckpoint)$/.test(e.type)) continue;
    if (geloescht.has(e.id) || geloescht.has(e.containerId)) continue;
    const el = { ...e };
    const lab = el.label && typeof el.label === 'object' && String(el.label.text || '').trim() ? el.label : null;
    delete el.label;

    if (el.type === 'text' && (!(+el.width > 0) || !(+el.height > 0))) {
      const fs = +el.fontSize || 20;
      const zeilen = String(el.text || '').split('\n');
      el.width = Math.max(...zeilen.map((z) => z.length)) * fs * 0.55;
      el.height = zeilen.length * fs * 1.25;
    }
    if (el.type === 'arrow' && el.endArrowhead === undefined) el.endArrowhead = 'arrow';
    out.push(el);

    if (lab) {
      const fs = +lab.fontSize || 20;
      const text = String(lab.text);
      const zeilen = text.split('\n');
      const w = Math.max(...zeilen.map((z) => z.length)) * fs * 0.55;
      const h = zeilen.length * fs * 1.25;
      let cx = (+el.x || 0) + (+el.width || 0) / 2, cy = (+el.y || 0) + (+el.height || 0) / 2;
      if (Array.isArray(el.points) && el.points.length > 1) {
        /* Am Pfeil: die Mitte des mittleren Stücks, wie in Excalidraw. */
        const i = Math.floor((el.points.length - 1) / 2);
        const a = el.points[i], b = el.points[i + 1];
        cx = (+el.x || 0) + (a[0] + b[0]) / 2;
        cy = (+el.y || 0) + (a[1] + b[1]) / 2;
      }
      out.push({
        type: 'text', id: `${el.id || out.length}-beschriftung`,
        x: cx - w / 2, y: cy - h / 2, width: w, height: h,
        text, originalText: text, fontSize: fs,
        textAlign: 'center', verticalAlign: 'middle',
        containerId: el.id, strokeColor: lab.strokeColor || '#1e1e1e',
      });
    }
  }
  return out;
}

/** Die Punkte eines Elements in Szenenkoordinaten, samt Drehung. */
function szenenPunkte(e) {
  const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
  const dreh = (px, py) => {
    if (!e.angle) return { x: px, y: py };
    const c = Math.cos(e.angle), s = Math.sin(e.angle);
    return { x: cx + (px - cx) * c - (py - cy) * s, y: cy + (px - cx) * s + (py - cy) * c };
  };
  if (e.points) return e.points.map(([px, py]) => dreh(e.x + px, e.y + py));
  return [
    dreh(e.x, e.y), dreh(e.x + e.width, e.y),
    dreh(e.x + e.width, e.y + e.height), dreh(e.x, e.y + e.height),
  ];
}

function rahmen(elemente) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of elemente) {
    const rand = (e.strokeWidth || 0) / 2;
    for (const p of szenenPunkte(e)) {
      x0 = Math.min(x0, p.x - rand); y0 = Math.min(y0, p.y - rand);
      x1 = Math.max(x1, p.x + rand); y1 = Math.max(y1, p.y + rand);
    }
  }
  const luft = 4;
  return { x: x0 - luft, y: y0 - luft, w: Math.max(1, x1 - x0 + 2 * luft), h: Math.max(1, y1 - y0 + 2 * luft) };
}

/* ---------- Farben ---------- */

function hex(farbe) {
  if (typeof farbe !== 'string') return null;
  const f = farbe.trim().toLowerCase();
  if (f === 'transparent' || f === 'none' || !f) return null;
  let m = f.match(/^#([0-9a-f]{3})$/);
  if (m) return '#' + m[1].split('').map((c) => c + c).join('');
  m = f.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) return '#' + m[1];
  return null;
}

/* ---------- Geometrie ---------- */

/**
 * Rechnet eine Zeichnung auf ihren Platz auf der Seite um.
 *
 * @param {object} z   {elemente, box} aus excalidrawLesen()
 * @param {object} im  der Platz: {x, y, w, h} in mm
 * @returns {{formen, pfeile, striche, texte, massstab}}
 */
export function zeichnungGeometrie(z, im) {
  const box = z.box;
  const s = im.w / box.w;
  const X = (x) => im.x + (x - box.x) * s;
  const Y = (y) => im.y + (y - box.y) * s;
  const P = (p) => ({ x: X(p.x), y: Y(p.y) });
  const breite = (e) => Math.min(2, Math.max(0.2, (e.strokeWidth || 2) * s));
  const muster = (e) => (e.strokeStyle === 'dashed' ? 'gestrichelt' : e.strokeStyle === 'dotted' ? 'gepunktet' : null);
  const deckkraft = (e) => Math.max(0.05, Math.min(1, (e.opacity ?? 100) / 100));

  /* Ohne Randfarbe („transparent") bleibt nur die Füllung. */
  const strich = (e) => ({
    farbe: hex(e.strokeColor) || '#1e1e1e',
    breite: breite(e),
    muster: muster(e),
    deckkraft: e.strokeColor === 'transparent' || e.strokeWidth === 0 ? 0 : deckkraft(e),
  });
  const fuellung = (e) => {
    const f = hex(e.backgroundColor);
    if (!f) return null;
    /* Schraffur gibt es in GoodNotes nicht. Sie ist in Excalidraw aber
     * nur angedeutet, das Papier scheint durch — deshalb halb durchsichtig. */
    const dicht = e.fillStyle === 'solid' ? 1 : 0.45;
    return { farbe: f, deckkraft: dicht * deckkraft(e) };
  };

  const formen = [], pfeile = [], striche = [], texte = [];
  const nachId = new Map(z.elemente.map((e) => [e.id, e]));

  /* Beschriftungen gerader Pfeile: wo sie stehen, wird die Linie
   * unterbrochen — wie in Excalidraw. */
  const aufPfeil = new Map();
  for (const e of z.elemente) {
    const b = e.type === 'text' && nachId.get(e.containerId);
    if (b && ART_LINIE.has(b.type) && !(b.roundness && !b.elbowed && b.points.length > 2)) {
      aufPfeil.set(b.id, labelRechteck(e, s, X, Y));
    }
  }

  for (const e of z.elemente) {
    if (ART_FORM.has(e.type)) {
      const gedreht = e.angle && Math.abs(Math.sin(e.angle)) > 1e-3;
      if (e.type === 'rectangle' && !gedreht) {
        const m = Math.min(e.width, e.height);
        /* Excalidraw: „adaptive" Rundung 32 px, ab kleinen Kästen ein
         * Viertel der kürzeren Seite; „proportional" immer ein Viertel. */
        const r = !e.roundness ? 0 : e.roundness.type === 3 ? (m <= 128 ? m * 0.25 : 32) : m * 0.25;
        formen.push({ art: 'rechteck', x: X(e.x), y: Y(e.y), w: e.width * s, h: e.height * s, radius: r * s, strich: strich(e), fuellung: fuellung(e) });
      } else if (e.type === 'ellipse') {
        /* Eine gedrehte Ellipse kennt GoodNotes' Form nicht; sie bleibt
         * aufrecht. Das kommt in Schaubildern praktisch nie vor. */
        formen.push({ art: 'ellipse', x: X(e.x), y: Y(e.y), w: e.width * s, h: e.height * s, strich: strich(e), fuellung: fuellung(e) });
      } else {
        const ecken = e.type === 'diamond'
          ? (() => {
            const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
            const roh = [{ x: cx, y: e.y }, { x: e.x + e.width, y: cy }, { x: cx, y: e.y + e.height }, { x: e.x, y: cy }];
            return roh.map((p) => drehe(p, e));
          })()
          : szenenPunkte(e);
        formen.push(vieleck(ecken.map(P), strich(e), fuellung(e)));
      }
      continue;
    }

    if (ART_LINIE.has(e.type)) {
      const punkte = szenenPunkte(e).map(P);
      const geschlossen = e.type === 'line' && punkte.length > 3
        && Math.hypot(punkte[0].x - punkte.at(-1).x, punkte[0].y - punkte.at(-1).y) < 0.5;
      if (geschlossen && hex(e.backgroundColor)) {
        formen.push(vieleck(punkte.slice(0, -1), strich(e), fuellung(e)));
        continue;
      }
      const kopf = (k) => (!k ? 0 : /triangle|diamond|circle|dot/.test(k) && !/outline/.test(k) ? 2 : 1);
      const anfang = e.type === 'arrow' ? kopf(e.startArrowhead) : 0;
      const ende = e.type === 'arrow' ? kopf(e.endArrowhead) : 0;
      const gebogen = !!e.roundness && !e.elbowed && punkte.length > 2;
      /* Ohne Spitzen ist es eine Linie — die wird Tinte, ein Strich wie
       * von Hand. Als GoodNotes-Pfeil ohne Spitze sähe sie aus wie ein
       * Formen-Werkzeug-Strich, und so zeichnet niemand Wurzeln. */
      const linie = !anfang && !ende && !muster(e);
      if (linie) {
        striche.push({
          punkte: gebogen ? kurvenPunkte(punkte) : punkte,
          farbe: hex(e.strokeColor) || '#1e1e1e',
          breite: breite(e),
        });
        continue;
      }
      if (gebogen) {
        pfeile.push({ punkte, gebogen, anfang, ende, strich: strich(e) });
        continue;
      }
      /* Gerade Stücke. Eckige Pfeile werden je Abschnitt ein gerader
       * Pfeil — einer mit Zwischenpunkten wäre in GoodNotes ein gebogener. */
      const label = aufPfeil.get(e.id);
      for (let i = 0; i + 1 < punkte.length; i++) {
        const a = punkte[i], b = punkte[i + 1];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 0.05) continue;
        const stueck = {
          punkte: [a, b], gebogen: false,
          anfang: i === 0 ? anfang : 0,
          ende: i === punkte.length - 2 ? ende : 0,
          strich: strich(e),
        };
        /* Ein Stück ohne Spitze (Mitte eines eckigen Pfeils, Hälfte vor
         * einer Beschriftung) wird Tinte, wie jede Linie. */
        const ablegen = (st2) => {
          if (st2.anfang || st2.ende || st2.strich.muster) pfeile.push(st2);
          else striche.push({ punkte: st2.punkte, farbe: st2.strich.farbe, breite: st2.strich.breite });
        };
        const luecke = label && schnittMitRechteck(a, b, label, 0.8);
        if (!luecke) { ablegen(stueck); continue; }
        const bei = (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (luecke[0] * len > 0.6) ablegen({ ...stueck, punkte: [a, bei(luecke[0])], ende: 0 });
        if ((1 - luecke[1]) * len > 0.6) ablegen({ ...stueck, punkte: [bei(luecke[1]), b], anfang: 0 });
      }
      continue;
    }

    if (e.type === 'freedraw') {
      striche.push({ punkte: szenenPunkte(e).map(P), farbe: hex(e.strokeColor) || '#1e1e1e', breite: breite(e) });
      continue;
    }

    if (e.type === 'text') {
      const b = nachId.get(e.containerId);
      texte.push(b && aufPfeil.has(b.id)
        ? { ...beschriftung(e, null, s, X, Y, P), ...aufPfeil.get(b.id), ausrichtung: 'center', senkrecht: 'middle' }
        : beschriftung(e, b, s, X, Y, P));
    }
  }

  /*
   * GoodNotes legt seine Pfeile UNTER die Formen — ein Pfeil, der in eine
   * gefüllte Form hineinzeigt (auf die Äste in der Baumkrone), verschwand
   * dort hinter der Füllung. Die Reihenfolge in der Datei ändert daran
   * nichts. Solche Pfeile werden deshalb Tinte: Linie und Spitze als
   * Striche, und Tinte liegt immer obenauf.
   */
  const bleiben = [];
  for (const p of pfeile) {
    const enden = [p.punkte[0], p.punkte.at(-1)];
    const verdeckt = formen.some((f) => f.fuellung && f.fuellung.deckkraft > 0 && enden.some((q) => inForm(q, f)));
    if (!verdeckt) { bleiben.push(p); continue; }
    striche.push(...pfeilAlsTinte(p));
  }

  return { formen, pfeile: bleiben, striche, texte, massstab: s };
}

/** Liegt der Punkt in der Form? Rechteck, Ellipse oder Vieleck. */
function inForm(q, f) {
  const u = (q.x - f.x) / f.w, v = (q.y - f.y) / f.h;
  if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return false;
  if (f.art === 'ellipse') return (u - 0.5) ** 2 + (v - 0.5) ** 2 < 0.25;
  if (f.art === 'vieleck') {
    let drin = false;
    const e = f.ecken;
    for (let i = 0, j = e.length - 1; i < e.length; j = i++) {
      if ((e[i].y > v) !== (e[j].y > v) && u < ((e[j].x - e[i].x) * (v - e[i].y)) / (e[j].y - e[i].y) + e[i].x) drin = !drin;
    }
    return drin;
  }
  return true;
}

/** Ein Pfeil als Tintenstriche: die Linie und je Spitze ein Winkel (gefüllt: ein Dreieck). */
function pfeilAlsTinte(p) {
  const farbe = p.strich.farbe, breite = p.strich.breite;
  const linie = p.gebogen ? kurvenPunkte(p.punkte) : p.punkte;
  const out = [{ punkte: linie, farbe, breite }];
  const kopf = (art, von, nach) => {
    if (!art) return;
    const len = spitzenLaenge(breite);
    const a = Math.atan2(nach.y - von.y, nach.x - von.x);
    const l = { x: nach.x - len * Math.cos(a - 0.42), y: nach.y - len * Math.sin(a - 0.42) };
    const r = { x: nach.x - len * Math.cos(a + 0.42), y: nach.y - len * Math.sin(a + 0.42) };
    out.push({ punkte: art === 2 ? [l, nach, r, l] : [l, nach, r], farbe, breite });
  };
  kopf(p.ende, linie.at(-2), linie.at(-1));
  kopf(p.anfang, linie[1], linie[0]);
  return out;
}

function drehe(p, e) {
  if (!e.angle) return p;
  const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
  const c = Math.cos(e.angle), s = Math.sin(e.angle);
  return { x: cx + (p.x - cx) * c - (p.y - cy) * s, y: cy + (p.x - cx) * s + (p.y - cy) * c };
}

/** Ein Vieleck, wie GoodNotes es ablegt: Rahmen plus Ecken als Anteile davon. */
function vieleck(ecken, strich, fuellung) {
  const x0 = Math.min(...ecken.map((p) => p.x)), x1 = Math.max(...ecken.map((p) => p.x));
  const y0 = Math.min(...ecken.map((p) => p.y)), y1 = Math.max(...ecken.map((p) => p.y));
  const w = Math.max(0.01, x1 - x0), h = Math.max(0.01, y1 - y0);
  return {
    art: 'vieleck', x: x0, y: y0, w, h,
    ecken: ecken.map((p) => ({ x: (p.x - x0) / w, y: (p.y - y0) / h })),
    strich, fuellung,
  };
}

/**
 * Wohin eine Beschriftung kommt und wie groß sie ist.
 *
 * In einem Kasten füllt sie dessen Innenraum, mittig. An einem Pfeil
 * steht sie in Excalidraw MITTEN auf der Linie, die dafür unterbrochen
 * wird. Das kann ein GoodNotes-Pfeil nicht; die Handschrift stünde
 * durchgestrichen da. Deshalb rückt sie neben die Linie: über einen
 * waagerechten Pfeil, rechts neben einen senkrechten.
 */
function beschriftung(e, behaelter, s, X, Y, P) {
  const xh = Math.max(BESCHRIFTUNG_MIN_XH, e.fontSize * XH_JE_SCHRIFTGROESSE * s);
  const farbe = hex(e.strokeColor);
  const tinte = !farbe || GRUNDFARBEN.has(farbe);
  const basis = {
    id: e.id,
    xh,
    farbe: tinte ? null : farbe,
    ausrichtung: e.textAlign === 'right' ? 'right' : e.textAlign === 'center' ? 'center' : 'left',
    senkrecht: e.verticalAlign === 'middle' ? 'middle' : e.verticalAlign === 'bottom' ? 'bottom' : 'top',
  };

  if (behaelter && ART_FORM.has(behaelter.type)) {
    /* Der Innenraum: bei Ellipse und Raute kleiner als der Rahmen. */
    const anteil = behaelter.type === 'ellipse' ? Math.SQRT1_2 : behaelter.type === 'diamond' ? 0.5 : 1;
    const bw = behaelter.width * anteil - 2 * TEXT_RAND;
    const bh = behaelter.height * anteil - 2 * TEXT_RAND;
    const cx = behaelter.x + behaelter.width / 2, cy = behaelter.y + behaelter.height / 2;
    return {
      ...basis,
      text: e.originalText,
      x: X(cx - bw / 2), y: Y(cy - bh / 2), w: Math.max(2, bw * s), h: Math.max(2, bh * s),
      umbrechen: true,
    };
  }

  const text = e.text || e.originalText;
  const w = e.width * s, h = e.height * s;
  if (behaelter && ART_LINIE.has(behaelter.type)) {
    /* Am Pfeil: die Richtung der Linie dort, wo die Schrift steht. */
    const mitte = P({ x: e.x + e.width / 2, y: e.y + e.height / 2 });
    const pts = szenenPunkte(behaelter).map(P);
    let best = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = abstandZuStrecke(mitte, pts[i], pts[i + 1]);
      if (!best || d < best.d) best = { d, a: pts[i], b: pts[i + 1] };
    }
    const waagerecht = !best || Math.abs(best.b.x - best.a.x) >= Math.abs(best.b.y - best.a.y);
    const breit = Math.max(w * 1.6, w + 6);
    if (waagerecht) {
      return { ...basis, text, x: mitte.x - breit / 2, y: mitte.y - h - 0.6, w: breit, h, ausrichtung: 'center', senkrecht: 'bottom', umbrechen: false };
    }
    return { ...basis, text, x: mitte.x + 1.2, y: mitte.y - h / 2, w: breit, h, ausrichtung: 'left', senkrecht: 'middle', umbrechen: false };
  }

  /* Freier Text: die Handschrift ist breiter als Excalidraws Schrift —
   * Platz dafür in die Richtung, in die der Text ohnehin läuft. */
  const breit = Math.max(w * 1.5, w + 6);
  const x = basis.ausrichtung === 'center' ? X(e.x) - (breit - w) / 2 : basis.ausrichtung === 'right' ? X(e.x) - (breit - w) : X(e.x);
  return { ...basis, text, x, y: Y(e.y), w: breit, h: Math.max(h, xh * 2.6), umbrechen: false };
}

/* Wo die Beschriftung eines geraden Pfeils steht: an derselben Stelle wie
 * in Excalidraw, etwas breiter — die Handschrift läuft weiter als die
 * Schrift dort. */
function labelRechteck(e, s, X, Y) {
  const w = e.width * s * 1.15 + 1.0;
  const h = e.height * s;
  const cx = X(e.x + e.width / 2), cy = Y(e.y + e.height / 2);
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/**
 * Welches Stück einer Strecke im (vergrößerten) Rechteck liegt, als
 * [t0, t1] zwischen 0 und 1 — oder null, wenn sie es nicht berührt.
 * Liang-Barsky.
 */
function schnittMitRechteck(a, b, r, luft) {
  const x0 = r.x - luft, x1 = r.x + r.w + luft, y0 = r.y - luft, y1 = r.y + r.h + luft;
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? [t0, t1] : null;
}

function abstandZuStrecke(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/* ---------- Kurven ---------- */

/**
 * Glatte Kurve durch alle Punkte (Catmull-Rom), als kubische Bézierstücke:
 * [{c1, c2, p}]. So biegt auch GoodNotes seine runden Pfeile.
 */
export function kurveDurch(punkte) {
  const out = [];
  for (let i = 0; i + 1 < punkte.length; i++) {
    const p0 = punkte[i - 1] || punkte[i];
    const p1 = punkte[i];
    const p2 = punkte[i + 1];
    const p3 = punkte[i + 2] || p2;
    out.push({
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p: p2,
    });
  }
  return out;
}

/** Punkte entlang der glatten Kurve — für gebogene Linien, die Tinte werden. */
export function kurvenPunkte(punkte, je = 12) {
  const out = [punkte[0]];
  let p0 = punkte[0];
  for (const s of kurveDurch(punkte)) {
    for (let i = 1; i <= je; i++) {
      const t = i / je, u = 1 - t;
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * s.c1.x + 3 * u * t * t * s.c2.x + t * t * t * s.p.x,
        y: u * u * u * p0.y + 3 * u * u * t * s.c1.y + 3 * u * t * t * s.c2.y + t * t * t * s.p.y,
      });
    }
    p0 = s.p;
  }
  return out;
}

/* ---------- Malen (Vorschau und PDF) ---------- */

/** Strichmuster in mm, wie GoodNotes sie ablegt: 3 und 4 Strichbreiten, Punkte im Abstand von 2. */
export function strichMuster(muster, breite) {
  if (muster === 'gestrichelt') return [breite * 3, breite * 4];
  if (muster === 'gepunktet') return [0, breite * 2];
  return null;
}

/** Länge einer Pfeilspitze in mm. */
export const spitzenLaenge = (breite) => Math.max(2.4, breite * 5.5);

function pfad(ctx, f, k) {
  const x = f.x * k, y = f.y * k, w = f.w * k, h = f.h * k;
  ctx.beginPath();
  if (f.art === 'ellipse') {
    const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
    const kx = rx * 0.5522847498307936, ky = ry * 0.5522847498307936;
    ctx.moveTo(cx + rx, cy);
    ctx.bezierCurveTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry);
    ctx.bezierCurveTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy);
    ctx.bezierCurveTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry);
    ctx.bezierCurveTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy);
  } else if (f.art === 'vieleck') {
    f.ecken.forEach((p, i) => {
      const px = x + p.x * w, py = y + p.y * h;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    });
  } else {
    const r = Math.min((f.radius || 0) * k, w / 2, h / 2);
    const c = r * 0.5522847498307936;
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    if (r) ctx.bezierCurveTo(x + w - r + c, y, x + w, y + r - c, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    if (r) ctx.bezierCurveTo(x + w, y + h - r + c, x + w - r + c, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    if (r) ctx.bezierCurveTo(x + r - c, y + h, x, y + h - r + c, x, y + h - r);
    ctx.lineTo(x, y + r);
    if (r) ctx.bezierCurveTo(x, y + r - c, x + r - c, y, x + r, y);
  }
  ctx.closePath();
}

function strichStellen(ctx, st, k) {
  ctx.strokeStyle = st.farbe;
  ctx.lineWidth = st.breite * k;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = st.deckkraft ?? 1;
  const m = strichMuster(st.muster, st.breite);
  if (ctx.setLineDash) ctx.setLineDash(m ? m.map((v) => v * k) : []);
}

function spitze(ctx, spitzeArt, von, nach, st, k) {
  if (!spitzeArt) return;
  const len = spitzenLaenge(st.breite) * k;
  const a = Math.atan2(nach.y - von.y, nach.x - von.x);
  const w = 0.42;
  const p = { x: nach.x * k, y: nach.y * k };
  const l = { x: p.x - len * Math.cos(a - w), y: p.y - len * Math.sin(a - w) };
  const r = { x: p.x - len * Math.cos(a + w), y: p.y - len * Math.sin(a + w) };
  if (ctx.setLineDash) ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(l.x, l.y);
  ctx.lineTo(p.x, p.y);
  ctx.lineTo(r.x, r.y);
  if (spitzeArt === 2) {
    ctx.closePath();
    ctx.fillStyle = st.farbe;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(l.x, l.y); ctx.lineTo(p.x, p.y); ctx.lineTo(r.x, r.y); ctx.closePath();
  }
  ctx.stroke();
}

/**
 * Formen, Pfeile und Freihandstriche einer Seite. Kommt VOR der Schrift
 * auf die Leinwand — die Beschriftung liegt über dem Kasten, nicht darunter.
 */
export function zeichnungMalen(ctx, page, k) {
  if (!page || !(page.formen || page.pfeile || page.striche)) return;
  ctx.save();
  for (const f of page.formen || []) {
    if (f.fuellung) {
      pfad(ctx, f, k);
      ctx.globalAlpha = f.fuellung.deckkraft;
      ctx.fillStyle = f.fuellung.farbe;
      ctx.fill();
    }
    if (f.strich.deckkraft === 0) continue;
    pfad(ctx, f, k);
    strichStellen(ctx, f.strich, k);
    ctx.stroke();
  }
  for (const p of page.pfeile || []) {
    const pts = p.punkte;
    strichStellen(ctx, p.strich, k);
    ctx.beginPath();
    ctx.moveTo(pts[0].x * k, pts[0].y * k);
    if (p.gebogen) {
      for (const s of kurveDurch(pts)) ctx.bezierCurveTo(s.c1.x * k, s.c1.y * k, s.c2.x * k, s.c2.y * k, s.p.x * k, s.p.y * k);
    } else {
      for (const q of pts.slice(1)) ctx.lineTo(q.x * k, q.y * k);
    }
    ctx.stroke();
    /* Die Spitze zeigt in die Richtung, aus der die Linie kommt — bei
     * einer Kurve die ihres letzten Stücks. */
    const kurve = p.gebogen ? kurveDurch(pts) : null;
    const vorEnde = kurve ? kurve.at(-1).c2 : pts.at(-2);
    const nachAnfang = kurve ? kurve[0].c1 : pts[1];
    spitze(ctx, p.ende, vorEnde, pts.at(-1), p.strich, k);
    spitze(ctx, p.anfang, nachAnfang, pts[0], p.strich, k);
  }
  for (const s of page.striche || []) {
    strichStellen(ctx, { farbe: s.farbe, breite: s.breite }, k);
    ctx.beginPath();
    s.punkte.forEach((q, i) => (i ? ctx.lineTo(q.x * k, q.y * k) : ctx.moveTo(q.x * k, q.y * k)));
    ctx.stroke();
  }
  if (ctx.setLineDash) ctx.setLineDash([]);
  ctx.restore();
}

/* ---------- Auf die Seite legen ---------- */

/**
 * Ein neues Schaubild: so breit wie der Textbereich, höchstens so hoch,
 * dass es auf die Seite passt. Es steht in doc.images wie ein Bild, nur
 * ohne Pixel — Verschieben, Größe und Umfließen gehen damit von selbst.
 */
export function zeichnungAnlegen(z, lay, page = 0) {
  const { marginLeft, marginRight } = lay.metrics;
  const ratio = z.box.w / z.box.h;
  const oben = Math.max(lay.rulingTop || 0, 10);
  let w = lay.format.w - marginLeft - marginRight;
  let h = w / ratio;
  const maxH = lay.format.h - oben - 12;
  if (h > maxH) { h = maxH; w = h * ratio; }
  return {
    id: 'zn' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    zeichnung: z,
    ratio,
    page,
    x: marginLeft + (lay.format.w - marginLeft - marginRight - w) / 2,
    y: oben,
    w,
    h,
    wrap: 'block',
  };
}
