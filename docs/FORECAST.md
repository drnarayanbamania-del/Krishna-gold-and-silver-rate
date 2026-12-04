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
