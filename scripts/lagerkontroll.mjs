/**
 * Daglig kontroll av att varan finns i *rätt variant*.
 *
 * Prisroboten läser butikens pris. Den säger ingenting om huruvida skon finns
 * i storlek 41⅓ eller wedgen i rätt loft — och det är precis där raderna blir
 * fel: butiken har kvar sidan och priset, men inte den variant du behöver.
 *
 * Skriptet läser butikernas egna variantlistor, jämför med vad raden påstår,
 * och rättar lagerstatusen när den inte stämmer. Butiker vars variantlista
 * inte går att läsa maskinellt redovisas separat — de står kvar på handkoll.
 *
 *   node scripts/lagerkontroll.mjs            kontrollerar och rättar
 *   node scripts/lagerkontroll.mjs --torrkor  kontrollerar utan att skriva
 *   node scripts/lagerkontroll.mjs --allt     skriver ut varje rad, även oförändrade
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fetchHtml, closeBrowser } from "./hamta.mjs";
import { läsSida } from "./sidmodell.mjs";

const TORRKÖR = process.argv.includes("--torrkor");
const ALLT = process.argv.includes("--allt");
const IDAG = new Date().toISOString().slice(0, 10);
const KORT = IDAG.slice(8) + "/" + IDAG.slice(5, 7);

/* Vilken variant varje sida gäller. Skosidan handlar om en enda storlek;
   wedgesidan om ett loft per flik. */
const VARIANT = {
  "public/skor.html": () => ({ namn: "41⅓", test: n => /41[\s.,]*(?:1\s*\/\s*3|⅓)/.test(n) }),
  /* Wedgesidan gäller högerhänt med stålskaft. En vänsterhänt klubba i rätt
     loft är fel vara, och butikernas variantlistor blandar båda — därför
     räknas en variant bort så fort den säger vänster eller grafit. */
  "public/wedgar.html": rad => {
    const loft = (rad.grupp || "").replace(/^l/, "");
    const fel = /vänster|venstre|links?h|left|\bLH\b|grafit|graphite/i;
    return {
      namn: loft + "° högerhänt",
      test: n => !fel.test(n) && new RegExp(`(?:^|[^\\d])${loft}(?:[.,°\\s-]|$)`).test(n),
    };
  },
};

const rapport = { bekräftat: [], rättat: [], handkoll: [], miss: [] };

/* ---- avläsare per butiksplattform ------------------------------------- */

/** Shopify lämnar ut hela variantlistan på produktadressen + ".js". */
async function shopify(url) {
  const bas = url.split("?")[0].replace(/\/$/, "");
  const svar = await fetchHtml(bas + ".js", false);
  if (!svar?.html) return null;
  let data;
  try { data = JSON.parse(svar.html); } catch { return null; }
  if (!Array.isArray(data?.variants)) return null;
  return data.variants.map(v => ({
    namn: v.public_title || (v.options || []).join(" / ") || v.title || "",
    finns: v.available === true, lager: v.available === true,
  }));
}

