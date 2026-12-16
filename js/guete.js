/* ============================================================
   guete.js — wie viel Abwechslung steckt wirklich im Set?

   Der Setzer würfelt für jedes Zeichen eine Fassung aus. Das nützt aber
   nur, wenn die Fassungen sich unterscheiden. Wer sein „e" dreimal
   geschrieben und dabei jedes Mal dasselbe schöne „e" getroffen hat, hat
   drei fast gleiche Umrisse — auf der Seite sieht das so gestempelt aus
   wie mit einer einzigen Fassung. Die Arbeit war umsonst, und niemand
   sagt es einem.

   Hier wird deshalb gemessen, wie weit die eigenen Fassungen eines
   Zeichens auseinanderliegen.

   Der Maßstab dafür ist nicht geraten, sondern liegt schon im Programm:
   variants.js leitet aus einer geschriebenen Fassung weitere ab und
   verschiebt die Punkte dabei im Mittel um etwa 0,021 em. Das ist die
   natürliche Grenze — wer von Hand weniger variiert als der Rechner von
   allein, hätte sich das zweite Schreiben sparen können. Genau das ist
   auch die Auskunft, die man hören will: „nochmal schreiben lohnt hier",
   nicht „Güte 73 %".

   Alle Beträge in em, wie überall bei den Glyphen. Zum Einordnen:
   x-Höhe 0,40 em, ein Kugelschreiberstrich etwa 0,02 em.
   ============================================================ */

import { istEigen } from './variants.js';

/*
 * Stützpunkte je Strich für den Vergleich.
 *
 * Die Glyphen sind zwar schon beim Erfassen auf festen Abstand
 * ausgedünnt, aber zwei Fassungen desselben Zeichens sind verschieden
 * lang und haben damit verschieden viele Punkte. Für den Vergleich
 * müssen beide auf dieselbe Anzahl — sonst vergleicht man Punkt 7 der
 * einen mit Punkt 7 der anderen, obwohl die an ganz anderen Stellen des
 * Buchstabens sitzen.
 */
const PROBEN = 24;

/*
 * Ab hier gilt ein Zeichen als „zu ähnlich geschrieben".
 *
 * Der Wert ist die mittlere Auslenkung, die variants.js beim Ableiten
 * erzeugt (dort gemessen, nicht geschätzt). Wer darunter liegt, bekommt
 * durch das eigene zweite Schreiben weniger Abwechslung, als ein
 * Knopfdruck umsonst liefert.
 */
export const SCHWELLE = 0.021;

/** Zwei Fassungen mit verschieden vielen Strichen sind sicher verschieden. */
export const GETRENNT = Infinity;

/*
 * Wer weniger Tinte hat als das, wird nicht beurteilt. In em.
 *
 * Ein Punkt misst 0,02 em, ein Komma 0,11. Die KÖNNEN nicht um 0,021 em
 * auseinanderliegen, und prompt standen bei der ersten Messung genau
 * `. , ' " “ „` ganz oben auf der Mängelliste — nicht weil sie schlecht
 * geschrieben waren, sondern weil das Maß sie nicht fasst.
 *
 * Umgekehrt zu rechnen (Abstand geteilt durch Größe) hilft nicht: dann
 * teilt man beim Punkt durch fast nichts, und er springt auf das
 * Zehnfache aller anderen. Beide Enden der Skala sind kaputt.
 *
 * Gemessen wird die LÄNGE DER TINTE und nicht die Ausdehnung. Der erste
 * Versuch nahm die Diagonale des Kastens, und damit standen `:` und `;`
 * wieder oben: deren Punkte stehen weit auseinander, der Kasten ist also
 * groß, dazwischen ist aber nichts. Nach Tinte gerechnet liegt `:` bei
 * 0,03 und ein `o` bei 1,13 — das trifft es.
 *
 * Bei 0,35 em fallen `. : ' , ; " “ „ - –` heraus; `i` liegt mit 0,39
 * knapp darüber und bleibt drin, wie es soll: ein „i" kommt in jedem
 * zweiten Wort vor, ein wiederkehrender Strich mit Punkt fällt auf.
 *
 * Das ist keine Ausrede, sondern richtig: zwei gleiche Kommas sieht kein
 * Mensch, zwei gleiche „e" sofort.
 */
