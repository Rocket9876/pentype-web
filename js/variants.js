/* ============================================================
   variants.js — aus einer geschriebenen Glyphe weitere ableiten.

   Warum das nötig ist, obwohl der Setzer schon würfelt:

   Der Setzer (renderer.js) verschiebt, dreht, staucht und neigt jede
   Glyphe beim Setzen ein wenig. Das ist eine affine Abbildung — die
   *Form* bleibt dabei exakt dieselbe. Wer nur eine Fassung eines „a"
   geschrieben hat, hat auf der Seite hundertmal denselben Umriss, bloß
   unterschiedlich gekippt. Genau das sieht das Auge: nicht die Lage,
   sondern die wiederkehrende Kontur.

   Hier passiert deshalb das, was die affine Abbildung nicht kann: die
   Striche selbst werden verformt. Sanft, tieffrequent, und stärker an
   den Enden — dort schwankt echte Handschrift am meisten, weil Ansatz
   und Abstrich von der Bewegung davor und danach abhängen.

   Alle Beträge sind in em, also größenunabhängig. Sie sind bewusst
   klein: eine abgeleitete Fassung soll wie derselbe Schreiber an einem
   anderen Tag aussehen, nicht wie ein anderer Schreiber.
   ============================================================ */

import { strokesBounds } from './strokes.js';

/* Dieselben Werte wie in capture.js — eine abgeleitete Glyphe muss
 * genauso sitzen wie eine geschriebene, sonst stimmt der Vorschub. */
const SIDE_BEARING = 0.042;
const MIN_ADVANCE = 0.17;

/* Beträge der Verformung, in em. Zum Vergleich: die x-Höhe misst 0.40 em,
 * ein Kugelschreiberstrich ist etwa 0.02 em breit.
 *
 * Gemessen statt geschätzt, in drei Runden:
 *
 *   0.017/0.020  Punkte wandern bis 0.067 em, Glyphe wird bis 31% breiter.
 *                Kein anderer Tag mehr — ein anderer Buchstabe.
 *   0.009/0.011  Kasten steht (siehe unten), aber im Schriftbild kaum zu
 *                sehen: im Mittel 0.014 em, gut eine halbe Strichbreite.
 *   0.014/0.018  im Mittel 0.021 em, höchstens 0.051 — bei 3,2 mm x-Höhe
 *                sind das 0,4 mm. Schultern und Bögen unterscheiden sich
 *                sichtbar, ohne dass ein Buchstabe zerfließt. Diese. */
const WARP = 0.014;         // Verziehen entlang des Strichs
const ENDS = 0.018;         // zusätzlich an Anfang und Ende
const STROKE_SHIFT = 0.009; // Versatz einzelner Striche zueinander
const STROKE_ROT = 0.014;   // deren Eigendrehung, im Bogenmaß (~0,6°)

/* Unter dieser Ausdehnung wird eine Achse nicht zurückskaliert — bei
 * einem Punkt oder einem senkrechten Strich stünde sonst eine Division
 * durch fast null. */
const MIN_SPAN = 0.02;

/*
 * Berührungen zwischen Strichen.
 *
 * Wer eine „5" schreibt, setzt den Querbalken an den senkrechten Ansatz
 * an. In der Vorlage liegen die beiden Punkte aufeinander. Beim Ableiten
 * bekommt aber jeder Strich seine eigene Welle, seinen eigenen Versatz
 * und seine eigene Drehung — zwei Punkte am selben Ort wandern also
 * auseinander. Und weil die Verformung an den ENDEN am stärksten ist,
 * trifft es genau die Stelle, an der sich Striche treffen.
 *
 * Gemessen, bevor das hier stand: bei einer nachgebauten 5 rissen 79 %
 * der abgeleiteten Fassungen eine sichtbare Lücke auf, 36 % eine von über
 * zwei Strichbreiten, die größte 0,087 em — das Vierfache eines Strichs.
 * Das war kein seltener Ausrutscher, das war der Normalfall.
 *
 * KONTAKT: so nah müssen sich zwei Punkte in der VORLAGE sein, damit sie
 * als „gehört zusammen" gelten. Knapp zwei Strichbreiten; darunter hat
 * der Schreiber angesetzt und nicht danebengesetzt.
 *
 * VERBUND: über diese Bogenlänge läuft die Korrektur aus. Zöge man nur
 * den Endpunkt zurück, bekäme der Strich dort einen Knick.
 */
