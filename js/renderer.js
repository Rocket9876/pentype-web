/* ============================================================
   renderer.js — Text -> Seiten -> Pixel.

   Alles rechnet in MILLIMETERN auf der Seite. Das ist keine Kosmetik:
   eine Stiftgröße von 0,45 in GoodNotes sind 0,45 mm auf dem Papier,
   unabhängig vom Seitenformat. Rechnete man in Pixeln, sähe derselbe
   Strich auf A4 und auf GoodNotes Standard verschieden dick aus.

   Zwei getrennte Schritte:
     layout()    rechnet Zeilen, Umbrüche und Glyphenpositionen (in mm)
     paintPage() malt eine Seite mit gegebenem Maßstab (px oder pt je mm)

   Getrennt, damit Vorschau, Miniatur und PDF dieselbe Anordnung
   verwenden und sich nur in der Auflösung unterscheiden.
   ============================================================ */

import { EM, mulberry32, hashString, makePen, paintStroke, glyphMatrix, mapStrokes, strokesBounds } from './strokes.js';
import { LAYOUT_CHARS } from './charset.js';
import { trennen } from './trennung.js';
import { zeichnungGeometrie, zeichnungMalen, BESCHRIFTUNG_MIN_XH } from './zeichnung.js';
import { tabelleAb, tabellenLinien, tabellenStil } from './tabelle.js';

/*
 * Kennung der ausgelieferten Fassung, klein oben neben dem Namen zu sehen.
 *
 * Sie steht bewusst HIER und nicht in main.js: die Abstände, das Layout und
 * die Papiervorlagen kommen aus dieser Datei. Stand die Kennung woanders,
 * konnte sie neu sein, während der Browser noch das alte renderer.js aus
 * dem Zwischenspeicher benutzte — dann zeigt die App eine neue Nummer und
 * setzt trotzdem wie vorher. Genau das ist passiert.
 *
 * Bei jeder Änderung, die man am Ergebnis merken soll, mitzählen.
 */
export const BUILD = '02.12. · 74';

export const PT_PER_MM = 72 / 25.4;
export const MM_PER_PT = 25.4 / 72;

/* ---------- Seitenformate ---------- */

/*
 * GoodNotes Standard misst 455,04 x 588,41 pt — ein eigenes Seitenverhältnis
 * (etwa 1:1,293), das auf das iPad-Hochformat zugeschnitten ist und weder
 * A4 noch Letter entspricht.
 */
export const FORMATS = {
  gnStandard: { w: 455.04 * MM_PER_PT, h: 588.45 * MM_PER_PT, label: 'GoodNotes Standard' },
  gnStandardQuer: { w: 588.45 * MM_PER_PT, h: 455.04 * MM_PER_PT, label: 'GoodNotes Standard quer' },
  a4:         { w: 210,   h: 297,   label: 'A4' },
  /* Quer, wie GoodNotes' „A4 quer“: dieselben Linien (25 pt, erste 50 pt
   * unter der Oberkante), nur über die lange Seite — ausgemessen an Oskars
   * Vorlage „Englisch – Theme 2“ (841,89 × 595,28 pt). */
  a4quer:     { w: 297,   h: 210,   label: 'A4 quer' },
  letter:     { w: 215.9, h: 279.4, label: 'US Letter' },
  a5:         { w: 148,   h: 210,   label: 'A5' },
};

/* ---------- Papiervorlagen ---------- */

/*
 * Die Werte stammen aus echten GoodNotes-Vorlagen, deren Inhaltsströme
 * ausgelesen wurden — nicht aus Schätzungen. Zwei Dinge fielen dabei auf:
 *
 * 1. GoodNotes entwirft in ganzen Punkten: liniert 25 pt, kariert 16 pt.
 *    In Millimetern sind das die krummen 8,8194 bzw. 5,6444 — wer die
 *    rundet, liegt über eine Seite hinweg mehrere Millimeter daneben.
 * 2. Der Abstand der ersten Linie vom oberen Rand ist bei A4 und bei
 *    GoodNotes Standard gleich. Die Vorlagen sind also nicht skaliert,
 *    sondern von oben aufgebaut — deshalb stehen die Werte hier in Punkt.
 *
 * Die Linien laufen randlos über die ganze Seitenbreite, sind 0,5 pt dick
 * und grau, nicht blau. Eine Randlinie gibt es nicht.
 */
export const RULE_COLOR = '#d0d2d3';
export const RULE_WIDTH_PT = 0.5;

export const PAPERS = {
  'gn-lined':  { label: 'GoodNotes liniert',   kind: 'lined',  spacingPt: 25, topPt: 50, measured: true },
  'gn-grid':   { label: 'GoodNotes kariert',   kind: 'grid',   spacingPt: 16, topPt: 16, leftPt: 15.5, measured: true },
  'gn-dotted': { label: 'GoodNotes gepunktet', kind: 'dotted', spacingPt: 16, topPt: 16, leftPt: 15.5 },
  'narrow':    { label: 'Liniert schmal',      kind: 'lined',  spacingPt: 20, topPt: 50 },
  'blank':     { label: 'Blanko',              kind: 'blank',  spacingPt: 25, topPt: 50 },
};

/** Vorlagenmaße in Millimetern. */
export function paperMetrics(key) {
  const p = PAPERS[key] || PAPERS.blank;
  return {
    ...p,
    spacing: p.spacingPt * MM_PER_PT,
    top: p.topPt * MM_PER_PT,
    left: (p.leftPt ?? 0) * MM_PER_PT,
  };
}

export const PEN_TYPES = {
  ballpoint: { label: 'Kugelschreiber', pressure: false },
  fountain:  { label: 'Füller',         pressure: true },
  brush:     { label: 'Pinsel',         pressure: true },
};

export const DEFAULT_SETTINGS = {
  setId: null,

  penType: 'ballpoint',
  penWidth: 0.45,          // mm — wie die GoodNotes-Stiftgröße
  penSensitivity: 0.5,     // nur bei Füller und Pinsel
  ink: '#1c3f7a',

  xHeight: 3.2,            // mm — Höhe eines kleinen „x“
  lineSpacing: 25 * (25.4 / 72),  // mm — nur wenn nicht an den Linien ausgerichtet
  alignRuling: true,       // Grundlinien auf die Papierlinien legen
  /*
   * Auf wie viele Linien eine Zeile kommt. Auf kariertem und gepunktetem
   * Papier stehen die Reihen 5,64 mm auseinander — jede einzelne zu
   * benutzen macht die Schrift winzig. Mit 2 schreibt man wie von Hand
   * über zwei Kästchen und sitzt trotzdem auf den Reihen.
   */
  rulingStep: 1,
  letterSpacing: 0.012,    // em
  wordSpacing: 0.28,       // em
  slant: 0,                // Grad
  jitter: 0.65,

  paper: 'gn-lined',
  ruling: 25 * (25.4 / 72),      // mm — Abstand der Papierlinien (25 pt)
  rulingTop: 50 * (25.4 / 72),   // mm — erste Linie von oben (50 pt)
  format: 'a4',
  marginLeft: 20,          // mm
  marginRight: 20,         // mm

  linesTop: 0,             // leere Zeilen am Seitenanfang
  linesBottom: 0,          // freigehaltene Zeilen am Seitenende
  firstPageLines: 0,       // zusätzliche leere Zeilen nur auf Seite 1
  tabelleEinzug: 6,        // mm — Tabellen rücken so weit vom Rand ein
  tabelleOffen: false,     // true: ohne Rahmen außen, nur die Linien innen
  /*
   * tabelleStil ('geschlossen' | 'offen' | 't') steht absichtlich NICHT hier:
   * ältere Dokumente kennen nur tabelleOffen, und ein Standardwert hier
   * würde deren „offen“ beim Zusammenführen überschreiben. Fehlt er, gilt
   * tabelleOffen (siehe tabellenStil() in tabelle.js).
   */

  neatness: 'natural',     // ordentlich | natürlich | unordentlich
};

/*
 * Ordentlichkeit ist kein eigener Mechanismus, sondern eine Voreinstellung
 * für die Unruhe. Wer feiner justieren will, schiebt danach den Regler —
 * die Auswahl springt dann auf „eigene Einstellung“.
 */
export const NEATNESS = {
  tidy:    { label: 'Ordentlich',    jitter: 0.25 },
  natural: { label: 'Natürlich',     jitter: 0.65 },
  messy:   { label: 'Unordentlich',  jitter: 1.20 },
};

/**
 * Mischt eine Farbe leicht auf oder ab.
 * @param {number} f  negativ = heller, positiv = dunkler
 */
