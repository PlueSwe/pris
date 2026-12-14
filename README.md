# Fyndguiden — prisjämförelse (skor & Mac-datorer)

En statisk sajt som jämför priser på Hoka Clifton-löparskor och Apple Mac-datorer,
med leverans inom Sverige/EU. Deployas automatiskt till FTP en gång per dygn via GitHub Actions.

## Struktur

```
public/            ← själva sajten (det som laddas upp)
  index.html       ← startsida (front-end)
  skor.html        ← dashboard för löparskor
  datorer.html     ← jämförelse Mac-datorer
scripts/deploy.mjs ← manuell lokal FTP-deploy (npm run deploy)
.github/workflows/deploy.yml ← automatisk daglig deploy
.env.example       ← mall för lokala FTP-uppgifter
```

## 🔑 Steg 1 – Lägg in FTP-uppgifter som GitHub Secrets

Den automatiska deployen behöver dina FTP-uppgifter som **hemligheter** (de hamnar
aldrig i koden – viktigt eftersom repot är publikt). Lägg in dem själv, antingen via
GitHub-webben (**Settings → Secrets and variables → Actions → New repository secret**)
eller med `gh` i terminalen:

```bash
gh secret set FTP_SERVER    --repo PlueSwe/pris   # t.ex. ftp.dindomän.se
gh secret set FTP_USERNAME  --repo PlueSwe/pris
gh secret set FTP_PASSWORD  --repo PlueSwe/pris   # klistras in säkert, syns ej i historiken
```

Valfria inställningar (via **Variables**, inte Secrets — de är inte hemliga):

```bash
gh variable set FTP_SERVER_DIR --repo PlueSwe/pris --body "/public_html/"  # webbroten på servern
gh variable set FTP_PROTOCOL   --repo PlueSwe/pris --body "ftps"           # ftps eller ftp
```

> Om `FTP_SERVER_DIR`/`FTP_PROTOCOL` inte sätts används `./` respektive `ftps`.

## 🚀 Steg 2 – Deploy

- **Automatiskt:** sker vid varje push till `main` och dagligen 05:00 UTC.
- **Manuellt i GitHub:** fliken **Actions → Deploy till FTP → Run workflow**.
- **Manuellt från din dator:**
  ```bash
  cp .env.example .env   # fyll i dina uppgifter
  npm install
  npm run deploy
  ```

## Uppdatera priser

Priserna ligger i `<script>`-datan i sidorna under `public/`. Ändra värdena där,
committa och pusha – så deployas de vid nästa körning (eller kör det dagliga
jobbet manuellt).

## Den dagliga kontrollen

Nattjobbet (`.github/workflows/priser.yml`, 03:30 UTC) kör tre steg i ordning.
Varje steg kontrollerar något det föregående inte ser.

| Steg | Skript | Vad det kontrollerar | Vad det rättar |
|---|---|---|---|
| 1. Priser | `scripts/update-prices.mjs` | butikens pris för raden | priset, om ändringen är rimlig |
| 2. Lager | `scripts/lagerkontroll.mjs` | att varan finns i **rätt storlek/loft** | lagerstatusen på raden |
| 3. Granskning | `scripts/granskning.mjs` | texten runt priset och startsidans siffror | utgångna kampanjer, ordinariepriser, startsidan |

```bash
npm run kontroll        # alla tre, som i nattjobbet
npm run lagerkontroll   # bara variantkontrollen
npm run granskning      # bara textgranskningen
node scripts/lagerkontroll.mjs --torrkor --allt
node scripts/granskning.mjs --torrkor
```

### Varför tre steg

Ett rätt pris på fel vara är fortfarande fel. Prisroboten läser butikens
pris och kan inte se att skon är slut i 41⅓ eller att wedgen saknas i 52° —
sidan och priset finns kvar. Och ingen av dem märker att en kampanjetikett
som sa "t.o.m. 30/11" fortfarande står kvar i december.

**Steg 2** läser butikernas egna variantlistor (Shopify-variantdata, Golf
Brothers variantblock, Dormys lagersaldo, JSON-LD `hasVariant`) och jämför
med vad raden påstår. Säger butiken något annat än sidan rättas raden, och
ändringen hamnar i rapporten. Butiker vars variantlista inte går att läsa
maskinellt redovisas under **GÅR INTE ATT KONTROLLERA MASKINELLT** — de står
kvar på handkoll, och det är den listan som visar var sidan litar på en
människa.

**Steg 3** rättar bara sådant som går att härleda ur sidans egna rader:
ett slutdatum som passerat, ett ordinariepris som priset hunnit ikapp, ett
säsongsord utanför sin säsong (rabatten blir kvar, namnet byts mot procenten),
och startsidans siffror. Startsidans tal är märkta med
`data-sync="<sida>:<grupp>"` och räknas om ur undersidans billigaste köpbara
rad, så de kan inte glida isär. Löptext i banners rättas inte — den
rapporteras under **KRÄVER ATT NÅGON SKRIVER OM TEXTEN**.

Rapporten från alla tre steg ligger i körningens sammanfattning och sparas
som artefakt i 30 dagar.

Butiker som **inte** går att läsa per variant i dag, och alltså står på
handkoll: 21run, SportsShoes, HOKA:s egna butiker och All4Golf. All4Golf visar
sina loft med `data-cy="variant-label"`, men texten säger bara om loftet går
att välja i *någon* kombination — inte om just vår kombination finns, så den
läses medvetet inte automatiskt.

### Lägga till en butik i variantkontrollen

Avläsarna i `scripts/lagerkontroll.mjs` väljs på värdnamn. En ny butik på en
känd plattform räcker att lägga till i `läsVarianter`; en egen plattform
behöver en egen avläsare som ger tillbaka `[{namn, finns}]`. Lägg inte till en
butik utan att först ha sett variantlistan för hand — en felläst lista som
säger "i lager" är värre än ingen kontroll alls.

---
Byggd med hjälp av Claude Code. FTP-lösenord hanteras enbart av dig via GitHub Secrets / lokal `.env`.
