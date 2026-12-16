/* ============================================================
   images.js — Bilder im Dokument.

   Ein Bild gehört zu einer Seite und liegt dort in Millimetern:

     { id, data, page, x, y, w, h, wrap }

   Millimeter und nicht Pixel, weil das ganze übrige Dokument in
   Millimetern rechnet — Ränder, Zeilenabstand, Glyphen. Ein Bild, das in
   Bildschirmpixeln läge, säße beim Ausdrucken woanders als in der
   Vorschau.

   `wrap` sagt, wie die Schrift damit umgeht:
     'around'  Text geht daran vorbei (Voreinstellung)
     'block'   Text hält die ganze Zeile frei
     'behind'  Text läuft darüber weg, das Bild liegt darunter

   Gespeichert wird als JPEG-Datenadresse. Das hat drei Gründe: es liegt
   in derselben IndexedDB wie alles andere (kein zweiter Speicherort, der
   beim Sichern vergessen werden kann), es überlebt das Sichern als Datei,
   und JPEG lässt sich unverändert ins PDF legen — siehe pdf.js.
   ============================================================ */

/*
 * Was in ein Dokument hineingehört. Ein Handyfoto hat 4000 Pixel Breite;
 * auf 80 mm Papier sind das über 1200 dpi. Das Vierfache dessen, was ein
 * Drucker auflöst, bläht die Datenbank auf und macht die Vorschau zäh.
 * 1600 Pixel auf der langen Seite reichen für ein Bild, das auf A4 höchstens
 * halbseitig steht, mit reichlich Reserve.
 */
const MAX_KANTE = 1600;
const QUALITAET = 0.85;

/* So groß kommt ein neues Bild auf die Seite: halbe Textbreite. Groß genug,
 * um etwas zu erkennen, klein genug, dass der Umfluss sofort sichtbar ist. */
const START_ANTEIL = 0.5;

/** Kleinste sinnvolle Kantenlänge in mm — darunter zieht man nur noch Staub. */
export const MIN_MM = 12;

/**
 * Liest eine Bilddatei ein, verkleinert sie und gibt eine JPEG-Datenadresse
 * samt Seitenverhältnis zurück.
 *
 * JPEG kennt keine Transparenz; ein durchsichtiges PNG bekommt deshalb
 * weißen Grund. Auf Papier ist das ohnehin die Wahrheit — ein Blatt ist
 * nicht durchsichtig.
 */
export function bildLesen(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Datei nicht lesbar'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Kein lesbares Bild'));
      img.onload = () => {
        const k = Math.min(1, MAX_KANTE / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * k));
        const h = Math.max(1, Math.round(img.height * k));
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ data: cv.toDataURL('image/jpeg', QUALITAET), ratio: w / h });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Legt ein neues Bild mittig in den Textbereich der Seite.
 *
 * @param {object} gelesen  Ergebnis von bildLesen()
 * @param {object} lay      Layout (für Format und Ränder)
 * @param {number} page     Seitennummer, auf der es landen soll
 */
export function bildAnlegen(gelesen, lay, page = 0) {
  const { marginLeft, marginRight } = lay.metrics;
  const textW = lay.format.w - marginLeft - marginRight;
  const w = textW * START_ANTEIL;
  const h = w / (gelesen.ratio || 1);

  return {
    id: 'im' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    /*
     * Zwei Fassungen: `orig` ist, was aus der Datei kam, `data` das, was
     * auf der Seite steht. Ohne Zuschnitt sind sie identisch.
     *
     * Der Zuschnitt ist damit nicht zerstörend — man kommt jederzeit auf
     * das ganze Bild zurück — und trotzdem müssen PDF- und
     * GoodNotes-Ausgabe nichts davon wissen: sie nehmen `data`, und darin
     * steckt der Zuschnitt schon.
     */
    orig: gelesen.data,
    data: gelesen.data,
    crop: { x: 0, y: 0, w: 1, h: 1 },     // Anteile des Originals
    ratio: gelesen.ratio || 1,
    page,
    x: marginLeft,
    y: Math.max(lay.rulingTop, (lay.format.h - h) / 2),
    w,
    h,
    wrap: 'around',
  };
}

