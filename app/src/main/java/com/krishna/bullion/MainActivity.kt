package com.krishna.bullion

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.Query
import java.net.HttpURLConnection
import java.net.URL
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val Navy = Color(0xFF071A35)
private val Navy2 = Color(0xFF102B50)
private val Gold = Color(0xFFD9AE55)
private val GoldLight = Color(0xFFF4D996)
private val SurfaceDark = Color(0xFF10233F)
private val Green = Color(0xFF18A558)
private val Muted = Color(0xFF9EACC0)

 data class MetalRate(val id:String, val name:String, val buy:Double, val sell:Double, val unit:String="₹/10g", val updatedAt:String="Demo data")

/** One immutable `rateHistory/{rateDate}_{session}` snapshot. */
data class HistoryBoard(val rateDate:String, val session:String, val updatedAtMillis:Long?, val rates:List<MetalRate>)

/** One projected day from `rateForecasts/latest`; null prices mean "no rupee anchor". */
data class ForecastDay(val day:Int, val midPct:Double, val lowPct:Double, val highPct:Double, val mid:Long?, val low:Long?, val high:Long?)

data class MetalForecast(val id:String, val name:String, val unit:String, val anchor:Long?, val direction:String, val change3dPct:Double, val change7dPct:Double, val volatilityPct:Double, val days:List<ForecastDay>)

data class RateForecast(val status:String, val generatedAtMillis:Long?, val anchorDate:String?, val summary:String, val metals:List<MetalForecast>, val reasons:List<String>, val aiSummary:List<String>, val disclaimer:String)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try { FirebaseApp.initializeApp(this) } catch (_: Exception) {}
        setContent { KrishnaApp() }
    }
}