const KONTAKT = 0.035;
const VERBUND = 0.08;

/**
 * Endpunkte, die einen anderen Strich berühren.
 *
 * Nur Endpunkte: wo ein Strich einen anderen KREUZT (der Querstrich des
 * „t" etwa), darf er ruhig wandern — er kreuzt danach immer noch. Reißen
 * kann nur, was angesetzt wurde.
 *
 * @returns {Array<{si:number, pi:number, partner:{si:number,pi:number}|null}>}
 */
function kontakte(strokes) {
  const treffer = [];
  for (let si = 0; si < strokes.length; si++) {
    const s = strokes[si];
    if (s.length < 2) continue;
    for (const pi of [0, s.length - 1]) {
      const pt = s[pi];
      let best = null;
      let bestD = KONTAKT;
      for (let qi = 0; qi < strokes.length; qi++) {
        if (qi === si) continue;
        const q = strokes[qi];
        for (let k = 0; k < q.length; k++) {
          const d = Math.hypot(pt.x - q[k].x, pt.y - q[k].y);
          if (d < bestD) { bestD = d; best = { si: qi, pi: k }; }
        }
      }
      if (best) treffer.push({ si, pi, partner: best });
    }
  }
  return treffer;
}

/**
 * Zieht einen Strich am Punkt `pi` um `delta` und lässt die Korrektur
 * über VERBUND auslaufen, damit kein Knick entsteht.
 */
function nachziehen(stroke, pi, dx, dy) {
  const n = stroke.length;
  const vorwaerts = pi === 0;
  let lauf = 0;
  for (let k = 0; k < n; k++) {
    const i = vorwaerts ? k : n - 1 - k;
    if (k > 0) {
      const j = vorwaerts ? i - 1 : i + 1;
      lauf += Math.hypot(stroke[i].x - stroke[j].x, stroke[i].y - stroke[j].y);
    }
    if (lauf >= VERBUND) break;
    const w = 1 - lauf / VERBUND;
    stroke[i] = { x: stroke[i].x + dx * w, y: stroke[i].y + dy * w, p: stroke[i].p };
  }
}

/**
 * Eine tieffrequente Störung: zwei Sinus mit zufälliger Phase und
 * Frequenz. Kein weißes Rauschen — das ergäbe Zittern, keine Handschrift.
 */
function welle(rand) {
  const f1 = 0.7 + rand() * 1.6;
  const f2 = 1.9 + rand() * 2.4;
  const p1 = rand() * Math.PI * 2;
  const p2 = rand() * Math.PI * 2;
  const g = 0.65 + rand() * 0.35;
  return (t) => (Math.sin(t * f1 * Math.PI + p1) + 0.45 * Math.sin(t * f2 * Math.PI + p2)) * g;
}

/**
 * Leitet aus einer Glyphe eine neue Fassung ab.
 *
 * @param {object} glyph  geschriebene Glyphe ({strokes, advance, …})
 * @param {function} rand Zufallsquelle, z. B. mulberry32(seed)
 * @param {number} staerke 0…2, 1 = normal
 * @returns {object|null} neue Glyphe, oder null wenn die Vorlage leer ist
 */
