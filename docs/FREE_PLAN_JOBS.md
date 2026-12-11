# Free plan par scheduled jobs (bina Blaze)

Cloud Functions (scheduled ya callable) **Blaze plan** ke bina deploy nahi hote.
Isliye free-plan background jobs GitHub Actions se chalte hain; ye jobs rates ko
kabhi publish ya overwrite nahi karte.

| Job | Kya likhta hai | Schedule (IST) |
| --- | --- | --- |
| `video` | `appContent/goldVideo` (auto video + thumbnail) | roz 07:00 |
| `forecast` | `rateForecasts/latest` (3–7 din outlook) | har 6 ghante |
| `monitor` | `rateMonitorLogs` (freshness + alerts; read-only for rates) | har 2 ghante |

## KRISHNA Indore shop rates — manual admin publishing

**Paid IBJA / Metals.Dev subscription ki zaroorat nahi hai.** KRISHNA ka official
public rate board Indore shop ke BUY/SELL rates hain. Authorized owner/admin
`rates.json` mein actual shop rates bharega aur manual workflow se publish karega:

1. Repo root ki `rates.json` template mein real BUY/SELL values aur current IST
   `rateDate` bharein. Zero/placeholder prices publish na karein.
2. GitHub **Actions → Publish rate board → Run workflow** kholein.
3. Pehle `dry_run` enable karke validation check karein; phir `dry_run` off karke
   actual publish chalayein.
4. Workflow ek transaction mein `publicRates/current`, matching
   `rateHistory/{rateDate}_{session}` aur `adminAuditLogs` update karta hai.
   Existing same-date/session board overwrite nahi hota.

Laptop se publish karne ka alternative:
`cd functions && npm run seed:rates -- --file ../rates.json --dry-run`,
phir `--dry-run` hata kar publish karein. Dono routes ko Firebase service-account
credentials chahiye; GitHub workflow mein ye `FIREBASE_SERVICE_ACCOUNT` secret
ke roop mein rakhein. Secret ko code/chat mein kabhi paste na karein.

**Important separation:** scheduled jobs mein koi IBJA/Metals.Dev fetch ya rates
publish trigger nahi hai. `publicRates/current` ko sirf manual KRISHNA shop-rate
publisher update karta hai. IBJA ko abhi app ke local Indore rate ke roop mein
use nahi kiya jayega.

## Cron status — `systemJobs/latest`

Har scheduled job apna result `systemJobs/latest` mein merge karta hai:
`video`, `forecast` aur `monitor` fields mein status, run time, duration,
result/error aur target. Rates publish ka status workflow run aur
`adminAuditLogs` mein verify karein; scheduled runner mein `rates` job nahi hai.

## Setup (ek baar)

1. Firebase console → Project settings → Service accounts se service-account JSON
   generate karein.
2. GitHub repo → **Settings → Secrets and variables → Actions** mein
   `FIREBASE_SERVICE_ACCOUNT` secret banayein aur JSON ka poora content value mein
   rakhein.
3. Optional:
   - `YOUTUBE_API_KEY` (secret) — video refresh ke liye
   - `YOUTUBE_MIN_VIEWS`, `YOUTUBE_ALLOWED_CHANNELS` (variables)
   - `ALERT_WEBHOOK_URL` (secret), `ALERT_WEBHOOK_CHANNEL`,
     `ALERT_WEBHOOK_TOKEN` (optional alert delivery)
4. Actions tab mein **Scheduled jobs → Run workflow** se `all` test karein.

## Free plan ki limits

- GitHub Actions cron exact minute par guaranteed nahi; kuch minutes late ho sakta hai.
- Private repository par GitHub plan ke monthly free minutes apply hote hain.
- 60 din repository inactivity par GitHub scheduled workflows pause kar sakta hai.
- GitHub Actions se Firestore write ke liye valid `FIREBASE_SERVICE_ACCOUNT`
  secret chahiye. Manual rates workflow mein `dry_run` validation writes nahi karti.

## Firebase cost note

IBJA subscription na lene se IBJA data cost zero rahegi. Firebase/Firestore,
GitHub Actions aur any other enabled services ki apni plan limits/quotas hain;
unlimited usage assume na karein.