@Composable fun KrishnaApp() {
    var tab by remember { mutableStateOf(0) }
    var rates by remember { mutableStateOf(demoRates()) }
    var source by remember { mutableStateOf("No rate published yet") }
    var updatedAtMillis by remember { mutableStateOf<Long?>(null) }
    var boardDate by remember { mutableStateOf<String?>(null) }
    var boardSession by remember { mutableStateOf<String?>(null) }
    var history by remember { mutableStateOf<List<HistoryBoard>>(emptyList()) }
    var historyLoaded by remember { mutableStateOf(false) }
    var historyError by remember { mutableStateOf<String?>(null) }
    var forecast by remember { mutableStateOf<RateForecast?>(null) }
    var videoTitle by remember { mutableStateOf("गोल्ड प्राइस प्रेडिक्शन · एक्सपर्ट का अनुमान") }
    var videoUrl by remember { mutableStateOf(YOUTUBE_GOLD_VIDEO) }
    var videoThumb by remember { mutableStateOf(youtubeThumbnail(YOUTUBE_GOLD_VIDEO)) }
    DisposableEffect(Unit) {
        var registration: ListenerRegistration? = null
        var historyRegistration: ListenerRegistration? = null
        var forecastRegistration: ListenerRegistration? = null
        var videoRegistration: ListenerRegistration? = null
        try {
            registration = FirebaseFirestore.getInstance().collection("publicRates").document("current")
                .addSnapshotListener { snap, error ->
                    if (error == null && snap != null && snap.exists()) {
                        val list = (snap.get("rates") as? List<*>)?.mapNotNull { row ->
                            val m = row as? Map<*, *> ?: return@mapNotNull null
                            MetalRate(m["id"].toString(), m["name"].toString(), (m["buy"] as? Number)?.toDouble() ?: 0.0, (m["sell"] as? Number)?.toDouble() ?: 0.0, m["unit"]?.toString() ?: "₹/10g", "Firebase")
                        }
                        if (!list.isNullOrEmpty()) {
                            rates = list
                            source = "KRISHNA · Indore"
                            updatedAtMillis = snap.getTimestamp("updatedAt")?.toDate()?.time
                            boardDate = snap.getString("rateDate")
                            boardSession = snap.getString("session")
                        }
                    }
                }
            historyRegistration = FirebaseFirestore.getInstance().collection("rateHistory")
                .orderBy("updatedAt", Query.Direction.DESCENDING)
                .limit(30)
                .addSnapshotListener { snap, error ->
                    if (error != null) {
                        historyError = "History unavailable — could not read published snapshots"
                        return@addSnapshotListener
                    }
                    historyError = null
                    history = snap?.documents?.mapNotNull { doc ->
                        val rows = (doc.get("rates") as? List<*>)?.mapNotNull { row ->
                            val m = row as? Map<*, *>
                            if (m == null) null else MetalRate(m["id"].toString(), m["name"].toString(), (m["buy"] as? Number)?.toDouble() ?: 0.0, (m["sell"] as? Number)?.toDouble() ?: 0.0, m["unit"]?.toString() ?: "₹/10g")
                        } ?: emptyList()
                        if (rows.isEmpty()) null
                        else HistoryBoard(
                            doc.getString("rateDate") ?: doc.id.substringBeforeLast('_'),
                            doc.getString("session") ?: doc.id.substringAfterLast('_', ""),
                            doc.getTimestamp("updatedAt")?.toDate()?.time,
                            rows,
                        )
                    } ?: emptyList()
                    historyLoaded = true
                }
            forecastRegistration = FirebaseFirestore.getInstance().collection("rateForecasts").document("latest")
                .addSnapshotListener { snap, error ->
                    if (error != null || snap == null || !snap.exists()) return@addSnapshotListener
                    val metals = (snap.get("metals") as? List<*>)?.mapNotNull { row ->
                        val m = row as? Map<*, *> ?: return@mapNotNull null
                        val days = (m["days"] as? List<*>)?.mapNotNull { entry ->
                            val d = entry as? Map<*, *> ?: return@mapNotNull null
                            ForecastDay((d["day"] as? Number)?.toInt() ?: 0, number(d["midPct"]), number(d["lowPct"]), number(d["highPct"]), whole(d["mid"]), whole(d["low"]), whole(d["high"]))
                        } ?: emptyList()
                        MetalForecast(
                            m["id"]?.toString() ?: return@mapNotNull null,
                            m["name"]?.toString() ?: "",
                            m["unit"]?.toString() ?: "₹/10g",
                            whole(m["anchor"]),
                            m["direction"]?.toString() ?: "SIDEWAYS",
                            number(m["change3dPct"]), number(m["change7dPct"]), number(m["volatilityPct"]), days,
                        )
                    } ?: emptyList()
                    val strings: (String) -> List<String> = { key -> (snap.get(key) as? List<*>)?.mapNotNull { it?.toString() } ?: emptyList() }
                    forecast = RateForecast(
                        snap.getString("status") ?: "ok",
                        snap.getTimestamp("generatedAt")?.toDate()?.time,
                        snap.getString("anchorDate"),
                        snap.getString("summary") ?: "",
                        metals,
                        strings("reasons"),
                        strings("aiSummary"),
                        snap.getString("disclaimer") ?: "",
                    )
                }
            // Pinned video: appContent/goldVideo { title, url, thumbnailUrl }. Without the
            // document the card opens the verified default video above, never a search list.
            videoRegistration = FirebaseFirestore.getInstance().collection("appContent").document("goldVideo")
                .addSnapshotListener { snap, error ->
                    if (error != null || snap == null || !snap.exists()) return@addSnapshotListener
                    snap.getString("url")?.takeIf { it.isNotBlank() }?.let { videoUrl = it }
                    snap.getString("title")?.takeIf { it.isNotBlank() }?.let { videoTitle = it }
                    // Older pins may only carry url/videoId; derive from the link then.
                    val derived = youtubeThumbnail(snap.getString("url") ?: videoUrl)
                    videoThumb = snap.getString("thumbnailUrl")?.takeIf { it.isNotBlank() }
                        ?: derived.ifBlank { videoThumb }
                }
        } catch (_: Exception) { source = "Rates unavailable — Firebase setup pending" }
        onDispose { registration?.remove(); historyRegistration?.remove(); forecastRegistration?.remove(); videoRegistration?.remove() }
    }
    val freshness = freshnessOf(boardDate, boardSession, updatedAtMillis)
    MaterialTheme(colorScheme = darkColorScheme(primary=Gold, background=Navy, surface=SurfaceDark, onPrimary=Navy, onBackground=Color.White, onSurface=Color.White)) {
        Scaffold(containerColor=Navy, bottomBar={
            Column {
                PoweredByFooter()
                NavigationBar(containerColor=Color(0xFF06142A), contentColor=Gold) {
                    NavigationBarItem(selected=tab==0,onClick={tab=0},icon={Icon(Icons.Default.Home,null)},label={Text("Rates")})
                    NavigationBarItem(selected=tab==1,onClick={tab=1},icon={Icon(Icons.Default.Calculate,null)},label={Text("Calculator")})
                    NavigationBarItem(selected=tab==2,onClick={tab=2},icon={Icon(Icons.Default.History,null)},label={Text("History")})
                    NavigationBarItem(selected=tab==3,onClick={tab=3},icon={Icon(Icons.Default.Settings,null)},label={Text("Settings")})
                }
            }
        }) { padding ->
            Column(Modifier.fillMaxSize().padding(padding)) {
                Header(freshness, updatedAtMillis, boardSession)
                when(tab) {
                    0 -> RatesScreen(rates, source, updatedAtMillis, boardSession, forecast, videoTitle, videoUrl, videoThumb)
                    1 -> CalculatorScreen()
                    2 -> HistoryScreen(history, historyLoaded, historyError)
                    else -> SettingsScreen(source, updatedAtMillis)
                }
            }
        }
    }
}

