/**
 * Hämtar butikssidor — delas av prisuppdateringen och lagerkontrollen.
 *
 * Flera butiker svarar 403/429 på en naken fetch, och några kräver en riktig
 * webbläsare. Logiken ligger här så att båda skripten ser butikerna likadant.
 */

export const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

/* Flera butiker svarar 403/429 på en naken fetch men släpper igenom en begäran som
   ser ut att komma från Chrome. Hela uppsättningen headers behövs — utan sec-fetch
   och sec-ch-ua blockerar t.ex. XXL, Intersport och NJGolf. */
export const HEADERS = {
  "user-agent": UA,
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "sv-SE,sv;q=0.9,en-US;q=0.8,en;q=0.7",
  "sec-ch-ua": '"Chromium";v="141", "Not=A?Brand";v="24", "Google Chrome";v="141"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
};

/* Butiker bakom brandvägg som kräver en riktig webbläsare (Playwright). */
export const NEEDS_BROWSER = [/elgiganten\.se/, /inet\.se/, /proshop\.se/, /alltricks\.fr/, /asphaltgold\.com/];

const lastHit = new Map();
let browser = null;

/* Butikerna svarar 429 om man hämtar för snabbt — en paus per domän räcker. */
export async function pace(url) {
  const host = new URL(url).host;
  const wait = 4000 - (Date.now() - (lastHit.get(host) || 0));
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastHit.set(host, Date.now());
}

/* Startas bara om någon rad behöver den, och återanvänds sedan. */
export async function getBrowser() {
  if (browser === null) {
    try {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ args: ["--disable-blink-features=AutomationControlled"] });
    } catch (err) {
      browser = false;
      console.error("Playwright saknas eller gick inte att starta: " + err.message);
    }
  }
  return browser;
}

export async function fetchViaBrowser(url) {
  const b = await getBrowser();
  if (!b) return { error: "ingen webbläsare tillgänglig" };
  let page;
  try {
    const ctx = await b.newContext({ userAgent: UA, locale: "sv-SE", viewport: { width: 1440, height: 900 } });
    page = await ctx.newPage();
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    if (res && (res.status() === 404 || res.status() === 410)) return { gone: true };
    await page.waitForTimeout(2500);
    return { html: await page.content(), via: "webbläsare" };
  } catch (err) {
    return { error: "webbläsare: " + err.message.split("\n")[0].slice(0, 60) };
  } finally {
    if (page) await page.context().close().catch(() => {});
  }
}

export async function fetchHtml(url, allowBrowser = true) {
  if (allowBrowser && NEEDS_BROWSER.some(re => re.test(url))) return fetchViaBrowser(url);
  await pace(url);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, redirect: "follow", signal: AbortSignal.timeout(25000) });
      if (res.status === 404 || res.status === 410) return { gone: true };
      if (!res.ok) throw new Error("HTTP " + res.status);
      return { html: await res.text(), finalUrl: res.url };
    } catch (err) {
      /* Sista utvägen för en blockerad sida är en riktig webbläsare. */
      if (attempt === 2) return allowBrowser ? await fetchViaBrowser(url) : { error: err.message };
      await new Promise(r => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
}


export async function closeBrowser() {
  if (browser) await browser.close().catch(() => {});
}
