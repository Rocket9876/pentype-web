/* ============================================================
   pdf.js — Vektor-PDF ohne Bibliothek.

   Kernstück ist PDFCanvas: ein Objekt, das genau die Teilmenge der
   Canvas-2D-Schnittstelle nachbildet, die der Renderer benutzt, und
   daraus PDF-Zeichenbefehle schreibt.

   Dadurch malen Bildschirm und PDF durch denselben Code. Der Export
   kann gar nicht anders aussehen als die Vorschau — es gibt keine
   zweite Implementierung, die auseinanderlaufen könnte.
   ============================================================ */

const enc = new TextEncoder();

/** Zahl fürs PDF: zwei Nachkommastellen reichen (0,01 pt ≈ 3,5 µm). */
const n = (v) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
};

/* ---------- Farben ---------- */

function parseColor(css) {
  if (typeof css !== 'string') return [0, 0, 0];
  let s = css.trim();

  if (s[0] === '#') {
    if (s.length === 4) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    const v = parseInt(s.slice(1, 7), 16);
    if (Number.isNaN(v)) return [0, 0, 0];
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }

  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x));
    return [(p[0] || 0) / 255, (p[1] || 0) / 255, (p[2] || 0) / 255];
  }
  return [0, 0, 0];
}

/* ---------- Der Zeichenkontext ---------- */

const CAP = { butt: 0, round: 1, square: 2 };
const JOIN = { miter: 0, round: 1, bevel: 2 };

/**
 * Nimmt Canvas-Aufrufe entgegen und schreibt PDF-Operatoren.
 *
 * Nicht unterstützt wird bewusst nichts, was der Renderer nicht braucht:
 * keine Bilder, kein Text, keine Verläufe. Bögen werden nur als volle
 * Kreise gebraucht (Strichkappen, Punktraster) und als vier Bézierkurven
 * angenähert.
 */
export class PDFCanvas {
  constructor(widthPt, heightPt) {
    this.w = widthPt;
    this.h = heightPt;
    this.ops = [];
    this.gstates = new Map();   // "alpha|blend" -> Name

    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.lineJoin = 'miter';
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';

    this._stack = [];
    this._applied = null;

    // PDF rechnet von unten links, der Renderer von oben links.
    // Diese Matrix dreht das einmal für die ganze Seite um.
    this.ops.push(`1 0 0 -1 0 ${n(heightPt)} cm`);
  }

  /* -- Zustand -- */

  save() {
    this._stack.push({
      fillStyle: this.fillStyle, strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth, lineCap: this.lineCap, lineJoin: this.lineJoin,
      globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation,
      applied: this._applied,
    });
    this.ops.push('q');
  }

  restore() {
    const s = this._stack.pop();
    this.ops.push('Q');
    if (s) {
      Object.assign(this, s);
      this._applied = s.applied;
      delete this.applied;
    }
  }

  /** Transparenz und Multiplizieren laufen im PDF über einen ExtGState. */
  _syncGState() {
    const blend = this.globalCompositeOperation === 'multiply' ? 'Multiply' : 'Normal';
    const key = `${this.globalAlpha}|${blend}`;
    if (this._applied === key) return;
    this._applied = key;

    let name = this.gstates.get(key);
    if (!name) {
      name = `G${this.gstates.size}`;
      this.gstates.set(key, name);
    }
    this.ops.push(`/${name} gs`);
  }

  _syncStyle(stroking) {
    this._syncGState();
    const [r, g, b] = parseColor(stroking ? this.strokeStyle : this.fillStyle);
    this.ops.push(`${n(r)} ${n(g)} ${n(b)} ${stroking ? 'RG' : 'rg'}`);
    if (stroking) {
      this.ops.push(`${n(this.lineWidth)} w ${CAP[this.lineCap] ?? 0} J ${JOIN[this.lineJoin] ?? 0} j`);
    }
  }

  /* -- Pfade -- */