@Composable private fun Header(freshness: RateFreshness, updatedAtMillis: Long?, session: String?) {
    Column(Modifier.fillMaxWidth().background(Navy2).padding(horizontal=18.dp, vertical=16.dp)) {
        Row(verticalAlignment=Alignment.CenterVertically) {
            Box(Modifier.size(42.dp).background(Gold.copy(alpha=.14f), CircleShape), contentAlignment=Alignment.Center) { Text("♛", color=Gold, fontSize=26.sp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                BrandWordmark()
                Text("GOLD & SILVER LIVE RATES", color=Muted, fontSize=9.sp, letterSpacing=1.2.sp)
            }
            Column(horizontalAlignment=Alignment.End) {
                val sessionTag = if (freshness == RateFreshness.MISSING) "" else session?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
                val (label, fg, bg) = when(freshness) {
                    RateFreshness.LIVE -> Triple("● LIVE$sessionTag", Color(0xFF65E6A0), Green.copy(alpha=.16f))
                    RateFreshness.STALE -> Triple("● STALE$sessionTag", Color(0xFFFFC46B), Color(0xFFB7791F).copy(alpha=.22f))
                    RateFreshness.MISSING -> Triple("● NO RATE TODAY", Color(0xFFFF8A80), Color(0xFF8E2A22).copy(alpha=.22f))
                }
                Surface(color=bg, shape=RoundedCornerShape(20.dp)) { Text(label, color=fg, modifier=Modifier.padding(horizontal=10.dp, vertical=6.dp), fontSize=10.sp, fontWeight=FontWeight.Bold) }
                if (freshness == RateFreshness.STALE) {
                    Spacer(Modifier.height(4.dp))
                    Text(formatTimestamp(updatedAtMillis), color=Muted, fontSize=9.sp)
                }
            }
        }
    }
}

/**
 * "Powered by" credit above the bottom navigation, with the BAMANIA'S TECH logo.
 * The logo art is on a white background, so it sits in a small white rounded
 * chip instead of a transparent cut-out; `ContentScale.Fit` keeps its 3:2 shape.
 */
@Composable private fun PoweredByFooter() {
    Row(
        Modifier.fillMaxWidth().background(Color(0xFF06142A)).padding(vertical=8.dp),
        horizontalArrangement=Arrangement.Center,
        verticalAlignment=Alignment.CenterVertically,
    ) {
        Text("Powered by", color=Muted, fontSize=10.sp)
        Spacer(Modifier.width(8.dp))
        Surface(color=Color.White, shape=RoundedCornerShape(6.dp)) {
            Image(
                painter=painterResource(R.drawable.tech_bamanias),
                contentDescription="BAMANIA'S TECH logo",
                contentScale=ContentScale.Fit,
                modifier=Modifier.padding(horizontal=6.dp, vertical=3.dp).width(51.dp).height(34.dp),
            )
        }
    }
}

// Metallic 3D wordmark: two darker layers extrude the lettering, the top layer
// carries a gold gradient and a soft drop shadow. Purely decorative text.
@Composable private fun BrandWordmark() {
    val letters = TextStyle(fontFamily=FontFamily.Serif, fontWeight=FontWeight.Black, fontSize=25.sp, letterSpacing=3.5.sp)
    val face = letters.copy(brush=Brush.verticalGradient(0f to Color(0xFFFFFBE8), .35f to Color(0xFFF7DFA6), .62f to Color(0xFFD9AE55), 1f to Color(0xFF8A6522)), shadow=Shadow(Color(0x99000814), Offset(0f, 3f), 6f))
    Box {
        Text("KRISHNA", style=letters.copy(color=Color(0xFF4A3410)), modifier=Modifier.offset(x=2.dp, y=2.5.dp))
        Text("KRISHNA", style=letters.copy(color=Color(0xFF7C5A1B)), modifier=Modifier.offset(x=1.dp, y=1.25.dp))
        Text("KRISHNA", style=face)
    }
}

@Composable private fun RatesScreen(rates:List<MetalRate>, source:String, updatedAtMillis:Long?, session:String?, forecast:RateForecast?, videoTitle:String, videoUrl:String, videoThumb:String) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding=PaddingValues(16.dp), verticalArrangement=Arrangement.spacedBy(12.dp)) {
        item {
            Column(Modifier.fillMaxWidth().background(SurfaceDark, RoundedCornerShape(18.dp)).padding(16.dp)) {
                Text("BULLION MARKET", color=Muted, fontSize=11.sp, letterSpacing=1.5.sp)
                Spacer(Modifier.height(6.dp))
                Text("Today's Gold & Silver", color=Color.White, fontSize=21.sp, fontWeight=FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment=Alignment.CenterVertically) { Box(Modifier.size(7.dp).background(Gold,CircleShape)); Spacer(Modifier.width(7.dp)); Text(source, color=GoldLight, fontSize=10.sp) }
                Text("Last update: ${formatTimestamp(updatedAtMillis)}${if (session.isNullOrBlank()) "" else " · $session"}", color=Muted, fontSize=10.sp)
            }
        }
        item { Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.SpaceBetween) { Text("PRODUCT", color=Gold, fontWeight=FontWeight.Bold, fontSize=11.sp); Text("BUY / SELL (₹)", color=Gold, fontWeight=FontWeight.Bold, fontSize=11.sp) } }
        items(rates) { rate -> RateCard(rate) }
        item { ForecastCard(forecast) }
        item { GoldVideoCard(videoTitle, videoUrl, videoThumb) }
        item { Text("Note: Rates are published by KRISHNA (Indore) and exclude GST, making charges and wastage. Verify before trading.", color=Muted, fontSize=11.sp, lineHeight=16.sp, modifier=Modifier.padding(vertical=8.dp)) }
    }
}

