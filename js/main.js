/* ============================================================
   main.js — Ansichten, Zustand und Verdrahtung.
   ============================================================ */

import { db, uid, prefs } from './store.js';
import { GROUPS, DEFAULT_GROUPS, groupedChars, charsFor, isPair } from './charset.js';
import {
  layout, paintPaper, paintPage, paintAnnotations, buildEraser,
  DEFAULT_SETTINGS, INK_COLORS, FORMATS, PAPERS, PEN_TYPES, NEATNESS, paperMetrics,
  HOCHGESTELLT, TIEFGESTELLT, HOCHTIEF_WERKS, emFromXHeight,
  BUILD,
} from './renderer.js';
import { paintStroke, makePen, strokesBounds, mulberry32, hashString } from './strokes.js';
import { notePointer, isPalm } from './pointer.js';
import { GlyphPad, paintGlyphPreview } from './capture.js';
import { setAuffuellen, abgeleiteteEntfernen, istEigen } from './variants.js';
import { setGuete, SCHWELLE } from './guete.js';
import { htmlZuText, TABELLEN_STILE, tabellenStil } from './tabelle.js';
import {
  bildLesen, bildAnlegen, paintImages, bilderLaden, zuschneiden, MIN_MM,
  blattLesen, blattAnlegen, formatFuerBlatt, linienImBlatt, kastenImBlatt, feldMasse,
} from './images.js';
import { exportPDF, exportGoodNotes, composePage, SCREEN_K } from './export.js';
import { excalidrawLesen, zeichnungAnlegen } from './zeichnung.js';
import { pdfSeitenLesen, istPdf, PDF_MAX_SEITEN } from './pdfseiten.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const MARKER_COLORS = ['#ffd84d', '#8ce99a', '#ffa8a8', '#a5d8ff', '#d0bfff'];
const PEN_COLORS = ['#c92a2a', '#1c3f7a', '#16130f', '#2b8a3e', '#e8590c'];

/* Werkzeuggrößen in Millimetern, wie die Stiftgrößen in GoodNotes. */
/*
 * Den Marker gibt es als Werkzeug nicht mehr — die Leiste sollte auf das
 * Nötige zusammenschrumpfen. Der Setzer kann Marker-Striche weiterhin
 * malen, damit ältere Dokumente unverändert aussehen.
 */
const TOOL_MM = { pen: 0.45, marker: 8, eraser: 6 };
const TOOL_RANGE = { pen: [0.1, 2, 0.05], marker: [2, 20, 0.5], eraser: [1, 25, 0.5] };

/* Ein Handschrift-Set merkt sich, womit und wie groß es geschrieben wurde. */
const DEFAULT_SET_PEN = { type: 'ballpoint', width: 0.45, xHeight: 2.5 };

/* Höchste Anzeigeauflösung: 100 % entspricht 96 dpi. */
const MAX_DISPLAY_K = 96 / 25.4;

/* Umrechnung für Dokumente aus der Zeit vor der Millimeter-Umstellung. */
const PX_PER_MM = 96 / 25.4;

const state = {
  sets: [],
  docs: [],
  activeSetId: null,
  doc: null,
  lay: null,
  page: 0,
  pages: [],           // je Seite { wrap, paper, images, text, annot, num, painted }
  pageObserver: null,
  tool: 'none',
  selImage: null,      // Kennung des angefassten Bildes, null = keins
  selFeld: null,       // Kennung des gewählten Antwortfelds, null = keins
  cropMode: false,     // Ecken schneiden zu, statt die Größe zu ändern
  toolColor: PEN_COLORS[0],
  toolSize: TOOL_MM.pen,   // mm
  eraseMode: 'area',   // 'area' = Flächen wegnehmen, 'stroke' = ganze Striche
  zoomMode: true,      // Lupe an: ziehen schiebt, zwei Finger zoomen (seit 06.10. von Anfang an)
  zoom: 1,
  view: 'docs',
  folders: [],
  folder: null,        // gerade geöffneter Ordner, null = alle Dokumente
  auswahl: null,       // Set gewählter Dokument-IDs im Auswahlmodus, sonst null
  papierkorb: [],      // gelöschte Dokumente, 30 Tage wiederherstellbar
  imKorb: false,       // zeigt die Dokumentliste gerade den Papierkorb?
  cap: { chars: [], set: null, char: null, variant: null, pad: null },
};

/* ============================================================
   Hilfsmittel
   ============================================================ */

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function fmtDate(ts) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? 'Heute, ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Kleines Kontextmenü an einem Button. */
function popupMenu(anchor, items) {
  $$('.popup').forEach((p) => p.remove());
  const box = document.createElement('div');
  box.className = 'popup';
  for (const it of items) {
    if (it === '-') { box.appendChild(Object.assign(document.createElement('hr'), {})); continue; }
    const b = document.createElement('button');
    b.textContent = it.label;
    if (it.hint) {
      const small = document.createElement('span');
      small.className = 'popup-hint';
      small.textContent = it.hint;
      b.appendChild(small);
    }
    if (it.danger) b.className = 'danger';
    b.onclick = () => { box.remove(); it.run(); };
    box.appendChild(b);
  }
  document.body.appendChild(box);

  /*
   * Erst unter den Knopf, und wenn dort kein Platz ist, darüber.
   *
   * Vorher ging es immer nach unten. Im kleinen Modus sitzt
   * „Exportieren" am unteren Rand — das Menü landete damit komplett
   * außerhalb des Fensters, und das Antippen tat scheinbar nichts.
   *
   * Zum Schluss wird in beide Richtungen in den sichtbaren Bereich
   * geschoben: ein Menü, das oben oder seitlich heraussteht, ist genauso
   * unbrauchbar wie eines, das unten heraussteht.
   */
  const r = anchor.getBoundingClientRect();
  const hoehe = box.offsetHeight;
  const breite = box.offsetWidth;
  const LUFT = 8;

  const platzUnten = window.innerHeight - r.bottom - LUFT;
  const nachOben = platzUnten < hoehe && r.top - LUFT > hoehe;

  let top = nachOben ? r.top - hoehe - 6 : r.bottom + 6;
  top = Math.max(LUFT, Math.min(top, window.innerHeight - hoehe - LUFT));

  let left = Math.min(r.left, window.innerWidth - breite - 12);
  left = Math.max(LUFT, left);

  box.style.top = `${top}px`;
  box.style.left = `${left}px`;
  const close = (e) => {
    if (!box.contains(e.target)) { box.remove(); document.removeEventListener('pointerdown', close); }
  };
  setTimeout(() => document.addEventListener('pointerdown', close), 0);
}

/* ============================================================
   Sets
   ============================================================ */

function activeSet() {
  return state.sets.find((s) => s.id === state.activeSetId) || state.sets[0] || null;
}

function setGlyphCount(set) {
  return Object.values(set.glyphs).filter((v) => v && v.length).length;
}

async function saveSet(set) {
  set.updatedAt = Date.now();
  await db.put('sets', set);
}

function newSet(name = 'Meine Handschrift') {
  return {
    id: uid(),
    name,
    groups: [...DEFAULT_GROUPS],
    custom: [],
    glyphs: {},
    pen: { ...DEFAULT_SET_PEN },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

const setPen = (set) => ({ ...DEFAULT_SET_PEN, ...(set?.pen || {}) });

/* ============================================================
   Ordner

   Ordner sind bewusst nur eine Liste von Namen in der Datenbank; jedes
   Dokument merkt sich die Kennung seines Ordners. Damit bleibt ein Ordner
   auch dann bestehen, wenn er leer ist, und ein gelöschter Ordner kann
   seine Dokumente einfach freigeben statt sie mitzunehmen.
   ============================================================ */

async function loadFolders() {
  const row = await db.get('meta', 'folders');
  state.folders = row?.value ?? [];
}

async function saveFolders() {
  await db.put('meta', { key: 'folders', value: state.folders });
}

function folderName(id) {
  return state.folders.find((f) => f.id === id)?.name ?? null;
}

async function createFolder() {
  const name = prompt('Name des Ordners:');
  if (!name || !name.trim()) return;
  state.folders.push({ id: uid(), name: name.trim(), createdAt: Date.now() });
  await saveFolders();
  renderDocList();
}

function folderMenu(anchor, folder) {
  popupMenu(anchor, [
    { label: 'Umbenennen…', run: async () => {
      const name = prompt('Neuer Name:', folder.name);
      if (!name || !name.trim()) return;
      folder.name = name.trim();
      await saveFolders();
      renderDocList();
    } },
    { label: 'Löschen', danger: true, run: async () => {
      const inside = state.docs.filter((d) => d.folder === folder.id);
      if (!confirm(inside.length
        ? `„${folder.name}“ löschen? Die ${inside.length} Dokumente darin bleiben erhalten und liegen danach wieder bei „Alle Dokumente“.`
        : `„${folder.name}“ löschen?`)) return;
      for (const d of inside) { d.folder = null; await db.put('docs', d); }
      state.folders = state.folders.filter((f) => f.id !== folder.id);
      if (state.folder === folder.id) state.folder = null;
      await saveFolders();
      renderDocList();
    } },
  ]);
}

function moveDocMenu(anchor, doc) {
  const items = [
    { label: doc.folder ? 'Aus dem Ordner nehmen' : 'Alle Dokumente (hier)', run: async () => {
      doc.folder = null;
      await db.put('docs', doc);
      renderDocList();
    } },
  ];
  for (const f of state.folders) {
    if (f.id === doc.folder) continue;
    items.push({ label: `→ ${f.name}`, run: async () => {
      doc.folder = f.id;
      await db.put('docs', doc);
      renderDocList();
    } });
  }
  if (!state.folders.length) {
    items.push({ label: 'Neuen Ordner anlegen…', run: async () => {
      await createFolder();
      const last = state.folders[state.folders.length - 1];
      if (last) { doc.folder = last.id; await db.put('docs', doc); renderDocList(); }
    } });
  }
  popupMenu(anchor, items);
}

/* ============================================================
   Dokumente
   ============================================================ */

/*
 * Dokumente aus der Zeit vor der Millimeter-Umstellung rechneten in Pixeln
 * bei 96 dpi. Sie werden beim Öffnen einmalig umgerechnet, damit niemand
 * seine Arbeit verliert. Die Funktion ist gefahrlos mehrfach aufrufbar.
 */
/* Vorlagennamen, die es in früheren Fassungen gab. */
const PAPER_ALIASES = {
  lined: 'gn-lined', 'lined-wide': 'gn-lined', 'lined-narrow': 'narrow',
  grid: 'gn-grid', dotted: 'gn-dotted',
};

function migrateSettings(old) {
  if (!old) return { ...DEFAULT_SETTINGS };

  let st;
  if (old.xHeight === undefined) {
    // Vor der Millimeter-Umstellung wurde in Pixeln bei 96 dpi gerechnet.
    const emMm = (old.size ?? 34) / PX_PER_MM;
    st = {
      ...DEFAULT_SETTINGS,
      setId: old.setId ?? null,
      xHeight: +(emMm * 0.40).toFixed(2),
      penWidth: +Math.max(0.1, (old.penWidth ?? 0.032) * emMm).toFixed(2),
      lineSpacing: +(emMm * (old.lineHeight ?? 1.5)).toFixed(1),
      letterSpacing: old.letterSpacing ?? DEFAULT_SETTINGS.letterSpacing,
      wordSpacing: old.wordSpacing ?? DEFAULT_SETTINGS.wordSpacing,
      slant: old.slant ?? 0,
      jitter: old.jitter ?? DEFAULT_SETTINGS.jitter,
      ink: old.ink ?? DEFAULT_SETTINGS.ink,
      alignRuling: old.alignRuling ?? true,
      marginLeft: Math.max(0, Math.round((old.margin ?? 72) / PX_PER_MM)),
      marginRight: Math.max(0, Math.round((old.margin ?? 72) / PX_PER_MM)),
      format: FORMATS[old.format] ? old.format : 'a4',
      paper: old.paper,
    };
  } else {
    st = { ...DEFAULT_SETTINGS, ...old };
    // Aus der Zeit, als es nur einen gemeinsamen Rand gab.
    if (old.margin !== undefined && old.marginLeft === undefined) {
      st.marginLeft = old.margin;
      st.marginRight = old.margin;
    }
  }
  delete st.margin;

  // Auf die ausgemessenen GoodNotes-Vorlagen umstellen. Wer vorher einen
  // geschätzten Abstand hatte, bekommt den echten — das ist die Korrektur,
  // um die es hier geht.
  const alias = PAPER_ALIASES[st.paper];
  if (alias) st.paper = alias;
  if (!PAPERS[st.paper]) st.paper = 'gn-lined';

  const p = paperMetrics(st.paper);
  if (alias || !st.ruling) st.ruling = p.spacing;
  if (alias || st.rulingTop === undefined) st.rulingTop = p.top;

  /* Aus einer älteren Fassung kommt der Wert gar nicht, aus einer Datei
   * womöglich als Text oder als Unsinn. Eine halbe Linie gibt es nicht. */
  st.rulingStep = Math.min(4, Math.max(1, Math.round(+st.rulingStep || 1)));

  return st;
}

function migrateAnnotations(list) {
  return (list || []).map((a) => (a.unit === 'mm' ? a : {
    ...a,
    unit: 'mm',
    size: a.size / PX_PER_MM,
    points: a.points.map((p) => ({ ...p, x: p.x / PX_PER_MM, y: p.y / PX_PER_MM })),
  }));
}

function migrateDoc(doc) {
  doc.settings = migrateSettings(doc.settings);
  doc.annotations = migrateAnnotations(doc.annotations);
  if (!Array.isArray(doc.images)) doc.images = [];
  /* Bilder aus der Zeit vor dem Zuschneiden kennen ihr Original nicht —
   * für sie ist der ganze Ausschnitt das Original. */
  for (const im of doc.images) {
    if (im.zeichnung) continue;             // Schaubild: kein Bild, nichts zuzuschneiden
    if (!im.orig) im.orig = im.data;
    if (!im.crop) im.crop = { x: 0, y: 0, w: 1, h: 1 };
  }
  return doc;
}

/*
 * Wie viele Fassungen je Zeichen die Ableitung anlegen soll. Drei ist die
 * Voreinstellung, weil Oskar selbst „3x einschreiben, dann safe" gesagt
 * hatte; darüber wiederholt sich auf einer Seite kaum noch etwas wörtlich.
 */
const GEN_ZIELE = [
  [2, 'sparsam — verhindert nur die wörtliche Wiederholung'],
  [3, 'Voreinstellung'],
  [5, 'mehr Abwechslung, größere Sicherungsdatei'],
  [8, 'so viel wie sinnvoll — darüber bringt es fast nichts mehr'],
];

const zaehleAbgeleitete = (glyphs) => Object.values(glyphs)
  .reduce((n, vs) => n + (vs || []).filter((v) => !istEigen(v)).length, 0);

/*
 * Die Anleitung. Sechs Schritte, beim ersten Start von selbst, danach über
 * das ? oben rechts.
 *
 * Sie steht bewusst hier und nicht im Markup: so liegen die Schritte an
 * einer Stelle, und die Reihenfolge beim Schreiben — erst Kleinbuchstaben,
 * dann der Rest — steht dort, wo sie jemand ändert, wenn sich die App
 * ändert.
 */
const TUTORIAL = [
  {
    icon: 'logo',
    titel: 'Was PenType macht',
    text: 'Du schreibst dein Alphabet einmal ab. Danach setzt PenType jeden getippten Text in deiner Handschrift.',
    punkte: [
      'Als PDF zum Ausdrucken',
      'Oder als GoodNotes-Datei, in der du weiterschreiben und radieren kannst',
    ],
  },
  {
    icon: 'pen',
    titel: 'Zuerst: deine Handschrift',
    text: 'Reiter „Handschrift". Auf ein leeres Kästchen tippen und das Zeichen auf die Linie schreiben — so, wie du sonst auch schreibst.',
    punkte: [
      'Fang mit den Kleinbuchstaben an — danach kannst du schon losschreiben',
      'Dann Großbuchstaben, Zahlen, Satzzeichen',
      'Zum Schluss die Verbindungen (ch, er, ei …) — die bringen am meisten',
    ],
  },
  {
    icon: 'shuffle',
    titel: 'Jedes Zeichen mehrmals',
    text: 'Schreib jedes Zeichen zwei- bis dreimal. PenType wechselt beim Setzen zufällig zwischen deinen Varianten durch.',
    punkte: [
      'Deshalb sieht kein Wort aus wie das andere',
      'Mit nur einer Variante wirkt der Text schnell gestempelt',
    ],
  },
  {
    icon: 'file',
    titel: 'Text schreiben',
    text: 'Reiter „Dokumente" → Neues Dokument. Tippen, einfügen, oder „Aus Zwischenablage" für Text, den du woanders kopiert hast.',
    punkte: [
      'Rechts siehst du die fertige Seite sofort',
      'Links die Regler: x-Höhe, Laufweite, Neigung, Papier, Ränder',
      '„Als Standard sichern" — dann starten neue Dokumente gleich so',
    ],
  },
  {
    icon: 'export',
    titel: 'Ausgeben',
    text: 'Der Knopf oben rechts über der Seite. Zwei Wege hinaus.',
    punkte: [
      'PDF — zum Drucken oder Verschicken',
      'GoodNotes — echte Striche, die du auf dem iPad weiterbearbeiten kannst',
      'Sag der KI gleich „als GoodNotes“, dann steht der Knopf dafür beim Öffnen schon unten',
    ],
  },
  {
    icon: 'save',
    titel: 'Und das Wichtigste: sichern',
    text: 'Deine Handschrift liegt nur im Speicher dieses Browsers. Kein Konto, kein Server — niemand sonst kommt daran, aber es gibt auch keine Sicherung.',
    punkte: [
      'Website-Daten gelöscht oder Gerät gewechselt = alles noch einmal schreiben',
      'Unter „Handschrift" → ⋯ → „Als Datei sichern"',
      'Dieselbe Datei bringt deine Schrift auch auf ein zweites Gerät',
    ],
  },
];

function zeigeTutorial(start = 0) {
  let i = start;
  const box = $('#tutorial');

  const male = () => {
    const s = TUTORIAL[i];
    $('#tut-icon').innerHTML = `<svg class="ic"><use href="#i-${s.icon}"/></svg>`;
    $('#tut-title').textContent = s.titel;
    $('#tut-text').textContent = s.text;
    const liste = $('#tut-list');
    liste.innerHTML = '';
    for (const p of s.punkte) {
      const li = document.createElement('li');
      li.textContent = p;
      liste.appendChild(li);
    }
    const dots = $('#tut-dots');
    dots.innerHTML = '';
    TUTORIAL.forEach((_, n) => {
      const d = document.createElement('i');
      if (n === i) d.className = 'on';
      dots.appendChild(d);
    });
    $('#tut-back').hidden = i === 0;
    $('#tut-next').textContent = i === TUTORIAL.length - 1 ? 'Los geht\u2019s' : 'Weiter';
  };

  const schliessen = () => {
    box.hidden = true;
    prefs.set('tutorialGesehen', true);
  };

  $('#tut-back').onclick = () => { if (i > 0) { i--; male(); } };
  $('#tut-next').onclick = () => {
    if (i < TUTORIAL.length - 1) { i++; male(); return; }
    schliessen();
    showView('hand');
  };
  $('#tut-close').onclick = schliessen;

  male();
  box.hidden = false;
}

/*
 * Aussehen. Die Farbwerte liegen im Stilbogen, hier steht nur, welcher Satz
 * gilt — als data-theme am Wurzelelement. „Clean" ist seit dem 23.10. der
 * Standard. „Papier" setzt gar kein Attribut (der Stilbogen ist darum
 * herum gebaut); index.html setzt das Attribut schon vor dem ersten Bild,
 * damit nichts aufblitzt.
 *
 * Gewählt wird pro Gerät, nicht pro Dokument: das Aussehen der App hat mit
 * dem Aussehen der Seite nichts zu tun.
 */
const THEMES = [
  ['clean',  'Clean',    'Weiß und Schwarz, eine Akzentfarbe, Haarlinien — der Standard'],
  ['papier', 'Papier',   'Warmes Papier, Tintenblau — der klassische Look'],
  ['glas',   'Glas',     'Getöntes Glas über Farbverlauf, dunkelzuerst'],
];

/*
 * Gespeicherte Wahl → gültiges Design. „Technisch" heißt seit dem 06.10.
 * „Clean", „Apple" gibt es nicht mehr — wer es gewählt hatte, landet bei
 * „Papier" statt bei einem Attribut, zu dem keine Farben gehören.
 */
const THEME_UMZUG = { technisch: 'clean', apple: 'papier' };
function themeId(roh) {
  const id = THEME_UMZUG[roh] || roh;
  return THEMES.some(([t]) => t === id) ? id : 'clean';
}

/*
 * Die Stimmungsfarbe des Verlaufs hinter dem Glas. Jede Ansicht setzt ihre
 * eigene, dann zieht der Hintergrund nach — das ist der Kniff, der die
 * Oberfläche lebendig macht statt bloß bunt.
 *
 * Erlaubt sind nur Grün, Türkis, Blau, Lila. Orange als Fläche war im
 * Dashboard, aus dem dieses Design stammt, ausdrücklich abgelehnt.
 */
const MOODS = {
  docs:   '#6ea8fe',   // Blau — die Ablage, neutral
  editor: '#a78bfa',   // Lila — der Ort, an dem etwas entsteht
  hand:   '#7ee2b8',   // Grün — deine eigene Schrift
};

function moodSetzen(view) {
  const farbe = MOODS[view] || MOODS.docs;
  document.documentElement.style.setProperty('--mood', farbe);
}

function themeAnwenden(roh) {
  const id = themeId(roh);
  if (id !== 'papier') document.documentElement.dataset.theme = id;
  else delete document.documentElement.dataset.theme;
}

/*
 * Das Icon für den Home-Bildschirm. iOS nimmt beim „Zum Home-Bildschirm"
 * das apple-touch-icon, das die Seite in dem Moment hat — es reicht also,
 * den Link umzustellen. Android liest das Manifest, daher je Icon eines.
 * Eine App, die schon auf dem Home-Bildschirm liegt, behält ihr Icon.
 */
/* Die erste ist der Standard: die Feder, passend zu „Clean". */
const APP_ICONS = [
  ['feder',  'Feder',     'icons/feder-180.png',  'icons/feder-192.png',  'manifest-feder.webmanifest',  'feder-dunkel'],
  ['linien', 'Linien',    'icons/linien-180.png', 'icons/linien-192.png', 'manifest-linien.webmanifest', 'linien-dunkel'],
  ['p',      'Klassisch', 'icons/icon-180.png',   'icons/icon-192.png',   'manifest.webmanifest',        null],
];

/*
 * Feder und Linien gibt es auch dunkel: schwarzer Grund, der Stift weiß.
 * Eine Web-App kann iOS kein zweites Icon für den Dunkelmodus mitgeben —
 * es zählt das Bild, das beim Hinzufügen gerade verlinkt ist. Deshalb
 * folgt der Link dem Modus des Geräts: wer im Dunkelmodus hinzufügt,
 * bekommt die dunkle Fassung.
 */
const DUNKEL = window.matchMedia('(prefers-color-scheme: dark)');

function iconBild(id, groesse) {
  const eintrag = APP_ICONS.find(([i]) => i === id) || APP_ICONS[0];
  const dunkel = eintrag[5];
  if (dunkel && DUNKEL.matches) return `icons/${dunkel}-${groesse}.png`;
  return groesse === 180 ? eintrag[2] : eintrag[3];
}

function appIconAnwenden(roh) {
  const eintrag = APP_ICONS.find(([i]) => i === roh) || APP_ICONS[0];
  $('#link-touch-icon').href = iconBild(eintrag[0], 180);
  $('#link-icon').href = iconBild(eintrag[0], 192);
  $('#link-manifest').href = eintrag[4];
}
DUNKEL.addEventListener('change', () => {
  appIconAnwenden(prefs.get('appIcon'));
  if (!$('#gate').hidden) renderIconWahl();
});

function renderIconWahl() {
  const jetzt = (APP_ICONS.find(([i]) => i === prefs.get('appIcon')) || APP_ICONS[0])[0];
  for (const box of $$('[data-icon-wahl]')) {
    box.innerHTML = '';
    for (const [id, label] of APP_ICONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon-option';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(id === jetzt));
      b.dataset.icon = id;
      b.innerHTML = '<img alt="" width="48" height="48"><span></span>';
      b.querySelector('img').src = iconBild(id, 180);
      b.querySelector('span').textContent = label;
      b.onclick = () => {
        prefs.set('appIcon', id);
        appIconAnwenden(id);
        renderIconWahl();
      };
      box.appendChild(b);
    }
  }
}

/* Die Design-Wahl in den Einstellungen: ein Knopf je Design. */
function renderThemeWahl() {
  const jetzt = themeId(prefs.get('theme'));
  const box = $('#theme-wahl');
  box.innerHTML = '';
  for (const [id, label, hint] of THEMES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(id === jetzt));
    b.dataset.theme = id;
    b.title = hint;
    b.textContent = label;
    b.onclick = () => {
      prefs.set('theme', id);
      themeAnwenden(id);
      renderThemeWahl();
    };
    box.appendChild(b);
  }
  $('#theme-hinweis').textContent = (THEMES.find(([id]) => id === jetzt) || THEMES[0])[2];
}

/*
 * Einmal eingestellt, immer so.
 *
 * Ohne das fing jedes neue Dokument wieder bei den Werkswerten an — bei
 * zwanzig Reglern ein Ärgernis, weil man sie jedes Mal von vorn sucht. Wer
 * seine Werte gefunden hat, sichert sie einmal; jedes neue Dokument startet
 * damit. Schon vorhandene Dokumente bleiben unangetastet: sie haben ihre
 * eigenen Einstellungen und sollen sich nicht hinter dem Rücken ändern.
 *
 * Die Handschrift (setId) wird bewusst nicht mitgesichert — welche gemeint
 * ist, entscheidet immer das gerade aktive Set, nicht ein alter Standard.
 */
const STD_KEY = 'settingsDefaults';

function savedDefaults() {
  const v = prefs.get(STD_KEY);
  return v && v.st && typeof v.st === 'object' ? v : null;
}

/* Werte für ein neues Dokument: Werkswerte, dann der Set-Stift, dann der
 * gesicherte Standard — was der Nutzer selbst gesichert hat, schlägt alles
 * außer der Handschrift. */
function baseSettings() {
  const p = setPen(activeSet());
  const std = savedDefaults();
  return {
    ...DEFAULT_SETTINGS,
    penType: p.type, penWidth: p.width, xHeight: p.xHeight,
    ...(std ? std.st : {}),
    setId: state.activeSetId,
  };
}

function newDoc() {
  return {
    id: uid(),
    title: 'Ohne Titel',
    text: '',
    settings: baseSettings(),
    annotations: [],
    images: [],
    folder: state.folder,
    seed: Math.floor(Math.random() * 1e9),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/*
 * Speichern ist entprellt, merkt sich aber das gemeinte Dokument. Sonst
 * schriebe ein noch offener Timer nach einem Dokumentwechsel den falschen
 * Stand — flushDoc() erzwingt das Schreiben vor jedem Wechsel.
 */
let pendingDoc = null;
let saveTimer = null;

async function writeDoc(doc) {
  doc.updatedAt = Date.now();
  await db.put('docs', doc);
  /* Ein Speichern, das nach dem Löschen noch ansteht, holt das Dokument
   * nicht aus dem Papierkorb zurück. */
  if (doc.papierkorb) return;
  const i = state.docs.findIndex((d) => d.id === doc.id);
  if (i >= 0) state.docs[i] = doc; else state.docs.push(doc);
}

function saveDoc() {
  if (!state.doc) return;
  pendingDoc = state.doc;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const doc = pendingDoc;
    pendingDoc = null;
    if (doc) writeDoc(doc);
  }, 350);
}

async function flushDoc() {
  clearTimeout(saveTimer);
  const doc = pendingDoc;
  pendingDoc = null;
  if (doc) await writeDoc(doc);
}

/* ============================================================
   Ansichtswechsel
   ============================================================ */

function showView(name) {
  if (state.view === 'editor' && name !== 'editor') flushDoc();
  /* Das Angebot gilt einem bestimmten Dokument; wer den Editor verlässt,
   * meint es nicht mehr. */
  if (name !== 'editor' && bereit) angebotSchliessen();
  state.view = name;
  if (name !== 'docs') { state.auswahl = null; state.imKorb = false; }
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== name; });
  $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === name)));
  document.body.dataset.view = name;
  leisteSchliessen();
  if (name === 'docs') renderDocList(); else renderNav();
  if (name === 'settings') renderThemeWahl();
  moodSetzen(name);
  if (name === 'hand') renderHandView();
  if (name === 'editor') {
    renderEditorControls();
    // Leeres Dokument: erst tippen. Vorhandener Text: erst das Ergebnis zeigen.
    setPane(state.doc && state.doc.text ? 'paper' : 'text');
    requestAnimationFrame(renderPreview);
  }
  window.scrollTo(0, 0);
}