/**
 * Rechnet `data` aus `orig` und dem Zuschnitt neu und passt das
 * Seitenverhältnis an.
 *
 * Die Bildhöhe auf der Seite folgt dem neuen Verhältnis, die Breite bleibt
 * stehen — beim Zuschneiden will man den Ausschnitt ändern, nicht die
 * Spalte, in der das Bild sitzt.
 */
export function zuschneiden(im) {
  return new Promise((resolve) => {
    const c = im.crop || { x: 0, y: 0, w: 1, h: 1 };
    const quelle = im.orig || im.data;
    const el = new Image();
    el.onerror = () => resolve(im);
    el.onload = () => {
      const sx = Math.round(c.x * el.width);
      const sy = Math.round(c.y * el.height);
      const sw = Math.max(1, Math.round(c.w * el.width));
      const sh = Math.max(1, Math.round(c.h * el.height));
      const cv = document.createElement('canvas');
      cv.width = sw;
      cv.height = sh;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(el, sx, sy, sw, sh, 0, 0, sw, sh);

      im.data = cv.toDataURL('image/jpeg', QUALITAET);
      im.ratio = sw / sh;
      im.h = im.w / im.ratio;
      cache.delete(im.id);              // die alte Fassung ist überholt
      resolve(im);
    };
    el.src = quelle;
  });
}

/*
 * Geladene Bilder, damit nicht bei jedem Neuzeichnen dieselbe Datenadresse
 * neu dekodiert wird. Beim Ziehen wird zwanzigmal je Sekunde gemalt — ohne
 * das ruckelt es sichtbar.
 */
const cache = new Map();

export function bildElement(im) {
  let el = cache.get(im.id);
  if (el && el.dataset.src === im.data) return el;
  el = new Image();
  el.dataset.src = im.data;
  el.src = im.data;
  cache.set(im.id, el);
  return el;
}

/** Vorab laden, damit das erste Zeichnen nicht leer bleibt. */
export function bilderLaden(images) {
  return Promise.all((images || []).filter((im) => im && im.data).map((im) => new Promise((r) => {
    const el = bildElement(im);
    if (el.complete && el.naturalWidth) { r(); return; }
    el.onload = () => r();
    el.onerror = () => r();
  })));
}

/**
 * Malt die Bilder einer Seite.
 * @param {number} k          Maßstab: Pixel (oder Punkte) je Millimeter
 * @param {string} auslassen  Kennung eines Bildes, das nicht gemalt wird —
 *                            das gewählte liegt in der Überlagerung.
 */
export function paintImages(ctx, images, page, k, auslassen = null) {
  for (const im of images || []) {
    if ((im.page || 0) !== page) continue;
    if (auslassen && im.id === auslassen) continue;
    if (!im.data) continue;                 // Schaubild: malt der Renderer
    const el = bildElement(im);
    if (!el.complete || !el.naturalWidth) continue;
    ctx.drawImage(el, im.x * k, im.y * k, im.w * k, im.h * k);
  }
}

/* ============================================================
   Arbeitsblätter
   ============================================================ */

/*
 * Ein Arbeitsblatt ist ein Bild, das die ganze Seite füllt und HINTER der
 * Schrift liegt ('behind'). Alles andere — Vorschau, PDF, GoodNotes —
 * kann es damit schon: dort ist es einfach ein Bild.
 *
 * Nur die Auflösung ist eine andere. 1600 Pixel reichen für ein Foto im
 * Text; ein ganzes Blatt mit kleiner Druckschrift braucht mehr, sonst
 * liest man die Aufgaben nicht mehr. 2400 Pixel auf der langen Seite sind
 * bei A4 gut 200 dpi.
 */
const BLATT_KANTE = 2400;

