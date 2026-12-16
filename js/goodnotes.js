/* ============================================================
   goodnotes.js — Dokument als .goodnotes-Datei schreiben.

   Eine .goodnotes-Datei ist ein ZIP mit zehn Einträgen. Die Striche
   liegen als Punktlisten in notes/<UUID>, der Seitenhintergrund als PDF
   in attachments/<UUID>, und index.events.pb hält Dokument, Seite,
   Anhang und Notiz zusammen.

   Alle .pb-Dateien sind LÄNGENPRÄFIXIERTE Protobuf-Sätze
   ([varint Länge][Nachricht])…, nicht eine Nachricht am Stück. Einzige
   Ausnahme: schema.pb ist eine bare Nachricht.

   Aufbau und Feldbedeutungen stammen aus der Untersuchung zweier echter
   Dateien, siehe tools/goodnotes/README.md.

   ACHTUNG: Ob GoodNotes eine selbst gebaute Datei annimmt, lässt sich
   nur auf einem iPad prüfen. Diese Umgebung hat kein GoodNotes.
   ============================================================ */

import { layout, PT_PER_MM } from './renderer.js';
import { glyphMatrix, mapStrokes } from './strokes.js';
import { strichMuster } from './zeichnung.js';

/*
 * Punkte: der Ä-Punkt, der i-Punkt, der Doppelpunkt.
 *
 * Wer einen Punkt tippt statt zieht, schreibt einen Strich aus EINEM
 * Messpunkt. In der Vorschau wird daraus ein runder Klecks; in die
 * GoodNotes-Datei kam er gar nicht — dort wurden nur Striche mit
 * mindestens zwei Punkten geschrieben, und die Punkte über ä, ö, ü
 * fehlten. Ein Strich mit lauter gleichen Punkten hat ohne Länge auch
 * keine Richtung, aus der GoodNotes ihn zeichnen könnte.
 *
 * Solche Striche werden deshalb zu einem winzigen Strich gestreckt:
 * kürzer als seine Breite, mit runden Enden ist das ein Punkt.
 */
const PUNKT_ANTEIL = 0.3;   // Länge des Ersatzstrichs, als Anteil der Strichbreite

/** @returns {?Array<{x:number,y:number,p?:number}>} zeichenbare Punkte, oder null für einen leeren Strich */
export function punktSichtbar(pts, laenge) {
  if (!pts || !pts.length) return null;
  const a = pts[0];
  const hatLaenge = pts.some((q) => Math.abs(q.x - a.x) > 1e-6 || Math.abs(q.y - a.y) > 1e-6);
  if (pts.length > 1 && hatLaenge) return pts;
  const halb = Math.max(1e-3, laenge) / 2;
  return [{ ...a, x: a.x - halb }, { ...a, x: a.x + halb }];
}

/*
 * EIN Maßstab, nicht zwei: Seite UND Striche liegen in GoodNotes-Einheiten.
 * A4 misst dort 1091,347 x 1543,465 statt 595,28 x 841,89 pt, Verhältnis
 * genau 11/6. Nur das beigelegte Papier-PDF rechnet in Punkt; GoodNotes
 * rechnet es beim Anzeigen auf die Seitengröße hoch.
 *
 * Zuerst hatte ich es andersherum angenommen, weil Conwrites „Hallo" nur
 * 43,6 Einheiten spannt — im Seitenmaßstab 8 mm für fünf Buchstaben, was
 * mir unmöglich klein vorkam. Der Bildschirm zeigt aber genau das: ihr
 * „Hallo" ist dort 113 px breit bei 115 px Linienabstand, also kaum
 * breiter als eine Zeile hoch ist. An drei Bildschirmfotos nachgemessen
 * liegt der Linienabstand bei 45 Einheiten, das Papier zeichnet ihn mit
 * 25 pt — 45/25 = 1,8, und das ist 11/6.
 */
export const PAGE_UNITS_PER_PT = 11 / 6;
export const STROKE_UNITS_PER_MM = PT_PER_MM * PAGE_UNITS_PER_PT;

/*
 * Zwei Zahlen aus der echten Datei, deren Bedeutung nur zu ahnen ist:
 * GRID sind 16 pt in GoodNotes-Einheiten (das Standardraster), INSET ist
 * der Satzspiegel der Seite. Nachgerechnet an A4: 1091,347 - 88 = 1003,347
 * und 1543,465 - 117,333 = 1426,132, genau die Werte der Vorlage.
 */
const GRID = 16 * (11 / 6);
const INSET = { l: 44, t: 58.667, r: 88, b: 117.333 };

/* ============================================================
   Der gepackte Strichblock — wo GoodNotes die Geometrie wirklich hinlegt
   ============================================================ */

