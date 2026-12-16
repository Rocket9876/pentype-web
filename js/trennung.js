/* ============================================================
   trennung.js — deutsche Silbentrennung.

   Bis hierher wurden zu lange Wörter hart umbrochen: mitten im Wort, ohne
   Trennstrich. „Bevölkerungsentwicklung" wurde zu „Bevölkerungsentw" und
   „icklung". Das schreibt kein Mensch, und auf einer Seite mit deutschen
   Komposita fällt nichts so auf.

   Gearbeitet wird nach Regeln, nicht mit einem Wörterbuch. Ein Wörterbuch
   wäre genauer, aber PenType hat keine einzige Abhängigkeit und lädt
   nichts nach; eine Liste deutscher Wörter wäre größer als die ganze App.
   Die Regeln unten treffen die klaren Fälle — und wo sie unsicher sind,
   trennen sie lieber gar nicht.

   Das ist die wichtigste Entscheidung hier: eine FALSCHE Trennung fällt
   mehr auf als eine fehlende. Wer „Urin-stinkt" statt „Ur-instinkt"
   liest, stolpert; wer ein ungetrenntes langes Wort in der nächsten Zeile
   sieht, merkt nichts. Im Zweifel also nichts tun.

   Was das NICHT kann: zusammengesetzte Wörter an ihrer Fuge trennen.
   Dafür bräuchte man die Bestandteile, und die stehen in keinem
   Regelwerk. „Bevölkerungs-entwicklung" wäre die schönste Stelle; hier
   kommt „Bevölke-rungsentwicklung" heraus. Richtig, nur nicht die beste
   Wahl.
   ============================================================ */

/* Selbstlaute, einschließlich y — das in deutschen Wörtern als Vokal
 * auftritt (Sys-tem, Phy-sik). */
const VOKALE = 'aeiouäöüyAEIOUÄÖÜY';
const istVokal = (c) => VOKALE.includes(c);

/*
 * Buchstabengruppen, die für EINEN Laut stehen und deshalb zusammen
 * bleiben müssen.
 *
 * „ck" steht hier seit der Reform von 1996 mit drin: es wird nicht mehr
 * in „k-k" zerlegt, sondern wandert ganz in die nächste Silbe (Zu-cker).
 * „st" steht NICHT mehr hier — das darf seit derselben Reform getrennt
 * werden (Kis-te), und wer es zusammenlässt, schreibt nach altem Stand.
 *
 * Reihenfolge nach Länge: „sch" muss vor „ch" geprüft werden.
 */
const DIGRAPHEN = ['sch', 'ch', 'ck', 'ph', 'th', 'rh', 'sh', 'qu'];

/*
 * Zwielaute. Zwei Buchstaben, ein Laut — dazwischen wird nie getrennt.
 * „ie" gehört dazu (Lie-be), ebenso die Umlaut-Zwielaute.
 */
const ZWIELAUTE = ['ei', 'ai', 'au', 'eu', 'äu', 'ie', 'oi', 'ui'];

/*
 * Mitlaute, die hinter einem Digraphen noch eine Silbe anfangen können.
 *
 * „schr", „schl", „schw" gehen (Schrift, Schluss, schwer), „cht" nicht —
 * keine deutsche Silbe beginnt mit „cht". Genau daran ist der erste
 * Versuch gescheitert: die Regel galt für jeden Mitlaut und machte aus
 * „Ge-schich-te" ein „Ge-schi-chte".
 */
const ANLAUTFAEHIG = ['r', 'l', 'm', 'n', 'w'];

/*
 * Und welche Digraphen überhaupt nach vorne wandern dürfen.
 *
 * „sch", „ch", „ph", „th" können eine Silbe anfangen (Schrift, Chrom,
 * Phrase, Thron). „ck" niemals — es steht nie am Wortanfang. Deshalb
 * heißt es „Wick-lung" und nicht „Wi-cklung", obwohl „ck" sonst ganz in
 * die nächste Silbe wandert (Zu-cker). Der Unterschied: bei „Zucker"
 * folgt ein Selbstlaut, bei „Wicklung" ein Mitlaut.
 */
const WANDERT = ['sch', 'ch', 'ph', 'th'];

/*
 * Mindestens so viele Buchstaben müssen vor und nach der Trennung
 * stehen bleiben.
 *
 * Zwei, nicht drei: seit 1996 ist „ei-ne" erlaubt. Ein einzelner
 * Selbstlaut am Anfang wird aber weiterhin nicht abgetrennt — „A-bend"
 * ist falsch, und das fängt diese Grenze mit ab.
 */
const MIN_VORNE = 2;
const MIN_HINTEN = 2;

/**
 * Zerlegt ein Wort in unteilbare Einheiten: Zwielaute, Digraphen und
 * einzelne Buchstaben. Jede Einheit merkt sich, wo sie im Wort anfängt —
 * daraus werden später die Trennstellen.
 */