export const MIN_TINTE = 0.35;

/**
 * Wie viel Weg der Stift auf dieser Glyphe zurücklegt, in em.
 *
 * Das bessere Maß für „ist da genug Form, dass Wiederholung auffällt?"
 * als die Ausdehnung — siehe MIN_TINTE.
 */
export function tintenLaenge(v) {
  if (!v || !v.strokes || !v.strokes.length) return 0;
  return v.strokes.reduce((t, s) => t + bogenlaenge(s), 0);
}

/** Länge eines Strichs entlang seiner Punkte. */
function bogenlaenge(stroke) {
  let l = 0;
  for (let i = 1; i < stroke.length; i++) {
    l += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
  }
  return l;
}

/**
 * Tastet einen Strich mit n gleichmäßig über die Bogenlänge verteilten
 * Punkten ab. Gleichmäßig über die LÄNGE, nicht über den Index: sonst
 * wandert ein dicht abgetasteter Bogen gegen eine lang gezogene Gerade.
 */
function abtasten(stroke, n) {
  if (stroke.length === 1) return Array.from({ length: n }, () => stroke[0]);

  const gesamt = bogenlaenge(stroke);
  if (gesamt === 0) return Array.from({ length: n }, () => stroke[0]);

  const out = [];
  let i = 1;
  let gelaufen = 0;                      // Länge bis zum Anfang des Segments i-1→i
  let segment = Math.hypot(stroke[1].x - stroke[0].x, stroke[1].y - stroke[0].y);

  for (let k = 0; k < n; k++) {
    const ziel = (gesamt * k) / (n - 1);
    while (gelaufen + segment < ziel && i < stroke.length - 1) {
      gelaufen += segment;
      i += 1;
      segment = Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
    }
    const t = segment > 0 ? Math.min(1, Math.max(0, (ziel - gelaufen) / segment)) : 0;
    out.push({
      x: stroke[i - 1].x + (stroke[i].x - stroke[i - 1].x) * t,
      y: stroke[i - 1].y + (stroke[i].y - stroke[i - 1].y) * t,
    });
  }
  return out;
}

/**
 * Mittlerer Abstand zweier Fassungen desselben Zeichens, in em.
 *
 * Nicht auf eine gemeinsame Größe gerechnet: dass ein Buchstabe mal
 * größer und mal kleiner gerät, IST Abwechslung und soll mitzählen.
 *
 * Verschiedene Strichzahlen gelten als sicher verschieden — wer den
 * Stift anders absetzt, schreibt wirklich anders. Dasselbe gilt
 * stillschweigend für Strichrichtung und -reihenfolge: wer sein „t"
 * einmal von oben und einmal quer zuerst schreibt, bekommt hier einen
 * großen Abstand. Das ist richtig, auch wenn die Form am Ende ähnlich
 * aussieht — auf dem Papier unterscheiden sich Ansatz und Abstrich.
 */
export function fassungsAbstand(a, b) {
  if (!a || !b || !a.strokes || !b.strokes) return null;
  if (!a.strokes.length || !b.strokes.length) return null;
  if (a.strokes.length !== b.strokes.length) return GETRENNT;

  let summe = 0;
  let zahl = 0;
  for (let i = 0; i < a.strokes.length; i++) {
    const p = abtasten(a.strokes[i], PROBEN);
    const q = abtasten(b.strokes[i], PROBEN);
    for (let k = 0; k < PROBEN; k++) {
      summe += Math.hypot(p[k].x - q[k].x, p[k].y - q[k].y);
      zahl += 1;
    }
  }
  return zahl ? summe / zahl : null;
}

/**
 * Ein Zeichen beurteilen.
 *
 * Gezählt und verglichen werden nur die von Hand geschriebenen
 * Fassungen. Abgeleitete gehören nicht dazu: sie sind ja gerade so
 * gemacht, dass sie sich unterscheiden, und würden das Bild schönen.
 *
 * @returns {{eigene:number, abgeleitet:number, abstand:number|null, urteil:string}}
 *   urteil: 'leer' | 'einzeln' | 'klein' | 'aehnlich' | 'gut'
 */
