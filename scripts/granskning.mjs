/**
 * Daglig granskning av sidorna — kontrollerar det nattroboten inte ser.
 *
 * Roboten läser om priset hos butiken varje natt. Den säger ingenting om
 * texten runt priset, och det är där sidorna åldras: en kampanj som tagit
 * slut, ett ordinariepris som är samma som priset, en siffra på startsidan
 * som inte längre stämmer med undersidan den pekar på.
 *
 * Den här granskningen rättar sådant automatiskt och rapporterar vad den
 * gjorde. Körs direkt efter prisuppdateringen i samma nattjobb.
 *
 *   node scripts/granskning.mjs            rättar och rapporterar
 *   node scripts/granskning.mjs --torrkor  rapporterar utan att skriva
 */
import { readFileSync, writeFileSync } from "node:fs";
import { läsSida, billigast, köpbar, prisISek, kr } from "./sidmodell.mjs";

const TORRKÖR = process.argv.includes("--torrkor");
const IDAG = new Date();
const SIDOR = ["public/skor.html", "public/datorer.html"];

/* Kampanjord som bara gäller en viss vecka på året. Efter den veckan är
   ordet fel även om rabatten finns kvar. */
const SÄSONGSORD = /\b(black week|black friday|black month|cyber monday|cyber week|mellandagsrea|julrea)\b/i;
const MÅNADER = { jan: 1, feb: 2, mar: 3, apr: 4, maj: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, nov: 11, dec: 12 };

const rapport = { rättat: [], kvar: [], startsida: [] };

/** Hittar ett slutdatum i en text och säger om det har passerat. */
function utgånget(text) {
  if (!text) return null;
  let d = null, m = null;
  const siffror = text.match(/t\.o\.m\.?\s*(\d{1,2})\s*\/\s*(\d{1,2})/i);
  if (siffror) { d = +siffror[1]; m = +siffror[2]; }
  if (!d) {
    const ord = text.match(/t\.o\.m\.?\s*(?:måndag |tisdag |onsdag |torsdag |fredag |lördag |söndag )?(\d{1,2})\s*(jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)/i);
    if (ord) { d = +ord[1]; m = MÅNADER[ord[2].toLowerCase()]; }
  }
  if (!d || !m) return null;

  let slut = new Date(IDAG.getFullYear(), m - 1, d, 23, 59);
  /* Ett datum långt fram i tiden är i praktiken förra årets kampanj. */
  if (slut - IDAG > 60 * 864e5) slut = new Date(IDAG.getFullYear() - 1, m - 1, d, 23, 59);
  return slut < IDAG ? `${d}/${m}` : null;
}

/** Tar bort en klausul ur en punktseparerad spec-text. */
function utanKlausul(spec, träff) {
  const delar = spec.split("·").map(s => s.trim());
  const kvar = delar.filter(s => !s.includes(träff));
  return kvar.join(" · ");
}

function granskaSida(fil) {
  let text = readFileSync(fil, "utf8");
  const rader = läsSida(fil);
  let ändrad = false;

  for (const rad of rader) {
    const etikett = `${fil.replace("public/", "")} · ${rad.butik}`;
    let ny = rad.text;

    /* 1. Kampanj vars slutdatum har passerat. */
    const slutCamp = utgånget(rad.camp);
    if (slutCamp) {
      ny = ny.replace(/,?\s*camp:"[^"]*"/, "");
      rapport.rättat.push(`${etikett} — kampanjen gick ut ${slutCamp}, etiketten borttagen`);
    }

    /* 2. Kampanjklausul i specen vars datum har passerat. */
    const slutSpec = utgånget(rad.spec);
    if (slutSpec) {
      const träff = rad.spec.split("·").map(s => s.trim()).find(s => /t\.o\.m/i.test(s));
      if (träff) {
        const nySpec = utanKlausul(rad.spec, träff);
        ny = ny.replace(rad.spec, nySpec);
        rapport.rättat.push(`${etikett} — "${träff}" gick ut ${slutSpec}, texten borttagen`);
      }
    }

    /* 3. Ordinariepriset är inte längre högre än priset — kampanjen är slut. */
    if (rad.orig != null && rad.pris != null && rad.pris >= rad.orig) {
      ny = ny.replace(/,?\s*orig:\s*\d+/, "").replace(/,?\s*camp:"[^"]*"/, "");
      rapport.rättat.push(`${etikett} — priset ${kr(rad.pris)} har nått ordinarie ${kr(rad.orig)}, kampanjen borttagen`);
    }

    /* 4. Ordinariepris som text ("ord 17 990 kr") och priset har kommit ikapp. */
    const origText = rad.text.match(/orig:"[^"]*?([\d\s]{4,})\s*kr"/);
    if (origText && rad.pris != null) {
      const origTal = Number(origText[1].replace(/\s/g, ""));
      if (rad.pris >= origTal) {
        ny = ny.replace(/,?\s*orig:"[^"]*"/, "").replace(/,?\s*camp:"[^"]*"/, "");
        rapport.rättat.push(`${etikett} — priset ${kr(rad.pris)} har nått ordinarie ${kr(origTal)}, kampanjen borttagen`);
      }
    }

    /* 5. Säsongsord utanför sin säsong: behåll rabatten, byt ut namnet. */
    if (SÄSONGSORD.test(ny.match(/camp:"([^"]*)"/)?.[1] || "")) {
      const camp = ny.match(/camp:"([^"]*)"/)[1];
      const utanför = IDAG.getMonth() !== 10;   // kampanjveckorna ligger i november
      if (utanför) {
        const procent = rad.orig && rad.pris ? Math.round((1 - rad.pris / rad.orig) * 100) : null;
        const nyCamp = procent && procent > 0 ? `−${procent} %` : null;
        ny = nyCamp ? ny.replace(/camp:"[^"]*"/, `camp:"${nyCamp}"`) : ny.replace(/,?\s*camp:"[^"]*"/, "");
        rapport.rättat.push(`${etikett} — "${camp}" gäller inte längre, ${nyCamp ? `ersatt med "${nyCamp}"` : "borttagen"}`);
      }
    }

    if (ny !== rad.text) { text = text.replace(rad.text, ny); ändrad = true; }
  }

  /* Kampanjord i löpande text går inte att rätta automatiskt — de rapporteras.
     En text som berättar att kampanjen är slut nämner den förstås också, och
     den ska inte larma. */
  const DÅTID = /\b(gick (ut|tillbaka|över)|är (över|borta|slut)|tog slut|har (gått|löpt) ut|upphörde|slutade)\b/i;
  for (const m of text.matchAll(/(banner|note):"([^"]*)"/g)) {
    if (DÅTID.test(m[2])) continue;
    const slut = utgånget(m[2]);
    if (slut) rapport.kvar.push(`${fil.replace("public/", "")} · ${m[1]} — nämner en kampanj som gick ut ${slut}, skriv om texten`);
    else if (SÄSONGSORD.test(m[2]) && IDAG.getMonth() !== 10)
      rapport.kvar.push(`${fil.replace("public/", "")} · ${m[1]} — nämner ${m[2].match(SÄSONGSORD)[0]}, som är över`);
  }

  if (ändrad && !TORRKÖR) writeFileSync(fil, text);
  return ändrad;
}

