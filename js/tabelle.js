/* ============================================================
   tabelle.js — Tabellen aus dem Chat erkennen und von Hand ziehen.

   Wer aus ChatGPT, Claude oder Numbers eine Tabelle kopiert, bekommt
   eines von zwei Formaten in die Zwischenablage:

     | Stoff | Formel |        Markdown, wie die KIs sie schreiben
     |-------|--------|        (die Strichzeile trennt den Kopf ab)
     | Wasser | H₂O   |

     Stoff<TAB>Formel          Tabulatoren, wie Numbers, Excel und
     Wasser<TAB>H₂O            markierte Tabellen im Browser es liefern

     Stoff | Formel            Striche nur zwischen den Zellen, wie
     Wasser | H₂O              ChatGPT sie als Text kopiert

   Hier wird beides zu einer Liste von Zeilen mit Zellen. Gesetzt wird
   die Tabelle in renderer.js — dort, wo der Text ohnehin Zeile für Zeile
   auf die Seite kommt.
   ============================================================ */

const MD_ZEILE = /^\s*\|.*\|\s*$/;
const MD_TRENNER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Zellen einer Markdown-Zeile; \| bleibt ein Strich im Text. */
function mdZellen(zeile) {
  const innen = zeile.trim().replace(/\\\|/g, '\u0000').replace(/^\|/, '').replace(/\|$/, '');
  return innen.split('|').map((z) => zelleSaeubern(z.replace(/\u0000/g, '|')));
}