export function shade(hex, f) {
  if (!f) return hex;
  const v = parseInt(hex.slice(1), 16);
  const mix = (c) => {
    const t = f > 0 ? 0 : 255;
    const x = Math.round(c + (t - c) * Math.abs(f));
    return Math.max(0, Math.min(255, x));
  };
  const r = mix((v >> 16) & 255), g = mix((v >> 8) & 255), b = mix(v & 255);
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

export const INK_COLORS = [
  '#1c3f7a', '#16130f', '#243b53', '#7a1f2b', '#1f5c3a', '#4a2c6b', '#8a5a1f',
];

/*
 * Satzzeichen sind keine Buchstaben. Die Laufweite regelt den Rhythmus
 * ZWISCHEN Buchstaben; ein Komma hängt am Wort davor, eine öffnende
 * Klammer am Wort danach. Wer die Laufweite ins Negative zieht — was für
 * eng geschriebene Hände richtig ist —, quetscht sonst das Komma in den
 * letzten Buchstaben hinein. An diesen Übergängen gilt deshalb Laufweite
 * null, unabhängig von der Einstellung.
 */
const TIGHT_BEFORE = new Set([...',.;:!?)]}»"\u201c\u201d\u2019\u2026']);
const TIGHT_AFTER = new Set([...'([{«\u201e\u201a\u2018']);
const DASHES = new Set([...'-\u2013\u2014\u2212/']);
const PERIODS = new Set([...'.\u2026']);
const QUOTES = new Set([...'"\'\u201e\u201c\u201d\u201a\u2018\u2019\u00ab\u00bb']);
const isDigit = (c) => c >= '0' && c <= '9';

/*
 * Etwas Luft, in em, für Übergänge die keine Buchstabenübergänge sind.
 * Von Hand geschrieben stehen Ziffern lockerer als Buchstaben — 1981 ist
 * kein Wort, sondern vier einzelne Zeichen —, und ein Bindestrich braucht
 * beidseitig Platz, sonst klebt er wie ein Buchstabe dazwischen.
 *
 * Die Werte liegen bewusst über null: sie sollen auch dann greifen, wenn
 * die Laufweite negativ steht, was für eng geschriebene Hände richtig ist.
 */
export const AIR = {
  digit: 0.06,      // 1981 ist kein Wort, sondern vier einzelne Zeichen
  dash: 0.14,       // beidseitig, sonst liest sich der Strich wie ein Buchstabe
  period: 0.08,     // vor dem Punkt; danach folgt ohnehin eine Wortlücke
  quote: 0.10,      // vor und nach Anführungszeichen
  punct: 0.07,      // , ; : ! ? ) ] und der Rest
  /*
   * Hinter einem hoch- oder tiefgestellten Zeichen.
   *
   * Es ist schmaler als ein normales, und sein Vorschub schrumpft
   * mit — ohne Zugabe klebt das nächste Zeichen daran. Vor ihm bleibt
   * es eng: dass die 2 am H hängt, ist ja der Sinn von H₂O.
   */
  klein: 0.10,
  kleinPaar: 0.04,  // zwischen zwei kleinen; die sind schmal genug
};

/* Die x-Höhe belegt im em-System den Bereich zwischen x-Linie und Grundlinie. */
const X_SPAN = EM.baseline - EM.xheight;

/** em-Größe in mm aus der gewünschten x-Höhe. */
export const emFromXHeight = (xHeightMm) => xHeightMm / X_SPAN;

/* ---------- Hoch- und tiefgestellt ---------- */

/*
 * H₂SO₄, x², 10⁻³, m² — die braucht man in Chemie, Mathe und Physik
 * dauernd, und von Hand schreibt sie jeder, ohne darüber nachzudenken.
 *
 * Nachschreiben lassen wäre der falsche Weg: es wären über dreißig
 * zusätzliche Zeichen, und niemand schreibt eine hochgestellte 3 anders
 * als eine normale 3 — nur kleiner und höher. Genau das macht PenType
 * daraus: die eigene Ziffer, verkleinert und verschoben. Wer ein Zeichen
 * doch selbst schreibt, bekommt seins (die Abfrage steht vor dieser).
 */
export const HOCHGESTELLT = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')',
  'ⁿ': 'n', 'ⁱ': 'i',
};

export const TIEFGESTELLT = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')',
  'ₙ': 'n', 'ₓ': 'x',
};

/*
 * Die Maße dahinter.
 *
 * Erste Fassung: ein fester Faktor auf jede Glyphe. Das sah schlecht aus,
 * und zwar aus einem Grund, den man erst am Ergebnis sieht — von Hand
 * geschriebene Ziffern sind NICHT gleich hoch. Eine 4 ragt höher als eine
 * 2, eine abgeleitete Fassung weicht noch einmal ab. Mal 0,62 genommen
 * bleiben diese Unterschiede erhalten und fallen im Kleinen doppelt auf:
 * manche zu groß, manche zu klein.
 *
 * Jetzt wird auf eine gemeinsame HÖHE gerechnet statt mit einem festen
 * Faktor: die Zielhöhe ist ein Anteil der Ziffernhöhe DIESER Handschrift,
 * und jede kleine Ziffer wird auf genau diese Höhe gebracht. Die Form
 * bleibt die eigene, die Größe wird einheitlich.
 *
 * Zeichen ohne nennenswerte Höhe — ein Minus, ein Gleich — werden davon
 * ausgenommen: auf Ziffernhöhe gestreckt würde aus dem Strich ein Balken.
 * Sie bekommen den Faktor, der sich aus der Zielhöhe ergibt.
 */
export const KLEIN_ANTEIL = 0.60;   // Zielhöhe, gemessen an der Ziffernhöhe
export const HOCH_OBEN = 0.72;      // em über der Grundlinie endet Hochgestelltes
export const TIEF_UNTER = 0.17;     // em unter der Grundlinie endet Tiefgestelltes
const KLEIN_MIN = 0.70;             // wie weit der Faktor je Glyphe abweichen darf
const KLEIN_MAX = 1.35;
const MIT_HOEHE = 0.25;             // Ziffern darunter zählen nicht als Maßstab
const FLACH = 0.12;                 // darunter ist ein Zeichen „flach": ⁻ ⁼

/*
 * Werkswerte der vier Regler. Die Regler selbst gehören zur Handschrift,
 * nicht zum Dokument — wie klein jemand ein ² haben will, hängt an der
 * Hand und nicht am Aufsatz.
 */
export const HOCHTIEF_WERKS = {
  kleinGroesse: KLEIN_ANTEIL,
  hochOben: HOCH_OBEN,
  tiefUnter: TIEF_UNTER,
  kleinVorLuft: 0,         // em zusätzlich VOR einem kleinen Zeichen; darf negativ sein
  kleinLuft: 0.10,
};

/* Die Tintenbox einer Variante, einmal gerechnet und gemerkt. */
const boxCache = new WeakMap();
function boxVon(v) {
  let b = boxCache.get(v);
  if (!b) { b = strokesBounds(v.strokes); boxCache.set(v, b); }
  return b;
}

/** Die Höhe einer Variante in em — beim Schreiben gemessen, sonst gerechnet. */
const hoeheVon = (v) => (typeof v.height === 'number' ? v.height : boxVon(v).h);

/**
 * Wie hoch schreibt dieser Mensch seine Ziffern?
 *
 * Der Median, nicht der Mittelwert: eine einzelne verunglückte Fassung
 * soll den Maßstab für alle anderen nicht verschieben.
 */
export function ziffernHoehe(glyphs) {
  const hs = [];
  for (const d of '0123456789') {
    for (const v of glyphs[d] || []) {
      const h = hoeheVon(v);
      if (h > MIT_HOEHE) hs.push(h);
    }
  }
  if (!hs.length) return EM.baseline;          // ohne Ziffern: von der Oberlänge zur Grundlinie
  hs.sort((a, b) => a - b);
  return hs[hs.length >> 1];
}

/* ---------- Ersatzzeichen ---------- */

const FALLBACK = {
  '–': '-', '—': '-', '‑': '-', '−': '-',
  '„': '"', '“': '"', '”': '"', '«': '"', '»': '"',
  '‚': "'", '‘': "'", '’': "'", '`': "'", '´': "'",
  '…': '.', ' ': ' ',
  '⋅': '·', '∙': '·',
};

/** Steht dieses Zeichen hoch oder tief? */
const istKlein = (ch) => Boolean(ch && (HOCHGESTELLT[ch] || TIEFGESTELLT[ch]));

function lookup(ch, glyphs) {
  /*
   * Selbst geschriebene ² und ₂ zählen ebenfalls als klein. Ihre FORM ist
   * die geschriebene, Größe und Lage kommen aber aus den Reglern — sonst
   * wirkten die Regler genau bei dem, der sich die Mühe gemacht hat,
   * nicht. So war es zuerst: nur der Abstand griff, weil der am Zeichen
   * hängt und nicht an der Herkunft.
   */
  if (glyphs[ch] && glyphs[ch].length) {
    const eigen = HOCHGESTELLT[ch] ? 'hoch' : TIEFGESTELLT[ch] ? 'tief' : null;
    return eigen
      ? { variants: glyphs[ch], char: ch, substituted: false, stellung: eigen, selbst: true }
      : { variants: glyphs[ch], char: ch, substituted: false };
  }

  /* Hoch- und tiefgestellt: dasselbe Zeichen, nur kleiner und verschoben.
   * Kein Ersatz, sondern die richtige Form — deshalb wird hier auch
   * nichts als „fehlend" gemeldet. */
  const hoch = HOCHGESTELLT[ch];
  const tief = hoch ? null : TIEFGESTELLT[ch];
  const basis = hoch || tief;
  if (basis && glyphs[basis] && glyphs[basis].length) {
    return { variants: glyphs[basis], char: basis, substituted: false, stellung: hoch ? 'hoch' : 'tief' };
  }

  const fb = FALLBACK[ch];
  if (fb && glyphs[fb] && glyphs[fb].length) return { variants: glyphs[fb], char: fb, substituted: true };

  const lo = ch.toLowerCase(), up = ch.toUpperCase();
  if (lo !== ch && glyphs[lo] && glyphs[lo].length) return { variants: glyphs[lo], char: lo, substituted: true };
  if (up !== ch && glyphs[up] && glyphs[up].length) return { variants: glyphs[up], char: up, substituted: true };

  return null;
}