/**
 * 3–7 day outlook written by `rateForecastJob`. Every number here comes from
 * the stored document (published rates + international closes); the app never
 * invents a projection of its own and shows "—" when there is no anchor.
 */
@Composable private fun ForecastCard(forecast: RateForecast?) {
    if (forecast == null) return
    Column(Modifier.fillMaxWidth().background(SurfaceDark, RoundedCornerShape(18.dp)).padding(16.dp), verticalArrangement=Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment=Alignment.CenterVertically) {
            Text("AI अनुमान", color=Gold, fontWeight=FontWeight.Bold, fontSize=15.sp)
            Spacer(Modifier.width(8.dp))
            Surface(color=Gold.copy(alpha=.14f), shape=RoundedCornerShape(20.dp)) { Text("अगले 3–7 दिन", color=GoldLight, fontSize=9.sp, modifier=Modifier.padding(horizontal=8.dp, vertical=4.dp)) }
        }
        forecast.summary.takeIf { it.isNotBlank() }?.let { Text(it, color=GoldLight, fontSize=12.sp, lineHeight=17.sp) }
        val stamp = forecast.generatedAtMillis
        Text(
            if (stamp == null) "अनुमान उपलब्ध नहीं" else "अनुमान समय: ${formatTimestamp(stamp)}" +
                (forecast.anchorDate?.takeIf { it.isNotBlank() }?.let { " · आधार: $it" } ?: ""),
            color=Muted, fontSize=9.sp,
        )
        forecast.metals.forEach { metal -> ForecastMetalRow(metal) }
        if (forecast.status == "no_published_rates") {
            Text("अभी कोई बोर्ड प्रकाशित नहीं है, इसलिए ₹ में अनुमान नहीं दिया गया — सिर्फ़ अंतरराष्ट्रीय रुझान से प्रतिशत दिशा दिखाई गई है।", color=Color(0xFFFFC46B), fontSize=11.sp, lineHeight=16.sp)
        }
        if (forecast.aiSummary.isNotEmpty()) {
            SectionLabel("AI ANALYSIS")
            forecast.aiSummary.forEach { line -> ForecastBullet(line, Color.White) }
        }
        if (forecast.reasons.isNotEmpty()) {
            SectionLabel("SOURCE")
            forecast.reasons.forEach { line -> ForecastBullet(line, Muted) }
        }
        RiskNote(forecast.disclaimer)
    }
}