export function ableiten(glyph, rand, staerke = 1) {
  if (!glyph || !glyph.strokes || !glyph.strokes.length) return null;

  const b0 = strokesBounds(glyph.strokes);
  if (b0.empty) return null;
  const cx = (b0.x0 + b0.x1) / 2;
  const cy = (b0.y0 + b0.y1) / 2;
  const k = staerke;

  /* Welche Enden hängen an einem anderen Strich? An denen wird die
   * Verformung gedämpft und hinterher wieder zusammengezogen. */
  const treffer = kontakte(glyph.strokes);
  const haengt = (si, pi) => treffer.some((t) => t.si === si && t.pi === pi);

  let strokes = glyph.strokes.map((s, si) => {
    if (s.length < 2) return s.map((pt) => ({ ...pt }));

    const wx = welle(rand);
    const wy = welle(rand);
    const wp = welle(rand);

    /* Jeder Strich sitzt ein wenig anders — das ist es, was den
     * Querstrich des t mal höher, mal tiefer ansetzen lässt. */
    const dx = (rand() - 0.5) * 2 * STROKE_SHIFT * k;
    const dy = (rand() - 0.5) * 2 * STROKE_SHIFT * k;
    const rot = (rand() - 0.5) * 2 * STROKE_ROT * k;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);

    /* Ein angesetztes Ende darf nicht zusätzlich ausschlagen: dort sitzt
     * die Verbindung, und die soll halten. Freie Enden dürfen weiter —
     * dort schwankt echte Handschrift am meisten. */
    const freiA = !haengt(si, 0);
    const freiB = !haengt(si, s.length - 1);

    const n = s.length - 1;
    return s.map((pt, i) => {
      const t = i / n;
      /* Enden stärker: 1 an den Rändern, 0 in der Mitte. Beide Hälften
       * laufen bei t = 0.5 auf null zu, der Übergang bleibt also stetig,
       * auch wenn nur eine Seite gedämpft ist. */
      const frei = t < 0.5 ? freiA : freiB;
      const enden = frei ? Math.abs(2 * t - 1) ** 2 : 0;
      const amp = (WARP + ENDS * enden) * k;

      let x = pt.x + wx(t) * amp;
      let y = pt.y + wy(t) * amp;

      // Eigendrehung des Strichs um die Glyphenmitte.
      const ox = x - cx;
      const oy = y - cy;
      x = cx + ox * cos - oy * sin + dx;
      y = cy + ox * sin + oy * cos + dy;

      const p = Math.min(1, Math.max(0.12, pt.p * (1 + wp(t) * 0.11 * k)));
      return { x, y, p };
    });
  });

  /*
   * Verbindungen wieder schließen.
   *
   * Erst jetzt, nach der Verformung: die beteiligten Punkte sind
   * auseinandergelaufen und werden auf ihre gemeinsame Mitte gezogen.
   * Was danach kommt — Zurückskalieren und Ausrichten — sind affine
   * Abbildungen über die ganze Glyphe und lassen gleiche Punkte gleich.
   */
  for (const t of treffer) {
    const mein = strokes[t.si][t.pi];
    const sein = strokes[t.partner.si][t.partner.pi];
    const mx = (mein.x + sein.x) / 2;
    const my = (mein.y + sein.y) / 2;

    nachziehen(strokes[t.si], t.pi, mx - mein.x, my - mein.y);

    /* Den Gegenpunkt nur dann mitziehen, wenn er selbst ein Ende ist.
     * Setzt ein Strich MITTEN auf einem anderen an, bleibt der andere
     * liegen — sonst bekäme eine gerade Linie dort eine Delle. */
    const gegenEnde = t.partner.pi === 0 || t.partner.pi === strokes[t.partner.si].length - 1;
    if (gegenEnde) {
      nachziehen(strokes[t.partner.si], t.partner.pi, mx - sein.x, my - sein.y);
    } else {
      /* Stattdessen ganz auf den Gegenpunkt statt auf die Mitte. */
      nachziehen(strokes[t.si], t.pi, sein.x - mx, sein.y - my);
    }
  }

  /*
   * Auf die ursprüngliche Ausdehnung zurückholen.
   *
   * Die Verformung schiebt die äußersten Punkte nach beiden Seiten, also
   * wächst der Kasten um bis zum Doppelten des Betrags — bei einem schmalen
   * Zeichen sind das schnell zweistellige Prozente. Breite und Höhe sollen
   * hier aber gar nicht schwanken: der Setzer würfelt sie beim Setzen
   * ohnehin schon (sx, sy). Hier geht es allein um die Form.
   */
  let b = strokesBounds(strokes);
  if (b.empty) return null;
  const fx = b0.w > MIN_SPAN && b.w > 1e-6 ? b0.w / b.w : 1;
  const fy = b0.h > MIN_SPAN && b.h > 1e-6 ? b0.h / b.h : 1;
  if (fx !== 1 || fy !== 1) {
    const mx = (b.x0 + b.x1) / 2;
    const my = (b.y0 + b.y1) / 2;
    strokes = strokes.map((s) => s.map((pt) => ({
      x: mx + (pt.x - mx) * fx,
      y: my + (pt.y - my) * fy,
      p: pt.p,
    })));
    b = strokesBounds(strokes);
  }

  /* Genauso ausrichten wie eine frisch geschriebene Glyphe: linker Rand
   * auf das Seitenmaß, Vorschub daraus. Ohne das wandert die Schrift. */
  const shift = SIDE_BEARING - b.x0;
  strokes = strokes.map((s) => s.map((pt) => ({ x: pt.x + shift, y: pt.y, p: pt.p })));

  return {
    strokes,
    advance: Math.max(MIN_ADVANCE, b.w + SIDE_BEARING * 2),
    lsb: SIDE_BEARING,
    height: b.h,
    createdAt: Date.now(),
    gen: true,          // abgeleitet, nicht geschrieben
  };
}

