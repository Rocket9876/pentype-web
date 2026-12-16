/* ============================================================
   sw.js — Offline-Betrieb.

   Die App besteht aus einer Handvoll statischer Dateien; alles Eigene
   liegt in IndexedDB. Damit reicht ein einfacher Hüllen-Cache, um sie
   auf dem iPad ohne Netz zu benutzen — im Zug, im Unterricht, überall.

   Strategie: erst das Netz, der Cache als Rückfall.

   Vorher war es umgekehrt — ausliefern aus dem Cache, im Hintergrund
   erneuern. Das ist schneller, hat aber eine böse Folge: nach einem Deploy
   sah man die alte Fassung noch einen ganzen Start lang. Wer einen Fehler
   meldet, bekommt den Fix gemeldet, lädt neu und sieht ihn trotzdem nicht.
   Genau das ist zweimal passiert. Ein Netzabruf für ein paar Kilobyte ist
   der bessere Handel; ohne Netz greift der Cache wie zuvor.
   ============================================================ */

const VERSION = 'pentype-2026-10-23b';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/app.css',
  './js/main.js',
  './js/renderer.js',
  './js/strokes.js',
  './js/capture.js',
  './js/charset.js',
  './js/store.js',
  './js/export.js',
  './js/pdf.js',
  './js/pointer.js',
  './js/goodnotes.js',
  './js/variants.js',
  './js/guete.js',
  './js/trennung.js',
  './js/images.js',
  './js/zeichnung.js',
  './js/tabelle.js',
  './js/pdfseiten.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/feder-180.png',
  './icons/feder-192.png',
  './icons/linien-180.png',
  './icons/linien-192.png',
  './icons/feder-dunkel-180.png',
  './icons/feder-dunkel-192.png',
  './icons/linien-dunkel-180.png',
  './icons/linien-dunkel-192.png',
  './manifest-feder.webmanifest',
  './manifest-linien.webmanifest',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      // Einzeln, damit eine fehlende Datei nicht die ganze Installation kippt.
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /*
   * Das Postfach geht den Service Worker nichts an.
   *
   * Es ist eine Durchreiche: was einmal abgeholt wurde, ist weg. Eine
   * zwischengespeicherte Antwort wäre also immer falsch — im besten Fall
   * leer, im schlimmsten legt sie denselben Text ein zweites Mal an. Ohne
   * respondWith holt der Browser die Anfrage selbst, und der Worker hält
   * sich ganz heraus.
   */
  if (url.pathname.startsWith('/api/')) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      // Kein Netz (oder Netlify gerade nicht erreichbar): dann der Cache.
      .catch(() => caches.match(req).then((hit) => hit || Promise.reject(new Error('offline')))),
  );
});