/** Small caps section heading with a gold rule, used inside the forecast card. */
@Composable private fun SectionLabel(text:String) {
    Row(verticalAlignment=Alignment.CenterVertically, modifier=Modifier.padding(top=2.dp)) {
        Box(Modifier.width(3.dp).height(11.dp).background(Gold, RoundedCornerShape(2.dp)))
        Spacer(Modifier.width(7.dp))
        Text(text, color=Gold, fontWeight=FontWeight.Bold, fontSize=10.sp, letterSpacing=1.4.sp)
    }
}

@Composable private fun ForecastBullet(text:String, color:Color) {
    Row(Modifier.fillMaxWidth()) {
        Text("•", color=Gold.copy(alpha=.85f), fontSize=11.sp)
        Spacer(Modifier.width(7.dp))
        Text(text, color=color, fontSize=11.sp, lineHeight=16.sp)
    }
}

/** Market-risk notice, always shown; the server sends the same wording. */
@Composable private fun RiskNote(disclaimer:String) {
    Row(
        Modifier.fillMaxWidth().background(Color(0xFF2A2110), RoundedCornerShape(10.dp)).padding(10.dp),
        verticalAlignment=Alignment.Top,
    ) {
        Text("⚠", color=Color(0xFFFFC46B), fontSize=12.sp)
        Spacer(Modifier.width(8.dp))
        Text(if (disclaimer.isNotBlank()) disclaimer else DEFAULT_RISK_NOTE, color=Color(0xFFE7D3A8), fontSize=10.sp, lineHeight=15.sp)
    }
}

/** Opens the gold prediction video; YouTube app handles the https link when installed. */
@Composable private fun GoldVideoCard(title:String, url:String, thumbnail:String) {
    val context = LocalContext.current
    Row(
        Modifier.fillMaxWidth().background(SurfaceDark, RoundedCornerShape(16.dp))
            .clickable { openUrl(context, url) }.padding(12.dp),
        verticalAlignment=Alignment.CenterVertically,
    ) {
        Box(
            Modifier.width(104.dp).height(62.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFF0A1C33)),
            contentAlignment=Alignment.Center,
        ) {
            VideoThumbnail(thumbnail)
            Box(
                Modifier.size(26.dp).background(Color(0xCC0A1C33), CircleShape),
                contentAlignment=Alignment.Center,
            ) { Text("▶", color=Color(0xFFFF5A6E), fontSize=11.sp) }
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color=Color.White, fontWeight=FontWeight.Bold, fontSize=13.sp, maxLines=2, overflow=TextOverflow.Ellipsis)
            Spacer(Modifier.height(3.dp))
            Text("YouTube पर देखें — क्लिक करने पर वीडियो चलेगा", color=Muted, fontSize=10.sp)
        }
        Spacer(Modifier.width(6.dp))
        Text("›", color=Gold, fontSize=20.sp)
    }
}

/**
 * The video's YouTube still (`thumbnailUrl` from `appContent/goldVideo`). Downloaded
 * once per URL off the main thread; nothing is drawn while it loads or if the
 * download fails, so the dark tile and the play badge remain visible.
 */