function setPane(pane) {
  const shell = $('#editor-shell');
  if (!shell) return;
  shell.dataset.pane = pane;
  $$('#pane-switch button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.pane === pane)));
}

/* ============================================================
   Seitenleiste
   ============================================================ */

/*
 * Die Leiste zeigt, wo man ist: Ablage, Papierkorb oder ein Ordner. Sie
 * wird bei jedem Ansichtswechsel und jeder neu gezeichneten Liste neu
 * gefüllt — billig, es sind nur ein paar Knöpfe.
 */
const SCHMAL = window.matchMedia('(max-width: 900px)');
const VIEW_NAMEN = { docs: 'Dokumente', editor: 'Editor', hand: 'Handschrift', settings: 'Einstellungen' };

function renderNav() {
  const inAblage = state.view === 'docs';
  const setze = (el, an) => { if (an) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); };
  setze($('#nav-docs'), inAblage && !state.imKorb && !state.folder);
  setze($('#btn-papierkorb'), inAblage && state.imKorb);
  setze($('#nav-editor'), state.view === 'editor');
  setze($('#active-set-chip'), state.view === 'hand');
  setze($('#nav-settings'), state.view === 'settings');

  $('#nav-docs-zahl').textContent = state.docs.length || '';
  $('#nav-korb-zahl').textContent = state.papierkorb.length || '';

  const zuletzt = navDokument();
  $('#nav-editor-zeile').classList.toggle('ohne-dok', !zuletzt);
  $('#nav-editor-titel').textContent = zuletzt ? (zuletzt.title || 'Ohne Titel') : 'Neues Dokument';

  const box = $('#nav-ordner');
  box.innerHTML = '';
  for (const f of [...state.folders].sort((a, b) => a.name.localeCompare(b.name, 'de'))) {
    const b = document.createElement('button');
    b.className = 'nav-item';
    b.dataset.ordner = f.id;
    b.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span class="nav-name"></span><span class="nav-zahl"></span>';
    b.querySelector('.nav-name').textContent = f.name;
    b.querySelector('.nav-zahl').textContent = state.docs.filter((d) => d.folder === f.id).length || '';
    setze(b, inAblage && !state.imKorb && state.folder === f.id);
    b.onclick = () => {
      state.folder = f.id; state.imKorb = false; state.auswahl = null;
      showView('docs');
    };
    langDruecken(b, (punkt) => folderMenu(punkt, f));
    box.appendChild(b);
  }

  $('#topbar-titel').textContent = inAblage && state.imKorb ? 'Papierkorb'
    : inAblage && state.folder ? (folderName(state.folder) ?? 'Ordner')
      : VIEW_NAMEN[state.view] || 'PenType';
}

/* Eingeklappt bleibt eingeklappt — pro Gerät, wie das Aussehen. */
function leisteEinklappen(zu) {
  document.body.classList.toggle('leiste-zu', zu);
  prefs.set('leisteZu', zu);
}

/* Auf schmalen Geräten legt sich die Leiste über den Inhalt. */
function leisteOeffnen() {
  if (!SCHMAL.matches) { leisteEinklappen(false); return; }
  document.body.classList.add('leiste-auf');
  $('#nav-schleier').hidden = false;
  $('#sidebar-auf').setAttribute('aria-expanded', 'true');
}

function leisteSchliessen() {
  document.body.classList.remove('leiste-auf');
  $('#nav-schleier').hidden = true;
  $('#sidebar-auf').setAttribute('aria-expanded', 'false');
}

/* ============================================================
   Gesten: langes Drücken, Wischen
   ============================================================ */

/* Das Dokument, das in der Seitenleiste unter „Geöffnet" steht. */
function navDokument() {
  return state.doc || [...state.docs].sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
}

/* Das Menü eines Dokuments — am ⋯-Knopf, nach langem Drücken oder in der
 * Seitenleiste. */
function dokumentMenue(anker, doc) {
  popupMenu(anker, [
    { label: 'Umbenennen…', run: async () => {
      const t = prompt('Titel:', doc.title);
      if (!t || !t.trim()) return;
      doc.title = t.trim();
      await db.put('docs', doc);
      if (state.doc && state.doc.id === doc.id) $('#doc-title').value = doc.title;
      if (state.view === 'docs') renderDocList(); else renderNav();
    } },
    { label: 'Verschieben nach…', run: () => moveDocMenu(anker, doc) },
    '-',
    { label: 'In den Papierkorb', danger: true, run: async () => {
      if (state.doc && state.doc.id === doc.id) await flushDoc();
      await inDenPapierkorb([doc.id]);
      if (state.view === 'editor' && !state.doc) showView('docs'); else renderNav();
    } },
  ]);
}

/*
 * Langes Drücken öffnet das Menü, wie man es vom iPad kennt — statt den
 * kleinen ⋯-Knopf treffen zu müssen. Das Menü erscheint dort, wo der
 * Finger liegt, und beim Loslassen darf kein Tipp mehr hinterherkommen,
 * sonst öffnete sich zusätzlich das Dokument.
 */
const LANG_MS = 500;

function langDruecken(el, beiDruck) {
  let uhr = null;
  let start = null;
  let ausgeloest = false;
  const halt = () => { clearTimeout(uhr); uhr = null; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.pointerType === 'pen') return;
    ausgeloest = false;
    start = { x: e.clientX, y: e.clientY };
    halt();
    uhr = setTimeout(() => {
      uhr = null;
      ausgeloest = true;
      const { x, y } = start;
      beiDruck({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });
    }, LANG_MS);
  });
  el.addEventListener('pointermove', (e) => {
    if (uhr && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) halt();
  });
  for (const art of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(art, halt);
  el.addEventListener('click', (e) => {
    if (!ausgeloest) return;
    ausgeloest = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  /* Sonst legt sich das Kontextmenü des Systems darüber. */
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/*
 * Das Dokument in der Seitenleiste nach links wischen: dahinter erscheint
 * „Löschen", wie bei Mail oder Notizen. Ein Tipp darauf legt es in den
 * Papierkorb — zurückholen lässt es sich dort 30 Tage lang.
 */
function wischLoeschenBinden() {
  const zeile = $('#nav-editor-zeile');
  const knopf = $('#nav-editor');
  const BREIT = 96;
  let start = null;
  let dx = 0;
  let gezogen = false;
  let offen = false;
  const setze = (x, weich) => {
    knopf.style.transition = weich ? 'transform .18s ease' : 'none';
    knopf.style.transform = x ? `translateX(${x}px)` : '';
  };
  const schliessen = () => {
    offen = false;
    zeile.classList.remove('offen');
    setze(0, true);
  };
  knopf.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'pen' || !navDokument()) return;
    start = { x: e.clientX, y: e.clientY, basis: offen ? -BREIT : 0 };
    dx = start.basis;
    gezogen = false;
  });
  knopf.addEventListener('pointermove', (e) => {
    if (!start) return;
    const mx = e.clientX - start.x;
    const my = e.clientY - start.y;
    if (!gezogen && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
      gezogen = true;
      zeile.classList.add('offen');
      try { knopf.setPointerCapture(e.pointerId); } catch { /* egal */ }
    }
    if (!gezogen) return;
    dx = Math.min(0, Math.max(-BREIT * 1.3, start.basis + mx));
    setze(dx, false);
  });
  const los = () => {
    if (!start) return;
    start = null;
    if (!gezogen) return;
    offen = dx < -BREIT / 2;
    if (offen) { zeile.classList.add('offen'); setze(-BREIT, true); } else schliessen();
  };
  knopf.addEventListener('pointerup', los);
  knopf.addEventListener('pointercancel', los);
  knopf.addEventListener('click', (e) => {
    if (!gezogen && !offen) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!gezogen) schliessen();
    gezogen = false;
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (offen && !zeile.contains(e.target)) schliessen();
  });
  $('#nav-editor-loeschen').onclick = async () => {
    const doc = navDokument();
    schliessen();
    if (!doc) return;
    if (state.doc && state.doc.id === doc.id) await flushDoc();
    await inDenPapierkorb([doc.id]);
    if (state.view === 'editor' && !state.doc) showView('docs'); else renderNav();
  };
  langDruecken(knopf, (punkt) => { const doc = navDokument(); if (doc && !offen) dokumentMenue(punkt, doc); });
}

/*
 * Seitenleiste per Wischen: vom linken Rand nach rechts holt sie herein,
 * auf ihr nach links schiebt sie weg. Abschaltbar in den Einstellungen.
 *
 * Mit Touch-Ereignissen statt Zeiger-Ereignissen: die kommen auch dann,
 * wenn der Browser gleichzeitig scrollt. Der Pencil zählt nicht — der
 * schreibt.
 */
const WISCH_KEY = 'wischLeiste';
const wischenAn = () => prefs.get(WISCH_KEY) !== false;

function wischLeisteBinden() {
  let start = null;
  const leisteSichtbar = () => getComputedStyle($('#sidebar')).display !== 'none';
  document.addEventListener('touchstart', (e) => {
    start = null;
    if (!wischenAn() || e.touches.length !== 1 || document.body.dataset.mini) return;
    const t = e.touches[0];
    if (t.touchType === 'stylus') return;
    if (!leisteSichtbar()) {
      if (t.clientX <= 24) start = { x: t.clientX, y: t.clientY, art: 'auf' };
    } else if ($('#sidebar').contains(e.target) && !e.target.closest('.wisch-zeile')) {
      start = { x: t.clientX, y: t.clientY, art: 'zu' };
    }
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!start) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) { start = null; return; }
    if (start.art === 'auf' && dx > 60) { start = null; leisteOeffnen(); }
    else if (start.art === 'zu' && dx < -60) {
      start = null;
      if (SCHMAL.matches) leisteSchliessen(); else leisteEinklappen(true);
    }
  }, { passive: true });
  document.addEventListener('touchend', () => { start = null; }, { passive: true });

  const schalter = $('#einst-wischen');
  schalter.checked = wischenAn();
  schalter.onchange = () => prefs.set(WISCH_KEY, schalter.checked);
}

/*
 * Die Regler-Menüs im Editor sind zu, bis man eins aufmacht — und dann
 * bleibt es offen, auch im nächsten Dokument und nach dem Neuladen.
 */
function menuesMerken() {
  const offen = new Set(prefs.get('offeneMenues') || []);
  for (const d of $$('details[data-menue]')) {
    d.open = offen.has(d.dataset.menue);
    d.addEventListener('toggle', () => {
      const jetzt = new Set(prefs.get('offeneMenues') || []);
      if (d.open) jetzt.add(d.dataset.menue); else jetzt.delete(d.dataset.menue);
      prefs.set('offeneMenues', [...jetzt]);
    });
  }
}

/* ============================================================
   Dokumentliste
   ============================================================ */

function renderDocList() {
  const list = $('#doc-list');
  const empty = $('#docs-empty');
  const imKorb = state.imKorb;
  const docs = imKorb
    ? [...state.papierkorb].sort((a, b) => b.papierkorb - a.papierkorb)
    : [...state.docs]
      .filter((d) => (d.folder ?? null) === state.folder)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  const folders = state.folder || imKorb ? [] : [...state.folders].sort((a, b) => a.name.localeCompare(b.name, 'de'));

  /* Im Papierkorb gibt es nichts anzulegen — nur zurückholen oder leeren. */
  $('#paste-doc').hidden = imKorb;
  $('#papierkorb-leeren').hidden = !imKorb || !state.papierkorb.length;
  renderNav();

  // Kopfzeile: Titel oder Pfad in den Ordner
  const crumb = $('#docs-crumb');
  if (imKorb) {
    crumb.hidden = false;
    crumb.innerHTML = '';
    const back = document.createElement('button');
    back.className = 'crumb-back';
    back.textContent = '‹ Alle Dokumente';
    back.onclick = () => { state.imKorb = false; state.auswahl = null; renderDocList(); };
    crumb.appendChild(back);
    $('#docs-title').textContent = 'Papierkorb';
  } else if (state.folder) {
    crumb.hidden = false;
    crumb.innerHTML = '';
    const back = document.createElement('button');
    back.className = 'crumb-back';
    back.textContent = '‹ Alle Dokumente';
    back.onclick = () => { state.folder = null; renderDocList(); };
    crumb.appendChild(back);
    $('#docs-title').textContent = folderName(state.folder) ?? 'Ordner';
  } else {
    crumb.hidden = true;
    $('#docs-title').textContent = 'Dokumente';
  }

  list.innerHTML = '';
  list.classList.toggle('waehlen', !!state.auswahl);
  auswahlLeiste();
  if (imKorb) {
    empty.hidden = true;
    list.hidden = false;
    $('#docs-sub').textContent = docs.length
      ? `${docs.length} ${docs.length === 1 ? 'Dokument' : 'Dokumente'} · nach ${PAPIERKORB_TAGE} Tagen endgültig gelöscht`
      : 'Leer.';
    if (!docs.length) list.innerHTML = '<p class="korb-leer">Der Papierkorb ist leer.</p>';
  }
  const nothing = !imKorb && !docs.length && !folders.length;
  if (!imKorb) {
    empty.hidden = !nothing;
    list.hidden = nothing;
  }
  if (!imKorb) $('#docs-sub').textContent = nothing
    ? 'Deine handschriftlichen Texte.'
    : [
        folders.length ? `${folders.length} ${folders.length === 1 ? 'Ordner' : 'Ordner'}` : null,
        `${docs.length} ${docs.length === 1 ? 'Dokument' : 'Dokumente'}`,
      ].filter(Boolean).join(' · ');

  for (const f of folders) {
    const count = state.docs.filter((d) => d.folder === f.id).length;
    const card = document.createElement('button');
    card.className = 'folder-card';
    card.innerHTML = `
      <span class="folder-icon" aria-hidden="true"><svg class="ic"><use href="#i-folder"/></svg></span>
      <span class="folder-body">
        <span class="folder-name"></span>
        <span class="folder-count">${count} ${count === 1 ? 'Dokument' : 'Dokumente'}</span>
      </span>
      <button class="icon-btn folder-menu" title="Ordner-Menü">⋯</button>`;
    card.querySelector('.folder-name').textContent = f.name;
    card.onclick = () => { state.folder = f.id; renderDocList(); };
    card.querySelector('.folder-menu').onclick = (e) => { e.stopPropagation(); folderMenu(e.currentTarget, f); };
    langDruecken(card, (punkt) => folderMenu(punkt, f));
    list.appendChild(card);
  }

  for (const doc of docs) {
    const card = document.createElement('button');
    card.className = 'doc-card';
    card.innerHTML = `
      <div class="doc-thumb"><canvas></canvas></div>
      <div class="doc-meta">
        <div class="doc-name"></div>
        <div class="doc-date">${imKorb ? korbDatum(doc) : fmtDate(doc.updatedAt)}</div>
      </div>
      <button class="icon-btn doc-del" title="Dokument-Menü">⋯</button>
      <span class="auswahl-haken" aria-hidden="true">✓</span>`;
    card.querySelector('.doc-name').textContent = doc.title || 'Ohne Titel';
    card.dataset.id = doc.id;
    card.classList.toggle('gewaehlt', !!state.auswahl && state.auswahl.has(doc.id));

    card.onclick = () => {
      /* Im Auswahlmodus wählt ein Tipp, statt zu öffnen. */
      if (state.auswahl) {
        if (state.auswahl.has(doc.id)) state.auswahl.delete(doc.id); else state.auswahl.add(doc.id);
        card.classList.toggle('gewaehlt', state.auswahl.has(doc.id));
        auswahlLeiste();
        return;
      }
      if (imKorb) { korbMenue(card, doc); return; }
      openDoc(doc.id);
    };
    card.querySelector('.doc-del').onclick = (e) => {
      e.stopPropagation();
      if (imKorb) { korbMenue(e.currentTarget, doc); return; }
      dokumentMenue(e.currentTarget, doc);
    };
    langDruecken(card, (punkt) => {
      if (state.auswahl) return;
      if (imKorb) korbMenue(punkt, doc); else dokumentMenue(punkt, doc);
    });

    list.appendChild(card);
    requestAnimationFrame(() => paintThumb(card.querySelector('canvas'), doc));
  }
}

/*
 * Mehrere Dokumente auf einmal löschen. Vorher ging das nur einzeln über
 * das ⋯-Menü jeder Karte — bei zwanzig alten Entwürfen zwanzig Mal.
 */
function auswahlLeiste() {
  const an = !!state.auswahl;
  $('#auswahl-leiste').hidden = !an;
  $('#docs-auswahl').textContent = an ? 'Abbrechen' : 'Auswählen';
  if (!an) return;
  const n = state.auswahl.size;
  $('#auswahl-zahl').textContent = `${n} ausgewählt`;
  $('#auswahl-loeschen').disabled = !n;
  $('#auswahl-loeschen').textContent = state.imKorb
    ? (n ? `${n} endgültig löschen` : 'Endgültig löschen')
    : (n ? `${n} löschen` : 'Löschen');
  $('#auswahl-zurueck').hidden = !state.imKorb;
  $('#auswahl-zurueck').disabled = !n;
}

function auswahlModus(an) {
  state.auswahl = an ? new Set() : null;
  renderDocList();
}

async function auswahlLoeschen() {
  const ids = [...(state.auswahl || [])];
  if (!ids.length) return;
  state.auswahl = null;
  /* Aus der Liste: in den Papierkorb, ohne Rückfrage — es lässt sich ja
   * zurückholen. Aus dem Papierkorb: endgültig, mit Rückfrage. */
  if (state.imKorb) await endgueltigLoeschen(ids);
  else await inDenPapierkorb(ids);
}

/* ---------- Papierkorb ---------- */

/*
 * Gelöscht wird nicht sofort, sondern in den Papierkorb: ein Dokument
 * bekommt einen Zeitstempel `papierkorb` und fällt aus der Liste. Nach
 * 30 Tagen ist es beim nächsten Start endgültig weg. Ein versehentlich
 * gelöschtes Referat ist damit kein Drama mehr.
 */
const PAPIERKORB_TAGE = 30;

async function dokumenteLaden() {
  const alle = await db.all('docs');
  const grenze = Date.now() - PAPIERKORB_TAGE * 864e5;
  state.papierkorb = [];
  state.docs = [];
  for (const d of alle) {
    if (!d.papierkorb) { state.docs.push(d); continue; }
    if (d.papierkorb < grenze) await db.del('docs', d.id);
    else state.papierkorb.push(d);
  }
}

function korbDatum(doc) {
  const rest = Math.max(1, Math.ceil((doc.papierkorb + PAPIERKORB_TAGE * 864e5 - Date.now()) / 864e5));
  return `gelöscht ${fmtDate(doc.papierkorb)} · noch ${rest} ${rest === 1 ? 'Tag' : 'Tage'}`;
}

async function inDenPapierkorb(ids) {
  const weg = new Set(ids);
  const jetzt = Date.now();
  for (const d of state.docs.filter((x) => weg.has(x.id))) {
    d.papierkorb = jetzt;
    await db.put('docs', d);
    state.papierkorb.push(d);
  }
  state.docs = state.docs.filter((d) => !weg.has(d.id));
  if (state.doc && weg.has(state.doc.id)) state.doc = null;
  if (weg.has(prefs.get('lastDoc'))) prefs.set('lastDoc', null);
  if (state.view === 'docs') renderDocList();
  toast(ids.length === 1 ? 'In den Papierkorb gelegt.' : `${ids.length} Dokumente in den Papierkorb gelegt.`);
}

async function wiederherstellen(ids) {
  const zurueck = new Set(ids);
  for (const d of state.papierkorb.filter((x) => zurueck.has(x.id))) {
    delete d.papierkorb;
    /* Der Ordner kann inzwischen weg sein — dann liegt es bei „Alle". */
    if (d.folder && !state.folders.some((f) => f.id === d.folder)) d.folder = null;
    await db.put('docs', d);
    state.docs.push(d);
  }
  state.papierkorb = state.papierkorb.filter((d) => !zurueck.has(d.id));
  renderDocList();
  toast(ids.length === 1 ? 'Wiederhergestellt.' : `${ids.length} Dokumente wiederhergestellt.`);
}

async function endgueltigLoeschen(ids) {
  const text = ids.length === 1
    ? `„${(state.papierkorb.find((d) => d.id === ids[0]) || {}).title || 'Ohne Titel'}“ endgültig löschen?`
    : `${ids.length} Dokumente endgültig löschen?`;
  if (!confirm(`${text} Das lässt sich nicht rückgängig machen.`)) { renderDocList(); return; }
  const weg = new Set(ids);
  for (const id of ids) await db.del('docs', id);
  state.papierkorb = state.papierkorb.filter((d) => !weg.has(d.id));
  renderDocList();
  toast(ids.length === 1 ? 'Endgültig gelöscht.' : `${ids.length} Dokumente endgültig gelöscht.`);
}

function korbMenue(anker, doc) {
  popupMenu(anker, [
    { label: 'Wiederherstellen', run: () => wiederherstellen([doc.id]) },
    '-',
    { label: 'Endgültig löschen', danger: true, run: () => endgueltigLoeschen([doc.id]) },
  ]);
}

function paintThumb(canvas, doc) {
  const set = state.sets.find((s) => s.id === doc.settings.setId) || activeSet();
  const glyphs = set ? set.glyphs : {};
  const lay = layout(doc.text || '', mitHandschrift(doc), glyphs, doc.seed, doc.images, doc.felder);

  // Derselbe Weg wie beim PDF-Export — so kann die Vorschau nie
  // anders aussehen als das Ergebnis.
  const composed = composePage(doc, lay, 0, 260 / lay.format.w);

  canvas.width = composed.width;
  canvas.height = composed.height;
  canvas.getContext('2d').drawImage(composed, 0, 0);
  composed.width = composed.height = 0;
}

async function openDoc(id) {
  await flushDoc();
  const doc = state.docs.find((d) => d.id === id) || (await db.get('docs', id));
  if (!doc) return;
  migrateDoc(doc);
  state.doc = doc;
  state.page = 0;
  /* Ein gewähltes Feld gehört zum alten Dokument. */
  if (state.selFeld) feldWaehlen(null);
  prefs.set('lastDoc', id);
  showView('editor');
}

async function createDoc() {
  await flushDoc();
  const doc = newDoc();
  await db.put('docs', doc);
  state.docs.push(doc);
  state.doc = doc;
  state.page = 0;
  prefs.set('lastDoc', doc.id);
  showView('editor');
  setTimeout(() => $('#doc-text').focus(), 60);
}

/* ============================================================
   Editor — Bedienelemente
   ============================================================ */

function fillSelect(el, entries, value) {
  el.innerHTML = '';
  for (const [key, label] of entries) {
    const o = document.createElement('option');
    o.value = key;
    o.textContent = label;
    el.appendChild(o);
  }
  el.value = value;
}

/* Sagt, woran man gerade ist: Werkswerte oder eigener Standard, und seit wann. */
/* Früher stand hier ein Erklärtext unter den Knöpfen; seit dem 07.10.
 * sind die drei Knöpfe selbsterklärend und immer da. */
function renderDefaultsNote() {
  $('#clear-defaults').hidden = false;
}

/*
 * Wie viele Papierlinien eine Textzeile hoch ist.
 *
 * Auf liniertem Papier ist eins richtig. Auf kariertem und gepunktetem
 * stehen die Reihen 5,64 mm auseinander — da schreibt man von Hand über
 * zwei Kästchen, nicht in jedes. Bis vier, darüber steht mehr Luft als
 * Schrift auf der Seite.
 */
const RULING_STEPS = [['1', 'jede Linie'], ['2', 'jede 2. Linie'], ['3', 'jede 3. Linie'], ['4', 'jede 4. Linie']];