/* ---------- Layout ---------- */

/**
 * @param {string} text
 * @param {object} st      Einstellungen (siehe DEFAULT_SETTINGS)
 * @param {object} glyphs  { char: [variant, …] }
 * @param {number} seed
 * @param {Array}  images  [{page, x, y, w, h, wrap}] in mm, Seitenkoordinaten
 * @param {Array}  felder  Antwortfelder [{id, page, x, y, w, h, text, …}] in mm
 * @returns Seiten mit Glyphenpositionen, alles in mm
 */
export function layout(text, st, glyphs, seed = 1, images = [], felder = []) {
  let lay = layoutText(text, st, glyphs, seed, images);
  if (felder && felder.length) lay = felderEinfuegen(lay, felder, st, glyphs, seed);
  if ((images || []).some((im) => im && im.zeichnung)) lay = zeichnungenEinfuegen(lay, images, st, glyphs, seed);
  return lay;
}

/* ---------- Antwortfelder ---------- */

/*
 * Für Arbeitsblätter: statt eines Textes, der über die ganze Seite läuft,
 * einzelne Kästen an den Stellen, wo Antworten hingehören. Jeder Kasten
 * wird für sich gesetzt — er ist nichts anderes als eine sehr kleine Seite
 * mit eigenen Linien — und danach in die echte Seite gelegt.
 *
 * Weil das hier passiert und nicht in der Oberfläche, landen die Felder
 * ohne weiteres Zutun überall: Vorschau, Miniatur, PDF, GoodNotes.
 *
 *   f.abstand, f.erste  Linienabstand und Lage der ersten Grundlinie in mm
 *                       ab Oberkante des Feldes — aus den gedruckten Linien
 *                       des Blattes erkannt. Fehlen sie, wird frei gesetzt.
 *   f.links, f.rechts   wo die Linien anfangen und aufhören, in mm ab der
 *                       linken Feldkante
 *   f.kasten            {oben, unten, links, rechts}: das Feld sitzt in einem
 *                       Kasten oder einer Tabellenzelle — dann wird HINEIN
 *                       geschrieben, nicht auf den Rand
 *   f.xHeight           feste Schriftgröße; sonst die des Dokuments
 *   f.anpassen          false = nie verkleinern
 */
export const FELD_MIN_XH = 1.6;     // mm — darunter liest es niemand mehr
export const FELD_RAND = 0.8;       // mm Luft links und rechts im Feld
const FELD_LINIE_ZU_XH = 0.42;      // x-Höhe höchstens so viel vom Linienabstand

/** Setzt ein einzelnes Feld und liefert seine Zeilen in Seitenkoordinaten. */
export const KASTEN_RAND = 0.8;    // mm Luft innen oben und unten in einem Kasten
export const KASTEN_RAND_SEITE = 1.3;   // links und rechts mehr: Handschrift steht seitlich über

export function feldSetzen(f, st, glyphs, seed = 1) {
  const basisXh = Number.isFinite(f.xHeight) ? f.xHeight : st.xHeight;
  const k = f.kasten && Number.isFinite(f.kasten.oben) && Number.isFinite(f.kasten.unten) ? f.kasten : null;
  const mitLinien = !k && Number.isFinite(f.abstand) && f.abstand > 2;
  const feldSeed = (seed + hashString(String(f.id || ''))) >>> 0;

  /*
   * Im Kasten: der Innenraum ist die Seite. Passt nur eine Zeile hinein,
   * steht sie senkrecht in der Mitte — so schreibt man in eine
   * Tabellenzelle. Passen mehrere, geht es oben los, wie in einem
   * größeren Kasten von Hand auch. Ober- bis Unterlänge einer Zeile sind
   * 2,5 x-Höhen (1,85 über, 0,65 unter der Grundlinie).
   */
  /* Beschriftungen in Schaubildern haben ihren Rand schon abgezogen. */
  const rand = Number.isFinite(f.rand) ? f.rand : KASTEN_RAND;
  const randSeite = Number.isFinite(f.rand) ? f.rand : KASTEN_RAND_SEITE;
  const minXh = Number.isFinite(f.minXh) ? f.minXh : FELD_MIN_XH;
  const kastenInnen = k ? {
    oben: k.oben + rand,
    unten: k.unten - rand,
    links: (Number.isFinite(k.links) ? k.links : 0) + randSeite,
    rechts: (Number.isFinite(k.rechts) ? k.rechts : f.w) - randSeite,
  } : null;

  const probe = (xh) => {
    if (kastenInnen) {
      const H = kastenInnen.unten - kastenInnen.oben;
      const block = xh * 2.5;
      const zeile = xh * 2.45;
      const passen = Math.max(1, Math.floor((H - block) / zeile) + 1);
      const erste = passen === 1
        ? kastenInnen.oben + (H - block) / 2 + xh * 1.85
        : kastenInnen.oben + xh * 1.85;
      return layoutText(f.text || '', {
        ...st,
        /* Unten ist die Kastenkante die Grenze — auch für Unterlängen. */
        formatMass: { w: Math.max(4, f.w), h: Math.max(4, kastenInnen.unten) },
        xHeight: xh,
        marginLeft: Math.max(0, kastenInnen.links),
        marginRight: Math.max(0, f.w - kastenInnen.rechts),
        alignRuling: true, ruling: zeile, rulingTop: erste, rulingStep: 1,
        linesTop: 0, linesBottom: 0, firstPageLines: 0,
      }, glyphs, feldSeed, []);
    }
    const abstand = mitLinien ? f.abstand : xh * 2.6;
    const erste = mitLinien && Number.isFinite(f.erste) ? f.erste : xh * 2.0;
    return layoutText(f.text || '', {
      ...st,
      /* Unterlängen dürfen unten aus dem Feld hängen — sonst fiele die
       * Zeile auf der untersten Linie weg, nur weil ihr g und p keinen
       * Platz mehr hätten. */
      formatMass: { w: Math.max(4, f.w), h: Math.max(4, f.h) + xh * 0.9 },
      xHeight: xh,
      /* Liegt eine Linie im Feld, bestimmt SIE, wo die Antwort anfängt
       * und aufhört — nicht der Rahmen, der mit dem Finger gezogen und
       * damit fast nie so breit wie die Linie ist. */
      marginLeft: mitLinien && Number.isFinite(f.links) ? Math.max(0, f.links) : FELD_RAND,
      marginRight: mitLinien && Number.isFinite(f.rechts) ? Math.max(0, f.w - f.rechts) : FELD_RAND,
      alignRuling: true, ruling: abstand, rulingTop: erste, rulingStep: 1,
      linesTop: 0, linesBottom: 0, firstPageLines: 0,
    }, glyphs, feldSeed, []);
  };
  /*
   * Passen heißt zweierlei: alles auf einer „Seite" — und nichts steht
   * rechts über. Der Umbruch misst Wörter mit der ersten Fassung jedes
   * Zeichens, gezeichnet wird aber eine zufällige, samt Unruhe. Auf der
   * Seite verschwindet das im Rand; in einem 25 mm breiten Kasten stand
   * „Binnenmarkt" damit über dem Rand. Deshalb wird nach dem Setzen
   * nachgemessen, und was übersteht, gilt als zu groß.
   */
  const rechterRand = (l) => {
    let r = -Infinity;
    for (const line of l.pages[0].lines) {
      for (const g of line.glyphs) r = Math.max(r, g.x + g.v.advance * l.em * g.sx);
    }
    return r;
  };
  const grenze = (l) => l.metrics.contentW + l.metrics.marginLeft;
  const passt = (l) => l.pages.length === 1 && rechterRand(l) <= grenze(l) + 0.3;

  /* Auf gedruckten Linien darf die Schrift nicht größer werden, als die
   * Linien Platz lassen — sonst stoßen die Oberlängen an die Linie
   * darüber. */
  let oben = mitLinien ? Math.min(basisXh, f.abstand * FELD_LINIE_ZU_XH) : basisXh;
  /* Im Kasten: mindestens eine ganze Zeile muss senkrecht hineinpassen. */
  if (kastenInnen) oben = Math.min(oben, (kastenInnen.unten - kastenInnen.oben) / 2.5);
  oben = Math.max(minXh, oben);
  let xh = oben;
  let lay = probe(oben);

  /*
   * Passt es nicht, wird verkleinert — aber nur so weit wie nötig, und nie
   * unter die Lesbarkeit. Halbieren statt schrittweise: neun Versuche
   * reichen für eine Genauigkeit von einem hundertstel Millimeter.
   */
  if (!passt(lay) && f.anpassen !== false) {
    let lo = minXh, hi = oben, best = null;
    for (let i = 0; i < 9; i++) {
      const mitte = (lo + hi) / 2;
      const l = probe(mitte);
      if (passt(l)) { best = { l, xh: mitte }; lo = mitte; } else hi = mitte;
    }
    if (best) { lay = best.l; xh = best.xh; } else { lay = probe(minXh); xh = minXh; }
  }

  return {
    id: f.id,
    lay,
    xHeight: xh,
    voll: !passt(lay),
    verkleinert: xh < oben - 0.01,
  };
}