export function zeichenGuete(varianten) {
  const alle = varianten || [];
  const eigene = alle.filter(istEigen);
  const abgeleitet = alle.length - eigene.length;

  if (!eigene.length) return { eigene: 0, abgeleitet, abstand: null, urteil: 'leer' };
  if (eigene.length === 1) return { eigene: 1, abgeleitet, abstand: null, urteil: 'einzeln' };

  /* Zu wenig Tinte, um sichtbar zu variieren — siehe MIN_TINTE. */
  const tinte = eigene.reduce((t, v) => t + tintenLaenge(v), 0) / eigene.length;
  if (tinte < MIN_TINTE) {
    return { eigene: eigene.length, abgeleitet, abstand: null, urteil: 'klein' };
  }

  /*
   * Jedes Paar einmal, dann der Mittelwert.
   *
   * Der bedeutet genau das Richtige: der Setzer greift bei jedem Vorkommen
   * zufällig eine Fassung, und der mittlere paarweise Abstand IST der
   * erwartete Unterschied zwischen zwei Vorkommen auf der Seite.
   *
   * Hier stand vorher, das Mittel fange auch den Fall „drei gleiche und
   * eine abweichende" ab. Das ist falsch, und der Test hat es gezeigt:
   * bei drei gleichen plus einem Ausreißer ziehen die drei Paare mit dem
   * Ausreißer den Mittelwert über die Schwelle, obwohl die Hälfte aller
   * Ziehungen gleich aussieht. Wer zwei oder drei Fassungen schreibt —
   * also der Normalfall — ist davon nicht betroffen; für mehr wäre ein
   * anderes Maß nötig.
   */
  let summe = 0;
  let paare = 0;
  let getrennt = 0;
  for (let i = 0; i < eigene.length; i++) {
    for (let j = i + 1; j < eigene.length; j++) {
      const d = fassungsAbstand(eigene[i], eigene[j]);
      if (d === null) continue;
      if (d === GETRENNT) { getrennt += 1; paare += 1; continue; }
      summe += d;
      paare += 1;
    }
  }
  if (!paare) return { eigene: eigene.length, abgeleitet, abstand: null, urteil: 'einzeln' };

  /* Paare mit verschiedener Strichzahl zählen als „reichlich verschieden"
   * mit, statt den Mittelwert zu sprengen. */
  const messbar = paare - getrennt;
  const abstand = messbar > 0
    ? (summe + getrennt * SCHWELLE * 2) / paare
    : SCHWELLE * 2;

  return {
    eigene: eigene.length,
    abgeleitet,
    abstand,
    urteil: abstand < SCHWELLE ? 'aehnlich' : 'gut',
  };
}

/**
 * Das ganze Set beurteilen.
 *
 * @param {object} glyphs   { zeichen: [fassung, …] }
 * @param {string[]} soll   welche Zeichen überhaupt erwartet werden
 */
export function setGuete(glyphs, soll = []) {
  const zeichen = {};
  const fehlend = [];
  const einzeln = [];
  const aehnlich = [];
  const klein = [];

  const namen = soll.length ? soll : Object.keys(glyphs || {});
  for (const ch of namen) {
    const g = zeichenGuete((glyphs || {})[ch]);
    zeichen[ch] = g;
    if (g.urteil === 'leer') fehlend.push(ch);
    else if (g.urteil === 'einzeln') einzeln.push(ch);
    else if (g.urteil === 'klein') klein.push(ch);
    else if (g.urteil === 'aehnlich') aehnlich.push(ch);
  }

  /* Nach Ähnlichkeit sortieren: das engste Zeichen zuerst, damit oben
   * steht, was am meisten bringt. */
  aehnlich.sort((a, b) => zeichen[a].abstand - zeichen[b].abstand);

  const gemessen = Object.values(zeichen).filter((z) => z.abstand !== null && z.abstand !== GETRENNT);
  const mittel = gemessen.length
    ? gemessen.reduce((s, z) => s + z.abstand, 0) / gemessen.length
    : null;

  return {
    zeichen,
    fehlend,
    einzeln,
    aehnlich,
    klein,
    geschrieben: namen.length - fehlend.length,
    gesamt: namen.length,
    mittel,
  };
}
