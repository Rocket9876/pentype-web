/* ============================================================
   pdfseiten.js — ein PDF Seite für Seite als Bild lesen.

   Safari zeigt ein PDF in einem <img> zwar an, aber nur die erste Seite.
   Für ein Arbeitsblatt mit drei Seiten reicht das nicht. Deshalb liegt
   pdf.js (Mozilla, Apache-2.0) in vendor/pdfjs — im Projekt selbst, nicht
   aus dem Netz nachgeladen, damit es auch offline geht. Geladen wird es
   erst, wenn wirklich ein PDF kommt: die App startet so schnell wie vorher.
   ============================================================ */

const BASIS = new URL('../vendor/pdfjs/', import.meta.url).href;

/* So groß wie ein Arbeitsblatt aus einem Bild (siehe images.js): 2400
 * Pixel auf der langen Seite sind bei A4 gut 200 dpi. */
const KANTE = 2400;

/* Mehr Seiten nimmt PenType nicht auf einmal — jede ist ein großes Bild,
 * und ein iPad hat nicht unbegrenzt Speicher. */
export const PDF_MAX_SEITEN = 40;

let bibliothek = null;
async function pdfjs() {
  if (!bibliothek) {
    bibliothek = await import('../vendor/pdfjs/pdf.min.mjs');
    bibliothek.GlobalWorkerOptions.workerSrc = BASIS + 'pdf.worker.min.mjs';
  }
  return bibliothek;
}

export const istPdf = (file) =>
  !!file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));

/**
 * Alle Seiten eines PDFs als JPEG — in derselben Form wie blattLesen.
 *
 * @param {Blob} file
 * @param {(fertig:number, alle:number) => void} [beiSeite]  für eine Fortschrittsanzeige
 * @returns {Promise<{seiten: {data:string, ratio:number, pdf:true}[], alle:number}>}
 *   alle: so viele Seiten hat das PDF (auch wenn nur PDF_MAX_SEITEN gelesen wurden)
 */
export async function pdfSeitenLesen(file, beiSeite) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    standardFontDataUrl: BASIS + 'standard_fonts/',
    wasmUrl: BASIS + 'wasm/',
    iccUrl: BASIS + 'iccs/',
    isEvalSupported: false,
  }).promise;
  try {
    const alle = doc.numPages;
    const n = Math.min(alle, PDF_MAX_SEITEN);
    const seiten = [];
    for (let i = 1; i <= n; i++) {
      const seite = await doc.getPage(i);
      const eins = seite.getViewport({ scale: 1 });
      const vp = seite.getViewport({ scale: KANTE / Math.max(eins.width, eins.height) });
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(vp.width));
      cv.height = Math.max(1, Math.round(vp.height));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      await seite.render({ canvas: cv, canvasContext: ctx, viewport: vp }).promise;
      seiten.push({ data: cv.toDataURL('image/jpeg', 0.9), ratio: cv.width / cv.height, pdf: true });
      seite.cleanup();
      cv.width = cv.height = 0;                // Speicher gleich wieder frei
      if (beiSeite) beiSeite(i, n);
    }
    return { seiten, alle };
  } finally {
    doc.destroy();
  }
}
