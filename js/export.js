/* ============================================================
   export.js — Dokument als PDF sichern und Seiten zusammenlegen.

   Der Export ist vektoriell: jeder Strich landet als Pfad im PDF,
   nicht als Pixel. Das bedeutet scharf in jeder Zoomstufe, deutlich
   kleinere Dateien und einen sauberen Import in GoodNotes.
   ============================================================ */

import {
  layout, paintPaper, paintPage, paintAnnotations, buildEraser, PT_PER_MM,
} from './renderer.js';
import { PDFCanvas, buildPDF } from './pdf.js';
import { buildGoodNotes } from './goodnotes.js';

/** Canvas als JPEG-Bytes — für das Vorschaubild in der GoodNotes-Datei. */
async function canvasToJpeg(canvas, quality = 0.8) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  if (!blob) throw new Error('Canvas konnte nicht als JPEG gelesen werden');
  return new Uint8Array(await blob.arrayBuffer());
}

/* Auflösung der Rasterausgabe (Vorschau, Miniaturen): Pixel je Millimeter. */
export const SCREEN_K = 7.6;   // ≈ 193 dpi

/**
 * Malt eine komplette Seite mit allen Ebenen auf einen frischen Canvas.
 * Wird für Miniaturen gebraucht und überall dort, wo ein Bild nötig ist.
 *
 * @param {number} k  Pixel je Millimeter
 */
export function composePage(doc, lay, pageIndex, k) {
  const fmt = lay.format;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(fmt.w * k);
  canvas.height = Math.round(fmt.h * k);
  const ctx = canvas.getContext('2d');
  const st = doc.settings;
  const mask = buildEraser(doc.annotations, pageIndex, k);

  paintPaper(ctx, st, lay, k);
  paintPage(ctx, lay.pages[pageIndex], st, lay, k, mask);

  // Anmerkungen auf eigener Ebene, damit der Marker korrekt multipliziert
  // und nicht das Papier mit einfärbt.
  const over = document.createElement('canvas');
  over.width = canvas.width;
  over.height = canvas.height;
  paintAnnotations(over.getContext('2d'), doc.annotations, pageIndex, lay, k, mask);
  ctx.drawImage(over, 0, 0);
  over.width = over.height = 0;

  return canvas;
}

/**
 * Gibt eine fertige Datei an das Gerät weiter.
 *
 * Auf dem iPad ist der Unterschied groß. Ein gewöhnlicher Download-Link
 * führt in Safaris Dateivorschau: eine leere Seite mit dem Dateisymbol, wo
 * man erst „In GoodNotes öffnen" suchen oder oben rechts auf Teilen tippen
 * muss. Mit navigator.share kommt stattdessen sofort das Teilen-Blatt des
 * Systems, in dem GoodNotes schon steht — ein Tipp statt drei.
 *
 * Teilen geht nur direkt aus einer Berührung heraus und nur über HTTPS;
 * wo es fehlt oder abgelehnt wird, bleibt der Download-Link. Ein Abbruch
 * durch den Nutzer ist kein Fehler und darf nicht in den Download kippen —
 * sonst hat man nach dem Abbrechen doch eine Datei am Hals.
 */
async function dateiGeben(blob, dateiname) {
  try {
    const file = new File([blob], dateiname, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
      return 'geteilt';
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return 'abgebrochen';
    /* alles andere: unten der gewohnte Weg */
  }

  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = dateiname;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  return 'geladen';
}

/**
 * Schreibt das Dokument als Vektor-PDF und gibt sie an das Gerät weiter.
 *
 * Zurück kommt nicht nur die Seitenzahl, sondern auch, was daraus wurde.
 * „abgebrochen" heißt: der Nutzer hat das Teilen-Blatt weggewischt, es
 * liegt also keine Datei vor — wer darauf gewartet hat, darf das nicht als
 * Erfolg verbuchen.
 *
 * @returns {Promise<{seiten:number, wie:'geteilt'|'geladen'|'abgebrochen'}>}
 */
export async function exportPDF(doc, glyphs, onProgress = () => {}) {
  const st = doc.settings;
  const lay = layout(doc.text || '', st, glyphs, doc.seed, doc.images, doc.felder);

  const k = PT_PER_MM;                    // im PDF wird in Punkten gerechnet
  const widthPt = lay.format.w * k;
  const heightPt = lay.format.h * k;

  const canvases = [];
  for (let i = 0; i < lay.pages.length; i++) {
    onProgress(i + 1, lay.pages.length);

    const cv = new PDFCanvas(widthPt, heightPt);
    const mask = buildEraser(doc.annotations, i, k);

    paintPaper(cv, st, lay, k);
    paintPage(cv, lay.pages[i], st, lay, k, mask);
    paintAnnotations(cv, doc.annotations, i, lay, k, mask);

    canvases.push(cv);
    await new Promise((r) => setTimeout(r, 0));   // Oberfläche nicht blockieren
  }

  const title = (doc.title || 'Dokument').trim() || 'Dokument';
  // pdf.js rechnet in Punkten und kennt keine Millimeter — hier umgerechnet.
  const images = (doc.images || []).map((im) => ({
    data: im.data,
    page: im.page || 0,
    xPt: im.x * k, yPt: im.y * k, wPt: im.w * k, hPt: im.h * k,
  }));
  const blob = await buildPDF(canvases, { widthPt, heightPt, title, images });

  const name = title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'Dokument';
  const wie = await dateiGeben(blob, `${name}.pdf`);

  return { seiten: lay.pages.length, wie };
}

/**
 * Schreibt das Dokument als `.goodnotes`-Datei.
 *
 * Das Format ist nicht dokumentiert, sondern aus echten Dateien abgeleitet
 * und auf einem iPad Schritt für Schritt geprüft: die Schrift erscheint,
 * sitzt auf den Linien und lässt sich mit GoodNotes' eigenem Radierer
 * bearbeiten. Was dort noch niemand gesehen hat, sind mehrere Seiten.
 *
 * @returns {Promise<{seiten:number, wie:'geteilt'|'geladen'|'abgebrochen'}>}
 */
export async function exportGoodNotes(doc, glyphs) {
  const st = doc.settings;
  const lay = layout(doc.text || '', st, glyphs, doc.seed, doc.images, doc.felder);

  // Seitenhintergrund als PDF — kommt als Anhang in die Datei.
  const k = PT_PER_MM;
  const wPt = lay.format.w * k;
  const hPt = lay.format.h * k;
  const cv = new PDFCanvas(wPt, hPt);
  paintPaper(cv, st, lay, k);
  const pdfBlob = await buildPDF([cv], { widthPt: wPt, heightPt: hPt, title: doc.title || '' });
  const paperPdf = new Uint8Array(await pdfBlob.arrayBuffer());

  // Vorschaubild der ersten Seite.
  const preview = composePage(doc, lay, 0, 2.2);
  const thumbnail = await canvasToJpeg(preview, 0.75);
  preview.width = preview.height = 0;

  const blob = await buildGoodNotes(doc, glyphs, { paperPdf, thumbnail });

  const title = (doc.title || 'Dokument').trim() || 'Dokument';
  const name = title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'Dokument';
  const wie = await dateiGeben(blob, `${name}.goodnotes`);

  return { seiten: lay.pages.length, wie };
}