/**
 * Legt die gesetzten Felder in die Seiten.
 *
 * Die Glyphen eines Feldes haben womöglich eine andere Größe als der
 * übrige Text; gezeichnet wird aber überall mit EINER em-Größe. Der
 * Unterschied steckt deshalb in sx und sy — dieselbe Stelle, an der schon
 * die kleine Unruhe jeder Glyphe sitzt.
 */
function felderEinfuegen(lay, felder, st, glyphs, seed) {
  const info = [];
  const missing = new Set(lay.missing);
  for (const f of felder) {
    if (!f || !(f.w > 0) || !(f.h > 0)) continue;
    const r = feldSetzen(f, st, glyphs, seed);
    const faktor = r.lay.em / lay.em;
    const seite = Math.max(0, f.page || 0);
    while (lay.pages.length <= seite) lay.pages.push({ lines: [] });
    for (const line of r.lay.pages[0].lines) {
      lay.pages[seite].lines.push({
        ...line,
        feld: f.id,
        baselineY: line.baselineY + f.y,
        glyphs: line.glyphs.map((g) => ({
          ...g, x: g.x + f.x, y: g.y + f.y, sx: g.sx * faktor, sy: g.sy * faktor,
        })),
      });
    }
    for (const m of r.lay.missing) missing.add(m);
    info.push({ id: f.id, xHeight: r.xHeight, voll: r.voll, verkleinert: r.verkleinert });
  }
  return { ...lay, missing: [...missing], felder: info };
}

/* ---------- Schaubilder ---------- */

/*
 * Eine Zeichnung aus Excalidraw ist ein Bild ohne Pixel: sie steht in
 * doc.images, damit Verschieben, Größe und Umfließen genauso gehen wie bei
 * einem Foto, trägt aber statt `data` ihre Szene in `zeichnung`. Hier wird
 * sie zu Formen, Pfeilen und Strichen der Seite — und die Beschriftungen zu
 * Zeilen in der Handschrift, jede ein kleines Feld für sich.
 */
function zeichnungenEinfuegen(lay, images, st, glyphs, seed) {
  const missing = new Set(lay.missing);
  for (const im of images) {
    if (!im || !im.zeichnung || !(im.w > 0)) continue;
    const g = zeichnungGeometrie(im.zeichnung, im);
    const seite = Math.max(0, im.page || 0);
    while (lay.pages.length <= seite) lay.pages.push({ lines: [] });
    const page = lay.pages[seite];
    (page.formen ||= []).push(...g.formen);
    (page.pfeile ||= []).push(...g.pfeile);
    (page.striche ||= []).push(...g.striche);

    for (const t of g.texte) {
      const r = beschriftungSetzen(t, st, glyphs, (seed + hashString(im.id)) >>> 0);
      const faktor = r.lay.em / lay.em;
      for (const line of r.zeilen) {
        page.lines.push({
          ...line,
          zeichnung: im.id,
          farbe: t.farbe || null,
          baselineY: line.baselineY + t.y,
          glyphs: line.glyphs.map((gl) => ({
            ...gl, x: gl.x + t.x, y: gl.y + t.y, sx: gl.sx * faktor, sy: gl.sy * faktor,
          })),
        });
      }
      for (const m of r.lay.missing) missing.add(m);
    }
  }
  return { ...lay, missing: [...missing] };
}

/**
 * Eine Beschriftung in ihrem Rechteck: so groß wie in der Zeichnung, nur
 * wenn nötig kleiner, und ausgerichtet wie dort — in Kästen mittig.
 * Liefert die Zeilen relativ zum Rechteck.
 */
function beschriftungSetzen(t, st, glyphs, seed) {
  const f = {
    id: t.id, x: 0, y: 0, w: t.w, h: t.h,
    text: t.text,
    xHeight: t.xh, minXh: Math.min(t.xh, BESCHRIFTUNG_MIN_XH), rand: 0.2,
    kasten: { oben: 0, unten: t.h, links: 0, rechts: t.w },
  };
  const r = feldSetzen(f, st, glyphs, seed);
  const em = r.lay.em;
  const zeilen = r.lay.pages[0].lines.filter((l) => l.glyphs.length);
  if (!zeilen.length) return { lay: r.lay, zeilen };

  /* Waagerecht: jede Zeile für sich. */
  for (const l of zeilen) {
    const links = Math.min(...l.glyphs.map((g) => g.x));
    const rechts = Math.max(...l.glyphs.map((g) => g.x + g.v.advance * em * g.sx));
    const frei = t.w - (rechts - links);
    const ziel = t.ausrichtung === 'center' ? frei / 2 : t.ausrichtung === 'right' ? frei - 0.2 : 0.2;
    const dx = ziel - links;
    l.glyphs = l.glyphs.map((g) => ({ ...g, x: g.x + dx }));
  }
  /* Senkrecht: der ganze Block, von der Oberlänge der ersten bis zur
   * Unterlänge der letzten Zeile. */
  const xh = r.xHeight;
  const oben = zeilen[0].baselineY - xh * 1.85;
  const unten = zeilen.at(-1).baselineY + xh * 0.65;
  const frei = t.h - (unten - oben);
  const ziel = t.senkrecht === 'middle' ? frei / 2 : t.senkrecht === 'bottom' ? frei : 0;
  const dy = ziel - oben;
  const out = zeilen.map((l) => ({
    ...l,
    baselineY: l.baselineY + dy,
    glyphs: l.glyphs.map((g) => ({ ...g, y: g.y + dy })),
  }));
  return { lay: r.lay, zeilen: out };
}

