/**
 * Läser ut raderna ur sidornas datablock utan att köra deras JavaScript.
 *
 * Sidorna lagrar sina rader som objektliteraler i ett <script>-block. Den här
 * modulen plockar ut en rad per textrad i filen — det är så datan är skriven,
 * en rad per butik — och ger tillbaka pris, lagerstatus, kampanj och vilken
 * grupp raden hör till. Både nattroboten och granskningen använder den, så att
 * de ser sidorna likadant.
 */
import { readFileSync } from "node:fs";

/** Rader vars tagg börjar så här går inte att köpa och räknas aldrig som billigast. */
const EJ_KÖPBAR = ["t-out"];

/** En rad i en konfigurationsbaserad sida (datorer, galaxybook, golf, wedgar). */
function läsKonfigSida(text) {
  const rader = text.split("\n");
  const ut = [];
  let grupp = null;
  let alt = false;

  for (let i = 0; i < rader.length; i++) {
    const rad = rader[i];

    const nyGrupp = rad.match(/\bid:"([^"]+)"/);
    if (nyGrupp) { grupp = nyGrupp[1]; alt = false; }
    if (/\baltOffers\s*:/.test(rad)) alt = true;
    if (/^\s*offers\s*:/.test(rad)) alt = false;

    if (!/\bshop:"/.test(rad)) continue;
    const pris = rad.match(/\bprice:\s*(\d+(?:\.\d+)?)/);
    const tagg = rad.match(/\btag:\s*\[\s*"([^"]*)"\s*,\s*"([^"]*)"/);
    ut.push({
      fil: null, radnr: i + 1, grupp, alt,
      butik: (rad.match(/\bshop:"([^"]+)"/) || [, ""])[1],
      spec: (rad.match(/\bspec:\s*['"]([^'"]*)['"]/) || [, ""])[1],
      pris: pris ? Number(pris[1]) : null,
      orig: rad.match(/\borig:\s*(\d+)/) ? Number(rad.match(/\borig:\s*(\d+)/)[1]) : null,
      camp: (rad.match(/\bcamp:"([^"]*)"/) || [, null])[1],
      taggKlass: tagg ? tagg[1] : null,
      taggText: tagg ? tagg[2] : null,
      url: (rad.match(/\burl:"([^"]+)"/) || [, null])[1],
      text: rad,
    });
  }
  return ut;
}

/** Skosidan har en platt lista där varje rad bär sin modell. */
function läsSkoSida(text) {
  const rader = text.split("\n");
  const ut = [];
  for (let i = 0; i < rader.length; i++) {
    const rad = rader[i];
    if (!/\bmodel:"/.test(rad) || !/\burl:"/.test(rad)) continue;
    const sek = rad.match(/\bpriceSek:\s*(\d+(?:\.\d+)?)/);
    const eur = rad.match(/\bpriceEur:\s*(\d+(?:\.\d+)?)/);
    const gbp = rad.match(/\bpriceGbp:\s*(\d+(?:\.\d+)?)/);
    ut.push({
      fil: null, radnr: i + 1,
      grupp: (rad.match(/\bmodel:"([^"]+)"/) || [, null])[1],
      alt: false,
      butik: (rad.match(/\bname:"([^"]+)"/) || [, ""])[1],
      spec: (rad.match(/\bdom:"([^"]*)"/) || [, ""])[1],
      pris: sek ? Number(sek[1]) : null,
      prisEur: eur ? Number(eur[1]) : null,
      prisGbp: gbp ? Number(gbp[1]) : null,
      orig: null,
      camp: (rad.match(/\bcamp:"([^"]*)"/) || [, null])[1],
      taggKlass: null,
      taggText: (rad.match(/\bdom:"[^"·]*·\s*([^"]*)"/) || [, ""])[1],
      url: (rad.match(/\burl:"([^"]+)"/) || [, null])[1],
      text: rad,
    });
  }
  return ut;
}

/** Skosidan lagrar euro och pund; startsidan jämför i kronor. */
export const KURS = { EUR: 11.232, GBP: 13.452 };

export function prisISek(rad) {
  if (rad.pris != null) return rad.pris;
  if (rad.prisEur != null) return Math.round(rad.prisEur * KURS.EUR);
  if (rad.prisGbp != null) return Math.round(rad.prisGbp * KURS.GBP);
  return null;
}

export function läsSida(fil) {
  const text = readFileSync(fil, "utf8");
  const rader = fil.includes("skor.html") ? läsSkoSida(text) : läsKonfigSida(text);
  for (const r of rader) r.fil = fil;
  return rader;
}

/** Går varan att köpa i dag? Slutsålda rader ska aldrig bli "billigast". */
export function köpbar(rad) {
  if (prisISek(rad) == null) return false;
  if (rad.taggKlass && EJ_KÖPBAR.includes(rad.taggKlass)) return false;
  if (/slutsåld|slut i|nicht verfügbar|utgått/i.test(rad.taggText || "")) return false;
  return true;
}

/** Lägsta köpbara pris i en grupp, i kronor. */
export function billigast(rader, filter) {
  const kandidater = rader.filter(filter).filter(köpbar).map(prisISek);
  return kandidater.length ? Math.min(...kandidater) : null;
}

/* sv-SE skiljer tusental med tunt mellanslag; sidorna är skrivna med vanligt. */
export const kr = n => n.toLocaleString("sv-SE").replace(/ | /g, " ") + " kr";