/**
 * Liest ein Arbeitsblatt: ein Bild — oder ein PDF, wenn der Browser es als
 * Bild öffnen kann.
 *
 * Für PDFs gibt es in PenType keinen eigenen Leser; dafür bräuchte es eine
 * fremde Bibliothek, und PenType lädt nichts nach. Safari (also das iPad)
 * zeigt ein PDF aber in einem <img> an — die erste Seite, als Vektor, und
 * damit in jeder Größe scharf. Andere Browser können das nicht; dann kommt
 * eine Fehlermeldung, die sagt, was stattdessen geht.
 *
 * @returns {Promise<{data:string, ratio:number}>}
 */
export function blattLesen(file) {
  const istPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(istPdf ? 'pdf' : 'bild'));
    };
    img.onload = () => {
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      if (!nw || !nh) { URL.revokeObjectURL(url); reject(new Error(istPdf ? 'pdf' : 'bild')); return; }
      /* Ein PDF misst in Punkt (A4: 595 × 842) — so klein gezeichnet wäre es
       * unscharf. Deshalb wird es hochgerechnet, ein Foto nur verkleinert. */
      const k = istPdf
        ? BLATT_KANTE / Math.max(nw, nh)
        : Math.min(1, BLATT_KANTE / Math.max(nw, nh));
      const w = Math.max(1, Math.round(nw * k));
      const h = Math.max(1, Math.round(nh * k));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve({ data: cv.toDataURL('image/jpeg', 0.9), ratio: w / h, pdf: istPdf });
    };
    img.src = url;
  });
}

/**
 * Welches Seitenformat passt zum Blatt? Ein PDF vom Lehrer ist fast immer
 * A4; ein Bildschirmfoto hat dagegen irgendein Verhältnis. Nur wenn es
 * wirklich passt (auf 3 %), wird das Format umgestellt — sonst bleibt es,
 * und das Blatt wird eingepasst.
 */
export function formatFuerBlatt(ratio, formats) {
  let best = null;
  for (const [key, f] of Object.entries(formats)) {
    const abw = Math.abs(f.w / f.h - ratio) / ratio;
    if (abw < 0.03 && (!best || abw < best.abw)) best = { key, abw };
  }
  return best ? best.key : null;
}

/** Legt ein Blatt auf eine Seite — seitenfüllend, sonst eingepasst und mittig. */
export function blattAnlegen(gelesen, format, page = 0) {
  const ratio = gelesen.ratio || 1;
  let w = format.w;
  let h = w / ratio;
  if (h > format.h) { h = format.h; w = h * ratio; }
  return {
    id: 'bl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    orig: gelesen.data,
    data: gelesen.data,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    ratio,
    page,
    x: (format.w - w) / 2,
    y: (format.h - h) / 2,
    w,
    h,
    wrap: 'behind',
    blatt: true,
  };
}

/*
 * Gedruckte Linien im Arbeitsblatt finden — damit die Antwort AUF den
 * Linien steht und nicht irgendwo dazwischen.
 *
 * Eine Linie ist eine Pixelreihe, die fast über die ganze Breite dunkle
 * Stellen hat, und zwar nur in einer dünnen Schicht. Gerade das zweite
 * unterscheidet sie von einer Zeile gedruckter Schrift: auch die kann über
 * die ganze Breite reichen, ist aber drei, vier Millimeter hoch.
 *
 * Gezählt wird in zehn Abschnitten statt in Pixeln, damit gepunktete und
 * gestrichelte Linien („..........") genauso zählen wie durchgezogene.
 *
 * @param {object} im    das Blatt (ein Bild mit blatt:true)
 * @param {object} feld  {x, y, w, h} in mm, Seitenkoordinaten
 * @returns {{y:number, x0:number, x1:number}[]}  jede Linie in mm: Mitte
 *          und waagerechte Ausdehnung, von oben nach unten
 */
export const LINIE_MAX_MM = 0.9;      // dicker ist keine Linie mehr, sondern Schrift
const LINIE_ABSCHNITTE = 10;
const LINIE_MIN_ABSCHNITTE = 8;       // so viele Abschnitte müssen etwas Dunkles haben
const PX_JE_MM = 6;