/** Der eigentliche Satz — fließender Text über die ganze Seite. */
function layoutText(text, st, glyphs, seed = 1, images = []) {
  const fmt = st.formatMass || FORMATS[st.format] || FORMATS.a4;
  const paper = paperMetrics(st.paper);

  const em = emFromXHeight(st.xHeight);           // mm je em
  /* Maßstab für hoch- und tiefgestellte Zeichen: an den eigenen Ziffern
   * gemessen, einmal je Satz. */
  const zifferRef = ziffernHoehe(glyphs);
  /* Eigene Einstellung vor Werkswert — und nie etwas, das kaputt aussieht:
   * eine Größe von null oder ein Minus hinter dem Zeichen sind keine
   * Geschmacksfrage mehr. */
  const zahl = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const kleinAnteil = zahl(st.kleinGroesse, KLEIN_ANTEIL, 0.3, 1.0);
  const hochOben = zahl(st.hochOben, HOCH_OBEN, 0.3, 1.2);
  const tiefUnter = zahl(st.tiefUnter, TIEF_UNTER, -0.2, 0.5);
  const kleinLuft = zahl(st.kleinLuft, HOCHTIEF_WERKS.kleinLuft, 0, 0.5);
  /* Davor darf es auch enger werden als normal — wer die 2 dichter am H
   * haben will, schiebt ins Minus. Nicht so weit, dass sie hineinrutscht. */
  const kleinVorLuft = zahl(st.kleinVorLuft, HOCHTIEF_WERKS.kleinVorLuft, -0.15, 0.5);
  const kleinPaar = kleinLuft * (AIR.kleinPaar / AIR.klein);
  const kleinZiel = kleinAnteil * zifferRef;
  const ruling = st.ruling || paper.spacing;
  const rulingTop = st.rulingTop ?? paper.top;
  const schritt = Math.max(1, Math.round(st.rulingStep || 1));
  const lineH = st.alignRuling ? ruling * schritt : st.lineSpacing;

  /*
   * Auf liniertem Papier schreibt man auf die vorhandenen Linien — die
   * erste Grundlinie sitzt also dort, wo die Vorlage ihre erste Linie hat,
   * nicht am selbstgewählten Rand. Der Rand steuert dann nur noch links
   * und rechts.
   */
  const descend = em * (EM.descender - EM.baseline);
  const marginLeft = st.marginLeft ?? 20;
  const marginRight = st.marginRight ?? 20;

  /*
   * Wie viele Zeilen auf eine Seite passen und wo die erste sitzt, hängt von
   * der Seite ab: die erste darf zusätzliche Leerzeilen bekommen, etwa für
   * eine Anrede oder einen Briefkopf.
   */
  const capacity = (pageIndex) => {
    const skip = (st.linesTop || 0) + (pageIndex === 0 ? (st.firstPageLines || 0) : 0);
    const first = rulingTop + lineH * skip;
    const avail = fmt.h - first - descend - lineH * (st.linesBottom || 0);
    return { first, n: Math.max(1, Math.floor(avail / lineH) + 1) };
  };

  const contentW = fmt.w - marginLeft - marginRight;
  const contentH = fmt.h - rulingTop;
  /*
   * Der Wortabstand ist die SICHTBARE Lücke zwischen zwei Wörtern, nicht ein
   * Zuschlag obendrauf. Die Laufweite steht schon zwischen allen Zeichen,
   * also auch am Wortende — würde sie hier nicht abgezogen, verbreiterte
   * jedes Drehen an der Laufweite die Wortlücken gleich mit. Genau daran
   * ließen sich die beiden Regler vorher nicht gegeneinander einstellen:
   * enger stellen ging nur, indem man den Wortabstand zusammenschob, bis
   * die Wörter ineinanderliefen.
   */
  const spaceW = em * Math.max(0.04, st.wordSpacing - st.letterSpacing);
  const tracking = em * st.letterSpacing;

  const rand = mulberry32(seed);
  const missing = new Set();
  const jit = st.jitter;
  const slantRad = (st.slant * Math.PI) / 180;

  /*
   * Verbindungen sind Schlüssel mit mehreren Zeichen im selben Speicher.
   * Beim Setzen wird an jeder Stelle der längste vorhandene Schlüssel
   * genommen — „Sicherheit" wird so zu S i ch e r h ei t, wenn „ch" und
   * „ei" geschrieben wurden, und fällt sonst auf Einzelzeichen zurück.
   */
  const pairKeys = Object.keys(glyphs)
    .filter((k) => k.length > 1 && glyphs[k] && glyphs[k].length)
    .sort((a, b) => b.length - a.length);
  const maxPair = pairKeys.reduce((m, k) => Math.max(m, k.length), 0);

  const tokenize = (word) => {
    if (!maxPair) return [...word];
    const out = [];
    let i = 0;
    while (i < word.length) {
      let hit = null;
      for (let len = Math.min(maxPair, word.length - i); len > 1 && !hit; len--) {
        const cand = word.slice(i, i + len);
        if (glyphs[cand] && glyphs[cand].length) hit = cand;
      }
      if (hit) { out.push(hit); i += hit.length; }
      else { out.push(word[i]); i += 1; }
    }
    return out;
  };

  const advanceOf = (ch) => {
    const hit = lookup(ch, glyphs);
    if (!hit) return null;
    /* Kleine Zeichen sind schmaler; wer das beim Messen übersieht, bricht
     * Zeilen zu früh um. Die Zugabe dahinter zählt mit. */
    if (hit.stellung) {
      return hit.variants[0].advance * em * (kleinZiel / zifferRef) + tracking
        + (kleinLuft + kleinVorLuft) * em;
    }
    return hit.variants[0].advance * em + tracking;
  };

  /*
   * Rechnen im Karo: auf kariertem und gepunktetem Papier steht jede
   * Ziffer und jedes Rechenzeichen in einem eigenen Kästchen — so, wie man
   * es in Mathe gelernt hat. Normaler Text läuft weiter wie immer.
   */
  const karo = st.karoRechnen !== false && (paper.kind === 'grid' || paper.kind === 'dotted');
  const kastenB = ruling;
  const karoLinks = paper.left || 0;
  const RECHNUNG = /^[0-9+\-\u2212\u2013\u00d7\u00b7*:\u00f7=<>\u2264\u2265\u2248\u2260%.,()/]+$/;
  const OPERATOR = /^[+\-\u2212\u2013\u00d7\u00b7*:\u00f7=<>\u2264\u2265\u2248\u2260]$/;
  let karoAus = false;   // in Tabellen gelten die Spalten, nicht das Karo
  const ohneKlein = (w) => [...w].filter((c) => !istKlein(c)).join('');
  const istZahlwort = (w) => {
    if (!karo || karoAus) return false;
    const kern = ohneKlein(w);
    return kern.length > 0 && RECHNUNG.test(kern) && /[0-9]/.test(kern);
  };
  /* „3 ³" — die Hochzahl als eigenes Wort gehört trotzdem an die 3. */
  const nurKlein = (w) => w.length > 0 && [...w].every(istKlein);
  /* Welche Wörter einer Zeile ins Karo kommen: Zahlen, und Rechenzeichen
   * zwischen zwei Zahlen — ein Gedankenstrich im Satz bleibt, wo er ist. */
  const imKaro = (words) => words.map((w, i) => istZahlwort(w)
    || (karo && !karoAus && nurKlein(w) && istZahlwort(words[i - 1] || ''))
    || (karo && OPERATOR.test(w) && istZahlwort(words[i - 1] || '') && (istZahlwort(words[i + 1] || '') || OPERATOR.test(words[i + 1] || ''))));

  const measureWord = (word) => {
    if (istZahlwort(word)) return ([...ohneKlein(word)].length + 1) * kastenB;
    let w = 0;
    for (const tok of tokenize(word)) {
      const a = advanceOf(tok);
      w += a === null ? em * 0.5 + tracking : a;
    }
    return w;
  };

  /*
   * Ein Wort, das nicht in die Zeile passt, in Stücke zerlegen.
   *
   * Erst wird eine echte Silbentrennung versucht — mit Trennstrich, so
   * wie man es von Hand macht. Vorher wurde hier stumpf mitten im Wort
   * abgeschnitten, ohne Strich: aus „Bevölkerungsentwicklung" wurde
   * „Bevölkerungsentw" und „icklung". Das schreibt kein Mensch, und auf
   * einer Seite mit deutschen Komposita sieht man nichts so schnell.
   *
   * Findet die Trennung keine Stelle — ein fremdes Wort, eine lange
   * Zahlenkolonne, eine Adresse —, bleibt der harte Schnitt als letzter
   * Ausweg. Irgendwie muss es ja in die Zeile.
   */
  const breakLongWord = (word, breite = contentW) => {
    const passt = (text) => measureWord(text) <= breite;

    const pieces = [];
    let rest = word;
    /* Schutz gegen Endlosschleifen: mehr Durchgänge als Buchstaben kann
     * es nicht geben. */
    for (let schutz = 0; schutz < word.length + 2; schutz++) {
      if (passt(rest)) { pieces.push(rest); return pieces; }

      const geteilt = trennen(rest, passt);
      if (!geteilt) break;
      pieces.push(geteilt[0]);
      rest = geteilt[1];
    }

    /* Harter Schnitt für den Rest. */
    let piece = '', w = 0;
    for (const ch of tokenize(rest)) {
      const a = advanceOf(ch);
      const cw = a === null ? em * 0.5 + tracking : a;
      if (piece && w + cw > breite) { pieces.push(piece); piece = ''; w = 0; }
      piece += ch;
      w += cw;
    }
    if (piece) pieces.push(piece);
    return pieces;
  };

  /*
   * -- Bilder: welcher Platz bleibt einer Zeile? --
   *
   * Umbruch und Platzierung müssen zusammen laufen, seit Text um Bilder
   * fließen kann. Vorher wurde erst der ganze Text auf eine feste Breite
   * umbrochen und dann verteilt; das geht nicht mehr, weil die nutzbare
   * Breite von der Zeile abhängt — und welche Zeile es ist, weiß man erst
   * beim Verteilen. Deshalb entsteht jede Zeile jetzt genau dann, wenn ihr
   * Platz feststeht.
   */
  const GAP = Math.max(1.5, em * 0.35);   // Luft zwischen Bild und Schrift
  const ascend = em * (EM.baseline - EM.ascender);
  const bilder = (images || []).filter((im) => im && im.wrap !== 'behind');

  /*
   * Der freie Bereich einer Zeile, als ein einziges Intervall.
   *
   * Bewusst nur eines: Text links UND rechts an einem Bild vorbei sähe bei
   * Handschrift ohnehin falsch aus, und mit zwei Spalten je Zeile wäre der
   * Umbruch ein Vielfaches komplizierter. Steht ein Bild mittig, geht die
   * Zeile auf der breiteren Seite vorbei. null heißt: hier ist kein Platz,
   * die Zeile rutscht eine tiefer.
   */
  const freiRaum = (pageIndex, baseY) => {
    let l = marginLeft;
    let r = fmt.w - marginRight;
    const yTop = baseY - ascend;
    const yBot = baseY + descend;

    for (const im of bilder) {
      if ((im.page || 0) !== pageIndex) continue;
      if (im.y + im.h + GAP <= yTop || im.y - GAP >= yBot) continue;   // kein Überlapp
      /* „Zeile frei" heißt: sobald die Zeile das Bild überhaupt berührt,
       * bleibt sie ganz leer — auch wenn daneben noch Platz wäre. */
      if (im.wrap === 'block') return null;
      const il = im.x - GAP;
      const ir = im.x + im.w + GAP;
      if (il <= l && ir >= r) return null;                             // Zeile ganz verdeckt
      if (il - l >= r - ir) r = Math.min(r, il);                       // links ist mehr Platz
      else l = Math.max(l, ir);
    }
    // Unter drei Buchstabenbreiten lohnt keine Zeile mehr.
    return r - l < em * 1.5 ? null : { l, r };
  };

  /* Auch Arbeitsblätter (hinter der Schrift) zählen: ein Blatt auf Seite 3
   * braucht Seite 3, selbst wenn der Text auf Seite 1 endet. */
  const letzteBildseite = (images || []).reduce((m, im) => (im ? Math.max(m, im.page || 0) : m), -1);

  /* -- Wörter der Reihe nach, Absatz für Absatz -- */
  /* Das Mikro-Zeichen µ (U+00B5) und das griechische μ sehen gleich aus,
   * sind aber zwei Zeichen — geschrieben wird nur eins, das griechische. */
  const absaetze = text.replace(/\r\n?/g, '\n').replace(/\u00B5/g, '\u03BC').split('\n');

  const pages = [];
  let page = { lines: [] };
  let pageIndex = 0;
  let cap = capacity(0);
  let row = 0;
  let lineIdx = -1;

  const wobblePhase = rand() * Math.PI * 2;
  const wobbleFreq = 0.05 + rand() * 0.035;   // je mm

  /* Nächste Zeile mit Platz suchen; blockierte Zeilen werden übersprungen. */
  const naechsteZeile = () => {
    for (let schutz = 0; schutz < 4000; schutz++) {
      if (row >= cap.n) {
        pages.push(page);
        page = { lines: [] };
        pageIndex += 1;
        cap = capacity(pageIndex);
        row = 0;
      }
      const baseY = cap.first + lineH * row;
      const frei = freiRaum(pageIndex, baseY);
      row += 1;
      if (frei) return { baseY, frei };
    }
    return null;
  };

  const zeileSetzen = (words, frei, baseY) => {
    lineIdx += 1;
    const line = { baselineY: baseY, glyphs: [], index: lineIdx };

    // Zeilenanfänge sind bei Handschrift nie exakt bündig.
    let pen = frei.l + (rand() - 0.5) * em * 0.05 * jit;

    const karoWort = imKaro(words);
    let kleinX = null;   // wo das nächste ² an der letzten Karo-Ziffer hinkommt
    words.forEach((word, wi) => {
      /* Zwischen zwei Karo-Wörtern keine Lücke: 12 + 5 steht in fünf
       * Kästchen nebeneinander, nicht mit Leerkästchen dazwischen. */
      if (wi > 0 && !(karoWort[wi] && karoWort[wi - 1])) pen += spaceW * (1 + (rand() - 0.5) * 0.18 * jit);

      if (karoWort[wi]) {
        /* Auf die nächste Kästchengrenze, dann je Zeichen ein Kästchen,
         * die Tinte mittig darin. */
        if (!nurKlein(word)) pen = karoLinks + Math.ceil((pen - karoLinks - 0.05) / kastenB) * kastenB;
        for (const ch of [...word]) {
          const hit = lookup(ch, glyphs);
          if (!hit) {
            missing.add(HOCHGESTELLT[ch] || TIEFGESTELLT[ch] || ch);
            if (!istKlein(ch)) pen += kastenB;
            continue;
          }
          if (hit.stellung) {
            /* Hoch- und Tiefgestelltes bekommt kein eigenes Kästchen: es
             * steht klein oben (oder unten) rechts an der Ziffer davor, so
             * wie man 3³ ins Karo schreibt. */
            const vi2 = hit.variants.length > 1 ? Math.floor(rand() * hit.variants.length) : 0;
            const v2 = hit.variants[Math.min(vi2, hit.variants.length - 1)];
            const b2 = boxVon(v2);
            const k2 = b2.h > FLACH ? Math.min(1.35, Math.max(0.5, kleinZiel / b2.h)) : kleinZiel / zifferRef;
            const oben2 = (b2.y0 - EM.baseline) * em * k2;
            const unten2 = (b2.y1 - EM.baseline) * em * k2;
            const hub2 = hit.stellung === 'hoch' ? -hochOben * em - oben2 : tiefUnter * em - unten2;
            if (kleinX === null) kleinX = pen - kastenB * 0.25;
            line.glyphs.push({
              ch,
              v: v2,
              stellung: hit.stellung,
              x: kleinX - (b2.empty ? 0 : b2.x0) * em * k2,
              y: baseY + hub2,
              rot: (rand() - 0.5) * 0.040 * jit,
              sx: k2,
              sy: k2,
              slant: slantRad,
              shade: (rand() - 0.5) * 0.13 * jit,
            });
            kleinX += (b2.empty ? v2.advance : b2.w + 0.08) * em * k2;
            continue;
          }
          kleinX = null;
          if (hit.substituted && !glyphs[ch]) missing.add(ch);
          const vi = hit.variants.length > 1 ? Math.floor(rand() * hit.variants.length) : 0;
          const variant = hit.variants[Math.min(vi, hit.variants.length - 1)];
          const b = boxVon(variant);
          const sx = 1 + (rand() - 0.5) * 0.055 * jit;
          const mitte = b.empty ? variant.advance / 2 : (b.x0 + b.x1) / 2;
          line.glyphs.push({
            ch,
            v: variant,
            stellung: null,
            x: pen + kastenB / 2 - mitte * em * sx + (rand() - 0.5) * em * 0.05 * jit,
            y: baseY + (rand() - 0.5) * em * 0.022 * jit,
            rot: (rand() - 0.5) * 0.040 * jit,
            sx,
            sy: 1 + (rand() - 0.5) * 0.065 * jit,
            slant: slantRad + (rand() - 0.5) * 0.03 * jit,
            shade: (rand() - 0.5) * 0.13 * jit,
          });
          pen += kastenB;
          /* Ein Exponent dahinter beginnt im rechten Drittel dieses Kästchens. */
          kleinX = pen - kastenB * 0.25;
        }
        return;
      }

      const toks = tokenize(word);
      for (let ti = 0; ti < toks.length; ti++) {
        const ch = toks[ti];
        if (LAYOUT_CHARS.has(ch)) { pen += spaceW; continue; }

        /*
         * Die Laufweite gilt zwischen Buchstaben. Ziffern, Bindestriche und
         * Satzzeichen bekommen stattdessen ihr eigenes Maß, das nicht
         * mitschrumpft, wenn die Laufweite ins Negative geht.
         */
        const next = toks[ti + 1];
        const nx = next ? [...next][0] : '';
        const last = [...ch].at(-1);
        let air = null;
        if (istKlein(last)) air = istKlein(nx) ? kleinPaar : kleinLuft;
        else if (isDigit(last) && isDigit(nx)) air = AIR.digit;
        else if (DASHES.has(last) || DASHES.has(nx)) air = AIR.dash;
        else if (PERIODS.has(nx)) air = AIR.period;
        else if (QUOTES.has(last) || QUOTES.has(nx)) air = AIR.quote;
        else if (TIGHT_BEFORE.has(nx) || TIGHT_AFTER.has(last)) air = AIR.punct;
        /*
         * air ist ein em-Anteil, tracking dagegen schon in Millimetern
         * (em * letterSpacing). Ohne die Umrechnung wurden aus 0,14 em
         * 0,14 mm — bei 2,4 mm x-Höhe der sechste Teil des Gemeinten, und
         * damit unsichtbar.
         */
        let tr = air === null ? tracking : Math.max(tracking, 0) + air * em;
        /* Vor einem kleinen Zeichen — aber nicht zwischen zwei kleinen,
         * da gilt der Abstand dahinter. Obendrauf statt anstelle der
         * übrigen Regeln, damit „0" genau das Bisherige bedeutet. */
        if (!istKlein(last) && istKlein(nx)) tr += kleinVorLuft * em;

        const hit = lookup(ch, glyphs);
        if (!hit) {
          /* Bei ² fehlt nicht „²", sondern die 2 — und die kann man
           * nachschreiben. Das hochgestellte Zeichen steht auf keinem
           * Schreibblatt. */
          const basis = HOCHGESTELLT[ch] || TIEFGESTELLT[ch] || ch;
          if ([...basis].length === 1) missing.add(basis);
          pen += em * 0.5 + tr;
          continue;
        }
        if (hit.substituted && !glyphs[ch]) missing.add(ch);

        const vi = hit.variants.length > 1 ? Math.floor(rand() * hit.variants.length) : 0;
        const variant = hit.variants[Math.min(vi, hit.variants.length - 1)];
        const drift = Math.sin(pen * wobbleFreq + wobblePhase) * em * 0.012 * jit;

        /*
         * Hoch- und tiefgestelltes wird kleiner und wandert von der
         * Grundlinie weg. Nicht um einen festen Faktor, sondern auf eine
         * gemeinsame Höhe — sonst schlagen die Größenunterschiede der
         * eigenen Ziffern im Kleinen durch.
         *
         * Der Hub folgt daraus: Hochgestelltes endet immer 0,72 em über
         * der Grundlinie, knapp unter der Oberlänge, egal wie groß die
         * Zielhöhe ausfällt. Die Unruhe bleibt dieselbe — eine kleine
         * Ziffer sitzt nicht ordentlicher als eine große.
         */
        let klein = 1;
        let hub = 0;
        if (hit.stellung) {
          /*
           * Größe: auf die Zielhöhe bringen. Bei einem selbst geschriebenen
           * Zeichen darf der Faktor weit ausschlagen — wie groß es in der
           * Zelle steht, ist Zufall des Schreibens. Flache Zeichen (⁻ ⁼)
           * werden nicht auf Höhe gestreckt; ein selbst geschriebenes
           * behält seine Größe und folgt nur dem Regler.
           */
          const b = boxVon(variant);
          const flach = b.h < FLACH;
          const grund = kleinZiel / zifferRef;
          if (flach) {
            klein = hit.selbst ? kleinAnteil / KLEIN_ANTEIL : grund;
          } else {
            const roh = kleinZiel / b.h;
            klein = hit.selbst
              ? Math.min(2.5, Math.max(0.3, roh))
              : Math.min(grund * KLEIN_MAX, Math.max(grund * KLEIN_MIN, roh));
          }
          /*
           * Lage: an der TINTE ausgerichtet, nicht an der Grundlinie der
           * Glyphe. Ein selbst geschriebenes ² steht in seiner Zelle schon
           * hoch; an der Grundlinie ausgerichtet käme es doppelt hoch
           * heraus. So endet Hochgestelltes oben genau bei „wie hoch",
           * Tiefgestelltes unten genau bei „wie tief", und Flaches sitzt
           * mittig dazwischen.
           */
          const inkOben = (b.y0 - EM.baseline) * em * klein;
          const inkUnten = (b.y1 - EM.baseline) * em * klein;
          if (flach) {
            const mitte = hit.stellung === 'hoch'
              ? -(hochOben - kleinZiel / 2) * em
              : (tiefUnter - kleinZiel / 2) * em;
            hub = mitte - (inkOben + inkUnten) / 2;
          } else if (hit.stellung === 'hoch') {
            hub = -hochOben * em - inkOben;
          } else {
            hub = tiefUnter * em - inkUnten;
          }
        }

        line.glyphs.push({
          ch,
          v: variant,
          stellung: hit.stellung || null,
          x: pen,
          y: baseY + hub + drift + (rand() - 0.5) * em * 0.022 * jit,
          rot: (rand() - 0.5) * 0.040 * jit,
          sx: (1 + (rand() - 0.5) * 0.055 * jit) * klein,
          sy: (1 + (rand() - 0.5) * 0.065 * jit) * klein,
          slant: slantRad + (rand() - 0.5) * 0.03 * jit,
          // Echte Tinte trägt nicht gleichmäßig auf: mal drückt man fester,
          // mal setzt die Kugel kurz aus. Gleichmäßige Schwärze über eine
          // ganze Seite ist eines der verlässlichsten Erkennungsmerkmale.
          shade: (rand() - 0.5) * 0.13 * jit,
        });

        pen += variant.advance * em * klein + tr * (1 + (rand() - 0.5) * 0.5 * jit);
      }
    });

    page.lines.push(line);
  };

  /*
   * -- Tabellen --
   *
   * Aus dem Chat kopiert (siehe tabelle.js), gesetzt wie von Hand: die
   * Spalten so breit wie ihr Inhalt, zu breite Zellen umbrochen, jede
   * Zeile auf einer oder mehreren Papierlinien. Die Querlinien liegen auf
   * den Linien des Papiers, die Schrift steht auf ihnen wie im übrigen
   * Text. Jede Linie ist ein gerader Strich (page.striche, linie: true) —
   * in GoodNotes eine Linie mit zwei Griffen wie aus dem Formen-Werkzeug.
   */
  const tabelleSetzen = (tab) => {
    karoAus = true;
    const stil = tabellenStil(st);
    /* Abstand zum Rand — einstellbar, damit die Tabelle nicht am Seitenrand
     * klebt. Die T-Tabelle nutzt den ganzen Satzspiegel (siehe unten). */
    const einzug = stil === 't' ? 0 : Math.min(contentW / 4, Math.max(0, st.tabelleEinzug ?? 6));
    const tabW = contentW - 2 * einzug;
    const n = tab.zeilen[0].length;
    const pad = Math.max(1.2, em * 0.45);
    const woerter = (t) => t.split(/ +/).filter(Boolean);
    const textBreite = (t) => {
      const w = woerter(t);
      return w.reduce((a, x) => a + measureWord(x), 0) + spaceW * Math.max(0, w.length - 1);
    };
    const natur = Array.from({ length: n }, (_, c) => Math.max(em, ...tab.zeilen.map((r) => textBreite(r[c]))) + 2 * pad);
    const summe = (a) => a.reduce((x, y) => x + y, 0);
    let breiten = natur.slice();
    if (summe(natur) > tabW) {
      /* Schmale Spalten behalten ihre Breite, die breiten teilen sich den Rest. */
      let rest = tabW;
      let offen = [...Array(n).keys()];
      breiten = Array(n).fill(0);
      for (let schutz = 0; schutz < n && offen.length; schutz++) {
        const anteil = rest / offen.length;
        const schmal = offen.filter((c) => natur[c] <= anteil);
        if (!schmal.length) break;
        for (const c of schmal) { breiten[c] = natur[c]; rest -= natur[c]; }
        offen = offen.filter((c) => !schmal.includes(c));
      }
      const offenSumme = summe(offen.map((c) => natur[c])) || 1;
      for (const c of offen) breiten[c] = rest * natur[c] / offenSumme;
    }
    const umbrechen = (t, w) => {
      const zeilen = [];
      let rest = woerter(t);
      while (rest.length) {
        if (measureWord(rest[0]) > w) rest = breakLongWord(rest[0], w).concat(rest.slice(1));
        const z = [];
        let b = 0;
        while (rest.length) {
          const ww = measureWord(rest[0]);
          const add = z.length ? spaceW + ww : ww;
          if (z.length && b + add > w) break;
          z.push(rest.shift());
          b += add;
        }
        if (!z.length) z.push(rest.shift());
        zeilen.push(z);
      }
      return zeilen;
    };
    /*
     * T-Tabelle: wie von Hand mit dem Lineal gezogen. Die Spalten sind
     * immer gleich breit — bei zwei Spalten sitzt der Strich genau in der
     * Mitte —, zu langer Text wird in seiner Spalte umbrochen. Die
     * Kopflinie geht von Blattkante zu Blattkante (querVon/querBis unten).
     */
    if (stil === 't') {
      /*
       * Steht in der ersten Spalte nur Kurzes — Nummern, „M“, „Nr.“ —, bleibt
       * sie so schmal wie ihr Inhalt, und die übrigen teilen sich den Rest
       * gleich. So zieht man es von Hand: vorne ein Streifen für die Zahl.
       */
      const schmal = n >= 2 && natur[0] <= Math.max(em * 2.2, tabW * 0.09) + 2 * pad;
      if (schmal) breiten = [natur[0], ...Array(n - 1).fill((tabW - natur[0]) / (n - 1))];
      else breiten = Array(n).fill(tabW / n);
    }
    const xs = [marginLeft + einzug];
    for (const b of breiten) xs.push(xs.at(-1) + b);

    /* Eine Zeile Luft zur Überschrift darüber. */
    const davor = page.lines.at(-1);
    if (row > 0 && row < cap.n && davor && davor.glyphs.length) naechsteZeile();

    let seg = null;
    const segZu = () => {
      if (!seg || seg.ys.length < 2) { seg = null; return; }
      const strich = { farbe: st.ink, breite: st.penWidth || 0.45 };
      (seg.seite.striche ||= []).push(...tabellenLinien(xs, seg.ys, strich, stil, {
        kopf: seg.mitKopf, querVon: 0, querBis: fmt.w, zeilen: !!st.tabelleZeilenlinien,
      }));
      seg = null;
    };
    for (const r of tab.zeilen) {
      const zellen = r.map((t, c) => umbrechen(t, Math.max(em, breiten[c] - 2 * pad)));
      /* Mindesthöhe: leere Zeilen bekommen Platz zum Reinschreiben — die
       * Kopfzeile nicht, die trägt nur Überschriften. */
      const mind = r === tab.zeilen[0] ? 1 : Math.max(1, Math.round(st.tabelleZeilenhoehe || 1));
      const k = Math.max(mind, ...zellen.map((z) => z.length));
      /* Eine Tabellenzeile wird nicht über zwei Seiten zerrissen. */
      if (row > 0 && row + k > cap.n) row = cap.n;
      const plaetze = [];
      for (let i = 0; i < k; i++) {
        const z = naechsteZeile();
        if (!z) break;
        plaetze.push(z);
      }
      if (!plaetze.length) break;
      if (!seg || seg.seite !== page) {
        segZu();
        /* Die Kopfzeile steht nur auf dem ersten Stück; geht die Tabelle auf
         * der nächsten Seite weiter, fängt sie dort mit Daten an. */
        seg = { seite: page, ys: [plaetze[0].baseY - lineH], mitKopf: r === tab.zeilen[0] };
      }
      zellen.forEach((zeilenDerZelle, c) => zeilenDerZelle.forEach((ws, i) => {
        if (!plaetze[i] || !ws.length) return;
        /* Die T-Tabelle hat links keinen Strich: dort steht die erste Spalte
         * bündig mit dem übrigen Text, nicht eingerückt. */
        const links = stil === 't' && c === 0 ? xs[0] : xs[c] + pad;
        zeileSetzen(ws, { l: links, r: xs[c + 1] - pad }, plaetze[i].baseY);
      }));
      seg.ys.push(plaetze.at(-1).baseY);
    }
    segZu();
    karoAus = false;
  };

  for (let pi = 0; pi < absaetze.length; pi++) {
    const tab = tabelleAb(absaetze, pi);
    if (tab) {
      tabelleSetzen(tab);
      /* … und eine darunter, bevor der Text weitergeht. */
      if ((absaetze[tab.ende] || '').trim()) naechsteZeile();
      pi = tab.ende - 1;
      continue;
    }
    const para = absaetze[pi];
    if (!para.trim()) {
      // Leerzeile: belegt eine Zeile, bekommt aber keine Glyphen.
      const z = naechsteZeile();
      if (z) zeileSetzen([], z.frei, z.baseY);
      continue;
    }

    /* Die Wörter dieses Absatzes der Reihe nach auf Zeilen verteilen. Zu
     * lange Wörter werden erst zerlegt, wenn ihre Zeile bekannt ist —
     * neben einem Bild ist die Grenze eine andere als darunter. */
    let rest = para.split(/ +/).filter((w) => w.length);

    while (rest.length) {
      const z = naechsteZeile();
      if (!z) break;
      const breite = z.frei.r - z.frei.l;

      if (measureWord(rest[0]) > breite) {
        const stuecke = breakLongWord(rest[0], breite);
        rest = stuecke.concat(rest.slice(1));
      }

      const zeile = [];
      let w = 0;
      while (rest.length) {
        const ww = measureWord(rest[0]);
        const add = zeile.length ? spaceW + ww : ww;
        if (zeile.length && w + add > breite) break;
        zeile.push(rest.shift());
        w += add;
      }
      // Sicherung gegen Endlosschleifen: passt selbst ein Stück nicht, muss es trotzdem weg.
      if (!zeile.length) zeile.push(rest.shift());
      zeileSetzen(zeile, z.frei, z.baseY);
    }
  }

  if (page.lines.length || !pages.length) pages.push(page);

  /* Ein Bild auf einer Seite, die der Text nicht mehr erreicht, braucht
   * trotzdem seine Seite — sonst verschwindet es beim Ausgeben. */
  while (pages.length <= letzteBildseite) pages.push({ lines: [] });

  return {
    pages,
    missing: [...missing],
    format: fmt,
    em,
    lineH,
    ruling,
    rulingTop,
    firstBaseline: capacity(0).first,
    paper,
    metrics: { contentW, contentH, linesPerPage: capacity(0).n, marginLeft, marginRight },
  };
}