/*
 * Lange Zeit stand hier ein fester Block, in den nur die Strichbreite
 * hineingeschrieben wurde; die Punkte lagen daneben im Feld 9. Das hat
 * gezeichnet und ließ sich radieren — aber GoodNotes behandelte die
 * Schrift nicht wie Tinte: ein Tipp darauf zeigte einen Rahmen mit
 * Anfassern, und Durchstreichen löschte nichts.
 *
 * Zwei echte Dateien nebeneinander haben den Grund gezeigt. In GoodNotes'
 * eigener Datei ist Feld 9 LEER, und die ganze Geometrie steckt in diesem
 * Block. Er ist also kein Beiwerk, sondern der Ort, an dem die Tinte
 * steht — wer ihn leer lässt, liefert ein Objekt ohne Striche ab, und
 * GoodNotes zeigt genau das: eine Kiste mit Ecken.
 *
 * Entpackt sieht er so aus (alles Little-Endian):
 *
 *     0   "tpl\0"
 *     4   u32   Gesamtlänge dieses entpackten Blocks
 *     8   "vuA(v)A(S(uu))A(S(uuuu))vA(f)\0"   — der Bauplan des Restes
 *    38   u16   2
 *    40   f32   Strichbreite
 *    44   A(v)  u32 Anzahl, dann je Punkt ein u16: 0 für den ersten, sonst 1
 *         A(S(uu))    u32 Anzahl = 1, dann der Startpunkt als zwei f32
 *         A(S(uuuu))  u32 Anzahl = Punkte-1, dann je Abschnitt VIER f32
 *         u16   1
 *         A(f)  u32 Anzahl = 0
 *
 * Die vier Zahlen je Abschnitt sind ein Stützpunkt und der Endpunkt —
 * GoodNotes legt Handschrift als Folge quadratischer Kurven ab. Wir haben
 * Geraden. Setzt man den Stützpunkt genau in die Mitte zwischen die
 * beiden Endpunkte, ist die Kurve wieder eine Gerade — und zwar dieselbe,
 * egal ob GoodNotes die vier Zahlen als Kurve oder als zwei Punkte liest.
 */
const TPL_FORM = 'vuA(v)A(S(uu))A(S(uuuu))vA(f)';

export function strokeTypeBlob(pts, width) {
  const n = pts.length;
  /* 38 Kopf + 2 + 4 Breite + 4+2n + 4+8 + 4+16(n-1) + 2 + 4 — ohne Punkte
   * (eine Linie, siehe linieFeld) stehen nur drei Nullen da. */
  const roh = new Uint8Array(n ? 54 + 18 * n : 62);
  const dv = new DataView(roh.buffer);
  const schrift = new TextEncoder();

  roh.set(schrift.encode('tpl'), 0);        // roh[3] bleibt 0
  dv.setUint32(4, roh.length, true);
  roh.set(schrift.encode(TPL_FORM), 8);     // roh[37] bleibt 0

  let p = 38;
  dv.setUint16(p, 2, true); p += 2;
  dv.setFloat32(p, width, true); p += 4;

  dv.setUint32(p, n, true); p += 4;
  for (let i = 0; i < n; i++) { dv.setUint16(p, i ? 1 : 0, true); p += 2; }

  if (n) {
    dv.setUint32(p, 1, true); p += 4;
    dv.setFloat32(p, pts[0].x, true); p += 4;
    dv.setFloat32(p, pts[0].y, true); p += 4;
  } else p += 4;

  dv.setUint32(p, Math.max(0, n - 1), true); p += 4;
  for (let i = 1; i < n; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    dv.setFloat32(p, (a.x + b.x) / 2, true); p += 4;   // Stützpunkt: die Mitte
    dv.setFloat32(p, (a.y + b.y) / 2, true); p += 4;
    dv.setFloat32(p, b.x, true); p += 4;
    dv.setFloat32(p, b.y, true); p += 4;
  }

  dv.setUint16(p, 1, true); p += 2;
  dv.setUint32(p, 0, true); p += 4;

  return applePacken(roh);
}

/*
 * Apples Rahmen um einen LZ4-Block: "bv41", die entpackte und die gepackte
 * Länge, der Block, und "bv4$" als Schlusszeichen. Genau so liegt er in
 * GoodNotes' eigenen Dateien.
 */
function applePacken(roh) {
  const block = lz4Packen(roh);
  const out = new Uint8Array(12 + block.length + 4);
  const dv = new DataView(out.buffer);
  out.set([0x62, 0x76, 0x34, 0x31], 0);     // bv41
  dv.setUint32(4, roh.length, true);
  dv.setUint32(8, block.length, true);
  out.set(block, 12);
  out.set([0x62, 0x76, 0x34, 0x24], 12 + block.length);   // bv4$
  return out;
}

/*
 * LZ4, die Blockfassung — knapp sechzig Zeilen, weil PenType nichts
 * nachlädt.
 *
 * Ein Block besteht aus Abschnitten: ein Kopfbyte (oben die Anzahl roher
 * Bytes, unten die Länge einer Wiederholung), die rohen Bytes, dann der
 * Abstand zur Wiederholung. Wer 15 braucht, hängt weitere Bytes an. Die
 * letzten fünf Bytes müssen roh sein, und näher als zwölf ans Ende darf
 * keine Wiederholung reichen — daran hängt, ob fremde Entpacker den Block
 * annehmen.
 */
const LZ4_MINDEST = 4;         // kürzere Wiederholungen lohnen nicht
const LZ4_LETZTE = 5;          // die letzten Bytes bleiben roh
const LZ4_GRENZE = 12;         // so weit vor dem Ende hört die Suche auf

