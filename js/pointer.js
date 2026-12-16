/* ============================================================
   pointer.js — Handballenerkennung.

   Auf dem iPad liegt beim Schreiben die Handkante auf dem Glas. iOS
   meldet das als ganz gewöhnliche Berührung, und ohne Gegenmaßnahme
   zieht sie einen Strich quer über die Seite.

   Regel: sobald ein Apple Pencil im Spiel war, werden Finger auf den
   Zeichenflächen für eine Weile ignoriert. Wer keinen Stift benutzt,
   merkt davon nichts und kann weiterhin mit dem Finger schreiben.
   ============================================================ */

const PALM_WINDOW_MS = 2000;
let lastPen = -Infinity;

/** Bei jedem pointerdown aufrufen, bevor entschieden wird. */
export function notePointer(e) {
  if (e.pointerType === 'pen') lastPen = performance.now();
}

/** Ist das vermutlich die aufliegende Hand und kein gewollter Strich? */
export function isPalm(e) {
  return e.pointerType === 'touch' && performance.now() - lastPen < PALM_WINDOW_MS;
}

/** Wurde in dieser Sitzung überhaupt schon ein Stift benutzt? */
export const pencilSeen = () => lastPen > -Infinity;