/** Was die KI an Formatierung mitschickt, schreibt niemand von Hand. */
function zelleSaeubern(z) {
  return z
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const striche = (z) => (z.replace(/\\\|/g, '').match(/\|/g) || []).length;
const istMdZeile = (z) => MD_ZEILE.test(z) && striche(z) >= 2;
/* Striche nur zwischen den Zellen: „Richtung | Push | Pull“. Eine Zeile
 * allein ist ein Satz mit Strich; erst zwei hintereinander mit gleich
 * vielen Strichen sind eine Tabelle. */
const istStrichZeile = (z) => !MD_ZEILE.test(z) && !MD_TRENNER.test(z) && striche(z) >= 1 && z.trim().length > 0;
const strichZellen = (z) => z.replace(/\\\|/g, '\u0000').split('|').map((c) => zelleSaeubern(c.replace(/\u0000/g, '|')));
const istTabZeile = (z) => z.includes('\t') && z.trim().length > 0;

/**
 * Steht ab Zeile i eine Tabelle?
 *
 * @param {string[]} zeilen  der Text, in Zeilen zerlegt
 * @returns {{zeilen: string[][], kopf: boolean, ende: number}|null}
 *          ende = erste Zeile NACH der Tabelle
 */
export function tabelleAb(zeilen, i) {
  /* Markdown: mindestens Kopf und Trennzeile, oder zwei Zeilen mit Strichen. */
  if (istMdZeile(zeilen[i] || '')) {
    let j = i;
    const roh = [];
    while (j < zeilen.length && (istMdZeile(zeilen[j]) || MD_TRENNER.test(zeilen[j]))) { roh.push(zeilen[j]); j++; }
    const kopf = roh.length > 1 && MD_TRENNER.test(roh[1]);
    const daten = roh.filter((z) => !MD_TRENNER.test(z)).map(mdZellen);
    if (daten.length >= 2 || (kopf && daten.length >= 1)) return { zeilen: ausgleichen(daten), kopf, ende: j };
    return null;
  }
  /* Striche nur innen, wie ChatGPT als Text: ab zwei gleich gebauten Zeilen.
   * Eine Trennzeile „---|---“ unter der ersten darf dazwischen stehen. */
  if (istStrichZeile(zeilen[i] || '')) {
    const n = striche(zeilen[i]);
    let j = i;
    const daten = [];
    while (j < zeilen.length) {
      const z = zeilen[j];
      if (daten.length === 1 && j === i + 1 && MD_TRENNER.test(z) && striche(z) === n) { j++; continue; }
      if (!istStrichZeile(z) || striche(z) !== n) break;
      daten.push(strichZellen(z));
      j++;
    }
    /* Die erste Zeile ist bei ChatGPT immer der Kopf. */
    if (daten.length >= 2) return { zeilen: ausgleichen(daten), kopf: true, ende: j };
  }
  /* Tabulatoren: zwei Zeilen hintereinander, sonst ist es nur ein Einzug. */
  if (istTabZeile(zeilen[i] || '') && istTabZeile(zeilen[i + 1] || '')) {
    let j = i;
    const daten = [];
    while (j < zeilen.length && istTabZeile(zeilen[j])) { daten.push(zeilen[j].split('\t').map(zelleSaeubern)); j++; }
    /* Numbers hängt gern leere Spalten hinten an. */
    while (daten.every((r) => r.length > 1 && !r.at(-1))) daten.forEach((r) => r.pop());
    return { zeilen: ausgleichen(daten), kopf: false, ende: j };
  }
  return null;
}

/** Alle Zeilen gleich viele Zellen. */
function ausgleichen(daten) {
  const n = Math.max(...daten.map((r) => r.length));
  return daten.map((r) => [...r, ...Array(n - r.length).fill('')]);
}

/** Die drei Arten, eine Tabelle zu ziehen. */
export const TABELLEN_STILE = [
  { id: 'geschlossen', name: 'Mit Rahmen' },
  { id: 'offen', name: 'Nur Linien innen' },
  { id: 't', name: 'T-Tabelle' },
];

/** Stil eines Dokuments; ältere kennen nur tabelleOffen (true/false). */
export const tabellenStil = (st) => (TABELLEN_STILE.some((s) => s.id === st.tabelleStil)
  ? st.tabelleStil : (st.tabelleOffen ? 'offen' : 'geschlossen'));

/**
 * Die Linien der Tabelle, jede ein gerader Strich von Ecke zu Ecke. In
 * GoodNotes wird jeder davon eine Linie wie aus dem Formen-Werkzeug: mit
 * einem Griff an jedem Ende, einzeln zu verschieben und zu verlängern.
 *
 * Offen heißt: ohne Rahmen außen, nur die Linien zwischen den Zellen —
 * die laufen dann trotzdem bis an den Rand der Tabelle.
 *
 * T-Tabelle: wie man sie von Hand für Pro und Contra, Begriff und
 * Erklärung oder ein T-Konto zieht. Eine Linie unter der Kopfzeile über
 * die ganze Breite, senkrechte Linien zwischen den Spalten von oben bis
 * unten, sonst nichts. Hat die Tabelle keinen Kopf auf diesem Stück (sie
 * geht auf der nächsten Seite weiter), bleiben nur die senkrechten.
 *
 * @param {number[]} xs  Spaltengrenzen in mm, von links nach rechts
 * @param {number[]} ys  Zeilengrenzen in mm, von oben nach unten
 * @param {{farbe:string, breite:number}} strich
 * @param {boolean|'geschlossen'|'offen'|'t'} [stil]  true heißt 'offen' (wie früher)
 * @param {{kopf?: boolean, querVon?: number, querBis?: number, zeilen?: boolean}} [opt]
 *        kopf: steht die Kopfzeile auf diesem Stück? querVon/querBis: wie weit
 *        die Querlinien der T-Tabelle reichen (sonst so weit wie die Tabelle).
 *        zeilen: bei der T-Tabelle auch Linien zwischen den Zeilen — unten
 *        bleibt sie trotzdem offen, wie von Hand gezogen
 * @returns {{punkte:{x:number,y:number}[], farbe:string, breite:number, linie:true}[]}
 */
export function tabellenLinien(xs, ys, strich, stil = false, { kopf = true, querVon, querBis, zeilen = false } = {}) {
  const art = stil === true ? 'offen' : stil || 'geschlossen';
  const x0 = xs[0], x1 = xs.at(-1), y0 = ys[0], y1 = ys.at(-1);
  const linie = (a, b) => ({ punkte: [a, b], farbe: strich.farbe, breite: strich.breite, linie: true });
  const innereXs = xs.slice(1, -1);
  if (art === 't') {
    const quer = (y) => linie({ x: querVon ?? x0, y }, { x: querBis ?? x1, y });
    /* Die inneren Grenzen; mit Kopf ist die erste davon die unter dem Kopf.
     * Das letzte ys ist der Boden — der bleibt offen. */
    const innen = ys.slice(1, -1);
    const querLinien = zeilen ? innen : (kopf ? innen.slice(0, 1) : []);
    return [
      ...querLinien.map(quer),
      ...innereXs.map((x) => linie({ x, y: y0 }, { x, y: y1 })),
    ];
  }
  const offen = art === 'offen';
  const innen = (a, i) => !offen || (i > 0 && i < a.length - 1);
  return [
    ...ys.filter((y, i) => innen(ys, i)).map((y) => linie({ x: x0, y }, { x: x1, y })),
    ...xs.filter((x, i) => innen(xs, i)).map((x) => linie({ x, y: y0 }, { x, y: y1 })),
  ];
}

/**
 * Markiert man eine Tabelle im Browser oder in der Chat-App und kopiert
 * sie, steht sie als HTML in der Zwischenablage. Daraus wird Text mit
 * Markdown-Tabellen — genau das, was tabelleAb() wieder erkennt.
 *
 * @returns {string|null}  null, wenn keine Tabelle drin ist
 */
export function htmlZuText(html) {
  if (!html || !/<table/i.test(html) || typeof window === 'undefined' || !window.DOMParser) return null;
  const doc = new window.DOMParser().parseFromString(html, 'text/html');
  if (!doc.querySelector('table')) return null;
  const zelle = (td) => td.textContent.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
  const teile = [];
  const gehe = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        const t = n.textContent.replace(/\s+/g, ' ').trim();
        if (t) teile.push(t);
      } else if (n.nodeType === 1) {
        if (n.tagName === 'TABLE') {
          const zeilen = [...n.querySelectorAll('tr')].map((tr) => [...tr.children].map(zelle));
          if (!zeilen.length) continue;
          const md = zeilen.map((r) => `| ${r.join(' | ')} |`);
          md.splice(1, 0, `|${zeilen[0].map(() => '---').join('|')}|`);
          teile.push(md.join('\n'));
        } else if (n.querySelector && n.querySelector('table')) {
          gehe(n);
        } else if (n.tagName === 'BR') {
          continue;
        } else {
          const t = n.textContent.replace(/\s+/g, ' ').trim();
          if (t) teile.push(t);
        }
      }
    }
  };
  gehe(doc.body);
  return teile.join('\n');
}
