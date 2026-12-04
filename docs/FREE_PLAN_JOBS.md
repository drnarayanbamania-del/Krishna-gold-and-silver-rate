# Free plan par scheduled jobs (bina Blaze)

Cloud Functions (scheduled ya callable) **Blaze plan** ke bina deploy nahi hote —
Spark plan par `firebase deploy --only functions` ye error deta hai:

```
Error: Your project krishna-golds must be on the Blaze (pay-as-you-go) plan…
Required API artifactregistry.googleapis.com can't be enabled until the upgrade is complete.
```

Isliye ye repo jobs ko **GitHub Actions** se chalata hai. Code wahi hai jo Cloud
Functions chalate the: `functions/jobs.js` ke functions. Do runner hain, ek hi
implementation:

| Job | Kya likhta hai | Schedule (IST) | Cloud Functions | Free plan |
| --- | --- | --- | --- | --- |
| `video` | `appContent/goldVideo` (`source: auto`, thumbnail ke saath) | roz 07:00 | `refreshGoldVideo` | `.github/workflows/scheduled-jobs.yml` |
| `forecast` | `rateForecasts/latest` (3–7 din outlook + Hindi reasons) | har 6 ghante | `rateForecastJob` | wahi workflow |
| `monitor` | `rateMonitorLogs` (freshness + alerts) | har 2 ghante | `rateFreshnessMonitor` | wahi workflow |
| `rates` | `publicRates/current` + `rateHistory/{date}_{session}` (IBJA board) | roz 12:45 aur 18:45 | _nahi_ | wahi workflow |

Rate board ke do raste hain: **automatic IBJA job** (neeche) aur **manual board**
(neeche wala `rates.json` rasta, jab apne Indore numbers daalne hon). Manual raste ke liye
repo root mein committed **`rates.json` template** hai (ids `gold999` … `silver999`,
prices `0`); usme asli numbers aur publish wale din ki IST `rateDate` bharein, phir:

