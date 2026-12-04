# Firestore seed script

`functions/scripts/seedFirestore.js` un documents ko bharta hai jo app aur scheduled
functions padhte hain — Android app ya callable invoke kiye bina. Ye script server
credentials se chalta hai, isliye **kabhi app ke andar nahi** jata.

## Kya likhta hai

| Command | Documents |
| --- | --- |
| `video` | `appContent/goldVideo` — `title`, `url`, `videoId`, `thumbnailUrl`, `source`, `updatedAt` |
| `rates` | `publicRates/current` + `rateHistory/{rateDate}_{session}` + `adminAuditLogs` (ek transaction mein) |
| `status` | kuch likhta nahi — `publicRates/current`, latest `rateHistory` aur `appContent/goldVideo` print karta hai |

## Credentials

1. Firebase console → **Project settings** → **Service accounts** → **Generate new private key**.
2. File ko repo root mein `serviceAccountKey.json` naam se rakhein (git-ignored) **ya**
   path `--key` se dein **ya** `GOOGLE_APPLICATION_CREDENTIALS` set karein.
3. `cd functions && npm install` (firebase-admin isi se aata hai).

Bina credentials ke sirf `--dry-run` chalta hai — kuch bhi write nahi hota.

## Video pin karna

```bash
cd functions
node scripts/seedFirestore.js video \
  --url "https://www.youtube.com/watch?v=pzqooWfIhM4" \
  --title "गोल्ड प्राइस प्रेडिक्शन · एक्सपर्ट का अनुमान" \
  --dry-run          # pehle dekho, phir bina --dry-run chalao
```

- `thumbnailUrl` na dein to `https://img.youtube.com/vi/<id>/mqdefault.jpg` khud ban jata hai.
- `source` default **`manual`** hai, isliye daily `refreshGoldVideo` is doc ko overwrite
  nahi karega. Auto-trending wapas chahiye to `--source auto` dein.
- Sirf `youtube.com/watch`, `m.youtube.com`, `music.youtube.com` aur `youtu.be` ke
  **https** links accept hote hain.

## Pehla rate board publish karna

Repo root mein **`rates.json` ka template pehle se maujood hai** — nayi file banane ki
zaroorat nahi, usi ko edit karna hai. Usme app ke chhah rows (`gold999`, `gold995`,
`gold916`, `gold750`, `gold585`, `silver999`) hain aur har price `0` hai, kyunki script
koi price nahi banata:

```json
{
  "rateDate": "2026-12-04",
  "session": "PM",
  "rates": [
    { "id": "gold999",   "name": "Gold 999",   "buy": 0, "sell": 0, "unit": "₹/10g" },
    { "id": "silver999", "name": "Silver 999", "buy": 0, "sell": 0, "unit": "₹/kg" }
  ]
}
```

**`rateDate` publish wale din ki IST date par set karein.** Template ki date sirf ek
placeholder hai — usse badalna zaroori hai, warna board purani date ka banta hai aur app
`● STALE` dikhata hai (future date ho to validator reject kar deta hai).

Edit GitHub par seedha ho sakta hai: repo → `rates.json` → pencil (Edit) → har row ke
`buy`/`sell` mein asli Indore numbers (0 nahi — script reject karta hai), `rateDate` update
→ *Commit changes* (`main` branch).

Laptop par credentials hain to local se bhi:

```bash
cd functions
node scripts/seedFirestore.js rates --file ../rates.json --dry-run
node scripts/seedFirestore.js rates --file ../rates.json
```

Validation wahi hai jo `publishRates` callable mein hai (`functions/rateValidation.js`):
asli date, future date nahi, `AM`/`PM`/`FULL_DAY`, 1–20 rows, unique id, positive price,
unit `₹/10g` ya `₹/kg`; same date+session dobara publish nahi hota aur purana board naye
ko overwrite nahi karta. Zero price wala template jaan-boojh kar fail hota hai, isliye
placeholder numbers galti se publish nahi ho sakte.

## GitHub Actions se seed karna (free plan)

Free (Spark) plan par `publishRates` callable deploy nahi hota, aur laptop par
credentials rakhna optional hona chahiye. Isliye ek manual workflow hai:
`.github/workflows/publish-rates.yml`.

1. Repo root ke **`rates.json`** mein asli numbers aur publish wale din ki IST `rateDate`
   daalein, aur `main` par commit karein (shape upar wala hi hai — asli numbers, 0 nahi).
2. GitHub repo → **Actions** → **Publish rate board** → **Run workflow**:
   - `file` = `rates.json` (default)
   - `dry_run` = ✅ pehle sirf validate karein — summary mein rows, `rateDate`, `session`
     aur `{rateDate}_{session}` doc id dikhega, kuch likha nahi jayega
   - `dry_run` uncheck karke dobara chalayein = asli publish
3. Workflow pehle **validate** karta hai (bina credentials, kuch likhe bina), secret
   check karta hai, phir script chala kar board publish karta hai aur output job
   summary mein dikhata hai.

Zaroori secret: **`FIREBASE_SERVICE_ACCOUNT`** (service-account JSON ka poora content).
Workflow usse runner ke temp folder mein rakhta hai aur last step mein delete kar deta
hai — key repo mein kabhi nahi aati. Validation fail (future date, zero price,
duplicate id, galat session) ya same date+session ka board pehle se maujood ho to kuch
nahi likha jata aur workflow fail dikhata hai.

### Gold video pin karna (laptop ke bina)

`.github/workflows/pin-video.yml` — Actions → **Pin gold video** → **Run workflow**:

- `url` (required) — YouTube watch ya `youtu.be/ID` link
- `title`, `thumbnail` (optional) — khaali chhodein to default title aur video ki
  apni `mqdefault.jpg`
- `dry_run` — ✅ sirf validate

Ye `appContent/goldVideo` ko `source: "manual"` ke saath likhta hai, isliye daily
`refreshGoldVideo` job isse overwrite nahi karega (pin ka matlab yahi hai). `updatedAt`
server timestamp hota hai aur app apne snapshot listener se turant naya card dikhati
hai — APK rebuild ki zaroorat nahi. Same `FIREBASE_SERVICE_ACCOUNT` secret chahiye,
key runner ke temp folder se last step mein delete ho jati hai. Galat/gair-YouTube link
par workflow validation step mein hi fail hota hai, kuch likha nahi jata.

## Status dekhna

```bash
node scripts/seedFirestore.js status
```

## Tests

`cd functions && npm test` — `functions/test/seedScript.test.js` argument parsing,
URL validation, dry-run output aur galat rates file (zero price, duplicate id, galat
session) reject hone ki assertions chalata hai, bina Firestore ya network ke.