/*
 * Ein Stück des Blattes in fester Auflösung, als „dunkel oder nicht" je
 * Pixel.
 *
 * Die Schwelle richtet sich nach dem Papier drumherum und steht nicht
 * fest. Zuerst lag sie fest bei einem Grauwert von 170 — und die Tabellen
 * eines echten Arbeitsblatts waren damit unsichtbar: ihre Linien sind
 * hellblau-grau (Grauwert 190 bis 215) auf weißem Grund (254). Jetzt
 * zählt, was deutlich dunkler ist als das Papier; als Papier gilt, was
 * die hellsten zehn Prozent des Ausschnitts zeigen.
 */
const DUNKLER_ALS_PAPIER = 28;

function raster(el, im, x0, y0, x1, y1) {
  const w = Math.max(10, Math.round((x1 - x0) * PX_JE_MM));
  const h = Math.max(4, Math.round((y1 - y0) * PX_JE_MM));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const sx = ((x0 - im.x) / im.w) * el.naturalWidth;
  const sy = ((y0 - im.y) / im.h) * el.naturalHeight;
  const sw = ((x1 - x0) / im.w) * el.naturalWidth;
  const sh = ((y1 - y0) / im.h) * el.naturalHeight;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(el, sx, sy, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;

  const luma = new Uint8Array(w * h);
  const haeufig = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) {
    const l = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
    luma[i] = l;
    haeufig[l]++;
  }
  let papier = 255;
  for (let l = 255, n = 0; l >= 0; l--) {
    n += haeufig[l];
    if (n >= w * h * 0.1) { papier = l; break; }
  }
  const grenze = papier - DUNKLER_ALS_PAPIER;
  const dunkelPx = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (luma[i] < grenze) dunkelPx[i] = 1;
  return { w, h, dunkelPx };
}

/*
 * Kasten oder Tabellenzelle unter dem Feld?
 *
 * Bei einem Kasten schreibt man HINEIN, nicht auf seinen oberen Rand.
 * Genau das passierte zuerst: Ober- und Unterkante eines Kastens sehen
 * aus wie zwei Schreiblinien, und die Antwort landete auf dem Deckel.
 *
 * Gesucht wird vom Mittelpunkt des Feldes aus, in alle vier Richtungen
 * bis zum ersten dünnen Strich — so findet man die Zelle, in der das Feld
 * sitzt, auch wenn es etwas größer oder kleiner gezogen ist. Dann wird
 * nachgeprüft, dass die vier Striche wirklich einen geschlossenen Rahmen
 * bilden: oben und unten reichen fast über die ganze Breite, links und
 * rechts fast über die ganze Höhe. Das hält Stichpunktlinien draußen, die
 * sonst zwischen einer Spaltentrennung und dem Rand eines Kastens wie
 * eine Zelle aussähen — ihre Linien enden aber mehrere Millimeter vor
 * den senkrechten Strichen.
 *
 * @returns {?{oben:number, unten:number, links:number, rechts:number}} mm, Seitenkoordinaten
 */
const KASTEN_SUCHE = 6;            // mm über das Feld hinaus
const KASTEN_DECKUNG = 0.85;       // so viel eines Randes muss durchgezogen sein
const KASTEN_MIN = 3;              // mm — kleiner ist kein Kasten zum Hineinschreiben