export function lz4Packen(src) {
  const n = src.length;
  const out = [];
  const tab = new Int32Array(1 << 12).fill(-1);
  const lies = (p) => ((src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0);
  const streu = (v) => (Math.imul(v, 2654435761) >>> 20);
  const laenge = (wert) => {
    if (wert < 15) return;
    let rest = wert - 15;
    while (rest >= 255) { out.push(255); rest -= 255; }
    out.push(rest);
  };

  let anker = 0;
  let i = 0;
  while (i < n - LZ4_GRENZE) {
    const h = streu(lies(i));
    const ref = tab[h];
    tab[h] = i;
    if (ref < 0 || i - ref > 65535 || lies(ref) !== lies(i)) { i++; continue; }

    let len = LZ4_MINDEST;
    while (i + len < n - LZ4_LETZTE && src[ref + len] === src[i + len]) len++;

    const roh = i - anker;
    const kopf = len - LZ4_MINDEST;
    out.push(((roh < 15 ? roh : 15) << 4) | (kopf < 15 ? kopf : 15));
    laenge(roh);
    for (let k = anker; k < i; k++) out.push(src[k]);
    const abstand = i - ref;
    out.push(abstand & 0xff, (abstand >> 8) & 0xff);
    laenge(kopf);

    i += len;
    anker = i;
  }

  const roh = n - anker;
  out.push((roh < 15 ? roh : 15) << 4);
  laenge(roh);
  for (let k = anker; k < n; k++) out.push(src[k]);
  return Uint8Array.from(out);
}

/* ============================================================
   Protobuf schreiben
   ============================================================ */

class Writer {
  constructor() { this.parts = []; this.len = 0; }

  raw(bytes) { this.parts.push(bytes); this.len += bytes.length; return this; }

  varint(value) {
    let v = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    const bytes = [];
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v > 0n) b |= 0x80;
      bytes.push(b);
    } while (v > 0n);
    return this.raw(new Uint8Array(bytes));
  }

  tag(field, wire) { return this.varint(field * 8 + wire); }

  uint(field, value) { return this.tag(field, 0).varint(value); }

  bytes(field, data) {
    const b = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    return this.tag(field, 2).varint(b.length).raw(b);
  }

  /** Untergeordnete Nachricht: Baufunktion bekommt einen eigenen Writer. */
  sub(field, build) {
    const w = new Writer();
    build(w);
    return this.bytes(field, w.done());
  }

  f32(field, value) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, value, true);
    return this.tag(field, 5).raw(b);
  }

  f64(field, value) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, value, true);
    return this.tag(field, 1).raw(b);
  }

  done() {
    const out = new Uint8Array(this.len);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

/** Sätze zu einem längenpräfixierten Strom zusammensetzen. */
function stream(messages) {
  const w = new Writer();
  for (const m of messages) w.varint(m.length).raw(m);
  return w.done();
}

const msg = (build) => { const w = new Writer(); build(w); return w.done(); };

/* ============================================================
   ZIP schreiben (ohne Kompression — gültig und am wenigsten fehleranfällig)
   ============================================================ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* Exportiert, damit die Prüfung den ausgelieferten MIME-Typ lesen kann. */
export function zip(entries) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;

  const u16 = (v) => new Uint8Array([v & 255, (v >> 8) & 255]);
  const u32 = (v) => new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
  const cat = (...a) => {
    const n = a.reduce((s, x) => s + x.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const x of a) { out.set(x, o); o += x.length; }
    return out;
  };

  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = cat(
      u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameBytes.length), u16(0), nameBytes,
    );
    chunks.push(local, data);
    central.push(cat(
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(offset), nameBytes,
    ));
    offset += local.length + data.length;
  }

  const dir = cat(...central);
  const end = cat(
    u32(0x06054b50), u16(0), u16(0),
    u16(entries.length), u16(entries.length),
    u32(dir.length), u32(offset), u16(0),
  );
  /*
   * NICHT als application/zip ausgeben. iOS hängt dann beim Sichern ein
   * „.zip" an den Namen, zeigt die Datei als Archiv und „In GoodNotes
   * öffnen" landet in der Archivvorschau statt in GoodNotes. Als
   * unbestimmter Datenstrom bleibt die Endung .goodnotes stehen, und iOS
   * reicht die Datei anhand der Endung an GoodNotes weiter.
   */
  return new Blob([...chunks, dir, end], { type: 'application/octet-stream' });
}

/* ============================================================
   Kennungen und Uhren
   ============================================================ */

function uuid() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
}

const rand32 = () => Math.floor(Math.random() * 0xffffffff);

/*
 * Eine JPEG-Datenadresse in rohe Bytes. GoodNotes legt Bilder unverändert
 * als Anhang ab — genau so, wie es das Papier-PDF ablegt; in der geprüften
 * Datei stand dort eine gewöhnliche JPEG-Datei mit 1760x1168 Bildpunkten.
 */
