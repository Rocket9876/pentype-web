/* ============================================================
   charset.js — welche Zeichen ein Handschrift-Set enthalten kann.
   ============================================================ */

const chars = (s) => Array.from(s);

/*
 * Buchstabenverbindungen. Sie sind der Hauptgrund, warum gesetzte
 * Handschrift auffällt: wer „ch" von Hand schreibt, hebt den Stift nicht ab.
 *
 * Technisch sind sie nichts Besonderes — ein Schlüssel mit mehreren Zeichen
 * im selben Glyphenspeicher. Das Layout greift beim Setzen den längsten
 * passenden Schlüssel und behandelt ihn wie ein einzelnes Zeichen.
 *
 * Die Kernliste sind die zehn häufigsten deutschen Verbindungen — damit ist
 * man in ein paar Minuten durch und hat den größten Teil des Effekts.
 */
export const PAIRS_CORE = ['ch', 'ei', 'en', 'er', 'ie', 'in', 'st', 'te', 'un', 'sch'];
export const PAIRS_MORE = [
  /* Konsonantengruppen und Doppelungen */
  'ck', 'nd', 'ng', 'lt', 'tl', 'ss', 'tt', 'll', 'mm', 'nn', 'pp', 'rr',
  /* Vokalverbindungen */
  'au', 'eu', 'äu', 'uh',
  /* Häufige Endungen und Silbenanfänge */
  'be', 'de', 'ge', 'he', 'le', 'me', 'ne', 're', 'se', 'we',
  'an', 'et', 'ur', 'or', 'ar',
];

export const GROUPS = [
  { id: 'lower',  label: 'Kleinbuchstaben', always: true,  chars: chars('abcdefghijklmnopqrstuvwxyz') },
  { id: 'upper',  label: 'Großbuchstaben',  always: true,  chars: chars('ABCDEFGHIJKLMNOPQRSTUVWXYZ') },
  { id: 'digits', label: 'Ziffern',         always: true,  chars: chars('0123456789') },
  { id: 'punct',  label: 'Satzzeichen',     always: true,  chars: chars('.,!?;:\'"()-–—…/&%@#*+=') },
  { id: 'de',     label: 'Deutsch',         chars: chars('äöüÄÖÜß„“‚‘') },
  { id: 'fr',     label: 'Französisch',     chars: chars('àâçéèêëîïôùûüÿœÀÂÇÉÈÊËÎÏÔÙÛŸŒ«»') },
  { id: 'es',     label: 'Spanisch',        chars: chars('áéíóúñü¿¡ÁÉÍÓÚÑ') },
  { id: 'math',   label: 'Mathe',           chars: chars('<>≤≥≠≈±×·÷√π∞°μ^~_[]{}|\\$€£') },
  /* Pfeile stehen auf jedem Lernzettel: „Licht + Wasser → Zucker“. */
  { id: 'pfeile', label: 'Pfeile',          chars: chars('→←↔⇒↑↓') },
  { id: 'pairs',  label: 'Verbindungen',    chars: PAIRS_CORE.slice() },
  { id: 'pairs+', label: 'Mehr Verbindungen', chars: PAIRS_MORE.slice() },
  /*
   * Hoch- und tiefgestellt kann PenType aus den eigenen Ziffern rechnen
   * (siehe renderer.js) — dafür muss hier niemand etwas schreiben. Wer
   * es trotzdem selbst schreiben will, schaltet diese Gruppe ein: was
   * geschrieben ist, geht beim Setzen vor. Ganz unten, weil darunter die
   * Regler für Größe und Lage stehen — dort, wo man sie schreibt.
   */
  { id: 'hochtief', label: 'Hoch & tief',   chars: chars('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉₊₋') },
];

/** Standardmäßig aktive Gruppen für ein neues Set. */
export const DEFAULT_GROUPS = ['lower', 'upper', 'digits', 'punct', 'de', 'pairs'];

/** Ist der Schlüssel eine Verbindung (mehr als ein Zeichen)? */
export const isPair = (key) => [...key].length > 1;

/** Alle Zeichen der aktiven Gruppen + eigene Zeichen, ohne Duplikate. */
export function charsFor(groupIds, custom = []) {
  const seen = new Set();
  const out = [];
  for (const g of GROUPS) {
    if (!groupIds.includes(g.id)) continue;
    for (const c of g.chars) if (!seen.has(c)) { seen.add(c); out.push(c); }
  }
  for (const c of custom) if (!seen.has(c)) { seen.add(c); out.push(c); }
  return out;
}

/** Gruppen mit ihren Zeichen, für die Anzeige im Raster. */
export function groupedChars(groupIds, custom = []) {
  const groups = GROUPS
    .filter((g) => groupIds.includes(g.id))
    .map((g) => ({ id: g.id, label: g.label, chars: g.chars.slice() }));
  if (custom.length) groups.push({ id: 'custom', label: 'Eigene Zeichen', chars: custom.slice() });
  return groups;
}

/**
 * Zeichen, die beim Rendern übersprungen werden dürfen, ohne dass etwas fehlt.
 * (Leerzeichen und Zeilenumbrüche steuert das Layout selbst.)
 */
export const LAYOUT_CHARS = new Set([' ', '\n', '\t', '\r', ' ']);