/** Von Hand geschrieben? Nur solche taugen als Vorlage. */
export const istEigen = (v) => !!v && !v.gen;

/**
 * Füllt ein ganzes Set auf: jedes Zeichen, das von Hand geschriebene
 * Fassungen hat, bekommt so viele abgeleitete dazu, dass insgesamt
 * `ziel` Fassungen vorliegen.
 *
 * Zwei Regeln, die wichtiger sind als sie aussehen:
 *
 *  - Vorlage ist immer eine geschriebene Fassung, nie eine abgeleitete.
 *    Sonst leitet man von Abgeleitetem ab und die Form driftet mit jedem
 *    Durchgang weiter vom eigenen Schriftbild weg.
 *  - Alte abgeleitete Fassungen werden vorher weggeworfen. Sonst wächst
 *    der Bestand bei jedem Knopfdruck, und niemand kommt je zurück.
 *
 * @returns {{zeichen:number, erzeugt:number}} was getan wurde
 */
export function setAuffuellen(glyphs, ziel, rand) {
  let zeichen = 0;
  let erzeugt = 0;

  for (const ch of Object.keys(glyphs)) {
    const eigene = (glyphs[ch] || []).filter(istEigen);
    if (!eigene.length) continue;

    const neu = [];
    for (let i = eigene.length; i < ziel; i++) {
      const vorlage = eigene[i % eigene.length];
      const v = ableiten(vorlage, rand);
      if (v) neu.push(v);
    }
    glyphs[ch] = eigene.concat(neu);
    if (neu.length) { zeichen++; erzeugt += neu.length; }
  }
  return { zeichen, erzeugt };
}

/** Alle abgeleiteten Fassungen wieder entfernen. */
export function abgeleiteteEntfernen(glyphs) {
  let weg = 0;
  for (const ch of Object.keys(glyphs)) {
    const eigene = (glyphs[ch] || []).filter(istEigen);
    weg += (glyphs[ch] || []).length - eigene.length;
    if (eigene.length) glyphs[ch] = eigene;
    else delete glyphs[ch];
  }
  return weg;
}