function jpegBytes(dataUrl) {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/*
 * Farbe eines Strichs: Feld 4 ist {1: rot, 2: grün, 3: blau, 4: Deckkraft},
 * jeder Anteil als Gleitkommazahl von 0 bis 1. Protobuf lässt Nullen weg —
 * deshalb stand in Conwrites schwarzer Datei nur die Deckkraft, und deshalb
 * kam hier bisher jede Schrift schwarz heraus: die drei Farbanteile fehlten
 * einfach, und was fehlt, ist null.
 */
function inkColor(w, hex) {
  const v = parseInt((hex || '#000000').slice(1), 16);
  const r = ((v >> 16) & 255) / 255;
  const g = ((v >> 8) & 255) / 255;
  const b = (v & 255) / 255;
  if (r) w.f32(1, r);
  if (g) w.f32(2, g);
  if (b) w.f32(3, b);
  w.f32(4, 1.0);
}

/* ============================================================
   Formen und Pfeile — GoodNotes' eigene, keine Tinte
   ============================================================ */

/*
 * Abgelesen an Dateien, die Oskar mit GoodNotes' Formen-Werkzeug gemacht
 * hat: ein Rechteck, eine Raute, ein Dreieck, Ellipse und Oval, Pfeile
 * gerade, schräg und rund, mit offener, gefüllter und doppelter Spitze,
 * dick, rot, ohne Spitze, dazu ein rot gefülltes Rechteck.
 *
 * Eine Form ist ein eigener Satz in Feld 21 (Tinte: Feld 7), ein Pfeil
 * einer in Feld 22. Der Kopfsatz davor ist derselbe wie bei der Tinte, nur
 * mit einer anderen Zahl in Feld 16: 35 für Formen, 31 für Pfeile.
 *
 *   Form (21)    20  Ursprung {x, y} und ein Maßstab 1
 *                21  Größe {w, h, ∞}
 *                22  Umriss: 1 = Rechteck {Eckenradius}, 2 = Ellipse,
 *                    3 = Vieleck {Ecken als Anteile des Rahmens}
 *                30  Füllung {Farbe} — leer heißt keine
 *                31  Strich {Breite, {Muster}, {Farbe}}
 *                32  Text in der Form — GoodNotes legt ihn immer an,
 *                    auch leer. Übernommen aus der Vorlage; die
 *                    Beschriftung schreibt PenType als Tinte darüber.
 *   Pfeil (22)   20  „rund": 1 Anfang, 2 Stützpunkte, 3 Ende — gerade
 *                    gezogen ist die Mitte der einzige Stützpunkt
 *                21  Winkelpfeil: 1 Anfang, 3 Ende, 5 Knick. NICHT
 *                    benutzen — GoodNotes führt ihn waagerecht und
 *                    senkrecht, aus jedem schrägen Pfeil wird ein Haken
 *                30  Spitze am Anfang, 31 am Ende: 1 offen, 2 gefüllt
 *                32  Strich wie bei der Form
 *
 * Die Farbe steht wie bei der Tinte als {rot, grün, blau, Deckkraft}.
 * Das Strichmuster (gestrichelt, gepunktet) ist bei der Tinte als zwei
 * Zahlen abgelegt — Strich- und Lückenlänge, drei und vier Strichbreiten
 * bzw. null und zwei. Bei Formen und Pfeilen steht an der entsprechenden
 * Stelle ein leeres Feld; dort kommt dasselbe Paar hinein.
 * UNGEPRÜFT: das Muster an Formen und Pfeilen. Ein gestrichelter Pfeil
 * aus GoodNotes lag nicht vor.
 */
const hexBytes = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));
const FORM_TEXT_1 = hexBytes('124a62763431490000003a000000f2000a471218c5020000cac3e003ecfcff01003001b5041200921a2b0a020a00120b08160067ffffff011a160d001110140070ffffffff012002627634241a088ae34cef4788ecae2001');
const FORM_TEXT_5 = hexBytes('0a301a05250000803ff2010e48656c766574696361204e657565c502f75fd641e003c4ffffffffffffffff01b5040000a0c1121e0a020a0012001a1608ffffffffffffffffff0110ffffffffffffffffff01');

function farbeMitDeckkraft(w, hex, deckkraft = 1) {
  const v = parseInt((hex || '#000000').slice(1), 16);
  const r = ((v >> 16) & 255) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
  if (r) w.f32(1, r);
  if (g) w.f32(2, g);
  if (b) w.f32(3, b);
  w.f32(4, deckkraft);
}

function musterBytes(muster, breiteMm, k) {
  const m = strichMuster(muster, breiteMm);
  if (!m) return new Uint8Array(0);
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setFloat32(0, m[0] * k, true);
  dv.setFloat32(4, m[1] * k, true);
  return b;
}

function strichFeld(w, strich, k) {
  w.f32(1, strich.breite * k);
  w.sub(2, (d) => d.bytes(1, musterBytes(strich.muster, strich.breite, k)));
  w.sub(3, (c) => c.sub(1, (col) => farbeMitDeckkraft(col, strich.farbe, strich.deckkraft ?? 1)));
}

function kopfSatz(id, art, sessionId, nextSeq, tick) {
  return msg((w) => {
    w.bytes(1, id);
    w.sub(2, (c) => { c.uint(1, 1); c.uint(2, tick); });
    w.uint(8, sessionId);
    w.uint(9, nextSeq() % 0xffffff);
    w.uint(14, 5381);
    w.uint(16, art);
  });
}

const punktFeld = (w, p, k) => { if (p.x) w.f32(1, p.x * k); if (p.y) w.f32(2, p.y * k); };

/*
 * Eine Linie aus dem Formen-Werkzeug ist in GoodNotes ein Strich (Art 24)
 * ohne Punkte im gepackten Block. Ihre zwei Enden stehen in Feld 9 —
 * so liegt sie in einer Datei, die GoodNotes selbst geschrieben hat, und
 * genau daran hängt es, dass man sie an den Enden greifen kann.
 */
function linieFeld(w, a, b, breite) {
  w.sub(1, (e) => {
    e.sub(1, (q) => punktFeld(q, a, 1));
    e.sub(1, (q) => punktFeld(q, b, 1));
  });
  w.sub(5, (s2) => s2.uint(2, 1));
  w.f32(15, breite);
}