/* ---------- Papier ---------- */

/**
 * @param {number} k  Maßstab: Pixel (oder Punkte) je Millimeter
 */
export function paintPaper(ctx, st, lay, k) {
  const fmt = lay.format;
  const W = fmt.w * k, H = fmt.h * k;
  const paper = lay.paper;

  ctx.save();
  if (ctx.clearRect) ctx.clearRect(0, 0, W, H);

  // GoodNotes-Vorlagen liegen auf reinem Weiß.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  if (paper.kind === 'blank') { ctx.restore(); return; }

  const spacing = (st.ruling || paper.spacing) * k;
  const top = (st.rulingTop ?? paper.top) * k;
  const left = paper.left * k;
  const lw = Math.max(0.35, RULE_WIDTH_PT * MM_PER_PT * k);

  ctx.fillStyle = RULE_COLOR;

  if (paper.kind === 'lined' || paper.kind === 'grid') {
    /*
     * Die Linie sitzt direkt ÜBER ihrer Bezugshöhe — in der Vorlage ist die
     * angegebene Höhe die Unterkante des Balkens. Genau dort steht die
     * Schrift auf, deshalb wird nach oben gezeichnet.
     */
    const rows = Math.floor((H - top) / spacing) + 1;
    for (let i = 0; i < rows; i++) {
      ctx.fillRect(0, top + i * spacing - lw, W, lw);
    }
  }

  if (paper.kind === 'grid') {
    const cols = Math.floor((W - left) / spacing) + 1;
    for (let i = 0; i < cols; i++) {
      ctx.fillRect(left + i * spacing, 0, lw, H);
    }
  }

  if (paper.kind === 'dotted') {
    const rows = Math.floor((H - top) / spacing) + 1;
    const cols = Math.floor((W - left) / spacing) + 1;
    const r = lw * 1.15;
    for (let c = 0; c < cols; c++) {
      for (let rIdx = 0; rIdx < rows; rIdx++) {
        ctx.beginPath();
        ctx.arc(left + c * spacing, top + rIdx * spacing - lw / 2, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

/* ---------- Text ---------- */

/** Der Stift für eine gegebene Ausgabe-Auflösung. */
export function penFor(st, k) {
  return makePen(st.penType, st.penWidth * k, st.penSensitivity);
}

export function paintPage(ctx, page, st, lay, k, mask = null) {
  const fmt = lay.format;
  if (ctx.clearRect) ctx.clearRect(0, 0, fmt.w * k, fmt.h * k);
  if (!page) return;

  /* Schaubilder zuerst: die Beschriftung liegt über dem Kasten. */
  zeichnungMalen(ctx, page, k);

  ctx.save();
  const pen = penFor(st, k);
  const emPx = lay.em * k;
  let lastShade = null;

  for (const line of page.lines) {
    const tinte = line.farbe || st.ink;
    for (const g of line.glyphs) {
      // Farbe nur wechseln, wenn sie sich merklich ändert.
      const sh = Math.round((g.shade || 0) * 60) / 60;
      const key = tinte + sh;
      if (key !== lastShade) { ctx.fillStyle = shade(tinte, sh); lastShade = key; }
      const m = glyphMatrix({
        x: g.x * k,
        y: g.y * k,
        size: emPx,
        rot: g.rot,
        sx: g.sx,
        sy: g.sy,
        slant: g.slant,
      });
      for (const s of mapStrokes(g.v.strokes, m)) {
        for (const piece of eraseStroke(s, mask)) paintStroke(ctx, piece, pen);
      }
    }
  }
  ctx.restore();
}

/* ---------- Radieren ---------- */

/*
 * Radiert wird an der Geometrie, nicht an den Pixeln: Punkte, die unter
 * einem Radierstrich liegen, fallen aus dem Strich heraus und teilen ihn.
 *
 * Das hat drei Vorteile gegenüber dem früheren Ausstanzen im Canvas:
 * es ist auflösungsunabhängig, es lässt sich als Vektor ins PDF schreiben,
 * und es entspricht dem, was GoodNotes tut — dort verschwindet ebenfalls
 * ein Stück Strich und nicht ein Stück Bild.
 */

/** Baut aus den Radierstrichen einer Seite eine Prüfmaske in Gerätekoordinaten. */
export function buildEraser(annotations, pageIndex, k) {
  const erasers = annotations.filter((a) => a.page === pageIndex && a.tool === 'eraser');
  if (!erasers.length) return null;

  const segs = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;

  for (const a of erasers) {
    const r = (a.size * k) / 2;
    const pts = a.points;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[Math.min(i + 1, pts.length - 1)];
      const seg = { ax: p.x * k, ay: p.y * k, bx: q.x * k, by: q.y * k, r, r2: r * r };
      segs.push(seg);
      x0 = Math.min(x0, seg.ax - r, seg.bx - r);
      y0 = Math.min(y0, seg.ay - r, seg.by - r);
      x1 = Math.max(x1, seg.ax + r, seg.bx + r);
      y1 = Math.max(y1, seg.ay + r, seg.by + r);
    }
  }
  return segs.length ? { segs, x0, y0, x1, y1 } : null;
}

function underEraser(x, y, mask) {
  if (x < mask.x0 || x > mask.x1 || y < mask.y0 || y > mask.y1) return false;
  for (const s of mask.segs) {
    const dx = s.bx - s.ax, dy = s.by - s.ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((x - s.ax) * dx + (y - s.ay) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = x - (s.ax + dx * t), py = y - (s.ay + dy * t);
    if (px * px + py * py <= s.r2) return true;
  }
  return false;
}

/**
 * Zerlegt einen Strich in die Teile, die den Radierer überlebt haben.
 * Ohne Maske kommt der Strich unverändert zurück.
 */
export function eraseStroke(pts, mask) {
  if (!mask || !pts.length) return [pts];

  // Ganze Striche, die nirgends in die Nähe kommen, gar nicht erst prüfen.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  if (x1 < mask.x0 || x0 > mask.x1 || y1 < mask.y0 || y0 > mask.y1) return [pts];

  /* Ein getippter Punkt (ä, i, :) ist ein Strich aus einem einzigen
   * Messpunkt. Liegt er nicht unter dem Radierer, bleibt er — vorher fiel
   * er hier weg, sobald irgendwo in seiner Nähe radiert worden war. */
  if (pts.length === 1) return underEraser(pts[0].x, pts[0].y, mask) ? [] : [pts];

  const out = [];
  let cur = [];
  for (const p of pts) {
    if (underEraser(p.x, p.y, mask)) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    } else {
      cur.push(p);
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/* ---------- Anmerkungen ---------- */

/*
 * Anmerkungen liegen in Millimetern auf der Seite, ihre Größe ebenfalls.
 * Ein Markerstrich von 8 mm bleibt damit 8 mm breit, egal in welcher
 * Auflösung gerade gemalt wird.
 */
function annotationPen(a, k) {
  if (a.tool === 'pen') return makePen(a.penType || 'ballpoint', a.size * k, a.sensitivity ?? 0.5);
  return makePen('ballpoint', a.size * k);
}

/**
 * Stift- und Markerstriche auf den Anmerkungs-Layer.
 *
 * ACHTUNG: Die Funktion löscht ihren Canvas zuerst — sie gehört ihm allein.
 * Nie denselben Kontext wie paintPaper/paintPage übergeben, sonst ist die
 * Seite darunter weg. Zum Zusammenlegen composePage() aus export.js nehmen.
 */
export function paintAnnotations(ctx, annotations, pageIndex, lay, k, mask = null) {
  const fmt = lay.format;
  if (ctx.clearRect) ctx.clearRect(0, 0, fmt.w * k, fmt.h * k);

  const marks = annotations.filter((a) => a.page === pageIndex && a.tool !== 'eraser');

  // Marker zuerst und multipliziert, damit die Tinte darüber lesbar bleibt.
  for (const pass of ['marker', 'pen']) {
    for (const a of marks) {
      if (a.tool !== pass) continue;
      ctx.save();
      if (a.tool === 'marker') {
        ctx.globalAlpha = 0.38;
        ctx.globalCompositeOperation = 'multiply';
      }
      ctx.fillStyle = a.color;
      const pen = annotationPen(a, k);
      const pts = a.points.map((p) => ({
        x: p.x * k, y: p.y * k, p: a.tool === 'marker' ? 1 : (p.p ?? 0.6),
      }));
      // Der Radierer nimmt eigene Notizen genauso weg wie den gesetzten Text.
      for (const piece of eraseStroke(pts, mask)) paintStroke(ctx, piece, pen);
      ctx.restore();
    }
  }
}