@Composable private fun VideoThumbnail(url:String) {
    val bitmap = remember(url) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(url) {
        bitmap.value = if (url.isBlank()) null else withContext(Dispatchers.IO) {
            try {
                val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000
                    readTimeout = 8000
                }
                try {
                    connection.inputStream.use { BitmapFactory.decodeStream(it) }
                } finally {
                    connection.disconnect()
                }
            } catch (_: Exception) {
                null
            }
        }
    }
    bitmap.value?.let {
        Image(
            bitmap = it.asImageBitmap(),
            contentDescription = "Video thumbnail",
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@Composable private fun ForecastMetalRow(metal: MetalForecast) {
    val day3 = metal.days.firstOrNull { it.day == 3 }
    val day7 = metal.days.firstOrNull { it.day == 7 }
    val (tone, arrow) = when (metal.direction.uppercase(Locale.ROOT)) {
        "UP" -> Color(0xFF65E6A0) to "▲"
        "DOWN" -> Color(0xFFFF8A80) to "▼"
        else -> GoldLight to "◆"
    }
    Column(Modifier.fillMaxWidth().background(Color(0xFF17335A), RoundedCornerShape(12.dp)).padding(12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(metal.name, color=Color.White, fontWeight=FontWeight.Bold, fontSize=13.sp)
                Text(metal.unit, color=Muted, fontSize=9.sp)
            }
            Surface(color=tone.copy(alpha=.14f), shape=RoundedCornerShape(20.dp)) {
                Text(
                    "$arrow ${percentLabel(metal.change7dPct)}",
                    color=tone, fontSize=10.sp, fontWeight=FontWeight.Bold,
                    modifier=Modifier.padding(horizontal=9.dp, vertical=4.dp),
                )
            }
        }
        Spacer(Modifier.height(9.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            ForecastStat("3 दिन", forecastRange(day3), Modifier.weight(1f))
            ForecastStat("7 दिन", forecastRange(day7), Modifier.weight(1f))
        }
        if (metal.anchor != null) {
            Spacer(Modifier.height(7.dp))
            Text("आज का आधार: ₹${rupees(metal.anchor)} ${metal.unit}", color=Muted, fontSize=9.sp)
        }
    }
}

@Composable private fun ForecastStat(label:String, value:String, modifier:Modifier = Modifier) {
    Column(modifier.background(Color(0xFF0E2745), RoundedCornerShape(8.dp)).padding(8.dp)) {
        Text(label.uppercase(Locale.ROOT), color=Muted, fontSize=9.sp, letterSpacing=.8.sp)
        Text(value, color=GoldLight, fontSize=11.sp, fontWeight=FontWeight.Bold, lineHeight=15.sp)
    }
}

@Composable private fun RateCard(rate:MetalRate, container:Color = SurfaceDark) {
    Row(Modifier.fillMaxWidth().background(container, RoundedCornerShape(14.dp)).padding(14.dp), verticalAlignment=Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) { Text(rate.name, color=Color.White, fontWeight=FontWeight.Bold, fontSize=14.sp); Text(rate.unit, color=Muted, fontSize=10.sp) }
        Column(horizontalAlignment=Alignment.End) { Text("BUY", color=Muted, fontSize=9.sp); Text(if(rate.buy>0) money(rate.buy) else "—", color=GoldLight, fontWeight=FontWeight.Bold, fontSize=15.sp) }
        Spacer(Modifier.width(14.dp))
        Column(horizontalAlignment=Alignment.End) { Text("SELL", color=Muted, fontSize=9.sp); Text(if(rate.sell>0) money(rate.sell) else "—", color=Color.White, fontWeight=FontWeight.Bold, fontSize=15.sp) }
    }
}

@Composable private fun CalculatorScreen() {
    var grams by remember { mutableStateOf("10") }; var price by remember { mutableStateOf("") }; var purity by remember { mutableStateOf("916") }
    val gramsValue = grams.toDoubleOrNull()
    val priceValue = price.toDoubleOrNull()
    val total = if (gramsValue != null && priceValue != null) gramsValue * priceValue / 10.0 * purityFactor(purity) else null
    Column(Modifier.fillMaxSize().padding(18.dp), verticalArrangement=Arrangement.spacedBy(14.dp)) {
        Text("GOLD CALCULATOR", color=Gold, fontWeight=FontWeight.Bold, fontSize=18.sp)
        OutlinedTextField(value=grams,onValueChange={grams=it},label={Text("Weight (grams)")},keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal), modifier=Modifier.fillMaxWidth())
        OutlinedTextField(value=price,onValueChange={price=it},label={Text("Gold 999 rate per 10g (₹)")},keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal),modifier=Modifier.fillMaxWidth())
        Text("Gold purity", color=GoldLight, fontWeight=FontWeight.Bold)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement=Arrangement.spacedBy(8.dp)) { listOf("999","995","916","750","585").forEach { FilterChip(selected=purity==it,onClick={purity=it},label={Text(it)}) } }
        Card(colors=CardDefaults.cardColors(containerColor=SurfaceDark), shape=RoundedCornerShape(18.dp)) { Column(Modifier.fillMaxWidth().padding(20.dp)) { Text("ESTIMATED METAL VALUE", color=Muted, fontSize=11.sp); Text(if (total != null) money(total) else "—", color=GoldLight, fontSize=28.sp, fontWeight=FontWeight.Black); Text("Excludes GST, making charges and wastage", color=Muted, fontSize=10.sp) } }
    }
}

