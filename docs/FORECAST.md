# 3–7 दिन का AI अनुमान (rate forecast)

App ke Rates tab par "AI अनुमान · अगले 3–7 दिन" card. Document `rateForecasts/latest`
se aata hai, jise `rateForecastJob` scheduled function har 6 ghante mein likhta hai.
Card mein har metal ke 3 din / 7 din boxes, uske neeche **SOURCE** heading ke saath
Hindi reasons, aur sabse neeche market-risk note hota hai ("अनुमान बाज़ार जोखिम पर
आधारित है, भाव बदल सकते हैं, KRISHNA Gold & Silver गारंटी नहीं देता").

## Numbers kahan se aate hain

Koi bhi number model nahi banata. Sab kuch code mein calculate hota hai
(`functions/forecast.js`), aur har sentence asli data ka number dikhata hai:

1. **Shop trend (60%)** — `rateHistory` ke published boards se, har business date
   ka ek buy rate (us date ka latest session jeetta hai). Last 10 din par linear
   regression → % per day.
2. **International trend (40%)** — COMEX gold (`GC=F`) ya silver (`SI=F`) ka daily
   drift + USD/INR ka drift. Rupee kamzor ho to Indian rate upar.
3. Dono cap: ±0.5% per day. Volatility = shop ke daily returns ka standard
   deviation (na ho to metal ki volatility), floor 0.15%, cap 2%.
4. **7 din ka range** = mid × exp(±1.28 × vol × √day) — roughly 80% band.

Isliye: published board na ho to ₹ number nahi dikhta, sirf percent band dikhta
hai aur document `status: "no_published_rates"` ho jata hai.

## International data

`functions/marketData.js` Yahoo Finance ke public chart endpoint se daily closes
leta hai (koi API key nahi):

| factor | symbol | kyun |
| --- | --- | --- |
| COMEX सोना | `GC=F` | import parity ka base |
| COMEX चांदी | `SI=F` | silver ka base |
| डॉलर इंडेक्स | `DX-Y.NYB` | dollar strong = gold par pressure |
| USD/INR | `USDINR=X` | rupee weak = Indian rate upar |
| US 10Y yield | `^TNX` | higher yield = gold less attractive |

Koi symbol fail ho to wo factor null rehta hai aur uski line Hindi reasons mein
aati hi nahi — fake value nahi bharti.

## AI commentary (optional)

Hindi reasons deterministic hain. AI usmein sirf **explanation** likhta hai:

```
AI_API_KEY=<apni key>
AI_BASE_URL=https://freebuff.com/api/v1/paid
AI_MODEL=<model id>
```

Teeno set na hon to AI call skip hoti hai aur card sirf data-based Hindi reasons
dikhata hai (feature band nahi hota). AI ko sirf pehle se calculate kiye numbers
diye jate hain, aur prompt mein naya number na gadhne ki instruction hai.

## Deploy

```bash
cd functions && npm install
firebase deploy --only functions,firestore:rules
```

Deploy ke baad `rateForecastJob` apne aap chalega (Cloud Scheduler, `every 6 hours`,
Asia/Kolkata). Turant test karna ho to Functions console se function ka "Run now"
use karein, ya `gcloud scheduler jobs run` se scheduler job trigger karein.

Rules: `rateForecasts/{docId}` world-readable, client write band.

## Gold prediction video card

Rates tab par `GoldVideoCard` ek **asli video** kholta hai (search results nahi).
Default video app code mein hai:

```kotlin
// MainActivity.kt
private const val YOUTUBE_GOLD_VIDEO = "https://www.youtube.com/watch?v=pzqooWfIhM4"
```

(News18 MP Chhattisgarh, Hindi, expert gold outlook — 2026-12-04 ko public verify kiya.)
Click par `Intent.ACTION_VIEW` chalta hai, isliye YouTube app installed ho to video
seedha app mein play hota hai; warna browser.

Card par video ka **thumbnail** dikhta hai. Image `appContent/goldVideo` ke
`thumbnailUrl` field se aati hai (`refreshGoldVideo` YouTube search result ka
`medium` thumbnail wahan likhta hai). Agar doc mein sirf `url` ho, to app khud
watch link ke video id se `https://img.youtube.com/vi/<id>/mqdefault.jpg` bana leti
hai, isliye purane pins bhi thumbnail ke saath dikhte hain. Image load na ho to
dark tile + play badge hi rehta hai — card khali nahi dikhta.

### Roz ka trending video (auto)

`refreshGoldVideo` scheduled function **roz 07:00 IST** par chalta hai:

1. YouTube Data API v3 `search.list` — query `gold price prediction hindi`, last **7 din**,
   `order=viewCount`, `videoDuration=medium` (Shorts/live skip), `regionCode=IN`.
2. `videos.list` — asli view counts.
3. Code mein filter: title mein **metal** (gold/silver/सोना/चांदी) + **prediction/rate intent**
   hona chahiye; Hindi title ko 1.4x boost; sabse zyada views wala jeetta hai.
4. **Spam/clickbait guard** (dono cheezein winner chunne se *pehle* lagti hain):
   - **minimum views** — video ke asli views `YOUTUBE_MIN_VIEWS` se kam ho to wo
     candidate hi nahi (default **5000**; view count na mile to bhi reject).
   - **channel allowlist** — `YOUTUBE_ALLOWED_CHANNELS` set ho to sirf usi list ke
     channel (channel id `UC…`, `@handle` ya channel ka naam, comma se alag) aage
     badhte hain. List khaali chhod do to koi channel filter nahi, sirf views floor.
   Dono ke baad bhi koi video na bache to job chup-chaap skip karta hai aur purana
   video chalta rehta hai — galat/spam video kabhi nahi lagti.
   Jab `YOUTUBE_ALLOWED_CHANNELS` set nahi hota, run ka log saaf **warning** deta hai
   (`YOUTUBE_ALLOWED_CHANNELS is not set — the spam guard is only the 5000-view
   floor…`), taaki pata rahe ki sirf views floor chal raha hai aur channel filter
   band hai.
5. Winner `appContent/goldVideo` mein `source: "auto"` ke saath likha jata hai —
   `title`, `url`, `videoId`, `thumbnailUrl`, views, channel, `updatedAt` — app ka
   card turant naya video aur uski thumbnail dikhane lagta hai (koi APK rebuild nahi).

Chahiye sirf ek key: Google Cloud console → **YouTube Data API v3** enable karo →
Credentials → API key → `functions/.env.krishna-golds` mein `YOUTUBE_API_KEY=...` →
`firebase deploy --only functions`. Ek run ~101 quota units leta hai (free limit 10,000/day).
Key na ho, API fail ho ya koi relevant video na mile to job chup-chaap skip karta hai aur
purana video chalta rehta hai (koi galat video nahi lagti).

Filters ko badalna ho to `functions/.env.krishna-golds` mein ye do lines rakho, phir
`firebase deploy --only functions`:

```
YOUTUBE_MIN_VIEWS=5000
YOUTUBE_ALLOWED_CHANNELS=UCxxxxxxxxxxxxxxxxxxxxxx,@GoldSilverHindi,News18 MP
```

Allowlist match channel id, `@handle` ya channel ke naam se hota hai (case aur extra
spaces ignore). Isliye YouTube par channel ka exact naam dekh kar likho. Ek baar
allowlist lagane ke baad naya trusted channel bhi usi line mein add karna hoga,
warna us channel ka video card par nahi aayega.

Filters aur warning ke tests repo mein hain — `cd functions && npm test` (Node ka
built-in test runner, koi extra install nahi): `functions/test/videoFilters.test.js`
(minimum views, allowlist by naam/@handle/channel id, parse) aur
`functions/test/videoGuardWarning.test.js` (allowlist missing hone par warning).

**Manual pin hamesha jeetta hai:** console se `appContent/goldVideo` mein `url` + `title`
likho aur `source` field **na** daalo (ya `source: "manual"` rakho). Job `source: "auto"`
ko chhod kar kisi bhi doc ko overwrite nahi karta. Dobara auto par laana ho to `source`
ko `auto` kar do ya field hata do.

### Koi specific video pin karna (build ke bina)

1. Firebase console → Firestore → collection **`appContent`** → document **`goldVideo`**
   (na ho to "Add document" se banao, ID exactly `goldVideo`).
2. Do fields, dono type **string**:
   - `url` = `https://www.youtube.com/watch?v=<VIDEO_ID>`
   - `title` = jo card par dikhana hai, e.g. `गोल्ड प्राइस प्रेडिक्शन · 8 दिसंबर`
   - `thumbnailUrl` (optional) = video ki image, e.g.
     `https://img.youtube.com/vi/<VIDEO_ID>/mqdefault.jpg`; na do to app `url` se
     khud bana leti hai.
3. Save. App ka snapshot listener turant uthata hai — **naya APK banane ki zaroorat nahi**.

Rules `appContent` ko public-read / client-write-deny rakhte hain, isliye ye doc
sirf console ya Admin SDK se likha ja sakta hai (app se nahi). Koi purana link
hatana ho to `url` ko naye video ka link se badal do; document delete karne par
app default video par wapas aa jata hai.

Video ID kahan se: YouTube par video kholo → URL ka `v=` wala part, e.g.
`https://www.youtube.com/watch?v=pzqooWfIhM4` → ID `pzqooWfIhM4`.

## Aaj ka rate kyun nahi dikh raha

4 Dec 2026 ko check kiya: project `krishna-golds` mein
`publicRates/current` document **maujood hi nahi** hai (`404 NOT_FOUND`), aur
`rateHistory` bilkul khaali hai. `us-central1` par `publishRates` bhi 404 deta hai,
yaani functions deploy hi nahi hue.

App ka logic sahi hai — jo publish nahi hua wo dikhega kaise. Rate dikhane ke liye:

1. `firebase deploy --only functions,firestore:rules`
2. Admin account ko custom claim do: `admin: true`
3. Us account se `publishRates` call karo (ya admin screen se board publish karo)
4. `publicRates/current` likhne ke baad app turant (snapshot listener) board dikhayega,
   aur badge `LIVE` ho jayega.

Jab tak publish nahi hota, app `—` aur "NO RATE TODAY" hi dikhata hai — ye by design hai,
fake rate kabhi nahi bharta.