export function kastenImBlatt(im, feld) {
  const el = bildElement(im);
  if (!el.complete || !el.naturalWidth) return null;
  const x0 = Math.max(im.x, feld.x - KASTEN_SUCHE);
  const x1 = Math.min(im.x + im.w, feld.x + feld.w + KASTEN_SUCHE);
  const y0 = Math.max(im.y, feld.y - KASTEN_SUCHE);
  const y1 = Math.min(im.y + im.h, feld.y + feld.h + KASTEN_SUCHE);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  const { w, h, dunkelPx } = raster(el, im, x0, y0, x1, y1);
  const dunkel = (x, y) => x >= 0 && y >= 0 && x < w && y < h && dunkelPx[y * w + x] === 1;
  const maxDicke = Math.max(1, Math.round(LINIE_MAX_MM * PX_JE_MM));

  const cx = Math.round((feld.x + feld.w / 2 - x0) * PX_JE_MM);
  const cy = Math.round((feld.y + feld.h / 2 - y0) * PX_JE_MM);
  if (dunkel(cx, cy)) return null;          // mitten in etwas Gedrucktem

  /* Vom Mittelpunkt aus bis zum ersten dünnen Strich. Über drei parallele
   * Strahlen, damit ein Loch in der Linie (Kantenglättung) nicht durch-
   * rutscht. Liefert die Mitte des Strichs oder null. */
  const strahl = (dx, dy) => {
    for (const versatz of [0, -3, 3]) {
      let x = cx + (dy ? versatz : 0);
      let y = cy + (dx ? versatz : 0);
      while (x >= 0 && y >= 0 && x < w && y < h) {
        if (dunkel(x, y)) {
          let n = 0;
          let ex = x, ey = y;
          while (dunkel(ex, ey) && n <= maxDicke + 1) { ex += dx; ey += dy; n++; }
          if (n <= maxDicke) return dx ? x + dx * (n - 1) / 2 : y + dy * (n - 1) / 2;
          break;                            // zu dick: Schrift, kein Rand
        }
        x += dx; y += dy;
      }
    }
    return null;
  };
  const oben = strahl(0, -1);
  const unten = strahl(0, 1);
  const links = strahl(-1, 0);
  const rechts = strahl(1, 0);
  if ([oben, unten, links, rechts].some((v) => v === null)) return null;
  if ((unten - oben) / PX_JE_MM < KASTEN_MIN || (rechts - links) / PX_JE_MM < KASTEN_MIN) return null;

  /* Der Rahmen muss geschlossen sein. Je Rand: in wie viel seiner Länge
   * liegt ein dunkles Pixel auf ihm (oder direkt daneben)? Die Ecken
   * bleiben außen vor, sie sind bei Kästen oft gerundet. */
  const ecke = Math.round(1.2 * PX_JE_MM);
  const deckungWaagerecht = (y) => {
    let an = 0, alle = 0;
    for (let x = Math.round(links) + ecke; x <= Math.round(rechts) - ecke; x++) {
      alle++;
      if (dunkel(x, Math.round(y)) || dunkel(x, Math.round(y) - 1) || dunkel(x, Math.round(y) + 1)) an++;
    }
    return alle ? an / alle : 0;
  };
  const deckungSenkrecht = (x) => {
    let an = 0, alle = 0;
    for (let y = Math.round(oben) + ecke; y <= Math.round(unten) - ecke; y++) {
      alle++;
      if (dunkel(Math.round(x), y) || dunkel(Math.round(x) - 1, y) || dunkel(Math.round(x) + 1, y)) an++;
    }
    return alle ? an / alle : 0;
  };
  if (deckungWaagerecht(oben) < KASTEN_DECKUNG || deckungWaagerecht(unten) < KASTEN_DECKUNG) return null;
  if (deckungSenkrecht(links) < KASTEN_DECKUNG || deckungSenkrecht(rechts) < KASTEN_DECKUNG) return null;

  return {
    oben: y0 + oben / PX_JE_MM,
    unten: y0 + unten / PX_JE_MM,
    links: x0 + links / PX_JE_MM,
    rechts: x0 + rechts / PX_JE_MM,
  };
}