function renderEditorControls() {
  const doc = state.doc;
  if (!doc) return;
  const st = doc.settings;
  renderDefaultsNote();

  $('#doc-title').value = doc.title;
  $('#doc-text').value = doc.text;

  // Handschrift-Sets
  const sel = $('#s-set');
  fillSelect(sel, state.sets.map((x) => [x.id, `${x.name} (${setGlyphCount(x)})`]),
    st.setId && state.sets.some((x) => x.id === st.setId) ? st.setId : (activeSet()?.id ?? ''));
  st.setId = sel.value;

  fillSelect($('#s-pentype'), Object.entries(PEN_TYPES).map(([k, v]) => [k, v.label]), st.penType);
  fillSelect($('#s-neatness'),
    [...Object.entries(NEATNESS).map(([k, v]) => [k, v.label]), ['custom', 'Eigene Einstellung']],
    NEATNESS[st.neatness] ? st.neatness : 'custom');
  $('#s-neatness').onchange = (e) => {
    st.neatness = e.target.value;
    if (NEATNESS[st.neatness]) st.jitter = NEATNESS[st.neatness].jitter;
    saveDoc();
    renderEditorControls();
    renderPreview();
  };
  fillSelect($('#s-rulingstep'), RULING_STEPS, String(Math.max(1, Math.round(st.rulingStep || 1))));
  fillSelect($('#s-paper'), Object.entries(PAPERS).map(([k, v]) => [k, v.label]), st.paper);
  fillSelect($('#s-format'), Object.entries(FORMATS).map(([k, v]) => [k, v.label]), st.format);

  const slider = (id, key, out, after) => {
    const el = $(id);
    el.value = st[key];
    if (out) $(out).textContent = fmtVal(key, st[key]);
    el.oninput = () => {
      st[key] = +el.value;
      if (after) after();
      if (out) $(out).textContent = fmtVal(key, st[key]);
      // Solange die Grundlinien an den Linien hängen, zieht der eine Regler den anderen mit.
      if (key === 'ruling' && st.alignRuling) {
        st.lineSpacing = st.ruling * Math.max(1, Math.round(st.rulingStep || 1));
      }
      saveDoc();
      renderPreview();
    };
  };

  slider('#s-xh', 'xHeight', '#v-xh');
  slider('#s-linespacing', 'lineSpacing', '#v-ls2');
  slider('#s-ls', 'letterSpacing', '#v-ls');
  slider('#s-ws', 'wordSpacing', '#v-ws');
  slider('#s-slant', 'slant', '#v-slant');
  // Von Hand am Regler zu drehen heißt: keine der Voreinstellungen mehr.
  // Die Auswahl muss das sofort zeigen, ohne die ganze Leiste neu zu bauen.
  slider('#s-jit', 'jitter', '#v-jit', () => {
    st.neatness = 'custom';
    $('#s-neatness').value = 'custom';
  });
  slider('#s-pen', 'penWidth', '#v-pen');
  slider('#s-sens', 'penSensitivity', '#v-sens');
  slider('#s-ruling', 'ruling', '#v-ruling');
  slider('#s-rulingtop', 'rulingTop', '#v-rulingtop');
  slider('#s-ml', 'marginLeft', '#v-ml');
  slider('#s-mr', 'marginRight', '#v-mr');
  slider('#s-lt', 'linesTop', '#v-lt');
  slider('#s-lb', 'linesBottom', '#v-lb');
  slider('#s-lf', 'firstPageLines', '#v-lf');
  /* Ältere Dokumente kennen den Wert noch nicht. */
  if (!Number.isFinite(st.tabelleEinzug)) st.tabelleEinzug = 6;
  slider('#s-tabrand', 'tabelleEinzug', '#v-tabrand');
  if (!Number.isFinite(st.tabelleZeilenhoehe)) st.tabelleZeilenhoehe = 1;
  slider('#s-tabhoehe', 'tabelleZeilenhoehe', '#v-tabhoehe');


  $('#s-align-ruling').checked = st.alignRuling;
  $('#s-karo').checked = st.karoRechnen !== false;
  $('#s-tabstil').innerHTML = TABELLEN_STILE.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  $('#s-tabstil').value = tabellenStil(st);
  $('#s-tabzeilen').checked = !!st.tabelleZeilenlinien;

  const pick = (id, key, after) => {
    $(id).onchange = (e) => {
      st[key] = e.target.value;
      if (after) after();
      saveDoc();
      renderEditorControls();
      renderPreview();
    };
  };
  /* Die Zahl steht als Text in der Auswahl — hier wieder eine Zahl daraus
   * machen, sonst rechnet das Layout mit „2" statt 2. */
  $('#s-rulingstep').onchange = (e) => {
    st.rulingStep = Math.max(1, Math.round(+e.target.value || 1));
    if (st.alignRuling) st.lineSpacing = st.ruling * st.rulingStep;
    saveDoc();
    renderEditorControls();
    renderPreview();
  };

  pick('#s-set', 'setId');
  pick('#s-pentype', 'penType');
  pick('#s-format', 'format', () => { state.page = 0; });
  pick('#s-paper', 'paper', () => {
    // Beim Wechsel der Vorlage deren gemessene Maße übernehmen.
    const p = paperMetrics(st.paper);
    st.ruling = p.spacing;
    st.rulingTop = p.top;
    if (st.alignRuling) st.lineSpacing = p.spacing * Math.max(1, Math.round(st.rulingStep || 1));
  });

  $('#s-tabzeilen').onchange = (e) => {
    st.tabelleZeilenlinien = e.target.checked;
    saveDoc();
    renderPreview();
  };
  $('#s-tabstil').onchange = (e) => {
    st.tabelleStil = e.target.value;
    st.tabelleOffen = st.tabelleStil === 'offen';   // für ältere Fassungen der App
    saveDoc();
    renderPreview();
  };

  $('#s-karo').onchange = (e) => {
    st.karoRechnen = e.target.checked;
    saveDoc();
    renderPreview();
  };

  $('#s-align-ruling').onchange = (e) => {
    st.alignRuling = e.target.checked;
    if (st.alignRuling) st.lineSpacing = st.ruling * Math.max(1, Math.round(st.rulingStep || 1));
    saveDoc();
    renderEditorControls();
    renderPreview();
  };

  // Was gerade keine Wirkung hat, wird nicht angezeigt.
  const pressure = PEN_TYPES[st.penType]?.pressure;
  $('#ctl-sens').hidden = !pressure;
  $('#ctl-linespacing').hidden = st.alignRuling;
  /* Ohne Ausrichtung gibt es keine Reihen, auf die man einrasten könnte —
   * dann zählt allein der Zeilenabstand darüber. */
  $('#ctl-rulingstep').hidden = !st.alignRuling;
  $('#ctl-rulingtop').hidden = PAPERS[st.paper]?.kind === 'blank';
  /* Kästchen gibt es nur auf kariertem und gepunktetem Papier. */
  $('#ctl-karo').hidden = !['grid', 'dotted'].includes(PAPERS[st.paper]?.kind);

  // Tintenfarben
  const sw = $('#ink-swatches');
  sw.innerHTML = '';
  for (const c of INK_COLORS) {
    const b = document.createElement('button');
    b.className = 'sw';
    b.style.background = c;
    b.setAttribute('aria-pressed', String(c === st.ink));
    b.title = c;
    b.onclick = () => { st.ink = c; saveDoc(); renderEditorControls(); renderPreview(); };
    sw.appendChild(b);
  }
}

function fmtVal(key, v) {
  switch (key) {
    case 'xHeight': case 'penWidth':
      return `${v.toFixed(2)} mm`;
    case 'lineSpacing': case 'ruling': case 'rulingTop':
      return `${v.toFixed(2)} mm`;
    case 'marginLeft': case 'marginRight': case 'tabelleEinzug':
      return `${Math.round(v)} mm`;
    case 'tabelleZeilenhoehe':
      return `${Math.round(v)} ${Math.round(v) === 1 ? 'Linie' : 'Linien'}`;
    case 'linesTop': case 'linesBottom': case 'firstPageLines':
      return v === 0 ? 'keine' : `${Math.round(v)} ${v === 1 ? 'Zeile' : 'Zeilen'}`;
    case 'slant':
      return `${Math.round(v)}°`;
    case 'jitter': case 'penSensitivity':
      return v.toFixed(2);
    /*
     * Hoch und tief: intern in em, angezeigt in Millimetern auf dem
     * Papier — „0,72 em" sagt niemandem etwas, „5,8 mm über der Linie"
     * schon.
     */
    case 'kleinGroesse':
      return `${Math.round(v * 100)} %`;
    case 'hochOben': case 'tiefUnter': case 'kleinLuft': case 'kleinVorLuft': {
      const em = emFromXHeight(state.doc?.settings?.xHeight ?? DEFAULT_SETTINGS.xHeight);
      const mm = v * em;
      if (key === 'kleinLuft') return `${mm.toFixed(1)} mm`;
      /* Davor ist ein Zuschlag auf den normalen Abstand: „+0,8 mm" und
       * „−0,4 mm enger" sagen, was passiert; „0,0 mm" hieße „klebt dran". */
      if (key === 'kleinVorLuft') {
        if (Math.abs(mm) < 0.05) return 'normal';
        return mm > 0 ? `+${mm.toFixed(1)} mm` : `${(-mm).toFixed(1)} mm enger`;
      }
      if (key === 'hochOben') return `${mm.toFixed(1)} mm über der Linie`;
      return mm >= 0 ? `${mm.toFixed(1)} mm unter der Linie` : `${(-mm).toFixed(1)} mm über der Linie`;
    }
    default:
      return v.toFixed(3);
  }
}

/* ============================================================
   Editor — Vorschau
   ============================================================ */

function currentGlyphs() {
  const st = state.doc?.settings;
  const set = state.sets.find((s) => s.id === st?.setId) || activeSet();
  return set ? set.glyphs : {};
}

/*
 * Alle Seiten liegen untereinander und werden gescrollt. Bei SCREEN_K sind
 * das je Seite rund elf Millionen Pixel über drei Ebenen — ein Dokument mit
 * zehn Seiten würde als Ganzes den Speicher sprengen. Deshalb wird nur
 * gemalt, was in der Nähe des Sichtfensters liegt; was weit weg scrollt,
 * gibt seine Zeichenflächen wieder frei (Breite und Höhe auf null).
 */
const NEAR = '900px 0px';            // so weit im Voraus wird gemalt

function pageEntry(index) {
  const wrap = document.createElement('div');
  wrap.className = 'paper-wrap';
  wrap.dataset.page = String(index);
  const mk = (id, base) => {
    const c = document.createElement('canvas');
    c.dataset.layer = id;
    if (base) c.className = 'base';
    wrap.appendChild(c);
    return c;
  };
  /*
   * Auswahl als HTML über der Seite, nicht auf die Leinwand gemalt.
   *
   * Zwei Gründe, und beide kamen aus der Benutzung: gemalt war der Rahmen
   * bei jeder Anzeigegröße unterschiedlich grob — die „blauen Pixel" —, und
   * jedes Verschieben hätte eine Leinwand mit elf Millionen Punkten neu
   * gefüllt. Als HTML ist der Rahmen immer haarscharf, und Ziehen kostet
   * nichts als zwei geänderte Prozentwerte.
   *
   * Das gewählte Bild wandert dabei mit in die Überlagerung; auf der
   * Leinwand wird es ausgelassen. Sonst sähe man es doppelt.
   */
  const sel = document.createElement('div');
  sel.className = 'img-sel';
  sel.hidden = true;
  /* Das Bild liegt in einem eigenen Kasten, der im Zuschnitt beschneidet.
   * Beschnitte man stattdessen den Rahmen selbst, verschwänden die
   * Eckgriffe mit — sie sitzen ja außerhalb. */
  const clip = document.createElement('div');
  clip.className = 'img-sel-clip';
  const selBild = document.createElement('img');
  selBild.className = 'img-sel-bild';
  selBild.draggable = false;
  clip.appendChild(selBild);
  sel.appendChild(clip);
  for (const ecke of ['nw', 'ne', 'sw', 'se']) {
    const g = document.createElement('i');
    g.className = 'img-griff';
    g.dataset.ecke = ecke;
    sel.appendChild(g);
  }
  const entry = {
    wrap,
    sel,
    selBild,
    paper: mk('paper', true),
    /* Bilder liegen zwischen Papier und Schrift: die Schrift geht um sie
     * herum, kann aber bei „dahinter" auch darüberlaufen. */
    images: mk('images'),
    text: mk('text'),
    annot: mk('annot'),
    num: Object.assign(document.createElement('span'), { className: 'paper-num' }),
    painted: false,
  };
  wrap.appendChild(entry.num);
  /* Die Antwortfelder als eigene Ebene über den Leinwänden, aber unter der
   * Bildauswahl — die beiden kommen sich ohnehin nicht in die Quere: Felder
   * gibt es nur mit dem Feld-Werkzeug, Bilder nur im Ansehen. */
  entry.feldEbene = document.createElement('div');
  entry.feldEbene.className = 'feld-ebene';
  entry.feldEbene.hidden = true;
  wrap.appendChild(entry.feldEbene);
  wrap.appendChild(sel);          // zuletzt, damit sie über den Leinwänden liegt
  bindAnnotationInput(entry);
  bindBildGesten(entry);
  bindFeldGesten(entry);
  return entry;
}

function paintOne(i) {
  const e = state.pages[i];
  const lay = state.lay;
  if (!e || !lay || !lay.pages[i]) return;
  const st = state.doc.settings;
  const W = Math.round(lay.format.w * SCREEN_K);
  const H = Math.round(lay.format.h * SCREEN_K);
  for (const c of [e.paper, e.images, e.text, e.annot]) { c.width = W; c.height = H; }
  const mask = buildEraser(state.doc.annotations, i, SCREEN_K);
  paintPaper(e.paper.getContext('2d'), st, lay, SCREEN_K);
  /* Das gewählte Bild liegt nicht auf der Leinwand, sondern als echtes
   * Bildelement in der Überlagerung — siehe legeAuswahl(). */
  paintImages(e.images.getContext('2d'), state.doc.images, i, SCREEN_K, state.selImage);
  paintPage(e.text.getContext('2d'), lay.pages[i], st, lay, SCREEN_K, mask);
  paintAnnotations(e.annot.getContext('2d'), state.doc.annotations, i, lay, SCREEN_K, mask);
  e.painted = true;
}

/*
 * Nur den Text neu setzen, während ein Bild gezogen wird.
 *
 * renderPreview() baut die ganze Vorschau neu auf: es setzt bei jeder
 * Seite alle vier Leinwände neu auf — und eine Leinwand neu zu setzen
 * heißt, elf Millionen Punkte zu verwerfen und Papier, Bilder und
 * Anmerkungen noch einmal zu malen. Bei jedem Zeigerschritt ist das zu
 * viel; genau das hat vorher geruckelt.
 *
 * Hier wird stattdessen nur gerechnet, was sich wirklich ändert: der
 * Umbruch und die Textebene der sichtbaren Seiten. Papier, Bilder und
 * Anmerkungen bleiben stehen, wo sie sind.
 */
function reflowText() {
  const doc = state.doc;
  if (!doc || !state.lay) return;
  const st = doc.settings;
  state.lay = layout(doc.text || '', mitHandschrift(doc), currentGlyphs(), doc.seed, doc.images, doc.felder);
  felderZeigen();

  state.pages.forEach((e, i) => {
    if (!e.painted || !state.lay.pages[i]) return;
    const ctx = e.text.getContext('2d');
    ctx.clearRect(0, 0, e.text.width, e.text.height);
    const mask = buildEraser(doc.annotations, i, SCREEN_K);
    paintPage(ctx, state.lay.pages[i], st, state.lay, SCREEN_K, mask);
  });
}

function releaseOne(i) {
  const e = state.pages[i];
  if (!e || !e.painted) return;
  for (const c of [e.paper, e.images, e.text, e.annot]) { c.width = 0; c.height = 0; }
  e.painted = false;
}

function ensureObserver() {
  if (state.pageObserver) return state.pageObserver;
  state.pageObserver = new IntersectionObserver((entries) => {
    for (const rec of entries) {
      const i = +rec.target.dataset.page;
      if (rec.isIntersecting) paintOne(i);
      else releaseOne(i);
    }
  }, { root: $('#paper-scroll'), rootMargin: NEAR });
  return state.pageObserver;
}