/** Sidorna lovar läsaren att butikerna är genomgångna ett visst datum. Det
    löftet åldras, och ingen robot kan förnya det — men den kan påminna. */
function granskaKontrolldatum() {
  const GRÄNS = 21;
  for (const fil of [...SIDOR, "public/index.html"]) {
    const text = readFileSync(fil, "utf8");
    /* Både "kontrollerad", "kontrollerade" och "kontrollerat" förekommer i
       texterna — den första varianten ensam missade halva sidorna. */
    for (const m of text.matchAll(/(kontrollera[dt]e?|genomgångna|genomgång)\b[^.<"]{0,30}?(\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec))/gi)) {
      let datum;
      if (m[2].includes("-")) datum = new Date(m[2]);
      else {
        const [, d, mån] = m[2].match(/(\d{1,2})\s+(\w{3})/);
        datum = new Date(IDAG.getFullYear(), MÅNADER[mån.toLowerCase()] - 1, +d);
        if (datum - IDAG > 60 * 864e5) datum.setFullYear(IDAG.getFullYear() - 1);
      }
      const dagar = Math.round((IDAG - datum) / 864e5);
      if (dagar > GRÄNS)
        rapport.kvar.push(`${fil.replace("public/", "")} — lovar att butikerna är genomgångna ${m[2]}, det var ${dagar} dagar sedan`);
    }
  }
}

/** Startsidans siffror räknas om ur undersidorna de pekar på. */
function granskaStartsidan() {
  const modeller = {};
  for (const fil of SIDOR) modeller[fil.replace("public/", "").replace(".html", "")] = läsSida(fil);

  const värde = (nyckel) => {
    const [sida, grupp, sort] = nyckel.split(":");
    const rader = modeller[sida];
    if (!rader) return null;
    if (grupp === "*") return billigast(rader, r => sort !== "alt" ? !r.alt : r.alt);
    return billigast(rader, r => r.grupp === grupp && (sort === "alt" ? r.alt : !r.alt));
  };

  let text = readFileSync("public/index.html", "utf8");
  let ändrad = false;

  for (const m of [...text.matchAll(/data-sync="([^"]+)"[^>]*>([^<]*)</g)]) {
    const nytt = värde(m[1]);
    if (nytt == null) { rapport.kvar.push(`index.html · ${m[1]} — hittade ingen köpbar rad att räkna om från`); continue; }
    const visat = kr(nytt);
    if (visat !== m[2].trim()) {
      text = text.replace(m[0], m[0].replace(/>([^<]*)<$/, `>${visat}<`));
      ändrad = true;
      rapport.startsida.push(`index.html · ${m[1]} — ${m[2].trim() || "tomt"} → ${visat}`);
    }
  }

  if (ändrad && !TORRKÖR) writeFileSync("public/index.html", text);
  return ändrad;
}

for (const fil of SIDOR) granskaSida(fil);
granskaStartsidan();
granskaKontrolldatum();

const skriv = (rubrik, rader) => {
  if (!rader.length) return;
  console.log(`\n${rubrik}`);
  for (const r of rader) console.log("  - " + r);
};

console.log(TORRKÖR ? "GRANSKNING (torrkörning, inget skrivs)" : "GRANSKNING");
skriv("RÄTTAT AUTOMATISKT:", rapport.rättat);
skriv("STARTSIDAN RÄKNAD OM:", rapport.startsida);
skriv("KRÄVER ATT NÅGON SKRIVER OM TEXTEN:", rapport.kvar);
if (!rapport.rättat.length && !rapport.startsida.length && !rapport.kvar.length)
  console.log("\nInget att rätta. Sidorna stämmer med sina egna rader.");
console.log(`\nGranskning gjord ${IDAG.toISOString().slice(0, 10)}.`);