/** Golf Brothers lägger varianterna i ett eget JSON-block på sidan. */
function golfBrothers(html) {
  const m = html.match(/id="gb-variants-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let data;
  try { data = JSON.parse(m[1]); } catch { return null; }
  const lista = Array.isArray(data) ? data : data.variants;
  if (!Array.isArray(lista)) return null;
  return lista.map(v => ({
    namn: v.title || v.name || v.variant || "",
    finns: v.available ?? v.inStock ?? (Number(v.stock ?? v.quantity ?? 0) > 0),
    lager: Number(v.stock ?? v.quantity ?? 0) > 0 || v.inStock === true,
  }));
}

/** Dormy lämnar ut hela variantlistan med saldo på sitt eget innehålls-API.
    Produktsidans sökväg är densamma, med /api/content framför. */
async function dormyApi(url) {
  const stig = new URL(url).pathname;
  const svar = await fetchHtml(new URL(url).origin + "/api/content" + stig, false);
  if (!svar?.html) return null;
  let data;
  try { data = JSON.parse(svar.html); } catch { return null; }
  if (!Array.isArray(data?.variants)) return null;
  return data.variants.map(v => ({
    namn: String(v.name || ""),
    finns: Number(v.inventoryQuantity) > 0,
    lager: Number(v.inventoryQuantity) > 0,
    antal: Number(v.inventoryQuantity),
  }));
}

/** Äldre inbäddad variantlista, kvar som reserv om API:t ändras. */
function dormy(html) {
  const träffar = [...html.matchAll(/\{"[^{}]*?"inventoryQuantity"\s*:\s*(-?\d+)[^{}]*?\}/g)];
  if (!träffar.length) return null;
  return träffar.map(t => {
    let v;
    try { v = JSON.parse(t[0]); } catch { return null; }
    const namn = v.selectorLabel || v.variantName || v.name || v.title || v.sku || "";
    const saldo = Number(v.inventoryQuantity);
    return { namn: String(namn), finns: saldo > 0 || v.isBuyable === true, lager: saldo > 0 };
  }).filter(Boolean);
}

/** Shop4Runners lägger varianterna i HTML-kodade x-data-attribut. Sidan
    innehåller även rekommenderade produkter med egna storlekslistor, så
    läsningen stannar vid första upprepade storlek — där tar varans egen
    lista slut och nästa produkts börjar. */
function shop4runners(html) {
  /* Hämtad som rå HTML är attributet kodat en gång; hämtad genom webbläsaren
     är det kodat en gång till. Två varv täcker båda. */
  const avkoda = t => t.replace(/&amp;/g, "&").replace(/&quot;/g, '"')
                       .replace(/&#x7B;/g, "{").replace(/&#x7D;/g, "}")
                       .replace(/&#x3A;/g, ":").replace(/&#x5B;/g, "[").replace(/&#x5D;/g, "]")
                       .replace(/&#x20;/g, " ").replace(/&#x5C;/g, "\\").replace(/&#x2F;/g, "/");
  const av = avkoda(avkoda(html));
  const träffar = [...av.matchAll(/\{"id":"\d+","label":"([^"]+)","products":\[[^\]]*\],"isInStock":(true|false)\}/g)];
  if (!träffar.length) return null;
  const ut = [];
  const sedda = new Set();
  for (const t of träffar) {
    const namn = t[1].replace(/\\/g, "");
    if (sedda.has(namn)) break;
    sedda.add(namn);
    ut.push({ namn, finns: t[2] === "true", lager: t[2] === "true" });
  }
  return ut;
}

/** Alltricks lägger storlek och saldo i data-attribut per artikelnummer. */
function alltricks(html) {
  const träffar = [...html.matchAll(/data-(\d+)-attribute-value="([^"]+)"/g)];
  if (!träffar.length) return null;
  return träffar.map(t => {
    const saldo = html.match(new RegExp(`data-${t[1]}-has-stock="(\\d+)"`));
    const antal = saldo ? Number(saldo[1]) : 0;
    return { namn: t[2], finns: antal > 0, lager: antal > 0, antal };
  });
}

/** Standardiserad variantlista i JSON-LD: ProductGroup med hasVariant. */
function jsonLd(html) {
  const block = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  const ut = [];
  const gå = nod => {
    if (!nod || typeof nod !== "object") return;
    if (Array.isArray(nod)) return nod.forEach(gå);
    if (Array.isArray(nod.hasVariant)) {
      for (const v of nod.hasVariant) {
        const namn = [v.size, v.name, v.sku].filter(Boolean).join(" ");
        const till = [].concat(v.offers || []).map(o => String(o.availability || "")).join(" ");
        if (namn) ut.push({
          namn: String(namn),
          finns: /InStock|LimitedAvailability|PreOrder|BackOrder/i.test(till),
          lager: /InStock|LimitedAvailability/i.test(till),
        });
      }
    }
    for (const v of Object.values(nod)) gå(v);
  };
  for (const b of block) { try { gå(JSON.parse(b[1])); } catch { /* trasig JSON-LD */ } }
  return ut.length ? ut : null;
}

/** Vilken avläsare som gäller för butiken, i tur och ordning. */
async function läsVarianter(url) {
  const värd = new URL(url).host;

  if (/golfexperten\.dk|shop4runners\.eu|asphaltgold\.com/.test(värd)) {
    const v = await shopify(url);
    if (v) return { varianter: v, källa: "Shopify-variantlista" };
  }

  if (/dormy\.com/.test(värd)) {
    const v = await dormyApi(url);
    if (v) return { varianter: v, källa: "Dormys lagersaldo" };
  }

  const svar = await fetchHtml(url);
  if (svar?.gone) return { borta: true };
  if (!svar?.html) return { fel: svar?.error || "inget svar" };

  if (/golfbrothers\.se/.test(värd)) {
    const v = golfBrothers(svar.html);
    if (v) return { varianter: v, källa: "butikens variantdata" };
  }
  if (/dormy\.com/.test(värd)) {
    const v = dormy(svar.html);
    if (v) return { varianter: v, källa: "butikens lagersaldo" };
  }
  if (/shop4runners\.eu/.test(värd)) {
    const v = shop4runners(svar.html);
    if (v) return { varianter: v, källa: "butikens variantdata" };
  }
  if (/alltricks\.fr/.test(värd)) {
    const v = alltricks(svar.html);
    if (v) return { varianter: v, källa: "butikens lagersaldo" };
  }
  const v = jsonLd(svar.html);
  if (v) return { varianter: v, källa: "JSON-LD" };

  /* Sista chansen: Shopify-adress som inte matchade på värdnamn. */
  const s = await shopify(url);
  if (s) return { varianter: s, källa: "Shopify-variantlista" };

  return { oläsbar: true };
}

/* ---- själva kontrollen -------------------------------------------------- */

function slutsåldEnligtRad(rad) {
  if (rad.taggKlass === "t-out") return true;
  return /slut|slutsåld|nicht verfügbar|utgått/i.test(rad.taggText || "");
}

async function kontrollera(fil) {
  const variantFör = VARIANT[fil];
  if (!variantFör) return;
  let text = readFileSync(fil, "utf8");
  let ändrad = false;

  for (const rad of läsSida(fil)) {
    if (!rad.url) continue;
    const v = variantFör(rad);
    const etikett = `${fil.replace("public/", "")} · ${rad.butik} · ${v.namn}`;

    let läst;
    try { läst = await läsVarianter(rad.url); }
    catch (err) { läst = { fel: err.message.slice(0, 60) }; }

    if (läst.borta) { rapport.miss.push(`${etikett} — sidan är borta (404), raden ska tas bort`); continue; }
    if (läst.fel) { rapport.handkoll.push(`${etikett} — gick inte att hämta: ${läst.fel}`); continue; }
    if (läst.oläsbar) { rapport.handkoll.push(`${etikett} — butiken visar ingen variantlista som går att läsa`); continue; }

    const träffar = läst.varianter.filter(x => v.test(x.namn));
    if (!träffar.length) {
      /* Varianten saknas helt i butikens lista. Står raden redan som slut är
         det samma besked, och då är den kontrollerad — inte oläsbar. */
      if (slutsåldEnligtRad(rad)) {
        if (ALLT) rapport.bekräftat.push(`${etikett} — butiken säljer inte varianten alls, raden säger slut (${läst.källa})`);
      } else {
        rapport.handkoll.push(`${etikett} — ${v.namn} finns inte i butikens variantlista (${läst.varianter.length} varianter lästa)`);
      }
      continue;
    }

    /* Tre lägen: på hyllan, går att beställa, eller inte att få alls. */
    const lager = träffar.some(x => x.lager);
    const finns = träffar.some(x => x.finns);
    const läge = lager ? "lager" : finns ? "beställning" : "slut";

    const sägerSlut = slutsåldEnligtRad(rad);
    const sägerBeställning = rad.taggKlass === "t-warn" || /beställ|order|dagar|vecko/i.test(rad.taggText || "");
    const sägerLager = !sägerSlut && !sägerBeställning;
    const stämmer = (läge === "slut" && sägerSlut)
                 || (läge === "beställning" && sägerBeställning)
                 || (läge === "lager" && sägerLager);

    if (stämmer) {
      if (ALLT) rapport.bekräftat.push(`${etikett} — ${läge}, stämmer med sidan (${läst.källa})`);
      continue;
    }

    /* Raden och butiken säger olika — rätta raden. */
    const nyTagg = {
      lager: `tag:["t-ok","i lager · kontrollerat ${KORT}"]`,
      beställning: `tag:["t-warn","beställningsvara · kontrollerat ${KORT}"]`,
      slut: `tag:["t-out","slut i ${v.namn} · kontrollerat ${KORT}"]`,
    }[läge];
    const ny = rad.text.match(/tag:\s*\[[^\]]*\]/)
      ? rad.text.replace(/tag:\s*\[[^\]]*\]/, nyTagg)
      : null;

    if (ny) {
      text = text.replace(rad.text, ny);
      ändrad = true;
      rapport.rättat.push(`${etikett} — sidan sa "${rad.taggText}", butiken säger ${läge} (${läst.källa})`);
    } else {
      /* Skosidan bär sin status i dom-texten och i listan över slutsålda
         butiker — att flytta en rad dit är ett redaktionellt beslut. */
      rapport.miss.push(`${etikett} — butiken säger ${läge}, raden säger "${rad.taggText || rad.spec}". Rätta för hand.`);
    }
  }

  if (ändrad && !TORRKÖR) writeFileSync(fil, text);
}

for (const fil of Object.keys(VARIANT)) await kontrollera(fil);
await closeBrowser();

const skriv = (rubrik, rader) => {
  if (!rader.length) return;
  console.log(`\n${rubrik}`);
  for (const r of rader) console.log("  - " + r);
};

console.log(TORRKÖR ? "LAGERKONTROLL (torrkörning, inget skrivs)" : "LAGERKONTROLL");
skriv("RÄTTAT AUTOMATISKT:", rapport.rättat);
skriv("KRÄVER HANDPÅLÄGGNING:", rapport.miss);
skriv("GÅR INTE ATT KONTROLLERA MASKINELLT:", rapport.handkoll);
skriv("BEKRÄFTAT:", rapport.bekräftat);
console.log(`\n${rapport.rättat.length} rättade, ${rapport.miss.length} för hand, ${rapport.handkoll.length} oläsbara. Kontroll gjord ${IDAG}.`);