/** Welche Seite steht gerade in der Mitte? Danach richten sich Werkzeuge und Anzeige. */
function currentPageFromScroll() {
  const scroll = $('#paper-scroll');
  const mid = scroll.getBoundingClientRect().top + scroll.clientHeight / 2;
  let best = 0;
  let bestD = Infinity;
  state.pages.forEach((e, i) => {
    const r = e.wrap.getBoundingClientRect();
    const d = Math.abs((r.top + r.bottom) / 2 - mid);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

function updatePageLabel() {
  const n = state.lay ? state.lay.pages.length : 1;
  $('#pg-label').textContent = `${state.page + 1} / ${n}`;
  $('#pg-prev').disabled = state.page === 0;
  $('#pg-next').disabled = state.page >= n - 1;
}

function scrollToPage(i) {
  const e = state.pages[i];
  if (e) e.wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderPreview() {
  const doc = state.doc;
  if (!doc) return;
  const st = doc.settings;

  const lay = layout(doc.text || '', mitHandschrift(doc), currentGlyphs(), doc.seed, doc.images, doc.felder);
  state.lay = lay;
  /* Die Feld-Rahmen hängen an den Seiten-Einträgen — nach dem Aufbau
   * unten neu legen. */
  requestAnimationFrame(felderZeigen);
  state.page = Math.min(state.page, lay.pages.length - 1);

  const fmt = lay.format;
  const host = $('#paper-pages');
  const scroll = $('#paper-scroll');
  const obs = ensureObserver();

  // Anzeigegröße in Pixeln je Millimeter — so groß wie möglich, aber nie
  // über 100 % (96 dpi), sonst wirkt die Seite größer als sie ist.
  const availW = Math.max(60, scroll.clientWidth - 52);
  const availH = Math.max(80, scroll.clientHeight - 52);
  const dispK = Math.min(MAX_DISPLAY_K, availW / fmt.w, availH / fmt.h);
  const wPx = Math.round(fmt.w * dispK);
  const hPx = Math.round(fmt.h * dispK);

  // Seitenzahl angleichen, ohne alles wegzuwerfen — sonst flackert es bei
  // jedem Tastendruck im Textfeld.
  while (state.pages.length > lay.pages.length) {
    const e = state.pages.pop();
    obs.unobserve(e.wrap);
    e.wrap.remove();
  }
  while (state.pages.length < lay.pages.length) {
    const e = pageEntry(state.pages.length);
    state.pages.push(e);
    host.appendChild(e.wrap);
    obs.observe(e.wrap);
  }

  state.pages.forEach((e, i) => {
    e.wrap.style.width = `${wPx}px`;
    e.wrap.style.height = `${hPx}px`;
    e.wrap.classList.toggle('view-only', state.tool === 'none');
    // Neu angelegte Seiteneinträge kennen diese Klassen noch nicht.
    e.wrap.classList.toggle('hat-bild', (doc.images || []).some((b) => (b.page || 0) === i));
    e.wrap.classList.toggle('bild-aktiv', !!state.selImage
      && (doc.images || []).some((b) => b.id === state.selImage && (b.page || 0) === i));
    e.num.textContent = lay.pages.length > 1 ? `${i + 1} / ${lay.pages.length}` : '';
    if (e.painted) paintOne(i);          // sichtbar: gleich neu malen
  });

  updatePageLabel();

  const warn = $('#missing-warn');
  if (lay.missing.length) {
    warn.hidden = false;
    $('#missing-chars').textContent = lay.missing.slice(0, 40).join(' ');
  } else {
    warn.hidden = true;
  }
}

const renderPreviewSoon = debounce(renderPreview, 70);

/* ============================================================
   Editor — Werkzeuge & Anmerkungen
   ============================================================ */

function setTool(tool) {
  state.tool = tool;
  radiererWeg();
  // Mit dem Stift in der Hand gibt es keine Bildauswahl mehr.
  if (tool !== 'none' && state.selImage) bildWaehlen(null);
  $$('.tool[data-tool]').forEach((b) => b.classList.toggle('is-active', b.dataset.tool === tool));
  for (const e of state.pages) e.wrap.classList.toggle('view-only', tool === 'none');

  /* Mit dem Feld-Werkzeug nimmt die Feld-Ebene die Gesten an; sonst bleibt
   * ein gewähltes Feld nur zu sehen, bis man „Fertig" sagt. */
  for (const e of state.pages) e.wrap.classList.toggle('feld-modus', tool === 'feld');
  if (tool !== 'feld' && tool !== 'none' && state.selFeld) feldWaehlen(null);
  felderZeigen();

  const opts = $('#tool-opts');
  opts.hidden = tool === 'none' || tool === 'feld';
  if (tool === 'none') return;
  if (tool === 'feld') {
    if (!(state.doc.felder || []).length) {
      toast('Rechteck über die Lücke ziehen — dort schreibt PenType die Antwort hin.');
    }
    return;
  }

  // Werkzeuggrößen sind Millimeter auf der Seite — dieselbe Zahl wie in GoodNotes.
  const [min, max, step] = TOOL_RANGE[tool];
  const sizeEl = $('#tool-size');
  sizeEl.min = min;
  sizeEl.max = max;
  sizeEl.step = step;
  state.toolSize = TOOL_MM[tool];
  sizeEl.value = state.toolSize;
  $('#tool-size-val').textContent = `${state.toolSize} mm`;

  $('#eraser-modes').hidden = tool !== 'eraser';
  $('#pen-only-wrap').hidden = tool !== 'pen' && tool !== 'eraser';
  if (tool === 'eraser') {
    $$('#eraser-modes [data-erase]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.erase === state.eraseMode);
    });
  }

  const sw = $('#tool-swatches');
  sw.hidden = tool === 'eraser';
  sw.innerHTML = '';
  if (tool === 'eraser') return;

  const palette = tool === 'marker' ? MARKER_COLORS : PEN_COLORS;
  state.toolColor = palette[0];
  for (const c of palette) {
    const b = document.createElement('button');
    b.className = 'sw';
    b.style.background = c;
    b.setAttribute('aria-pressed', String(c === state.toolColor));
    b.onclick = () => {
      state.toolColor = c;
      $$('.sw', sw).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    };
    sw.appendChild(b);
  }
}

/*
 * Bilder anfassen.
 *
 * Die Ereignisse kommen auf der Anmerkungs-Leinwand an, weil die obenauf
 * liegt — deshalb hängt die Bildbedienung dort mit drin und nicht an der
 * Bild-Ebene darunter. Sie greift nur im Ansehen-Werkzeug: wer den Stift
 * in der Hand hat, will schreiben und nicht aus Versehen ein Bild
 * verschieben.
 */
function bildUnter(page, x, y) {
  /* Ein Arbeitsblatt ist Hintergrund, kein Bild zum Verschieben — wer
   * darauf tippt, will ein Feld treffen oder schreiben, nicht das Blatt
   * aus Versehen verrücken. */
  const list = (state.doc.images || []).filter((im) => (im.page || 0) === page && !im.blatt);
  // Von oben nach unten: das zuletzt angelegte liegt vorn.
  for (let i = list.length - 1; i >= 0; i--) {
    const im = list[i];
    if (x >= im.x && x <= im.x + im.w && y >= im.y && y <= im.y + im.h) return { im };
  }
  return null;
}

/**
 * Setzt die Überlagerung auf das gewählte Bild — in Prozent der Seite,
 * damit sie jede Anzeigegröße unbeschadet mitmacht.
 */
function legeAuswahl(entry, im, rechteck = null) {
  const fmt = state.lay.format;
  const r = rechteck || im;
  const s = entry.sel.style;
  s.left = `${(r.x / fmt.w) * 100}%`;
  s.top = `${(r.y / fmt.h) * 100}%`;
  s.width = `${(r.w / fmt.w) * 100}%`;
  s.height = `${(r.h / fmt.h) * 100}%`;
}

/**
 * Wo läge das UNGESCHNITTENE Bild? Aus dem aktuellen Ausschnitt
 * zurückgerechnet: ist nur die halbe Breite übrig, war das Ganze doppelt
 * so breit und beginnt entsprechend weiter links.
 */
function vollerKasten(im) {
  const c = im.crop || { x: 0, y: 0, w: 1, h: 1 };
  const cw = im.w / (c.w || 1);
  const ch = im.h / (c.h || 1);
  return { cx: im.x - c.x * cw, cy: im.y - c.y * ch, cw, ch };
}

/*
 * Im Zuschnitt zeigt die Überlagerung das GANZE Bild, und der Rahmen ist
 * der Ausschnitt, der bleibt. Das Bildelement sitzt dafür verschoben und
 * größer als der Rahmen — es wird von ihm beschnitten.
 *
 * Die Prozente sind bewusst auf den Rahmen bezogen (so rechnet CSS), also
 * muss der volle Kasten ins Verhältnis zum Rahmen gesetzt werden, nicht
 * umgekehrt. Genau das war vorher falsch: bei „kein Ziehen" stand das Bild
 * auf 100%/100% und wurde damit in den kleineren Ausschnitt gequetscht.
 */
function legeZuschnitt(entry, im, rahmen = null) {
  const b = entry.selBild.style;
  const r = rahmen || im;
  const v = vollerKasten(im);
  b.left = `${((v.cx - r.x) / r.w) * 100}%`;
  b.top = `${((v.cy - r.y) / r.h) * 100}%`;
  b.width = `${(v.cw / r.w) * 100}%`;
  b.height = `${(v.ch / r.h) * 100}%`;
}

/** Bündig im Rahmen — außerhalb des Zuschnitts ist das Bild der Rahmen. */
function legeBuendig(entry) {
  const b = entry.selBild.style;
  b.left = '0'; b.top = '0'; b.width = '100%'; b.height = '100%';
}

function bildWaehlen(id) {
  state.selImage = id || null;
  $('#image-bar').hidden = !id;
  const im = id ? (state.doc.images || []).find((b) => b.id === id) : null;
  if (im) {
    $$('#image-bar [data-wrap]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.wrap === im.wrap);
    });
  }
  /* Ein Schaubild hat keine Pixel — Zuschneiden gibt es dafür nicht. */
  const schaubild = !!(im && im.zeichnung);
  $('#image-bar').classList.toggle('ist-zeichnung', schaubild);
  $('#image-bar .image-bar-label').textContent = schaubild ? 'Zeichnung' : 'Bild';
  if (!im || schaubild) state.cropMode = false;
  $('#image-crop').classList.toggle('is-active', !!state.cropMode);
  $('#image-bar').classList.toggle('im-zuschnitt', !!state.cropMode);

  /*
   * Nur die Seite mit dem gewählten Bild nimmt die Geste ganz an sich; auf
   * allen anderen bleibt das Scrollen, wie es war.
   */
  state.pages.forEach((e, i) => {
    const hatBild = (state.doc.images || []).some((b) => (b.page || 0) === i);
    e.wrap.classList.toggle('hat-bild', hatBild);
    e.wrap.classList.toggle('bild-aktiv', !!im && (im.page || 0) === i);

    const meins = !!im && (im.page || 0) === i;
    e.sel.hidden = !meins;
    e.sel.classList.toggle('crop', !!state.cropMode);
    if (meins) {
      /* Das Schaubild bleibt auf der Leinwand (es ist Teil des Satzes);
       * die Überlagerung zeigt nur den Rahmen. */
      e.selBild.hidden = !!im.zeichnung;
      if (!im.zeichnung) e.selBild.src = state.cropMode ? (im.orig || im.data) : im.data;
      legeAuswahl(e, im);
      if (state.cropMode) legeZuschnitt(e, im);
      else legeBuendig(e);
    }
    if (e.painted) paintOne(i);
  });
}

/*
 * Ziehen, Größe und Zuschnitt — alles auf der Überlagerung.
 *
 * Während der Geste wird NICHT neu umbrochen. Das war der Grund für das
 * Ruckeln: ein Umbruch samt Neuzeichnen der Seite bei jedem Zeigerschritt.
 * GoodNotes macht es genauso — das Bild folgt dem Finger, und was
 * drumherum steht, ordnet sich beim Loslassen neu. Bewegt wird dabei nur
 * die Überlagerung, also zwei Prozentwerte.
 */
function bindBildGesten(entry) {
  const sel = entry.sel;
  let g = null;

  /*
   * Der Text zieht live nach, aber höchstens einmal je Bildwiederholung.
   * Das Bild selbst hängt nicht daran — es ist die Überlagerung und folgt
   * dem Finger in jedem Fall flüssig. Hinkt der Umbruch ein Bild hinterher,
   * fällt das kaum auf; ein Umbruch je Zeigerschritt dagegen sehr wohl.
   */
  let angefordert = false;
  const textNachziehen = () => {
    if (angefordert) return;
    angefordert = true;
    requestAnimationFrame(() => { angefordert = false; reflowText(); });
  };

  const mm = (e) => {
    const r = entry.wrap.getBoundingClientRect();
    const fmt = state.lay.format;
    return {
      x: ((e.clientX - r.left) / r.width) * fmt.w,
      y: ((e.clientY - r.top) / r.height) * fmt.h,
    };
  };

  sel.addEventListener('pointerdown', (e) => {
    const im = (state.doc.images || []).find((b) => b.id === state.selImage);
    if (!im || !state.lay) return;
    e.preventDefault();
    e.stopPropagation();
    try { sel.setPointerCapture(e.pointerId); } catch { /* egal */ }

    const p = mm(e);
    const ecke = e.target.dataset ? e.target.dataset.ecke : null;
    g = {
      im,
      ecke,
      art: ecke ? (state.cropMode ? 'zuschnitt' : 'groesse') : 'ort',
      start: p,
      anfang: { x: im.x, y: im.y, w: im.w, h: im.h },
      crop: { ...(im.crop || { x: 0, y: 0, w: 1, h: 1 }) },
    };

    if (g.art === 'zuschnitt') g.voll = vollerKasten(im);
  });

  sel.addEventListener('pointermove', (e) => {
    if (!g) return;
    e.preventDefault();
    const p = mm(e);
    const fmt = state.lay.format;
    const im = g.im;
    const a = g.anfang;

    if (g.art === 'ort') {
      im.x = Math.max(0, Math.min(fmt.w - a.w, a.x + (p.x - g.start.x)));
      im.y = Math.max(0, Math.min(fmt.h - a.h, a.y + (p.y - g.start.y)));
      legeAuswahl(entry, im);
      textNachziehen();
      return;
    }

    if (g.art === 'groesse') {
      /*
       * Nur die Ecken, und immer verhältnisgleich. Seitengriffe, die ein
       * Bild in die Breite ziehen, gibt es bewusst nicht — ein verzerrtes
       * Foto will niemand, und wer es doch versucht, hat sich vertan.
       */
      const rechts = g.ecke[1] === 'e';
      const unten = g.ecke[0] === 's';
      const ax = rechts ? a.x : a.x + a.w;        // festgehaltene Ecke
      const ay = unten ? a.y : a.y + a.h;
      let w = Math.max(MIN_MM, rechts ? p.x - ax : ax - p.x);
      let h = w / (im.ratio || 1);
      // Nicht über den Blattrand hinaus.
      const maxW = rechts ? fmt.w - ax : ax;
      const maxH = unten ? fmt.h - ay : ay;
      w = Math.min(w, maxW, maxH * (im.ratio || 1));
      h = w / (im.ratio || 1);
      im.w = w;
      im.h = h;
      im.x = rechts ? ax : ax - w;
      im.y = unten ? ay : ay - h;
      legeAuswahl(entry, im);
      textNachziehen();
      return;
    }

    /* Zuschnitt: die gezogene Ecke wandert, das Bild bleibt stehen. */
    const v = g.voll;
    const rechts = g.ecke[1] === 'e';
    const unten = g.ecke[0] === 's';
    const l = rechts ? a.x : Math.min(p.x, a.x + a.w - MIN_MM);
    const t = unten ? a.y : Math.min(p.y, a.y + a.h - MIN_MM);
    const r2 = rechts ? Math.max(p.x, a.x + MIN_MM) : a.x + a.w;
    const b2 = unten ? Math.max(p.y, a.y + MIN_MM) : a.y + a.h;

    const rahmen = { x: Math.max(v.cx, l), y: Math.max(v.cy, t), w: 0, h: 0 };
    rahmen.w = Math.min(v.cx + v.cw, r2) - rahmen.x;
    rahmen.h = Math.min(v.cy + v.ch, b2) - rahmen.y;

    im.x = rahmen.x; im.y = rahmen.y; im.w = rahmen.w; im.h = rahmen.h;
    im.crop = {
      x: (rahmen.x - v.cx) / v.cw,
      y: (rahmen.y - v.cy) / v.ch,
      w: rahmen.w / v.cw,
      h: rahmen.h / v.ch,
    };
    legeAuswahl(entry, im);
    /* Das Bild bleibt stehen, der Rahmen wandert — also wird hier mit dem
     * gerade gezogenen Rahmen gerechnet, nicht mit dem gespeicherten. */
    legeZuschnitt(entry, im, rahmen);
  });

  const fertig = async () => {
    if (!g) return;
    const war = g;
    g = null;
    if (war.art === 'zuschnitt') {
      await zuschneiden(war.im);
      await bilderLaden([war.im]);
      entry.selBild.src = war.im.orig || war.im.data;
    }
    saveDoc();
    renderPreview();          // jetzt erst fließt der Text neu
    bildWaehlen(war.im.id);
  };
  sel.addEventListener('pointerup', fertig);
  sel.addEventListener('pointercancel', fertig);
}

/*
 * Ein Schaubild aus Excalidraw einfügen. Es kommt auf die Seite, die
 * gerade in der Mitte steht, so breit wie der Text — von dort zieht man
 * es hin, wo es hingehört.
 */
function zeichnungEinfuegen(z, { oben = false } = {}) {
  if (!state.doc) return;
  if (!state.lay) renderPreview();
  const im = zeichnungAnlegen(z, state.lay, oben ? 0 : state.page);
  (state.doc.images ||= []).push(im);
  saveDoc();
  /* Auf schmalen Bildschirmen zur Vorschau wechseln — sonst sieht man nichts. */
  const zurVorschau = $('#pane-switch button[data-pane="paper"]');
  if (zurVorschau && zurVorschau.offsetParent && $('#editor-shell').dataset.pane !== 'paper') zurVorschau.click();
  renderPreview();
  bildWaehlen(im.id);
  setTool('none');
  const fehlt = (state.lay.missing || []).length;
  toast(fehlt
    ? `Zeichnung eingefügt. In der Beschriftung fehlen ${fehlt} Zeichen in deiner Handschrift.`
    : 'Zeichnung eingefügt — ziehen zum Verschieben, Ecke für die Größe.');
}

async function zeichnungAusZwischenablage() {
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    toast('Zwischenablage nicht lesbar.');
    return;
  }
  try {
    zeichnungEinfuegen(excalidrawLesen(text));
  } catch (err) {
    toast(err.message);
  }
}

/* ============================================================
   Einfügen: Bilder, Arbeitsblätter (auch mehrseitige PDFs) und Text
   aus der Zwischenablage — auch mitten in einem offenen Dokument.
   ============================================================ */

/** Ein Bild auf die Seite, die gerade in der Mitte steht. */
async function bildEinfuegen(file) {
  if (!file || !state.doc || !state.lay) return;
  try {
    const gelesen = await bildLesen(file);
    const im = bildAnlegen(gelesen, state.lay, state.page);
    state.doc.images.push(im);
    await bilderLaden([im]);
    saveDoc();
    renderPreview();
    bildWaehlen(im.id);
    setTool('none');
    toast('Bild eingefügt — ziehen zum Verschieben, Ecke für die Größe.');
  } catch {
    toast('Das Bild ließ sich nicht lesen.');
  }
}

/**
 * Ein Arbeitsblatt ab Seite `ziel` — bei einem PDF jede Seite auf ihre
 * eigene: Seite 1 des PDFs auf `ziel`, Seite 2 auf `ziel + 1` und so fort.
 * Blätter, die dort schon lagen, werden ersetzt.
 */
async function blaetterEinfuegen(file, ziel) {
  if (!file || !state.doc || !state.lay) return;
  let gelesen = [];
  let alle = 1;
  if (istPdf(file)) {
    toast('PDF wird gelesen …');
    try {
      const r = await pdfSeitenLesen(file, (i, n) => { if (n > 1) toast(`PDF wird gelesen … Seite ${i} von ${n}`); });
      gelesen = r.seiten;
      alle = r.alle;
    } catch (err) {
      console.warn('pdf.js', err);   // dann versucht es der Browser selbst (Safari: erste Seite)
    }
  }
  if (!gelesen.length) {
    try {
      gelesen = [await blattLesen(file)];
    } catch (err) {
      toast(err.message === 'pdf'
        ? 'Dieses PDF ließ sich nicht lesen. In GoodNotes die Seite als Bild exportieren (oder einen Screenshot machen) und das hier einfügen.'
        : 'Das Blatt ließ sich nicht lesen.');
      return;
    }
  }
  const st = state.doc.settings;
  /* Passt das Blatt zu einem Format (ein PDF vom Lehrer ist fast immer
   * A4), wird das Dokument darauf umgestellt — sonst säße das Blatt mit
   * Rändern auf einer Seite anderer Form. */
  const passend = formatFuerBlatt(gelesen[0].ratio, FORMATS);
  if (passend && passend !== st.format) st.format = passend;
  st.paper = 'blank';
  const fmt = FORMATS[st.format] || FORMATS.a4;

  const neu = gelesen.map((g, k) => blattAnlegen(g, fmt, ziel + k));
  const belegt = new Set(neu.map((b) => b.page));
  state.doc.images = (state.doc.images || []).filter((im) => !(im.blatt && belegt.has(im.page || 0)));
  /* Vorn in die Liste: gemalt wird in dieser Reihenfolge, und die Blätter
   * müssen unter allem liegen, auch unter Bildern, die schon da waren. */
  state.doc.images.unshift(...neu);
  await bilderLaden(neu);
  saveDoc();
  renderEditorControls();
  renderPreview();
  state.page = ziel;
  const n = neu.length;
  toast(n > 1
    ? `${n} Seiten eingefügt${alle > n ? ` (die ersten ${PDF_MAX_SEITEN} von ${alle})` : ''}. Mit dem Feld-Werkzeug Antwortfelder über die Lücken ziehen.`
    : 'Arbeitsblatt eingefügt. Mit dem Feld-Werkzeug ein Antwortfeld über die Lücke ziehen.');
}

const istBildOderPdf = (f) => !!f && (istPdf(f) || /^image\//.test(f.type || ''));

/** Die erste Bild- oder PDF-Datei eines paste-Ereignisses. */
function dateiAusEreignis(e) {
  const dateien = e.clipboardData ? [...(e.clipboardData.files || [])] : [];
  return dateien.find(istBildOderPdf) || null;
}

/**
 * Was liegt in der Zwischenablage? Zuerst eine Datei (PDF, Bild), dann
 * eine Tabelle (als HTML — die wird zu einer Tabelle, nicht zu Wörtern
 * hintereinander), dann Text. Alles in einem Lesen: Safari fragt bei jedem
 * Lesen einmal nach.
 * @returns {Promise<{datei?: File, text?: string}>}
 */
async function zwischenablageLesen() {
  if (navigator.clipboard && navigator.clipboard.read) {
    let eintraege = null;
    try { eintraege = await navigator.clipboard.read(); } catch { /* dann readText */ }
    if (eintraege) {
      for (const ein of eintraege) {
        const typ = ein.types.find((t) => t === 'application/pdf') || ein.types.find((t) => t.startsWith('image/'));
        if (!typ) continue;
        const blob = await ein.getType(typ);
        return { datei: new File([blob], typ === 'application/pdf' ? 'eingefuegt.pdf' : 'eingefuegt', { type: typ }) };
      }
      for (const ein of eintraege) {
        if (!ein.types.includes('text/html')) continue;
        const t = htmlZuText(await (await ein.getType('text/html')).text());
        if (t) return { text: t };
      }
      for (const ein of eintraege) {
        if (ein.types.includes('text/plain')) return { text: await (await ein.getType('text/plain')).text() };
      }
      return { text: '' };
    }
  }
  return { text: await navigator.clipboard.readText() };
}

/* ============================================================
   Seiten einfügen und entfernen — wie in GoodNotes zwischen zwei
   Seiten eine neue, liniert, kariert oder leer.

   Die neue Seite trägt ihr Papier als Blatt (ein Bild hinter der
   Schrift, `vorlage` gesetzt) — so kommt sie in PDF und GoodNotes
   genau so an wie gezeigt, auch wenn das Dokument sonst blanko ist,
   und Antwortfelder rasten auf ihren Linien ein wie auf einem
   Arbeitsblatt. Alles auf späteren Seiten rückt eine weiter.
   ============================================================ */

const SEITEN_VORLAGEN = {
  'gn-lined': 'Linierte Seite',
  'gn-grid': 'Karierte Seite',
  blank: 'Leere Seite',
};

/** Das Papier als Bild, so scharf wie ein Arbeitsblatt. */
function vorlageBild(papier, fmt) {
  const k = 2400 / Math.max(fmt.w, fmt.h);
  const cv = document.createElement('canvas');
  cv.width = Math.round(fmt.w * k);
  cv.height = Math.round(fmt.h * k);
  paintPaper(cv.getContext('2d'), {}, { format: fmt, paper: paperMetrics(papier) }, k);
  const data = cv.toDataURL('image/jpeg', 0.9);
  cv.width = cv.height = 0;
  return { data, ratio: fmt.w / fmt.h };
}

/** Alles ab Seite `ab` um `um` Seiten verschieben (Bilder, Felder, Stift). */
function seitenVerschieben(ab, um) {
  const d = state.doc;
  for (const liste of [d.images, d.felder, d.annotations]) {
    for (const x of liste || []) if ((x.page || 0) >= ab) x.page = (x.page || 0) + um;
  }
}

/** Eine neue Seite an Stelle `ziel` — die bisherige Seite dort und alle danach rücken weiter. */
async function seiteEinfuegen(ziel, papier) {
  if (!state.doc || !state.lay) return;
  const fmt = FORMATS[state.doc.settings.format] || FORMATS.a4;
  seitenVerschieben(ziel, 1);
  const blatt = blattAnlegen(vorlageBild(papier, fmt), fmt, ziel);
  blatt.vorlage = papier;
  (state.doc.images = state.doc.images || []).unshift(blatt);
  await bilderLaden([blatt]);
  saveDoc();
  renderEditorControls();
  renderPreview();
  state.page = ziel;
  requestAnimationFrame(() => scrollToPage(ziel));
  toast(`${SEITEN_VORLAGEN[papier] || 'Seite'} als Seite ${ziel + 1} eingefügt.`);
}

/** Läuft auf der Seite Text aus dem Textfeld? Dann lässt sie sich nicht entfernen — der Text flösse nur nach. */
function seiteHatText(i) {
  const pg = state.lay && state.lay.pages[i];
  return !!pg && pg.lines.some((l) => !l.feld && !l.zeichnung && l.glyphs && l.glyphs.length);
}

/** Seite `i` mit allem darauf entfernen; die Seiten danach rücken nach. */
function seiteEntfernen(i) {
  if (!state.doc || !state.lay) return;
  const d = state.doc;
  const weg = (x) => (x.page || 0) === i;
  d.images = (d.images || []).filter((x) => !weg(x));
  d.felder = (d.felder || []).filter((x) => !weg(x));
  d.annotations = (d.annotations || []).filter((x) => !weg(x));
  seitenVerschieben(i + 1, -1);
  if (state.selFeld) feldWaehlen(null);
  saveDoc();
  renderEditorControls();
  renderPreview();
  state.page = Math.max(0, Math.min(i, state.lay.pages.length - 1));
  updatePageLabel();
  toast(`Seite ${i + 1} entfernt.`);
}

/** Bild oder PDF ins offene Dokument: fragen, wohin. */
function dateiMenue(datei, anker) {
  if (!state.doc || !state.lay) return;
  const hier = state.page || 0;
  const hinten = state.lay.pages.length;
  const hatBlatt = (state.doc.images || []).some((im) => im.blatt && (im.page || 0) === hier);
  const pdf = istPdf(datei);
  const items = [];
  if (!pdf) items.push({ label: 'Als Bild auf diese Seite', hint: 'verschieben und vergrößern wie jedes Bild', run: () => bildEinfuegen(datei) });
  items.push(
    {
      label: pdf ? (hatBlatt ? 'Als Arbeitsblatt ab dieser Seite (ersetzt)' : 'Als Arbeitsblatt ab dieser Seite')
        : (hatBlatt ? 'Arbeitsblatt auf dieser Seite ersetzen' : 'Als Arbeitsblatt auf diese Seite'),
      hint: pdf ? 'jede PDF-Seite auf eine eigene Seite' : 'hinter die Schrift, seitenfüllend',
      run: () => blaetterEinfuegen(datei, hier),
    },
    {
      label: pdf ? 'Als neue Seiten anhängen' : 'Als Arbeitsblatt auf eine neue Seite',
      hint: 'hinten an das Dokument',
      run: () => blaetterEinfuegen(datei, hinten),
    },
  );
  popupMenu(anker, items);
}

/**
 * Der Einfügen-Knopf im Editor: Text kommt an die Schreibmarke im
 * Textfeld (nicht in ein neues Dokument), ein Bild oder PDF ins Menü.
 */
async function einfuegenImDokument(anker) {
  if (!state.doc) return;
  let inhalt;
  try {
    inhalt = await zwischenablageLesen();
  } catch {
    toast('Zwischenablage nicht lesbar — ins Textfeld tippen und dort einfügen.');
    return;
  }
  if (inhalt.datei) { dateiMenue(inhalt.datei, anker); return; }
  const text = inhalt.text || '';
  if (!text.trim()) { toast('Die Zwischenablage ist leer.'); return; }
  if (/^\s*\{\s*"type"\s*:\s*"excalidraw/.test(text)) {
    try { zeichnungEinfuegen(excalidrawLesen(text)); } catch (err) { toast(err.message); }
    return;
  }
  const f = $('#doc-text');
  const warLeer = !f.value.trim();
  const a = typeof f.selectionStart === 'number' ? f.selectionStart : f.value.length;
  const b = typeof f.selectionEnd === 'number' ? f.selectionEnd : a;
  f.setRangeText(text, a, b, 'end');
  state.doc.text = f.value;
  if (warLeer && (!state.doc.title || state.doc.title === 'Ohne Titel')) {
    state.doc.title = text.trim().split('\n')[0].slice(0, 60) || 'Ohne Titel';
    $('#doc-title').value = state.doc.title;
  }
  saveDoc();
  renderPreviewSoon();
  toast('Eingefügt.');
}

/**
 * Nimmt den obersten eigenen Strich weg, der die Stelle berührt.
 * @returns {boolean} ob etwas entfernt wurde
 */
function strichWeg(page, x, y) {
  const list = state.doc.annotations || [];
  const r = Math.max(1.5, state.toolSize / 2);
  for (let i = list.length - 1; i >= 0; i--) {
    const a = list[i];
    if ((a.page || 0) !== page || a.tool === 'eraser') continue;
    const nah = (a.points || []).some((p) => Math.hypot(p.x - x, p.y - y) <= r + (a.size || 1));
    if (!nah) continue;
    list.splice(i, 1);
    saveDoc();
    paintOne(page);
    return true;
  }
  return false;
}

/*
 * Der Radierer zeigt, wie groß er ist — ein heller Kreis unter dem Zeiger,
 * wie in GoodNotes. Ohne ihn radiert man blind und wundert sich, warum zu
 * viel oder zu wenig verschwindet.
 */
function radiererKreis(entry, e) {
  const k = entry.wrap.getBoundingClientRect();
  const fmt = state.lay.format;
  const d = (state.toolSize / fmt.w) * k.width;
  const el = $('#eraser-dot');
  el.style.width = `${d}px`;
  el.style.height = `${d}px`;
  el.style.left = `${e.clientX}px`;
  el.style.top = `${e.clientY}px`;
  el.hidden = false;
}
const radiererWeg = () => { $('#eraser-dot').hidden = true; };

/*
 * Lupe. Eingeschaltet nimmt die Seitenfläche die Gesten ganz an sich: ein
 * Finger schiebt, zwei Finger zoomen. Ausgeschaltet bleibt alles, wie es
 * war — deshalb ein Schalter und kein Dauerzustand.
 *
 * Vergrößert wird über CSS-`zoom` und nicht über `transform`, weil `zoom`
 * die Abmessungen des Kastens mitwachsen lässt. Mit `transform: scale()`
 * bliebe der Kasten klein, und man käme an den unteren Rand der Seite
 * nicht mehr heran.
 */
const ZOOM_MIN = 1;
const ZOOM_MAX = 4;

function setZoomMode(an) {
  state.zoomMode = an;
  const btn = $('#btn-zoom');
  btn.classList.toggle('is-active', an);
  btn.setAttribute('aria-pressed', String(an));
  $('#paper-scroll').classList.toggle('zoomen', an);
  if (!an) setZoom(1);
}

function setZoom(z) {
  state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  $('#paper-pages').style.zoom = state.zoom === 1 ? '' : String(state.zoom);
}

function bindZoomGesten() {
  const flaeche = $('#paper-scroll');
  const zeiger = new Map();
  let start = null;

  flaeche.addEventListener('pointerdown', (e) => {
    if (!state.zoomMode) return;
    /* Die Lupe ist jetzt von Anfang an an. Wer mit dem Stift schreibt oder
     * radiert, soll dabei nicht die Seite verschieben — schieben gibt es
     * nur beim Ansehen, zoomen mit zwei Fingern immer. */
    if (state.tool !== 'none' && e.pointerType === 'pen') return;
    zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (zeiger.size === 2) {
      const [a, b] = [...zeiger.values()];
      start = { d: Math.hypot(a.x - b.x, a.y - b.y), z: state.zoom };
    } else if (zeiger.size === 1 && state.tool === 'none') {
      start = { schiebe: true, x: e.clientX, y: e.clientY,
        sl: flaeche.scrollLeft, st: flaeche.scrollTop };
    }
  });

  flaeche.addEventListener('pointermove', (e) => {
    if (!state.zoomMode || !zeiger.has(e.pointerId)) return;
    zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (zeiger.size >= 2 && start && !start.schiebe) {
      const [a, b] = [...zeiger.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (start.d > 10) setZoom(start.z * (d / start.d));
    } else if (start && start.schiebe) {
      flaeche.scrollLeft = start.sl - (e.clientX - start.x);
      flaeche.scrollTop = start.st - (e.clientY - start.y);
    }
  });

  const los = (e) => {
    zeiger.delete(e.pointerId);
    if (zeiger.size < 2) start = null;
  };
  flaeche.addEventListener('pointerup', los);
  flaeche.addEventListener('pointercancel', los);
}

/* ============================================================
   Antwortfelder
   ============================================================ */

/*
 * Ein Feld ist ein Kasten auf der Seite, in den eine Antwort gehört:
 *
 *   { id, page, x, y, w, h, text, abstand, erste }    alles in mm
 *
 * Gesetzt wird es in renderer.js (feldSetzen). Hier geht es nur ums
 * Anlegen, Verschieben, Größe ändern und Beschriften.
 */
/* Kleiner ist ein Tippen, kein Ziehen. Nicht höher: die Zeilen einer
 * Tabelle auf einem echten Arbeitsblatt sind nur gut 5 mm hoch, und ein
 * Feld darin darf kleiner sein als die Zeile. */
const FELD_MIN = { w: 6, h: 3 };

/* ---------- Felder mit KI finden ----------
 *
 * Claude bekommt das Blatt der aktuellen Seite als Bild und sagt, wo die
 * Lücken, Schreiblinien, leeren Zellen und Kästen sind (api/ki-felder.js).
 * Dort legt PenType Felder an — und misst die Linien darin selbst nach,
 * genau wie bei einem von Hand gezogenen Feld. Claude muss also nur
 * ungefähr treffen.
 *
 * Nur mit dem KI-Schlüssel, den Oskar unter Einstellungen einträgt; ohne
 * ihn ist der Knopf gar nicht da.
 */
const KI_KANTE = 1568;   // so groß liest Claude ein Bild am besten

/* Welches Claude sucht. Haiku kostet etwa ein Vierzigstel von Opus — ob es
 * die Lücken genauso trifft, zeigt der Vergleich auf echten Blättern. */
const KI_MODELLE = {
  opus: { name: 'Opus', hint: 'am genauesten, ca. 3–8 Cent je Seite' },
  sonnet: { name: 'Sonnet', hint: 'Mitte, etwa halb so teuer' },
  haiku: { name: 'Haiku', hint: 'am günstigsten, ca. 0,1 Cent je Seite' },
};
const kiModell = () => (Object.hasOwn(KI_MODELLE, prefs.get('kiModell')) ? prefs.get('kiModell') : 'opus');

function kiKnopfZeigen() {
  $('#btn-ki-modell').textContent = KI_MODELLE[kiModell()].name;
  const da = !!prefs.get('kiSchluessel');
  $('#ki-felder').hidden = !da;
  $('#ki-stand').textContent = da
    ? 'Eingerichtet — der Knopf steht im Editor neben dem Feld-Werkzeug und durchsucht alle Seiten'
    : 'Claude sucht die Lücken auf einem Arbeitsblatt — nur mit deinem Schlüssel';
  $('#btn-ki-schluessel').textContent = da ? 'Ändern' : 'Schlüssel';
}

/** Das Blatt verkleinert als JPEG, base64 ohne Vorspann. */
function bildFuerKi(data) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('Das Blatt ließ sich nicht lesen.'));
    img.onload = () => {
      const k = Math.min(1, KI_KANTE / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.naturalWidth * k));
      cv.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      resolve(cv.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.src = data;
  });
}

/** Wie viel von a in b liegt (Anteil an der kleineren Fläche). */
function ueberdeckung(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}

/**
 * Die Rechtecke der KI (Anteile am Bild) zu Feldern auf der Seite machen.
 * Wo schon ein Feld liegt, kommt keins dazu — so darf man den Knopf auch
 * zweimal drücken.
 */
function kiFelderAnlegen(liste, blatt, seite) {
  const felder = (state.doc.felder = state.doc.felder || []);
  let neu = 0, beschriftet = 0;
  for (const k of liste || []) {
    const f = {
      id: 'fd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      page: seite,
      x: blatt.x + k.x0 * blatt.w,
      y: blatt.y + k.y0 * blatt.h,
      w: Math.max(FELD_MIN.w, (k.x1 - k.x0) * blatt.w),
      h: Math.max(FELD_MIN.h, (k.y1 - k.y0) * blatt.h),
      text: k.text || '',
    };
    /* Liegt dort schon ein Feld, kommt keins dazu. Ist es noch leer und
     * bringt Claude eine Antwort mit, wird es damit beschriftet — was
     * schon darin steht, bleibt. */
    const da = felder.find((g) => (g.page || 0) === seite && ueberdeckung(f, g) > 0.5);
    if (da) {
      if (k.text && !(da.text || '').trim()) { da.text = k.text; beschriftet++; }
      continue;
    }
    feldLinienMessen(f);
    if (k.art === 'linien' || k.art === 'frei') {
      if (obersteLinieDazu(f, blatt, felder)) feldLinienMessen(f);
    }
    felder.push(f);
    neu++;
    if (f.text) beschriftet++;
  }
  return { neu, beschriftet };
}

/* So viele Seiten fragt PenType gleichzeitig — schneller als eine nach der
 * anderen, ohne Claude mit einem ganzen Stapel auf einmal zu überrennen. */
const KI_GLEICHZEITIG = 3;
/* Ab so vielen Seiten wird vorher gefragt: jede zählt zur Tagesgrenze. */
const KI_NACHFRAGEN_AB = 8;

/** Eine Seite an Claude schicken; liefert die Rechtecke oder wirft mit der Meldung des Servers. */
async function kiSeiteFragen(blatt, schluessel, modell, auftrag = {}) {
  const bild = await bildFuerKi(blatt.data);
  const r = await fetch('/api/ki-felder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pentype-ki': schluessel },
    body: JSON.stringify({ bild, medium: 'image/jpeg', modell, ...auftrag }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.fehler || `Das hat nicht geklappt (${r.status}).`);
  return { felder: d.felder || [], cent: Number(d.cent) || 0 };
}

/** „0,4 Cent" — so genau, wie es bei Haiku nötig ist. */
const centText = (c) => `${c < 1 ? c.toFixed(2) : c < 10 ? c.toFixed(1) : Math.round(c)}`.replace('.', ',') + ' Cent';

/**
 * Alle Arbeitsblätter des Dokuments durchsuchen, nicht nur die offene Seite.
 * Geht eine Seite schief (Tagesgrenze, falscher Schlüssel), hört PenType
 * auf, behält aber, was bis dahin gefunden wurde.
 */
/**
 * Claude setzt den oberen Rand eines Linienblocks gern knapp UNTER die
 * oberste Linie — dann fehlt genau die erste Zeile. Liegt direkt über dem
 * Feld noch eine Linie im selben Abstand wie die darin (oder bei nur einer
 * Linie darin: nah genug), gehört sie dazu, und das Feld wird bis über sie
 * gezogen. Nicht, wenn sie schon in einem anderen Feld liegt — dann ist es
 * die letzte Linie der Aufgabe davor.
 * @returns {boolean} ob das Feld gewachsen ist
 */
function obersteLinieDazu(f, blatt, felder) {
  if (f.kasten) return false;
  const innen = linienImBlatt(blatt, f);
  let abstand = null;
  if (innen.length >= 2) {
    const d = innen.slice(1).map((l, i) => l.y - innen[i].y).sort((a, b) => a - b);
    abstand = d[d.length >> 1];
  }
  const suche = abstand ? Math.min(14, abstand * 1.4) : 12;
  const band = { x: f.x, y: f.y - suche, w: f.w, h: suche + 1 };
  const grenze = innen.length ? innen[0].y - 2 : f.y + 0.5;
  const oben = linienImBlatt(blatt, band).filter((l) => l.y < grenze);
  if (!oben.length) return false;
  const L = oben[oben.length - 1];
  if (abstand && Math.abs(innen[0].y - L.y - abstand) > abstand * 0.35) return false;
  if (L.x1 - L.x0 < f.w * 0.5) return false;
  const seite = f.page || 0;
  if (felder.some((g) => (g.page || 0) === seite && L.y >= g.y && L.y <= g.y + g.h && g.x < f.x + f.w && g.x + g.w > f.x)) return false;
  const neuY = Math.max(blatt.y, L.y - Math.min(abstand || 8, 9) * 0.85);
  if (neuY >= f.y) return false;
  f.h += f.y - neuY;
  f.y = neuY;
  return true;
}

/**
 * @param {{ausfuellen?: boolean, antworten?: {titel:string, antworten:string, zeit:number}}} [was]
 *   ausfuellen: Claude schreibt die Antworten gleich in die Felder.
 *   antworten: fertige Antworten aus der Claude-App — Claude verteilt nur.
 * @returns {Promise<boolean>} ob mindestens eine Seite durchkam
 */
async function kiFelderFinden({ ausfuellen = false, antworten = null } = {}) {
  const schluessel = prefs.get('kiSchluessel');
  if (!schluessel || !state.doc) return false;
  const mitText = ausfuellen || !!antworten;
  const auftrag = antworten ? { antworten: antworten.antworten } : ausfuellen ? { ausfuellen: true } : {};
  const proSeite = new Map();
  for (const im of state.doc.images || []) {
    if (im.blatt && im.data && !im.vorlage && !proSeite.has(im.page || 0)) proSeite.set(im.page || 0, im);
  }
  const blaetter = [...proSeite.entries()].sort((a, b) => a[0] - b[0]);
  if (!blaetter.length) { toast('In diesem Dokument liegt kein Arbeitsblatt. Erst eins einfügen.'); return false; }
  const n = blaetter.length;
  if (n >= KI_NACHFRAGEN_AB && !confirm(`${n} Seiten durchsuchen? Jede zählt einzeln zur Tagesgrenze.`)) return false;
  const knopf = $('#ki-felder');
  if (knopf.classList.contains('laedt')) return false;
  knopf.classList.add('laedt');
  const taetig = antworten ? 'Claude verteilt die Antworten' : ausfuellen ? 'Claude füllt das Blatt aus' : 'Claude sucht die Lücken';
  toast(n === 1 ? `${taetig} …` : `${taetig} auf ${n} Seiten …`);

  const modell = kiModell();
  const start = Date.now();
  let fertig = 0, neu = 0, beschriftet = 0, gefunden = 0, fehler = null, cent = 0;
  const seitenMitNeuen = new Set();
  let naechste = 0;
  try {
    await bilderLaden(blaetter.map(([, b]) => b));   // fürs Nachmessen der Linien
    const arbeiter = async () => {
      while (naechste < n && !fehler) {
        const [seite, blatt] = blaetter[naechste++];
        try {
          const { felder: liste, cent: c } = await kiSeiteFragen(blatt, schluessel, modell, auftrag);
          cent += c;
          gefunden += liste.length;
          const dazu = kiFelderAnlegen(liste, blatt, seite);
          if (dazu.neu || dazu.beschriftet) seitenMitNeuen.add(seite);
          neu += dazu.neu;
          beschriftet += dazu.beschriftet;
          fertig++;
          if (n > 1 && fertig < n && !fehler) toast(`${taetig} … ${fertig} von ${n} Seiten fertig`);
        } catch (e) {
          fehler = fehler || (navigator.onLine === false ? 'Keine Verbindung — die KI braucht Internet.' : e.message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(KI_GLEICHZEITIG, n) }, arbeiter));
  } catch (e) {
    fehler = fehler || `Das hat nicht geklappt: ${e.message}`;
  } finally {
    knopf.classList.remove('laedt');
  }

  /* Ausgefüllt: erst einmal ansehen (Auge) — ein Tipp aufs Feld ändert
   * eine Antwort. Nur gesucht: gleich mit dem Feld-Werkzeug weiter. */
  if (neu || beschriftet) { saveDoc(); reflowText(); setTool(mitText ? 'none' : 'feld'); }
  const wo = n === 1 ? '' : ` auf ${seitenMitNeuen.size} ${seitenMitNeuen.size === 1 ? 'Seite' : 'Seiten'}`;
  let text = mitText
    ? (beschriftet ? `${beschriftet} ${beschriftet === 1 ? 'Stelle' : 'Stellen'}${wo} ausgefüllt — ein Tipp aufs Feld ändert eine Antwort.`
      : neu ? `${neu} ${neu === 1 ? 'Feld' : 'Felder'} angelegt, aber nichts ausgefüllt.`
        : gefunden ? 'Nichts geändert — die Felder hatten schon Antworten.'
          : fertig ? 'Claude hat keine Lücken gefunden.' : '')
    : neu ? `${neu} ${neu === 1 ? 'Feld' : 'Felder'}${wo} angelegt — antippen zum Beschriften.`
      : gefunden ? 'Keine neuen Felder — die Stellen haben schon welche.'
        : fertig ? 'Claude hat keine Lücken gefunden.' : '';
  if (fehler) text = text ? `${text} Nach ${fertig} von ${n} Seiten Schluss: ${fehler}` : fehler;
  /* Wer vergleicht, will wissen, womit, wie schnell und was es gekostet hat. */
  if (fertig) text += ` (${KI_MODELLE[modell].name}, ${Math.round((Date.now() - start) / 1000)} s, ca. ${centText(cent)})`;
  toast(text);
  return fertig > 0;
}

/* ---------- Antworten aus der Claude-App ----------
 * Kommen über den Konnektor (arbeitsblatt_ausfuellen) ins Postfach und
 * warten hier, bis das passende Blatt offen ist. Die neuesten zuerst,
 * höchstens ein paar — ältere sind erledigt oder vergessen. */
const KI_ANTWORTEN_MAX = 5;
const wartendeAntworten = () => {
  const l = prefs.get('kiAntworten');
  return Array.isArray(l) ? l : [];
};
function antwortenMerken(a) {
  prefs.set('kiAntworten', [a, ...wartendeAntworten().filter((x) => x.zeit !== a.zeit)].slice(0, KI_ANTWORTEN_MAX));
}
function antwortenErledigt(a) {
  const rest = wartendeAntworten().filter((x) => x.zeit !== a.zeit);
  if (rest.length) prefs.set('kiAntworten', rest); else prefs.weg('kiAntworten');
}

/** Der KI-Knopf: suchen, ausfüllen — oder mit Antworten aus der Claude-App ausfüllen. */
function kiMenue(anker) {
  const items = [
    { label: 'Lücken finden', hint: 'Felder anlegen — du schreibst selbst hinein', run: () => kiFelderFinden() },
    { label: 'Finden und ausfüllen', hint: 'Claude löst das Blatt, in deiner Schrift', run: () => kiFelderFinden({ ausfuellen: true }) },
  ];
  const warten = wartendeAntworten();
  if (warten.length) {
    items.push('-', ...warten.map((a) => ({
      label: 'Mit Claudes Antworten ausfüllen',
      hint: `${a.titel ? `„${a.titel}“ · ` : ''}aus der Claude-App, ${new Date(a.zeit).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })}`,
      run: async () => { if (await kiFelderFinden({ antworten: a })) antwortenErledigt(a); },
    })));
  }
  popupMenu(anker, items);
}

/** Die gedruckten Linien unter einem Feld messen und ins Feld schreiben. */
function feldLinienMessen(f) {
  const blatt = (state.doc.images || []).find((im) => im.blatt && (im.page || 0) === (f.page || 0));
  /* Erst nach einem Kasten sehen, dann nach Linien: Ober- und Unterkante
   * eines Kastens sähen sonst wie zwei Schreiblinien aus. */
  const kasten = blatt ? kastenImBlatt(blatt, f) : null;
  const m = blatt ? feldMasse(kasten ? [] : linienImBlatt(blatt, f), f, kasten) : feldMasse([], f);
  f.abstand = m.abstand;
  f.erste = m.erste;
  f.links = m.links;
  f.rechts = m.rechts;
  f.linien = m.linien;
  f.kasten = m.kasten;
}

function feldInfo() {
  const info = $('#feld-info');
  const f = (state.doc?.felder || []).find((x) => x.id === state.selFeld);
  if (!f) { info.textContent = ''; return; }
  const gesetzt = (state.lay?.felder || []).find((x) => x.id === f.id);
  const teile = [];
  teile.push(f.kasten ? 'Kasten erkannt — es wird hineingeschrieben'
    : f.linien ? `${f.linien} ${f.linien === 1 ? 'Linie' : 'Linien'} erkannt`
      : 'keine Linien — frei gesetzt');
  if (gesetzt && gesetzt.voll) teile.push('passt nicht — Feld größer ziehen');
  else if (gesetzt && gesetzt.verkleinert) teile.push(`verkleinert auf ${gesetzt.xHeight.toFixed(1)} mm`);
  info.textContent = teile.join(' · ');
  info.classList.toggle('warn', !!(gesetzt && gesetzt.voll));
}

function feldWaehlen(id) {
  state.selFeld = id || null;
  const f = (state.doc?.felder || []).find((x) => x.id === id);
  $('#feld-bar').hidden = !f;
  if (f) {
    const t = $('#feld-text');
    t.value = f.text || '';
    setTimeout(() => t.focus(), 30);
  }
  feldInfo();
  felderZeigen();
}

/** Die Rahmen auf alle Seiten legen — in Prozent, wie die Bildauswahl. */
function felderZeigen() {
  if (!state.doc || !state.lay) return;
  const fmt = state.lay.format;
  const felder = state.doc.felder || [];
  /* Auch beim Ansehen (Auge) stehen die Felder da — ein Tipp darauf, und
   * man schreibt hinein. Ziehen, Verschieben und neue Felder bleiben dem
   * Feld-Werkzeug vorbehalten. */
  const sichtbar = state.tool === 'feld' || state.tool === 'none' || !!state.selFeld;
  const bearbeiten = state.tool === 'feld';
  const voll = new Set((state.lay.felder || []).filter((x) => x.voll).map((x) => x.id));
  state.pages.forEach((e, i) => {
    if (!e.feldEbene) return;
    /* Seiten, die nach dem Werkzeugwechsel entstanden sind, brauchen die
     * Klasse ebenfalls — sonst nähme ihre Ebene keine Gesten an. */
    e.wrap.classList.toggle('feld-modus', state.tool === 'feld');
    e.feldEbene.hidden = !sichtbar;
    e.feldEbene.innerHTML = '';
    if (!sichtbar) return;
    for (const f of felder) {
      if ((f.page || 0) !== i) continue;
      const r = document.createElement('div');
      r.className = 'feld-rahmen'
        + (f.id === state.selFeld ? ' gewaehlt' : '')
        + (voll.has(f.id) ? ' voll' : '');
      r.dataset.id = f.id;
      r.style.left = `${(f.x / fmt.w) * 100}%`;
      r.style.top = `${(f.y / fmt.h) * 100}%`;
      r.style.width = `${(f.w / fmt.w) * 100}%`;
      r.style.height = `${(f.h / fmt.h) * 100}%`;
      if (bearbeiten) {
        const griff = document.createElement('i');
        griff.className = 'feld-griff';
        r.appendChild(griff);
      }
      e.feldEbene.appendChild(r);
    }
  });
}

/*
 * Ziehen auf leerer Stelle legt ein Feld an, Ziehen am Feld verschiebt es,
 * der Griff unten rechts ändert die Größe, ein Tipp wählt es zum
 * Beschriften. Während der Geste bewegt sich nur der Rahmen; gesetzt wird
 * beim Loslassen — wie bei den Bildern, sonst ruckelt es.
 */
function bindFeldGesten(entry) {
  const ebene = entry.feldEbene;
  let g = null;

  const mm = (e) => {
    const r = entry.wrap.getBoundingClientRect();
    const fmt = state.lay.format;
    return {
      x: Math.max(0, Math.min(fmt.w, ((e.clientX - r.left) / r.width) * fmt.w)),
      y: Math.max(0, Math.min(fmt.h, ((e.clientY - r.top) / r.height) * fmt.h)),
    };
  };
  const lege = (el, k) => {
    const fmt = state.lay.format;
    el.style.left = `${(k.x / fmt.w) * 100}%`;
    el.style.top = `${(k.y / fmt.h) * 100}%`;
    el.style.width = `${(k.w / fmt.w) * 100}%`;
    el.style.height = `${(k.h / fmt.h) * 100}%`;
  };

  /* Beim Ansehen: ein Tipp auf ein Feld wählt es zum Beschriften. „click"
   * statt pointerdown — wer über das Feld hinweg scrollt, tippt nicht. */
  ebene.addEventListener('click', (e) => {
    if (state.tool === 'feld' || !state.doc) return;
    const rahmen = e.target.closest('.feld-rahmen');
    if (rahmen) feldWaehlen(rahmen.dataset.id);
  });

  ebene.addEventListener('pointerdown', (e) => {
    if (state.tool !== 'feld' || !state.doc || !state.lay) return;
    e.preventDefault();
    e.stopPropagation();
    try { ebene.setPointerCapture(e.pointerId); } catch { /* egal */ }
    const p = mm(e);
    const rahmen = e.target.closest('.feld-rahmen');
    const f = rahmen ? (state.doc.felder || []).find((x) => x.id === rahmen.dataset.id) : null;
    if (f) {
      g = {
        art: e.target.classList.contains('feld-griff') ? 'groesse' : 'ort',
        f, el: rahmen, start: p, anfang: { x: f.x, y: f.y, w: f.w, h: f.h }, bewegt: false,
      };
      return;
    }
    const neu = document.createElement('div');
    neu.className = 'feld-neu';
    ebene.appendChild(neu);
    g = { art: 'neu', start: p, el: neu, k: { x: p.x, y: p.y, w: 0, h: 0 } };
    lege(neu, g.k);
  });

  ebene.addEventListener('pointermove', (e) => {
    if (!g) return;
    e.preventDefault();
    const p = mm(e);
    const fmt = state.lay.format;
    if (g.art === 'neu') {
      g.k = {
        x: Math.min(g.start.x, p.x), y: Math.min(g.start.y, p.y),
        w: Math.abs(p.x - g.start.x), h: Math.abs(p.y - g.start.y),
      };
      lege(g.el, g.k);
      return;
    }
    const dx = p.x - g.start.x;
    const dy = p.y - g.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 1.2) g.bewegt = true;
    const a = g.anfang;
    if (g.art === 'ort') {
      g.f.x = Math.max(0, Math.min(fmt.w - a.w, a.x + dx));
      g.f.y = Math.max(0, Math.min(fmt.h - a.h, a.y + dy));
    } else {
      g.f.w = Math.max(FELD_MIN.w, Math.min(fmt.w - a.x, a.w + dx));
      g.f.h = Math.max(FELD_MIN.h, Math.min(fmt.h - a.y, a.h + dy));
    }
    lege(g.el, g.f);
  });

  const fertig = () => {
    if (!g) return;
    const war = g;
    g = null;
    if (war.art === 'neu') {
      war.el.remove();
      const seite = +entry.wrap.dataset.page;
      let k = war.k;
      if (k.w < FELD_MIN.w || k.h < FELD_MIN.h) {
        /*
         * Getippt statt gezogen: in eine Tabellenzelle oder einen Kasten
         * heißt „hier hinein". Das Feld bekommt dann genau die Zelle —
         * auf dem iPad ist ein Tipp viel leichter als ein Rechteck, das
         * in eine 5 mm hohe Zeile passen soll. Gesucht wird großzügig um
         * den Tipp herum, damit auch große Kästen gefunden werden.
         */
        const blatt = (state.doc.images || []).find((im) => im.blatt && (im.page || 0) === seite);
        const kasten = blatt
          ? kastenImBlatt(blatt, { x: war.start.x - 30, y: war.start.y - 20, w: 60, h: 40 })
          : null;
        if (!kasten) {
          toast('Rechteck über die Lücke ziehen — oder in eine Tabellenzelle bzw. einen Kasten tippen.');
          return;
        }
        k = { x: kasten.links, y: kasten.oben, w: kasten.rechts - kasten.links, h: kasten.unten - kasten.oben };
      }
      const f = {
        id: 'fd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        page: seite,
        ...k,
        text: '',
      };
      feldLinienMessen(f);
      (state.doc.felder = state.doc.felder || []).push(f);
      saveDoc();
      reflowText();
      feldWaehlen(f.id);
      return;
    }
    if (!war.bewegt) { feldWaehlen(war.f.id); return; }
    /* Verschoben oder größer: die Linien darunter sind andere. */
    feldLinienMessen(war.f);
    saveDoc();
    reflowText();
    feldWaehlen(war.f.id);
  };
  ebene.addEventListener('pointerup', fertig);
  ebene.addEventListener('pointercancel', fertig);
}

function bindAnnotationInput(entry) {
  const canvas = entry.annot;
  const pageOf = () => +entry.wrap.dataset.page;
  let live = null;

  const mmAus = (e) => {
    const r = canvas.getBoundingClientRect();
    const fmt = state.lay.format;
    return {
      x: ((e.clientX - r.left) / r.width) * fmt.w,
      y: ((e.clientY - r.top) / r.height) * fmt.h,
    };
  };

  // Anmerkungen werden in Millimetern auf der Seite gespeichert, damit sie
  // einen Formatwechsel und jede Auflösung unbeschadet überstehen.
  const toPage = (e) => {
    const r = canvas.getBoundingClientRect();
    const fmt = state.lay.format;
    return {
      x: ((e.clientX - r.left) / r.width) * fmt.w,
      y: ((e.clientY - r.top) / r.height) * fmt.h,
      p: e.pressure && e.pressure !== 0.5 ? Math.max(0.2, e.pressure) : 0.65,
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!state.doc || !state.lay) return;

    /*
     * Im Ansehen-Modus wählt ein Tipp ein Bild aus; alles Weitere macht
     * dann die Überlagerung, die darüber liegt (bindBildGesten).
     */
    if (state.tool === 'none') {
      const p = mmAus(e);
      const treffer = bildUnter(pageOf(), p.x, p.y);
      bildWaehlen(treffer ? treffer.im.id : null);
      return;
    }

    notePointer(e);
    if (isPalm(e)) return;          // aufliegende Handkante
    /* Gilt für Stift und Radierer — beim Bild-Einfügen wäre er im Weg. */
    if (prefs.get('penOnly', false) && e.pointerType !== 'pen') {
      toast('„Nur Pencil" ist an — in der Werkzeugleiste umschaltbar.');
      return;
    }
    e.preventDefault();

    /*
     * Strich-Radierer: nimmt ganze eigene Striche weg, statt Flächen
     * auszustanzen. Auf den gesetzten Text wirkt er nicht — der ist kein
     * Strichwerk, sondern das Ergebnis des Textfelds; dort gehört er
     * geändert. Das sagt die App auch, sonst sucht man den Fehler bei sich.
     */
    if (state.tool === 'eraser' && state.eraseMode === 'stroke') {
      const p = mmAus(e);
      const weg = strichWeg(pageOf(), p.x, p.y);
      if (!weg) toast('Strich-Radierer nimmt eigene Striche weg. Gesetzten Text änderst du im Textfeld.');
      return;
    }
    // Kann werfen, wenn der Zeiger schon wieder weg ist — das darf den
    // Strich nicht verhindern.
    try { canvas.setPointerCapture(e.pointerId); } catch { /* egal */ }
    state.page = pageOf();          // gezeichnet wird auf der berührten Seite
    updatePageLabel();
    live = {
      page: pageOf(),
      tool: state.tool,
      color: state.toolColor,
      size: state.toolSize,
      unit: 'mm',
      penType: state.doc.settings.penType,
      sensitivity: state.doc.settings.penSensitivity,
      points: [toPage(e)],
    };
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.tool === 'eraser' && state.lay) radiererKreis(entry, e);
    if (!live) return;
    e.preventDefault();
    const evts = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evts) live.points.push(toPage(ev));
    drawLive(live);
  });

  const finish = () => {
    if (!live) return;
    const i = live.page;
    if (live.points.length) {
      state.doc.annotations.push(live);
      saveDoc();
    }
    live = null;
    paintOne(i);       // nur diese Seite, nicht das ganze Dokument
  };
  canvas.addEventListener('pointerleave', radiererWeg);
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('pointerleave', finish);
}