export function linienImBlatt(im, feld) {
  const el = bildElement(im);
  if (!el.complete || !el.naturalWidth) return [];

  /* Nur das Stück unter dem Feld, in fester Auflösung. Links und rechts
   * etwas weniger als das Feld, damit ein senkrechter Tabellenstrich am
   * Rand nicht jede Reihe zur Linie macht. */
  const rand = Math.min(2, feld.w * 0.05);
  const x0 = Math.max(im.x, feld.x + rand);
  const x1 = Math.min(im.x + im.w, feld.x + feld.w - rand);
  const y0 = Math.max(im.y, feld.y);
  const y1 = Math.min(im.y + im.h, feld.y + feld.h);
  if (x1 - x0 < 3 || y1 - y0 < 1) return [];

  const { w, h, dunkelPx } = raster(el, im, x0, y0, x1, y1);

  const seg = w / LINIE_ABSCHNITTE;
  const reihen = [];
  const anteil = [];
  for (let y = 0; y < h; y++) {
    const belegt = new Array(LINIE_ABSCHNITTE).fill(false);
    let dunkel = 0;
    for (let x = 0; x < w; x++) {
      if (dunkelPx[y * w + x]) {
        dunkel++;
        belegt[Math.min(LINIE_ABSCHNITTE - 1, Math.floor(x / seg))] = true;
      }
    }
    const abschnitte = belegt.filter(Boolean).length;
    anteil.push(dunkel / w);
    reihen.push(abschnitte >= LINIE_MIN_ABSCHNITTE && dunkel / w > 0.08);
  }

  /*
   * Benachbarte Reihen zu einer Linie zusammenfassen, und zweimal
   * aussieben — beides unterscheidet eine Linie von Druckschrift:
   *
   *  1. Zu dicke Bündel sind Schrift.
   *  2. Eine Linie hat Luft um sich. Direkt darüber und darunter ist das
   *     Papier leer; in einer Zeile Druckschrift gibt es dagegen auch
   *     knapp neben der dichtesten Reihe noch viel Tinte — die Bäuche
   *     und Stämme der Buchstaben. Das erste Kriterium allein reichte
   *     nicht: die obere Kante von „n", „m", „e" bildet eine dünne,
   *     durchgehende Reihe, die wie eine Linie aussah.
   */
  const px = (mm) => Math.max(1, Math.round(mm * PX_JE_MM));
  const nahVon = px(0.35);
  const nahBis = px(1.2);
  const umgebung = (a, b) => {
    let m = 0;
    for (let y = a - nahBis; y < a - nahVon; y++) if (y >= 0 && y < h) m = Math.max(m, anteil[y]);
    for (let y = b + nahVon; y < b + nahBis; y++) if (y >= 0 && y < h) m = Math.max(m, anteil[y]);
    return m;
  };

  /*
   * Wie weit reicht die Linie waagerecht? Ein Feld, mit dem Finger
   * gezogen, ist fast nie so breit wie die Linie darunter — und dann stünde
   * die Antwort links davor oder rechts darüber hinaus.
   *
   * Zur Linie gehört eine Spalte, wenn sie in der Linienreihe dunkel ist,
   * knapp darüber und darunter aber hell. Das schließt die Buchstaben
   * eines Satzes aus, der auf derselben Höhe endet („… ist ______"): die
   * haben über der Grundlinie ihren Körper. Punkte einer gepunkteten Linie
   * werden über Lücken bis 3,5 mm verbunden; genommen wird das längste
   * Stück — ein einzelner Satzpunkt daneben ist keine Linie.
   */
  const ausdehnung = (a, b) => {
    const brueckeMax = px(3.5);
    let bestVon = 0, bestBis = w, bestLang = -1;
    let von = -1, zuletzt = -1;
    for (let x = 0; x <= w; x++) {
      let linie = false, umher = false;
      if (x < w) {
        for (let y = a; y < b; y++) if (dunkelPx[y * w + x]) { linie = true; break; }
        if (linie) {
          for (let y = a - nahBis; y < a - nahVon && !umher; y++) if (y >= 0 && dunkelPx[y * w + x]) umher = true;
          for (let y = b + nahVon; y < b + nahBis && !umher; y++) if (y < h && dunkelPx[y * w + x]) umher = true;
        }
      }
      const zaehlt = linie && !umher;
      if (zaehlt) {
        if (von < 0 || x - zuletzt > brueckeMax) {
          if (von >= 0 && zuletzt - von > bestLang) { bestLang = zuletzt - von; bestVon = von; bestBis = zuletzt + 1; }
          von = x;
        }
        zuletzt = x;
      }
      if (x === w && von >= 0 && zuletzt - von > bestLang) {
        bestLang = zuletzt - von; bestVon = von; bestBis = zuletzt + 1;
      }
    }
    return [bestVon, bestBis];
  };

  const linien = [];
  let start = -1;
  for (let y = 0; y <= h; y++) {
    const an = y < h && reihen[y];
    if (an && start < 0) start = y;
    if (!an && start >= 0) {
      const dicke = (y - start) / PX_JE_MM;
      let staerke = 0;
      for (let k = start; k < y; k++) staerke = Math.max(staerke, anteil[k]);
      if (dicke <= LINIE_MAX_MM && umgebung(start, y) < staerke * 0.4) {
        const [von, bis] = ausdehnung(start, y);
        linien.push({
          y: y0 + ((start + y) / 2) / PX_JE_MM,
          x0: x0 + von / PX_JE_MM,
          x1: x0 + bis / PX_JE_MM,
        });
      }
      start = -1;
    }
  }
  return linien;
}