- **Actions → Publish rate board → Run workflow** — pehle `dry_run` ✅ se validate
  (kuch likha nahi jayega), phir uncheck karke asli publish. Ek hi transaction mein
  `publicRates/current`, `rateHistory/{rateDate}_{session}` aur `adminAuditLogs`
  likhta hai; validation wahi jo `publishRates` callable mein hai. Workflow:
  `.github/workflows/publish-rates.yml`, steps detail mein
  [Firestore seed script](FIRESTORE_SEED.md#pehla-rate-board-publish-karna).
- Laptop par credentials ho to local barabar ka rasta (repo root se):
  `cd functions && npm run seed:rates -- --file ../rates.json --dry-run`, phir bina
  `--dry-run`.

Same `date + session` ka board dobara publish nahi hota, isliye ek baar numbers check
karke chalayein. App rates sirf Firestore se padhti hai (snapshot listener), isliye
board likhte hi APK rebuild ke bina cards update ho jate hain.

## Automatic IBJA board — `metals.dev` (roz 12:45 aur 18:45 IST)

`rates` job IBJA ka benchmark board khud publish karta hai. Source: metals.dev ka
`authority=ibja` endpoint (IBJA — India Bullion and Jewellers Association; wahi benchmark
jo gold loan/bank software use karte hain). Free plan mein **100 requests/month** milti hain
– din ke 2 fetch mahine mein ~62, isliye limit ke andar rehta hai. Code:
`functions/metalsDevRates.js` (fetch + parse) aur `functions/jobs.js` ka
`runRatesPublish`.

Setup (ek baar):

1. [metals.dev](https://metals.dev/pricing) par free account → API key (card nahi lagta).
2. GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**:
   naam **`METALS_DEV_API_KEY`**. Key chat/code mein kabhi na rakhein.
3. Pehle **dry-run** dekhein: **Actions → Scheduled jobs → Run workflow**, `job` = `rates`,
   `dry_run` = ✅. Ye sirf feed fetch karta hai, board print karta hai, kuch likhta nahi —
   aur ise Firestore credentials ki bhi zaroorat nahi. Log ki pehli line response ke
   **sirf rate key names** batati hai (`metals.dev returned N rate key(s): …`, bina values
   aur bina API key) — isse turant pata chalta hai ki parser ke expected naam sahi hain ya
   nahi; mismatch ho to wahi line dikhati hai feed ne kaunse naam bheje.

Kya likhta hai: 6 rows — `gold999`, `gold995`, `gold916`, `gold750`, `gold585` (₹/10g) aur
`silver999` (₹/kg), session `AM` ya `PM`. IBJA ek hi benchmark value deta hai, isliye
**BUY = SELL = IBJA rate** (koi spread nahi banaya jata). Jin purities ke liye feed
alag number nahi deta, wo 999 se purity ratio se derive hoti hain aur record mein
`derivedPurities` list ho jati hain; record par `basis: "ibja"` bhi rehta hai.

Skip kab hota hai (kuch likha nahi jata, app purana board `● STALE` dikhata rehta hai):

- **Weekend** — IBJA Sat/Sun publish nahi karta, isliye cron shanivar/ravivar ko skip.
- **Holiday / session abhi nahi aaya** — feed ka apna `timestamp` aaj (IST) ka nahi hai to
  skip; kal ka number aaj ka bata kar publish nahi hota.
- **AM value hai 15:00 IST ke baad** — aisa board app turant stale dikhata, isliye publish
  nahi karte. Session sirf clock se nahi tay hota: agar feed `_am`/`_pm` keys nahi deta
  (sirf `ibja_gold`/`ibja_silver`), to payload ke **apne `timestamp`** se dekha jata hai —
  ~17:00 IST ke PM poll se pehle ka number AM maana jata hai. Isliye 18:45 wala run subah
  ka number "PM" bol kar LIVE nahi dikha sakta; timestamp padha na ja sake to bhi AM hi maana
  jata hai (yaani PM board publish nahi hota).
- Key missing → **skip**, koi guessed/derived rate nahi.

Limits: session ki taareekh+session dobara publish nahi hoti (validator), isliye 12:45 wala
run PM board nahi likh sakta. Free plan ki 100 requests khatam ho jayein to job fail hoga
(workflow red) — `systemJobs/latest.rates` mein error dikh jayega; tab tak app purana board
dikhata hai. Zyada chahiye to metals.dev Copper ($1.79/month, 2,000 requests).

**Indore vs IBJA:** ye India-wide benchmark hai. Indore Sarafa ka apna local rate isse
thoda alag ho sakta hai — us case mein manual `rates.json` rasta use karein ya local
premium pehle tay karein; job khud koi premium nahi jodta.

## Cron chal raha hai ya nahi — `systemJobs/latest`

Har job ke baad `runJob.js` ek chhota status merge karta hai, doc **`systemJobs/latest`**:

```json
{
  "forecast": {
    "status": "ok",                 // ok | skipped | failed
    "ranAt": "Timestamp",
    "finishedAt": "Timestamp",
    "durationMs": 4310,
    "result": { "status": "no_published_rates", "boardsRead": 0 },
    "error": null,                  // failed par asli message (500 chars tak)
    "target": "github-actions"      // ya "cli" (local `npm run job:*`)
  },
  "video": { /* ... */ },
  "monitor": { /* ... */ },
  "rates": { /* ... */ },          // automatic IBJA publish
  "updatedAt": "Timestamp"
}
```

Isse ek hi jagah dikh jaata hai ki cron sach mein chal raha hai: `ranAt` refresh ho raha
hona chahiye, aur koi bhi chup-chaap fail hua job `status: "failed"` + `error` ke saath
wahan dikhega (GitHub Actions ka run bhi fail dikhega, par Firestore entry tab bhi banti
hai jab workflow poori tarah nahi gira).

Console: Firestore → `systemJobs` → `latest`. Job ka naam hi field hai (`video` /
`forecast` / `monitor`), isliye app ko `systemJobs` padhne ki zaroorat nahi — ye sirf
admin ke liye hai.

## Setup (ek baar)

1. **Service-account key** — Firebase console → Project settings → Service accounts
   → *Generate new private key*. JSON file download hogi (isse Firestore likhne ka
   access milta hai).
2. GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**
   - `FIREBASE_SERVICE_ACCOUNT` = us JSON file ka **poora content**
3. Optional secrets/variables (jo bhi feature chahiye):
   - `YOUTUBE_API_KEY` (secret) — video refresh ke liye zaroori, warna job skip hota hai
   - `YOUTUBE_MIN_VIEWS` (variable, default `5000`)
   - `YOUTUBE_ALLOWED_CHANNELS` (variable, comma separated ids/`@handles`)
   - `ALERT_WEBHOOK_URL` (secret) + `ALERT_WEBHOOK_CHANNEL`/`ALERT_WEBHOOK_TOKEN` (optional)
   - `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` — Hindi AI commentary (optional)
4. **Actions** tab → *Scheduled jobs* → **Run workflow** se ek baar test run karein
   (`job: all`), taaki secret aur permissions confirm ho jayein.

## Local run (same code, apne laptop se)

```bash
cd functions
npm install
FIREBASE_SERVICE_ACCOUNT="$(cat ../serviceAccountKey.json)" node scripts/runJob.js all
# ya: node scripts/runJob.js video --key ../serviceAccountKey.json
```

`node scripts/runJob.js --help` se options dekhein. Har job dobara chalane par bhi
safe hai (video manual pin ko nahi chhedta, forecast overwrite karta hai, monitor
ek din mein ek hi alert bhejta hai).

## Free plan ki limits (jaan lena zaroori)

- GitHub Actions cron **exact time par nahi chalta** — 5–20 min late ho sakta hai.
  Rate freshness alert ke liye ye theek hai; second-level timing chahiye to Blaze.
- Private repo par monthly free minutes (2,000) lagte hain. Ye schedule ~500
  minute/month leta hai (monitor 12×/din, forecast 4×/din, video 1×/din).
- 60 din tak repo par koi activity na ho to GitHub scheduled workflows **band kar
  deta hai** — ek manual run ya commit se wapas chalu hote hain.
- Workflow run tab hi kaam karta hai jab `FIREBASE_SERVICE_ACCOUNT` secret maujood
  ho; warna wo saaf error ke saath fail hota hai (chup-chaap skip nahi karta).

## Blaze par shift karna ho to

Blaze enable karne ke baad:

```bash
npx -y firebase-tools@latest deploy --only functions
```

Cloud Functions schedules apne aap chalu ho jayenge (same `jobs.js`). Us waqt
`scheduled-jobs.yml` ko disable kar dein (Actions → workflow → ⋯ → Disable), warna
dono jagah se job chalega — duplicate writes nahi honge, par log do jagah aayenge.