/**
 * Zeichnet den laufenden Strich sofort, ohne die ganze Seite neu zu malen.
 *
 * Der Radierer stanzt hier nur die Pixel aus, damit es beim Ziehen sofort
 * reagiert. Beim Loslassen rechnet renderPreview() sauber mit der
 * geometrischen Radiermaske nach.
 */
function drawLive(live) {
  const k = SCREEN_K;
  const pen = makePen(
    live.tool === 'pen' ? (live.penType || 'ballpoint') : 'ballpoint',
    live.size * k,
    live.sensitivity ?? 0.5,
  );
  const pts = live.points.map((p) => ({
    x: p.x * k, y: p.y * k, p: live.tool === 'marker' ? 1 : p.p,
  }));

  const e = state.pages[live.page];
  if (!e) return;

  if (live.tool === 'eraser') {
    for (const layer of [e.text, e.annot]) {
      const ctx = layer.getContext('2d');
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      paintStroke(ctx, pts, pen);
      ctx.restore();
    }
    return;
  }

  const ctx = e.annot.getContext('2d');
  ctx.save();
  if (live.tool === 'marker') {
    ctx.globalAlpha = 0.38;
    ctx.globalCompositeOperation = 'multiply';
  }
  ctx.fillStyle = live.color;
  paintStroke(ctx, pts, pen);
  ctx.restore();
}

function undoAnnotation() {
  const doc = state.doc;
  if (!doc) return;
  for (let i = doc.annotations.length - 1; i >= 0; i--) {
    if (doc.annotations[i].page === state.page) { doc.annotations.splice(i, 1); break; }
  }
  saveDoc();
  paintOne(state.page);
}

/* ============================================================
   Handschrift-Ansicht
   ============================================================ */

/*
 * Die Handschrift liegt allein in der IndexedDB dieses Browsers. Wer die
 * Website-Daten löscht oder das Gerät wechselt, fängt bei null an — also
 * einmal geschriebene Zeichen wieder von Hand. Deshalb ein sichtbarer
 * Hinweis, sobald ein Set genug wert ist, um ihn zu verlieren.
 */
const BACKUP_FROM = 10;              // ab so vielen Zeichen lohnt die Sicherung

function renderBackupNote(set) {
  const note = $('#backup-note');
  const n = setGlyphCount(set);
  const stale = !set.backedUpAt || set.backedUpAt < (set.updatedAt || 0);
  note.hidden = n < BACKUP_FROM || !stale;
  if (note.hidden) return;
  $('#backup-text').textContent = set.backedUpAt
    ? `Seit der letzten Sicherung hast du weitergeschrieben — jetzt ${n} Zeichen.`
    : `${n} Zeichen, und sie liegen nur auf diesem Gerät. Geht der Browser-Speicher verloren, schreibst du alles neu.`;
}

/*
 * Welche Zeichen zweimal fast gleich geschrieben wurden.
 *
 * Der Hinweis darüber zählt, wie viele Zeichen erst EINE Fassung haben.
 * Das hier ist die Stufe danach und die unangenehmere: zwei Fassungen zu
 * haben, die sich nicht unterscheiden. Der Fortschrittsbalken sagt dann
 * „fertig", und auf dem Papier sieht trotzdem jedes „e" gleich aus.
 *
 * Gezeigt werden höchstens zwölf, die ähnlichsten zuerst — eine Liste mit
 * vierzig Zeichen arbeitet niemand ab. Jedes ist antippbar und öffnet die
 * Erfassung, damit man nicht erst im Raster danach sucht.
 */