/** Kopf- und Inhaltssatz einer Form. */
export function formSaetze(f, k, sessionId, nextSeq) {
  const id = uuid();
  const tick = rand32();
  const w2 = f.w * k, h2 = f.h * k;
  return [
    kopfSatz(id, 35, sessionId, nextSeq, tick),
    msg((w) => w.sub(21, (r) => {
      r.bytes(1, id);
      r.uint(2, 35);
      r.sub(3, (c) => { c.uint(1, 1); c.uint(2, tick); });
      r.sub(7, (c) => c.sub(1, (d) => d.uint(2, rand32())));
      r.sub(20, (p) => { p.sub(1, (q) => { q.f32(1, f.x * k); q.f32(2, f.y * k); }); p.f32(3, 1); });
      r.sub(21, (p) => p.sub(2, (q) => { q.f32(1, w2); q.f32(2, h2); q.f32(3, Infinity); }));
      r.sub(22, (g) => {
        if (f.art === 'ellipse') g.sub(2, () => {});
        else if (f.art === 'vieleck') {
          g.sub(3, (v) => v.sub(1, (poly) => {
            for (const e of f.ecken) {
              poly.sub(1, (ecke) => {
                ecke.sub(1, (q) => { if (e.x) q.f32(1, e.x); if (e.y) q.f32(2, e.y); });
                ecke.uint(2, 1);
                ecke.f32(3, 5);
              });
            }
            poly.uint(2, 1);
          }));
        } else g.sub(1, (q) => { if (f.radius > 0) q.f32(1, f.radius * k); });
      });
      r.sub(30, (fu) => fu.sub(1, (c) => {
        if (f.fuellung) c.sub(1, (col) => farbeMitDeckkraft(col, f.fuellung.farbe, f.fuellung.deckkraft));
        else c.bytes(1, new Uint8Array(0));
      }));
      r.sub(31, (s2) => strichFeld(s2, f.strich, k));
      r.sub(32, (t) => {
        t.bytes(1, FORM_TEXT_1);
        t.sub(2, (q) => { q.f32(1, Math.max(10, w2 - 15)); q.f32(2, 32); });
        t.bytes(5, FORM_TEXT_5);
      });
    })),
  ];
}

/** Kopf- und Inhaltssatz eines Pfeils (oder einer Linie ohne Spitzen). */
export function pfeilSaetze(p, k, sessionId, nextSeq) {
  const id = uuid();
  const tick = rand32();
  const pts = p.punkte;
  const a = pts[0], b = pts.at(-1);
  return [
    kopfSatz(id, 31, sessionId, nextSeq, tick),
    msg((w) => w.sub(22, (r) => {
      r.bytes(1, id);
      r.uint(2, 31);
      r.sub(3, (c) => { c.uint(1, 1); c.uint(2, tick); });
      r.sub(7, (c) => c.sub(1, (d) => d.uint(2, rand32())));
      /* Immer die „runde" Art (Feld 20): Anfang, Stützpunkte, Ende. Ein
       * gerader Pfeil hat als einzigen Stützpunkt seine Mitte — so legt
       * GoodNotes einen gerade gezogenen runden Pfeil ab. Feld 21 ist der
       * Winkelpfeil: damit ging jeder schräge Pfeil erst waagerecht und
       * dann um die Ecke. */
      const mitten = pts.length > 2 ? pts.slice(1, -1) : [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }];
      r.sub(20, (g) => {
        g.sub(1, (e) => e.sub(1, (q) => punktFeld(q, a, k)));
        for (const m of mitten) g.sub(2, (q) => punktFeld(q, m, k));
        g.sub(3, (e) => e.sub(1, (q) => punktFeld(q, b, k)));
      });
      if (p.anfang) r.uint(30, p.anfang);
      if (p.ende) r.uint(31, p.ende);
      r.sub(32, (s2) => strichFeld(s2, p.strich, k));
    })),
  ];
}

/* Letzte Ziffer auf höchstens e ziehen, damit +1 ohne Übertrag bleibt. */
const lowLastDigit = (id) => id.slice(0, -1)
  + Math.min(parseInt(id.slice(-1), 16), 14).toString(16).toUpperCase();

/*
 * Die Zahlenpaare {1: n, 2: grosse_zahl} sehen nach einer Vektoruhr aus
 * (Replikat und Prüfsumme). Für ein frisch erzeugtes Dokument genügen
 * beliebige, in sich stimmige Werte.
 */
const clock = (w, field, replica = 1) => w.sub(field, (c) => {
  c.uint(1, replica);
  c.uint(2, rand32());
});

/* ============================================================
   Die Datei bauen
   ============================================================ */

/**
 * @param {object} doc      Dokument (title, text, settings, seed, annotations)
 * @param {object} glyphs   Glyphen des aktiven Handschrift-Sets
 * @param {object} assets   { paperPdf: Uint8Array, thumbnail: Uint8Array }
 * @returns {Promise<Blob>} die .goodnotes-Datei
 */