function einheiten(wort) {
  const klein = wort.toLowerCase();
  const out = [];
  let i = 0;
  while (i < wort.length) {
    let laenge = 1;

    /* Erst die längeren Gruppen versuchen, sonst schluckt „ch" das „s"
     * von „sch" nicht mit. */
    for (const g of DIGRAPHEN) {
      if (klein.startsWith(g, i)) { laenge = g.length; break; }
    }
    if (laenge === 1) {
      for (const z of ZWIELAUTE) {
        if (klein.startsWith(z, i)) { laenge = z.length; break; }
      }
    }

    const text = wort.slice(i, i + laenge);
    out.push({ text, pos: i, vokal: istVokal(text[0]) });
    i += laenge;
  }
  return out;
}

/**
 * Trennstellen eines Wortes, als Zeichenpositionen.
 *
 * Die Regel dahinter ist die Silbengrenze: zwischen zwei Selbstlauten
 * liegt genau eine, und wo sie liegt, hängt davon ab, wie viele
 * Mitlaute dazwischenstehen.
 *
 *   keiner   The-a-ter       zwischen den Selbstlauten
 *   einer    ge-ben          vor dem Mitlaut
 *   mehrere  Fens-ter        vor dem LETZTEN Mitlaut
 *
 * Der dritte Fall ist der, den man am häufigsten falsch sieht: nicht
 * „Fe-nster", sondern „Fens-ter" — der letzte Mitlaut geht mit in die
 * neue Silbe, der Rest bleibt.
 *
 * @param {string} wort
 * @returns {number[]} aufsteigende Positionen, an denen getrennt werden darf
 */
export function trennstellen(wort) {
  if (typeof wort !== 'string' || wort.length < MIN_VORNE + MIN_HINTEN) return [];

  /* Nur an durchgehenden Buchstabenfolgen arbeiten. Was Ziffern oder
   * Zeichen enthält, wird nicht getrennt — „H2SO4" oder „v1.2" hätte
   * keine Silben, die diese Regeln fänden. */
  if (!/^[a-zA-ZäöüÄÖÜß]+$/.test(wort)) return [];

  const teile = einheiten(wort);

  /* Ein schon vorhandener Bindestrich wäre eine perfekte Stelle — aber
   * der fällt oben schon durch die Prüfung. Bleibt: die Selbstlaute. */
  const vokalStellen = [];
  teile.forEach((t, idx) => { if (t.vokal) vokalStellen.push(idx); });
  if (vokalStellen.length < 2) return [];

  const stellen = [];
  for (let k = 0; k < vokalStellen.length - 1; k++) {
    const a = vokalStellen[k];
    const b = vokalStellen[k + 1];
    const mitlaute = b - a - 1;         // Einheiten dazwischen

    let trenneVor;
    if (mitlaute === 0) {
      /* The-a-ter: direkt zwischen den beiden Selbstlauten. */
      trenneVor = b;
    } else if (mitlaute === 1) {
      /* ge-ben: der eine Mitlaut geht in die neue Silbe. */
      trenneVor = b - 1;
    } else {
      /* Fens-ter: nur der letzte Mitlaut wandert mit. */
      trenneVor = b - 1;

      /*
       * Eine Ausnahme, und sie ist keine Feinheit: „sch" und „ch" dürfen
       * nicht am Silbenende stehen, wenn danach noch ein Mitlaut kommt.
       * Sie gehören dann zum Anlaut der nächsten Silbe.
       *
       * Ohne diese Zeilen kam „Handsch-rift" und „Absch-luss" heraus —
       * beides unaussprechbar, und beides sah man sofort. Mit ihnen:
       * „Hand-schrift", „Ab-schluss".
       *
       * Nur wenn der folgende Mitlaut auch wirklich eine Silbe anfangen
       * kann: „schr" ja, „cht" nein — siehe ANLAUTFAEHIG.
       */
      const davor = teile[trenneVor - 1];
      const dieser = teile[trenneVor];
      if (davor && dieser
          && WANDERT.includes(davor.text.toLowerCase())
          && ANLAUTFAEHIG.includes(dieser.text.toLowerCase())) {
        trenneVor -= 1;
      }
    }

    const pos = teile[trenneVor].pos;
    if (pos >= MIN_VORNE && wort.length - pos >= MIN_HINTEN) stellen.push(pos);
  }

  /* Doppelte vermeiden und der Reihe nach. */
  return [...new Set(stellen)].sort((x, y) => x - y);
}

/**
 * Teilt ein Wort so, dass der erste Teil samt Trennstrich noch in
 * `passt(text)` hineingeht.
 *
 * @param {string} wort
 * @param {(text:string) => boolean} passt  prüft, ob ein Stück in die Zeile passt
 * @returns {[string, string]|null}  [vorne mit Strich, hinten] oder null
 */
export function trennen(wort, passt) {
  const stellen = trennstellen(wort);
  /* Von hinten: die längste Stelle nehmen, die noch passt — sonst bleibt
   * am Zeilenende unnötig viel Luft. */
  for (let i = stellen.length - 1; i >= 0; i--) {
    const vorne = wort.slice(0, stellen[i]) + '-';
    if (passt(vorne)) return [vorne, wort.slice(stellen[i])];
  }
  return null;
}