function gueteZeigen(set, alle) {
  const row = $('#guete-row');
  const note = $('#guete-note');
  const chips = $('#guete-chips');
  chips.innerHTML = '';

  const r = setGuete(set.glyphs, alle);

  /*
   * Gezeigt wird, sobald irgendein Zeichen zwei eigene Fassungen hat —
   * denn erst dann gibt es überhaupt etwas zu vergleichen.
   *
   * Hier stand vorher zusätzlich: verstecken, solange noch IRGENDEIN
   * Zeichen nur eine eigene Fassung hat. Gedacht war das gegen zwei
   * Mängellisten übereinander. In Wirklichkeit hat es die Anzeige
   * unerreichbar gemacht: wer „Varianten erzeugen" benutzt, hat bei fast
   * jedem Zeichen eine geschriebene und den Rest abgeleitet — also
   * überall genau eine eigene. Die Zeile erschien nie.
   */
  const beurteilt = r.aehnlich.length + Object.values(r.zeichen)
    .filter((z) => z.urteil === 'gut').length;
  if (!beurteilt) {
    row.hidden = true;
    return;
  }

  row.hidden = false;
  const n = r.aehnlich.length;

  /* Alles in Ordnung: trotzdem die Zahl zeigen. Wer nichts zu beheben
   * hat, will wenigstens sehen, wo er steht. */
  if (!n) {
    chips.innerHTML = '';
    note.innerHTML = 'Deine Fassungen unterscheiden sich deutlich genug. '
      + `<span class="guete-mass">(im Mittel ${r.mittel.toFixed(3)} em auseinander; `
      + `ab ${SCHWELLE} zählt es als verschieden)</span>`;
    return;
  }
  note.innerHTML = `<strong>${n}</strong> ${n === 1 ? 'Zeichen ist' : 'Zeichen sind'} zweimal fast gleich `
    + `geschrieben — da bringt die zweite Fassung nichts. Antippen und neu schreiben: nicht nachmalen, `
    + `einfach normal schreiben und nicht auf die alte Fassung gucken. `
    + `<span class="guete-mass">(im Mittel ${r.mittel.toFixed(3)} em auseinander; `
    + `ab ${SCHWELLE} zählt es als verschieden)</span>`;

  for (const ch of r.aehnlich.slice(0, 12)) {
    const b = document.createElement('button');
    b.className = 'guete-chip';
    b.type = 'button';
    b.textContent = ch;
    b.title = `${ch} — Fassungen liegen ${r.zeichen[ch].abstand.toFixed(3)} em auseinander`;
    b.onclick = () => openCapture(set, ch, alle);
    chips.appendChild(b);
  }
}

function renderHandView() {
  const set = activeSet();
  if (!set) return;
  renderBackupNote(set);
  hochTiefRegler();

  const sel = $('#set-select');
  sel.innerHTML = '';
  for (const s of state.sets) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.name;
    sel.appendChild(o);
  }
  sel.value = set.id;

  // Zeichensatz-Umschalter
  const bar = $('#charset-bar');
  bar.innerHTML = '';
  for (const g of GROUPS) {
    const b = document.createElement('button');
    b.className = 'cs-toggle';
    b.textContent = g.label;
    const on = set.groups.includes(g.id);
    b.setAttribute('aria-pressed', String(on));
    if (g.always) b.title = 'Grundzeichensatz — immer aktiv';
    b.onclick = async () => {
      if (g.always && on) { toast('Der Grundzeichensatz bleibt aktiv.'); return; }
      set.groups = on ? set.groups.filter((x) => x !== g.id) : [...set.groups, g.id];
      await saveSet(set);
      renderHandView();
    };
    bar.appendChild(b);
  }

  // Fortschritt
  const all = charsFor(set.groups, set.custom);
  const done = all.filter((c) => set.glyphs[c]?.length).length;
  const pairs = all.filter(isPair);
  const pairsDone = pairs.filter((c) => set.glyphs[c]?.length).length;
  $('#prog-fill').style.width = `${all.length ? (done / all.length) * 100 : 0}%`;
  $('#prog-label').textContent = pairs.length
    ? `${done} / ${all.length}  ·  ${pairsDone} / ${pairs.length} Verbindungen`
    : `${done} / ${all.length}`;

  /*
   * Wiederkehrende, exakt gleiche Buchstaben sind der auffälligste Rest.
   * Deshalb zählen wir, wie viele Zeichen erst eine einzige Variante haben,
   * statt nur den Gesamtfortschritt zu zeigen.
   */
  const single = all.filter((c) => set.glyphs[c]?.length === 1).length;
  const abgeleitet = all.reduce(
    (n, c) => n + (set.glyphs[c] || []).filter((v) => !istEigen(v)).length, 0);
  const note = $('#variant-note');
  const genBtn = $('#gen-variants');
  genBtn.hidden = done === 0;
  genBtn.textContent = abgeleitet ? 'Varianten neu erzeugen' : 'Varianten erzeugen';

  if (done === 0) {
    note.hidden = true;
  } else if (abgeleitet) {
    note.hidden = false;
    note.innerHTML = `<strong>${abgeleitet}</strong> abgeleitete ${abgeleitet === 1 ? 'Variante' : 'Varianten'} ` +
      `aus deinen eigenen erzeugt, ${prefs.get('genZiel', 3)} Fassungen je Zeichen. ` +
      'Eine selbst geschriebene ist trotzdem besser als eine gerechnete — ' +
      'die abgeleiteten sind nur Abwandlungen derselben Form.';
  } else if (single > 0) {
    note.hidden = false;
    note.innerHTML = `<strong>${single}</strong> ${single === 1 ? 'Zeichen hat' : 'Zeichen haben'} erst eine Variante. ` +
      'Eine zweite pro Zeichen kostet wenige Minuten und ist der wirksamste Schritt gegen den „sieht gesetzt aus“-Eindruck — ' +
      'sonst sieht jedes „e“ auf der Seite gleich aus.';
  } else {
    note.hidden = false;
    note.innerHTML = 'Jedes geschriebene Zeichen hat mindestens zwei Varianten. Genau so soll es sein.';
  }

  gueteZeigen(set, all);

  // Raster
  const host = $('#glyph-groups');
  /* Das Menü für hoch und tief hängt womöglich noch zwischen den Gruppen —
   * erst herausnehmen, sonst geht es beim Leeren mit verloren. */
  const menue = $('#hochtief');
  host.after(menue);
  host.innerHTML = '';
  for (const g of groupedChars(set.groups, set.custom)) {
    const sec = document.createElement('section');
    sec.className = 'glyph-group';
    sec.dataset.id = g.id;
    const h = document.createElement('h3');
    h.textContent = g.label;
    sec.appendChild(h);

    const grid = document.createElement('div');
    // Verbindungen sind breiter als hoch — sonst quetscht die Vorschau sie zusammen.
    grid.className = 'glyph-grid' + (g.chars.some(isPair) ? ' wide' : '');
    for (const ch of g.chars) {
      grid.appendChild(glyphCell(set, ch, all));
    }
    sec.appendChild(grid);
    host.appendChild(sec);
  }

  /* Größe und Lage stehen dort, wo man die Zeichen schreibt: direkt unter
   * der Gruppe „Hoch & tief". Ist sie aus, ganz unten auf der Seite. */
  const hochtiefGruppe = host.querySelector('.glyph-group[data-id="hochtief"]');
  if (hochtiefGruppe) hochtiefGruppe.after(menue);

  updateSetChip();
}

function glyphCell(set, ch, allChars) {
  const variants = set.glyphs[ch] || [];
  const cell = document.createElement('button');
  cell.className = 'glyph-cell' + (variants.length ? ' done' : '');
  cell.title = `„${ch}“ schreiben`;

  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = ch;
  cell.appendChild(label);

  if (variants.length) {
    const cv = document.createElement('canvas');
    cell.appendChild(cv);
    requestAnimationFrame(() => paintGlyphPreview(cv, variants[0]));
    if (variants.length > 1) {
      const n = document.createElement('span');
      n.className = 'vcount';
      n.textContent = `×${variants.length}`;
      cell.appendChild(n);
    }
  } else {
    const t = document.createElement('span');
    t.className = 'todo';
    t.textContent = ch;
    cell.appendChild(t);
  }

  cell.onclick = () => openCapture(set, ch, allChars);
  return cell;
}

function updateSetChip() {
  const set = activeSet();
  $('#active-set-name').textContent = set ? `${set.name} · ${setGlyphCount(set)}` : '—';
}

/* ============================================================
   Erfassungs-Dialog
   ============================================================ */

function openCapture(set, ch, allChars) {
  state.cap.chars = allChars;
  state.cap.set = set;
  $('#capture-modal').hidden = false;

  if (!state.cap.pad) {
    state.cap.pad = new GlyphPad($('#cap-canvas'));
    window.__pad = state.cap.pad;      // nur zum Nachsehen in der Prüfung
  }
  const p = setPen(set);
  $('#cap-pentype').value = p.type;
  $('#cap-pen').value = p.width;
  $('#cap-v-pen').textContent = `${p.width.toFixed(2)} mm`;
  state.cap.pad.setPen(p.type, p.width, 0.5, p.xHeight);

  loadCaptureChar(ch);
}

/*
 * Damit die Zeichen zueinander passen, braucht es einen Bezug — und der
 * einzige brauchbare ist die eigene Schrift. Aus den schon geschriebenen
 * Zeichen wird gemessen, wie hoch dieser Schreiber x-Höhe, Oberlänge und
 * Unterlänge macht; beim nächsten Zeichen steht die passende Linie da.
 *
 * Ein Sollwert wäre hier falsch. Ob jemand seine Oberlängen kurz oder lang
 * zieht, ist keine Abweichung, sondern seine Handschrift. Gleich sollen sie
 * nur UNTEREINANDER sein.
 */
const X_LETTERS = 'acemnorsuvwxzäöü';
const ASC_LETTERS = 'bdfhklt';
const DESC_LETTERS = 'gjpqy';
const isUpperish = (ch) => ch.length === 1 && (ch !== ch.toLowerCase() || /[0-9]/.test(ch));

/** Mittelwert (Median) einer Zahlenreihe — robuster gegen einen Ausrutscher. */
function median(xs) {
  if (!xs.length) return null;
  const a = [...xs].sort((p, q) => p - q);
  return a[Math.floor(a.length / 2)];
}

/** Höhen der schon geschriebenen Zeichen einer Art, in em-Koordinaten. */
function measured(set, letters, edge) {
  const out = [];
  for (const c of letters) {
    for (const v of set.glyphs[c] || []) {
      const b = strokesBounds(v.strokes);
      if (b && !b.empty) out.push(edge === 'top' ? b.y0 : b.y1);
    }
  }
  return median(out);
}

/** Welche Linie und welcher Nachbar gehören zu diesem Zeichen? */
function captureReference(set, ch) {
  const base = [...ch][0] || ch;
  /*
   * Immer eine Linie, wenn irgend etwas gemessen werden kann. Vorher blieb
   * sie bei Satzzeichen weg — dann ist mal eine da und mal nicht, und das
   * verwirrt mehr, als die fehlende Linie nützt. Für alles ohne eigene
   * Oberlänge ist die x-Höhe der richtige Bezug: auch ein Komma richtet
   * sich in seiner Größe danach.
   */
  const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ0123456789';

  /*
   * Hoch- und tiefgestellt: ein kleines n daneben nützt nichts. Die
   * Frage beim Schreiben ist ja „wie klein im Vergleich zur normalen
   * Ziffer?" — also steht die normale Ziffer daneben, bei ² die 2. Bei
   * ⁺ ⁻ ⁽ ⁾ ein H, wie in H⁺. Die Linie ist die Höhe der großen Zeichen,
   * damit Linie und Nachbar dasselbe zeigen.
   */
  const kleinBasis = HOCHGESTELLT[base] || TIEFGESTELLT[base];
  if (kleinBasis) {
    const line = measured(set, UPPER, 'top') ?? measured(set, ASC_LETTERS, 'top')
      ?? measured(set, X_LETTERS, 'top');
    const kandidaten = [
      ...(/[0-9]/.test(kleinBasis) ? [kleinBasis] : []),
      'H', ...'0123456789', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    ];
    for (const c of kandidaten) {
      const v = (set.glyphs[c] || [])[0];
      if (v && v.strokes && v.strokes.length) {
        return { line, nachbar: v, zeichen: c, stellung: HOCHGESTELLT[base] ? 'hoch' : 'tief' };
      }
    }
    return { line, nachbar: null, zeichen: null, stellung: HOCHGESTELLT[base] ? 'hoch' : 'tief' };
  }

  let line = null;
  if (isUpperish(base)) {
    line = measured(set, UPPER, 'top') ?? measured(set, ASC_LETTERS, 'top');
  } else if (ASC_LETTERS.includes(base)) {
    line = measured(set, ASC_LETTERS, 'top');
  } else if (DESC_LETTERS.includes(base)) {
    line = measured(set, DESC_LETTERS, 'bottom');
  }
  if (line == null) line = measured(set, X_LETTERS, 'top');

  // Nachbar: bevorzugt n, sonst o, sonst irgendein x-hohes Zeichen.
  let nachbar = null;
  let zeichen = null;
  for (const c of ['n', 'o', ...X_LETTERS]) {
    if (c === base) continue;
    const v = (set.glyphs[c] || [])[0];
    if (v && v.strokes && v.strokes.length) { nachbar = v; zeichen = c; break; }
  }
  return { line, nachbar, zeichen };
}

function loadCaptureChar(ch) {
  state.cap.char = ch;
  state.cap.variant = null;

  const pair = isPair(ch);
  $('#cap-char').textContent = ch;
  $('#cap-char').classList.toggle('is-pair', pair);
  $('#cap-title').textContent = pair ? `Verbindung „${ch}“` : `Zeichen „${ch}“`;
  state.cap.pad.load(null);
  const ref = captureReference(state.cap.set, ch);
  state.cap.pad.setReference(ref.line, ref.nachbar, ref.zeichen);
  const vergleich = ref.zeichen ? ` Daneben steht deine normale „${ref.zeichen}“ zum Vergleich.` : '';
  $('#cap-hint').textContent = pair
    ? 'In einem Zug schreiben, ohne den Stift abzusetzen — genau so, wie du es von Hand tust. Das ist der Sinn der Verbindung.'
    : ref.stellung === 'hoch'
      ? `Klein und hoch schreiben, so wie bei x² — oben etwa bis zur gestrichelten Linie.${vergleich}`
    : ref.stellung === 'tief'
      ? `Klein und tief schreiben, so wie bei H₂O — es darf unter die Linie hängen.${vergleich}`
    : ref.line != null
      ? 'Auf die Linie schreiben, bis zur gestrichelten. Die ist aus deinen schon geschriebenen Zeichen gemessen — daneben steht eins zum Vergleich.'
      : 'Schreib das Zeichen auf die Linie — so groß wie in deinem Heft.';
  state.cap.pad.draw(ch);
  renderVariantRow();

  const i = state.cap.chars.indexOf(ch);
  $('#cap-prev').disabled = i <= 0;
}

function renderVariantRow() {
  const set = state.cap.set;
  const ch = state.cap.char;
  const variants = set.glyphs[ch] || [];
  const row = $('#variant-row');
  row.innerHTML = '';

  variants.forEach((v, i) => {
    const b = document.createElement('button');
    /*
     * Abgeleitete Fassungen kenntlich machen.
     *
     * Vorher hießen alle nur „Variante 1, 2, 3 …" — wer drei selbst
     * geschrieben und auf acht aufgefüllt hatte, sah acht gleich
     * aussehende Kästchen und konnte nicht erkennen, welche davon die
     * eigenen sind. Genau danach wurde gefragt.
     */
    const eigen = istEigen(v);
    b.className = 'variant'
      + (state.cap.variant === i ? ' is-active' : '')
      + (eigen ? '' : ' ist-abgeleitet');
    b.title = eigen
      ? `Variante ${i + 1} — von dir geschrieben. Antippen zum Bearbeiten.`
      : `Variante ${i + 1} — vom Rechner abgeleitet. Wird beim nächsten `
        + '„Varianten erzeugen" ersetzt.';
    const cv = document.createElement('canvas');
    b.appendChild(cv);
    const x = document.createElement('span');
    x.className = 'x';
    x.textContent = '✕';
    x.title = 'Variante löschen';
    x.onclick = async (e) => {
      e.stopPropagation();
      variants.splice(i, 1);
      if (!variants.length) delete set.glyphs[ch];
      await saveSet(set);
      state.cap.variant = null;
      state.cap.pad.load(null);
      state.cap.pad.draw(ch);
      renderVariantRow();
    };
    b.appendChild(x);
    b.onclick = () => {
      state.cap.variant = i;
      state.cap.pad.load(v);
      state.cap.pad.draw(ch);
      renderVariantRow();
    };
    row.appendChild(b);
    requestAnimationFrame(() => paintGlyphPreview(cv, v));
  });

  const add = document.createElement('button');
  add.className = 'variant add';
  add.textContent = '+';
  add.title = 'Weitere Variante schreiben';
  add.onclick = () => {
    state.cap.variant = null;
    state.cap.pad.load(null);
    state.cap.pad.draw(state.cap.char);
    renderVariantRow();
  };
  row.appendChild(add);
}

async function commitCapture() {
  const set = state.cap.set;
  const ch = state.cap.char;
  const pad = state.cap.pad;

  if (pad.isEmpty()) return false;
  const glyph = pad.toGlyph();
  if (!glyph) { toast('Der Strich ist zu klein.'); return false; }

  if (!set.glyphs[ch]) set.glyphs[ch] = [];
  if (state.cap.variant !== null && set.glyphs[ch][state.cap.variant]) {
    set.glyphs[ch][state.cap.variant] = glyph;
  } else {
    set.glyphs[ch].push(glyph);
  }
  await saveSet(set);
  return true;
}

async function captureNext() {
  await commitCapture();
  const { chars } = state.cap;
  const next = chars.indexOf(state.cap.char) + 1;
  if (next >= chars.length) {
    closeCapture();
    toast('Alle Zeichen durch — sehr gut.');
    return;
  }
  loadCaptureChar(chars[next]);
}

async function capturePrev() {
  await commitCapture();
  const prev = state.cap.chars.indexOf(state.cap.char) - 1;
  if (prev < 0) return;
  loadCaptureChar(state.cap.chars[prev]);
}

function closeCapture() {
  $('#capture-modal').hidden = true;
  renderHandView();
  if (state.doc) renderPreviewSoon();
}

/* ============================================================
   Set-Verwaltung
   ============================================================ */

function setMenu(anchor) {
  const set = activeSet();
  popupMenu(anchor, [
    { label: 'Umbenennen…', run: async () => {
      const name = prompt('Name der Handschrift:', set.name);
      if (name && name.trim()) { set.name = name.trim(); await saveSet(set); renderHandView(); }
    } },
    { label: 'Duplizieren', run: async () => {
      const copy = { ...structuredClone(set), id: uid(), name: `${set.name} (Kopie)`, createdAt: Date.now() };
      state.sets.push(copy);
      await db.put('sets', copy);
      state.activeSetId = copy.id;
      prefs.set('activeSet', copy.id);
      renderHandView();
    } },
    { label: 'Abgeleitete Varianten entfernen',
      hint: 'Nur die gerechneten — deine geschriebenen bleiben',
      run: async () => {
        const weg = abgeleiteteEntfernen(set.glyphs);
        await saveSet(set);
        renderHandView();
        toast(weg ? `${weg} abgeleitete Varianten entfernt.` : 'Es gab keine.');
      } },
    { label: 'Eigenes Zeichen oder Verbindung…', run: async () => {
      const c = prompt('Was soll dazu?\n\nEin Zeichen (§, ein Emoji) — oder eine Verbindung,\ndie du immer in einem Zug schreibst (z. B. „tz“ oder „ung“).');
      if (!c) return;
      const ch = [...c.trim()].slice(0, 4).join('');
      if (!ch) return;
      if (!set.custom.includes(ch)) set.custom.push(ch);
      await saveSet(set);
      renderHandView();
      openCapture(set, ch, charsFor(set.groups, set.custom));
    } },
    '-',
    { label: 'Als Datei sichern', run: () => exportSet(set) },
    { label: 'Aus Datei laden…', run: () => importSet() },
    '-',
    { label: 'Löschen', danger: true, run: async () => {
      if (state.sets.length === 1) { toast('Das letzte Set kann nicht gelöscht werden.'); return; }
      if (!confirm(`„${set.name}“ mit ${setGlyphCount(set)} Zeichen löschen?`)) return;
      await db.del('sets', set.id);
      state.sets = state.sets.filter((s) => s.id !== set.id);
      state.activeSetId = state.sets[0].id;
      prefs.set('activeSet', state.activeSetId);
      renderHandView();
    } },
  ]);
}

async function exportSet(set) {
  const blob = new Blob([JSON.stringify({ format: 'pentype-handwriting-1', set }, null, 0)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${set.name.replace(/[^\w\-]+/g, '_')}.pentype.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  set.backedUpAt = Date.now();
  await db.put('sets', set);
  renderBackupNote(set);
  toast('Handschrift gesichert.');
}

function importSet() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const file = inp.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const set = data.set || data;
      if (!set.glyphs) throw new Error('keine Glyphen');
      set.id = uid();
      set.name = (set.name || 'Importiert') + ' (importiert)';
      set.groups = set.groups || [...DEFAULT_GROUPS];
      set.custom = set.custom || [];
      state.sets.push(set);
      await db.put('sets', set);
      state.activeSetId = set.id;
      prefs.set('activeSet', set.id);
      renderHandView();
      toast(`„${set.name}“ geladen.`);
    } catch {
      toast('Datei konnte nicht gelesen werden.');
    }
  };
  inp.click();
}

/* ============================================================
   Start
   ============================================================ */

/* ============================================================
   Zugangscode
   ============================================================ */

/*
 * Hier stand einmal eine vierstellige Zahl, deren Prüfsumme im Quelltext
 * lag. Das war ausdrücklich keine Sperre — zehntausend Möglichkeiten
 * probiert ein Rechner in einer Sekunde durch, und wer den Quelltext
 * liest, findet sie ohnehin.
 *
 * Jetzt prüft der Server. Ein Einladungscode gilt GENAU EINMAL: beim
 * Einlösen wird er im selben Befehl gelesen und gelöscht. Zurück kommt
 * ein Token, das im Browser liegen bleibt und sich einzeln sperren lässt,
 * ohne dass es die anderen betrifft.
 *
 * Was das nicht ist: ein Schutz gegen jemanden mit Ahnung. PenType setzt
 * komplett im Browser, wer die Dateien herunterlädt, braucht den Server
 * nie wieder. Es hält die Adresse davon ab, herumgereicht zu werden.
 */
const TOKEN_KEY = 'zugangToken';

/*
 * Dass dieses Gerät gesperrt wurde, wird hier vermerkt — und der Token
 * bleibt trotzdem liegen.
 *
 * Beides hat einen Grund. Der Token bleibt, weil eine Sperre
 * zurückgenommen werden kann: in der Verwaltung wird derselbe Token
 * wieder eingesetzt, und dann kommt das Gerät ohne neuen Code herein.
 * Hätte die App ihn weggeworfen, wäre „entsperren" ein leeres Wort.
 *
 * Der Vermerk muss aber sein, weil ohne Verbindung hereingelassen wird,
 * wer schon einmal drin war. Ohne ihn käme man nach einer Sperre einfach
 * mit ausgeschaltetem WLAN wieder hinein.
 */
const GESPERRT_KEY = 'zugangGesperrt';

/**
 * Was sagt der Server zu diesem Token?
 *
 *   'frei'    hier wird gar nicht gesperrt — kein Speicher eingerichtet,
 *             oder die Seite läuft ohne die /api-Funktionen
 *   'gilt'    alles in Ordnung
 *   'nein'    gesperrt oder nie gültig gewesen
 *   'offline' keine Antwort
 *
 * Die Unterscheidung zwischen „frei" und „nein" ist wichtig: wer PenType
 * irgendwo ohne eingerichteten Speicher betreibt, soll nicht vor einer
 * Tür stehen, zu der es gar keinen Schlüssel gibt.
 */
async function zugangPruefen(token) {
  try {
    const r = await fetch(`/api/zugang?t=${encodeURIComponent(token || '')}`);
    /* 404 heißt: diese Bereitstellung hat die Funktionen nicht. */
    if (!r.ok) return 'frei';
    const d = await r.json();
    if (d.eingerichtet === false) return 'frei';
    return d.gilt ? 'gilt' : 'nein';
  } catch {
    return 'offline';
  }
}

/** Blendet die App aus, bis ein gültiger Einladungscode eingelöst ist. */
async function gate() {
  const vorhanden = prefs.get(TOKEN_KEY);
  const stand = await zugangPruefen(vorhanden);

  if (stand === 'frei' || stand === 'gilt') {
    prefs.weg(GESPERRT_KEY);
    return;
  }

  /*
   * Ohne Verbindung wird niemand ausgesperrt, der schon einmal drin war
   * und nicht gesperrt wurde. Eine App auf dem Home-Bildschirm, die ohne
   * Netz zumacht, wäre im Unterricht wertlos — und genau dafür ist sie
   * gebaut. Wer noch nie einen Code eingelöst hat, kommt allerdings auch
   * offline nicht hinein.
   */
  if (stand === 'offline') { if (vorhanden && !prefs.get(GESPERRT_KEY)) return; }
  else if (vorhanden) prefs.set(GESPERRT_KEY, true);   // gesperrt worden

  const box = $('#gate');
  renderIconWahl();
  const input = $('#gate-code');
  const fehler = $('#gate-error');
  const knopf = $('#gate-form button[type="submit"]');
  box.hidden = false;
  setTimeout(() => input.focus(), 80);

  return new Promise((resolve) => {
    /*
     * Wer gerade entsperrt wurde, soll nicht wissen müssen, dass er die
     * Seite neu laden muss. Sobald die App wieder nach vorn kommt, wird
     * einmal nachgefragt — und wenn der Zugang wieder gilt, geht das
     * Schloss von selbst auf.
     */
    const nachsehen = async () => {
      if (document.hidden) return;
      const t = prefs.get(TOKEN_KEY);
      if (!t) return;
      const jetzt = await zugangPruefen(t);
      if (jetzt !== 'gilt' && jetzt !== 'frei') return;
      prefs.weg(GESPERRT_KEY);
      fertig(resolve);
    };
    const fertig = (weiter) => {
      document.removeEventListener('visibilitychange', nachsehen);
      box.hidden = true;
      weiter();
    };
    document.addEventListener('visibilitychange', nachsehen);

    $('#gate-form').onsubmit = async (e) => {
      e.preventDefault();
      const code = input.value.trim();
      if (!code) return;

      knopf.disabled = true;
      knopf.textContent = 'Prüfen …';
      fehler.hidden = true;
      try {
        const r = await fetch('/api/einladung', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.token) {
          prefs.set(TOKEN_KEY, d.token);
          prefs.weg(GESPERRT_KEY);
          fertig(resolve);
          return;
        }
        fehler.textContent = d.fehler || 'Dieser Code gilt nicht.';
      } catch {
        fehler.textContent = 'Keine Verbindung — später nochmal versuchen.';
      }
      fehler.hidden = false;
      input.select();
      input.focus();
      knopf.disabled = false;
      knopf.textContent = 'Weiter';
    };
  });
}

/* ============================================================
   Konnektor — die KI legt Text ins Postfach, PenType holt ihn ab
   ============================================================ */

/*
 * Warum abholen und nicht schicken?
 *
 * Auf dem iPad öffnet ein Link — egal wie kurz — immer einen Browser, nie
 * die App vom Home-Bildschirm. Dort liegt die Handschrift aber nicht. Jede
 * Lösung, die PenType etwas „schickt", scheitert daran. Deshalb dreht der
 * Konnektor die Richtung um: die KI legt den Text in ein Postfach, und die
 * App fragt selbst nach. Damit landet er genau dort, wo er hingehört.
 *
 * Der Schlüssel wird hier erzeugt und verlässt das Gerät nur als Teil der
 * Konnektor-Adresse, die der Nutzer selbst in seine KI einträgt. Es gibt
 * kein Konto und keine Anmeldung: der Schlüssel IST die Kennung.
 */