/**
 * Aus den gefundenen Linien die Maße für ein Feld: wo die erste
 * Grundlinie sitzt und wie weit die nächste entfernt ist.
 *
 * Die Grundlinie liegt einen Hauch ÜBER der gedruckten Linie — von Hand
 * schreibt man auf die Linie, nicht in sie hinein.
 */
export const AUF_DER_LINIE = 0.35;    // mm über der Linienmitte

export const LINIE_EINZUG = 0.6;      // mm — man setzt nicht exakt am Linienanfang an

export function feldMasse(linien, feld, kasten = null) {
  /* Ein Kasten geht vor: wer in eine Zelle schreibt, meint die Zelle,
   * nicht ihren Rand. Die Maße relativ zum Feld, wie alles andere hier. */
  if (kasten) {
    return {
      abstand: undefined, erste: undefined, links: undefined, rechts: undefined, linien: 0,
      kasten: {
        oben: kasten.oben - feld.y,
        unten: kasten.unten - feld.y,
        links: kasten.links - feld.x,
        rechts: kasten.rechts - feld.x,
      },
    };
  }
  const leer = { abstand: undefined, erste: undefined, links: undefined, rechts: undefined, linien: 0, kasten: undefined };
  if (!linien.length) return leer;
  const ys = linien.map((l) => l.y);
  let abstand;
  if (ys.length >= 2) {
    const d = ys.slice(1).map((y, i) => y - ys[i]).sort((a, b) => a - b);
    abstand = d[d.length >> 1];
  } else {
    /* Nur eine Linie — eine Lücke im Satz. Darunter ist kein Platz für
     * eine zweite Zeile, also so weit, dass keine mehr ins Feld passt:
     * dann wird lieber verkleinert als unter die Linie geschrieben. */
    abstand = Math.max(8, feld.h * 2);
  }
  /* Waagerecht: wo die Linien typischerweise anfangen und aufhören — der
   * Median, nicht das Äußerste. Beim ersten echten Blatt reichte eine von
   * vier Stichpunktlinien bis in ihren Aufzählungspunkt hinein, und mit
   * dem Äußersten klebte danach JEDE Zeile an ihrem Punkt. */
  const median = (xs) => { const a = [...xs].sort((p, q) => p - q); return a[a.length >> 1]; };
  const von = median(linien.map((l) => l.x0));
  const bis = median(linien.map((l) => l.x1));
  const breitGenug = bis - von >= 8;
  return {
    abstand,
    erste: ys[0] - AUF_DER_LINIE - feld.y,
    links: breitGenug ? von - feld.x + LINIE_EINZUG : undefined,
    rechts: breitGenug ? bis - feld.x : undefined,
    linien: ys.length,
    kasten: undefined,
  };
}