@Composable private fun HistoryScreen(history:List<HistoryBoard>, loaded:Boolean, error:String?) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding=PaddingValues(16.dp), verticalArrangement=Arrangement.spacedBy(12.dp)) {
        item {
            Column {
                Text("RATE HISTORY", color=Gold, fontWeight=FontWeight.Bold, fontSize=18.sp)
                Spacer(Modifier.height(4.dp))
                Text("Immutable session snapshots, newest first.", color=Muted, fontSize=12.sp)
            }
        }
        when {
            error != null -> item { Text(error, color=Color(0xFFFF8A80), fontSize=13.sp) }
            !loaded -> item { Text("Loading published sessions…", color=Muted, fontSize=13.sp) }
            history.isEmpty() -> item { Text("No published rate board yet. Every AM/PM board you publish will appear here.", color=Muted, fontSize=13.sp) }
            else -> items(history) { board -> HistoryBoardCard(board) }
        }
        item { Text("Snapshots are written with the current board in one transaction, so this list never re-shows today's live cards as history.", color=GoldLight, fontSize=11.sp) }
    }
}

@Composable private fun HistoryBoardCard(board:HistoryBoard) {
    Column(Modifier.fillMaxWidth().background(SurfaceDark, RoundedCornerShape(16.dp)).padding(14.dp), verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.SpaceBetween, verticalAlignment=Alignment.CenterVertically) {
            Text(if (board.session.isBlank()) board.rateDate else "${board.rateDate} · ${board.session}", color=GoldLight, fontWeight=FontWeight.Bold, fontSize=13.sp)
            Text(formatTimestamp(board.updatedAtMillis), color=Muted, fontSize=10.sp)
        }
        board.rates.forEach { RateCard(it, Color(0xFF17335A)) }
    }
}

@Composable private fun SettingsScreen(source:String, updatedAtMillis:Long?) {
    Column(Modifier.fillMaxSize().padding(18.dp), verticalArrangement=Arrangement.spacedBy(14.dp)) {
        Text("SETTINGS", color=Gold, fontWeight=FontWeight.Bold, fontSize=18.sp)
        InfoRow("Data connection", source)
        InfoRow("Last update", formatTimestamp(updatedAtMillis))
        InfoRow("Language", "Hindi / English — UI foundation")
        InfoRow("Backend", "Firebase Authentication + Firestore")
        InfoRow("API security", "Keys must stay in Cloud Functions secrets")
        Text("Admin rate editing is protected by Firebase custom claims and server-side rules; configure an admin account before enabling it.", color=Muted, fontSize=12.sp)
    }
}

@Composable private fun InfoRow(title:String, value:String) { Column(Modifier.fillMaxWidth().background(SurfaceDark,RoundedCornerShape(12.dp)).padding(14.dp)) { Text(title,color=Muted,fontSize=10.sp); Text(value,color=Color.White,fontWeight=FontWeight.Medium,fontSize=13.sp) } }

private fun money(value:Double):String = NumberFormat.getNumberInstance(Locale("en","IN")).apply { maximumFractionDigits=2; minimumFractionDigits=2 }.format(value)

private fun rupees(value:Long):String = NumberFormat.getIntegerInstance(Locale("en","IN")).format(value)

private fun number(value:Any?):Double = (value as? Number)?.toDouble() ?: 0.0

private fun whole(value:Any?):Long? = (value as? Number)?.toLong()

private fun percentLabel(value:Double):String {
    val rounded = String.format(Locale("en","IN"), "%.2f", value)
    return (if (value > 0) "+" else "") + rounded + "%"
}

/** "₹1,52,000 – ₹1,58,000 (+3.9%)", or the percent band when no rupee anchor exists. */
private fun forecastRange(day:ForecastDay?):String {
    if (day == null) return "—"
    if (day.low != null && day.high != null) {
        return "₹${rupees(day.low)} – ₹${rupees(day.high)} (${percentLabel(day.midPct)})"
    }
    return "${percentLabel(day.lowPct)} से ${percentLabel(day.highPct)} (${percentLabel(day.midPct)})"
}