function konnektorSchluessel() {
  let k = prefs.get('inboxKey');
  if (!k) {
    const b = new Uint8Array(18);
    crypto.getRandomValues(b);
    k = [...b].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 28);
    prefs.set('inboxKey', k);
  }
  return k;
}

const konnektorAdresse = () =>
  `${location.origin}${location.pathname.replace(/\/$/, '')}/api/mcp?k=${konnektorSchluessel()}`;

/**
 * Fragt das Postfach ab und legt für jeden wartenden Text ein Dokument an.
 *
 * @param {boolean} laut  bei Handbetrieb auch melden, wenn nichts da war
 * @returns {Promise<number>} wie viele Texte übernommen wurden
 */
async function postfachHolen(laut = false) {
  let daten;
  try {
    const r = await fetch(`/api/postfach?k=${encodeURIComponent(konnektorSchluessel())}`);
    if (!r.ok) throw new Error(String(r.status));
    daten = await r.json();
  } catch {
    if (laut) toast('Postfach nicht erreichbar.');
    return 0;
  }

  if (!daten.eingerichtet) {
    if (laut) toast('Auf diesem Server ist kein Postfach eingerichtet.');
    return 0;
  }
  const texte = daten.texte || [];
  if (!texte.length) {
    if (laut) toast('Nichts Neues im Postfach.');
    return 0;
  }

  /* Der Reihe nach, damit die Dokumente in der Ablage in der Reihenfolge
   * stehen, in der die KI sie geschickt hat. */
  let antwortenDa = 0;
  for (const t of texte) {
    /* Antworten zu einem Arbeitsblatt (aus der Claude-App): sie warten, bis
     * das Blatt offen ist — der KI-Knopf bietet sie dann an. Ohne KI-Schlüssel
     * geht das nicht; dann werden sie wenigstens ein Dokument zum Abschreiben. */
    if (t.art === 'antworten') {
      if (prefs.get('kiSchluessel')) {
        antwortenMerken({ titel: t.titel || '', antworten: t.antworten || '', zeit: t.zeit || Date.now() });
        antwortenDa++;
        continue;
      }
      await neuesDokumentMitText(`${t.titel ? `${t.titel}\n` : ''}${t.antworten || ''}`);
      continue;
    }
    /* Nur ein Schaubild, kein Text: der Titel gehört dann an das Dokument,
     * nicht als Zeile in die Handschrift. */
    const nurBild = t.zeichnung && !(t.text || '').trim();
    /* Setzt die KI ihren Text in einen Codeblock, stünden die ``` als
     * Handschrift da. Die Zeichen fallen weg, der Inhalt bleibt. */
    const text = (t.text || '').split('\n').filter((l) => !/^\s*```[\w-]*\s*$/.test(l)).join('\n');
    await neuesDokumentMitText(nurBild ? '' : t.titel ? `${t.titel}\n${text}` : text);
    /* Wollte der Nutzer die Tabellen in einem bestimmten Stil, gilt der für
     * dieses Dokument; sonst bleibt seine eigene Einstellung. */
    if (t.tabelle && state.doc) {
      const st = state.doc.settings;
      const stil = { rahmen: 'geschlossen', innen: 'offen', t: 't' }[t.tabelle.stil];
      if (stil) { st.tabelleStil = stil; st.tabelleOffen = stil === 'offen'; }
      if (typeof t.tabelle.zeilenlinien === 'boolean') st.tabelleZeilenlinien = t.tabelle.zeilenlinien;
      if (Number.isFinite(t.tabelle.zeilenhoehe)) st.tabelleZeilenhoehe = Math.max(1, Math.min(8, t.tabelle.zeilenhoehe));
      saveDoc();
      renderEditorControls();
      renderPreviewSoon();
    }
    if (nurBild && t.titel) { state.doc.title = t.titel.slice(0, 120); $('#doc-title').value = state.doc.title; }
    /* Ein Schaubild dazu: auf die erste Seite, über den Text. */
    if (t.zeichnung) {
      try {
        renderPreview();
        zeichnungEinfuegen(excalidrawLesen(t.zeichnung), { oben: true });
      } catch (err) {
        toast(`Das Schaubild ließ sich nicht lesen: ${err.message}`);
      }
    }
  }

  /*
   * Wollte die KI eine Datei, steht der Knopf dafür sofort da. Er gehört zum
   * zuletzt angelegten Dokument — das ist das offene, und nur darauf kann
   * sich ein Knopf sinnvoll beziehen.
   */
  /* Im kleinen Modus steht der Editor nicht im Bild — der Text muss
   * trotzdem im Feld landen. */
  miniAuffrischen();

  if (antwortenDa) {
    const a = wartendeAntworten()[0];
    toast(`Claudes Antworten${a && a.titel ? ` zu „${a.titel}“` : ''} sind da. Das Arbeitsblatt öffnen, dann ✨ → „Mit Claudes Antworten ausfüllen“.`);
    if (antwortenDa === texte.length) return texte.length;
  }

  const letzter = texte[texte.length - 1];
  if (letzter.format && state.doc) {
    exportAnbieten(state.doc.id, letzter.format);
    return texte.length;    // die Leiste sagt es schon, ein Toast obendrauf wäre doppelt
  }

  angebotSchliessen();
  const textN = texte.length - antwortenDa;
  if (!antwortenDa) toast(textN === 1 ? 'Ein Text von der KI übernommen.' : `${textN} Texte von der KI übernommen.`);
  return texte.length;
}

/*
 * Text aus einer Adresse übernehmen: pentype…/#text=Hallo%20Welt
 *
 * Damit taugt jede KI als Zulieferer — Claude, ChatGPT, Gemini —, ohne
 * Konto, ohne Connector und ohne Pro-Abo: die KI baut den Link, ein Tipp
 * darauf, und der Text steht im Editor. Ein Connector ginge nur bei Claude
 * und nur mit Bezahlabo; das wäre für Freunde unbrauchbar.
 *
 * Die Adresse wird danach bereinigt, damit ein Neuladen nicht denselben
 * Text ein zweites Mal anlegt.
 */
function textAusAdresse() {
  const roh = location.hash.startsWith('#') ? location.hash.slice(1) : '';
  const p = new URLSearchParams(roh || location.search.slice(1));
  const t = p.get('text') || p.get('t');
  if (!t) return null;
  history.replaceState(null, '', location.pathname);
  return t;
}

/*
 * Legt ein Dokument aus übergebenem Text an. Die erste Zeile wird zur
 * Überschrift, wenn sie kurz genug ist — sonst bliebe die Liste voller
 * „Ohne Titel“.
 */
async function neuesDokumentMitText(text) {
  await flushDoc();
  const doc = newDoc();
  const kopf = text.split('\n')[0].trim();
  if (kopf && kopf.length <= 60) doc.title = kopf;
  doc.text = text;
  await db.put('docs', doc);
  state.docs.push(doc);
  state.doc = doc;
  state.page = 0;
  prefs.set('lastDoc', doc.id);
  showView('editor');
  renderPreviewSoon();
}

/*
 * Ein #text=-Link landet auf dem iPad fast nie dort, wo er hin soll.
 *
 * iOS öffnet https-Links immer in einem Browser — im eingebauten Browser der
 * KI-App oder in Safari, nie in der App vom Home-Bildschirm. Und jede dieser
 * Umgebungen hat ihren eigenen Speicher: die Handschrift liegt nur in der
 * Home-Bildschirm-App und ist im Browser schlicht nicht da. Der Text käme
 * also an, aber es gäbe nichts, womit man ihn schreiben könnte.
 *
 * Statt still ein leeres Dokument im falschen Speicher anzulegen, reichen
 * wir den Text über die Zwischenablage weiter — der einzige Weg, den iOS
 * zwischen zwei getrennten Speichern offenlässt.
 */
function hatHandschrift() {
  return state.sets.some((set) => setGlyphCount(set) > 0);
}

function zeigeUebergabe(text) {
  $('#handoff-text').value = text;
  $('#handoff').hidden = false;
  const knopf = $('#handoff-copy');
  knopf.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      knopf.textContent = 'Kopiert ✓';
    } catch {
      $('#handoff-text').select();
      knopf.textContent = 'Bitte von Hand kopieren';
    }
  };
}

/* Nur zum Nachsehen in der Prüfung — dieselbe Absicht wie window.__pad. */
function testHaken() {
  window.__doc = () => state.doc;
  window.__lay = () => state.lay;
  window.__ordner = () => state.folder;
}

async function boot() {
  testHaken();
  themeAnwenden(prefs.get('theme'));   // vor allem anderen, sonst blitzt es
  document.body.classList.toggle('leiste-zu', !!prefs.get('leisteZu'));
  appIconAnwenden(prefs.get('appIcon'));
  const mitgebracht = textAusAdresse();
  state.sets = await db.all('sets');
  await dokumenteLaden();

  if (mitgebracht && !hatHandschrift()) {
    zeigeUebergabe(mitgebracht);
    return;
  }

  await gate();
  /* Die Fassung steht nur noch in den Einstellungen (24.10.): im Kopf las
   * sie sich wie ein Datum und war für niemanden außer uns gedacht. */
  $('#einst-version').textContent = BUILD;
  await loadFolders();

  if (!state.sets.length) {
    const s = newSet();
    await db.put('sets', s);
    state.sets = [s];
  }
  const saved = prefs.get('activeSet');
  state.activeSetId = state.sets.some((s) => s.id === saved) ? saved : state.sets[0].id;

  wireUI();
  hochTiefVerdrahten();
  updateSetChip();

  if (mitgebracht) {
    await neuesDokumentMitText(mitgebracht);
    return;
  }

  const last = prefs.get('lastDoc');
  if (last && state.docs.some((d) => d.id === last)) {
    await openDoc(last);
  } else {
    showView(state.docs.length ? 'docs' : 'hand');
  }

  /*
   * Der kleine Modus überlebt das Neuladen. Wer sein Fenster einmal neben
   * GoodNotes gestellt hat, will nicht bei jedem Start wieder die ganze
   * Oberfläche wegklicken.
   */
  const klein = Boolean(prefs.get(MINI_KEY));
  if (klein) await miniAn();

  /* Beim ersten Start einmal erklären, was das hier überhaupt ist. Wer die
   * App schon kennt, sieht sie nie wieder — außer über das ? oben rechts.
   * Im kleinen Fenster nicht: dafür ist kein Platz. */
  if (!klein && !prefs.get('tutorialGesehen')) zeigeTutorial();

  /*
   * Nach dem Postfach sehen wir beim Start und immer dann, wenn die App
   * wieder in den Vordergrund kommt — das ist genau der Moment, in dem
   * jemand von der KI herüberwechselt. Fehlschläge bleiben still: ohne
   * eingerichteten Konnektor soll niemand von Meldungen belästigt werden.
   *
   * Das stand einmal hinter einem `return` für den kleinen Modus — und
   * damit wurde dort NIE nachgesehen. Wer neben GoodNotes arbeitet,
   * benutzt den Konnektor aber am ehesten. Der Fall, für den es gebaut
   * ist, war der einzige, in dem es nicht lief.
   */
  if (prefs.get('inboxKey')) postfachHolen();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && prefs.get('inboxKey')) postfachHolen();
  });
}

/**
 * Schreibt das Dokument als Datei und hält den auslösenden Knopf so lange
 * fest, damit man nicht zweimal tippt.
 *
 * Wird von zwei Stellen gerufen: vom Menü hinter „Exportieren" und von der
 * Bereit-Leiste, die nach einem Text von der KI erscheint. Beide Wege
 * müssen dasselbe tun — sonst kommt am Ende eine andere Datei heraus, je
 * nachdem, wo man getippt hat.
 *
 * @returns {Promise<boolean>} ob wirklich eine Datei herauskam
 */
async function exportLauf(format, btn) {
  const label = format === 'pdf' ? 'PDF' : 'GoodNotes';
  const vorher = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = label; }
  try {
    /* Mit den Werten der Handschrift — sonst kämen ² und ₂ in der Datei
     * anders heraus als in der Vorschau. */
    const fertig = { ...state.doc, settings: mitHandschrift(state.doc) };
    const { seiten, wie } = format === 'pdf'
      ? await exportPDF(fertig, currentGlyphs(),
        (i, total) => { if (btn) btn.textContent = `${i}/${total}`; })
      : await exportGoodNotes(fertig, currentGlyphs());
    if (format === 'goodnotes') window.__lastGoodNotesPages = seiten;   // die Prüfung liest die Seitenzahl hier ab

    /* Wer das Teilen-Blatt wegwischt, hat keine Datei — das darf hier nicht
     * als „gesichert" durchgehen, sonst sucht man sie hinterher vergeblich. */
    if (wie === 'abgebrochen') { toast('Abgebrochen.'); return false; }

    if (format === 'pdf') toast(`PDF mit ${seiten} ${seiten === 1 ? 'Seite' : 'Seiten'} gesichert.`);
    else toast(seiten > 1 ? `GoodNotes-Datei geschrieben, ${seiten} Seiten.` : 'GoodNotes-Datei geschrieben.');
    return true;
  } catch (e) {
    console.error(e);
    toast(`${label}-Export fehlgeschlagen.`);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = vorher; }
  }
}

/*
 * Die Bereit-Leiste.
 *
 * Wenn die KI nicht nur Text, sondern eine Datei schicken sollte, wäre der
 * gewohnte Weg drei Tipper lang: Exportieren, Format wählen, teilen. Die
 * Leiste macht einen daraus.
 *
 * Ganz von selbst geht der letzte Schritt nicht, und das ist richtig so:
 * Safari startet das Teilen-Blatt nur direkt aus einer Berührung heraus.
 * Dürfte eine Seite das allein, könnte jede beliebige einem ungefragt
 * Dateien unterschieben.
 *
 * Gemerkt wird das Dokument mit, nicht nur der Wunsch — sonst sichert der
 * Knopf nach einem Wechsel in der Ablage seelenruhig das falsche.
 */
let bereit = null;      // { docId, format }

function exportAnbieten(docId, format) {
  bereit = { docId, format };
  $('#bereit-go').textContent = format === 'pdf' ? 'Als PDF sichern' : 'Als GoodNotes sichern';
  $('#bereit').hidden = false;
}

function angebotSchliessen() {
  bereit = null;
  $('#bereit').hidden = true;
}


/* ============================================================
   Kleiner Modus
   ============================================================ */

/*
 * Auf dem iPad schiebt man PenType neben GoodNotes, und dann ist das
 * Fenster schmal. Die gewohnte Oberfläche passt dort nicht mehr: die
 * Reiterleiste wird abgeschnitten, der Export-Knopf rutscht aus dem Bild,
 * und die Fensterknöpfe von iPadOS liegen über dem Namen.
 *
 * Statt die ganze Oberfläche für diesen Fall umzubauen, gibt es eine
 * zweite, sehr kleine: einfügen, tippen, ausgeben. Mehr braucht man
 * nebenher nicht, und was es nicht gibt, kann auch nicht im Weg sein.
 *
 * Die Dokumente sind dieselben — der kleine Modus ist eine andere Sicht
 * auf dasselbe Dokument, keine zweite Ablage.
 */
const MINI_KEY = 'miniModus';

/** Holt Text und Stand aus dem offenen Dokument in die kleine Ansicht. */
function miniAuffrischen() {
  if (!document.body.dataset.mini) return;
  const text = (state.doc && state.doc.text) || '';
  const feld = $('#mini-text');
  /* Nur setzen, wenn es sich unterscheidet — sonst springt der Cursor
   * beim Tippen an den Anfang. */
  if (feld.value !== text) feld.value = text;

  const woerter = text.trim() ? text.trim().split(/\s+/).length : 0;
  $('#mini-stand').textContent = woerter
    ? `${woerter} ${woerter === 1 ? 'Wort' : 'Wörter'} · ${(state.doc && state.doc.title) || 'Ohne Titel'}`
    : 'Noch kein Text';
  $('#mini-export').disabled = !text.trim();

  /* Papier und Format gehören zum Dokument, nicht zur Ansicht: beim
   * Wechseln des Dokuments stehen hier andere Werte. */
  const st = state.doc && state.doc.settings;
  if (st) {
    fillSelect($('#mini-format'), Object.entries(FORMATS).map(([k, v]) => [k, v.label]), st.format);
    fillSelect($('#mini-paper'), Object.entries(PAPERS).map(([k, v]) => [k, v.label]), st.paper);
  }
}

/**
 * In die kleine Ansicht wechseln.
 *
 * Ohne offenes Dokument gäbe es nichts zu tippen, also wird eines
 * geöffnet: das zuletzt benutzte, sonst ein frisches.
 */
async function miniAn() {
  if (!state.doc) {
    if (state.docs.length) {
      await openDoc([...state.docs].sort((a, b) => b.updatedAt - a.updatedAt)[0].id);
    } else {
      await createDoc();
    }
  }
  /* Beides: das Attribut blendet die gewohnte Oberfläche aus, und hidden
   * schaltet die kleine ein. Die Stilvorlage hat ein
   * [hidden]{display:none !important} — daran ist die erste Fassung
   * gescheitert, die nur das Attribut setzte. */
  document.body.dataset.mini = '1';
  $('#mini').hidden = false;
  prefs.set(MINI_KEY, true);
  miniAuffrischen();
  setTimeout(() => $('#mini-text').focus(), 60);
}

function miniAus() {
  $('#mini').hidden = true;
  delete document.body.dataset.mini;
  prefs.set(MINI_KEY, false);
  showView('editor');
}

/* ============================================================
   Hoch und tief — Größe und Lage, je Handschrift
   ============================================================ */

/*
 * Die vier Regler gehören zur Handschrift, nicht zum Dokument: wie klein
 * jemand ein ² haben will, hängt an der Hand und nicht am Aufsatz. Einmal
 * eingestellt, gilt es in jedem Dokument mit dieser Handschrift — ein
 * eigenes „Als Standard sichern" braucht es dafür nicht.
 */
const KLEIN_SCHLUESSEL = ['kleinGroesse', 'hochOben', 'tiefUnter', 'kleinVorLuft', 'kleinLuft'];

/** Die Werte einer Handschrift, mit den Werkswerten ergänzt. */
function hochTiefWerte(set) {
  const eigen = (set && set.hochTief) || {};
  const out = {};
  for (const k of KLEIN_SCHLUESSEL) {
    out[k] = Number.isFinite(eigen[k]) ? eigen[k] : HOCHTIEF_WERKS[k];
  }
  return out;
}

/** Die Handschrift, mit der ein Dokument gesetzt wird. */
function setVon(doc) {
  return state.sets.find((s) => s.id === doc?.settings?.setId) || activeSet();
}

/**
 * Die Einstellungen, mit denen ein Dokument WIRKLICH gesetzt wird: seine
 * eigenen plus das, was zur Handschrift gehört. Jede Stelle, die layout()
 * aufruft, geht hier durch — sonst sähe die Vorschau anders aus als der
 * Export.
 */
function mitHandschrift(doc) {
  return { ...doc.settings, ...hochTiefWerte(setVon(doc)) };
}

/* Die ganze Handschrift in die Datenbank zu schreiben kostet — beim
 * Schieben eines Reglers also erst, wenn die Hand stillhält. */
let hochTiefSpeichern = null;
function hochTiefMerken(set) {
  clearTimeout(hochTiefSpeichern);
  hochTiefSpeichern = setTimeout(() => saveSet(set), 400);
}

/** Regler auf die Werte der gerade gezeigten Handschrift stellen. */
function hochTiefRegler() {
  const set = activeSet();
  if (!set) return;
  const w = hochTiefWerte(set);
  const regler = [['#s-kg', 'kleinGroesse', '#v-kg'], ['#s-ho', 'hochOben', '#v-ho'],
    ['#s-tu', 'tiefUnter', '#v-tu'], ['#s-kv', 'kleinVorLuft', '#v-kv'], ['#s-kl', 'kleinLuft', '#v-kl']];
  for (const [id, key, out] of regler) {
    const el = $(id);
    el.value = w[key];
    $(out).textContent = fmtVal(key, w[key]);
    el.oninput = () => {
      set.hochTief = { ...hochTiefWerte(set), [key]: +el.value };
      $(out).textContent = fmtVal(key, set.hochTief[key]);
      sonderVorschau();
      hochTiefMerken(set);
      if (state.doc) renderPreviewSoon();
    };
  }
  sonderVorschau();
}

function hochTiefVerdrahten() {
  $('#hochtief').addEventListener('toggle', sonderVorschau);
  window.addEventListener('resize', () => sonderVorschau());
  /* Zurück auf die Werkswerte — nur diese vier. */
  $('#sonder-zurueck').onclick = async () => {
    const set = activeSet();
    if (!set) return;
    delete set.hochTief;
    await saveSet(set);
    hochTiefRegler();
    if (state.doc) renderPreviewSoon();
  };
}

/*
 * Die Vorschau: eine Probezeile in der eigenen Handschrift, mit genau den
 * Werten, die gerade eingestellt sind. Eigene Beispiele statt eines
 * Dokuments — Chemie, Mathe, Physik je einmal. Grundlinie und x-Höhe
 * sind blass eingezeichnet: ob die 2 unter die Linie hängt, sieht man nur,
 * wenn die Linie da ist.
 */
const SONDER_PROBE = 'H₂SO₄ x² 10⁻³ CO₂';

function sonderVorschau() {
  const det = $('#hochtief');
  const canvas = $('#sonder-canvas');
  const set = activeSet();
  if (!det || !canvas || !det.open || !set) return;

  const cssW = Math.max(160, canvas.parentElement.clientWidth);
  const cssH = 96;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  /* Stift, Tinte und Größe vom offenen Dokument, wenn es eins gibt —
   * sonst die Werkswerte. Die vier Regler von der Handschrift. */
  const st = {
    ...DEFAULT_SETTINGS,
    ...(state.doc ? state.doc.settings : {}),
    ...hochTiefWerte(set),
    paper: 'blank', alignRuling: false, lineSpacing: 40,
    marginLeft: 0, marginRight: 0, linesTop: 0, linesBottom: 0, firstPageLines: 0,
    format: 'a4',
  };
  const lay = layout(SONDER_PROBE, st, set.glyphs, (state.doc && state.doc.seed) || 1);
  const line = lay.pages[0] && lay.pages[0].lines[0];
  if (!line || !line.glyphs.length) {
    ctx.fillStyle = 'rgba(120,112,98,.8)';
    ctx.font = `${13 * dpr}px system-ui, sans-serif`;
    ctx.fillText('Erst ein paar Zeichen schreiben, dann steht hier die Vorschau.', 10 * dpr, cssH * dpr / 2);
    return;
  }

  const erstes = line.glyphs[0];
  const letztes = line.glyphs.at(-1);
  const x0 = erstes.x;
  const x1 = letztes.x + letztes.v.advance * lay.em * letztes.sx;
  const oben = line.baselineY - lay.em * 0.95;      // etwas über der Oberlänge
  const hoehe = lay.em * 1.35;                       // bis unter die Unterlänge
  const rand = 12;
  const k = Math.min((cssW - 2 * rand) / (x1 - x0), (cssH - 2 * rand) / hoehe) * dpr;
  const px = (xmm) => rand * dpr + (xmm - x0) * k;
  const py = (ymm) => rand * dpr + (ymm - oben) * k;

  /* Hilfslinien: Grundlinie kräftiger, x-Höhe gestrichelt. */
  ctx.save();
  ctx.lineWidth = Math.max(1, dpr);
  ctx.strokeStyle = 'rgba(120,112,98,.45)';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(py(line.baselineY)) + 0.5);
  ctx.lineTo(canvas.width, Math.round(py(line.baselineY)) + 0.5);
  ctx.stroke();
  ctx.setLineDash([4 * dpr, 4 * dpr]);
  ctx.strokeStyle = 'rgba(120,112,98,.25)';
  const xLinie = line.baselineY - (st.xHeight || DEFAULT_SETTINGS.xHeight);
  ctx.beginPath();
  ctx.moveTo(0, Math.round(py(xLinie)) + 0.5);
  ctx.lineTo(canvas.width, Math.round(py(xLinie)) + 0.5);
  ctx.stroke();
  ctx.restore();

  /* Die Schrift selbst — mit derselben Zeichenroutine wie die Seite, damit
   * die Vorschau nicht schöner aussieht als das Ergebnis. Das Format auf
   * null gesetzt, weil paintPage sonst vorher die ganze Seite leert. */
  ctx.save();
  ctx.translate(rand * dpr - x0 * k, rand * dpr - oben * k);
  paintPage(ctx, { lines: [line] }, st, { ...lay, format: { w: 0, h: 0 } }, k);
  ctx.restore();
}

function wireUI() {
  $$('.tab').forEach((t) => { t.onclick = () => {
    if (t.dataset.view === 'editor' && !state.doc) {
      if (state.docs.length) return openDoc([...state.docs].sort((a, b) => b.updatedAt - a.updatedAt)[0].id);
      return createDoc();
    }
    showView(t.dataset.view);
  }; });
  $$('[data-goto]').forEach((b) => { b.onclick = () => showView(b.dataset.goto); });

  $('#new-doc').onclick = createDoc;
  $('#nav-docs').onclick = () => {
    state.folder = null; state.imKorb = false; state.auswahl = null;
    showView('docs');
  };
  $('#editor-zurueck').onclick = () => showView('docs');
  $('#sidebar-zu').onclick = () => (SCHMAL.matches ? leisteSchliessen() : leisteEinklappen(true));
  $('#sidebar-auf').onclick = leisteOeffnen;
  $('#nav-schleier').onclick = leisteSchliessen;
  $('#einst-sichern').onclick = () => exportSet(activeSet());
  wischLoeschenBinden();
  wischLeisteBinden();
  menuesMerken();
  $('#einst-laden').onclick = () => importSet();
  $('#new-folder').onclick = createFolder;
  $('#empty-new-doc').onclick = createDoc;

  $('#active-set-chip').onclick = () => showView('hand');

  // Editor
  $('#doc-title').oninput = (e) => { state.doc.title = e.target.value; saveDoc(); };
  $('#doc-text').oninput = (e) => { state.doc.text = e.target.value; saveDoc(); renderPreviewSoon(); };
  $('#docs-auswahl').onclick = () => auswahlModus(!state.auswahl);
  $('#auswahl-fertig').onclick = () => auswahlModus(false);
  $('#auswahl-loeschen').onclick = auswahlLoeschen;
  $('#auswahl-zurueck').onclick = () => {
    const ids = [...(state.auswahl || [])];
    state.auswahl = null;
    if (ids.length) wiederherstellen(ids);
  };
  $('#btn-papierkorb').onclick = () => { state.imKorb = true; state.auswahl = null; state.folder = null; showView('docs'); };
  $('#papierkorb-leeren').onclick = () => endgueltigLoeschen(state.papierkorb.map((d) => d.id));
  $('#auswahl-alle').onclick = () => {
    const sichtbar = state.imKorb
      ? state.papierkorb.map((d) => d.id)
      : state.docs.filter((d) => (d.folder ?? null) === state.folder).map((d) => d.id);
    const alle = sichtbar.every((id) => state.auswahl.has(id));
    state.auswahl = alle ? new Set() : new Set(sichtbar);
    renderDocList();
  };
  $('#doc-delete').onclick = async () => {
    if (!state.doc) return;
    await flushDoc();
    await inDenPapierkorb([state.doc.id]);
    showView('docs');
  };
  $('#missing-go').onclick = () => showView('hand');

  /*
   * Wer sich verstellt hat, findet sonst nicht mehr zurück — bei zwanzig
   * Reglern weiß niemand mehr, welcher der Übeltäter war. Die Handschrift
   * und das Seitenformat bleiben stehen, weil die bewusst gewählt wurden.
   */
  $('#doc-reset').onclick = () => {
    if (!state.doc) return;
    const st = state.doc.settings;
    const std = savedDefaults();

    /* Mit gesichertem Standard ist der die Voreinstellung — dann gehören
     * auch Papier und Format dazu, denn die stehen mit drin. Ohne Standard
     * bleibt es beim alten Verhalten: nur die Regler zurück, die bewusst
     * gewählte Vorlage bleibt stehen. */
    if (std) {
      if (!confirm('Alle Regler auf deinen Standard zurücksetzen?\n\nDie Handschrift bleibt, wie sie ist.')) return;
      state.doc.settings = { ...baseSettings(), setId: st.setId };
    } else {
      if (!confirm('Alle Regler auf die Voreinstellung zurücksetzen?\n\nHandschrift, Papier und Format bleiben, wie sie sind.')) return;
      const keep = { setId: st.setId, paper: st.paper, format: st.format };
      const p = paperMetrics(keep.paper);
      state.doc.settings = {
        ...DEFAULT_SETTINGS, ...keep,
        ruling: p.spacing, rulingTop: p.top, lineSpacing: p.spacing,
      };
    }
    saveDoc();
    renderEditorControls();
    renderPreview();
    toast(std ? 'Auf deinen Standard zurückgesetzt.' : 'Einstellungen zurückgesetzt.');
  };

  $('#save-defaults').onclick = () => {
    if (!state.doc) return;
    const { setId: _weg, ...rest } = state.doc.settings;
    prefs.set(STD_KEY, { at: Date.now(), st: rest });
    renderDefaultsNote();
    toast('Gesichert — neue Dokumente starten jetzt damit.');
  };

  /* Vollständig zurücksetzen: der gesicherte Standard ist weg, und dieses
   * Dokument bekommt die Werkswerte. Die Handschrift bleibt. */
  $('#clear-defaults').onclick = () => {
    if (!confirm('Alles auf die Werkswerte zurücksetzen?\n\nDein gesicherter Standard wird gelöscht, und dieses Dokument bekommt die Werkswerte. Die Handschrift bleibt.')) return;
    prefs.set(STD_KEY, null);
    if (state.doc) {
      state.doc.settings = { ...baseSettings(), setId: state.doc.settings.setId };
      saveDoc();
      renderEditorControls();
      renderPreview();
    }
    renderDefaultsNote();
    toast('Vollständig zurückgesetzt.');
  };

  // Die Knöpfe blättern nicht mehr, sie springen — gescrollt wird sowieso.
  $('#pg-prev').onclick = () => { if (state.page > 0) scrollToPage(state.page - 1); };
  $('#pg-next').onclick = () => {
    if (state.page < state.lay.pages.length - 1) scrollToPage(state.page + 1);
  };
  $('#paper-scroll').addEventListener('scroll', () => {
    const i = currentPageFromScroll();
    if (i !== state.page) { state.page = i; updatePageLabel(); }
  }, { passive: true });
  /*
   * Bild einfügen. Es landet auf der Seite, die gerade in der Mitte steht,
   * und dort erst einmal am linken Rand — von da zieht man es hin, wo es
   * hingehört. Es gleich unter den Finger zu legen wäre falsch: beim
   * Einfügen über den Dateiwähler gibt es keinen Finger.
   */
  $('#add-image').onclick = (e) => {
    popupMenu(e.currentTarget, [
      { label: 'Bild', hint: 'Foto oder Bilddatei', run: () => $('#image-file').click() },
      { label: 'Excalidraw-Zeichnung', hint: '.excalidraw-Datei', run: () => $('#zeichnung-file').click() },
      { label: 'Zeichnung aus Zwischenablage', hint: 'in Excalidraw alles markieren und kopieren', run: zeichnungAusZwischenablage },
    ]);
  };

  $('#zeichnung-file').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      zeichnungEinfuegen(excalidrawLesen(await file.text()));
    } catch (err) {
      toast(err && err.message ? err.message : 'Die Zeichnung ließ sich nicht lesen.');
    }
  };

  $('#image-file').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';                       // damit dieselbe Datei erneut geht
    await bildEinfuegen(file);
  };

  /*
   * Arbeitsblatt. Es kommt HINTER die Schrift und füllt die Seite; das
   * Papier wird dafür blanko, denn das Blatt hat seine eigenen Linien.
   */
  let blattZiel = 0;
  $('#btn-blatt').onclick = (e) => {
    if (!state.doc || !state.lay) return;
    const hier = state.page;
    const hatBlatt = (state.doc.images || []).some((im) => im.blatt && (im.page || 0) === hier);
    const items = [
      {
        label: hatBlatt ? 'Blatt auf dieser Seite ersetzen' : 'Arbeitsblatt auf diese Seite',
        hint: 'PDF oder Bild',
        run: () => { blattZiel = hier; $('#blatt-file').click(); },
      },
      {
        label: 'Als neue Seite anhängen',
        hint: 'für die zweite Seite eines Blatts',
        run: () => { blattZiel = state.lay.pages.length; $('#blatt-file').click(); },
      },
      '-',
      ...Object.entries(SEITEN_VORLAGEN).map(([papier, name]) => ({
        label: `${name} danach einfügen`,
        hint: papier === 'gn-lined' ? 'wie in GoodNotes — zwischen Seite ' + (hier + 1) + ' und ' + (hier + 2) : undefined,
        run: () => seiteEinfuegen(hier + 1, papier),
      })),
    ];
    if (state.lay.pages.length > 1 && !seiteHatText(hier)) {
      items.push({ label: `Seite ${hier + 1} entfernen`, danger: true, run: () => seiteEntfernen(hier) });
    }
    if (hatBlatt) {
      items.push('-', {
        label: 'Blatt von dieser Seite entfernen',
        danger: true,
        run: () => {
          state.doc.images = (state.doc.images || []).filter((im) => !(im.blatt && (im.page || 0) === hier));
          saveDoc();
          renderPreview();
        },
      });
    }
    popupMenu(e.currentTarget, items);
  };

  $('#blatt-file').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    await blaetterEinfuegen(file, blattZiel);
  };

  /* Antwortfeld: tippen heißt schreiben — gesetzt wird beim Tippen. */
  $('#feld-text').oninput = (e) => {
    const f = (state.doc?.felder || []).find((x) => x.id === state.selFeld);
    if (!f) return;
    f.text = e.target.value;
    saveDoc();
    reflowText();
    feldInfo();
  };
  $('#feld-del').onclick = () => {
    if (!state.doc) return;
    state.doc.felder = (state.doc.felder || []).filter((x) => x.id !== state.selFeld);
    feldWaehlen(null);
    saveDoc();
    reflowText();
  };
  $('#feld-fertig').onclick = () => feldWaehlen(null);

  $$('#image-bar [data-wrap]').forEach((b) => {
    b.onclick = () => {
      const im = (state.doc.images || []).find((x) => x.id === state.selImage);
      if (!im) return;
      im.wrap = b.dataset.wrap;
      saveDoc();
      renderPreview();
      bildWaehlen(im.id);
    };
  });

  /*
   * Nur der Apple Pencil, wenn gewünscht.
   *
   * Die Handballenerkennung sperrt Finger nur für zwei Sekunden nach dem
   * letzten Stiftkontakt aus. Wer wirklich ausschließlich mit dem Stift
   * schreibt, will sie dauerhaft aussperren — und wer keinen Stift hat,
   * darf davon nichts merken. Deshalb ein Schalter und keine Automatik.
   */
  $('#pen-only').checked = prefs.get('penOnly', false);
  $('#pen-only').onchange = (e) => prefs.set('penOnly', e.target.checked);

  $$('#eraser-modes [data-erase]').forEach((b) => {
    b.onclick = () => {
      state.eraseMode = b.dataset.erase;
      $$('#eraser-modes [data-erase]').forEach((x) => x.classList.toggle('is-active', x === b));
    };
  });

  $('#btn-zoom').onclick = () => setZoomMode(!state.zoomMode);
  setZoomMode(state.zoomMode);
  $('#btn-mini-editor').onclick = miniAn;
  bindZoomGesten();

  $('#image-crop').onclick = () => {
    if (!state.selImage) return;
    state.cropMode = !state.cropMode;
    bildWaehlen(state.selImage);
    if (state.cropMode) toast('An den Ecken ziehen, um zuzuschneiden.');
  };

  /* Zurück zum ganzen Bild — deshalb wird das Original aufgehoben. */
  $('#image-reset').onclick = async () => {
    const im = (state.doc.images || []).find((x) => x.id === state.selImage);
    if (!im) return;
    im.crop = { x: 0, y: 0, w: 1, h: 1 };
    await zuschneiden(im);
    await bilderLaden([im]);
    saveDoc();
    renderPreview();
    bildWaehlen(im.id);
    toast('Ganzes Bild wiederhergestellt.');
  };

  $('#image-del').onclick = () => {
    if (!state.selImage) return;
    state.doc.images = (state.doc.images || []).filter((x) => x.id !== state.selImage);
    bildWaehlen(null);
    saveDoc();
    renderPreview();
    toast('Bild entfernt.');
  };

  $('#btn-shuffle').onclick = () => {
    state.doc.seed = Math.floor(Math.random() * 1e9);
    saveDoc();
    renderPreview();
    toast('Neu gewürfelt.');
  };
  /*
   * Ein Knopf, zwei Wege.
   *
   * Der lästige Bildschirm danach kam nicht von hier, sondern von Safari:
   * ein Download-Link führt auf dem iPad in die Dateivorschau, wo man
   * „In GoodNotes öffnen" suchen oder oben rechts auf Teilen tippen muss.
   * Das löst dateiGeben() in export.js — hier bleibt das schlanke Menü.
   */
  $('#btn-export').onclick = (e) => {
    popupMenu(e.currentTarget, [
      {
        label: 'Als GoodNotes',
        hint: 'bearbeitbar — echte Striche',
        run: () => exportLauf('goodnotes', $('#btn-export')),
      },
      {
        label: 'Als PDF',
        hint: 'zum Drucken und Verschicken',
        run: () => exportLauf('pdf', $('#btn-export')),
      },
    ]);
  };

  $('#bereit-go').onclick = async (e) => {
    const wunsch = bereit;
    /* Gehört das Angebot noch zum offenen Dokument? Sonst käme die falsche
     * Datei heraus, und das merkt man erst in GoodNotes. */
    if (!wunsch || !state.doc || state.doc.id !== wunsch.docId) { angebotSchliessen(); return; }
    /* Nur wegräumen, wenn die Datei auch herauskam. Wer beim Teilen-Blatt
     * abbricht, will es meist gleich noch einmal versuchen. */
    if (await exportLauf(wunsch.format, e.currentTarget)) angebotSchliessen();
  };
  $('#bereit-zu').onclick = angebotSchliessen;

  // Text/Papier-Umschalter (nur auf schmalen Geräten sichtbar)
  $$('#pane-switch button').forEach((b) => {
    b.onclick = () => {
      $('#editor-shell').dataset.pane = b.dataset.pane;
      $$('#pane-switch button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      if (b.dataset.pane === 'paper') requestAnimationFrame(renderPreview);
    };
  });

  $$('.tool[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  $('#tool-size').oninput = (e) => {
    state.toolSize = +e.target.value;
    $('#tool-size-val').textContent = `${state.toolSize} mm`;
  };
  $('#undo-annot').onclick = undoAnnotation;
  setTool('none');

  // Handschrift
  $('#set-select').onchange = (e) => {
    state.activeSetId = e.target.value;
    prefs.set('activeSet', state.activeSetId);
    renderHandView();
  };
  $('#set-new').onclick = async () => {
    const name = prompt('Name der neuen Handschrift:', `Handschrift ${state.sets.length + 1}`);
    if (!name) return;
    const s = newSet(name.trim());
    state.sets.push(s);
    await db.put('sets', s);
    state.activeSetId = s.id;
    prefs.set('activeSet', s.id);
    renderHandView();
  };
  $('#btn-tutorial').onclick = () => zeigeTutorial();

  $('#set-menu-btn').onclick = (e) => setMenu(e.currentTarget);
  $('#backup-now').onclick = () => exportSet(activeSet());

  /*
   * Varianten ableiten. Das Ziel von drei Fassungen je Zeichen ist keine
   * runde Zahl aus der Luft: Oskar hatte selbst „3x einschreiben, dann
   * safe" gesagt, und darunter wiederholt sich die Form auf einer Seite
   * sichtbar oft.
   */
  /*
   * Die Anzahl ist wählbar, weil sie eine Abwägung ist und keine Wahrheit.
   *
   * Nach oben bringt sie weniger, als man denkt: alle abgeleiteten Fassungen
   * stammen aus derselben geschriebenen Vorlage, mehr davon heißt also mehr
   * Abwandlungen desselben Umrisses, nicht mehr Handschrift. Was sie
   * verlässlich verhindert, ist die wörtliche Wiederholung — und dafür
   * reichen wenige. Nach unten kostet sie nichts.
   *
   * „Setzen auf" und nicht „hinzufügen": abgeleitete werden vorher
   * weggeworfen, die Zahl ist also erreichbar und nicht bloß ein Zuwachs.
   * Deshalb geht auch 8 zurück auf 3.
   */
  $('#gen-variants').onclick = (e) => {
    const set = activeSet();
    const jetzt = prefs.get('genZiel', 3);
    popupMenu(e.currentTarget, GEN_ZIELE.map(([n, hint]) => ({
      label: (n === jetzt ? '✓ ' : '') + `${n} Fassungen je Zeichen`,
      hint,
      run: async () => {
        prefs.set('genZiel', n);
        const rand = mulberry32((Date.now() ^ hashString(set.id)) >>> 0);
        const vorher = zaehleAbgeleitete(set.glyphs);
        const { zeichen, erzeugt } = setAuffuellen(set.glyphs, n, rand);
        await saveSet(set);
        renderHandView();
        const nachher = zaehleAbgeleitete(set.glyphs);
        if (erzeugt) toast(`${erzeugt} Varianten aus deinen ${zeichen} Zeichen abgeleitet.`);
        else if (nachher < vorher) toast(`Auf ${n} je Zeichen zurückgenommen.`);
        else toast('Es gibt schon so viele.');
      },
    })));
  };

  /*
   * Der kurze Weg für Hausaufgaben: Lösung in Claude kopieren, hier ein
   * Tipp, fertiges Dokument. Safari fragt beim Lesen der Zwischenablage
   * einmal nach — das ist gewollt und kein Fehler.
   */
  /*
   * Einfügen ist auf dem iPad nicht der Notnagel, sondern der einzige Weg.
   *
   * Ein Link — egal wie kurz — öffnet auf iOS immer einen Browser, nie die
   * App vom Home-Bildschirm, und dort liegt die Handschrift nicht. Wer
   * PenType als App benutzt, kommt also nur über die Zwischenablage herein.
   * Deshalb steht der Knopf oben in der Leiste und nicht nur in der
   * Dokumentenliste: von dort aus ist er aus jeder Ansicht einen Tipp weit.
   */
  /* Beim normalen Einfügen ins Textfeld genauso. */
  $('#doc-text').addEventListener('paste', (e) => {
    if (dateiAusEreignis(e)) return;          // ein Bild oder PDF übernimmt der Editor
    const t = htmlZuText(e.clipboardData && e.clipboardData.getData('text/html'));
    if (!t) return;
    e.preventDefault();
    const f = e.currentTarget;
    f.setRangeText(t, f.selectionStart, f.selectionEnd, 'end');
    f.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  const ausZwischenablage = async ({ nurText = false } = {}) => {
    let inhalt;
    try {
      inhalt = await zwischenablageLesen();
    } catch {
      toast('Zwischenablage nicht lesbar — lege ein Dokument an und füge dort ein.');
      return;
    }

    /* Ein Bild oder PDF wird ein neues Dokument mit dem Arbeitsblatt darin. */
    if (inhalt.datei) {
      if (nurText) { toast('Bilder und PDFs gehen in der ganzen Ansicht — oben „Ganze Ansicht".'); return; }
      const leer = state.doc && !(state.doc.text || '').trim() && !(state.doc.images || []).length;
      if (!leer) await createDoc();
      else showView('editor');
      await blaetterEinfuegen(inhalt.datei, 0);
      return;
    }
    const text = inhalt.text || '';
    if (!text.trim()) { toast('Die Zwischenablage ist leer.'); return; }

    /* Aus Excalidraw kopiert? Dann ist es eine Zeichnung, kein Text. */
    if (/^\s*\{\s*"type"\s*:\s*"excalidraw/.test(text)) {
      try {
        if (!state.doc) await createDoc();
        else showView('editor');
        zeichnungEinfuegen(excalidrawLesen(text));
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    /* In ein leeres, offenes Dokument hinein — sonst ein neues. Sonst
     * sammeln sich bei jedem Einfügen leere „Ohne Titel" an. */
    const leer = state.doc && !(state.doc.text || '').trim();
    if (!leer) await createDoc();
    else showView('editor');

    const first = text.trim().split('\n')[0].slice(0, 60);
    state.doc.title = first || 'Ohne Titel';
    state.doc.text = text;
    $('#doc-title').value = state.doc.title;
    $('#doc-text').value = text;
    await saveDoc();
    renderPreviewSoon();
    toast('Aus der Zwischenablage übernommen.');
  };

  /* KI-Schlüssel: steht nur in diesem Browser und geht nur an den eigenen
   * Server. Leer lassen nimmt ihn wieder weg. */
  kiKnopfZeigen();
  $('#ki-felder').onclick = (e) => kiMenue(e.currentTarget);
  $('#btn-ki-modell').onclick = (e) => popupMenu(e.currentTarget, Object.entries(KI_MODELLE).map(([k, m]) => ({
    label: (k === kiModell() ? '✓ ' : '') + m.name,
    hint: m.hint,
    run: () => { prefs.set('kiModell', k); kiKnopfZeigen(); },
  })));
  $('#btn-ki-schluessel').onclick = () => {
    const alt = prefs.get('kiSchluessel') || '';
    const neu = prompt('KI-Schlüssel (der Wert aus PENTYPE_KI_SCHLUESSEL bei Vercel).\nLeer lassen, um ihn zu entfernen.', alt);
    if (neu === null) return;
    if (neu.trim()) prefs.set('kiSchluessel', neu.trim());
    else prefs.weg('kiSchluessel');
    kiKnopfZeigen();
    toast(neu.trim() ? 'KI-Schlüssel gespeichert.' : 'KI-Schlüssel entfernt.');
  };

  const konnektorZu = () => { $('#konnektor-modal').hidden = true; };
  $('#btn-konnektor').onclick = () => {
    $('#konnektor-url').value = konnektorAdresse();
    $('#konnektor-modal').hidden = false;
  };
  $('#konnektor-close').onclick = konnektorZu;
  $('#konnektor-modal').onclick = (e) => { if (e.target.id === 'konnektor-modal') konnektorZu(); };
  $('#konnektor-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(konnektorAdresse());
      toast('Adresse kopiert — bei Claude oder Gemini als Konnektor eintragen.');
    } catch {
      $('#konnektor-url').select();
      toast('Bitte von Hand kopieren.');
    }
  };
  $('#konnektor-check').onclick = async () => {
    const n = await postfachHolen(true);
    if (n) konnektorZu();
  };

  $('#paste-doc').onclick = () => ausZwischenablage();
  $('#btn-einfuegen').onclick = (e) => einfuegenImDokument(e.currentTarget);

  /* Ein Bild oder PDF mit ⌘V / „Einfügen" im Editor: dasselbe Menü wie beim Knopf. */
  document.addEventListener('paste', (e) => {
    if (state.view !== 'editor' || !state.doc) return;
    const datei = dateiAusEreignis(e);
    if (!datei) return;
    e.preventDefault();
    dateiMenue(datei, $('#btn-einfuegen'));
  });

  /* -- Kleiner Modus -- */
  $('#btn-mini').onclick = miniAn;
  $('#mini-zurueck').onclick = miniAus;

  $('#mini-text').oninput = (e) => {
    if (!state.doc) return;
    state.doc.text = e.target.value;
    /* Der Titel wandert mit: sonst heißen in der Ablage hinterher alle
     * „Ohne Titel", und man findet nichts wieder. */
    const kopf = e.target.value.trim().split('\n')[0].slice(0, 60);
    if (kopf) state.doc.title = kopf;
    $('#doc-text').value = e.target.value;
    $('#doc-title').value = state.doc.title || '';
    saveDoc();
    const woerter = e.target.value.trim() ? e.target.value.trim().split(/\s+/).length : 0;
    $('#mini-stand').textContent = woerter
      ? `${woerter} ${woerter === 1 ? 'Wort' : 'Wörter'} · ${state.doc.title || 'Ohne Titel'}`
      : 'Noch kein Text';
    $('#mini-export').disabled = !e.target.value.trim();
  };

  /*
   * Dieselben zwei Einstellungen wie in der großen Ansicht, auf demselben
   * Dokument. Beim Papierwechsel werden auch hier die gemessenen Maße der
   * Vorlage übernommen — sonst stünde die Schrift neben den Linien, und
   * genau das sieht man im kleinen Fenster erst nach dem Export.
   *
   * Neu gezeichnet wird nichts: die Vorschau ist hier ausgeblendet, und
   * beim Zurückschalten baut showView('editor') sie ohnehin neu auf.
   */
  $('#mini-format').onchange = (e) => {
    if (!state.doc) return;
    state.doc.settings.format = e.target.value;
    state.page = 0;
    saveDoc();
  };
  $('#mini-paper').onchange = (e) => {
    if (!state.doc) return;
    const st = state.doc.settings;
    st.paper = e.target.value;
    const pm = paperMetrics(st.paper);
    st.ruling = pm.spacing;
    st.rulingTop = pm.top;
    if (st.alignRuling) st.lineSpacing = pm.spacing;
    saveDoc();
  };

  $('#mini-einfuegen').onclick = async () => {
    await ausZwischenablage({ nurText: true });
    miniAuffrischen();
  };

  $('#mini-export').onclick = (e) => {
    popupMenu(e.currentTarget, [
      {
        label: 'Als GoodNotes',
        hint: 'bearbeitbar — echte Striche',
        run: () => exportLauf('goodnotes', $('#mini-export')),
      },
      {
        label: 'Als PDF',
        hint: 'zum Drucken und Verschicken',
        run: () => exportLauf('pdf', $('#mini-export')),
      },
    ]);
  };

  /*
   * Die Gegenrichtung zu textAusAdresse(): eine fertige Anweisung, die man
   * einer KI vorlegt. Bewusst kein Connector — der ginge nur bei Claude und
   * nur mit Bezahlabo. Ein Link kann jede KI bauen, auch die kostenlose.
   */
  $('#ai-hint').onclick = async () => {
    const anleitung = [
      'Wenn du mir einen Text schreibst, hänge unten zusätzlich diesen Link an,',
      'damit ich ihn in meiner Handschrift setzen kann:',
      '',
      location.origin + location.pathname + '#text=TEXT',
      '',
      'Für TEXT den fertigen Text URL-kodiert einsetzen (encodeURIComponent):',
      'Leerzeichen als %20, Zeilenumbrüche als %0A, Umlaute als UTF-8-Prozentfolgen.',
      'Den Link als eigene, anklickbare Zeile ausgeben, ohne weitere Erklärung.',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(anleitung);
      toast('Anleitung kopiert — bei Claude, ChatGPT oder Gemini einfügen.');
    } catch {
      toast('Zwischenablage nicht beschreibbar.');
    }
  };

  // Stift für den Schreibblock. Gehört zum Set, nicht zum Dokument:
  // womit eine Handschrift erfasst wurde, gilt für sie als Ganzes.
  const syncCapturePen = () => {
    const set = state.cap.set || activeSet();
    if (!set) return;
    const p = setPen(set);
    $('#cap-v-pen').textContent = `${p.width.toFixed(2)} mm`;
    if (state.cap.pad) state.cap.pad.setPen(p.type, p.width, 0.5, p.xHeight);
  };

  fillSelect($('#cap-pentype'), Object.entries(PEN_TYPES).map(([k, v]) => [k, v.label]), DEFAULT_SET_PEN.type);
  $('#cap-pentype').onchange = async (e) => {
    const set = state.cap.set || activeSet();
    set.pen = { ...setPen(set), type: e.target.value };
    await saveSet(set);
    syncCapturePen();
  };
  $('#cap-pen').oninput = (e) => {
    const set = state.cap.set || activeSet();
    set.pen = { ...setPen(set), width: +e.target.value };
    $('#cap-v-pen').textContent = `${set.pen.width.toFixed(2)} mm`;
    if (state.cap.pad) state.cap.pad.setPen(set.pen.type, set.pen.width, 0.5, set.pen.xHeight);
    saveSet(set);
  };

  // Größe des Schreibblocks — sie bestimmt, wie groß man schreibt.
  const applyPadSize = (size) => {
    const card = $('#capture-modal .modal-card');
    card.classList.remove('pad-xs', 'pad-sm', 'pad-md', 'pad-lg');
    card.classList.add(`pad-${size}`);
    $$('#pad-size button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pad === size)));
    prefs.set('padSize', size);
    if (state.cap.pad) requestAnimationFrame(() => state.cap.pad.draw(state.cap.char));
  };
  $$('#pad-size button').forEach((b) => { b.onclick = () => applyPadSize(b.dataset.pad); });
  applyPadSize(prefs.get('padSize', 'sm'));

  // Erfassung
  $('#cap-close').onclick = async () => { await commitCapture(); closeCapture(); };
  $('#cap-next').onclick = captureNext;
  $('#cap-prev').onclick = capturePrev;
  $('#cap-undo').onclick = () => state.cap.pad.undo();
  $('#cap-clear').onclick = () => state.cap.pad.clear();

  document.addEventListener('keydown', (e) => {
    if (!$('#capture-modal').hidden) {
      if (e.key === 'Escape') { $('#cap-close').click(); }
      if (e.key === 'Enter') { e.preventDefault(); captureNext(); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); state.cap.pad.undo(); }
      return;
    }
    if (state.view === 'editor' && (e.metaKey || e.ctrlKey) && e.key === 'z' && e.target === document.body) {
      e.preventDefault();
      undoAnnotation();
    }
  });

  // Beim Wegklicken oder Schließen nichts verlieren.
  window.addEventListener('pagehide', () => { flushDoc(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushDoc(); });

  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (state.view === 'editor') renderPreview(); }, 140);
  });
}

/* Offline-Betrieb: nur über http(s), nicht beim Öffnen als Datei. */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* auch ohne geht alles */ });
  });
}

boot().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<div style="padding:40px;font-family:system-ui">
    <h1>PenType konnte nicht starten</h1><pre>${String(e)}</pre></div>`;
});