export async function buildGoodNotes(doc, glyphs, assets) {
  const st = doc.settings;
  const lay = layout(doc.text || '', st, glyphs, doc.seed, doc.images, doc.felder);

  const docId = uuid();
  const attachmentId = uuid();
  /*
   * Die Notiz und ihr Inhalt sind ZWEI Dinge, und die Verbindung zwischen
   * ihnen steht in KEINEM Feld — sie ist eine Rechenregel: die Kennung der
   * Inhaltsdatei ist die der Notiz PLUS EINS. In allen drei untersuchten
   * Dateien ist es so:
   *
   *   Conwrite    …3D0143275C44  ->  notes/…3D0143275C45
   *   Deutschheft …C38F72D46AB4  ->  notes/…C38F72D46AB5
   *   GoodNotes   …47A9AAD50612  ->  notes/…47A9AAD50613
   *
   * Ohne diese Regel findet GoodNotes den Inhalt zur Notiz nicht: die Datei
   * öffnet sich, die Seite erscheint, aber sie bleibt leer.
   *
   * Damit das Pluseins nie in die höheren Stellen übergreift — dort stehen
   * Version und Variante der UUID —, endet die Notizkennung immer auf eine
   * Ziffer kleiner als f.
   */
  const noteIds = lay.pages.map(() => lowLastDigit(uuid()));
  const contentId = (id) => id.slice(0, -1)
    + (parseInt(id.slice(-1), 16) + 1).toString(16).toUpperCase();
  const pageIds = lay.pages.map(() => uuid());
  const styleId = uuid();
  const sessionId = BigInt(Math.floor(Math.random() * 2 ** 52));

  let seq = Date.now();
  const nextSeq = () => seq++;
  let clockMs = Date.now();
  const nextTime = () => (clockMs += 3);

  const k = STROKE_UNITS_PER_MM;                       // alles in GoodNotes-Einheiten
  const pageW = lay.format.w * k;
  const pageH = lay.format.h * k;

  /*
   * -- Bilder --
   *
   * Abgelesen an einer echten Datei (Erdkunde.goodnotes): ein Bild ist ein
   * Anhang wie das Papier — die rohen JPEG-Bytes unter attachments/<UUID> —
   * plus zwei Sätze in der Notizdatei. Der Kopfsatz ist derselbe wie beim
   * Strich, nur mit Typ 3 statt 2 und mit der Anhangkennung in Feld 4. Der
   * Inhaltssatz steht in FELD 1 der Notizdatei, wo der Strich Feld 7
   * benutzt — daran unterscheidet GoodNotes die beiden Arten.
   *
   * Die Maße stehen zweimal drin, in denselben Einheiten wie die Striche:
   * Feld 2 als Ursprung-plus-Größe, Feld 3 als Mitte-plus-Größe. In der
   * Probe stimmte beides exakt überein (334,469 + 422,4/2 = 545,669), also
   * ist es keine zweite Angabe, sondern dieselbe anders geschrieben.
   */
  const bilder = (doc.images || []).filter((im) => im && im.data);
  const bildAnhaenge = bilder.map((im) => ({
    im,
    id: uuid(),
    bytes: jpegBytes(im.data),
  }));
  const bilderAufSeite = (i) => bildAnhaenge.filter((b) => (b.im.page || 0) === i);

  /* -- Striche je Seite aus dem Layout gewinnen -- */
  const strokeWidth = (st.penWidth || 0.45) * STROKE_UNITS_PER_MM;
  const punktLaenge = strokeWidth * PUNKT_ANTEIL;
  const strokesPerPage = lay.pages.map((page) => {
    const out = [];
    for (const line of page.lines) {
      /* Beschriftungen eines Schaubilds dürfen eine eigene Farbe haben. */
      const farbe = line.farbe || st.ink;
      for (const g of line.glyphs) {
        const m = glyphMatrix({
          x: g.x * k, y: g.y * k, size: lay.em * k,
          rot: g.rot, sx: g.sx, sy: g.sy, slant: g.slant,
        });
        for (const st2 of mapStrokes(g.v.strokes, m)) {
          const pts = punktSichtbar(st2, punktLaenge);
          if (pts) out.push({ pts, farbe, breite: strokeWidth });
        }
      }
    }
    /* Freihandlinien aus Schaubildern sind ebenfalls Tinte. */
    for (const s2 of page.striche || []) {
      const pts = punktSichtbar(s2.punkte.map((q) => ({ x: q.x * k, y: q.y * k, p: q.p })), s2.breite * k * PUNKT_ANTEIL);
      if (pts) out.push({ pts, farbe: s2.farbe, breite: s2.breite * k, linie: !!s2.linie });
    }
    return out;
  });

  /* -- notes/<UUID>: Kopfsatz und Strichsatz im Wechsel, eine Datei je Seite -- */
  const noteFile = (strokes, seitenBilder = [], page = {}) => {
    const noteRecords = [];

    /* Bilder zuerst: was früher in der Datei steht, liegt in GoodNotes
     * weiter unten — die Schrift soll darüber liegen, nicht darunter. */
    for (const b of seitenBilder) {
      const bildId = uuid();
      const tick = rand32();
      const x = b.im.x * k;
      const y = b.im.y * k;
      const w2 = b.im.w * k;
      const h2 = b.im.h * k;

      noteRecords.push(msg((w) => {
        w.bytes(1, bildId);
        w.sub(2, (c) => { c.uint(1, 3); c.uint(2, tick); });   // 3 = Bild, 2 = Strich
        w.bytes(4, b.id);
        w.uint(8, sessionId);
        w.uint(9, nextSeq() % 0xffffff);
        w.uint(14, 5381);
        w.uint(16, 24);
      }));

      noteRecords.push(msg((w) => {
        w.sub(1, (r) => {
          r.bytes(1, bildId);
          const rechteck = (feld, px, py) => r.sub(feld, (q) => {
            q.sub(1, (pt) => { pt.f32(1, px); pt.f32(2, py); });
            q.sub(2, (sz) => { sz.f32(1, w2); sz.f32(2, h2); });
          });
          rechteck(2, x, y);                        // Ursprung
          rechteck(3, x + w2 / 2, y + h2 / 2);      // Mitte
          r.bytes(4, b.id);
          r.sub(5, (c) => c.sub(1, (d) => { d.uint(1, 5); d.uint(2, rand32()); }));
          r.uint(6, 1);
          r.sub(15, (c) => { c.uint(1, 3); c.uint(2, tick); });
          r.uint(18, 24);
        });
      }));
    }

    /* Schaubilder: Formen unter die Pfeile, beides unter die Schrift. */
    for (const f of page.formen || []) noteRecords.push(...formSaetze(f, k, sessionId, nextSeq));
    for (const p of page.pfeile || []) noteRecords.push(...pfeilSaetze(p, k, sessionId, nextSeq));

    for (const { pts, farbe, breite, linie } of strokes) {
      const strokeId = uuid();
      /*
       * Kopfsatz und Strichsatz tragen DIESELBE Uhr: im Kopfsatz als Feld 2,
       * im Strichsatz als Feld 15. In Conwrites Datei stimmen die beiden
       * Paare exakt überein — offenbar bindet das den Strich an seinen Kopf.
       */
      const tick = rand32();
      noteRecords.push(msg((w) => {
        w.bytes(1, strokeId);
        w.sub(2, (c) => { c.uint(1, 2); c.uint(2, tick); });
        w.uint(8, sessionId);
        w.uint(9, nextSeq() % 0xffffff);
        w.uint(14, 5381);
        w.uint(16, 24);
      }));
      noteRecords.push(msg((w) => {
        w.sub(7, (r) => {
          r.bytes(1, strokeId);
          r.bytes(2, strokeTypeBlob(linie ? [] : pts, breite));
          r.sub(4, (a) => inkColor(a, farbe));
          r.bytes(6, new Uint8Array(0));
          /* Die 3 fehlte hier. In GoodNotes' eigener Datei steht sie bei
           * jedem Strich — bei einem Bild steht an derselben Stelle eine 5.
           * Es ist die Art des Dings, und ohne sie muss GoodNotes raten. */
          r.sub(7, (c) => c.sub(1, (d) => { if (!linie) d.uint(1, 3); d.uint(2, rand32()); }));
          /* Leer, wie in GoodNotes' eigenen Dateien: die Punkte stehen
           * oben im gepackten Block. Hier lagen sie früher — gezeichnet
           * wurden sie, als Tinte behandelt nicht. */
          if (linie) r.sub(9, (g) => linieFeld(g, pts[0], pts.at(-1), breite));
          else r.bytes(9, new Uint8Array(0));
          r.sub(15, (c) => { c.uint(1, 2); c.uint(2, tick); });
          r.bytes(20, new Uint8Array(0));
          r.uint(21, 24);
        });
      }));
    }
    return stream(noteRecords);
  };
  const noteFiles = strokesPerPage.map((str, i) => noteFile(str, bilderAufSeite(i), lay.pages[i]));

  /* -- index.events.pb -- */
  const envelope = (w, targetId, type, build) => {
    w.bytes(1, targetId);
    w.sub(type, (p) => {
      build(p);
      p.f64(10, nextTime());
      p.bytes(11, uuid());
    });
  };

  /*
   * Neun Ereignisse, in der Reihenfolge und mit den Feldern, die eine echte
   * Datei zeigt. Eine kürzere Fassung mit nur vier Ereignissen wurde von
   * GoodNotes zwar geöffnet, zeigte aber keine Striche.
   */
  const events = [
    // 30 — Dokument angelegt
    msg((w) => envelope(w, docId, 30, (p) => {
      p.bytes(1, docId);
      p.sub(2, (t) => { t.bytes(1, doc.title || 'Ohne Titel'); clock(t, 2); });
      p.sub(3, (t) => { t.bytes(1, styleId); clock(t, 2); });
      p.sub(6, (t) => { t.bytes(1, 'P'); clock(t, 2); });     // Hochformat
      p.sub(7, (t) => { t.bytes(1, styleId); clock(t, 2); });
      p.bytes(9, 'de_DE');
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.bytes(17, new Uint8Array(0));
      p.bytes(18, new Uint8Array(0));
      p.sub(19, (t) => clock(t, 2));
      p.uint(20, 24);
    })),
    // 6 — Anhang anmelden
    msg((w) => envelope(w, attachmentId, 6, (p) => {
      p.bytes(1, attachmentId);
      p.bytes(2, attachmentId);
      p.uint(5, assets.paperPdf.length);
      p.bytes(6, docId);
      p.sub(12, (c) => { c.uint(1, 1); c.uint(2, 1); });
      p.uint(14, sessionId);
      p.uint(15, nextSeq());
      p.uint(16, 24);
    })),
    /* Jedes Bild wird genauso angemeldet wie das Papier — dieselben drei
     * Ereignisse, nur mit seiner eigenen Kennung und Länge. */
    ...bildAnhaenge.map((b) => msg((w) => envelope(w, b.id, 6, (p) => {
      p.bytes(1, b.id);
      p.bytes(2, b.id);
      p.uint(5, b.bytes.length);
      p.bytes(6, docId);
      p.sub(12, (c) => { c.uint(1, 1); c.uint(2, 1); });
      p.uint(14, sessionId);
      p.uint(15, nextSeq());
      p.uint(16, 24);
    }))),
  ];

  /*
   * Je Seite drei Ereignisse: die Seite, die Notiz darauf und deren Fassung.
   * Alle Seiten teilen sich denselben Anhang — das Papier ist ja dasselbe.
   *
   * UNGEPRÜFT: keine der untersuchten Dateien hat mehr als eine Seite, die
   * Reihenfolge ist also geraten. Angenommen wird, dass GoodNotes die Seiten
   * in der Reihenfolge ihrer Ereignisse anlegt; die Felder 5 und 6 bleiben
   * deshalb wie in der echten Datei bei 1.
   */
  for (let i = 0; i < lay.pages.length; i++) {
    const pageId = pageIds[i];
    const noteId = noteIds[i];
    events.push(
    // 2 — Seite
    msg((w) => envelope(w, pageId, 2, (p) => {
      p.bytes(1, docId);
      p.bytes(2, pageId);
      p.bytes(4, attachmentId);
      p.uint(5, 1);
      p.uint(6, 1);
      p.f64(7, GRID);
      p.sub(8, (s) => { s.f32(1, pageW); s.f32(2, pageH); });
      p.bytes(9, `${uuid()}_a4_1_${uuid()}`);
      p.sub(12, (t) => { t.f64(1, GRID); clock(t, 2); });
      p.sub(13, (t) => { t.uint(1, 1); clock(t, 2); });
      p.uint(15, sessionId);
      p.uint(16, nextSeq());
      p.sub(17, (t) => { t.uint(1, 1); clock(t, 2); });
      p.sub(18, (t) => {                                       // Satzspiegel
        t.sub(1, (r) => {
          r.sub(1, (c) => { c.f32(1, INSET.l); c.f32(2, INSET.t); });
          r.sub(2, (c) => { c.f32(1, pageW - INSET.r); c.f32(2, pageH - INSET.b); });
        });
        t.f32(2, 28.417);
        t.f32(3, 0.917);
        t.uint(5, 1);
      });
      p.sub(19, (t) => clock(t, 2));
      p.uint(21, 24);
    })),
    // 54 — Notiz auf der Seite
    msg((w) => envelope(w, noteId, 54, (p) => {
      p.bytes(1, docId);
      p.bytes(2, noteId);
      p.sub(3, (t) => { t.bytes(1, pageId); clock(t, 2); });
      p.sub(4, (t) => { t.bytes(1, '4cp~9'); clock(t, 2); });
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.uint(15, 24);
      p.sub(17, (t) => {                                       // Farben der Notiz
        t.sub(1, (a) => a.sub(2, (b) => {
          b.sub(1, (c) => { c.f32(1, 0.867); c.f32(2, 0.867); c.f32(3, 0.867); c.f32(4, 1); });
          b.sub(2, (c) => { c.f32(1, 1); c.f32(2, 1); c.f32(3, 1); c.f32(4, 1); });
        }));
        clock(t, 2);
      });
    })),
    // 102 — Fassung der Notiz; SIE trägt die Kennung der Datei in notes/
    msg((w) => envelope(w, contentId(noteId), 102, (p) => {
      p.bytes(1, contentId(noteId));
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.uint(15, 24);
      p.bytes(16, docId);
    })),
    );
  }

  events.push(
    // 10 — Blätteransicht
    msg((w) => envelope(w, docId, 10, (p) => {
      p.bytes(1, docId);
      p.bytes(2, noteIds[0]);
      p.bytes(3, `PagingViewServiceUpdater:${uuid()}`);
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.uint(15, 24);
    })),
    // 105 — Anhang gelesen
    msg((w) => envelope(w, attachmentId, 105, (p) => {
      p.bytes(2, docId);
      p.bytes(3, attachmentId);
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.uint(15, 24);
    })),
    // 103 — Anhang fertig
    msg((w) => envelope(w, attachmentId, 103, (p) => {
      p.bytes(1, attachmentId);
      p.bytes(2, docId);
      p.uint(14, 1);
      p.bytes(16, uuid());
      p.uint(18, sessionId);
      p.uint(19, nextSeq());
      p.uint(20, 24);
    })),
    ...bildAnhaenge.flatMap((b) => [
      msg((w) => envelope(w, b.id, 105, (p) => {
        p.bytes(2, docId);
        p.bytes(3, b.id);
        p.uint(13, sessionId);
        p.uint(14, nextSeq());
        p.uint(15, 24);
      })),
      msg((w) => envelope(w, b.id, 103, (p) => {
        p.bytes(1, b.id);
        p.bytes(2, docId);
        p.uint(14, 1);
        p.bytes(16, uuid());
        p.uint(18, sessionId);
        p.uint(19, nextSeq());
        p.uint(20, 24);
      })),
    ]),
    // 31 — Dokument benannt
    msg((w) => envelope(w, docId, 31, (p) => {
      p.bytes(1, docId);
      p.sub(2, (t) => { t.bytes(1, doc.title || 'Ohne Titel'); clock(t, 2, 2); });
      p.uint(13, sessionId);
      p.uint(14, nextSeq());
      p.uint(15, 24);
    })),
  );

  /* -- Verzeichnisse -- */
  const indexNotes = stream(noteIds.map((id) => msg((w) => {
    w.bytes(1, contentId(id));
    w.bytes(2, `notes/${contentId(id)}`);
  })));
  const indexAttachments = stream([attachmentId, ...bildAnhaenge.map((b) => b.id)].map((id) => msg((w) => {
    w.bytes(1, id);
    w.bytes(2, `attachments/${id}`);
  })));
  const indexSearch = stream([msg((w) => {
    w.bytes(1, attachmentId);
    w.bytes(2, `search/${attachmentId}`);
    w.uint(3, 1);
  })]);
  const searchEntry = stream([msg((w) => { w.uint(2, 1); w.bytes(3, ''); })]);

  return zip([
    ['document.info.pb', new Uint8Array(0)],
    ['schema.pb', msg((w) => w.uint(1, 24))],       // bare Nachricht, nicht längenpräfixiert
    ['index.events.pb', stream(events)],
    ['index.notes.pb', indexNotes],
    ['index.attachments.pb', indexAttachments],
    ['index.search.pb', indexSearch],
    ...noteIds.map((id, i) => [`notes/${contentId(id)}`, noteFiles[i]]),
    [`attachments/${attachmentId}`, assets.paperPdf],
    ...bildAnhaenge.map((b) => [`attachments/${b.id}`, b.bytes]),
    [`search/${attachmentId}`, searchEntry],
    ['thumbnail.jpg', assets.thumbnail],
  ]);
}