private enum class RateFreshness { LIVE, STALE, MISSING }

private val IstZone: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")

private fun istFormat(pattern:String):SimpleDateFormat = SimpleDateFormat(pattern, Locale("en","IN")).apply { timeZone = IstZone }

/**
 * Default gold-prediction video when `appContent/goldVideo` is not set (verified
 * public on 2026-12-04: News18 MP Chhattisgarh, Hindi, expert gold outlook).
 * Opening a watch URL makes the YouTube app play the video directly; pin a newer
 * one any time by writing `appContent/goldVideo { title, url }` in Firestore.
 */
private const val YOUTUBE_GOLD_VIDEO = "https://www.youtube.com/watch?v=pzqooWfIhM4"

/**
 * YouTube still for a watch link (`https://img.youtube.com/vi/<id>/mqdefault.jpg`).
 * Used as the card thumbnail and as the fallback when a pinned document carries
 * only `url`, so the card is never left without an image. Empty when the link is
 * not a YouTube watch/short URL.
 */
private fun youtubeThumbnail(url:String):String {
    val id = Regex("[?&]v=([A-Za-z0-9_-]{6,})").find(url)?.groupValues?.getOrNull(1)
        ?: Regex("youtu\\.be/([A-Za-z0-9_-]{6,})").find(url)?.groupValues?.getOrNull(1)
        ?: return ""
    return "https://img.youtube.com/vi/$id/mqdefault.jpg"
}

private const val DEFAULT_RISK_NOTE =
    "यह अनुमान बाज़ार जोखिम (market risk) पर आधारित है और भाव कभी भी बदल सकते हैं। KRISHNA Gold & Silver किसी भाव की गारंटी नहीं देता। यह निवेश सलाह नहीं है।"

private fun openUrl(context:Context, url:String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) {
        // No app can open the link: leave the screen untouched instead of crashing.
    }
}

/** PM session is expected from 12:00 IST; after that an AM-only board is stale. */
private const val PM_SESSION_START_MINUTE_IST = 12 * 60

private fun minutesSinceMidnightIst():Int {
    val now = Calendar.getInstance(IstZone)
    return now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
}

/**
 * Freshness is session-based, not time-window based.
 * `publicRates/current` is always the newest board the backend accepted (an older
 * rateDate/session is rejected server-side):
 * - no rateDate/updatedAt => nothing published for today (MISSING);
 * - an earlier rateDate => STALE with its original publish time;
 * - today's board => LIVE, except an AM board after 12:00 IST, which is STALE until
 *   the PM board is published (a PM or FULL_DAY board is always LIVE today).
 *   Legacy documents written before the `session` field existed have no session and
 *   are treated as AM, so they also go STALE after the cutoff instead of claiming LIVE.
 */
private fun freshnessOf(boardDate:String?, session:String?, updatedAtMillis:Long?):RateFreshness {
    if (updatedAtMillis == null || boardDate.isNullOrBlank()) return RateFreshness.MISSING
    if (boardDate != istFormat("yyyy-MM-dd").format(Date())) return RateFreshness.STALE
    val label = session?.trim()?.uppercase(Locale.ROOT).orEmpty()
    val isPmBoard = label == "PM" || label == "FULL_DAY"
    return if (!isPmBoard && minutesSinceMidnightIst() >= PM_SESSION_START_MINUTE_IST) RateFreshness.STALE else RateFreshness.LIVE
}

private fun formatTimestamp(updatedAtMillis:Long?):String =
    if (updatedAtMillis == null) "no published rate yet" else istFormat("dd MMM yyyy, hh:mm a").format(Date(updatedAtMillis))

/** Input is a gold 999 per-10g rate, so purity is applied as a ratio of 999. */
private fun purityFactor(purity:String):Double = (purity.toDoubleOrNull() ?: 999.0) / 999.0

private fun demoRates() = listOf(
    MetalRate("gold999","GOLD 999",0.0,0.0,"₹/10g"), MetalRate("gold995","GOLD 995",0.0,0.0,"₹/10g"),
    MetalRate("gold916","GOLD 916",0.0,0.0,"₹/10g"), MetalRate("gold750","GOLD 750",0.0,0.0,"₹/10g"),
    MetalRate("gold585","GOLD 585",0.0,0.0,"₹/10g"), MetalRate("silver999","SILVER 999",0.0,0.0,"₹/kg"))