  beginPath() { this._path = []; }
  moveTo(x, y) { this._path.push(`${n(x)} ${n(y)} m`); }
  lineTo(x, y) { this._path.push(`${n(x)} ${n(y)} l`); }
  closePath() { this._path.push('h'); }
  bezierCurveTo(x1, y1, x2, y2, x, y) { this._path.push(`${n(x1)} ${n(y1)} ${n(x2)} ${n(y2)} ${n(x)} ${n(y)} c`); }

  arc(cx, cy, r, _a0, _a1) {
    // Nur volle Kreise werden gebraucht; vier Bézierkurven genügen dafür.
    const k = r * 0.5522847498307936;
    this._path.push(
      `${n(cx + r)} ${n(cy)} m`,
      `${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
      `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
      `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
      `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c`,
      'h',
    );
  }

  fill() {
    if (!this._path || !this._path.length) return;
    this._syncStyle(false);
    this.ops.push(...this._path, 'f');
    this._path = [];
  }

  stroke() {
    if (!this._path || !this._path.length) return;
    this._syncStyle(true);
    this.ops.push(...this._path, 'S');
    this._path = [];
  }

  fillRect(x, y, w, h) {
    this._syncStyle(false);
    this.ops.push(`${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`);
  }

  /* clearRect gibt es im PDF nicht — eine neue Seite ist bereits leer. */
  clearRect() {}

  setLineDash(d) { this.ops.push(d && d.length ? `[${d.map(n).join(' ')}] 0 d` : '[] 0 d'); }

  content() { return this.ops.join('\n'); }
}

/* ---------- Datei zusammensetzen ---------- */

class ByteWriter {
  constructor() { this.parts = []; this.length = 0; }
  push(chunk) {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    this.parts.push(bytes);
    this.length += bytes.length;
    return this;
  }
  toBlob(type = 'application/pdf') { return new Blob(this.parts, { type }); }
}

/** Text für den Info-Block: UTF-16BE mit BOM, damit Umlaute stimmen. */
function pdfString(str) {
  let hex = 'FEFF';
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0');
      hex += (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0');
    } else {
      hex += cp.toString(16).padStart(4, '0');
    }
  }
  return `<${hex.toUpperCase()}>`;
}

function pdfDate(d = new Date()) {
  const p = (v) => String(v).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
         `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` +
         `${sign}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`;
}

/** Inhaltsströme komprimieren, wo der Browser es hergibt. */
async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate');   // liefert zlib, genau was /FlateDecode erwartet
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Baut das PDF aus fertigen Seiten-Zeichenkontexten.
 * @param {PDFCanvas[]} canvases
 */
/**
 * Eine JPEG-Datenadresse in Rohbytes samt Maßen.
 *
 * JPEG kommt unverändert ins PDF: /DCTDecode ist genau dieser Datenstrom,
 * das PDF-Format kann ihn selbst auspacken. Deshalb legt images.js alles
 * als JPEG ab — ein PNG müsste hier erst entpackt und neu gepackt werden.
 */
function jpegDaten(dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  /* Maße aus dem Rahmenkopf lesen (SOF0…SOF15, ohne die vier Marken, die
   * keine Rahmen sind). Der Browser kennt sie zwar auch, aber dafür müsste
   * er das Bild erst wieder dekodieren. */
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marke = bytes[i + 1];
    const laenge = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marke >= 0xc0 && marke <= 0xcf && marke !== 0xc4 && marke !== 0xc8 && marke !== 0xcc) {
      return { bytes, h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + laenge;
  }
  return { bytes, w: 0, h: 0 };
}

export async function buildPDF(canvases, { widthPt, heightPt, title = '', images = [] }) {
  const out = new ByteWriter();
  const offsets = [0];

  const obj = (num, body, stream = null) => {
    offsets[num] = out.length;
    out.push(`${num} 0 obj\n${body}\n`);
    if (stream) {
      out.push('stream\n');
      out.push(stream);
      out.push('\nendstream\n');
    }
    out.push('endobj\n');
  };

  out.push('%PDF-1.5\n');
  // Binär-Kommentar: signalisiert Werkzeugen, dass die Datei Binärdaten enthält.
  out.push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const N = canvases.length;

  /*
   * Objektnummern werden vergeben, nicht ausgerechnet. Vorher standen sie
   * als 4 + i*2 fest — sobald Bilder dazukommen, stimmt jede solche Formel
   * nicht mehr, weil je Seite unterschiedlich viele Objekte anfallen.
   */
  const pageNums = [];
  const contentNums = [];
  const bildNums = new Map();          // Datenadresse -> Objektnummer
  let naechste = 4;
  for (let i = 0; i < N; i++) { pageNums.push(naechste++); contentNums.push(naechste++); }

  /* Ein Bild, das auf mehreren Seiten steht, wird trotzdem nur einmal
   * abgelegt — deshalb die Zuordnung über die Datenadresse. */
  const bilder = (images || []).filter((im) => im && im.data);
  for (const im of bilder) if (!bildNums.has(im.data)) bildNums.set(im.data, naechste++);

  const pageNum = (i) => pageNums[i];
  const contentNum = (i) => contentNums[i];
  const kids = canvases.map((_, i) => `${pageNum(i)} 0 R`).join(' ');

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${N} >>`);
  obj(3, `<< /Producer ${pdfString('PenType')} /Creator ${pdfString('PenType')}` +
         `${title ? ` /Title ${pdfString(title)}` : ''} /CreationDate (${pdfDate()}) >>`);

  for (let i = 0; i < N; i++) {
    const cv = canvases[i];

    const gs = [...cv.gstates.entries()].map(([key, name]) => {
      const [alpha, blend] = key.split('|');
      return `/${name} << /Type /ExtGState /ca ${n(+alpha)} /CA ${n(+alpha)} /BM /${blend} >>`;
    }).join(' ');

    /*
     * Bilder dieser Seite, in Punkten — diese Datei kennt keine Millimeter,
     * umgerechnet wird beim Aufrufer. PDF misst von unten links, das
     * Dokument von oben links, deshalb wird y gespiegelt. Die Matrix
     * „w 0 0 h x y cm" spannt das Einheitsquadrat des Bildes auf sein
     * Rechteck auf.
     */
    const seiteBilder = bilder.filter((im) => (im.page || 0) === i);
    const xobj = seiteBilder.length
      ? ` /XObject << ${[...new Set(seiteBilder.map((im) => im.data))]
          .map((d) => `/Im${bildNums.get(d)} ${bildNums.get(d)} 0 R`).join(' ')} >>`
      : '';

    obj(pageNum(i),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(widthPt)} ${n(heightPt)}] ` +
      `/Resources << /ProcSet [/PDF /ImageC]${gs ? ` /ExtGState << ${gs} >>` : ''}${xobj} >> ` +
      `/Contents ${contentNum(i)} 0 R >>`);

    let vorspann = '';
    for (const im of seiteBilder) {
      const y = heightPt - im.yPt - im.hPt;      // PDF misst von unten
      vorspann += `q ${n(im.wPt)} 0 0 ${n(im.hPt)} ${n(im.xPt)} ${n(y)} cm `
        + `/Im${bildNums.get(im.data)} Do Q\n`;
    }

    const raw = enc.encode(vorspann + cv.content());
    const packed = await deflate(raw);
    if (packed) {
      obj(contentNum(i), `<< /Length ${packed.length} /Filter /FlateDecode >>`, packed);
    } else {
      obj(contentNum(i), `<< /Length ${raw.length} >>`, raw);
    }
  }

  for (const [data, num] of bildNums) {
    const { bytes, w, h } = jpegDaten(data);
    obj(num,
      `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>`,
      bytes);
  }

  const xrefPos = out.length;
  const count = offsets.length;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out.push(xref);
  out.push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  return out.toBlob();
}
