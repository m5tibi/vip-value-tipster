// server.js v2.34 | 2026-09-09
const express = require("express");
const fetch   = require("node-fetch");
const fs      = require("fs");
const path    = require("path");
const cookieParser = require("cookie-parser");

const usersDb = require("./users");
const { callClaudeWithSearch } = require("./lib/claude");
const auth    = require("./auth");
const mailer  = require("./mailer");
const trial   = require("./lib/trial");
const mailQuota = require("./lib/mailQuota");
const { parseLenient } = require("./lib/jsonRepair");
const clvManual = require("./lib/clvManual");
const tiers = require("./lib/tiers");
const { BASE_URL, TG_PUBLIC_LINK } = require("./lib/config");

const app = express();

const security  = require("./lib/security");
const { requireAdmin, isAdminReq } = require("./lib/admin");
const backup = require("./lib/backup");
const stripeRoutes = require("./routes/stripe");

// Stripe webhook – express.raw a globális json middleware ELŐTT kell legyen!
app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), stripeRoutes.webhook);

app.set("trust proxy", 1);                   // Render proxy mögött fut → req.ip a valódi kliens IP
app.use(express.json());
app.use(cookieParser());
app.use(auth.attachUser);                    // minden kérésre beteszi a req.user-t
app.use(trial.deviceMiddleware);             // tartós eszköz-azonosító (VIP próbaidő: eszközönként egy)
app.use(require("./routes/tracking"));       // /tracking.js – Meta Pixel süti-hozzájárulással
app.use(express.static(path.join(__dirname, "public")));
app.use('/api/odds', require('./routes/odds'));

app.use("/api", security.safeJson);        // XSS-védelem minden API válaszra (lásd lib/security.js)
// Publikus beállítások a frontendnek (lang.js: a Telegram-linkek a TG_PUBLIC_LINK-re állnak)
app.get("/api/config", (req, res) => res.json({ tgPublicLink: TG_PUBLIC_LINK }));
app.use(require("./routes/auth"));
app.use(require("./routes/adminUsers"));
app.use(require("./routes/trial").router);
app.use(stripeRoutes.router);
app.use(require("./routes/analyzer"));
const telegramBot = require("./routes/telegram")({ getHistory: () => history, isApproved: t => isApproved(t) });
app.use(telegramBot.router);

const ADMIN_PWD     = process.env.ADMIN_PASSWORD;
const ODDS_API_KEY  = process.env.ODDS_API_KEY;
const TG_BOT_TOKEN       = process.env.TG_BOT_TOKEN;
const TG_CHAT_ID         = process.env.TG_CHAT_ID;           // publikus csatorna: -1004455319345
const TG_PRIVATE_CHAT_ID = process.env.TG_PRIVATE_CHAT_ID || "1326707238"; // admin privát
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const FOOTBALLDATA_TOKEN = process.env.FOOTBALLDATA_TOKEN;   // opcionális: 90 perces eredményhez (football-data.org)
// ── Mondomatutit integráció ───────────────────────────────────
const MONDOMATUTIT_URL  = (process.env.MONDOMATUTIT_URL  || "https://mondomatutit.hu").replace(/\/$/, "");
const MONDOMATUTIT_PASS = process.env.MONDOMATUTIT_ADMIN_PASSWORD;
const DATA_DIR      = process.env.DATA_DIR || "/data";   // perzisztens lemez (Renderen /data)
const DATA_FILE     = path.join(DATA_DIR, "history.json");
const SCHEDULE_FILE = path.join(DATA_DIR, "lastRun.json");

// ── Perzisztens tárolás ───────────────────────────────────
function loadHistory() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DATA_FILE)) return [];
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch (e) { console.error("History betöltési hiba:", e.message); return []; }
}

function saveHistory() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(history, null, 2), "utf8"); }
  catch (e) { console.error("History mentési hiba:", e.message); }
}

function loadLastRun() {
  try {
    if (!fs.existsSync(SCHEDULE_FILE)) return null;
    return JSON.parse(fs.readFileSync(SCHEDULE_FILE, "utf8")).lastRun || null;
  } catch { return null; }
}

function saveLastRun() {
  try { fs.writeFileSync(SCHEDULE_FILE, JSON.stringify({ lastRun: new Date().toISOString() }), "utf8"); }
  catch (e) { console.error("LastRun mentési hiba:", e.message); }
}

// ── Sport térkép (csak foci) ──────────────────────────────
const SPORT_MAP = {
  // Nemzetközi / kupák
  "soccer_fifa_world_cup":               { sport: "soccer", label: "⚽ FIFA VB 2026" },
  "soccer_uefa_champs_league":           { sport: "soccer", label: "⚽ BL" },
  "soccer_uefa_europa_league":           { sport: "soccer", label: "⚽ EL" },
  "soccer_uefa_europa_conference_league":{ sport: "soccer", label: "⚽ Konferencia Liga" },
  "soccer_uefa_nations_league":          { sport: "soccer", label: "⚽ Nemzetek Ligája" },
  "soccer_uefa_champs_league_qualification": { sport: "soccer", label: "⚽ BL-selejtező" },
  "soccer_fifa_world_cup_qualifiers_europe":        { sport: "soccer", label: "⚽ VB-selejtező (Európa)" },
  "soccer_fifa_world_cup_qualifiers_south_america": { sport: "soccer", label: "⚽ VB-selejtező (Dél-Amerika)" },
  "soccer_uefa_euro_qualification":      { sport: "soccer", label: "⚽ Eb-selejtező" },
  "soccer_uefa_european_championship":   { sport: "soccer", label: "⚽ Európa-bajnokság" },
  "soccer_conmebol_copa_america":        { sport: "soccer", label: "⚽ Copa América" },
  "soccer_africa_cup_of_nations":        { sport: "soccer", label: "⚽ Afrikai Nemzetek Kupája" },
  "soccer_international_friendlies":     { sport: "soccer", label: "⚽ Válogatott barátságos" },
  "soccer_uefa_champs_league_women":     { sport: "soccer", label: "⚽ Női BL" },
  "soccer_fa_cup":                       { sport: "soccer", label: "⚽ FA Kupa" },
  "soccer_england_efl_cup":              { sport: "soccer", label: "⚽ Ligakupa (EFL)" },
  "soccer_germany_dfb_pokal":            { sport: "soccer", label: "⚽ DFB Pokal" },
  "soccer_italy_coppa_italia":           { sport: "soccer", label: "⚽ Coppa Italia" },
  "soccer_spain_copa_del_rey":           { sport: "soccer", label: "⚽ Copa del Rey" },
  "soccer_france_coupe_de_france":       { sport: "soccer", label: "⚽ Francia Kupa" },
  "soccer_conmebol_copa_libertadores":   { sport: "soccer", label: "⚽ Copa Libertadores" },
  "soccer_conmebol_copa_sudamericana":   { sport: "soccer", label: "⚽ Copa Sudamericana" },
  // Anglia
  "soccer_epl":                          { sport: "soccer", label: "⚽ Premier League" },
  "soccer_efl_champ":                    { sport: "soccer", label: "⚽ Championship" },
  "soccer_england_league1":              { sport: "soccer", label: "⚽ League One" },
  "soccer_england_league2":              { sport: "soccer", label: "⚽ League Two" },
  // Németország
  "soccer_germany_bundesliga":           { sport: "soccer", label: "⚽ Bundesliga" },
  "soccer_germany_bundesliga2":          { sport: "soccer", label: "⚽ 2. Bundesliga" },
  "soccer_germany_liga3":                { sport: "soccer", label: "⚽ 3. Liga (német)" },
  // Spanyolország
  "soccer_spain_la_liga":                { sport: "soccer", label: "⚽ La Liga" },
  "soccer_spain_segunda_division":       { sport: "soccer", label: "⚽ La Liga 2" },
  // Olaszország
  "soccer_italy_serie_a":                { sport: "soccer", label: "⚽ Serie A" },
  "soccer_italy_serie_b":                { sport: "soccer", label: "⚽ Serie B" },
  // Franciaország
  "soccer_france_ligue_one":             { sport: "soccer", label: "⚽ Ligue 1" },
  "soccer_france_ligue_two":             { sport: "soccer", label: "⚽ Ligue 2" },
  // Egyéb európai élvonalak
  "soccer_netherlands_eredivisie":       { sport: "soccer", label: "⚽ Eredivisie" },
  "soccer_scotland_premiership":         { sport: "soccer", label: "⚽ Skót Premiership" },
  "soccer_romania_liga1":               { sport: "soccer", label: "⚽ Román Liga 1" },
  "soccer_portugal_primeira_liga":       { sport: "soccer", label: "⚽ Primeira Liga" },
  "soccer_belgium_first_div":            { sport: "soccer", label: "⚽ Belga élvonal" },
  "soccer_turkey_super_league":          { sport: "soccer", label: "⚽ Török Szuperliga" },
  "soccer_greece_super_league":          { sport: "soccer", label: "⚽ Görög Szuperliga" },
  "soccer_switzerland_superleague":      { sport: "soccer", label: "⚽ Svájci Superliga" },
  "soccer_austria_bundesliga":           { sport: "soccer", label: "⚽ Osztrák Bundesliga" },
  "soccer_denmark_superliga":            { sport: "soccer", label: "⚽ Dán Superliga" },
  "soccer_norway_eliteserien":           { sport: "soccer", label: "⚽ Norvég Eliteserien" },
  "soccer_sweden_allsvenskan":           { sport: "soccer", label: "⚽ Svéd Allsvenskan" },
  "soccer_poland_ekstraklasa":           { sport: "soccer", label: "⚽ Lengyel Ekstraklasa" },
  "soccer_sweden_superettan":            { sport: "soccer", label: "⚽ Svéd Superettan" },
  "soccer_finland_veikkausliiga":        { sport: "soccer", label: "⚽ Finn Veikkausliiga" },
  "soccer_league_of_ireland":            { sport: "soccer", label: "⚽ Ír Premier Division" },
  // Amerika / Ázsia / Óceánia
  "soccer_brazil_campeonato":            { sport: "soccer", label: "⚽ Brazil Serie A" },
  "soccer_argentina_primera_division":   { sport: "soccer", label: "⚽ Argentin Primera" },
  "soccer_brazil_serie_b":               { sport: "soccer", label: "⚽ Brazil Serie B" },
  "soccer_chile_campeonato":             { sport: "soccer", label: "⚽ Chilei Primera" },
  "soccer_saudi_arabia_pro_league":      { sport: "soccer", label: "⚽ Szaúdi Pro Liga" },
  "soccer_korea_kleague1":               { sport: "soccer", label: "⚽ K League 1" },
  "soccer_china_superleague":            { sport: "soccer", label: "⚽ Kínai Szuperliga" },
  "soccer_usa_mls":                      { sport: "soccer", label: "⚽ MLS" },
  "soccer_mexico_ligamx":                { sport: "soccer", label: "⚽ Liga MX" },
  "soccer_japan_j_league":               { sport: "soccer", label: "⚽ J1 League" },
  "soccer_australia_aleague":            { sport: "soccer", label: "⚽ A-League" },
};

const EXCLUDED_BM = ["betfair_ex_eu", "betfair_ex_uk", "matchbook", "betfair_sb_uk", "smarkets"];
const WINDOW_HOURS = 24;   // meddig előre nézzen a tippekhez/kombikhoz
const MIN_SINGLE_ODDS = 1.50;   // single tippnél minimum odds (a kombi lábakra NEM vonatkozik)

let history    = loadHistory();
console.log(`History betöltve: ${history.length} tipp`);

// Meglévő duplikált kombik eltávolítása (azonos láb-halmaz). Lezártat előnyben tartunk,
// egyébként a legrégebbit; a duplikátumokat töröljük.
(function dedupeExistingCombos() {
  const combos = history.filter(t => t.type === "combo").sort((a, b) => {
    const sa = (a.result && a.result !== "pending") ? 0 : 1;
    const sb = (b.result && b.result !== "pending") ? 0 : 1;
    return sa - sb || (a.addedAt || "").localeCompare(b.addedAt || "");
  });
  const seen = new Set(), remove = new Set();
  for (const c of combos) {
    const k = comboKey(c);
    if (seen.has(k)) remove.add(c.id); else seen.add(k);
  }
  if (remove.size) {
    history = history.filter(t => !remove.has(t.id));
    saveHistory();
    console.log(`Duplikált kombik eltávolítva: ${remove.size}`);
  }
})();

// Single tippek duplikáció-szűrése: kiesik, ha ugyanarra a meccsre (laza névegyezés:
// magyar/angol név, fordított sorrend) már van függő single/free tipp a history-ban,
// vagy az új tippek között már szerepelt.
function dedupeSingles(tips, hist = []) {
  const isOpenT = t => !t.result || t.result === "pending";
  const taken = hist.filter(t => (t.type === "ai" || t.type === "free") && isOpenT(t) && t.match).map(t => ({ match: t.match }));
  const out = [];
  for (const t of tips) {
    if (findMatchEntry(taken, t.match)) { console.log(`Single kiszűrve (duplikátum – erre a meccsre már van függő tipp): ${t.match} – ${t.pick}`); continue; }
    taken.push({ match: t.match });
    out.push(t);
  }
  return out;
}

// Meglévő duplikált FÜGGŐ single tippek eltávolítása (ugyanaz a meccs). Induláskor fut (app.listen),
// mert a névegyeztető segédfüggvények konstansai csak lejjebb jönnek létre. Csak a még
// jóvá nem hagyott, ki nem küldött példányt töröljük; ha mind jóváhagyott/kiküldött, nem nyúlunk hozzá.
function dedupeExistingSingles() {
  const isOpenT = t => !t.result || t.result === "pending";
  const singles = history.filter(t => (t.type === "ai" || t.type === "free") && isOpenT(t) && t.match)
    .sort((a, b) => (isApproved(b) - isApproved(a)) || (!!b.sent - !!a.sent) || (a.addedAt || "").localeCompare(b.addedAt || ""));
  const kept = [], remove = new Set();
  for (const t of singles) {
    if (findMatchEntry(kept, t.match) && t.type === "ai" && !t.custom && t.approved === false && !t.sent) remove.add(t.id);
    else kept.push({ match: t.match });
  }
  if (remove.size) {
    history = history.filter(t => !remove.has(t.id));
    saveHistory();
    aiTips = history.filter(t => t.type === "ai" && (!t.result || t.result === "pending"));
    console.log(`Duplikált függő single tippek eltávolítva: ${remove.size}`);
  }
}

// Pending (még le nem zárt) AI tippek visszaállítása szerver-újraindítás után.
// FONTOS: dátumtól függetlenül minden pending tipp visszakerül, mert egy tipp
// gyakran az előző napon lett felvéve a mai/esti meccsre – ezeknek is látszaniuk kell.
let latestTips = [];   // (megszűnt value tippek – üresen tartva a kompatibilitásért)
let freeTips = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));
let aiTips     = history.filter(t => t.type === "ai"    && (!t.result || t.result === "pending"));
let comboTips  = history.filter(t => t.type === "combo" && (!t.result || t.result === "pending"));
console.log(`Visszaállítva: ${aiTips.length} AI tipp + ${comboTips.length} kombi`);
// Egyszeri javítás: kézzel nyertesre állított kombi, amelyen az automatikus x0 kifizetés / vesztes láb maradt
{
  let fixed = 0;
  history = history.map(t => {
    if (t.type !== "combo" || t.result !== "won" || !t.manual ||
        !(t.comboPayout === 0 || (t.legs || []).some(l => l.result === "lost"))) return t;
    fixed++;
    const legs = (t.legs || []).map(l => ({ ...l, result: l.result === "push" ? "push" : "won" }));
    return { ...t, legs, comboPayout: parseFloat(legs.reduce((p, l) => p * (l.result === "push" ? 1 : (parseFloat(l.odds) || 1)), 1).toFixed(2)) };
  });
  if (fixed) { saveHistory(); console.log(`Javítva: ${fixed} kézzel nyertesre állított kombi (kifizetés, lábak)`); }
}

// ── Magyar idő ────────────────────────────────────────────
function getHungarianTime() {
  const huStr = new Date().toLocaleString("en-US", { timeZone: "Europe/Budapest", hour12: false });
  const hu    = new Date(huStr);
  return { hour: hu.getHours(), minute: hu.getMinutes(), day: hu.getDay() };
}

function huTime(isoDate) {
  return new Date(isoDate).toLocaleString("hu-HU", {
    timeZone: "Europe/Budapest", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  });
}

function todayHU() {
  // "2026. 07. 02. 23:31:14" → "2026. 07. 02." (nap, nem csak év)
  const p = new Date().toLocaleString("hu-HU", { timeZone: "Europe/Budapest" }).split(" ");
  return p.slice(0, 3).join(" ");
}

// ── Telegram ──────────────────────────────────────────────
// Admin privát üzenet (reggeli összegző, VIP tipp értesítő) – 1 retry timeout esetén
async function sendTelegram(text, attempt = 1) {
  if (!TG_BOT_TOKEN || !TG_PRIVATE_CHAT_ID) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const r = await fetch(`https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TG_PRIVATE_CHAT_ID, text, parse_mode: "HTML" }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    const data = await r.json();
    if (!data.ok) console.error("Telegram (privát) hiba:", JSON.stringify(data));
    else console.log("Telegram privát: üzenet elküldve ✓");
  } catch (e) {
    if (attempt === 1) {
      console.warn(`Telegram (privát) timeout/hiba – újrapróbálkozás 10s múlva...`);
      setTimeout(() => sendTelegram(text, 2), 10000);
    } else {
      console.error("Telegram (privát) hiba (2. kísérlet):", String(e.message || e).replaceAll(TG_BOT_TOKEN, "[redaktálva]"));
    }
  }
}

// Publikus csatorna üzenet (csak ingyenes tippek)
// Hálózati hiba (pl. ECONNRESET) esetén automatikusan újrapróbálja.
async function sendToChannel(text) {
  if (!TG_BOT_TOKEN || !TG_CHAT_ID) {
    const error = !TG_BOT_TOKEN ? "TG_BOT_TOKEN nincs beállítva" : "TG_CHAT_ID nincs beállítva";
    console.error("Telegram (csatorna) hiba:", error);
    return { ok: false, error };
  }
  const clean = value => String(value ?? "").replaceAll(TG_BOT_TOKEN, "[redaktálva]");
  let lastError = "Ismeretlen Telegram-hiba";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      let r;
      try {
        r = await fetch(`https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: "HTML" }),
          signal: ctrl.signal
        });
      } finally {
        clearTimeout(timer);
      }
      const data = await r.json();
      if (data.ok) {
        console.log("Telegram csatorna: üzenet elküldve ✓");
        return { ok: true };
      }
      lastError = clean(data.description || JSON.stringify(data));
      // API-hibánál (pl. jogosultság, rossz chat ID) az újrapróbálás nem segít.
      break;
    } catch (e) {
      lastError = clean(e.message || e);
      if (attempt < 3) {
        console.warn(`Telegram (csatorna) hálózati hiba – újrapróbálkozás (${attempt + 1}/3)...`);
        await new Promise(resolve => setTimeout(resolve, attempt * 3000));
      }
    }
  }
  console.error("Telegram (csatorna) hiba:", lastError);
  return { ok: false, error: lastError };
}

// ── Ázsiai kiértékelés ────────────────────────────────────
// Egész/fél vonal: won/lost/push. Negyedes vonal (x.25 / x.75): a tét két fél
// fogadásra bomlik a két szomszédos vonalon → won / half_won / push / half_lost / lost.
// x  = realizált érték (hendikepnél: sajátGól-ellenGól; over-nél: összGól)
// line = az a vonal, amit meg kell haladni a nyeréshez
function settleQuarter(x, line) {
  const L = Math.round(line * 4) / 4;            // 0.25-ös rácsra igazítás
  if (Number.isInteger(L * 2)) {                 // egész vagy fél vonal → egy fogadás
    return x > L ? "won" : x < L ? "lost" : "push";
  }
  const s1 = Math.sign(x - (L - 0.25));          // alsó fél-vonal
  const s2 = Math.sign(x - (L + 0.25));          // felső fél-vonal
  const sum = s1 + s2;                           // -2..+2
  if (sum === 2)  return "won";                  // mindkét fél nyer
  if (sum === 1)  return "half_won";             // egyik nyer, másik visszajár
  if (sum === -1) return "half_lost";            // egyik veszt, másik visszajár
  if (sum === 0)  return "push";                 // (negyedesnél gyakorlatilag nem fordul elő)
  return "lost";                                 // mindkét fél veszt
}

const SETTLED = ["won", "lost", "push", "half_won", "half_lost"];
// Egy lezárt tipp profitja egységben, a tipp tétjével (stake) szorozva.
function tipProfit(t) {
  const o = parseFloat(t.odds) || 0;
  let p;
  switch (t.result) {
    case "won":       p = o - 1; break;
    case "half_won":  p = (o - 1) / 2; break;
    case "lost":      p = -1; break;
    case "half_lost": p = -0.5; break;
    default:          p = 0;                     // push
  }
  return p * tiers.stakeOf(t);
}
const stakedSum = list => list.reduce((a, t) => a + tiers.stakeOf(t), 0);
function nowHu() {
  return new Date().toLocaleString("hu-HU", { timeZone: "Europe/Budapest" });
}

// AI tippek: foci meccsek elemzése valós odds és web keresés alapján.
function isFootballAi(t) {
  if (t.type === "value") return false;
  return /soccer|foci|⚽/i.test((t.sport || "") + " " + (t.sportLabel || ""));
}

// ── Statisztika számítás ──────────────────────────────────
function calcStats() {
  const tips     = history.filter(isFootballAi);
  const won      = tips.filter(t => t.result === "won").length;
  const lost     = tips.filter(t => t.result === "lost").length;
  const push     = tips.filter(t => t.result === "push").length;
  const halfWon  = tips.filter(t => t.result === "half_won").length;
  const halfLost = tips.filter(t => t.result === "half_lost").length;
  const pend     = tips.filter(t => !t.result || t.result === "pending").length;
  const settled  = tips.filter(t => SETTLED.includes(t.result));
  const profit   = settled.reduce((s,t) => s + tipProfit(t), 0);
  // Win% – a fél eredmények fél súllyal, a visszajárók (push) kihagyva
  const decidedW = won + halfWon * 0.5;
  const decidedN = won + lost + halfWon + halfLost;
  const wr        = decidedN ? ((decidedW/decidedN)*100).toFixed(0)+"%" : "–";
  const roi       = settled.length ? ((profit/stakedSum(settled))*100).toFixed(1) : "–";
  const profitStr = settled.length ? (profit>=0?"+":"")+profit.toFixed(2) : "–";
  const roiStr    = roi!=="–" ? (profit>=0?"+":"")+roi+"%" : "–";
  return { total: tips.length, won, lost, push, halfWon, halfLost, pend, wr, profitStr, roiStr };
}

// Egy kombi profitja egységben (comboPayout - 1); lezáratlannál 0.
function comboProfit(t) {
  if (!SETTLED.includes(t.result)) return 0;
  const payout = t.comboPayout != null ? t.comboPayout
               : (t.result === "won" ? (parseFloat(t.odds) || 0) : t.result === "push" ? 1 : 0);
  return (payout - 1) * tiers.stakeOf(t);
}
// ── Kombi statisztika (külön a singlektől) ────────────────
function calcComboStats() {
  const c       = history.filter(t => t.type === "combo" && !tiers.isBuli(t));
  const settled = c.filter(t => SETTLED.includes(t.result));
  const won     = c.filter(t => t.result === "won").length;
  const lost    = c.filter(t => t.result === "lost").length;
  const pend    = c.filter(t => !t.result || t.result === "pending").length;
  const profit  = settled.reduce((s,t) => s + comboProfit(t), 0);
  const roi     = settled.length ? ((profit/stakedSum(settled))*100).toFixed(1) : "–";
  return { total: c.length, won, lost, pend, settled: settled.length,
    profitStr: settled.length ? (profit>=0?"+":"")+profit.toFixed(2) : "–",
    roiStr: roi!=="–" ? (profit>=0?"+":"")+roi+"%" : "–" };
}

function buildStatsMsg(title) {
  // Ugyanaz a számítás mint az /api/admin/stats endpointban → track record oldallal konzisztens
  const SETTLED_RES = ["won", "lost", "push", "half_won", "half_lost"];
  const allSettled = uniqById([...history, ...comboTips]).filter(t => isApproved(t) && SETTLED_RES.includes(t.result) && !tiers.isBuli(t));
  const won      = allSettled.filter(t => t.result === "won").length;
  const lost     = allSettled.filter(t => t.result === "lost").length;
  const halfWon  = allSettled.filter(t => t.result === "half_won").length;
  const halfLost = allSettled.filter(t => t.result === "half_lost").length;
  const push     = allSettled.filter(t => t.result === "push").length;
  const pend     = history.filter(t => isApproved(t) && !tiers.isBuli(t) && (!t.result || t.result === "pending")).length;
  const decN     = won + lost + halfWon + halfLost;
  const wr       = decN ? (((won + halfWon * 0.5) / decN) * 100).toFixed(1) + "%" : "–";
  const profit   = allSettled.reduce((sum, t) => {
    if (t.type === "combo") {
      const p = parseFloat(t.comboPayout);
      return sum + (isNaN(p) ? (t.result === "won" ? (parseFloat(t.odds)||1)-1 : -1) : p - 1) * tiers.stakeOf(t);
    }
    return sum + statProfit(t);
  }, 0);
  const roi       = allSettled.length ? ((profit / stakedSum(allSettled)) * 100).toFixed(1) : "–";
  const profitStr = allSettled.length ? (profit >= 0 ? "+" : "") + profit.toFixed(2) : "–";
  const roiStr    = roi !== "–" ? (profit >= 0 ? "+" : "") + roi + "%" : "–";
  const pushTotal = push + halfWon + halfLost;

  return `📈 <b>${title}</b>\n`+
    `📅 ${new Date().toLocaleDateString("hu-HU")}\n\n`+
    `📊 <b>Összesítés</b> <i>(single + kombi + free)</i>\n`+
    `Lezárt tipp: <b>${allSettled.length}</b>\n`+
    `⏳ Folyamatban: <b>${pend}</b>\n`+
    `✅ Nyert: <b>${won}</b>\n`+
    `❌ Vesztett: <b>${lost}</b>\n`+
    `↩️ Visszajár: <b>${pushTotal}</b>\n\n`+
    `📉 <b>Teljesítmény</b>\n`+
    `Win %: <b>${wr}</b>\n`+
    `Profit: <b>${profitStr} egység</b>\n`+
    `ROI: <b>${roiStr}</b>`;
}

// ── Poisson value filter ──────────────────────────────────
// Valódi gólstatisztikákból (football-data.org tabella) becsüljük a várható gólszámot (λ),
// és ezt vetjük össze a fogadóirodák oddsaival. Csak azokra a ligákra működik, amelyekhez
// van football-data tabella (lásd FD_LABEL_MAP); a többi meccs Poisson-jelölés nélkül megy.

// Poisson P(X=k) – λ és k alapján
function _poissonPmf(lambda, k) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logP = -lambda + k * Math.log(lambda);
  for (let i = 1; i <= k; i++) logP -= Math.log(i);
  return Math.exp(logP);
}

// 1X2 + Over N + BTTS valószínűségek Poisson-modellel
function _computePoissonProbs(lambdaHome, lambdaAway, overLine = 2.5) {
  const MAX_GOALS = 10;
  let pH = 0, pD = 0, pA = 0, pBTTS = 0, pOver = 0;
  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = _poissonPmf(lambdaHome, i) * _poissonPmf(lambdaAway, j);
      if (i > j) pH += p;
      else if (i === j) pD += p;
      else pA += p;
      if (i > 0 && j > 0) pBTTS += p;
      if (i + j > overLine) pOver += p;
    }
  }
  return { home: pH, draw: pD, away: pA, btts: pBTTS, over: pOver };
}

const H1_GOAL_SHARE = 0.45;     // a gólok kb. 45%-a esik az 1. félidőben
// P(X > line) egy Poisson-változóra (.5-ös vonal)
function _poissonOver(lambda, line) {
  let cdf = 0;
  for (let k = 0; k <= Math.floor(line); k++) cdf += _poissonPmf(lambda, k);
  return 1 - cdf;
}

const POISSON_EDGE_MIN   = 5.0;  // +5% edge felett "value" a piac
const POISSON_PRIOR_GAMES = 10;  // ennyi "átlagos" meccsel húzzuk a ligaátlag felé a csapatokat (kis minta ellen –
                                 // 4-gyel a szezon elején túl szélsőséges λ-k jöttek, minden modellezett tipp FREE-only lett)
const POISSON_MIN_LEAGUE_GAMES = 10;  // ennél kevesebb lejátszott ligameccsnél nem modellezünk

// λ becslés a tabellából: támadó-/védekezőerő a lőtt/kapott gólokból, a ligaátlag felé húzva,
// a hazai pálya előnye a liga hazai/idegenbeli gólátlagából.
function _lambdaFromStandings(league, home, away) {
  const k = POISSON_PRIOR_GAMES;
  const avg = (league.homeAvg + league.awayAvg) / 2;           // gól / csapat / meccs
  const rate = (goals, played) => (goals + k * avg) / (played + k) / avg;
  const attH = rate(home.scored,   home.played), defH = rate(home.conceded, home.played);
  const attA = rate(away.scored,   away.played), defA = rate(away.conceded, away.played);
  return {
    lambdaHome: league.homeAvg * attH * defA,
    lambdaAway: league.awayAvg * attA * defH,
  };
}

// A fő value filter függvény: matchList bemenetre visszaadja a value market-eket meccsenként
// Visszatér: Map { matchName → { lambdaHome, lambdaAway, markets: [{market, name, modelProb, impliedProb, edge}], hasValue, valueMarkets } }
async function computePoissonEdge(matchList) {
  const result = new Map();
  let noLeague = 0, noTeam = 0;

  for (const m of matchList) {
    const code = FD_LABEL_MAP[m.sport];
    if (!code) { noLeague++; continue; }
    const stats = await getLeagueStats(code);
    if (!stats || stats.league.games < POISSON_MIN_LEAGUE_GAMES) { noLeague++; continue; }

    const parts = String(m.match || "").split(/\s+vs\.?\s+/i);
    if (parts.length !== 2) continue;
    const [homeName, awayName] = parts;
    const home = findTeam(stats.teams, homeName), away = findTeam(stats.teams, awayName);
    if (!home || !away || home === away) { noTeam++; continue; }

    const { lambdaHome, lambdaAway } = _lambdaFromStandings(stats.league, home, away);
    const base = _computePoissonProbs(lambdaHome, lambdaAway, 2.5);

    // Piaci valószínűség: az irodák mediánjából, árrés nélkül (fairProb). A legjobb oddsból
    // számolt esély túl alacsony lenne, és ezzel a modell értéket "találna", ahol nincs.
    const impliedProb = {};
    for (const o of (m.odds || [])) impliedProb[`${o.market}|${o.name}`] = o.fairProb || 1 / o.odds;

    const markets = [];
    const addEdge = (market, name, modelProb, extra = {}) => {
      const imp = impliedProb[`${market}|${name}`];
      if (!imp) return;
      markets.push({ market, name, ...extra,
        modelProb:   Math.round(modelProb * 1000) / 10,
        impliedProb: Math.round(imp * 1000) / 10,
        edge:        Math.round((modelProb - imp) * 1000) / 10 });
    };

    // 1X2
    for (const o of (m.odds || []).filter(o => o.market === "1X2")) {
      if (/^(draw|döntetlen|x)$/i.test(o.name)) addEdge("1X2", o.name, base.draw);
      else if (o.name === homeName) addEdge("1X2", o.name, base.home);
      else if (o.name === awayName) addEdge("1X2", o.name, base.away);
    }
    // Over / Under – csak .5-ös vonalak (a negyedes ázsiai vonalakat a modell nem kezeli)
    for (const o of (m.odds || []).filter(o => /^(Over|Under) \d+\.5$/.test(o.market))) {
      const line = parseFloat(o.market.split(" ")[1]);
      const pOver = _computePoissonProbs(lambdaHome, lambdaAway, line).over;
      addEdge(o.market, o.name, o.market.startsWith("Over") ? pOver : 1 - pOver);
    }
    // Csapat gólszáma: a csapat λ-ja · 1. félidő gólszáma: a teljes λ kb. 45%-a
    for (const o of (m.odds || []).filter(o => /^Csapat (Over|Under) \d+\.5$/.test(o.market))) {
      const side = o.team === homeName || nameSim(normTeam(o.team), normTeam(homeName)) ? "home"
                 : o.team === awayName || nameSim(normTeam(o.team), normTeam(awayName)) ? "away" : null;
      if (!side) continue;
      const p = _poissonOver(side === "home" ? lambdaHome : lambdaAway, o.point);
      addEdge(o.market, o.name, o.side === "Over" ? p : 1 - p, { team: side === "home" ? homeName : awayName });
    }
    const lambdaH1 = H1_GOAL_SHARE * (lambdaHome + lambdaAway);
    for (const o of (m.odds || []).filter(o => /^1F (Over|Under) \d+\.5$/.test(o.market))) {
      const p = _poissonOver(lambdaH1, o.point);
      addEdge(o.market, o.name, o.side === "Over" ? p : 1 - p);
    }

    const valueMarkets = markets.filter(mk => mk.edge >= POISSON_EDGE_MIN && !/(^|\s)Under /.test(mk.market));
    result.set(m.match, {
      lambdaHome: Math.round(lambdaHome * 100) / 100,
      lambdaAway: Math.round(lambdaAway * 100) / 100,
      markets, hasValue: valueMarkets.length > 0, valueMarkets,
    });
  }

  const withValue = [...result.values()].filter(v => v.hasValue).length;
  console.log(`Poisson value filter (tabella alapú): ${result.size}/${matchList.length} meccs modellezve, ${withValue} meccsnél +${POISSON_EDGE_MIN}%+ edge` +
    (noLeague || noTeam ? ` · kihagyva: ${noLeague} (nincs tabella a ligához), ${noTeam} (csapat nem azonosítható)` : ""));
  return result;
}

// Egy generált tipphez tartozó Poisson-adat (a tippel együtt eltároljuk, hogy később
// kiértékelhető legyen: a value-s tippek tényleg jobban teljesítenek-e).
function poissonForTip(pe, market, pick, match) {
  if (!pe) return null;
  const txt = x => String(x || "").toLowerCase().replace(/,/g, ".");
  const mk = txt(market), pk = txt(pick);
  const lineM = (mk.match(/\d+\.5/) || pk.match(/\d+\.5/));
  let found = null;
  const sp = specialPick(market, pick);
  if (sp) {
    if (sp.kind === "h1") found = pe.markets.find(x => x.market === `1F ${sp.side} ${sp.line}`);
    else if (sp.kind === "team") found = pe.markets.find(x => x.market === `Csapat ${sp.side} ${sp.line}` && x.team &&
                                                         nameSim(normTeam(x.team), normTeam(sp.team)));
  } else if (lineM && /under|kevesebb/.test(pk + " " + mk)) found = pe.markets.find(x => x.market === `Under ${lineM[0]}`);
  else if (lineM && /over|több/.test(pk + " " + mk))  found = pe.markets.find(x => x.market === `Over ${lineM[0]}`);
  else if (mk === "1x2" || /győzelem|döntetlen|draw/.test(pk)) {
    const [home, away] = String(match || "").split(/\s+vs\.?\s+/i);
    const oneX2 = pe.markets.filter(x => x.market === "1X2");
    if (/^(x|döntetlen|draw)$/.test(pk.trim())) found = oneX2.find(x => /^(draw|döntetlen|x)$/i.test(x.name));
    else if (/hazai|^1$/.test(pk.trim())) found = oneX2.find(x => x.name === home);
    else if (/vendég|^2$/.test(pk.trim())) found = oneX2.find(x => x.name === away);
    else found = oneX2.find(x => !/^(draw|döntetlen|x)$/i.test(x.name) && findTeam({ [x.name]: { name: x.name } }, pick));
  }
  return found
    ? { edge: found.edge, modelProb: found.modelProb, impliedProb: found.impliedProb, value: found.edge >= POISSON_EDGE_MIN }
    : null;
}

// ── Oddsok feldolgozása ──────────────────────────────────
// Kimenetenként a legjobb odds (ezt kapja a tipp) és az irodák mediánja (ebből számoljuk az
// árrés nélküli piaci esélyt – a legjobb odds túl optimista képet adna). Piacok:
//   1X2 · gólszám (Over/Under) · hendikep · csapat gólszáma ("Csapat Over 1.5") · 1. félidő gólszáma ("1F Over 0.5")
// A csapat- és félidős piacokat az Odds API csak meccsenkénti (event) lekérdezésben adja.
function buildOddsEntries(bookmakers) {
  const bms = (bookmakers || []).filter(bm => !EXCLUDED_BM.includes(bm.key) && bm.markets?.length > 0);
  const collect = (key, build) => {
    const acc = {};
    for (const bm of bms) {
      for (const o of bm.markets.find(m => m.key === key)?.outcomes || []) {
        const b = build(o);
        if (!b) continue;
        const a = acc[b.id] || (acc[b.id] = { ...b.entry, prices: [], odds: 0, bookmaker: "" });
        a.prices.push(o.price);
        if (o.price > a.odds) { a.odds = o.price; a.bookmaker = bm.title; }
      }
    }
    return Object.values(acc).map(({ prices, ...e }) => ({
      ...e, odds: parseFloat(e.odds.toFixed(2)), median: parseFloat(median(prices).toFixed(3)),
    }));
  };
  const ou = o => o.name === "Over" || o.name === "Under";
  const all = [
    ...collect("h2h", o => ({ id: o.name, entry: { market: "1X2", name: huTeam(o.name) } })),
    ...collect("totals", o => ou(o)
      ? { id: `${o.name} ${o.point}`, entry: { market: `${o.name} ${o.point}`, name: `${o.name} ${o.point}`, point: o.point } } : null),
    ...collect("spreads", o => ({ id: `${o.name}_${o.point}`, entry: {
      market: `Hendikep ${o.point > 0 ? "+" : ""}${o.point}`, name: `${huTeam(o.name)} ${o.point > 0 ? "+" : ""}${o.point}`, point: o.point } })),
    ...collect("team_totals", o => ou(o) && o.description
      ? { id: `${o.description}_${o.name}_${o.point}`, entry: { market: `Csapat ${o.name} ${o.point}`, name: `${huTeam(o.description)} ${o.name} ${o.point}`,
          team: huTeam(o.description), side: o.name, point: o.point } } : null),
    ...collect("totals_h1", o => ou(o)
      ? { id: `${o.name} ${o.point}`, entry: { market: `1F ${o.name} ${o.point}`, name: `1. félidő ${o.name} ${o.point}`, side: o.name, point: o.point } } : null),
  ];
  addFairProbs(all);
  return all;
}

// ── Piaci esély és érték (EV) ────────────────────────────
const median = arr => { const a = [...arr].sort((x, y) => x - y), n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : 0; };
// Árrés nélküli piaci esély (fairProb) minden kimenethez, az irodák mediánoddsából:
// 1X2 a 3 kimenet, gólszám az Over/Under pár, hendikep a két csapat ellentétes vonala szerint normálva.
function addFairProbs(odds) {
  const norm = group => {
    const inv = group.map(o => 1 / (o.median || o.odds));
    const sum = inv.reduce((a, b) => a + b, 0);
    if (group.length >= 2 && sum > 0) group.forEach((o, i) => { o.fairProb = Math.round(inv[i] / sum * 10000) / 10000; });
  };
  norm(odds.filter(o => o.market === "1X2"));
  const tot = {};
  odds.filter(o => /^(Over|Under) /.test(o.market)).forEach(o => (tot[o.point] = tot[o.point] || []).push(o));
  Object.values(tot).forEach(g => g.length === 2 && norm(g));
  const pairBy = (re, keyOf) => {
    const g = {};
    odds.filter(o => re.test(o.market)).forEach(o => (g[keyOf(o)] = g[keyOf(o)] || []).push(o));
    Object.values(g).forEach(x => x.length === 2 && norm(x));
  };
  pairBy(/^Csapat (Over|Under) /, o => `${o.team}|${o.point}`);   // csapat gólszáma: Over/Under pár
  pairBy(/^1F (Over|Under) /, o => String(o.point));               // 1. félidő gólszáma
  const hcp = odds.filter(o => /^Hendikep/.test(o.market));
  const used = new Set();
  for (const a of hcp) {
    if (used.has(a)) continue;
    const b = hcp.find(x => x !== a && !used.has(x) && x.point === -a.point && x.name.replace(/\s+[-+]?[\d.]+$/, "") !== a.name.replace(/\s+[-+]?[\d.]+$/, ""));
    if (b) { used.add(a); used.add(b); norm([a, b]); }
  }
}

// A TippmixPro jellemzően a piaci legjobb oddsnál kevesebbet ad (kb. 4–6%-kal). Amíg az admin
// nem írja be a valós oddsot, az EV-t ezzel a becsült TippmixPro-oddsszal számoljuk.
const TMP_FACTOR      = parseFloat(process.env.TMP_FACTOR) || 0.95;
const FREE_ONLY_GAP   = 10;  // modell és piac eltérése (százalékpont), e fölött a tipp csak free lehet
const MODEL_WEIGHT    = 0.5; // az EV-hez a modell és a piac keveréke (a modell kis mintán túl magabiztos)
const AI_SUSPECT_GAP  = 10;  // az AI saját esélybecslése ennyi százalékpontnál jobban eltér a piactól → gyanús
const VIP_MIN_EV      = 3;   // legalább ennyi % EV kell a VIP-hez
// A 472 lezárt tipp elemzése (2026. júl.–nov.) alapján:
// - BTTS-Igen: 16 tippből 10 vesztes (−28% ROI) → csak 1,80+ TMP-oddson, és VIP-hez szigorúbb EV kell
// - 2,10–2,50 közötti TMP-oddsú single: −7% ROI (az 1,50–1,90-es sáv +10–12%) → VIP-hez szigorúbb EV kell
// - kombi: a 3 lábas −10%, a 2,5 feletti eredő odds veszteséges, a 2,0–2,5-ös sáv +12% → csak 2 láb, 2,00–2,50
const VIP_STRICT_EV     = 5;      // ennyi % EV kell a "kockázatos" kategóriákban a VIP-hez
const BTTS_MIN_TMP_ODDS = 1.80;   // ez alatti BTTS-Igen single nem kerül be
const RISKY_ODDS_BAND   = [2.10, 2.50];   // ebben a TMP-odds sávban szigorúbb EV kell
const COMBO_MIN_ODDS    = 2.00, COMBO_MAX_ODDS = 2.50;   // 2 lábas kombi eredő odds-sávja
// Kupameccsen (BL/EL/KL, nemzeti kupák) a hazai favorit győzelme a tapasztalatok szerint
// rendszeresen elbukott 1,90 alatti oddson (Porto–PSV, Fener–Slavia, Bodø–Lille) – ott nem VIP.
const CUP_HOME_FAV_MIN_ODDS = 1.90;
const CUP_RE = /(^|[^a-z])(BL|EL|KL)([^a-z]|$)|bajnokok lig|európa-lig|europa lig|konferencia|champions|conference|selejtező|kupa|pokal|\bcup\b|copa|coupe|coppa|taça|taca|beker|libertadores|sudamericana/i;
function isCupLabel(label) { return CUP_RE.test(String(label || "").replace(/^⚽\s*/, "")); }
// Hazai 1X2 győzelemre szól-e a tipp
function isHomeWinPick(t) {
  const c = canonPick(t.market, t.pick);
  if (c.kind !== "1x2" || c.team === "draw") return false;
  const home = normTeam(String(t.match || "").split(/\s+vs\.?\s+/i)[0]);
  return !!home && nameSim(c.team, home);
}
function strictEvReason(t, tmpOdds) {
  if (canonPick(t.market, t.pick).kind === "btts") return "BTTS";
  if (tmpOdds >= RISKY_ODDS_BAND[0] && tmpOdds < RISKY_ODDS_BAND[1]) return `${RISKY_ODDS_BAND[0].toFixed(2)}–${RISKY_ODDS_BAND[1].toFixed(2)} odds-sáv`;
  return null;
}
function tipValuation(t) {
  if (t.type === "combo") return null;
  const odds = parseFloat(t.odds);
  if (!(odds > 1)) return null;
  const tmpOdds = t.oddsManual ? odds : parseFloat((odds * TMP_FACTOR).toFixed(2));
  const market = t.marketProb != null ? t.marketProb : null;                      // 0..1
  const model  = t.poisson && t.poisson.modelProb != null ? t.poisson.modelProb / 100 : null;
  const pct = x => Math.round(x * 1000) / 10;
  // EV a modell és a piac keverékéből (ha nincs piaci esély, csak a modellből)
  const blend    = model != null ? (market != null ? MODEL_WEIGHT * model + (1 - MODEL_WEIGHT) * market : model) : null;
  const ev       = blend  != null ? pct(blend  * tmpOdds - 1) : null;
  const marketEv = market != null ? pct(market * tmpOdds - 1) : null;
  const gap      = model != null && market != null ? pct(Math.abs(model - market)) : null;
  const freeOnly = gap != null && gap > FREE_ONLY_GAP;
  // Az AI saját becslése: csak tájékoztató (a VIP-ok címke nem épül rá), de a nagy piaci eltérés gyanús
  const ai       = t.aiProb != null ? t.aiProb : null;
  const aiGap    = ai != null && market != null ? pct(Math.abs(ai - market)) : null;
  // Kupás hazai favorit 1,90 alatt: nem lehet VIP (lásd CUP_HOME_FAV_MIN_ODDS)
  const cupFavBlock = isCupLabel(t.sportLabel) && isHomeWinPick(t) && tmpOdds < CUP_HOME_FAV_MIN_ODDS;
  // Szigorúbb EV-küszöb a tapasztalat szerint gyengén teljesítő kategóriákban (BTTS, 2,10–2,50 sáv)
  const strictReason = strictEvReason(t, tmpOdds);
  const evNeeded = strictReason ? VIP_STRICT_EV : VIP_MIN_EV;
  // Minimális elfogadható TippmixPro-odds: ennél kevesebb oddson a tipp negatív várható értékű
  const refProb  = blend != null ? blend : market;
  const minOdds  = refProb > 0 ? Math.round(100 / refProb) / 100 : null;
  return {
    tmpOdds, estimated: !t.oddsManual,
    marketProb: market != null ? pct(market) : null, modelProb: model != null ? pct(model) : null,
    blendProb: blend != null ? pct(blend) : null, minOdds, cupFavBlock, evNeeded, strictReason,
    ev, marketEv, gap, freeOnly, vipOk: ev == null ? null : (ev >= evNeeded && !freeOnly && !cupFavBlock),
    aiProb: ai != null ? pct(ai) : null, aiEv: ai != null ? pct(ai * tmpOdds - 1) : null,
    aiGap, aiSuspicious: aiGap != null && aiGap > AI_SUSPECT_GAP,
  };
}
// Csak az adminnak szóló mezők – a publikus válaszokból kiszűrjük
const INTERNAL_TIP_FIELDS = ["risk", "valuation", "marketProb", "oddsManual", "aiProb", "warnings", "openOdds", "closing", "clv", "closingEv", "eventLookupAt"];

// Az indoklás gyanús elemei – figyelmeztetés az adminnak (a tippet nem dobjuk el, mert pl. egymás
// elleni eredménynél a régi dátum megengedett):
// - az aktuális szezonnál régebbi évszám; - irreális (4 feletti) gól/meccs érték;
// - "N gól" és "M meccs" együtt, ahol N/M > 4.
function noteWarnings(note, now = new Date()) {
  const txt = String(note || "");
  const out = [];
  const seasonStart = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  const oldYears = [...new Set((txt.match(/\b20\d{2}\b/g) || []).map(Number).filter(y => y < seasonStart))];
  if (oldYears.length) out.push(`régi évszám: ${oldYears.join(", ")} (aktuális szezon: ${seasonStart}-től) – csak egymás elleni eredménynél elfogadható`);
  const num = x => parseFloat(String(x).replace(",", "."));
  const rates = [
    ...[...txt.matchAll(/(\d+(?:[.,]\d+)?)\+?\s*(?:lőtt|szerzett|kapott)?\s*gól\s*\/\s*(?:meccs|mérkőzés)/gi)].map(m => num(m[1])),
    ...[...txt.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:gólt?\s*)?(?:meccsenként|mérkőzésenként)/gi)].map(m => num(m[1])),
  ].filter(v => v > 4);
  if (rates.length) out.push(`irreális gólátlag: ${rates.join(", ")} gól/meccs`);
  const goals = [...txt.matchAll(/(\d+)\s*(?:lőtt|szerzett|kapott|rúgott)\s*gól/gi)].map(m => +m[1]);
  const games = [...txt.matchAll(/(\d+)\s*(?:meccs|mérkőzés|forduló)/gi)].map(m => +m[1]).filter(n => n > 0);
  if (goals.length && games.length) {
    const g = Math.max(...goals), n = Math.max(...games);
    if (g / n > 4) out.push(`gyanús arány: ${g} gól ${n} meccsen`);
  }
  return out;
}
// Az indoklás valóban erről a meccsről szól-e: legalább az egyik csapat neve szerepeljen benne,
// és ne egy másik meccs mindkét csapata (másolt indoklás, pl. Levante–Athletic adat a Lille-tippben).
// Visszatér: { ownMentioned, otherMatch }
function noteMatchCheck(note, match, matchList = []) {
  const txt = " " + teamTokens(note).join(" ") + " ";
  const toksOf = name => teamTokens(name).filter(x => x.length >= 4);
  const has = name => { const toks = toksOf(name); return toks.length > 0 && toks.some(x => txt.includes(" " + x)); };
  const [h, a] = String(match || "").split(/\s+vs\.?\s+/i);
  // Ha a csapatnevekből nincs értelmezhető (4+ betűs) szó (pl. "PSV"), nem tudjuk ellenőrizni → elfogadjuk
  const checkable = toksOf(h).length + toksOf(a).length > 0;
  const ownMentioned = !checkable || has(h) || has(a) || has(huTeam(h || "")) || has(huTeam(a || ""));
  let otherMatch = null;
  for (const m of matchList) {
    if (!m.match || findMatchEntry([{ match: m.match }], match)) continue;
    const [oh, oa] = String(m.match).split(/\s+vs\.?\s+/i);
    if (has(oh) && has(oa) && !has(h) && !has(a)) { otherMatch = m.match; break; }
  }
  return { ownMentioned, otherMatch };
}
function publicTip(t) {
  const out = { ...t };
  INTERNAL_TIP_FIELDS.forEach(k => delete out[k]);
  if (Array.isArray(out.legs)) out.legs = out.legs.map(l => { const c = { ...l }; INTERNAL_TIP_FIELDS.forEach(k => delete c[k]); return c; });
  return out;
}

// ── AI tippek ─────────────────────────────────────────────
// Visszatér: { singles: [...], comboLegs: [...] }
// Tömör odds-szöveg a prompthoz: piaconként csoportosítva, fogadóiroda neve nélkül, csak a fő
// vonalakkal (gólszám 1,5/2,5/3,5; hendikep legfeljebb ±2,5, negyedes vonalak nélkül). A prompt
// minden webes keresés után újra beolvasódik, így a hossza közvetlenül a költséget adja.
function compactOdds(odds) {
  const groups = {};
  for (const o of odds || []) {
    if (/(^|\s)Under /.test(o.market)) continue;       // Under tipp tiltott → az AI nem is látja
    let key = o.market, label = o.name;
    if (/^Csapat (Over|Under) /.test(o.market)) {
      if (![0.5, 1.5, 2.5].includes(o.point)) continue;
      key = "Csapat gól";
    } else if (/^1F (Over|Under) /.test(o.market)) {
      if (![0.5, 1.5].includes(o.point)) continue;
      key = "1. félidő gól"; label = `${o.side} ${o.point}`;
    } else if (/^(Over|Under) /.test(o.market)) {
      const line = parseFloat(o.market.split(" ")[1]);
      if (![1.5, 2.5, 3.5].includes(line)) continue;
      key = "Gólszám";
    } else if (/^Hendikep /.test(o.market)) {
      if (!ALLOW_HANDICAP) continue;                  // hendikepet nem adunk ki → az AI nem is látja
      const pt = parseFloat(o.market.replace("Hendikep ", ""));
      if (Math.abs(pt) > 2.5 || Math.round(pt * 2) !== pt * 2) continue;
      key = "Hendikep";
    }
    (groups[key] = groups[key] || []).push(`${label} ${o.odds}`);
  }
  return Object.entries(groups).map(([k, v]) => `${k}: ${v.join(", ")}`).join(" | ");
}

function selectAiMatches(matchList) {
  // Legfeljebb MAX_AI_MATCHES meccs megy Claude-nak: több meccs hosszabb választ, lassabb és
  // drágább generálást jelent (20 meccsnél ~8 perc és ~$0.9 volt).
  const MAX_AI_MATCHES = 15;
  // Prioritás: top ligák előre, azon belül legkorábbi kezdés.
  const LEAGUE_PRIORITY = [
    "⚽ Premier League","⚽ La Liga","⚽ Bundesliga","⚽ Serie A","⚽ Ligue 1","⚽ BL",
    "⚽ EL","Konferencia Liga","selejtező","Nemzetek Ligája","Eredivisie","Primeira Liga","Championship",
    "Skót Premiership","Román Liga 1","MLS","Brazil Serie A","Argentin Primera","Liga MX"
  ];
  const sorted = [...matchList].sort((a, b) => {
    const pa = LEAGUE_PRIORITY.findIndex(l => (a.sport||"").includes(l));
    const pb = LEAGUE_PRIORITY.findIndex(l => (b.sport||"").includes(l));
    const ra = pa === -1 ? 99 : pa;
    const rb = pb === -1 ? 99 : pb;
    return ra !== rb ? ra - rb : 0;
  });
  if (matchList.length > MAX_AI_MATCHES) console.log(`AI elemzés: ${matchList.length} meccsből top ${MAX_AI_MATCHES} küldve (liga prioritás szerint)`);
  return sorted.slice(0, MAX_AI_MATCHES);
}

// Csapat gólszáma és 1. félidő gólszáma: ezeket az Odds API csak meccsenként (event-odds) adja,
// ezért csak az AI-nak küldött (≤15) meccsre kérjük le (piaconként és meccsenként ~1 kredit).
// EXTRA_MARKETS env: üres → kikapcsolva.
const EXTRA_MARKETS = (process.env.EXTRA_MARKETS ?? "team_totals,totals_h1").replace(/\s+/g, "");
async function addExtraMarkets(list) {
  const out = { calls: 0, withData: 0, quotaLeft: null, errors: [] };
  if (!EXTRA_MARKETS || !ODDS_API_KEY) return out;
  for (const m of list) {
    if (!m.eventId || !m.sportKey) continue;
    try {
      const r = await fetch(`https://api.the-odds-api.com/v4/sports/${m.sportKey}/events/${m.eventId}/odds?apiKey=${ODDS_API_KEY}&regions=eu&markets=${EXTRA_MARKETS}&oddsFormat=decimal&dateFormat=iso`);
      out.calls++;
      const left = r.headers.get("x-requests-remaining");
      if (left != null) out.quotaLeft = Number(left);
      if (!r.ok) {
        let msg = ""; try { msg = (await r.json())?.message || ""; } catch {}
        out.errors.push(`${m.match}: HTTP ${r.status}${msg ? " – " + msg : ""}`);
        if (r.status === 401 || r.status === 429) break;     // kvóta / kulcs gond → nem próbálkozunk tovább
        continue;
      }
      const ev = await r.json();
      const add = buildOddsEntries(ev.bookmakers).filter(o => /^(Csapat|1F) /.test(o.market));
      if (add.length) { m.odds = [...(m.odds || []), ...add]; out.withData++; }
    } catch (e) { out.errors.push(`${m.match}: ${e.message}`); }
  }
  console.log(`Extra piacok (${EXTRA_MARKETS}): ${out.calls} meccs lekérve, ${out.withData} meccsnél van adat` +
    (out.quotaLeft != null ? ` · Odds API maradék kredit: ${out.quotaLeft}` : "") +
    (out.errors.length ? ` · hibák: ${out.errors.slice(0, 3).join(" | ")}` : ""));
  return out;
}

// A tapasztalatok alapján kiszűrt single piacok (2026 ősz, ~75 single kiértékelése):
// hendikep 1/5, csapat gólszáma 0/2 – és döntetlent nem adunk ki. ALLOW_HANDICAP=true visszakapcsolja a hendikepet.
const ALLOW_HANDICAP  = /^(1|true|igen)$/i.test(process.env.ALLOW_HANDICAP || "");
const DROP_AI_SUSPECT = !/^(0|false|nem)$/i.test(process.env.DROP_AI_SUSPECT || "");
function singleMarketOk(t) {
  const c = canonPick(t.market, t.pick);
  let why = null;
  if (c.kind === "hcp" && !ALLOW_HANDICAP) why = "hendikep";
  else if (/^team_/.test(c.kind)) why = "csapat gólszáma";
  else if (c.kind === "1x2" && c.team === "draw") why = "döntetlen";
  if (why) console.log(`Single kiszűrve (${why} – a tapasztalatok alapján nem adunk ki ilyet): ${t.match} – ${t.market} ${t.pick}`);
  return !why;
}

async function fetchAiTips(matchList, alreadyTipped = [], poissonEdge = new Map(), rejected = []) {
  if (!ANTHROPIC_KEY) return { singles: [], comboLegs: [], error: "nincs ANTHROPIC_API_KEY" };
  if (!matchList.length) return { singles: [], comboLegs: [] };

  const capped = selectAiMatches(matchList);
  console.log(`AI elemzés: ${capped.length} meccs`);

  const matchText = capped.map(m => {
    const oddsStr = compactOdds(m.odds);
    let standingsStr = "";
    if (m.homeStandings || m.awayStandings) {
      const fmt = (d, name) => d
        ? `${name}: ${d.position}. hely | ${d.points}p | Forma: ${(d.form||"").replace(/,/g,"")} | Lőtt: ${d.scored} | Kapott: ${d.conceded}`
        : `${name}: nincs adat`;
      const [homeName, awayName] = (m.match || "").split(" vs ");
      standingsStr = `\n  Tabella/Forma: ${fmt(m.homeStandings, homeName)} | ${fmt(m.awayStandings, awayName)}`;
    }
    const [hn, an] = String(m.match || "").split(/\s+vs\.?\s+/i);
    const base = `- ${m.match} | Kezdés: ${m.commence}\n  HAZAI: ${hn} | VENDÉG: ${an} | Bajnokság: ${String(m.sport || "").replace(/^⚽\s*/, "")}\n  Valós odds: ${oddsStr}${standingsStr}`;
    const pe = poissonEdge.get(m.match);
    if (!pe) return base; // nincs Poisson adat → nem szűrjük, de nem annotáljuk
    const valueStr = pe.valueMarkets.length
      ? `\n  ✅ VALUE PIACOK (Poisson +5%+ edge): ${pe.valueMarkets.map(mk => `${mk.name} (modell: ${mk.modelProb}%, implikált: ${mk.impliedProb}%, edge: +${mk.edge}%)`).join(" | ")}`
      : `\n  ℹ️ Poisson: nincs +5%+ edge-ű piac (λH=${pe.lambdaHome} λA=${pe.lambdaAway} | legjobb edge: ${pe.markets.length ? Math.max(...pe.markets.map(mk => mk.edge)) + '%' : 'n/a'}) – tippelhető, ha a web keresés alapján megalapozott`;
    return base + valueStr;
  }).join("\n");

  const skipNote = alreadyTipped.length
    ? `\nEZEKRE A MECCSEKRE MÁR VAN TIPP – NE szerepeljen sem SINGLE tippként, sem KOMBI LÁBKÉNT: ${alreadyTipped.join("; ")}\n`
    : "";

  const rejectedNote = rejected.length
    ? `\nEZEKET A SINGLE TIPPEKET AZ ADMIN ELVETETTE – pontosan ezeket NE add újra single tippként (ugyanarra a meccsre más piac/kimenet megengedett): ${rejected.join("; ")}\n`
    : "";
  const hasAnyPoisson = poissonEdge.size > 0;
  const poissonInstruction = hasAnyPoisson
    ? `\n⚡ POISSON VALUE JELZÉS (ajánlás, nem tiltás): A meccsek mellett jelöltük, melyik piacokon mutat a Poisson-modell +5%+ edge-et (✅ VALUE PIACOK). Ezeket részesítsd előnyben. A ℹ️ jelölésű meccseken a modell nem talált value-t, de ezek is tippelhetők, ha a web keresés alapján megalapozottak. A kért tippszámot ettől függetlenül teljesítsd. A Poisson-jelölés csak a piac kiválasztását segíti – az indoklásban NE hivatkozz rá (se edge-re, se modell- vagy implikált valószínűségre).\n`
    : "";

  const nowD = new Date(), yr = nowD.getFullYear();
  const season = nowD.getMonth() >= 6 ? `${yr}/${String(yr + 1).slice(2)}` : `${yr - 1}/${String(yr).slice(2)}`;
  const prompt = `Te egy profi labdarúgás-fogadási elemző vagy. Használj web keresést az aktuális formához, sérülésekhez és keretinformációkhoz az alábbi közelgő foci meccsekre (a következő ~36 óra).
Legfeljebb 12 webes keresésed van: a tabella- és oddsadatok alapján először válaszd ki a legígéretesebb meccseket, és azokra keress rá (egy keresésben több témát is összevonhatsz: forma, hiányzók, egymás elleni eredmények). Ne keress rá minden meccsre, és ne ismételj keresést.
${poissonInstruction}
Mai meccsek (valós bookmaker oddsokkal):
${matchText}
${skipNote}${rejectedNote}
NYELV – MINDEN MEZŐT MAGYARUL ADJ MEG:
- Nemzeti csapatneveknél használd a magyar nevet: pl. Norway → Norvégia, Denmark → Dánia, Austria → Ausztria, Germany → Németország, France → Franciaország, Portugal → Portugália, Spain → Spanyolország, England → Anglia, Scotland → Skócia, Netherlands → Hollandia stb.
- Klubcsapatneveknél maradj az eredeti névnél (pl. "Bayer Leverkusen", "Manchester City") – ezeknek nincs magyar nevük.
- A "market" és "pick" mezőket MINDIG magyarul add meg:
  * "Over 2.5" → "Több mint 2,5 gól" | "Over 1.5" → "Több mint 1,5 gól" | "Over 3.5" → "Több mint 3,5 gól"
  * "BTTS Yes" / "BTTS Igen" → "Mindkét csapat betalál"
  * "1X2" marad "1X2"
  * Csapat gólszáma: "market": "Csapat gólszám", "pick": "<csapat> több mint 1,5 gól" (a "Csapat gól" sorból)
  * 1. félidő gólszáma: "market": "1. félidő gólszám", "pick": "Több mint 0,5 gól" (az "1. félidő gól" sorból)
  * "Asian Handicap" → "Ázsiai hendikep"
  * "Handicap" → "Hendikep"
  * "Home Win" → "Hazai győzelem" | "Away Win" → "Vendég győzelem" | "Draw" → "Döntetlen"
- A "note" indoklást természetesen magyarul írd.
- A szöveges mezőkben (note, kockazat) NE használj egyenes idézőjelet ("), mert az elrontja a JSON-t – ha idézni vagy becenevet írni szeretnél, használj „magyar” idézőjelet.

KÉT dolgot adj – MINDKETTŐ KÖTELEZŐ:

1) "tippek": 4-6 ERŐS single tipp (minimum 4, ha van elég meccs – inkább kevesebb, de megalapozott tipp, mint erőltetett).
   - MECCSENKÉNT LEGFELJEBB 1 single tipp – a legerősebb piacot válaszd az adott meccsre.
   - CSAK olyan single tippet adj, amelynek a fenti listában szereplő oddsa legalább ${(MIN_SINGLE_ODDS / TMP_FACTOR).toFixed(2)} (a TippmixPro kb. ${Math.round((1 - TMP_FACTOR) * 100)}%-kal kevesebbet fizet, így ott is meglegyen a ${MIN_SINGLE_ODDS}) – az ennél alacsonyabb oddsú kimenetet NE tedd single tippnek (a nagyon alacsony oddsúak a kombi lábak közé valók).
   - Lehetőleg KÜLÖNBÖZŐ meccsekről legyenek – minél több meccs, annál jobb.
   - PIACVÁLTOZATOSSÁG: ne csak győzelmet adj! Választhatsz: 1X2 (hazai vagy vendég győzelem), Over (gólszám) és BTTS-Igen (mindkét csapat szerez gólt), ahol szerepel, 1. félidő gólszáma ("1. félidő gól"). A legértékesebb piacot válaszd az adott meccsre.
   - TILOS single tippnek (a tapasztalatok alapján rendre veszítettek, a rendszer eldobja): HENDIKEP (sima és ázsiai, mínuszos és pluszos is), CSAPAT GÓLSZÁMA ("Csapat gól"), DÖNTETLEN.
   - 1. félidős gólszámnál a félidős eredményeket / az első félidei gólok arányát támaszd alá.
   - PIACI SORREND (a tapasztalatok alapján): előnyben a HAZAI favorit győzelme bajnokiban, az Over és a BTTS-Igen.
   - BTTS-Igen a tapasztalat szerint a leggyengébb piacunk: CSAK kivételesen, ha mindkét csapat az utolsó meccsei nagy többségén betalált ÉS a BTTS oddsa legalább ${(BTTS_MIN_TMP_ODDS / TMP_FACTOR).toFixed(2)} – egyébként válassz Overt vagy győzelmet.
   - ODDS-SÁV: a legjobb eredményt az 1,55–2,05 közötti oddsú tippek hozták; ${(RISKY_ODDS_BAND[0] / TMP_FACTOR).toFixed(2)}–${(RISKY_ODDS_BAND[1] / TMP_FACTOR).toFixed(2)} közötti oddsú singlét csak nagyon erős, adatokkal alátámasztott esetben adj.
   - OVER 2,5 / 3,5 és BTTS-Igen CSAK akkor, ha MINDKÉT csapat gólveszélyes: mindkettő legalább ~1 gólt szerez meccsenként (lásd a Tabella/Forma sor Lőtt adatát). Ha az egyik csapat meccsenként 1 gól alatt szerez, ne adj rá Overt/BTTS-t.
   - FAVORIT GYŐZELMÉRE (1X2) csak akkor tippelj, ha az ellenfél az utolsó 5 meccséből LEGFELJEBB 1-et nyert. Jó formában lévő ellenfél ellen inkább más piacot válassz, vagy hagyd ki a meccset.
   - KUPAMECCSEN (BL, EL, KL, nemzeti kupák) a hazai favorit győzelmét csak akkor válaszd, ha az oddsa legalább ${(CUP_HOME_FAV_MIN_ODDS / TMP_FACTOR).toFixed(2)} – az ennél rövidebb kupás hazai favoritok a tapasztalat szerint gyakran nem nyertek (rotáció, döntetlen). Idegenbeli kupafavoritot 1,90 alatti oddson ne adj.

2) "kombi_labak": 4-8 BIZTONSÁGOS, alacsony kockázatú láb kombi szelvényekhez.
   - MINDEGYIK láb MÁS meccsről legyen – használj annyi különböző meccset, amennyi elérhető (legalább 2, hogy összeálljon egy kötés; ha van elég meccs, adj 6-8 lábat, hogy több, NEM átfedő kötés is kijöjjön).
   - Ezek külön-külön NEM elég értékesek single tippnek, de kombinálva értékes össz oddsot adnak.
   - Magas valószínűségű kimenetelek: ELSŐSORBAN GÓLOS LÁBAK (Over 1.5 / Over 2.5 két gólerős csapat meccsén, BTTS-Igen, Over 0.5 az 1. félidőben), MÁSODSORBAN erős HAZAI favorit győzelme bajnokiban, gyenge formájú ellenféllel szemben.
   - TILOS kombi lábnak: bármilyen hendikep (ázsiai 0, +0.5, -1 stb.) – a rendszer eldobja. Idegenbeli favorit győzelmét és kupameccs favoritját csak kivételesen add.
   - Kerüld a késő éjszakai (budapesti idő szerint 00:00–06:00 között kezdődő) meccseket, ha van más választás.
   - A kombi lábak ne a "tippek" (single) között szereplő meccsekről legyenek.
   - KÖTELEZŐ ODDS SZABÁLYOK – ezeket a rendszer szerver oldalon is ellenőrzi:
     * Egy láb odds: MINIMUM 1.20, MAXIMUM 1.60 – ezen kívüli lábak automatikusan kiszűrődnek!
     * A rendszer CSAK 2 lábas kombikat állít össze, ${COMBO_MIN_ODDS.toFixed(2)}–${COMBO_MAX_ODDS.toFixed(2)} közötti össz oddsszal – ezért olyan lábakat adj (jellemzően 1.35–1.60 között), amelyek párban ebbe a sávba esnek.
   - Ha nincs elég jó láb, inkább adj kevesebbet – kombi nélkül is rendben van a nap.

KÖZÖS szabályok:
- TILOS az UNDER (kevesebb mint X gól – meccsre, csapatra és félidőre is) és a "Nem talál be mindkét csapat" (BTTS-Nem) tipp – sem single, sem kombi láb. Ezeket a rendszer eldobja. Csak gólokra / győzelemre fogadunk.
- CSAK olyan piacot és vonalat válassz, ami a meccs "Valós odds" sorában szerepel (1X2, a megadott gólvonalak, a megadott hendikepvonalak, csapat gólszáma, 1. félidő gólszáma), vagy "Mindkét csapat betalál" (BTTS). Fogadáskészítő / kombinált piac (pl. "győz + több mint 2,5 gól"), döntetlen esetén visszajár és egyéb piac NEM elszámolható – ezeket a rendszer eldobja. A választott csapatnak az adott meccsen kell játszania.
- KIZÁRÓLAG a fenti listában szereplő meccsekre adj tippet, pontosan az ott megadott párosítással. Ha a webes keresés más meccset (más ellenfelet, más napot) mutat, azt hagyd figyelmen kívül – a listán kívüli tippeket a rendszer eldobja.
- Az "odds" mezőbe CSAK a fent megadott valós bookmaker oddsok egyikét írd (a megfelelő piac/kimenet oddsát).
- A "market" és "pick" pontosan egyezzen egy valós piaccal/kimenettel; a csapatnév a fent megadott formában szerepeljen. Hendikepnél a "pick" a csapat neve ÉS a vonal (pl. "Ferencváros -1.5" vagy "Újpest +1"), ahogy a "Valós odds" sorban szerepel.
- Részletes, 3-4 mondatos magyar indoklás valós adatok alapján – csak a "tippek"-hez kell note. Az indoklás szabályai:
  * LEGALÁBB KÉT konkrét, ellenőrizhető adatot tartalmazzon a következők közül: legutóbbi meccsek eredménye (pl. "az utolsó 5 meccsből 4-et megnyert, 11-3-as gólkülönbséggel"), tabellahelyzet és pontszám, egymás elleni eredmények (H2H, dátummal vagy eredménnyel), gólátlag / kapott gólok, konkrét hiányzók név szerint.
  * TILOS az oddsot, a szorzót, a piaci árat vagy az irodák árazását érvként használni: ne írj olyat, hogy "az 1.85-ös odds értéket kínál", "a piac alulárazza", "jó ár", "value", "a szorzó indokolt". Az odds nem érv – az indoklás csak a csapatokról és a meccsről szóljon.
  * Ne írj általánosságot adat nélkül ("jó formában van", "esélyes", "papíron erősebb") – minden állítás mögött legyen szám vagy tény.
  * Ha nem találsz legalább két konkrét adatot egy meccsről, arra a meccsre NE adj single tippet.
  * Az érvek PONTOSAN a választott tipphez és vonalhoz illeszkedjenek. "Több mint 3,5 gól" tippnél a 4+ gólos meccsek arányát / 3,5 feletti gólátlagot kell bizonyítani – a 2,5-ös vonalról szóló adat ezt NEM támasztja alá. Ugyanígy: hendikepnél a győzelmi különbséget, BTTS-nél a mindkét csapat gólját, 1X2-nél a győzelmeket/vereségeket támaszd alá.
  * CSAK olyan eredményt, számot és tényt írj, amit a webes keresésben ténylegesen megtaláltál. Ne találj ki meccset, eredményt vagy statisztikát (pl. csoportkörben nincs "visszavágó"); ha egy adatban bizonytalan vagy, hagyd ki.
  * HAZAI és VENDÉG csapat: pontosan a listában megadott (HAZAI: … | VENDÉG: …) szerint – SOHA ne cseréld fel, ne írd, hogy a vendég "hazai pályán" játszik.
  * A bajnokság neve a listában megadott – ne írj más ligát.
  * CSAK az aktuális szezon adatait használd (európai ligáknál ${season}, naptári éves ligáknál – pl. skandináv, MLS, Brazília – ${yr}). Előző szezonra csak egymás elleni eredménynél hivatkozhatsz, dátummal vagy szezonnal.
  * Hiányzót, sérültet, eltiltottat csak akkor írj, ha a keresés 7 napon belüli forrásban megerősíti; edzőváltást csak friss forrás alapján. Ha bizonytalan, hagyd ki.
  * A meccsszám stimmeljen: ha a szezonban eddig N forduló volt, nem írhatsz N-nél több meccses statisztikát.
  * Ne legyen önellentmondás a szövegben (pl. "egyenlőtlen erők közötti erőegyensúly").
  * TILOS a "cotózik" szó.
  * TILOS a "garantál", "biztos", "biztosan", "100%", "nem kérdés", "kizárt" és hasonló kifejezés – a fogadás kimenete soha nem biztos. Fogalmazz mérlegelve (pl. "jó eséllyel", "a számok alapján valószínű").

- "kockazat" mező (csak a "tippek"-hez, KÖTELEZŐ): EGY mondat arról, mi szól a tipp ELLEN (a legfontosabb ellenérv tényszerűen). Ez belső audit-mező, a posztba nem kerül – a "note" ne tartalmazza.
- "becsult_esely" mező (csak a "tippek"-hez, KÖTELEZŐ): a TE becslésed arra, hány százalék eséllyel jön be a tipp (egész szám 1–99), a kereséssel talált adatok alapján – NE az oddsból számold vissza. Belső mező, a posztba nem kerül.

Válaszolj KIZÁRÓLAG egy JSON OBJEKTUMMAL, semmi más szöveg nélkül:
{"tippek":[{"match":"...","sport":"soccer","sportLabel":"⚽ Premier League","commence":"07.05 20:00","market":"Over 2.5","pick":"Over 2.5","odds":1.85,"note":"...","kockazat":"...","becsult_esely":58},{"match":"...","sport":"soccer","sportLabel":"⚽ La Liga","commence":"07.05 21:00","market":"BTTS","pick":"Igen","odds":1.78,"note":"...","kockazat":"...","becsult_esely":61}],"kombi_labak":[{"match":"...","sportLabel":"⚽ Bundesliga","commence":"07.05 20:00","market":"Over 1.5","pick":"Over 1.5","odds":1.28},{"match":"...","sportLabel":"⚽ Serie A","commence":"07.05 20:00","market":"1X2","pick":"Csapat A","odds":1.35}]}`;

  try {
    // Legfeljebb 12 keresés: a meccsek jó részét a tabella- és oddsadatokból is meg tudja
    // ítélni, keresni főleg a kiválasztott tippekhez kell (a keresési találatok a fő költség).
    const data = await callClaudeWithSearch({
      apiKey: ANTHROPIC_KEY, prompt, maxTokens: 16000, maxSearches: 12, label: "tippgenerálás",
    });
    if (data.error) { console.error("AI API hiba:", JSON.stringify(data.error)); return { singles: [], comboLegs: [], error: "AI API hiba: " + (data.error.message || data.error.type || "ismeretlen") }; }
    const text = data.text;
    if (!text.trim()) { console.log("AI: üres szöveges válasz. stop_reason:", data.stopReason); return { singles: [], comboLegs: [], error: "az AI üres választ adott" }; }

    // JSON kinyerés: 1) ```json...``` blokk, 2) nyers {} blokk
    let jsonStr = null;
    const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (codeBlock) {
      jsonStr = codeBlock[1].trim();
    } else {
      // Legelső { és legutolsó } közötti rész
      const first = text.indexOf("{");
      const last  = text.lastIndexOf("}");
      if (first !== -1 && last > first) jsonStr = text.slice(first, last + 1);
    }
    if (!jsonStr) {
      console.log("AI: nem sikerült JSON-t kinyerni. Válasz eleje:\n" + text.slice(0, 500));
      return { singles: [], comboLegs: [], error: "az AI válaszából nem sikerült tippeket kiolvasni" };
    }
    // Szabálytalan JSON (pl. idézőjel az indoklásban) → javítás, mielőtt a teljes futást eldobnánk
    const parsed = parseLenient(jsonStr);
    if (parsed.error) {
      console.log("AI: JSON parse hiba (javítás után is) –", parsed.error, "\n  javítás után:", parsed.repairError,
        parsed.context ? "\n  a hiba helye: …" + parsed.context.replace(/\n/g, " ") + "…" : "");
      try { fs.writeFileSync(path.join(DATA_DIR, "ai_last_bad_response.txt"), text); console.log("AI: a nyers válasz mentve: ai_last_bad_response.txt"); } catch (e) {}
      return { singles: [], comboLegs: [], error: "az AI válasza hibás JSON volt" };
    }
    if (parsed.repaired) console.log("AI: a válasz JSON-ja szabálytalan volt (pl. idézőjel a szövegben) – automatikusan javítva");
    const obj = parsed.obj;
    // A valós kezdési idő a meccslistából (odds API), nem az AI adatából
    const realCommence = name => findMatchEntry(matchList, name)?.commence || null;
    // Market mező automatikus kitöltése ha az AI kihagyta
    function inferMarket(pick, market) {
      if (market) return market;
      const p = (pick || "").toLowerCase();
      if (p.includes("over")) return "Over/Under";
      if (p.includes("under")) return "Over/Under";
      if (p === "igen" || p === "yes" || p.includes("btts")) return "BTTS";
      if (p === "nem" || p === "no") return "BTTS";
      return "1X2";
    }
    function fixPick(pick, market) {
      // BTTS tippnél a pick legyen "Igen" vagy "Nem"
      if (market === "BTTS" && !["igen","nem","yes","no"].includes((pick||"").toLowerCase()))
        return /\bnem\b|\bno\b/i.test(pick || "") ? "Nem" : "Igen";
      return pick;
    }

    const singlesAll = (Array.isArray(obj.tippek) ? obj.tippek : []).map(t => {
      const market = inferMarket(t.pick, t.market);
      const pick   = fixPick(t.pick, market);
      return {
        id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        // A liga a meccslistából (Odds API), nem az AI-tól – az AI néha rossz bajnokságot írt
        type: "ai", sport: "soccer", sportLabel: findMatchEntry(matchList, t.match)?.sport || t.sportLabel || "⚽",
        risk: String(t.kockazat || t.risk || "").trim().slice(0, 500) || null,
        aiProb: (() => { const v = parseFloat(String(t.becsult_esely ?? "").replace(",", ".")); return v > 0 && v < 100 ? Math.round(v * 10) / 1000 : null; })(),
        warnings: noteWarnings(t.note),
        match: huMatch(t.match), commence: realCommence(t.match) || t.commence || null,
        sportKey: findMatchEntry(matchList, t.match)?.sportKey || null,
        eventId: findMatchEntry(matchList, t.match)?.eventId || null,
        commenceTime: findMatchEntry(matchList, t.match)?.commenceTime || null,
        market, pick: huTeam(pick), odds: t.odds,
        live: false, note: t.note,
        poisson: (() => { const e = findMatchEntry(matchList, t.match);
                          return e ? poissonForTip(poissonEdge.get(e.match), market, pick, e.match) : null; })(),
        approved: false, sent: false,
        addedAt: nowHu(), result: "pending"
      };
    });
    // Csak a kapott meccslistában szereplő meccsre lehet tipp: az AI a webes keresésből néha
    // olyan meccset is „talál”, ami nincs a listában (más nap, rossz ellenfél, nem létező meccs)
    const inList = (name, kind) => {
      if (findMatchEntry(matchList, name)) return true;
      console.log(`${kind} kiszűrve (nincs a meccslistában – az AI találta ki): "${name}"`);
      return false;
    };
    // A kimenetnek is ehhez a meccshez kell tartoznia; az oddsot a valós értékre cseréljük
    const pickOk = (t, kind) => {
      if (isBannedPick(t.market, t.pick)) { console.log(`${kind} kiszűrve (tiltott piac: Under / BTTS-Nem): ${t.match} – ${t.market} ${t.pick}`); return false; }
      const fixedPick = normalizeHandicapPick(t.market, t.pick);
      if (fixedPick !== t.pick) { console.log(`${kind} hendikep vonal a tippbe illesztve: "${t.pick}" → "${fixedPick}" (${t.match})`); t.pick = fixedPick; }
      const r = checkPickAgainstOdds(findMatchEntry(matchList, t.match), t.market, t.pick);
      if (r.error) { console.log(`${kind} kiszűrve (${r.error}): ${t.match} – ${t.market} ${t.pick}`); return false; }
      if (r.odds && Math.abs(r.odds - parseFloat(t.odds)) > 0.001) {
        console.log(`${kind} odds javítva: ${t.match} – ${t.pick}: AI ${t.odds} → valós ${r.odds}`);
        t.odds = r.odds;
      }
      if (r.fairProb != null) t.marketProb = r.fairProb;
      if (r.odds) t.openOdds = r.odds;      // a generáláskori piaci legjobb odds (CLV-hez)
      return true;
    };
    // Backstop: minimum odds szűrő + meccsenként legfeljebb 1 single (az AI a legerősebbet teszi előre)
    const seenMatch = new Set();
    const singles = singlesAll
      .filter(t => inList(t.match, "Single tipp"))
      .filter(t => pickOk(t, "Single tipp"))
      .filter(t => singleMarketOk(t))
      .filter(t => {
        const chk = noteMatchCheck(t.note, t.match, matchList);
        // Becenevek ("a Viola", "a Gunners") miatt ez csak figyelmeztetés, nem kiszűrés
        if (!chk.ownMentioned) t.warnings = [...(t.warnings || []), "az indoklásban egyik csapat neve sem szerepel – ellenőrizd, hogy erről a meccsről szól-e"];
        if (chk.otherMatch) { console.log(`Single kiszűrve (az indoklás egy másik meccs adatait tartalmazza: ${chk.otherMatch}): ${t.match}`); return false; }
        return true;
      })
      .map(t => ({ ...t, valuation: tipValuation(t) }))
      // Az AI saját esélye nagyon eltér a piactól → a tapasztalat szerint ezek a tippek megbízhatatlanok
      .filter(t => {
        if (!DROP_AI_SUSPECT || !t.valuation?.aiSuspicious) return true;
        console.log(`Single kiszűrve (gyanús: AI vs piac ${t.valuation.aiGap} pp): ${t.match} – ${t.pick}`);
        return false;
      })
      // Minimum odds a becsült TippmixPro-oddsra (piaci legjobb × TMP_FACTOR) – ott fogadunk
      .filter(t => {
        const tmp = Math.round((parseFloat(t.odds) || 0) * TMP_FACTOR * 100) / 100;
        if (tmp >= MIN_SINGLE_ODDS) return true;
        console.log(`Single kiszűrve (becsült TippmixPro-odds ${tmp} < ${MIN_SINGLE_ODDS}): ${t.match} – ${t.pick} @ ${t.odds}`);
        return false;
      })
      // BTTS-Igen csak 1,80+ becsült TMP-oddson (alatta a tapasztalat szerint veszteséges)
      .filter(t => {
        if (canonPick(t.market, t.pick).kind !== "btts") return true;
        const tmp = Math.round((parseFloat(t.odds) || 0) * TMP_FACTOR * 100) / 100;
        if (tmp >= BTTS_MIN_TMP_ODDS) return true;
        console.log(`Single kiszűrve (BTTS ${tmp} < ${BTTS_MIN_TMP_ODDS} TMP-odds): ${t.match}`);
        return false;
      })
      .filter(t => { if (seenMatch.has(t.match)) return false; seenMatch.add(t.match); return true; });
    const comboLegs = (Array.isArray(obj.kombi_labak) ? obj.kombi_labak : []).map(l => ({
      match: huMatch(l.match), sportLabel: findMatchEntry(matchList, l.match)?.sport || l.sportLabel || "⚽",
      market: inferMarket(l.pick, l.market), pick: huTeam(l.pick),
      odds: parseFloat(l.odds) || 0, commence: l.commence || null
    })).filter(l => {
      if (!l.match || !l.market || !l.pick || l.odds <= 1) return false;
      if (!inList(l.match, "Kombi láb")) return false;
      if (!pickOk(l, "Kombi láb")) return false;
      if (!ALLOW_HANDICAP && canonPick(l.market, l.pick).kind === "hcp") { console.log(`Kombi láb kiszűrve (hendikep): ${l.match} – ${l.pick}`); return false; }
      // Hiányos meccs név kiszűrése
      const hasVs = /\svs\.?\s|\s@\s/i.test(l.match);
      if (!hasVs) { console.log(`Kombi láb kiszűrve (hiányos meccs név): "${l.match}"`); return false; }
      // Odds limit: kombi lábnak maximum 1.60 és minimum 1.20 odds
      if (l.odds > 1.60) { console.log(`Kombi láb kiszűrve (odds > 1.60): "${l.match}" @ ${l.odds}`); return false; }
      if (l.odds < 1.20) { console.log(`Kombi láb kiszűrve (odds < 1.20): "${l.match}" @ ${l.odds}`); return false; }
      return true;
    });
    // Ingyenes tipp nincs – az admin manuálisan tesz free-vé bármely single tippet
    return { singles, comboLegs };
  } catch (e) { console.error("AI tipp hiba:", e.message); return { singles: [], comboLegs: [], error: "AI hiba: " + e.message }; }
}

function comboHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }
// Egy kombi láb-halmaz kulcsa (sorrendtől független) – ez alapján dedupolunk.
function comboKey(c) { return (c.legs || []).map(l => `${l.match}|${l.market}|${l.pick}`).sort().join("__"); }
// ── Kombi tippek (csak az izgalom kedvéért) ───────────────
// Az AI biztonságos lábaiból NEM ÁTFEDŐ (diszjunkt) 2-3 lábas kötéseket állít össze:
// két kombi SOSE osztozik lábon (különben korreláltak lennének – ha az egyik veszít,
// a másik sem nyerhetne). Minden láb önállóan, a meccs eredménye alapján dől el.
function buildCombos(legs, matchList = []) {
  // A valós kezdési idő a meccslistából (odds API), nem az AI adatából – laza névpárosítással.
  const realCommence = name => findMatchEntry(matchList, name)?.commence || null;
  const byMatch = {};
  for (const l of legs) {
    if (!l.match || !l.odds) continue;
    if (!byMatch[l.match] || l.odds < byMatch[l.match].odds) byMatch[l.match] = l;   // meccsenként a legbiztosabb
  }
  const pool = Object.values(byMatch).sort((a, b) => a.odds - b.odds);   // legbiztosabb elöl

  // Csak 2 lábas kombik, eredő odds COMBO_MIN_ODDS–COMBO_MAX_ODDS között. Mohó párosítás a
  // legbiztosabb lábtól: mindegyikhez azt a még szabad lábat keressük, amellyel a legkisebb, de
  // a sávba eső eredő odds jön ki. Legfeljebb 3 kombi egy futásból, lábátfedés nélkül.
  const chunks = [], used = new Set();
  for (let a = 0; a < pool.length && chunks.length < 3; a++) {
    if (used.has(a)) continue;
    let best = -1, bestOdds = Infinity;
    for (let b = a + 1; b < pool.length; b++) {
      if (used.has(b)) continue;
      const o = pool[a].odds * pool[b].odds;
      if (o >= COMBO_MIN_ODDS && o <= COMBO_MAX_ODDS && o < bestOdds) { best = b; bestOdds = o; }
    }
    if (best >= 0) { used.add(a); used.add(best); chunks.push([pool[a], pool[best]]); }
  }

  const mk = items => {
    const n = items.length;
    const legsArr = items.map(l => ({
      match: l.match, sportLabel: l.sportLabel, market: l.market,
      pick: l.pick, odds: l.odds, commence: realCommence(l.match) || l.commence || null, result: null,
      sportKey: findMatchEntry(matchList, l.match)?.sportKey || null,
      eventId: findMatchEntry(matchList, l.match)?.eventId || null,
      commenceTime: findMatchEntry(matchList, l.match)?.commenceTime || null,
      marketProb: l.marketProb ?? null, openOdds: l.openOdds ?? null,
    }));
    const odds = parseFloat(legsArr.reduce((p, l) => p * l.odds, 1).toFixed(2));
    const id   = "combo-" + n + "-" + comboHash(comboKey({ legs: legsArr }));
    return {
      id, type: "combo", legN: n, legs: legsArr, odds, comboPayout: null,
      note: `${n} lábas kötés`,
      approved: false, sent: false,
      addedAt: nowHu(), result: "pending"
    };
  };
  return chunks.map(mk);
}

// Régi tippeknek nincs approved mezőjük → azokat jóváhagyottnak tekintjük (visszafelé kompatibilitás).
const isApproved = t => t.approved !== false;

// ── Fő frissítő ───────────────────────────────────────────
const huDateTime = d => d.toLocaleString("hu-HU", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

// Egyszerre csak EGY generálás futhat. Ha az ütemezett és a kézi (admin) futás átfedett,
// mindkettő a futás eleji history-t látta, így ugyanarra a meccsre két single is bekerülhetett.
let runningFetch = null;
function fetchAndProcess(fromTs = null, toTs = null) {
  if (runningFetch) {
    console.log("Generálás már fut – az új kérés megvárja és annak eredményét kapja (nincs párhuzamos futás).");
    return runningFetch;
  }
  runningFetch = fetchAndProcessInner(fromTs, toTs).finally(() => { runningFetch = null; });
  return runningFetch;
}

async function fetchAndProcessInner(fromTs = null, toTs = null) {
  const now   = new Date();
  // Időablak: ha a frontend küldött fromTs/toTs-t, azt használjuk; egyébként a default ±24h
  const windowFrom = fromTs ? new Date(fromTs) : now;
  const windowTo   = toTs   ? new Date(toTs)   : new Date(now.getTime() + WINDOW_HOURS * 3600000);
  const isCustomWindow = !!(fromTs || toTs);
  console.log(`Elemzés indul: ${new Date().toLocaleString("hu-HU", { timeZone: "Europe/Budapest" })}${isCustomWindow ? ` | Ablak (magyar idő): ${huDateTime(windowFrom)} – ${huDateTime(windowTo)}` : ""}`);

  // Minden MÉG LE NEM ZÁRT (pending) tipp meccse – jóváhagyottaké és a jóváhagyásra várókéé is,
  // dátumtól függetlenül: single (ai), free és a kombik lábai. Ezekre új generálás nem ad újabb
  // tippet, és az AI meg sem kapja őket (kevesebb keresés, kisebb költség).
  const isOpen = t => !t.result || t.result === "pending";
  const tippedMatches = new Set([
    ...history.filter(t => (t.type === "ai" || t.type === "free") && isOpen(t)).map(t => t.match),
    ...history.filter(t => t.type === "combo" && isOpen(t)).flatMap(c => (c.legs || []).map(l => l.match)),
  ].filter(Boolean));
  // Laza névegyezés (magyar/angol név, fordított sorrend): "Bayern München" = "Bayern Munich"
  const tippedList = [...tippedMatches].map(match => ({ match }));
  const isTipped = name => !!findMatchEntry(tippedList, name);

  const matchList = [];
  let scannedLeagues = 0, oddsCalls = 0, quotaLeft = null;
  const oddsErrors = [];          // Odds API hibák (pl. elfogyott havi kvóta) – eddig csendben elnyeltük
  const noteOddsError = async (resp, sportKey) => {
    if (resp.status === 404) return;   // az API nem ismeri a ligát (pl. szezonon kívül) – nem hiba
    let msg = "";
    try { msg = (await resp.json())?.message || ""; } catch {}
    oddsErrors.push(`${sportKey}: HTTP ${resp.status}${msg ? " – " + msg : ""}`);
  };
  for (const [sportKey, meta] of Object.entries(SPORT_MAP)) {
    try {
      // 1) INGYENES esemény-lekérdezés (/events = 0 kredit): van-e meccs az ablakban?
      const er = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${ODDS_API_KEY}&dateFormat=iso`);
      scannedLeagues++;
      if (!er.ok) { await noteOddsError(er, sportKey); continue; }
      const events = await er.json();
      const hasUpcoming = (Array.isArray(events) ? events : []).some(e => {
        const t = new Date(e.commence_time);
        return t >= windowFrom && t <= windowTo;
      });
      if (!hasUpcoming) continue;   // nincs közelgő meccs → NEM kérünk (drága) oddsot

      // 2) Csak most kérünk oddsot (3 kredit/liga), mert van közelgő meccs
      const url   = `https://api.the-odds-api.com/v4/sports/${sportKey}/odds/?apiKey=${ODDS_API_KEY}&regions=eu&markets=h2h,totals,spreads&oddsFormat=decimal&dateFormat=iso`;
      const r     = await fetch(url);
      oddsCalls++;
      const left = r.headers.get("x-requests-remaining");
      if (left != null) quotaLeft = Number(left);
      if (!r.ok) { await noteOddsError(r, sportKey); continue; }
      const games = await r.json();
      for (const game of games) {
        const t = new Date(game.commence_time);
        if (t < windowFrom || t > windowTo) continue;
        // (Nincs meccs-kihagyás: a teljes lista kell a kombi lábakhoz is; a single
        //  duplikátumot a prompt + a válasz utólagos szűrése kezeli.)

        const validBMs = (game.bookmakers || []).filter(bm => !EXCLUDED_BM.includes(bm.key) && bm.markets?.length > 0);
        if (validBMs.length < 2) continue;

        const allOdds = buildOddsEntries(validBMs);
        if (allOdds.length) matchList.push({ sport: meta.label, sportKey, eventId: game.id, commenceTime: game.commence_time,
          match: `${huTeam(game.home_team)} vs ${huTeam(game.away_team)}`, commence: huTime(game.commence_time), odds: allOdds });
      }
    } catch (e) { oddsErrors.push(`${sportKey}: ${e.message}`); }
  }
  console.log(`Ligák átnézve (ingyenes): ${scannedLeagues} · odds-hívás (fizetős, ~3 kredit/liga): ${oddsCalls} · feldolgozható meccs: ${matchList.length}` +
    (quotaLeft != null ? ` · Odds API maradék kredit: ${quotaLeft}` : ""));
  if (oddsErrors.length) console.error(`Odds API hibák (${oddsErrors.length}): ${oddsErrors.slice(0, 5).join(" | ")}`);

  // Standings gazdagítás (football-data.org, ha elérhető)
  const enrichedList = await Promise.all(matchList.map(m => enrichMatchWithStandings(m)));
  const untipped = enrichedList.filter(m => !isTipped(m.match));
  const skippedTipped = enrichedList.length - untipped.length;
  if (skippedTipped) console.log(`Már van rá függő tipp, kihagyva: ${skippedTipped} meccs · AI-nak küldve: ${untipped.length}`);
  // A Claude-nak küldött (≤15) meccs; ezekre kérjük le a csapat- és félidős gólszám piacokat is
  const forAi = selectAiMatches(untipped);
  const extra = await addExtraMarkets(forAi);

  // Poisson value filter: tabella alapú λ → edge számítás (az extra piacokkal együtt)
  const poissonEdge = await computePoissonEdge(forAi);
  saveRejected();   // lejárt elvetések törlése
  const rejectedForPrompt = rejectedTips.filter(r => r.kind === "single").map(r => `${r.match} – ${r.pick}`);
  const { singles, comboLegs, error: aiError } = await fetchAiTips(forAi, [], poissonEdge, rejectedForPrompt);

  // Backstop: a már tippelt meccsekre ne kerüljön újabb SINGLE, és az elvetett tipp se jöjjön vissza
  const newAiTips = singles.filter(t => !isTipped(t.match)).filter(t => {
    if (!isRejectedSingle(t)) return true;
    console.log(`Single kiszűrve (korábban elvetve): ${t.match} – ${t.pick}`);
    return false;
  });

  // Új single tippek hozzáadása a history-hoz (a meglévők megtartásával).
  // Duplikáció-védelem a mentés pillanatában: a JELENLEGI history pending single/free tippjei
  // (laza névegyezéssel), és az új tippek egymás közt is – meccsenként legfeljebb 1 single.
  const existingIds = new Set(history.map(t => t.id));
  const fresh = dedupeSingles(newAiTips.filter(t => !existingIds.has(t.id)), history);
  if (fresh.length) { history = [...fresh, ...history]; saveHistory(); }
  saveLastRun();

  // A főoldal MINDEN még le nem zárt (pending) AI tippet mutasson (a korábbi futásokét is).
  aiTips = history.filter(t => t.type === "ai" && (!t.result || t.result === "pending"));

  // Kombi tippek (külön, csak az izgalom kedvéért) – az AI biztonságos lábaiból.
  // Új single nélkül is jöhet friss kombi, de a KORÁBBIVAL azonos láb-halmazú NEM
  // duplikálódik (a dedup a lábakat nézi, nem az azonosítót).
  const existingKeys = new Set(history.filter(t => t.type === "combo").map(comboKey));
  // Backstop: ha egy kombi láb meccse már single tippként szerepel (ma, pending), kiszűrjük
  const freshSingleList = fresh.map(t => ({ match: t.match }));
  const filteredComboLegs = comboLegs.filter(l => {
    if (isTipped(l.match)) return false;
    if (findMatchEntry(freshSingleList, l.match)) { console.log(`Kombi láb kiszűrve (ugyanerre a meccsre most single tipp ment): ${l.match}`); return false; }
    return true;
  });
  // Kombi tippek validálása: AI oddsok vs valódi Odds API oddsok
  // Ha az AI odds > 10%-kal alacsonyabb a valódinál → kizárjuk (AI kitalált oddsot adott)
  function getRealOdds(legMatch, legMarket, legPick, matchList) {
    const entry = findMatchEntry(matchList, legMatch);
    if (!entry) return null;
    const lm = (legMarket || "").toLowerCase();
    const lp = (legPick  || "").toLowerCase();
    // A pick csapatneve (hendikepnél a szám nélkül) – magyar országnevet is kezel
    const pickTeam = normTeam(String(legPick || "").replace(/[-+]?[\d.]+$/, "").trim());
    const sameTeam = name => nameSim(pickTeam, normTeam(String(name || "").replace(/[-+]?[\d.]+$/, "").trim()));
    for (const o of (entry.odds || [])) {
      const om = (o.market || "").toLowerCase();
      // 1X2 egyezés: market "1x2" és a csapatnév egyezik
      if (lm.includes("1x2") && om.includes("1x2") && sameTeam(o.name)) return o.odds;
      // Over/Under egyezés
      if ((lm.includes("over") || lm.includes("under")) && om === lm) return o.odds;
      // Hendikep egyezés (a vonalnak is egyeznie kell)
      if (lm.includes("hendikep") && om.includes("hendikep") && sameTeam(o.name) &&
          (String(o.name).match(/[-+]?[\d.]+$/) || [""])[0].replace("+", "") === (lp.match(/[-+]?[\d.]+$/) || [""])[0].replace("+", "")) return o.odds;
      // BTTS
      if (lm.includes("btts") && om.includes("btts")) return o.odds;
    }
    return null;
  }

  const MAX_ODDS_DIFF = 0.10; // 10% tolerancia
  const validatedComboLegs = filteredComboLegs.filter(l => {
    const realOdds = getRealOdds(l.match, l.market, l.pick, matchList);
    if (!realOdds) return true; // ha nem találjuk a valódi oddsot, megtartjuk
    const aiOdds  = parseFloat(l.odds) || 0;
    if (aiOdds < realOdds * (1 - MAX_ODDS_DIFF)) {
      console.log(`[kombi] Láb kiszűrve (AI odds kitalált): ${l.match} | AI: ${aiOdds} vs valódi: ${realOdds}`);
      return false;
    }
    return true;
  });

  const freshCombos = buildCombos(validatedComboLegs, matchList)
    .filter(c => !existingKeys.has(comboKey(c)))
    .filter(c => {
      if (!isRejectedCombo(c)) return true;
      console.log(`Kombi kiszűrve (korábban elvetve): ${(c.legs || []).map(l => `${l.match} – ${l.pick}`).join(" + ")}`);
      return false;
    })
    .filter(c => {
      const legs = c.legs || [];
      const totalOdds = legs.reduce((p, l) => p * parseFloat(l.odds || 1), 1);
      // Minimális össz odds lábak számától függően
      if (legs.length !== 2 || totalOdds < COMBO_MIN_ODDS || totalOdds > COMBO_MAX_ODDS) {
        console.log(`Kombi kiszűrve (${legs.length} láb, össz odds ${totalOdds.toFixed(2)} – csak 2 láb, ${COMBO_MIN_ODDS}–${COMBO_MAX_ODDS}): ${legs.map(l=>l.match).join(", ")}`);
        return false;
      }
      return true;
    });
  if (freshCombos.length) { history = [...freshCombos, ...history]; saveHistory(); }
  comboTips = history.filter(t => t.type === "combo" && (!t.result || t.result === "pending"));

  freeTips = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));

  // Státusz-értesítés Telegramra (a tippek TARTALMA NEM megy ki – az csak jóváhagyás után,
  // a "📤 Jóváhagyottak küldése" gombbal). Ez csak egy heads-up, hogy lefutott a lekérdezés.
  const total = fresh.length + freshCombos.length;
  const extraSlip = freshCombos.find(c => c.note && c.note.includes("Extra"));
  if (extraSlip) console.log(`Extra szelvény mentve: ${(extraSlip.legs||[]).length} láb, össz odds ${extraSlip.odds}`);
  else if (freshCombos.length === 0) console.log("Extra szelvény eredmény: NEM GENERÁLT");
  console.log(`Frissítve – ${fresh.length} új AI tipp, ${freshCombos.length} új kombi (jóváhagyásra várnak)`);
  // Összegzés az admin felületnek: 0 tipp esetén ebből látszik, melyik lépésnél akadt el
  return {
    leagues: scannedLeagues, oddsCalls, matches: matchList.length, quotaLeft: extra.quotaLeft ?? quotaLeft, alreadyTipped: skippedTipped,
    extraCalls: extra.calls, extraWithData: extra.withData,
    oddsErrors: oddsErrors.slice(0, 5), oddsErrorCount: oddsErrors.length,
    aiError: aiError || null, aiSingles: singles.length, aiLegs: comboLegs.length,
    newTips: fresh.length, newCombos: freshCombos.length,
  };
}

// ── football-data.org: 90 perces (rendes idejű) eredmény ──
// A fogadások a rendes játékidőre dőlnek el (90' + hosszabbítás[stoppage], de
// hosszabbítás/tizenegyes nélkül). Az odds API a hosszabbítással együtti végeredményt
// adja, ami kieséses meccseknél hibás. A football-data.org score.regularTime a 90 perces
// eredmény – ha be van állítva a FOOTBALLDATA_TOKEN, ezt használjuk a kiértékeléshez.
// Válogatottak: az AI magyarul írja a nevüket ("Franciaország"), az odds/eredmény API angolul
// ("France"). A párosításhoz mindkét oldalt ugyanarra az angol névre hozzuk (egész névre illesztve,
// ékezet és írásjel nélkül). Az angol változatokat is egységesítjük (Türkiye/Turkey, Czechia…).
const COUNTRY_ALIASES = {
  "magyarorszag": "hungary", "franciaorszag": "france", "nemetorszag": "germany", "olaszorszag": "italy",
  "spanyolorszag": "spain", "portugalia": "portugal", "anglia": "england", "skocia": "scotland",
  "eszak irorszag": "northern ireland", "irorszag": "ireland", "ir koztarsasag": "ireland", "republic of ireland": "ireland",
  "hollandia": "netherlands", "svajc": "switzerland", "ausztria": "austria",
  "csehorszag": "czechia", "cseh koztarsasag": "czechia", "csehia": "czechia", "czech republic": "czechia", "szlovakia": "slovakia", "lengyelorszag": "poland",
  "horvatorszag": "croatia", "szerbia": "serbia", "szlovenia": "slovenia",
  "bosznia hercegovina": "bosnia and herzegovina", "bosnia herzegovina": "bosnia and herzegovina",
  "eszak macedonia": "north macedonia", "macedonia": "north macedonia", "albania": "albania", "koszovo": "kosovo",
  "gorogorszag": "greece", "torokorszag": "turkey", "turkiye": "turkey", "romania": "romania",
  "bulgaria": "bulgaria", "ukrajna": "ukraine", "feheroroszorszag": "belarus", "oroszorszag": "russia",
  "gruzia": "georgia", "ormenyorszag": "armenia", "azerbajdzsan": "azerbaijan",
  "kazahsztan": "kazakhstan", "izland": "iceland", "norvegia": "norway", "svedorszag": "sweden",
  "dania": "denmark", "finnorszag": "finland", "esztorszag": "estonia", "lettorszag": "latvia",
  "litvania": "lithuania", "ciprus": "cyprus", "luxemburg": "luxembourg", "izrael": "israel",
  "feroer szigetek": "faroe islands", "brazilia": "brazil", "kolumbia": "colombia", "mexiko": "mexico",
  "egyesult allamok": "usa", "united states": "usa", "kanada": "canada", "japan": "japan",
  "del korea": "south korea", "korea republic": "south korea", "marokko": "morocco", "szenegal": "senegal",
  "egyiptom": "egypt", "ausztralia": "australia", "tunezia": "tunisia", "algeria": "algeria",
  "elefantcsontpart": "ivory coast", "cote d ivoire": "ivory coast", "kamerun": "cameroon",
  "feroer": "faroe islands", "montenegro": "montenegro", "malta": "malta", "bolivia": "bolivia",
  "argentina": "argentina", "korea republic": "south korea",
};
// Megjelenítéshez: az Odds API angol nevei → magyar név. Az AI a meccslistából másolja a
// neveket, ezért a listát (és utólag a választ is) itt magyarítjuk. Minden magyar névnek
// szerepelnie kell a COUNTRY_ALIASES-ban is, hogy az elszámolás az angol névvel párosítsa.
const HU_TEAM_NAMES = {
  "Hungary": "Magyarország", "France": "Franciaország", "Germany": "Németország", "Italy": "Olaszország",
  "Spain": "Spanyolország", "Portugal": "Portugália", "England": "Anglia", "Scotland": "Skócia",
  "Northern Ireland": "Észak-Írország", "Republic of Ireland": "Írország", "Ireland": "Írország",
  "Netherlands": "Hollandia", "Switzerland": "Svájc", "Austria": "Ausztria",
  "Czech Republic": "Csehország", "Czechia": "Csehország", "Slovakia": "Szlovákia", "Poland": "Lengyelország",
  "Croatia": "Horvátország", "Serbia": "Szerbia", "Slovenia": "Szlovénia",
  "Bosnia and Herzegovina": "Bosznia-Hercegovina", "Bosnia & Herzegovina": "Bosznia-Hercegovina",
  "North Macedonia": "Észak-Macedónia", "Albania": "Albánia", "Kosovo": "Koszovó", "Montenegro": "Montenegró",
  "Greece": "Görögország", "Turkey": "Törökország", "Türkiye": "Törökország", "Romania": "Románia",
  "Bulgaria": "Bulgária", "Ukraine": "Ukrajna", "Belarus": "Fehéroroszország", "Russia": "Oroszország",
  "Georgia": "Grúzia", "Armenia": "Örményország", "Azerbaijan": "Azerbajdzsán", "Kazakhstan": "Kazahsztán",
  "Iceland": "Izland", "Norway": "Norvégia", "Sweden": "Svédország", "Denmark": "Dánia", "Finland": "Finnország",
  "Estonia": "Észtország", "Latvia": "Lettország", "Lithuania": "Litvánia", "Cyprus": "Ciprus",
  "Luxembourg": "Luxemburg", "Israel": "Izrael", "Faroe Islands": "Feröer", "Malta": "Málta",
  "Brazil": "Brazília", "Argentina": "Argentína", "Bolivia": "Bolívia", "Colombia": "Kolumbia",
  "Mexico": "Mexikó", "Canada": "Kanada", "Japan": "Japán", "South Korea": "Dél-Korea", "Korea Republic": "Dél-Korea",
  "Morocco": "Marokkó", "Senegal": "Szenegál", "Egypt": "Egyiptom", "Australia": "Ausztrália",
  "Tunisia": "Tunézia", "Algeria": "Algéria", "Ivory Coast": "Elefántcsontpart", "Cote d'Ivoire": "Elefántcsontpart",
  "Cameroon": "Kamerun",
  // Klubok, amelyeket magyarul másképp írunk (a névegyezés ezeket is párosítja)
  "Bayern Munich": "Bayern München", "Ferencvaros": "Ferencváros",
};
const _huTeamKey = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const HU_TEAM_LOOKUP = Object.fromEntries(Object.entries(HU_TEAM_NAMES).map(([en, hu]) => [_huTeamKey(en), hu]));
// Csapatnév (hendikepnél számmal a végén, pl. "Norway -1.5") magyarítása; ismeretlen név változatlan
function huTeam(name) {
  const m = String(name || "").match(/^(.*?)(\s+[-+]?\d+(?:\.\d+)?)?$/);
  const base = m ? m[1] : String(name || "");
  const hu = HU_TEAM_LOOKUP[_huTeamKey(base)];
  return hu ? hu + ((m && m[2]) || "") : name;
}
// "A vs B" meccsnév magyarítása
const huMatch = name => { const p = String(name || "").split(/\s+vs\.?\s+/i); return p.length === 2 ? `${huTeam(p[0])} vs ${huTeam(p[1])}` : name; };
// Indításkor a még nyitott tippek angol csapatneveit is magyarítjuk (a lezártakhoz nem nyúlunk)
(() => {
  let n = 0;
  const fix = t => {
    const m = huMatch(t.match), p = huTeam(t.pick);
    if (m !== t.match || p !== t.pick) { t.match = m; t.pick = p; n++; }
  };
  for (const t of history) {
    if (t.result && t.result !== "pending") continue;
    if (t.type === "combo") (t.legs || []).forEach(fix); else fix(t);
  }
  if (n) { saveHistory(); console.log(`Csapatnevek magyarítva ${n} nyitott tippnél`); }
})();
// Klubnév-rövidítések ("Paris SG", "Atl. Madrid") → az Odds API teljes neve, hogy a párosítás megtalálja
const CLUB_ALIASES = {
  "paris sg": "paris saint germain", "psg": "paris saint germain", "paris st germain": "paris saint germain",
  "atl madrid": "atletico madrid", "atletico de madrid": "atletico madrid", "atl bilbao": "athletic bilbao",
  "man utd": "manchester united", "man united": "manchester united", "manchester utd": "manchester united",
  "man city": "manchester city", "inter milan": "inter", "internazionale": "inter",
  "nottm forest": "nottingham forest", "wolves": "wolverhampton wanderers", "spurs": "tottenham hotspur",
  "gladbach": "borussia monchengladbach", "m gladbach": "borussia monchengladbach",
  "ftc": "ferencvaros", "fradi": "ferencvaros",
};
// Ékezetként nem bontható betűk (Tromsø, Ærø, Łódź, Kasımpaşa) átírása
const _SPECIAL_LETTERS = { "ø": "o", "Ø": "o", "æ": "ae", "Æ": "ae", "ß": "ss", "ł": "l", "Ł": "l", "đ": "d", "Đ": "d", "ı": "i" };
function normTeam(s) {
  let t = (s || "").replace(/[øØæÆßłŁđĐı]/g, c => _SPECIAL_LETTERS[c])
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const key = t.replace(/[^a-z0-9]+/g, " ").trim();
  if (COUNTRY_ALIASES[key]) t = COUNTRY_ALIASES[key];
  else if (CLUB_ALIASES[key]) t = CLUB_ALIASES[key];
  return t
    .replace(/\b(fc|cf|sc|afc|cd|ac|ss|ssc|as|rc|fk|sk|club|deportivo|united|city)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}
// A meccslistából megkeresi az AI által írt meccsnévhez tartozó bejegyzést (pontos vagy laza
// névpárosítással – fordított sorrendet és magyar országneveket is kezel).
function findMatchEntry(matchList, name) {
  const exact = matchList.find(m => m.match === name);
  if (exact) return exact;
  const parts = String(name || "").split(/\s+vs\.?\s+/i);
  if (parts.length !== 2) return null;
  const nh = normTeam(parts[0]), na = normTeam(parts[1]);
  return matchList.find(x => {
    const p = String(x.match).split(/\s+vs\.?\s+/i);
    if (p.length !== 2) return false;
    const h = normTeam(p[0]), a = normTeam(p[1]);
    return (nameSim(nh, h) && nameSim(na, a)) || (nameSim(nh, a) && nameSim(na, h));
  }) || null;
}
function levDist(a, b) {
  const m = a.length, n = b.length, d = [];
  for (let i = 0; i <= m; i++) d[i] = [i];
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return d[m][n];
}
function nameSim(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  if (short >= 3 && (a.includes(b) || b.includes(a))) return true;
  // Rövid neveknél a betűhiba-tűrés téves párosítást okoz ("roma" ↔ "como"), ezért ott nincs
  if (short < 5) return false;
  return levDist(a, b) <= Math.max(1, Math.floor(short * 0.25));
}

// A tippekben tárolt kezdési idő ("10. 20. 21:00", "10.20 21:00" vagy ISO) → Date (budapesti idő), vagy null
function parseHuCommence(str) {
  const v = String(str || "");
  const iso = v.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (iso) return new Date(Date.UTC(+iso[1], iso[2] - 1, +iso[3], iso[4] - 1, +iso[5]));
  const m = v.match(/(\d{1,2})\.\s*(\d{1,2})\.?\s+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const now = new Date();
  // Budapest ≈ UTC+1/+2 – a párosításhoz és a napos határokhoz ez a pontosság elég
  let d = new Date(Date.UTC(now.getUTCFullYear(), m[1] - 1, +m[2], m[3] - 1, +m[4]));
  if (d - now > 180 * 864e5) d = new Date(Date.UTC(now.getUTCFullYear() - 1, m[1] - 1, +m[2], m[3] - 1, +m[4]));
  return isNaN(d) ? null : d;
}
// A tipp kezdési ideje és a meccs kezdése (ISO) összeillik-e (±36 óra); ismeretlen időnél igen
function sameKickoff(tipCommence, gameCommence) {
  const a = parseHuCommence(tipCommence), b = gameCommence ? new Date(gameCommence) : null;
  return !a || !b || isNaN(b) || Math.abs(a - b) <= 36 * 3600e3;
}
function fdTeamNames(t) {
  return [t?.name, t?.shortName, t?.tla].filter(Boolean).map(normTeam);
}
function fdMatchFixture(game, matches) {
  const kt = new Date(game.commence_time).getTime();
  const nh = normTeam(game.home_team), na = normTeam(game.away_team);
  for (const m of matches) {
    const fkt = new Date(m.utcDate || 0).getTime();
    if (Math.abs(fkt - kt) > 20 * 60000) continue;                 // ±20 perc a kezdéshez horgony
    const homeOk = fdTeamNames(m.homeTeam).some(x => nameSim(nh, x));
    const awayOk = fdTeamNames(m.awayTeam).some(x => nameSim(na, x));
    if (homeOk && awayOk) return m;                                // hazai↔hazai, vendég↔vendég
  }
  return null;
}
// 90 perces eredmény kinyerése: regularTime ha van, különben fullTime
// (REGULAR meccsnél a fullTime = 90 perc). A mezőnevek eltérhetnek (home/away vagy homeTeam/awayTeam).
function fdScore90(m) {
  const pick = o => o && (o.home != null || o.homeTeam != null)
    ? { home: +(o.home ?? o.homeTeam), away: +(o.away ?? o.awayTeam) } : null;
  const s = m.score || {};
  const duration = s.duration || "REGULAR";
  const reg = pick(s.regularTime);
  if (reg) return reg;                                       // regularTime mindig helyes
  if (duration === "EXTRA_TIME" || duration === "PENALTY_SHOOTOUT") {
    // Hosszabbítás/büntetők esetén fullTime ≠ 90 perc → NE használjuk visszaesésként
    console.log(`    ⚠️  KO-meccs (${duration}), de nincs regularTime adat – kiértékelés halasztva: ${m.homeTeam?.shortName || ""} vs ${m.awayTeam?.shortName || ""}`);
    return null;
  }
  return pick(s.fullTime);                                   // REGULAR meccsnél fullTime = 90 perc
}
async function fdMatchesForDate(dateStr, cache) {
  if (!FOOTBALLDATA_TOKEN) return null;
  if (dateStr in cache) return cache[dateStr];
  const to = new Date(new Date(dateStr + "T00:00:00Z").getTime() + 86400000).toISOString().slice(0, 10);
  const url = `https://api.football-data.org/v4/matches?dateFrom=${dateStr}&dateTo=${to}`;   // 1 napos ablak (ingyenes csomag ezt engedi)
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { "X-Auth-Token": FOOTBALLDATA_TOKEN } });
      const body = await r.text();
      if (r.ok) {
        const list = Array.isArray(JSON.parse(body).matches) ? JSON.parse(body).matches : [];
        console.log(`football-data.org ${dateStr}: ${list.length} meccs`);
        cache[dateStr] = list;
        return list;
      }
      if (attempt === 1) { await new Promise(res => setTimeout(res, 1500)); continue; }   // átmeneti hiba → 1 újrapróba
      console.log(`football-data.org HTTP ${r.status} (${dateStr}): ${body.slice(0, 150)}`);
    } catch (e) {
      if (attempt === 1) { await new Promise(res => setTimeout(res, 1500)); continue; }
      console.error(`football-data.org hiba (${dateStr}):`, e.message);
    }
  }
  cache[dateStr] = null;
  return null;
}
// Visszatér: { home, away, status } a 90 perces eredménnyel, vagy null ha nincs megbízható párosítás.
async function regulationScore(game, cache) {
  if (!FOOTBALLDATA_TOKEN) return null;
  const base = new Date(game.commence_time);
  const dates = [base.toISOString().slice(0, 10)];
  const nxt = new Date(base.getTime() + 6 * 3600000).toISOString().slice(0, 10);
  if (nxt !== dates[0]) dates.push(nxt);                            // UTC éjfélen átnyúló kezdés
  for (const d of dates) {
    const fx = await fdMatchesForDate(d, cache);
    if (!fx) continue;
    const m = fdMatchFixture(game, fx);
    if (m && m.status === "FINISHED") {
      const sc = fdScore90(m);
      const dur = m.score?.duration || "REGULAR";
      if (sc && sc.home != null) {
        if (dur === "EXTRA_TIME" || dur === "PENALTY_SHOOTOUT") {
          console.log(`    ℹ️  KO-meccs (${dur}): 90 perces eredmény = ${sc.home}-${sc.away} (nem a végeredmény!)`);
        }
        const h = m.score?.halfTime;
        const htHome = h ? (h.home ?? h.homeTeam) : null, htAway = h ? (h.away ?? h.awayTeam) : null;
        return { home: sc.home, away: sc.away, status: dur,
                 ht: htHome != null && htAway != null ? { home: +htHome, away: +htAway } : null };
      }
    }
  }
  return null;
}

// Egy piac kiértékelése a 90 perces eredmény alapján. Visszatér:
// won / lost / push / half_won / half_lost, vagy null ha nem értelmezhető.
// Az AI tippjének ellenőrzése a meccs valós oddsaival: a tipp csak akkor marad, ha a kimenet
// létezik ezen a meccsen (a választott csapat itt játszik, a gól-/hendikepvonal szerepel az
// oddsok között) és a rendszer el is tudja számolni. Visszaadja a valós oddsot (BTTS-nél az
// Odds API nem ad oddsot → null), vagy { error } ha a tipp nem ehhez a meccshez tartozik.
// Hendikepnél az AI néha a vonalat a piacba írja ("Hendikep +1.5"), a tippbe csak a csapatot
// ("Goztepe"). Az ellenőrzés és az elszámolás a tipp végén keresi a vonalat → odaillesztjük.
function normalizeHandicapPick(market, pick) {
  const mk = String(market || ""), pk = String(pick || "").trim();
  if (!/hendikep|handicap/i.test(mk) || /[-+]?\d+(?:[.,]\d+)?$/.test(pk)) return pk;
  const m = mk.match(/([-+]?\d+(?:[.,]\d+)?)\s*$/);
  if (!m) return pk;
  const line = m[1].replace(",", ".");
  return `${pk} ${/^[-+]/.test(line) || parseFloat(line) === 0 ? line : "+" + line}`;
}

// Csapat gólszáma ("Csapat gólszám" / "Arsenal több mint 1,5 gól") és 1. félidő gólszáma
// ("1. félidő gólszám" / "Több mint 0,5 gól") felismerése. Visszatér:
// { kind: "team" | "h1", side: "Over" | "Under", line, team? } vagy null (más piac).
const H1_RE = /(1\.?\s*félidő|első félidő|\b1f\b|first half|1st half|\bh1\b)/g;
function specialPick(market, pick) {
  const txt = x => String(x || "").toLowerCase().replace(/,/g, ".");
  const mk = txt(market), pk = txt(pick);
  const isH1 = new RegExp(H1_RE.source).test(mk + " " + pk);
  const isTeam = /csapat|team total/.test(mk);
  if (!isH1 && !isTeam) return null;
  if (isH1 && isTeam) return { kind: "unsupported" };
  const pkC = pk.replace(H1_RE, " "), mkC = mk.replace(H1_RE, " ");
  const under = /under|kevesebb/.test(pkC) || (!/over|több/.test(pkC) && /under|kevesebb/.test(mkC));
  const over  = !under && /over|több/.test(pkC + " " + mkC);
  if (!under && !over) return { kind: "unsupported" };
  const lineM = pkC.match(/(?:over|under|több mint|kevesebb mint)\s*(\d+(?:\.\d+)?)/) || pkC.match(/(\d+\.\d+)/) || mkC.match(/(\d+\.\d+)/);
  if (!lineM) return { kind: "unsupported" };
  const out = { kind: isH1 ? "h1" : "team", side: under ? "Under" : "Over", line: parseFloat(lineM[1]) };
  if (!isH1) {
    out.team = String(pick || "").replace(/\s*(több mint|kevesebb mint|over|under)\b.*$/i, "").trim();
    if (!out.team) return { kind: "unsupported" };
  }
  return out;
}

function checkPickAgainstOdds(entry, market, pick) {
  const txt = x => String(x || "").toLowerCase().replace(/,/g, ".");
  const mk = txt(market), pk = txt(pick);
  const [home, away] = String(entry.match || "").split(/\s+vs\.?\s+/i);
  const odds = entry.odds || [];
  const teamOf = name => {
    const n = normTeam(String(name || "").replace(/\s*[-+]?\d+(\.\d+)?$/, "").trim());
    return nameSim(n, normTeam(home)) ? "home" : nameSim(n, normTeam(away)) ? "away" : null;
  };
  if (mk.includes("fogadáskészítő") || mk.includes("fogadaskeszito") || mk.includes("bet builder"))
    return { error: "fogadáskészítő – nem elszámolható" };
  if (isStatMarket(market, pick)) return { error: "statisztikai piac (szöglet, lap…) – nincs hozzá adat" };
  const sp = specialPick(market, pick);
  if (sp) {
    let o = null;
    if (sp.kind === "h1") {
      o = odds.find(x => x.market === `1F ${sp.side} ${sp.line}`);
      if (!o) return { error: `nincs 1. félidős ${sp.side} ${sp.line} vonal az oddsok között` };
    } else if (sp.kind === "team") {
      const side = teamOf(sp.team);
      if (!side) return { error: `"${sp.team}" nem játszik ezen a meccsen` };
      o = odds.find(x => x.market === `Csapat ${sp.side} ${sp.line}` && teamOf(x.team) === side);
      if (!o) return { error: `nincs ${sp.team} ${sp.side} ${sp.line} csapatgól-vonal az oddsok között` };
    } else return { error: `nem elszámolható piac: "${market}" / "${pick}"` };
    return { odds: o.odds, fairProb: o.fairProb ?? null };
  }
  if (mk === "1x2") {
    const p = pk.trim();
    let side = /^(draw|döntetlen|x)$/.test(p) ? "draw"
             : /^(1|hazai győzelem|home win)$/.test(p) ? "home"
             : /^(2|vendég győzelem|away win)$/.test(p) ? "away" : teamOf(pick);
    if (!side) return { error: `"${pick}" nem játszik ezen a meccsen` };
    const o = odds.find(x => x.market === "1X2" && (side === "draw" ? /^draw$/i.test(x.name) : teamOf(x.name) === side));
    return { odds: o ? o.odds : null, fairProb: o ? (o.fairProb ?? null) : null };
  }
  if (mk.includes("btts") || mk.includes("mindkét") || pk.includes("mindkét")) return { odds: null };
  const has = (...w) => w.some(x => pk.includes(x) || mk.includes(x));
  if (has("over", "több mint", "under", "kevesebb mint")) {
    const isUnder = pk.includes("under") || pk.includes("kevesebb mint") || (!pk.includes("over") && !pk.includes("több mint") && (mk.includes("under") || mk.includes("kevesebb mint")));
    const line = parseFloat((pk.match(/\d+(\.\d+)?/) || mk.match(/\d+(\.\d+)?/) || [NaN])[0]);
    const o = odds.find(x => x.market === `${isUnder ? "Under" : "Over"} ${line}`);
    if (!o) return { error: `nincs ${isUnder ? "Under" : "Over"} ${line} vonal az oddsok között` };
    return { odds: o.odds, fairProb: o.fairProb ?? null };
  }
  if (mk.includes("hendikep") || mk.includes("handicap")) {
    const lm = String(pick || "").match(/[-+]?\d+(\.\d+)?$/);
    const side = teamOf(pick);
    if (!lm || !side) return { error: `hendikep tipp nem ehhez a meccshez illik: "${pick}"` };
    const line = parseFloat(lm[0]);
    const o = odds.find(x => /^Hendikep/.test(x.market) && teamOf(x.name) === side &&
                             parseFloat((String(x.name).match(/[-+]?\d+(\.\d+)?$/) || [NaN])[0]) === line);
    if (!o) return { error: `nincs ilyen hendikep vonal: "${pick}"` };
    return { odds: o.odds, fairProb: o.fairProb ?? null };
  }
  return { error: `nem elszámolható piac: "${market}"` };
}

// ht: a félidős eredmény ({ home, away }) – csak az 1. félidős piacokhoz kell; ha nincs, null
// (a tipp nyitva marad, az admin zárja kézzel).
// Nem gólalapú statisztikai piacok (szöglet, lapok, les, szabálytalanság, lövések, bedobás…):
// ezekhez nincs adatunk – a gólszámmal kiértékelni HIBÁS lenne (pl. "Több mint 9,5 szöglet").
const STAT_MARKET_RE = /szöglet|corner|sárga|piros\s*lap|\blap(ok)?\b|kártya|\bcards?\b|booking|\bles(ek|ről)?\b|offside|szabálytalan|\bfouls?\b|lövés|kapura|\bshots?\b|bedobás|throw.?in|kirúgás|goal.?kick|gólpassz|assist|büntető|penalt/i;
const isStatMarket = (market, pick) => STAT_MARKET_RE.test(`${market || ""} ${pick || ""}`);

// Dupla esély és "döntetlen esetén visszajár" (DNB) piac felismerése.
// Visszatér: { kind: "dc", picks: [tipp-részek] } | { kind: "dnb", team } | null
const DC_RE  = /dupla esély|kettős esély|double chance/i;
const DNB_RE = /döntetlen esetén visszajár|draw no bet|\bdnb\b/i;
function dcDnbPick(market, pick) {
  const mk = String(market || ""), pk = String(pick || "").trim();
  if (DNB_RE.test(mk) || DNB_RE.test(pk)) {
    const team = pk.replace(DNB_RE, "").replace(/[()]/g, "").trim();
    return team ? { kind: "dnb", team } : null;
  }
  if (DC_RE.test(mk) || /^(1x|x2|12)$/i.test(pk)) {
    if (/^(1x|x2|12)$/i.test(pk)) return { kind: "dc", code: pk.toUpperCase() };
    const parts = pk.split(/\s+vagy\s+|\s+or\s+|\s*\/\s*/i).map(s => s.trim()).filter(Boolean);
    return parts.length === 2 ? { kind: "dc", picks: parts } : null;
  }
  return null;
}
// undefined: nem ilyen piac · null: ilyen, de nem dönthető el (pl. ismeretlen csapatnév) · különben az eredmény
function settleDcDnb(market, pick, homeTeam, awayTeam, homeScore, awayScore) {
  const p = dcDnbPick(market, pick);
  if (!p) return DC_RE.test(String(market || "")) || DNB_RE.test(String(market || "")) ? null : undefined;
  const sideOf = x => /^(döntetlen|x|draw)$/i.test(String(x).trim()) ? "draw"
    : nameSim(normTeam(x), normTeam(homeTeam)) ? "home" : nameSim(normTeam(x), normTeam(awayTeam)) ? "away" : null;
  const outcome = homeScore > awayScore ? "home" : homeScore < awayScore ? "away" : "draw";
  if (p.kind === "dnb") {
    const side = sideOf(p.team);
    if (!side || side === "draw") return null;
    if (outcome === "draw") return "push";
    return side === outcome ? "won" : "lost";
  }
  const sides = p.code ? { "1X": ["home", "draw"], "X2": ["draw", "away"], "12": ["home", "away"] }[p.code] : p.picks.map(sideOf);
  if (!sides || sides.includes(null) || sides[0] === sides[1]) return null;
  return sides.includes(outcome) ? "won" : "lost";
}

function settleMarket(market, pick, homeTeam, awayTeam, homeScore, awayScore, ht = null) {
  if (isStatMarket(market, pick)) return null;       // kézi kiértékelés
  // Az AI magyar piac-/kimenetneveket ad ("Több mint 2,5 gól", "Mindkét csapat betalál",
  // "Hazai győzelem"), de angolul is jöhet ("Over 2.5", "BTTS") – mindkettőt felismerjük.
  const txt = x => String(x || "").toLowerCase().replace(/,/g, ".");
  const mk = txt(market), pk = txt(pick);
  // Fogadáskészítő (bet builder): manuális kiértékelés szükséges
  if (mk.includes("fogadáskészítő") || mk.includes("fogadaskeszito") || mk.includes("bet builder")) return null;
  const sp = specialPick(market, pick);
  if (sp) {
    let goals;
    if (sp.kind === "h1") {
      if (!ht || ht.home == null || ht.away == null) return null;
      goals = ht.home + ht.away;
    } else if (sp.kind === "team") {
      const isH = nameSim(normTeam(sp.team), normTeam(homeTeam)), isA = nameSim(normTeam(sp.team), normTeam(awayTeam));
      if (isH === isA) return null;
      goals = isH ? homeScore : awayScore;
    } else return null;
    const r = settleQuarter(goals, sp.line);
    if (sp.side === "Over") return r;
    return r === "won" ? "lost" : r === "lost" ? "won" : r === "half_won" ? "half_lost" : r === "half_lost" ? "half_won" : r;
  }
  const res2 = settleDcDnb(market, pick, homeTeam, awayTeam, homeScore, awayScore);
  if (res2 !== undefined) return res2;
  // A pick csapatneve az AI-tól jön ("Molde"), a valós név az odds API-tól ("Molde FK") –
  // ezért laza (normalizált) névegyezést használunk, nem szigorú ===-t.
  const pickIsHome = () => nameSim(normTeam(pick), normTeam(homeTeam));
  const pickIsAway = () => nameSim(normTeam(pick), normTeam(awayTeam));
  if (mk === "1x2") {
    // Három kimenet: csapattippnél döntetlen = vereség (push nincs).
    if (/^draw$|^döntetlen$|^x$/.test(pk.trim())) return homeScore === awayScore ? "won" : "lost";
    if (/^1$|^hazai győzelem$|^home win$/.test(pk.trim()) || pickIsHome()) return homeScore > awayScore ? "won" : "lost";
    if (/^2$|^vendég győzelem$|^away win$/.test(pk.trim()) || pickIsAway()) return awayScore > homeScore ? "won" : "lost";
    return null;
  }
  if (mk.includes("btts") || mk.includes("mindkét") || pk.includes("mindkét")) {
    const both = homeScore > 0 && awayScore > 0;
    const no   = /^(nem|no)$/.test(pk.trim()) || pk.includes("nem talál") || mk.includes("nem talál") || /\bno$/.test(pk.trim());
    return (no ? !both : both) ? "won" : "lost";
  }
  // Over/Under: a kimenet (pick) dönt, mert a market lehet általános is ("Over/Under")
  const has = (...w) => w.some(x => pk.includes(x));
  const isUnder = has("under", "kevesebb mint") || (!has("over", "több mint") && (mk.includes("under") || mk.includes("kevesebb mint")));
  const isOver  = !isUnder && (has("over", "több mint") || mk.includes("over") || mk.includes("több mint"));
  if (isOver || isUnder) {
    const line = parseFloat((mk.match(/\d+(\.\d+)?/) || pk.match(/\d+(\.\d+)?/) || [0])[0]);
    const r = settleQuarter(homeScore + awayScore, line);          // ázsiai over is (2.75 stb.)
    if (isOver) return r;
    return r === "won" ? "lost" : r === "lost" ? "won"             // Under = az Over ellentettje
         : r === "half_won" ? "half_lost" : r === "half_lost" ? "half_won" : r;
  }
  if (mk.includes("hendikep") || mk.includes("handicap")) {
    const lineMatch = (pick || "").match(/-?\+?[\d.]+$/);
    if (!lineMatch) return null;
    const h      = parseFloat(lineMatch[0].replace("+", ""));      // pl. +0.75 / -1.5
    const team   = (pick || "").replace(/\s*[-+]?[\d.]+$/, "").trim();  // a csapatnév a hendikep előtt (0-s vonalnál előjel nélkül)
    const isHome = nameSim(normTeam(team), normTeam(homeTeam));
    const d      = isHome ? homeScore - awayScore : awayScore - homeScore;
    return settleQuarter(d, -h);
  }
  return null;
}

// ── Eredményjelölés ───────────────────────────────────────
async function checkResults() {
  // AI single tippek: pending vagy nem manual
  const pendingAi   = history.filter(t => t.type === "ai"   && (t.result === "pending" || !t.manual));
  // Free tippek: csak a valóban pending-ek
  const pendingFree = history.filter(t => t.type === "free"  && (!t.result || t.result === "pending"));
  const pendingSingles = [...pendingAi, ...pendingFree];
  // Kombik: nyitottak ÉS amelyeknek van még kitöltetlen lábuk
  const combosToCheck = history.filter(t => t.type === "combo" &&
    (!t.result || t.result === "pending" || (t.legs || []).some(l => !l.result)));
  if (!pendingSingles.length && !combosToCheck.length) return;
  console.log(`Eredmények ellenőrzése (${pendingAi.length} single, ${combosToCheck.length} kombi, ${pendingFree.length} free)...`);
  let changed = false;
  const fdCache = {};
  const manualNeeded = [];   // lezárt meccs, de automatikusan nem kiértékelhető tipp / kombi láb

  // 1. Befejezett meccsek 90 perces eredményének összegyűjtése (meccsnév → eredmény)
  // Csak azokat a sportokat kérdezzük le, amelyekhez ténylegesen van pending tipp → kredit takarékosság
  const allPending = [...pendingSingles, ...combosToCheck.flatMap(c => c.legs || [])];
  const neededSports = new Set(allPending.map(t => t.sportKey).filter(Boolean));
  // Ha BÁRMELY nyitott tippnél hiányzik a sportKey (régi vagy kézi tipp), az összes ligát
  // lekérjük, különben az a tipp sosem záródna le
  const sportsToCheck = allPending.every(t => t.sportKey) ? [...neededSports] : Object.keys(SPORT_MAP);
  console.log(`  Odds API lekérés: ${sportsToCheck.length} sport (${sportsToCheck.join(", ")})`);
  const completed = {};
  for (const sportKey of sportsToCheck) {
    try {
      const r = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/scores/?apiKey=${ODDS_API_KEY}&daysFrom=3`);
      if (!r.ok) {
        // Pl. ismeretlen ligakulcs: enélkül a liga tippjei csendben sosem záródnának le
        console.log(`  Scores API hiba (${sportKey}): HTTP ${r.status} ${(await r.text().catch(() => "")).slice(0, 120)}`);
        continue;
      }
      const games = await r.json();
      for (const game of games) {
        if (!game.completed || !game.scores) continue;
        const matchName = `${game.home_team} vs ${game.away_team}`;
        let homeScore = parseInt(game.scores.find(s => s.name === game.home_team)?.score || 0);
        let awayScore = parseInt(game.scores.find(s => s.name === game.away_team)?.score || 0);
        let src = "odds", ht = null;
        const reg = await regulationScore(game, fdCache);
        if (reg) { homeScore = reg.home; awayScore = reg.away; ht = reg.ht; src = `90'(${reg.status})`; }
        completed[matchName] = { home_team: game.home_team, away_team: game.away_team, homeScore, awayScore, ht, id: game.id, src,
                                 commence: game.commence_time };
      }
    } catch (e) { console.error(`Scores hiba (${sportKey}):`, e.message); }
  }

  // A tippek "match" neve az AI-tól jön, a completed kulcsai az odds API-tól – ezek eltérhetnek
  // (pl. "Tromso vs Vålerenga" vs "Tromsø IL vs Vålerenga Fotball"), sőt az AI a hazai/vendég
  // sorrendet is felcserélheti ("Molde vs Aalesund" a valós "Aalesund vs Molde" helyett).
  // Ezért: pontos egyezés → normalizált egyezés → FORDÍTOTT sorrendű egyezés.
  // A kiértékelés mindig a valós (odds API-s) hazai/vendég csapatot használja, így a
  // fordított párosítás sem torzítja az eredményt.
  const completedList = Object.entries(completed);
  // A kezdési időnek is egyeznie kell (±36 óra), hogy egy hasonló nevű másik meccs ne párosuljon
  const findByName = (name, commence) => {
    if (completed[name] && sameKickoff(commence, completed[name].commence)) return completed[name];  // pontos egyezés
    const parts = String(name || "").split(/\s+vs\.?\s+/i);
    if (parts.length !== 2) return null;
    const nh = normTeam(parts[0]), na = normTeam(parts[1]);
    const cands = completedList.filter(([, g]) => sameKickoff(commence, g.commence));
    for (const [, g] of cands) {                                     // normalizált egyezés
      if (nameSim(nh, normTeam(g.home_team)) && nameSim(na, normTeam(g.away_team))) return g;
    }
    for (const [, g] of cands) {                                     // fordított hazai/vendég
      if (nameSim(nh, normTeam(g.away_team)) && nameSim(na, normTeam(g.home_team))) {
        console.log(`    ⇄ Fordított névsorrend: "${name}" → ${g.home_team} vs ${g.away_team}`);
        return g;
      }
    }
    return null;
  };
  const findGame = tip => findByName(tip.match, tip.commence) || Object.values(completed).find(g => g.id === tip.matchId);
  // Az Odds API csak az utolsó 3 nap eredményeit adja: ami ennél régebbi és még nincs lezárva,
  // az magától már sosem záródna le → kézi kiértékelésre jelezzük
  const tooOld = commence => { const d = parseHuCommence(commence); return !!d && Date.now() - d > 4 * 864e5; };
  // A kézi értesítőben a meccs kezdése (vagy ha nincs, a tipp felvétele) – így könnyű megtalálni a tippek oldalon
  const when = (t, fallback) => t.commence ? ` 🕐 ${t.commence}` : (fallback && fallback.addedAt ? ` (felvéve: ${fallback.addedAt})` : "");
  const comboInfo = c => ` – ${c.legN || (c.legs || []).length} lábas kombi, össz odds ${c.odds}`;

  // 2. Single tippek kiértékelése
  for (const tip of pendingSingles) {
    const g = findGame(tip);
    if (!g) {
      if (tooOld(tip.commence) && !tip.manualNeeded && (!tip.result || tip.result === "pending"))
        manualNeeded.push({ kind: "tip", id: tip.id, label: `${tip.match}${when(tip, tip)} – ${tip.pick} (nincs eredmény, 3 napnál régebbi)` });
      continue;
    }
    const result = settleMarket(tip.market, tip.pick, g.home_team, g.away_team, g.homeScore, g.awayScore, g.ht);
    if (!result) {
      console.log(`    ✗ ${tip.market}/${tip.pick} – nem értékelhető`);
      if (!tip.manualNeeded && (!tip.result || tip.result === "pending")) manualNeeded.push({ kind: "tip", id: tip.id, label: `${tip.match}${when(tip, tip)} – ${tip.pick}` });
      continue;
    }
    if (tip.result === result && tip.homeScore != null) continue;
    const fix = tip.result && tip.result !== "pending" && tip.result !== result ? " (JAVÍTÁS)" : "";
    console.log(`  ${g.home_team} vs ${g.away_team}: ${g.homeScore}-${g.awayScore} [${g.src}] · ${tip.pick} → ${result}${fix}`);
    const patch = { result, homeScore: g.homeScore, awayScore: g.awayScore, settledAt: nowHu() };
    history  = history.map(t => t.id === tip.id ? { ...t, ...patch } : t);
    aiTips   = aiTips.map(t => t.id === tip.id ? { ...t, ...patch } : t);
    freeTips = freeTips.map(t => t.id === tip.id ? { ...t, ...patch } : t);
    changed = true;
  }

  // 3. Kombik – MINDEN láb önállóan a meccs eredménye alapján (laza névpárosítással, lásd fent).
  // KORAI VESZTES: ha akár EGY láb már vesztett, a kombi matematikailag nem nyerhet → azonnal
  // "lost" (bekerül a statisztikába), a hátralévő lábakat pedig a későbbi futások töltik ki.
  for (const combo of combosToCheck) {
    const legGames = combo.legs.map(leg => findByName(leg.match, leg.commence));
    const legResFresh = [];  // csak az aktuális futás fresh eredményei
    const legRes = combo.legs.map((leg, i) => {
      const g = legGames[i];
      // Ha a meccs kezdési ideje még nem jött el (>0 óra van hátra), ne értékeljük ki
      const kickoff = parseHuCommence(leg.commence);
      if (kickoff) {
        const hoursUntil = (kickoff - Date.now()) / 3600000;
        if (hoursUntil > 0.5) {
          console.log(`    Láb kihagyva (jövőbeli, ${hoursUntil.toFixed(1)}h): ${leg.match}`);
          legResFresh.push(null);
          return null;  // jövőbeli meccsnek nem lehet érvényes eredménye
        }
      }
      const fresh = g ? settleMarket(leg.market, leg.pick, g.home_team, g.away_team, g.homeScore, g.awayScore, g.ht) : null;
      // Statisztikai piac (szöglet, lap…): csak kézzel zárható – a korábbi, gólból számolt eredmény sem számít
      const res = leg.manual ? leg.result : isStatMarket(leg.market, leg.pick) ? null : (fresh || leg.result || null);
      if (g && !res && !leg.manualNeeded) manualNeeded.push({ kind: "leg", id: combo.id, idx: i, label: `${leg.match}${when(leg, combo)} – ${leg.pick}${comboInfo(combo)}` });
      if (!g && !res && !leg.manualNeeded && tooOld(leg.commence))
        manualNeeded.push({ kind: "leg", id: combo.id, idx: i, label: `${leg.match}${when(leg, combo)} – ${leg.pick}${comboInfo(combo)} (nincs eredmény, 3 napnál régebbi)` });
      if (res) console.log(`    Láb eredmény: ${leg.match} → ${res} (fresh:${fresh}, g:${!!g}, commence:${leg.commence})`);
      legResFresh.push(fresh);  // aktuális evaluáció eredménye
      return res;
    });
    const legs      = combo.legs.map((l, i) => ({ ...l, result: legRes[i] }));
    const legsFilled = JSON.stringify(legs) !== JSON.stringify(combo.legs);
    // Egy korábbi futásban már vesztesnek értékelt láb is bukott kombit jelent: az Odds API
    // 3 nap után már nem adja vissza a meccset, de a láb eredménye ettől még érvényes
    const anyLost   = legRes.some(r => r === "lost");
    const allKnown  = legRes.every(r => !!r);

    if (anyLost) {
      // A kombi bukott – akkor is, ha más lábak még nyitottak.
      const patch = { result: "lost", comboPayout: 0, legs, settledAt: combo.settledAt || nowHu() };
      if (combo.result !== "lost" || legsFilled) {
        history   = history.map(t => t.id === combo.id ? { ...t, ...patch } : t);
        comboTips = comboTips.map(t => t.id === combo.id ? { ...t, ...patch } : t);
        changed = true;
        const open = legs.filter(l => !l.result).length;
        if (combo.result !== "lost")
          console.log(`  KOMBI (${combo.legN} lábas) → lost (vesztes láb${open ? `, ${open} láb még nyitott` : ""})`);
      }
      continue;
    }

    if (!allKnown) {
      const open = combo.legs.filter((l, i) => !legRes[i])
        .map((l, i) => `${l.match}${legGames[combo.legs.indexOf(l)] ? " (piac nem értékelhető: " + l.market + "/" + l.pick + ")" : " (meccs még nincs lezárva)"}`);
      if (legsFilled) {   // részeredmények mentése (megjelenítéshez)
        history   = history.map(t => t.id === combo.id ? { ...t, legs } : t);
        comboTips = comboTips.map(t => t.id === combo.id ? { ...t, legs } : t);
        changed = true;
      }
      console.log(`  KOMBI (${combo.legN} lábas) – még nyitott: ${open.join("; ")}`);
      continue;
    }

    // Minden láb ismert és egyik sem vesztett → tényleges kifizetés
    const mults = legRes.map((r, i) => {
      const o = parseFloat(combo.legs[i].odds) || 0;
      switch (r) {
        case "won":       return o;
        case "half_won":  return (1 + o) / 2;
        case "push":      return 1;
        case "half_lost": return 0.5;
        default:          return 0;
      }
    });
    const payout = mults.reduce((a, b) => a * b, 1);
    const result = payout > 1.0001 ? "won" : payout < 0.9999 ? "lost" : "push";
    const patch  = { result, comboPayout: parseFloat(payout.toFixed(2)), legs, settledAt: nowHu() };
    if (combo.result !== result || combo.comboPayout !== patch.comboPayout || legsFilled) {
      history   = history.map(t => t.id === combo.id ? { ...t, ...patch } : t);
      comboTips = comboTips.map(t => t.id === combo.id ? { ...t, ...patch } : t);
      changed = true;
      console.log(`  KOMBI (${combo.legN} lábas) → ${result} (x${patch.comboPayout})`);
    }
  }

  // Lezárt meccs, de a tipp/láb nem értékelhető automatikusan (pl. szöglet) → egyszeri admin-értesítés
  if (manualNeeded.length) {
    history = history.map(t => {
      const mine = manualNeeded.filter(m => m.id === t.id);
      if (!mine.length) return t;
      if (t.type !== "combo") return { ...t, manualNeeded: true };
      return { ...t, legs: (t.legs || []).map((l, i) => mine.some(m => m.idx === i) ? { ...l, manualNeeded: true } : l) };
    });
    refreshTipLists();
    changed = true;
    sendTelegram(`✋ <b>Kézi kiértékelés kell</b> (${manualNeeded.length})\n` +
      manualNeeded.map(m => "• " + String(m.label).replace(/&/g, "&amp;").replace(/</g, "&lt;")).join("\n") +
      `\n\nEzeket a rendszer nem tudja automatikusan kiértékelni (pl. szöglet/lap piac, vagy 3 napnál régebbi meccs, aminek nem jött eredmény) – állítsd be kézzel a tippek oldalon.`).catch(() => {});
  }

  if (changed) {
    saveHistory();
    freeTips = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));
    console.log("Eredmények mentve ✓");
  }
  else console.log("Nincs új lezárt meccs.");
}


// ── Ütemező ───────────────────────────────────────────────
function scheduleNextFetch() {
  const { hour, minute, day } = getHungarianTime();
  const isWeekend  = day === 0 || day === 5 || day === 6;
  const fetchHours = isWeekend ? [10, 15, 19] : [15];
  let minsUntilNext = null;
  for (const h of fetchHours) {
    const diff = (h - hour) * 60 - minute;
    if (diff > 0) { minsUntilNext = diff; break; }
  }
  if (!minsUntilNext) {
    const tomorrowDay = (day + 1) % 7;
    const isWE        = tomorrowDay === 0 || tomorrowDay === 5 || tomorrowDay === 6;
    minsUntilNext     = (24 - hour) * 60 - minute + (isWE ? 10 : 15) * 60;
  }
  const h = Math.floor(minsUntilNext / 60), m = minsUntilNext % 60;
  console.log(`Következő lekérés: ${h} óra ${m} perc múlva (magyar idő)`);
  setTimeout(() => { fetchAndProcess(); scheduleNextFetch(); }, minsUntilNext * 60 * 1000);
}


// ── Lejárt előfizetések ellenőrzése ──────────────────────────
function checkExpiredSubscriptions() {
  const now = new Date();
  const expired = usersDb.all().filter(u =>
    u.plan === "pro" &&
    u.paidUntil &&
    new Date(u.paidUntil) < now &&
    !u.isAdmin
  );
  if (!expired.length) return;
  expired.forEach(u => {
    const expiredAt = new Date().toISOString();
    usersDb.update(u.id, { plan: "free", subscriptionStatus: "cancelled", cancelledAt: expiredAt, extendedUntil: null });
    console.log(`Előfizetés lejárt, visszaminősítve: ${u.email} (lejárt: ${u.paidUntil})`);
    sendTelegram(`⏰ <b>Előfizetés lejárt</b>\n${String(u.email).replace(/&/g, "&amp;").replace(/</g, "&lt;")}\nLejárt: ${new Date(u.paidUntil).toLocaleDateString("hu-HU")}`).catch(() => {});
    mailer.sendSubscriptionExpired(u.email).catch(e => console.error("Email hiba:", e.message));
    const adminEmail = process.env.ADMIN_EMAIL;
    if (adminEmail) mailer.send({
      to: adminEmail,
      subject: `⏰ Előfizetés lejárt – ${u.email}`,
      text: `${u.email} előfizetése lejárt.`,
      html: `<p>A <b>${u.email}</b> felhasználó előfizetése lejárt (${u.paidUntil}).</p>`,
    }).catch(e => console.error("Admin email hiba:", e.message));
  });
  console.log(`Lejárt előfizetések: ${expired.length} felhasználó visszaminősítve.`);
}

// Indításkor azonnal lefut (startup után fogja az esetleg lejártakat kezelni)
checkExpiredSubscriptions();

// Adatjavítás: fizető (pro) tag, akinek a lejárata (paidUntil) a jövőben van, de a hozzáférést is
// meghatározó mezők elmaradtak (régi kódverzió vagy Stripe-esemény után): subscriptionStatus nem aktív,
// vagy a currentPeriodEnd korábbi a lejáratnál. Ilyenkor a tagok oldalon "FIZETŐ" látszott, de a
// VIP-tippeket nem látta. Indításkor rendbe tesszük, és szólunk az adminnak.
function repairPaidAccess() {
  const now = Date.now();
  const fixed = [];
  for (const u of usersDb.all()) {
    if (u.isAdmin || u.disabled || u.plan !== "pro") continue;
    const paid = Date.parse(u.paidUntil);
    if (!Number.isFinite(paid) || paid < now) continue;
    const cpe = Date.parse(u.currentPeriodEnd);
    const statusOk = ["active", "trialing"].includes(u.subscriptionStatus || "");
    if (statusOk && Number.isFinite(cpe) && cpe >= paid) continue;
    usersDb.update(u.id, { subscriptionStatus: statusOk ? u.subscriptionStatus : "active", currentPeriodEnd: u.paidUntil });
    fixed.push(`${u.email} (státusz: ${u.subscriptionStatus || "–"}, periódusvég: ${u.currentPeriodEnd ? new Date(u.currentPeriodEnd).toLocaleDateString("hu-HU") : "–"})`);
  }
  if (!fixed.length) return;
  console.log(`Hozzáférés javítva ${fixed.length} fizető tagnál: ${fixed.join("; ")}`);
  const esc = x => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  sendTelegram(`🔧 <b>Hozzáférés javítva</b> (${fixed.length} fizető tag)\n${fixed.map(esc).join("\n")}`).catch(() => {});
}
repairPaidAccess();

// ── VIP próbaidő e-mailek: kampány-ajánlatok (napi kerettel), lejárat előtti emlékeztető, lejárat ──
// A Resend ingyenes csomagja napi 100 levelet enged (a tipp-értesítők is ebbe számítanak), ezért a
// kampány hullámokban megy: csak annyi ajánlat, amennyi próbaidős belefér a napi tipp-e-mailekbe
// (routes/trial.js capacityState, lib/mailQuota.js) – a többiek várólistán várnak, akár hetekig.
const trialRoutes = require("./routes/trial");
// Az ajánlatok csak napközben mennek ki (magyar idő, órától–óráig): az éjjel érkező levél reggelre
// a többi alá csúszik. TRIAL_OFFER_HOURS env, pl. "8-20" (alapértelmezés).
const TRIAL_OFFER_HOURS = (() => {
  const m = String(process.env.TRIAL_OFFER_HOURS || "8-20").match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  return m ? [+m[1], +m[2]] : [8, 20];
})();
const inOfferHours = () => { const { hour } = getHungarianTime(); return hour >= TRIAL_OFFER_HOURS[0] && hour < TRIAL_OFFER_HOURS[1]; };
const parseHuStamp = s => {
  const m = String(s || "").match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s+(\d{1,2}):(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : NaN;
};
// A próbaidő alatt lezárt VIP tippek (single + kombi) eredménye – az emlékeztető / lejárati levélbe
function trialTipStats(u) {
  const from = new Date(u.trialStartedAt).getTime();
  const tips = history.filter(t => t.type !== "free" && isStatTip(t) && parseHuStamp(t.settledAt) >= from);
  return {
    settled: tips.length,
    won:  tips.filter(t => t.result === "won" || t.result === "half_won").length,
    lost: tips.filter(t => t.result === "lost" || t.result === "half_lost").length,
    profit: Math.round(tips.reduce((a, t) => a + statProfit(t), 0) * 100) / 100,
  };
}
// Hosszú távú (összes publikált, lezárt tipp) eredmény – ugyanaz a szabály, mint a statisztika oldalon
function overallTipStats() {
  const tips = history.filter(isStatTip);
  const profit = Math.round(tips.reduce((a, t) => a + statProfit(t), 0) * 100) / 100;
  const staked = stakedSum(tips);
  return { settled: tips.length, profit, roi: staked ? Math.round(profit / staked * 1000) / 10 : 0 };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let _trialMailRunning = false, _trialQueueLogged = false;
async function processTrialMail() {
  if (_trialMailRunning || !auth.PAID_MODE) return;
  _trialMailRunning = true;
  try {
    const now = Date.now();
    const raw = () => usersDb.all().map(u => usersDb.findById(u.id)).filter(u => u && !u.disabled && !u.isAdmin);
    for (const u of raw()) {
      if (!u.trialEndsAt || trial.isPayer(u)) continue;
      const end = new Date(u.trialEndsAt).getTime();
      // A napi keretbe nem férő levél nem vész el: a jelző nem áll be, a következő kör újra próbálja
      // (az emlékeztető csak a lejárat előtt, a lejárati levél 3 napig)
      if (!u.trialReminderSent && end > now && end - now <= 24 * 3600e3 && (u.trialDays || 0) >= 2) {
        const r = await mailer.sendTrialReminder(u.email, u.trialEndsAt, trialTipStats(u), overallTipStats());
        if (!(r && r.quota)) usersDb.update(u.id, { trialReminderSent: true });
        await sleep(700);
      } else if (!u.trialExpiredSent && end <= now) {
        if (now - end >= 3 * 86400e3) { usersDb.update(u.id, { trialExpiredSent: true }); continue; }   // régen lejártaknak már nem írunk
        const st = trialTipStats(u);
        const r = await mailer.sendTrialExpired(u.email, st, overallTipStats());
        if (r && r.quota) continue;
        usersDb.update(u.id, { trialExpiredSent: true });
        console.log(`VIP próbaidő lejárt: ${u.email} (${st.settled} lezárt tipp, ${st.profit >= 0 ? "+" : ""}${st.profit} egység)`);
        await sleep(700);
      }
    }
    // Kampány-ajánlatok – csak a szabad helyekre és a mai tömeges e-mail keretig
    // A mai még hátralévő tippküldésekre helyet hagyunk: minden (lehetséges) címzettnek minden küldés
    const cs = trialRoutes.capacityState();
    const sendsLeft = Math.max(0, mailQuota.sendsPerDay() - mailQuota.tipSendsToday());
    const tipNeed = (cs.payers + cs.active + cs.outstanding) * sendsLeft;
    let slots = inOfferHours() ? Math.min(cs.free, Math.floor((mailQuota.bulkLeft() - tipNeed) / (1 + sendsLeft))) : 0;
    let sent = 0;
    for (const u of cs.queue) {
      if (slots <= 0) break;
      const token = auth.makePurposeToken("trial", u.id, trialRoutes.OFFER_VALID_DAYS * 86400e3);
      const url = `${BASE_URL}/api/trial/activate?token=${encodeURIComponent(token)}`;
      const r = await mailer.sendTrialOffer(u.email, url, u.trialOffer.days, trialRoutes.OFFER_VALID_DAYS);
      if (r && r.ok === false) { console.error(`Próbaidő-ajánlat küldése megállt (${r.error}) – a következő körben folytatjuk`); break; }
      usersDb.update(u.id, { trialOffer: { ...u.trialOffer, emailedAt: new Date().toISOString() } });
      slots--; sent++;
      await sleep(700);
    }
    if (sent || (cs.queue.length && !_trialQueueLogged)) {
      console.log(`Próbaidő-kampány: ${sent} ajánlat elküldve · kapacitás ${cs.cap} (fut ${cs.active}, élő ajánlat ${cs.outstanding}) · várólista: ${cs.queue.length - sent} · ma ${mailQuota.used()}/${mailQuota.LIMIT} levél`);
      _trialQueueLogged = true;
    }
  } catch (e) { console.error("Próbaidő e-mail hiba:", e.message); }
  finally { _trialMailRunning = false; }
}
setInterval(processTrialMail, 10 * 60 * 1000);
setTimeout(processTrialMail, 60 * 1000);

// ── Napnyitó: 00:03 automatikus eredmény-ellenőrzés, 00:05 napi statisztika Telegramra
//    (magyar idő). Tipptartalom NEM megy ki automatikusan – az csak jóváhagyás után, kézzel. ──
let _lastCheckDay = "", _lastStatsDay = "", _lastWeeklyDay = "", _lastBackupDay = "";
setInterval(async () => {
  const { hour, minute } = getHungarianTime();
  const dayKey = todayHU();                       // naponta egyszer, dupla lefutás ellen
  if (hour === 0 && minute === 1 && _lastCheckDay !== dayKey) {
    checkExpiredSubscriptions();
  }
  // Heti összefoglaló: minden hétfőn 08:00-kor (az előző hétfő–vasárnap meccsei, lásd weeklyStats)
  if (hour === 8 && minute === 0 && new Date().getDay() === 1 && _lastWeeklyDay !== dayKey) {
    _lastWeeklyDay = dayKey;
    const stats = weeklyStats();
    if (stats.total.settled) {
      const adminUsers = usersDb.all().filter(u => u.isAdmin && u.emailVerified !== false);
      console.log(`Heti összefoglaló e-mail (${stats.from} – ${stats.to}, ${stats.total.settled} tipp): ${adminUsers.length} admin felhasználónak`);
      for (const u of adminUsers) {
        mailer.sendWeeklySummary(u.email, stats).catch(e => console.error(`Heti email hiba (${u.email}):`, e.message));
      }
    }
  }
  // 03:30 – napi mentés a Supabase Storage-ba (lib/backup.js); hibánál admin Telegram-értesítés
  if (hour === 3 && minute === 30 && _lastBackupDay !== dayKey && backup.configured()) {
    _lastBackupDay = dayKey;
    backup.runBackup()
      .then(r => console.log(`Supabase mentés kész: ${r.name} (${r.files} fájl, ${(r.bytes / 1024).toFixed(0)} KB${r.pruned ? `, ${r.pruned} régi törölve` : ""})`))
      .catch(e => {
        console.error("Supabase mentés hiba:", e.message);
        require("./lib/notify").notifyAdmin(`⚠️ <b>A napi Supabase mentés nem sikerült</b>\n${require("./lib/notify").esc(e.message)}`);
      });
  }
  if (hour === 4 && minute === 30 && _lastCheckDay !== dayKey) {
    _lastCheckDay = dayKey;
    console.log("Reggeli automatikus eredmény-ellenőrzés (04:30)...");
    await checkResults();
  }
  // 05:00 – Előző napi eredmény összegző Telegramra (00:05-ös általános stats helyett)
  if (hour === 5 && minute === 0 && _lastStatsDay !== dayKey) {
    _lastStatsDay = dayKey;
    try {
      const SETTLED = ["won", "lost", "push", "half_won", "half_lost"];
      // Tegnapi dátum (Budapest)
      const yest = new Date();
      yest.setDate(yest.getDate() - 1);
      const yestStr = yest.toLocaleDateString("hu-HU", { timeZone: "Europe/Budapest",
        year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\./g,"").trim()
        .replace(/(\d{4})\s*(\d{2})\s*(\d{2})/, "$1-$2-$3");
      // Tegnapi meccsek: a meccs napja (kombinál az utolsó lábé) – ugyanaz a szabály, mint a statisztikában.
      // (Korábban a kezdési időhöz fixen 2026-ot írt, ami januártól minden tippet kihagyott volna.)
      const parseCommenceDate = t => statTipDayS(t);
      const yestAll = history.filter(t =>
        SETTLED.includes(t.result) && isApproved(t) && parseCommenceDate(t) === yestStr
      );
      // A buli szelvények külön üzenetben mennek (VIP-tartalom, a fő számokba nem számítanak bele)
      const yestBuli = yestAll.filter(t => tiers.isBuli(t));
      const yestSettled = yestAll.filter(t => !tiers.isBuli(t));
      if (yestBuli.length) await sendTelegram(buliResultMsg(yestBuli, yestStr));
      if (!yestSettled.length) {
        await sendTelegram(`📊 <b>Előző nap (${yestStr})</b>\nNincs lezárt tipp.`);
      } else {
        function dayStats(tips) {
          const settled  = tips.length;
          const won      = tips.filter(t => t.result === "won").length;
          const halfWon  = tips.filter(t => t.result === "half_won").length;
          const lost     = tips.filter(t => t.result === "lost").length;
          const halfLost = tips.filter(t => t.result === "half_lost").length;
          const push     = tips.filter(t => t.result === "push").length;
          const decN     = won + lost + halfWon + halfLost;   // push nélkül
          const wr       = decN ? (((won + halfWon * 0.5) / decN) * 100).toFixed(2) : "–";
          // Téttel súlyozva (Value 1, Extra 0,5, napi kombi 0,5, nagy kombi 0,25 egység),
          // ugyanúgy, mint a statisztika oldalon: ROI = profit / összes tét.
          const profit   = Math.round(tips.reduce((s, t) => s + statUnitProfit(t) * tiers.stakeOf(t), 0) * 100) / 100;
          const staked   = Math.round(stakedSum(tips) * 100) / 100;
          const roi = staked ? ((profit / staked) * 100).toFixed(2) : "–";
          return { settled, won: won + halfWon, lost: lost + halfLost, push, decN, profit, staked, wr, roi };
        }
        const all  = dayStats(yestSettled);
        const vip  = dayStats(yestSettled.filter(t => t.type !== "free" && !t.free));
        const free = dayStats(yestSettled.filter(t => t.type === "free" || t.free));
        const sign = v => (v >= 0 ? "+" : "") + v.toFixed(2);
        const fmtU = v => String(+v.toFixed(2)).replace(".", ",");
        const dateHU = yest.toLocaleDateString("hu-HU", { timeZone: "Europe/Budapest",
          year: "numeric", month: "2-digit", day: "2-digit" });
        const pushLine = all.push ? `- Visszajár: ${all.push} db\n` : "";
        const msg = `🔥 <b>Statisztika – Előző nap (${dateHU})</b>\n\n`+
          `📊 <b>Összesített</b>\n`+
          `- Kiértékelt: ${all.settled} db\n`+
          `- Nyertes: ${all.won} db\n`+
          pushLine+
          `- Találati: ${all.wr}%${all.push ? ` (push nélkül: ${all.won}/${all.decN})` : ""}\n`+
          `- Tét: ${fmtU(all.staked)} egység\n`+
          `- Profit: ${sign(all.profit)} egység\n`+
          `- ROI: ${all.roi === "–" ? "–" : sign(parseFloat(all.roi)) + "%"}\n\n`+
          (vip.settled  ? `📝 <b>VIP:</b> ${vip.settled} lezárt, ${vip.won} nyert${vip.push ? `, ${vip.push} visszajár` : ""}, Profit: ${sign(vip.profit)}\n` : "")+
          (free.settled ? `🆓 <b>Free:</b> ${free.settled} lezárt, ${free.won} nyert${free.push ? `, ${free.push} visszajár` : ""}, Profit: ${sign(free.profit)}\n` : "")+
          `\n🌐 www.90perc.hu`;
        await sendTelegram(msg);
      }
    } catch(e) {
      console.error("Reggeli összegző hiba:", e.message);
    }
  }
}, 60000);

// ── Mentés (Supabase Storage) – admin ─────────────────────
app.get("/api/admin/backup", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  let list = [], listError = null;
  try { list = await backup.listBackups(); } catch (e) { listError = e.message; }
  res.json({ ...backup.status(), list, listError });
});
app.post("/api/admin/backup", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const r = await backup.runBackup();
    console.log(`Supabase mentés (kézi) kész: ${r.name} (${r.files} fájl, ${(r.bytes / 1024).toFixed(0)} KB)`);
    res.json(r);
  } catch (e) {
    console.error("Supabase mentés (kézi) hiba:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── API végpontok ─────────────────────────────────────────
// ÉLŐ TIPPEK – ez a termék: belépés (és fizetős módban aktív előfizetés) kell hozzá.
app.get("/api/tips", (req, res) => {
  const admin = isAdminReq(req);
  const freshUserTips = req.user ? (usersDb.findById(req.user.id) || req.user) : req.user;
  if (!admin && !auth.hasAccess(freshUserTips)) {
    return res.status(req.user ? 402 : 401).json({
      error: req.user ? "Aktív előfizetés szükséges." : "Belépés szükséges a tippek megtekintéséhez.",
      needLogin: !req.user, needSubscription: !!req.user,
      aiTips: [], comboTips: [],
      // A free tippek minden látogató számára láthatók.
      freeTips: freeTips.filter(isApproved).map(publicTip),
      freeCombos: comboTips.filter(c => c.free && isApproved(c)).map(publicTip),
      // A zárolt VIP blokkhoz csak a DARABSZÁM (a tippek tartalma nem szivárog ki)
      vipCounts: {
        singles: aiTips.filter(t => isApproved(t) && (!t.result || t.result === "pending")).length,
        combos:  comboTips.filter(c => !c.free && isApproved(c) && (!c.result || c.result === "pending")).length,
      },
    });
  }
  res.json({
    aiTips:    admin ? aiTips    : aiTips.filter(isApproved).map(publicTip),
    comboTips: admin ? comboTips : comboTips.filter(isApproved).map(publicTip),
    freeTips:  admin ? freeTips  : freeTips.filter(isApproved).map(publicTip),
    admin
  });
});

// ELŐZMÉNY – a LEZÁRT tippek publikusak (ez a track record, a bizalom alapja).
// A még függő (élő) tippeket csak a jogosultak látják, különben kiszivárogna a termék.
app.get("/api/history", (req, res) => {
  if (isAdminReq(req)) return res.json(history);
  const approved = history.filter(isApproved);
  const freshUserHist = req.user ? (usersDb.findById(req.user.id) || req.user) : req.user;
  if (auth.hasAccess(freshUserHist)) return res.json(approved.map(publicTip));
  // Track record: minden publikált (jóváhagyott) lezárt tipp látható, bejelentkezés nélkül is
  const settledOnly = approved.filter(t => t.result && t.result !== "pending");
  res.json(settledOnly.map(publicTip));
});

app.get("/api/status", (req, res) => {
  const { hour, minute, day } = getHungarianTime();
  const isWeekend  = day === 0 || day === 5 || day === 6;
  const fetchHours = isWeekend ? [10, 15, 19] : [15];
  let minsUntilNext = null;
  for (const h of fetchHours) {
    const diff = (h - hour) * 60 - minute;
    if (diff > 0) { minsUntilNext = diff; break; }
  }
  if (!minsUntilNext) {
    const tomorrowDay = (day + 1) % 7;
    const isWE        = tomorrowDay === 0 || tomorrowDay === 5 || tomorrowDay === 6;
    minsUntilNext     = (24 - hour) * 60 - minute + (isWE ? 10 : 15) * 60;
  }
  res.json({ aiTipsCount: aiTips.length, lastUpdate: history[0]?.addedAt || null, nextFetchMs: minsUntilNext * 60 * 1000, isWeekend, fetchHours });
});



app.get("/api/admin/stats", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const SETTLED = ["won","lost","push","half_won","half_lost"];
  const allSettled = uniqById([...history, ...comboTips]).filter(t => isApproved(t) && SETTLED.includes(t.result) && !tiers.isBuli(t));
  const won       = allSettled.filter(t => t.result === "won").length;
  const lost      = allSettled.filter(t => t.result === "lost").length;
  const halfWon   = allSettled.filter(t => t.result === "half_won").length;
  const halfLost  = allSettled.filter(t => t.result === "half_lost").length;
  const push      = allSettled.filter(t => t.result === "push").length;
  const decN      = won + lost + halfWon + halfLost;
  const winRate   = decN ? (((won + halfWon * 0.5) / decN) * 100).toFixed(1) : null;
  const profit    = allSettled.reduce((sum, t) => {
    if (t.type === "combo") {
      const p = parseFloat(t.comboPayout);
      return sum + (isNaN(p) ? (t.result === "won" ? (parseFloat(t.odds)||1)-1 : -1) : p - 1) * tiers.stakeOf(t);
    }
    return sum + statProfit(t);
  }, 0);
  const roi = allSettled.length ? ((profit / stakedSum(allSettled)) * 100).toFixed(1) : null;

  // Havi bontás
  const byMonth = {};

  function tipMonth(t) {
    // Próbálja ISO formátumból: "2026-08-30T..." → "2026-08"
    const raw = t.createdAt || t.addedAt || "";
    if (!raw) return null;
    // ISO: "2026-08-..." → slice(0,7) = "2026-08" ✓
    const isoMatch = String(raw).match(/^(\d{4}-\d{2})/);
    if (isoMatch) return isoMatch[1];
    // Magyar: "30.08.2026" → "2026-08"
    const huMatch = String(raw).match(/^(\d{2})\.(\d{2})\.(\d{4})/);
    if (huMatch) return `${huMatch[3]}-${huMatch[2]}`;
    return null;
  }

  allSettled.forEach(t => {
    const d = tipMonth(t);
    if (!d) return;
    if (!byMonth[d]) byMonth[d] = { settled: 0, won: 0, lost: 0, profit: 0, staked: 0 };
    byMonth[d].settled++;
    byMonth[d].staked += tiers.stakeOf(t);
    const isCombo = t.type === "combo";
    const cp = isCombo ? parseFloat(t.comboPayout) : NaN;
    const o = parseFloat(t.odds) || 1;
    const k = tiers.stakeOf(t);
    if (t.result === "won")       { byMonth[d].won++;  byMonth[d].profit += (isCombo && !isNaN(cp) ? cp - 1 : o - 1) * k; }
    if (t.result === "half_won")  { byMonth[d].won++;  byMonth[d].profit += (o - 1) / 2 * k; }
    if (t.result === "lost")      { byMonth[d].lost++; byMonth[d].profit -= k; }
    if (t.result === "half_lost") { byMonth[d].lost++; byMonth[d].profit -= 0.5 * k; }
    // push: settled-be beleszámít, de profit 0 (tét visszajár) → külön ág nem kell
  });
  const monthly = Object.entries(byMonth).sort().map(([month, s]) => ({
    month, settled: s.settled, won: s.won, lost: s.lost,
    profit: parseFloat(s.profit.toFixed(2)),
    roi: s.staked ? parseFloat(((s.profit/s.staked)*100).toFixed(1)) : 0,
    winRate: (s.won+s.lost) ? parseFloat(((s.won/(s.won+s.lost))*100).toFixed(1)) : null
  }));

  res.json({ settled: allSettled.length, won, lost, push, halfWon, halfLost,
             winRate, profit: parseFloat(profit.toFixed(2)), roi, monthly,
             byTier: tiers.byTier(history.filter(isStatTip), statUnitProfit), buli: buliSummary() });
});

// A statisztikába számító tippek – UGYANEZ a szabály fut a statisztika oldalon is (statTip),
// így a havi számok összege mindig kiadja az all time számot:
// publikált (jóváhagyott), lezárt single foci, free és kombi tippek.
// A 🎉 buli szelvények NEM számítanak bele (saját összesítőjük van: isBuliStatTip / buliSummary).
const isStatTip = t =>
  t.type !== "value" && isApproved(t) && SETTLED.includes(t.result) && !tiers.isBuli(t) &&
  (t.type === "combo" || t.type === "free" || /soccer|foci|⚽/i.test((t.sport || "") + " " + (t.sportLabel || "")));
// Tippenkénti profit – pontosan úgy, mint a statisztika oldalon (tipProfit a statisztika.html-ben),
// tippenként 2 tizedesre kerekítve, hogy a két kijelzés fillérre egyezzen.
// 1 egység tétre számolt profit
function statUnitProfit(t) {
  if (t.type === "combo") {
    if (!["won", "lost", "push"].includes(t.result)) return 0;
    const payout = (typeof t.comboPayout === "number" && t.comboPayout > 0)
      ? t.comboPayout
      : (t.result === "won" ? (parseFloat(t.odds) || 0) : t.result === "push" ? 1 : 0);
    return +(payout - 1).toFixed(2);
  }
  const o = parseFloat(t.odds) || 1;
  if (t.result === "won")       return +(o - 1).toFixed(2);
  if (t.result === "lost")      return -1;
  if (t.result === "half_won")  return +((o - 1) / 2).toFixed(2);
  if (t.result === "half_lost") return -0.5;
  return 0;
}
// A tipp tényleges profitja egységben (a tétjével szorozva)
function statProfit(t) {
  return +(statUnitProfit(t) * tiers.stakeOf(t)).toFixed(2);
}

// ── Statisztika a statisztika oldal szabályaival (stats-common.js) ──
// A tipp napja a MECCS dátuma (kombinál az utolsó lábé); a "commence" év nélküli (HH. NN. óó:pp),
// az évet a felvétel dátumából vesszük (évfordulón átnyúló meccsnél korrigálva).
function statAddedDayS(t) {
  const s = String(t.addedAt || ""), p = n => String(n).padStart(2, "0");
  const hu = s.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
  if (hu) return `${hu[1]}-${p(hu[2])}-${p(hu[3])}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const d = new Date(s);
  return s && !isNaN(d) ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : null;
}
function statCommenceDayS(commence, addedDay) {
  const cm = String(commence || "").match(/^(\d{1,2})\.\s*(\d{1,2})/);
  if (!cm) return null;
  const mo = +cm[1], dy = +cm[2];
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return null;
  let year = addedDay ? +addedDay.slice(0, 4) : new Date().getFullYear();
  const addedMo = addedDay ? +addedDay.slice(5, 7) : mo;
  if (mo < addedMo - 6) year++; else if (mo > addedMo + 6) year--;
  return `${year}-${String(mo).padStart(2, "0")}-${String(dy).padStart(2, "0")}`;
}
function statTipDayS(t) {
  const added = statAddedDayS(t);
  let day = null;
  if (t.type === "combo" && Array.isArray(t.legs)) t.legs.forEach(l => { const d = statCommenceDayS(l.commence, added); if (d && (!day || d > day)) day = d; });
  return day || statCommenceDayS(t.commence, added) || added;
}
const isBuliStatTip = t => tiers.isBuli(t) && isApproved(t) && SETTLED.includes(t.result);
/** A buli szelvények külön összesítője (0,1 egységes téttel számolva). */
function buliSummary(H = history) {
  const B = H.filter(isBuliStatTip);
  const open = H.filter(t => tiers.isBuli(t) && isApproved(t) && (!t.result || t.result === "pending")).length;
  return { ...tiers.summarize(B, statUnitProfit), open, note: tiers.BULI_NOTE };
}
/** Előző napi buli szelvények eredménye: szelvényenként egy sor, alul a nap és az összesítő (0,1 egységgel). */
function buliResultMsg(list, dayStr) {
  const icon = r => r === "won" ? "✅" : r === "push" ? "↩️" : "❌";
  const fmt = v => (v >= 0 ? "+" : "") + v.toFixed(2).replace(".", ",");
  const lines = list.map(c => {
    const early = c.result === "won" && (c.legs || []).some(l => l.earlyPayout && l.result === "won") ? " ⚡" : "";
    const n = (c.legs || []).length;
    return `${icon(c.result)} ${n === 1 ? "single" : `${n} lábas`} @${String(c.odds).replace(".", ",")}${early} → ${fmt(statProfit(c))} egység`;
  });
  const day = tiers.summarize(list, statUnitProfit), all = buliSummary();
  return `🎉 <b>Buli szelvények – ${dayStr}</b>\n<i>Csak az izgalom kedvéért, nem számít bele a statisztikába.</i>\n\n` +
    lines.join("\n") +
    `\n\nNap: ${day.won}/${day.settled} nyert, ${fmt(day.profit)} egység` +
    `\nÖsszesen eddig: ${all.settled} szelvény, ${all.won} nyert, ${fmt(all.profit)} egység (0,1 egységes téttel)`;
}
const isFreeStatTip = t => t.type === "free" || (t.type === "combo" && !!t.free);
// Összesítés pontosan úgy, mint a /api/public-stats és a statisztika oldal
function summarizeTips(H) {
  return tiers.summarize(H, statUnitProfit);
}
// Heti összefoglaló: az előző 7 nap (pl. hétfőn: előző hétfő–vasárnap) MECCSEI, csak publikált,
// lezárt tippek (isStatTip) – összesen, VIP és Free bontásban. A még nyitott tippek száma külön.
function weeklyStats(now = new Date()) {
  const huDay = d => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  const from = huDay(new Date(now.getTime() - 7 * 86400000)), to = huDay(new Date(now.getTime() - 86400000));
  const inWeek = t => { const d = statTipDayS(t); return d && d >= from && d <= to; };
  const H = history.filter(t => isStatTip(t) && inWeek(t));
  const open = history.filter(t => isApproved(t) && t.type !== "value" && !tiers.isBuli(t) && (!t.result || t.result === "pending") && inWeek(t)).length;
  return { from, to, total: summarizeTips(H), vip: summarizeTips(H.filter(t => !isFreeStatTip(t))),
           free: summarizeTips(H.filter(isFreeStatTip)), byTier: tiers.byTier(H, statUnitProfit), open,
           buli: buliSummary(history.filter(inWeek)) };
}
app.get("/api/admin/weekly-summary", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json(weeklyStats());
});

app.get("/api/public-stats", (req, res) => {
  const H = history.filter(isStatTip);
  const won      = H.filter(t => t.result === "won").length;
  const lost     = H.filter(t => t.result === "lost").length;
  const halfWon  = H.filter(t => t.result === "half_won").length;
  const halfLost = H.filter(t => t.result === "half_lost").length;
  const push     = H.filter(t => t.result === "push").length;
  const settled  = H.length;
  const decN     = won + lost + halfWon + halfLost;
  const winRate  = decN ? (((won + halfWon * 0.5) / decN) * 100).toFixed(1) : null;
  const profit   = H.reduce((sum, t) => sum + statProfit(t), 0);
  const staked   = stakedSum(H);
  const roi = staked ? ((profit / staked) * 100).toFixed(1) : null;
  res.json({ settled, won, lost, push, halfWon, halfLost, winRate, profit: parseFloat(profit.toFixed(2)), roi,
             byTier: tiers.byTier(H, statUnitProfit), buli: buliSummary() });
});

app.post("/api/refresh", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const { fromTs, toTs } = req.body || {};
  try {
    const run = await fetchAndProcess(fromTs || null, toTs || null);
    res.json({ ok: true, aiTips: aiTips.length, run });
  } catch(e) {
    console.error("[refresh] Hiba:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Kézi tippszerkesztés (admin) ────────────────────────────
// Szöveges mező tisztítása: string, levágva, hosszkorláttal
const cleanStr = (v, max = 200) => String(v == null ? "" : v).trim().slice(0, max);
const cleanOdds = v => { const n = parseFloat(String(v == null ? "" : v).replace(",", ".")); return n > 1 && n < 1000 ? parseFloat(n.toFixed(2)) : null; };
// Kombi lábak tisztítása. A régi lábak közül az azonos meccsű láb eredményét és liga-kulcsát
// megtartjuk; kicserélt (más meccsű) lábnál ezek törlődnek, hogy az elszámolás újra keressen.
const comboLib = require("./lib/combos");
// A comboTips a history-ban is benne lévő kombik másolata: eredmény után egy ideig mindkettőben ott van,
// ezért id szerint egyszer számoljuk (különben a lezárt kombi kétszer kerülne az admin statisztikába).
function uniqById(list) { const seen = new Set(); return list.filter(t => !seen.has(t.id) && seen.add(t.id)); }
function comboDuplicates(legs, exceptId = null) {
  const open = history.filter(t => t.type === "combo" && t.id !== exceptId && (!t.result || t.result === "pending"));
  return comboLib.findDuplicates(legs, open, c => tiers.tierLabel(c).split(" · ")[0]);
}
function cleanLegs(legs, oldLegs = []) {
  if (!Array.isArray(legs)) return null;
  const out = [];
  for (const l of legs.slice(0, 12)) {
    const match = cleanStr(l && l.match), pick = cleanStr(l && l.pick), odds = cleanOdds(l && l.odds);
    if (!match || !pick || !odds) return null;
    const old = oldLegs.find(o => o && o.match === match);
    out.push({
      match, pick, odds,
      market:     cleanStr(l.market, 80) || "1X2",
      sportLabel: cleanStr(l.sportLabel, 60) || "⚽",
      commence:   cleanStr(l.commence, 40) || null,
      result:     old ? (old.result ?? null) : null,
      manual:     old ? !!old.manual : false,
      sportKey:   old ? (old.sportKey || null) : null,
      eventId:    old ? (old.eventId || null) : null,
      commenceTime: old ? (old.commenceTime || null) : null,
    });
    // Változatlan kimenetnél a piaci/CLV-adatok megmaradnak
    const last = out[out.length - 1];
    if (old && old.pick === last.pick && (old.market || "1X2") === last.market)
      for (const k of ["marketProb", "openOdds", "closing", "clv", "closingEv"]) if (old[k] != null) last[k] = old[k];
  }
  return out.length ? out : null;
}
const comboOdds = legs => parseFloat(legs.reduce((p, l) => p * l.odds, 1).toFixed(2));
// Kombi eredménye a lábakból: bármely vesztes láb → lost; minden láb ismert → a tényleges
// szorzó dönt (fél nyert/vesztett, visszajáró láb is); különben még nyitott (pending)
function comboOutcome(legs) {
  if (legs.some(l => l.result === "lost")) return { result: "lost", comboPayout: 0 };
  if (!legs.every(l => l.result && l.result !== "pending")) return { result: "pending", comboPayout: null };
  const payout = legs.reduce((p, l) => {
    const o = parseFloat(l.odds) || 0;
    return p * ({ won: o, half_won: (1 + o) / 2, push: 1, half_lost: 0.5 }[l.result] ?? 0);
  }, 1);
  return { result: payout > 1.0001 ? "won" : payout < 0.9999 ? "lost" : "push", comboPayout: parseFloat(payout.toFixed(2)) };
}
function refreshTipLists() {
  const open = t => !t.result || t.result === "pending";
  aiTips    = history.filter(t => t.type === "ai"    && open(t));
  comboTips = history.filter(t => t.type === "combo" && open(t));
  freeTips  = history.filter(t => t.type === "free"  && open(t));
}

// ── CLV (closing line value) ──────────────────────────────
// Kezdés előtt ~2–14 perccel lekérjük a meccs záró oddsait (event-odds, csak a tipp piacára),
// és eltároljuk: closing { odds, fairProb, at }. Mutatók:
// - clv: a záró árrés nélküli esély / a generáláskori piaci esély − 1 (%). Pozitív = a piac a
//   tipp irányába mozdult, vagyis jobb árat fogtunk, mint a zárás. Hosszú távon ez a legjobb
//   előrejelzője a profitnak (kevés mintán is), mert nem függ a szerencsétől.
// - closingEv: a (becsült vagy beírt) TippmixPro-odds × záró esély − 1 (%).
// Kézi tippeknél (nincs nyitó piaci adat) a záró esélyt lehetőleg a Pinnacle-ből vesszük, és a
// CLV = záró esély × a beírt odds − 1: megverte-e a rögzített odds a piac végső árát.
// A DNB záró esélye az 1X2-ből jön (győzelem / (győzelem + vereség)).
const CLV_MIN_BEFORE = 2, CLV_MAX_BEFORE = 14;   // perc a kezdés előtt (5 perces ütemezéssel minden tipp sorra kerül)
function oddsApiMarketFor(market, pick) {
  if (clvManual.isBuilderTip(market, pick)) return null;
  const sp = specialPick(market, pick);
  if (sp) return sp.kind === "team" ? "team_totals" : sp.kind === "h1" ? "totals_h1" : null;
  if (isStatMarket(market, pick)) return null;
  const c = canonPick(market, pick);
  return c.kind === "btts" || c.kind === "dc" || c.kind === "stat" ? null : c.kind === "over" || c.kind === "under" ? "totals" : c.kind === "hcp" ? "spreads" : "h2h";
}
function clvFields(s, closing) {
  if (!closing || closing.odds == null) return { clv: null, closingEv: null };
  const pct = x => Math.round(x * 1000) / 10;
  const odds = parseFloat(s.odds);
  const manual = clvManual.isManualClv(s);
  const clv = s.marketProb && closing.fairProb ? pct(closing.fairProb / s.marketProb - 1)
            : s.openOdds ? pct(s.openOdds / closing.odds - 1)
            : manual ? clvManual.manualClvPct(closing.fairProb, odds) : null;
  const taken = s.oddsManual || manual ? odds : odds * TMP_FACTOR;
  const closingEv = closing.fairProb && taken > 1 ? pct(closing.fairProb * taken - 1) : null;
  return { clv, closingEv };
}
// DNB-tipp záró adata az 1X2 fair esélyekből
function dnbClosing(entry, pick) {
  const dd = dcDnbPick("DNB", pick);
  const [home, away] = String(entry.match || "").split(/\s+vs\.?\s+/i);
  const t = dd && normTeam(dd.team);
  const side = t && nameSim(t, normTeam(home)) ? "home" : t && nameSim(t, normTeam(away)) ? "away" : null;
  if (!side) return { error: `"${pick}" nem játszik ezen a meccsen` };
  const one = (entry.odds || []).filter(x => x.market === "1X2" && !/^draw$/i.test(x.name));
  const own = one.find(x => nameSim(normTeam(x.name), normTeam(side === "home" ? home : away)));
  const other = one.find(x => x !== own);
  const fairProb = dnbFair(own, other);
  return fairProb ? { odds: Math.round(100 / fairProb) / 100, fairProb } : { error: "nincs 1X2 záró odds a DNB-hez" };
}
const dnbFair = (a, b) => a && b ? clvManual.dnbFair(a.fairProb, b.fairProb) : null;
// A tipp záró adata egy event-odds válaszból. Kézi tippnél a Pinnacle az elsődleges forrás.
function closingFromEvent(ev, s) {
  const match = `${huTeam(ev.home_team)} vs ${huTeam(ev.away_team)}`;
  const isDnb = canonPick(s.market, s.pick).kind === "dnb";
  const pin = (ev.bookmakers || []).filter(b => b.key === "pinnacle");
  const sources = clvManual.isManualClv(s) && pin.length ? [["pinnacle", pin], ["piac", ev.bookmakers]] : [["piac", ev.bookmakers]];
  let err = "nincs záró odds";
  for (const [source, bms] of sources) {
    const entry = { match, odds: buildOddsEntries(bms) };
    const r = isDnb ? dnbClosing(entry, s.pick) : checkPickAgainstOdds(entry, s.market, s.pick);
    if (!r.error && r.odds) return { odds: r.odds, fairProb: r.fairProb ?? null, source };
    err = r.error || err;
  }
  return { error: err };
}

// ── Kézi tippek párosítása az Odds API-meccsel ────────────
// A kézzel felvitt tippeknek nincs eventId-ja, ezért a záróodds-mérés kihagyta őket. A /events
// végpont nem fogyaszt kreditet, így ligánként (óránként legfeljebb egyszer) lekérjük a meccseket,
// és név + kezdés alapján párosítunk. Tippenként legfeljebb félóránként próbálkozunk.
const EVENTS_TTL_MS = 60 * 60 * 1000, LOOKUP_RETRY_MS = 30 * 60 * 1000;
const _eventsCache = new Map();
async function soccerEvents(sportKey, now = Date.now()) {
  const c = _eventsCache.get(sportKey);
  if (c && now - c.at < EVENTS_TTL_MS) return c.list;
  let list = [];
  try {
    const r = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${ODDS_API_KEY}&dateFormat=iso`);
    if (r.ok) list = (await r.json()).map(e => ({ match: `${e.home_team} vs ${e.away_team}`, sportKey, eventId: e.id, commenceTime: e.commence_time }));
  } catch (e) { /* hálózati hiba: a következő körben újra */ }
  _eventsCache.set(sportKey, { at: now, list });
  return list;
}
function lookupTargets(now = Date.now()) {
  const want = x => {
    if (!x || x.eventId || x.closing || !/\svs\.?\s/i.test(String(x.match || ""))) return false;
    if (!oddsApiMarketFor(x.market, x.pick)) return false;
    if (x.eventLookupAt && now - new Date(x.eventLookupAt).getTime() < LOOKUP_RETRY_MS) return false;
    const c = parseHuCommence(x.commence);
    return !c || c.getTime() > now;
  };
  const out = [];
  for (const t of history) {
    if (t.result && t.result !== "pending") continue;
    if (t.type === "combo") (t.legs || []).forEach((l, idx) => want(l) && out.push({ id: t.id, idx, s: l }));
    else if (want(t)) out.push({ id: t.id, idx: null, s: t });
  }
  return out;
}
let _lookupRunning = false;
async function resolveManualEvents(now = Date.now()) {
  if (_lookupRunning || !ODDS_API_KEY) return 0;
  _lookupRunning = true;
  try {
    const targets = lookupTargets(now);
    if (!targets.length) return 0;
    const keys = Object.keys(SPORT_MAP).filter(k => SPORT_MAP[k].sport === "soccer");
    const patches = [];
    for (const x of targets) {
      const commence = parseHuCommence(x.s.commence);
      let found = null;
      for (const k of keys) {
        found = clvManual.pickEvent(x.s.match, commence, await soccerEvents(k, now), findMatchEntry, now);
        if (found) break;
      }
      const patch = found
        ? { sportKey: found.sportKey, eventId: found.eventId, commenceTime: found.commenceTime, eventLookupAt: new Date(now).toISOString() }
        : { eventLookupAt: new Date(now).toISOString() };
      patches.push({ ...x, patch });
      console.log(`CLV-párosítás: ${x.s.match} – ${found ? `${found.match} (${found.sportKey})` : "nincs találat"}`);
    }
    history = history.map(t => {
      const mine = patches.filter(p => p.id === t.id);
      if (!mine.length) return t;
      if (t.type !== "combo") return { ...t, ...mine[0].patch };
      return { ...t, legs: (t.legs || []).map((l, i) => { const p = mine.find(m => m.idx === i); return p ? { ...l, ...p.patch } : l; }) };
    });
    refreshTipLists();
    saveHistory();
    return patches.filter(p => p.patch.eventId).length;
  } catch (e) { console.error("CLV-párosítás hiba:", e.message); return 0; }
  finally { _lookupRunning = false; }
}
function clvTargets(now = Date.now()) {
  const due = x => {
    if (!x.eventId || !x.sportKey || !x.commenceTime || x.closing) return false;
    const min = (new Date(x.commenceTime) - now) / 60000;
    return min >= CLV_MIN_BEFORE && min <= CLV_MAX_BEFORE;
  };
  const out = [];
  for (const t of history) {
    if (t.result && t.result !== "pending") continue;
    if (t.type === "combo") (t.legs || []).forEach((l, idx) => due(l) && out.push({ id: t.id, idx, s: l }));
    else if (due(t)) out.push({ id: t.id, idx: null, s: t });
  }
  return out;
}
let _clvRunning = false;
async function captureClosingOdds(now = Date.now()) {
  if (_clvRunning || !ODDS_API_KEY) return 0;
  _clvRunning = true;
  try {
    const targets = clvTargets(now);
    if (!targets.length) return 0;
    const byEvent = new Map();
    for (const x of targets) {
      const k = `${x.s.sportKey}|${x.s.eventId}`;
      if (!byEvent.has(k)) byEvent.set(k, []);
      byEvent.get(k).push(x);
    }
    const at = nowHu();
    const patches = [];
    for (const [k, items] of byEvent) {
      const [sportKey, eventId] = k.split("|");
      const markets = [...new Set(items.map(x => oddsApiMarketFor(x.s.market, x.s.pick)).filter(Boolean))];
      let ev = null, err = null;
      if (markets.length) {
        try {
          const r = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events/${eventId}/odds?apiKey=${ODDS_API_KEY}&regions=eu&markets=${markets.join(",")}&oddsFormat=decimal&dateFormat=iso`);
          if (r.ok) ev = await r.json();
          else err = `HTTP ${r.status}`;
        } catch (e) { err = e.message; }
      } else err = "a piacra nincs odds (BTTS)";
      for (const x of items) {
        const closing = ev ? { ...closingFromEvent(ev, x.s), at } : { error: err, at };
        const f = clvFields(x.s, closing);
        patches.push({ ...x, patch: { closing, ...f } });
        console.log(`CLV: ${x.s.match} – ${x.s.pick}: ${closing.odds ? `nyitó ${x.s.openOdds ?? x.s.odds} → záró ${closing.odds} · CLV ${f.clv ?? "–"}%` : `nincs záró odds (${closing.error})`}`);
      }
    }
    history = history.map(t => {
      const mine = patches.filter(p => p.id === t.id);
      if (!mine.length) return t;
      if (t.type !== "combo") return { ...t, ...mine[0].patch };
      return { ...t, legs: (t.legs || []).map((l, i) => { const p = mine.find(m => m.idx === i); return p ? { ...l, ...p.patch } : l; }) };
    });
    refreshTipLists();
    saveHistory();
    return patches.length;
  } catch (e) { console.error("CLV hiba:", e.message); return 0; }
  finally { _clvRunning = false; }
}
setInterval(async () => { await resolveManualEvents(); await captureClosingOdds(); }, 5 * 60 * 1000);

// Piac szerinti csoport (a CLV-összesítőhöz)
function marketGroup(market, pick) {
  const sp = specialPick(market, pick);
  if (sp) return sp.kind === "team" ? "Csapat gólszám" : sp.kind === "h1" ? "1. félidő gólszám" : "Egyéb";
  if (isStatMarket(market, pick)) return "Egyéb";
  const c = canonPick(market, pick);
  return { over: "Gólszám", under: "Gólszám", hcp: "Hendikep", btts: "BTTS", "1x2": "1X2", dc: "Dupla esély", dnb: "DNB" }[c.kind] || "Egyéb";
}
app.get("/api/admin/clv", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const rows = [];
  let pending = 0, failed = 0, unmatched = 0;
  for (const t of history) {
    const tl = tiers.tierLabel(t).split(" · ")[0];
    const list = t.type === "combo" ? (t.legs || []).map(l => ({ ...l, src: "Kombi láb", tierLabel: tl })) : [{ ...t, src: t.type === "free" ? "Free" : "Single", tierLabel: tl }];
    for (const r of list) {
      const open = !r.result || r.result === "pending";
      if (r.clv != null) rows.push(r);
      else if (r.closing && r.closing.error) failed++;
      else if (r.eventId && !r.closing && open) pending++;
      else if (!r.eventId && open && r.eventLookupAt) unmatched++;
    }
  }
  const agg = list => {
    const n = list.length;
    if (!n) return { n: 0 };
    const avg = a => Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10;
    const ev = list.map(r => r.closingEv).filter(v => v != null);
    return { n, avgClv: avg(list.map(r => r.clv)), positivePct: Math.round(list.filter(r => r.clv > 0).length / n * 100),
             avgClosingEv: ev.length ? avg(ev) : null };
  };
  const by = key => {
    const g = {};
    rows.forEach(r => (g[key(r)] = g[key(r)] || []).push(r));
    return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, agg(v)]).sort((a, b) => b[1].n - a[1].n));
  };
  res.json({ total: agg(rows), byMarket: by(r => marketGroup(r.market, r.pick)), bySource: by(r => r.src),
             byOrigin: by(r => clvManual.isManualClv(r) ? "Kézi (a beírt oddshoz mérve)" : "Generátor"),
             byTier: by(r => r.tierLabel),
             waiting: pending, failed, unmatched });
});

// Admin-próba: milyen piacokat kínál az Odds API egy liga legközelebbi meccsére (~1 kredit / piac)
app.get("/api/admin/odds-markets", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  if (!ODDS_API_KEY) return res.status(400).json({ error: "nincs ODDS_API_KEY" });
  const sport = String(req.query.sport || "soccer_epl").trim();
  if (!SPORT_MAP[sport]) return res.status(400).json({ error: `ismeretlen liga-kulcs: ${sport}` });
  try {
    const er = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/events?apiKey=${ODDS_API_KEY}&dateFormat=iso`);
    if (!er.ok) return res.status(502).json({ error: `Odds API /events: HTTP ${er.status}` });
    const events = (await er.json() || []).filter(e => new Date(e.commence_time) > new Date())
      .sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time));
    if (!events.length) return res.json({ sport, label: SPORT_MAP[sport].label, event: null, markets: [] });
    const ev = events[0];
    const r = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/events/${ev.id}/markets?apiKey=${ODDS_API_KEY}&regions=eu&dateFormat=iso`);
    const quotaLeft = r.headers.get("x-requests-remaining");
    if (!r.ok) { let msg = ""; try { msg = (await r.json())?.message || ""; } catch {} return res.status(502).json({ error: `Odds API /markets: HTTP ${r.status} ${msg}` }); }
    const data = await r.json();
    const bms = (data.bookmakers || []).filter(bm => !EXCLUDED_BM.includes(bm.key));
    const count = {};
    bms.forEach(bm => (bm.markets || []).forEach(m => { count[m.key] = (count[m.key] || 0) + 1; }));
    res.json({
      sport, label: SPORT_MAP[sport].label, event: `${huTeam(ev.home_team)} vs ${huTeam(ev.away_team)}`, commence: huTime(ev.commence_time),
      bookmakers: bms.length, quotaLeft: quotaLeft != null ? Number(quotaLeft) : null,
      markets: Object.entries(count).sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, bookmakers: n })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 🤖 A value-bot (value-scanner) hajnali jelzéslistája e-mailben Tibinek: ebből dolgozik a hajnali szűrő és a Muse.
// Csak a két szolgáltatás közös titkával hívható (BOT_MAIL_SECRET a Render env-ben mindkét helyen);
// a címzett BOT_MAIL_TO (ha nincs: ADMIN_EMAIL). A jelzések fizetős tartalom, ezért nyilvános oldalra nem kerülnek.
app.post("/api/internal/bot-signals-mail", async (req, res) => {
  const secret = process.env.BOT_MAIL_SECRET || "";
  const got = String(req.get("x-bot-secret") || "");
  const ok = secret.length >= 16 && got.length === secret.length &&
    require("crypto").timingSafeEqual(Buffer.from(got), Buffer.from(secret));
  if (!ok) return res.status(401).json({ error: "unauthorized" });
  const to = process.env.BOT_MAIL_TO || process.env.ADMIN_EMAIL;
  if (!to) return res.status(500).json({ error: "Nincs címzett (BOT_MAIL_TO / ADMIN_EMAIL)" });
  const subject = cleanStr(req.body?.subject, 200) || "🤖 Value-bot jelzések";
  const text = String(req.body?.text || "").slice(0, 60000);
  if (!text) return res.status(400).json({ error: "Üres levél" });
  const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  try {
    const r = await mailer.send({ to, subject, text, html: `<pre style="font-family:monospace;font-size:13px;white-space:pre-wrap">${esc(text)}</pre>` });
    if (r && r.ok === false) return res.status(502).json({ error: r.error || "küldési hiba" });
    res.json({ ok: true, simulated: !!r?.simulated });
  } catch (e) {
    console.error("Bot-jelzés e-mail hiba:", e.message);
    res.status(502).json({ error: e.message });
  }
});

// Biankó tipp: az admin mindent maga ad meg (single / free / kombi)
app.post("/api/history", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const b = req.body || {};
  const kind = b.kind === "combo" ? "combo" : b.kind === "free" ? "free" : "ai";
  const note = cleanStr(b.note, 3000);
  const base = { approved: !!b.approved, sent: false, addedAt: nowHu(), result: "pending", custom: true, note };
  let tip;
  if (kind === "combo") {
    const legs = cleanLegs(b.legs);
    // A 🎉 buli szelvény lehet egyetlen nagy oddsú tipp is (pl. 5,5 gól felett), a többi kombi legalább 2 lábas
    const minLegs = b.tier === "buli" ? 1 : 2;
    if (!legs || legs.length < minLegs) return res.status(400).json({ error: minLegs === 1 ? "A buli szelvényhez legalább 1 kitöltött láb kell (meccs, tipp, odds)" : "A kombihoz legalább 2 kitöltött láb kell (meccs, tipp, odds)" });
    const dup = comboDuplicates(legs);
    if (dup.length) return res.status(409).json({ error: `Ismétlődő láb: ${dup.join("; ")}`, duplicates: dup });
    tip = { ...base, id: `combo-man-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: "combo",
            legN: legs.length, legs, odds: comboOdds(legs), comboPayout: null, note: note || (legs.length === 1 ? "single" : `${legs.length} lábas kötés`),
            ...tiers.tierFields(b.tier, true) };
  } else {
    const match = cleanStr(b.match), pick = cleanStr(b.pick), odds = cleanOdds(b.odds);
    if (!/\svs\.?\s/i.test(match) || !pick || !odds) return res.status(400).json({ error: "Hiányzó adat: mindkét csapat, tipp és 1-nél nagyobb odds kell" });
    tip = { ...base, id: `man-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: kind, sport: "soccer",
            sportLabel: cleanStr(b.sportLabel, 60) || "⚽", match, commence: cleanStr(b.commence, 40) || null,
            market: cleanStr(b.market, 80) || "1X2", pick, odds, live: false, oddsManual: true,
            ...(kind === "ai" ? tiers.tierFields(b.tier, false) : {}) };
  }
  history = [tip, ...history];
  saveHistory();
  refreshTipLists();
  console.log(`[kézi tipp] ${tip.type}: ${tip.match || tip.legs.map(l => l.match).join(" + ")} @ ${tip.odds}`);
  res.json({ ok: true, tip });
});

// Egy kombi láb eredményének kézi beállítása (✅/❌/↩️/½), utána a kombi újraszámolása.
// A kézzel beállított lábat az automatikus ellenőrzés nem írja felül.
app.patch("/api/history/:id/legs/:idx", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const cur = history.find(t => t.id === req.params.id);
  const idx = parseInt(req.params.idx, 10);
  if (!cur || cur.type !== "combo" || !(cur.legs || [])[idx]) return res.status(404).json({ error: "Nincs ilyen kombi láb" });
  const { result, earlyPayout } = req.body || {};
  if (!["won", "lost", "push", "half_won", "half_lost", "pending"].includes(result))
    return res.status(400).json({ error: "Érvénytelen eredmény" });
  // earlyPayout: a fogadóiroda korai kifizetése (pl. 2 gólos előny) miatt nyertes, bár a végeredmény nem az
  const legs = cur.legs.map((l, i) => i !== idx ? l : result === "pending"
    ? { ...l, result: null, manual: false, manualNeeded: false, earlyPayout: false }
    : { ...l, result, manual: true, manualNeeded: false, earlyPayout: result === "won" && !!earlyPayout });
  const out = comboOutcome(legs);
  const patch = { legs, ...out, settledAt: out.result === "pending" ? null : (cur.settledAt || nowHu()) };
  const upd = t => t.id === cur.id ? { ...t, ...patch } : t;
  history = history.map(upd); latestTips = latestTips.map(upd);
  refreshTipLists();
  saveHistory();
  console.log(`Kézi láb eredmény: ${cur.id} #${idx + 1} ${legs[idx].match} → ${result}${legs[idx].earlyPayout ? " (korai kifizetés)" : ""} · kombi: ${out.result}${out.comboPayout != null ? ` (x${out.comboPayout})` : ""}`);
  res.json({ ok: true, result: out.result, comboPayout: out.comboPayout });
});

app.patch("/api/history/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const { result, note, comboPayout, odds, legs, pick, market, match, commence, sportLabel, tier } = req.body;

  // Szerkesztés: indoklás, odds, tipp, piac, meccs (csapatok), kezdés, liga, kombi lábak, tippszint
  if ([note, odds, legs, pick, market, match, commence, sportLabel, tier].some(v => v !== undefined)) {
    const cur = history.find(t => t.id === req.params.id);
    if (!cur) return res.status(404).json({ error: "Nincs ilyen tipp" });
    const patch = {};
    if (tier !== undefined && cur.type !== "free") {
      const combo = cur.type === "combo";
      if (!tiers.cleanTier(tier, combo)) return res.status(400).json({ error: "Érvénytelen tippszint" });
      if (tier !== cur.tier) Object.assign(patch, tiers.tierFields(tier, combo));
    }
    if (note   !== undefined) patch.note   = cleanStr(note, 3000);
    if (odds   !== undefined && cleanOdds(odds)) patch.odds = cleanOdds(odds);
    if (pick   !== undefined) patch.pick   = cleanStr(pick);
    if (market !== undefined) patch.market = cleanStr(market, 80);
    if (sportLabel !== undefined) patch.sportLabel = cleanStr(sportLabel, 60) || "⚽";
    if (commence   !== undefined) patch.commence   = cleanStr(commence, 40) || null;
    if (match !== undefined) {
      const m = cleanStr(match);
      if (!/\svs\.?\s/i.test(m)) return res.status(400).json({ error: "A meccs formája: \"Hazai vs Vendég\"" });
      // Más meccs → a régi liga-kulcs és Poisson-adat már nem érvényes
      if (m !== cur.match) { patch.match = m; patch.sportKey = null; patch.poisson = null; patch.eventId = null; patch.commenceTime = null; }
    }
    if (patch.odds !== undefined && cur.type !== "combo" && patch.odds !== parseFloat(cur.odds)) patch.oddsManual = true;
    if ((patch.pick !== undefined && patch.pick !== cur.pick) || (patch.market !== undefined && patch.market !== cur.market) || patch.match) {
      patch.poisson = null; patch.marketProb = null; patch.aiProb = null;   // más kimenet → a régi esélyek nem érvényesek
      patch.openOdds = null; patch.closing = null; patch.clv = null; patch.closingEv = null;
    }
    if (patch.note !== undefined) patch.warnings = noteWarnings(patch.note);
    if (cur.type !== "combo") patch.valuation = tipValuation({ ...cur, ...patch });
    if (legs !== undefined) {
      const clean = cleanLegs(legs, cur.legs || []);
      if (!clean) return res.status(400).json({ error: "Minden lábhoz kell meccs, tipp és 1-nél nagyobb odds" });
      const dup = comboDuplicates(clean, cur.id);
      if (dup.length) return res.status(409).json({ error: `Ismétlődő láb: ${dup.join("; ")}`, duplicates: dup });
      patch.legs = clean;
      patch.legN = clean.length;
      patch.odds = comboOdds(clean);
    }
    const upd = t => t.id === req.params.id ? { ...t, ...patch } : t;
    history = history.map(upd); latestTips = latestTips.map(upd);
    aiTips = aiTips.map(upd); comboTips = comboTips.map(upd); if (typeof freeTips !== "undefined") freeTips = freeTips.map(upd);
    saveHistory();
    console.log(`Szerkesztve: ${req.params.id}${odds ? " odds:"+odds : ""}${note !== undefined ? " note" : ""}`);
    return res.json({ ok: true });
  }

  // Eredmény kézi beállítása
  const validResults = ["won","lost","push","half_won","half_lost","pending"];
  if (!validResults.includes(result)) return res.status(400).json({ error: "Érvénytelen eredmény" });
  const patch = { result, manual: true };
  const cur = history.find(t => t.id === req.params.id);
  // Korai kifizetés (pl. 2 gólos előny): nyertesnek számít teljes oddsszal, jelvénnyel. Kombinál lábanként jelöljük.
  if (cur && cur.type !== "combo") patch.earlyPayout = result === "won" && !!req.body.earlyPayout;
  if (cur && cur.type === "combo") {
    if (result === "won") {
      // Nyertes kombiban minden láb nyert vagy visszajárt → a vesztesnek / nyitottnak jelölt lábak nyertek
      patch.legs = (cur.legs || []).map(l => ({ ...l, result: l.result === "push" ? "push" : "won" }));
      const calc = parseFloat(patch.legs.reduce((p, l) => p * (l.result === "push" ? 1 : (parseFloat(l.odds) || 1)), 1).toFixed(2));
      patch.comboPayout = parseFloat(comboPayout) > 1 ? parseFloat(comboPayout) : calc;
    } else if (result === "lost") patch.comboPayout = 0;
    else if (result === "push") patch.comboPayout = 1;
    else if (result === "pending") patch.comboPayout = null;
    if (result !== "pending") patch.settledAt = cur.settledAt || nowHu();
  }
  const upd = t => t.id === req.params.id ? { ...t, ...patch } : t;
  history    = history.map(upd);
  latestTips = latestTips.map(upd);
  aiTips     = aiTips.map(upd);
  comboTips  = comboTips.map(upd);
  if (typeof freeTips !== "undefined" && freeTips) freeTips = freeTips.map(upd);
  // Ha pending-re állítjuk vissza és nincs benne a comboTips-ben, visszaadjuk
  if (result === "pending") {
    const inCombo = comboTips.some(t => t.id === req.params.id);
    if (!inCombo) {
      const fromHistory = history.find(t => t.id === req.params.id);
      if (fromHistory && fromHistory.type === "combo") comboTips.push(fromHistory);
    }
  }
  saveHistory();
  console.log(`Kézi eredmény javítás: ${req.params.id} → ${result}`);
  res.json({ ok: true });
});

app.delete("/api/history", (req, res) => {
  if (!requireAdmin(req, res)) return;
  history    = [];
  latestTips = [];
  aiTips     = [];
  comboTips  = [];
  freeTips   = [];
  saveHistory();
  console.log("History törölve ✓");
  res.json({ ok: true });
});

// Egyetlen tipp/kombi törlése azonosító alapján
// ── Elvetett tippek ─────────────────────────────────────────
// Ha az admin egy még nyitott tippet töröl (elvet), azt 7 napig megjegyezzük, és a generátor
// PONTOSAN ugyanazt a tippet nem adja újra: singlenél ugyanaz a meccs + ugyanaz a kimenet,
// kombinál ugyanazok a lábak ugyanazokkal a kimenetekkel. Ugyanarra a meccsre más tipp, vagy
// az elvetett single kombi lábként továbbra is jöhet.
const REJECTED_FILE = path.join(DATA_DIR, "rejected.json");
const REJECT_TTL_MS = 7 * 24 * 3600 * 1000;
let rejectedTips = (() => {
  try { return JSON.parse(fs.readFileSync(REJECTED_FILE, "utf8")).filter(r => Date.now() - r.ts < REJECT_TTL_MS); }
  catch (e) { return []; }
})();
function saveRejected() {
  rejectedTips = rejectedTips.filter(r => Date.now() - r.ts < REJECT_TTL_MS);
  try { fs.writeFileSync(REJECTED_FILE, JSON.stringify(rejectedTips), "utf8"); }
  catch (e) { console.error("Elvetett tippek mentési hiba:", e.message); }
}
// Egy kimenet egységes alakja, hogy "Over 2.5" = "Több mint 2,5 gól", "Bayern Munich" = "Bayern München"
function canonPick(market, pick) {
  const txt = x => String(x || "").toLowerCase().replace(/,/g, ".").replace(/\s+/g, " ").trim();
  const mk = txt(market), pk = txt(pick);
  const num = s => { const m = s.match(/[-+]?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };
  if (isStatMarket(market, pick)) return { kind: "stat", raw: `${mk} ${pk}` };
  const dd = dcDnbPick(market, pick);
  if (dd) return dd.kind === "dnb" ? { kind: "dnb", team: normTeam(dd.team) }
    : { kind: "dc", raw: dd.code || dd.picks.map(x => normTeam(x)).sort().join("|") };
  const sp = specialPick(market, pick);
  if (sp && sp.kind !== "unsupported") return { kind: `${sp.kind}_${sp.side.toLowerCase()}`, line: sp.line, team: sp.team ? normTeam(sp.team) : null };
  if (mk.includes("btts") || mk.includes("mindkét") || pk.includes("mindkét") || pk.includes("nem talál"))
    return { kind: "btts", side: /^(nem|no)$/.test(pk) || pk.includes("nem talál") ? "no" : "yes" };
  if (/over|több mint/.test(pk) || (/over|több mint/.test(mk) && !/under|kevesebb/.test(pk)))
    return { kind: "over", line: num(pk) ?? num(mk) };
  if (/under|kevesebb mint/.test(pk) || /under|kevesebb mint/.test(mk))
    return { kind: "under", line: num(pk) ?? num(mk) };
  if (mk.includes("hendikep") || mk.includes("handicap"))
    return { kind: "hcp", team: normTeam(String(pick || "").replace(/\s*[-+]?\d+(\.\d+)?$/, "")), line: num(pk.match(/[-+]?\d+(\.\d+)?$/)?.[0] || "") };
  if (/^(x|draw|döntetlen)$/.test(pk)) return { kind: "1x2", team: "draw" };
  return { kind: "1x2", team: normTeam(pick) };
}
// Tiltott tipptípusok: bármilyen Under (meccs, csapat, félidő) és a BTTS-Nem – nem fogadunk arra,
// hogy nem lesz gól. (Az admin kézzel továbbra is felvehet ilyet.)
function isBannedPick(market, pick) {
  const c = canonPick(market, pick);
  return /under/.test(c.kind) || (c.kind === "btts" && c.side === "no");
}
function samePick(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind === "btts") return a.side === b.side;
  if (a.kind === "over" || a.kind === "under") return a.line === b.line;
  if (/^(team|h1)_/.test(a.kind)) return a.line === b.line && (!a.team || nameSim(a.team, b.team));
  if (a.kind === "stat" || a.kind === "dc") return a.raw === b.raw;
  if (a.kind === "dnb") return nameSim(a.team, b.team);
  if (a.kind === "hcp") return a.line === b.line && nameSim(a.team, b.team);
  return a.team === b.team || (a.team !== "draw" && b.team !== "draw" && nameSim(a.team, b.team));
}
const sameLeg = (a, b) => !!findMatchEntry([{ match: a.match }], b.match) &&
                          samePick(canonPick(a.market, a.pick), canonPick(b.market, b.pick));
function isRejectedSingle(t) {
  return rejectedTips.some(r => r.kind === "single" && sameLeg(r, t));
}
function isRejectedCombo(c) {
  const legs = c.legs || [];
  return rejectedTips.some(r => r.kind === "combo" && r.legs.length === legs.length &&
    legs.every(l => r.legs.some(rl => sameLeg(rl, l))));
}
function rememberRejected(tip) {
  if (!tip || (tip.result && tip.result !== "pending")) return;   // lezárt tipp törlése nem elvetés
  const leg = l => ({ match: l.match, market: l.market, pick: l.pick });
  rejectedTips.push(tip.type === "combo"
    ? { kind: "combo", legs: (tip.legs || []).map(leg), ts: Date.now() }
    : { kind: "single", ...leg(tip), ts: Date.now() });
  saveRejected();
}

app.delete("/api/history/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = req.params.id;
  rememberRejected(history.find(t => t.id === id));
  const before = history.length;
  history   = history.filter(t => t.id !== id);
  aiTips    = aiTips.filter(t => t.id !== id);
  comboTips = comboTips.filter(t => t.id !== id);
  freeTips  = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));
  const removed = before - history.length;
  if (removed) saveHistory();
  console.log(`Tipp törölve (${id}): ${removed} db`);
  res.json({ ok: true, removed });
});


// VIP tipp → Free tipp konverzió. A tipp NEM lesz automatikusan publikus:
// jóváhagyásra vár, amíg az admin külön jóvá nem hagyja.
app.post("/api/history/:id/make-free", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = req.params.id;
  const tip = history.find(t => t.id === id);
  if (!tip) return res.status(404).json({ ok: false, error: "Tipp nem található" });
  if (tip.type === "free")  return res.status(400).json({ ok: false, error: "Már free tipp" });
  // Kombi: a típusa marad (elszámolás, kifizetés változatlan), csak "free" jelölést kap. A jóváhagyás
  // NEM vész el: ha már jóvá van hagyva, azonnal mindenki látja ingyenesként.
  if (tip.type === "combo") {
    if (tip.free) return res.status(400).json({ ok: false, error: "Már free kombi" });
    const set = t => t.id === id ? { ...t, free: true } : t;
    history = history.map(set); comboTips = comboTips.map(set);
    saveHistory();
    console.log(`[make-free] kombi (${(tip.legs || []).length} láb) ingyenessé téve${isApproved(tip) ? " – már jóváhagyott, azonnal publikus" : ""}`);
    return res.json({ ok: true, approved: isApproved(tip) });
  }

  history  = history.map(t => t.id === id ? { ...t, type: "free", approved: false, sent: false, freeSent: false, emailSent: false } : t);
  aiTips   = aiTips.filter(t => t.id !== id);
  freeTips = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));
  saveHistory();
  console.log(`[make-free] ${tip.match} átalakítva free tippé (jóváhagyásra vár)`);
  res.json({ ok: true });
});

// Free kombi vissza VIP-be
app.post("/api/history/:id/make-vip", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = req.params.id;
  const tip = history.find(t => t.id === id);
  if (!tip || tip.type !== "combo" || !tip.free) return res.status(400).json({ ok: false, error: "Nem free kombi" });
  const set = t => t.id === id ? { ...t, free: false } : t;
  history = history.map(set); comboTips = comboTips.map(set);
  saveHistory();
  res.json({ ok: true });
});

// Free tipp kézi eredmény beállítás
app.patch("/api/free-tips/:id/result", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = req.params.id;
  const { result, earlyPayout } = req.body || {};
  const VALID = ["won","lost","push","half_won","half_lost","pending"];
  if (!VALID.includes(result)) return res.status(400).json({ ok: false, error: "Érvénytelen eredmény" });
  const patch = { result, manual: true, earlyPayout: result === "won" && !!earlyPayout,
                  settledAt: result !== "pending" ? nowHu() : undefined };
  history  = history.map(t => t.id === id ? { ...t, ...patch } : t);
  freeTips = history.filter(t => t.type === "free" && (!t.result || t.result === "pending"));
  saveHistory();
  res.json({ ok: true });
});

// Tipp jóváhagyása (ettől lesz publikus)
app.patch("/api/history/:id/approve", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = req.params.id;
  const set = t => t.id === id ? { ...t, approved: true } : t;
  history   = history.map(set);
  aiTips    = aiTips.map(set);
  comboTips = comboTips.map(set);
  freeTips  = freeTips.map(set);
  saveHistory();
  res.json({ ok: true });
});


// Egy jóváhagyott Free tipp újraküldése a publikus Telegram-csatornára.
// Akkor kell, ha egy korábbi csatornaküldés hibára futott, de a tipp már sent jelölést kapott.
app.post("/api/history/:id/resend-free-telegram", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const tip = history.find(t => t.id === req.params.id);
  if (!tip || tip.type !== "free") return res.status(404).json({ ok: false, error: "Free tipp nem található" });
  if (!isApproved(tip)) return res.status(400).json({ ok: false, error: "A tipp még nincs jóváhagyva" });
  if (tip.result && tip.result !== "pending") return res.status(400).json({ ok: false, error: "A tipp már lezárult" });

  const tgE = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const noteStr = tip.note ? `\n\n<i>${tgE(tip.note)}</i>` : "";
  const league = tip.sportLabel && tip.sportLabel.trim() !== "⚽" ? `${tgE(tip.sportLabel)}\n` : "";
  const msg = `🆓 <b>INGYENES TIPP</b>\n\n` +
    league +
    `<b>${tgE(tip.match)}</b>\n` +
    `${tip.market ? tgE(tip.market) + ": " : ""}<b>${tgE(tip.pick)}</b> @${tip.odds} | 🕐 ${tip.commence || "–"}` +
    noteStr +
    `\n\n🌐 <a href="https://90perc.hu">90perc.hu</a> | ` +
    `📲 <a href="${TG_PUBLIC_LINK}">Csatlakozz a csatornához</a>`;

  const result = await sendToChannel(msg);
  if (!result.ok) return res.status(502).json({ ok: false, error: result.error });

  const set = t => t.id === tip.id ? { ...t, sent: true, freeSent: true } : t;
  history = history.map(set);
  freeTips = freeTips.map(set);
  saveHistory();
  res.json({ ok: true });
});

// Jóváhagyott, még el nem küldött tippek kézi kiküldése Telegramra + e-mailben
app.post("/api/tips/send", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const singlesToSend = history.filter(t => t.type === "ai"    && isApproved(t) && !t.sent && (!t.result || t.result === "pending"));
  const combosToSend  = history.filter(t => t.type === "combo" && isApproved(t) && !t.sent && (!t.result || t.result === "pending"));
  const freesToSend   = freeTips.filter(t =>                      isApproved(t) && !t.sent && (!t.result || t.result === "pending"));
  // Free kombi: a publikus csatornára külön megy (akkor is, ha VIP-ként már kiment) – freeSent jelöli
  const freeCombosToSend = history.filter(t => t.type === "combo" && t.free && isApproved(t) && !t.freeSent && (!t.result || t.result === "pending"));

  if (!singlesToSend.length && !combosToSend.length && !freesToSend.length && !freeCombosToSend.length) {
    return res.json({ ok: true, sent: 0, message: "Nincs kiküldendő (jóváhagyott, még el nem küldött) tipp." });
  }

  // Sent jelölés minden tömbben
  const sentIds = new Set([...singlesToSend, ...combosToSend].map(t => t.id));
  const freeComboIds = new Set();
  const mark = t => {
    let o = sentIds.has(t.id) ? { ...t, sent: true } : t;
    if (freeComboIds.has(t.id)) o = { ...o, freeSent: true };
    return o;
  };
  history   = history.map(mark);
  aiTips    = aiTips.map(mark);
  comboTips = comboTips.map(mark);
  freeTips  = freeTips.map(mark);
  saveHistory();

  const total = singlesToSend.length + combosToSend.length + freesToSend.length + freeCombosToSend.length;
  console.log(`Tippek kiküldve: ${total} (${singlesToSend.length} single, ${combosToSend.length} kombi, ${freesToSend.length} free)`);

  // ── Telegram értesítők ──────────────────────────────────────────
  const dateStr = new Date().toLocaleDateString("hu-HU");

  // VIP tippek → admin privát chat
  if (singlesToSend.length || combosToSend.length) {
    const lines = [`📤 <b>Új VIP tippek – ${dateStr}</b>\n`];
    if (singlesToSend.length) {
      lines.push("🎯 <b>SINGLE TIPPEK:</b>");
      singlesToSend.forEach(t => {
        lines.push(`• ${tiers.tierLabel(t)}\n  <b>${t.match}</b>\n  ${t.pick} @${t.odds} | ${t.sportLabel || "⚽"} 🕐 ${t.commence || "–"}`);
      });
    }
    if (combosToSend.length) {
      combosToSend.forEach(c => {
        const legs = (c.legs || []).map(l => `  – ${l.sportLabel && l.sportLabel.trim() !== "⚽" ? l.sportLabel + " | " : ""}${l.match} | ${l.market ? l.market + ": " : ""}${l.pick} @${l.odds}`).join("\n");
        const note = String(c.note || "").trim();
        const noteStr = note && !/^\d+\s*lábas kötés$/i.test(note) ? `\n<i>${note.replace(/[&<>]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]))}</i>` : "";
        lines.push(`\n<b>${tiers.tierLabel(c)}</b> (${(c.legs||[]).length} lábas, össz odds: ${c.odds})\n${legs}${noteStr}`);
      });
    }
    sendTelegram(lines.join("\n")).catch(e => console.error("Telegram privát hiba:", e.message));
  }

  const tgE = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const telegramErrors = [];
  const deliveredFreeIds = new Set();
  const deliveredFreeComboIds = new Set();
  // Free tippek → publikus csatorna
  if (freesToSend.length) {
    for (const t of freesToSend) {
      const noteStr = t.note ? `\n\n<i>${tgE(t.note)}</i>` : "";      // a Telegram a linkeket magától kattinthatóvá teszi
      const league = t.sportLabel && t.sportLabel.trim() !== "⚽" ? `${tgE(t.sportLabel)}\n` : "";
      const msg = `🆓 <b>INGYENES TIPP</b>\n\n`+
        league +
        `<b>${tgE(t.match)}</b>\n`+
        `${t.market ? tgE(t.market) + ": " : ""}<b>${tgE(t.pick)}</b> @${t.odds} | 🕐 ${t.commence || "–"}`+
        noteStr+
        `\n\n🌐 <a href="https://90perc.hu">90perc.hu</a> | `+
        `📲 <a href="${TG_PUBLIC_LINK}">Csatlakozz a csatornához</a>`;
      const result = await sendToChannel(msg);
      if (result.ok) deliveredFreeIds.add(t.id);
      else telegramErrors.push({ id: t.id, match: t.match, error: result.error });
    }
  }
  // Free kombik → publikus csatorna
  for (const c of freeCombosToSend) {
    const legs = (c.legs || []).map(l => `– ${l.sportLabel && l.sportLabel.trim() !== "⚽" ? tgE(l.sportLabel) + "\n   " : ""}<b>${tgE(l.match)}</b>\n   ${l.market ? tgE(l.market) + ": " : ""}${tgE(l.pick)} @${l.odds}${l.commence ? ` | 🕐 ${tgE(l.commence)}` : ""}`).join("\n");
    const note = String(c.note || "").trim();
    const noteStr = note && !/^\d+\s*lábas kötés$/i.test(note) ? `\n\n<i>${tgE(note)}</i>` : "";
    const msg = `🆓 <b>INGYENES KOMBI</b> (${(c.legs || []).length} lábas, össz odds: ${c.odds})\n\n${legs}${noteStr}` +
      `\n\n🌐 <a href="https://90perc.hu">90perc.hu</a> | 📲 <a href="${TG_PUBLIC_LINK}">Csatlakozz a csatornához</a>`;
    const result = await sendToChannel(msg);
    if (result.ok) deliveredFreeComboIds.add(c.id);
    else telegramErrors.push({ id: c.id, match: "Free kombi", error: result.error });
  }

  if (deliveredFreeIds.size || deliveredFreeComboIds.size) {
    const markDelivered = t => {
      let o = t;
      if (deliveredFreeIds.has(t.id)) o = { ...o, sent: true, freeSent: true };
      if (deliveredFreeComboIds.has(t.id)) o = { ...o, freeSent: true };
      return o;
    };
    history = history.map(markDelivered);
    comboTips = comboTips.map(markDelivered);
    freeTips = freeTips.map(markDelivered);
    saveHistory();
  }

  // ── E-mail értesítő az összes aktív előfizetőnek ────────────────
  // A free tipp Telegram-küldése hibára futhat, miközben az e-mail már kiment.
  // Az emailSent jelölés megakadályozza, hogy az újrapróbáláskor az e-mail is újra kimenjen.
  const emailFreesToSend = freesToSend.filter(t => !t.emailSent);
  if (emailFreesToSend.length) {
    const emailIds = new Set(emailFreesToSend.map(t => t.id));
    const markEmail = t => emailIds.has(t.id) ? { ...t, emailSent: true } : t;
    history = history.map(markEmail);
    freeTips = freeTips.map(markEmail);
    saveHistory();
  }
  if (!singlesToSend.length && !combosToSend.length && !emailFreesToSend.length) {
    return res.json({ ok: telegramErrors.length === 0, sent: total - telegramErrors.length, telegramErrors });
  }
  const recipients = usersDb.all().filter(u =>
    !u.isAdmin && u.emailVerified !== false && !(usersDb.findById(u.id) || {}).disabled &&
    (u.plan === "pro" || !auth.PAID_MODE || trial.isActive(u))      // a VIP próbaidősök is megkapják
  );
  // A napi e-mail keret miatt a fizetők kapják elsőként; ha elfogy a keret, a maradék próbaidős
  // csak az oldalon látja a tippeket (a mailer kihagyja és naplózza őket)
  recipients.sort((a, b) => (b.plan === "pro") - (a.plan === "pro"));
  mailQuota.noteTipSend();
  console.log(`Tip e-mail küldése ${recipients.length} felhasználónak (napi keret: ${mailQuota.used()}/${mailQuota.LIMIT}, tömegesre még ${mailQuota.bulkLeft()})...`);
  // Egymás után, kis szünettel (a Resend kb. 2 levél/mp-et enged) – a válasz nem vár rá
  (async () => {
    let ok = 0, skipped = 0;
    for (const u of recipients) {
      const r = await mailer.sendNewTips(u.email, singlesToSend, combosToSend, emailFreesToSend)
        .catch(e => ({ ok: false, error: e.message }));
      if (r && r.quota) skipped++; else if (!r || r.ok !== false) ok++;
      await sleep(600);
    }
    console.log(`Tip e-mail: ${ok} elküldve${skipped ? `, ${skipped} kihagyva (napi e-mail keret)` : ""} · ma ${mailQuota.used()}/${mailQuota.LIMIT} levél`);
  })();

  res.json({ ok: telegramErrors.length === 0, sent: total - telegramErrors.length, telegramErrors });
});

// Az utolsó hibás (nem értelmezhető) AI válasz letöltése – hibakereséshez (admin)
app.get("/api/admin/ai-last-bad-response", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const f = path.join(DATA_DIR, "ai_last_bad_response.txt");
  if (!fs.existsSync(f)) return res.status(404).type("text/plain; charset=utf-8").send("Nincs mentett hibás AI válasz.");
  res.type("text/plain; charset=utf-8").send(fs.readFileSync(f, "utf8"));
});

app.post("/api/check-results", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  checkExpiredSubscriptions();
  await checkResults();
  res.json({ ok: true });
});

app.post("/api/admin/check-expiry", (req, res) => {
  if (!requireAdmin(req, res)) return;
  checkExpiredSubscriptions();
  res.json({ ok: true });
});

app.post("/api/stats/send", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  await sendTelegram(buildStatsMsg("90perc.hu – Statisztika"));
  res.json({ ok: true });
});

// ── Mondomatutit push ─────────────────────────────────────────────────────────
// Egy tippet (single / kombi / free) átküld a mondomatutit.hu /api/receive-tip
// endpointjára. A tipp a mondomatutit admin panelén "Jóváhagyásra vár" státuszban
// jelenik meg – Tibi ott dönt, hogy publikálja-e és mikor küldi ki.
// A láb bajnoksága ("⚽ Olasz A"); az üres "⚽" helykitöltő nem bajnokság
function legLeague(l) {
  const v = String(l.sportLabel || "").trim();
  return v && v !== "⚽" ? v : "";
}

async function pushTipToMondomatutit(tip) {
  if (!MONDOMATUTIT_PASS) throw new Error("MONDOMATUTIT_ADMIN_PASSWORD nincs beállítva");

  // tip_type meghatározása a 90perc.hu belső type mezőből
  const tipType = tip.type === "combo" ? "kombi"
                : tip.type === "free"  ? "free"
                : "single";

  const commence    = tip.commence || "";
  const commenceStr = commence ? ` 🕐 ${commence}` : "";
  const mktPrefix   = (tip.market && tip.market.toLowerCase() !== "1x2")
                      ? `${tip.market}: ` : "";

  // Kombi lábak JSON-ba csomagolva
  let aiLegs = null;
  if (tip.type === "combo" && Array.isArray(tip.legs)) {
    aiLegs = JSON.stringify(tip.legs.map(l => ({
      match:    l.match    || "",
      pick:     l.pick     || "",
      odds:     l.odds     || 0,
      market:   l.market   || "1X2",
      commence: l.commence || "",
      sportLabel: legLeague(l)
    })));
  }

  // target_date kinyerése commence stringből ("09.20 20:00" → "2026-09-20")
  let targetDate = null;
  if (commence) {
    const m = commence.match(/(\d{2})\.(\d{2})/);
    if (m) targetDate = `${new Date().getFullYear()}-${m[1]}-${m[2]}`;
  }
  if (!targetDate) targetDate = new Date().toISOString().slice(0, 10);

  // tipp_neve formázása (mondomatutit konvenció szerint)
  const tippNeve = tip.type === "combo"
    ? `[AI] Kombi – össz odds ${tip.odds}`
    : `[AI${tip.type === "free" ? " FREE" : ""}] ${tip.match} – ${mktPrefix}${tip.pick} @ ${tip.odds}${commenceStr}`;

  // ai_note összeállítása – kombikhoz a lábakat is beleírjuk,
  // mert a mondomatutit ai_tips_review.html '\nLábak:\n' szeparátorral jeleníti meg őket.
  let aiNote = tip.note || "";
  if (tip.type === "combo" && Array.isArray(tip.legs) && tip.legs.length) {
    // Sorformátum: "Meccs [Bajnokság]: Piac: Tipp @ odds 🕐 kezdés" – a mondomatutit ezt visszaolvassa
    const legsStr = tip.legs.map(l => {
      const league = legLeague(l);
      const market = l.market || "1X2";
      return `  • ${l.match}${league ? ` [${league}]` : ""}: `
        + (market.toLowerCase() !== String(l.pick || "").toLowerCase() ? `${market}: ` : "")
        + `${l.pick} @ ${l.odds}` + (l.commence ? ` 🕐 ${l.commence}` : "");
    }).join("\n");
    aiNote = (aiNote ? aiNote + "\n\n" : "") + `Lábak:\n${legsStr}`;
  }

  const body = {
    tipp_neve:   tippNeve,
    eredo_odds:  tip.odds,
    tip_type:    tipType,
    ai_match:    tip.match   || "",
    ai_pick:     tip.pick    || "",
    ai_market:   tip.market  || "1X2",
    ai_commence: commence,
    ai_note:     aiNote,
    ai_legs:     aiLegs,
    target_date: targetDate
  };

  const r = await fetch(`${MONDOMATUTIT_URL}/api/receive-tip`, {
    method:  "POST",
    headers: {
      "Content-Type":     "application/json",
      "X-Admin-Password": MONDOMATUTIT_PASS
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined
  });

  let data;
  try { data = await r.json(); } catch(e) { throw new Error(`HTTP ${r.status} – nem JSON válasz`); }
  if (!r.ok || !data.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;  // { ok: true, id: <supabase_id> }
}

// Admin endpoint: "→ Mondomatutit" gomb hívja
app.post("/api/admin/push-to-mondomatutit", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  const { tipId } = req.body || {};
  if (!tipId) return res.status(400).json({ error: "tipId kötelező" });

  // Megkeresés az összes in-memory tömbben
  const tip = [...history, ...freeTips, ...comboTips].find(t => t.id === tipId);
  if (!tip) return res.status(404).json({ error: "Tipp nem található (id: " + tipId + ")" });

  try {
    const result = await pushTipToMondomatutit(tip);
    console.log(`[mondomatutit ✓] ${tip.match || "kombi"} @ ${tip.odds} → id: ${result.id}`);
    res.json({ ok: true, mondomatutit_id: result.id });
  } catch (e) {
    console.error(`[mondomatutit ✗] ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

// ── Indítás ───────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
// ── Admin fiók bootstrap ──────────────────────────────────
// Ha be van állítva ADMIN_EMAIL + ADMIN_PASSWORD, létrehozzuk/frissítjük az admin fiókot,
// hogy e-mail+jelszóval be tudj lépni (ez az egyetlen admin belépési mód).
(async () => {
  const email = process.env.ADMIN_EMAIL;
  if (!email || !ADMIN_PWD) return;
  const existing = usersDb.findByEmail(email);
  if (existing) {
    if (!existing.isAdmin) usersDb.update(existing.id, { isAdmin: true });
  } else {
    const r = await usersDb.create(email, ADMIN_PWD, { isAdmin: true, skipPolicy: true });
    if (r.ok) console.log(`✓ Admin fiók létrehozva: ${email}`);
    else console.warn(`⚠️  Admin fiók létrehozása sikertelen: ${r.error}`);
    if (ADMIN_PWD.length < 12) console.warn("⚠️  Az ADMIN_PASSWORD rövid – éles üzemben érdemes hosszabbra cserélni.");
  }
})();

console.log(`Regisztrált felhasználók: ${usersDb.count()} · Fizetős mód: ${auth.PAID_MODE ? "BE" : "KI (ingyenes szakasz)"}`);


// ── Globális hibakezelők ──────────────
// Elkapatlan kivétel után a folyamat állapota bizonytalan (félbemaradt írás, memóriában lévő
// tippek) – ilyenkor naplózunk és kilépünk; a Render automatikusan, tiszta állapotból újraindít.
process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION – újraindítás:", err.message);
  console.error(err.stack);
  process.exit(1);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("UNHANDLED REJECTION:", reason);
  // NE lépjünk ki – a szerver maradjon fent
});


app.listen(PORT, () => {
  try { dedupeExistingSingles(); } catch (e) { console.error("[dedupe] Hiba:", e.message); }
  console.log(`90perc.hu fut: http://localhost:${PORT}`);
  telegramBot.registerWebhook();
});

if (!usersDb.all().some(u => u.isAdmin) && !(process.env.ADMIN_EMAIL && ADMIN_PWD)) {
  console.warn("⚠️  Nincs admin fiók, és ADMIN_EMAIL + ADMIN_PASSWORD sincs beállítva – az admin felület így nem érhető el. Állítsd be a Renderen!");
}
// ── football-data.org: standings cache ──────────────────────────────────────
// Odds API liga-címke (SPORT_MAP label) → football-data.org competition code.
// Pontos egyezés kell: részszöveggel pl. a "2. Bundesliga" is a Bundesligát kapná.
const FD_LABEL_MAP = {
  "⚽ Premier League":        "PL",
  "⚽ Championship":          "ELC",
  "⚽ League One":           "EL1",
  "⚽ La Liga":              "PD",
  "⚽ Bundesliga":           "BL1",
  "⚽ Serie A":              "SA",
  "⚽ Ligue 1":              "FL1",
  "⚽ Eredivisie":           "DED",
  "⚽ Primeira Liga":        "PPL",
  "⚽ Török Szuperliga":     "TL",
  "⚽ Lengyel Ekstraklasa":  "PL1",
  "⚽ Brazil Serie A":       "BSA",
};

let _standingsCache = {};
const STANDINGS_TTL = 3600000;

// Csapatnév → szavak (ékezet nélkül, a "FC", "Club" stb. elhagyásával)
const TEAM_STOPWORDS = new Set(["fc","cf","afc","ac","sc","cd","ss","ssc","as","rc","fk","sk","club","de","del","the","and","1"]);
function teamTokens(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(t => t && !TEAM_STOPWORDS.has(t));
}
// Az Odds API csapatnevét ("Inter Milan") megkeresi a tabellában ("FC Internazionale Milano" / "Inter").
// A keresett név szavainak lefedettsége dönt (előtag-egyezés is jó: inter ~ internazionale,
// milan ~ milano); holtversenyben az nyer, akinek a nevéből több szó egyezik
// ("AC Milan" → Milan, nem "Internazionale Milano"). Csak egyértelmű legjobb találatot fogad el.
function findTeam(teams, oddsName) {
  const q = teamTokens(oddsName);
  if (!q.length) return null;
  const tokMatch = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  const score = cand => {
    const c = teamTokens(cand);
    if (!c.length) return 0;
    const recall    = q.filter(t => c.some(x => tokMatch(t, x))).length / q.length;
    const precision = c.filter(x => q.some(t => tokMatch(t, x))).length / c.length;
    return recall ? recall + 0.1 * precision : 0;
  };
  let best = null, bestScore = 0, second = 0;
  for (const t of Object.values(teams)) {
    const sc = Math.max(score(t.name), score(t.shortName));
    if (sc > bestScore) { second = bestScore; bestScore = sc; best = t; }
    else if (sc > second) second = sc;
  }
  return bestScore >= 0.5 && bestScore > second ? best : null;
}

// Párhuzamos hívásoknál (Promise.all a meccslistán) ligánként csak EGY lekérés megy ki –
// a többi ugyanarra a folyamatban lévő kérésre vár (a football-data ingyenes kerete 10 hívás/perc).
const _standingsInFlight = {};
async function fetchStandings(compCode) {
  const c = _standingsCache[compCode];
  if (c && Date.now() - c.updatedAt < STANDINGS_TTL) return c.teams;
  if (!FOOTBALLDATA_TOKEN) return null;
  if (!_standingsInFlight[compCode]) {
    _standingsInFlight[compCode] = _loadStandings(compCode).finally(() => { delete _standingsInFlight[compCode]; });
  }
  return _standingsInFlight[compCode];
}
async function _loadStandings(compCode) {
  const now = Date.now();
  try {
    const r = await fetch(`https://api.football-data.org/v4/competitions/${compCode}/standings`, {
      headers: { "X-Auth-Token": FOOTBALLDATA_TOKEN }
    });
    if (!r.ok) return null;
    const j = await r.json();
    const tableOf = type => (j.standings || []).find(s => s.type === type)?.table || [];
    const table = tableOf("TOTAL");
    const teams = {};
    for (const row of table) {
      const name = row.team?.name || "";
      teams[name] = {
        name,
        shortName: row.team?.shortName || "",
        position: row.position,
        points:   row.points,
        played:   row.playedGames,
        form:     row.form || "",
        scored:   row.goalsFor,
        conceded: row.goalsAgainst,
      };
    }
    // Liga hazai/idegenbeli gólátlaga (a hazai pálya előnyéhez a Poisson-modellben)
    const sum = (rows, f) => rows.reduce((a, x) => a + (x[f] || 0), 0);
    const homeRows = tableOf("HOME"), awayRows = tableOf("AWAY");
    let league;
    if (homeRows.length && awayRows.length && sum(homeRows, "playedGames")) {
      const games = sum(homeRows, "playedGames");
      league = { games, homeAvg: sum(homeRows, "goalsFor") / games, awayAvg: sum(awayRows, "goalsFor") / games };
    } else {
      // Nincs külön hazai/vendég tabella: az összesítettből, szokásos ~10%-os hazai előnnyel
      const games = sum(table, "playedGames") / 2;
      const perTeam = games ? sum(table, "goalsFor") / (2 * games) : 0;
      league = { games, homeAvg: perTeam * 1.1, awayAvg: perTeam * 0.9 };
    }
    const games = league.games;
    _standingsCache[compCode] = { updatedAt: now, teams, league };
    console.log(`[standings] ${compCode}: ${table.length} csapat betöltve (${games} meccs, hazai átlag ${league.homeAvg.toFixed(2)}, vendég ${league.awayAvg.toFixed(2)})`);
    return teams;
  } catch (e) {
    console.warn(`[standings] ${compCode} hiba:`, e.message);
    return null;
  }
}

// Tabella + ligaátlagok (Poisson-modellhez)
async function getLeagueStats(compCode) {
  const teams = await fetchStandings(compCode);
  return teams ? _standingsCache[compCode] : null;
}

async function enrichMatchWithStandings(match) {
  const compCode = FD_LABEL_MAP[match.sport];
  if (!compCode) return match;

  const teams = await fetchStandings(compCode);
  if (!teams) return match;

  const [homeName, awayName] = (match.match || "").split(" vs ");
  const homeData = findTeam(teams, homeName);
  const awayData = findTeam(teams, awayName);

  if (!homeData && !awayData) return match;
  return { ...match, homeStandings: homeData || null, awayStandings: awayData || null };
}

if (FOOTBALLDATA_TOKEN) {
  (async () => {
    try {
      const r = await fetch("https://api.football-data.org/v4/competitions", { headers: { "X-Auth-Token": FOOTBALLDATA_TOKEN } });
      if (!r.ok) {
        console.warn(`⚠️  football-data.org token NEM működik (HTTP ${r.status}). Ellenőrizd a FOOTBALLDATA_TOKEN értékét a Renderen.`);
        return;
      }
      const j = await r.json().catch(() => ({}));
      const comps = Array.isArray(j.competitions) ? j.competitions : [];
      const codes = comps.map(c => c.code);
      const hasWC = codes.includes("WC");
      console.log(`✓ football-data.org bekötve – ${comps.length} elérhető sorozat${hasWC ? " (VB benne van ✓)" : " (⚠️ a VB [WC] NINCS a csomagban)"}. A kiértékelés a 90 perces eredményt használja.`);
    } catch (e) {
      console.warn("⚠️  football-data.org ellenőrzés sikertelen:", e.message);
    }
  })();
} else {
  console.log("ℹ️  football-data.org token (FOOTBALLDATA_TOKEN) nincs beállítva – a kiértékelés az odds API végeredményét használja (kieséses/hosszabbításos meccseknél pontatlan lehet).");
}

const lastRun = loadLastRun();
if (lastRun) console.log(`Utolsó futás: ${Math.round((Date.now() - new Date(lastRun).getTime()) / 60000)} perce`);

// Csak meccs lista összeállítása AI nélkül
async function fetchMatchListOnly(fromTs = null, toTs = null) {
  const now = new Date();
  // Ha explicit időablakot kap, azt használja; egyébként a default ±24h
  const windowFrom = fromTs ? new Date(fromTs) : new Date(now.getTime() + 1.5 * 3600000);
  const windowTo   = toTs   ? new Date(toTs)   : new Date(now.getTime() + WINDOW_HOURS * 3600000);
  const newList = [];
  for (const [sportKey, meta] of Object.entries(SPORT_MAP)) {
    try {
      const er = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${ODDS_API_KEY}&dateFormat=iso`);
      if (!er.ok) continue;
      const events = await er.json();
      const hasUpcoming = (Array.isArray(events) ? events : []).some(e => {
        const t = new Date(e.commence_time);
        return t >= windowFrom && t <= windowTo;
      });
      if (!hasUpcoming) continue;
      const r = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/odds/?apiKey=${ODDS_API_KEY}&regions=eu&markets=h2h,totals,spreads&oddsFormat=decimal&dateFormat=iso`);
      if (!r.ok) continue;
      const games = await r.json();
      for (const g of (Array.isArray(games) ? games : [])) {
        const t = new Date(g.commence_time);
        if (t < windowFrom || t > windowTo) continue;
        // Normalizált odds (ugyanolyan formátum mint fetchAndProcess-ben)
        const normOdds = [];
        const validBMs = (g.bookmakers || []).filter(bm => !EXCLUDED_BM.includes(bm.key) && bm.markets?.length > 0);
        // 1X2
        const h2hBMs = validBMs.filter(bm => bm.markets.find(m => m.key === "h2h"));
        if (h2hBMs.length) {
          const names = h2hBMs[0].markets.find(m => m.key === "h2h").outcomes.map(o => o.name);
          names.forEach(name => {
            let best = 0, bestBM = "";
            for (const bm of h2hBMs) {
              const o = bm.markets.find(m => m.key === "h2h")?.outcomes?.find(x => x.name === name);
              if (o && o.price > best) { best = o.price; bestBM = bm.title; }
            }
            if (best) normOdds.push({ market: "1X2", name, odds: parseFloat(best.toFixed(2)), bookmaker: bestBM });
          });
        }
        // Over/Under totals
        const totalsBMs = validBMs.filter(bm => bm.markets.find(m => m.key === "totals"));
        if (totalsBMs.length) {
          const best = {};
          for (const bm of totalsBMs) {
            for (const o of bm.markets.find(m => m.key === "totals")?.outcomes || []) {
              if (o.name !== "Over" && o.name !== "Under") continue;
              const key = `${o.name} ${o.point}`;
              if (!best[key] || o.price > best[key].odds)
                best[key] = { market: key, name: key, odds: parseFloat(o.price.toFixed(2)), bookmaker: bm.title };
            }
          }
          normOdds.push(...Object.values(best));
        }
        // Spreads/Hendikep
        const spreadsBMs = validBMs.filter(bm => bm.markets.find(m => m.key === "spreads"));
        if (spreadsBMs.length) {
          const best = {};
          for (const bm of spreadsBMs) {
            for (const o of bm.markets.find(m => m.key === "spreads")?.outcomes || []) {
              const key = `${o.name}_${o.point}`;
              if (!best[key] || o.price > best[key].odds)
                best[key] = { market: `Hendikep ${o.point > 0 ? "+" : ""}${o.point}`, name: `${o.name} ${o.point > 0 ? "+" : ""}${o.point}`, odds: parseFloat(o.price.toFixed(2)), bookmaker: bm.title };
            }
          }
          normOdds.push(...Object.values(best));
        }
        if (!normOdds.length) continue;
        const d = new Date(g.commence_time);
        const hStr = d.toLocaleString("hu-HU", { timeZone: "Europe/Budapest", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
        newList.push({
          sport: meta.label,
          match: `${g.home_team} vs ${g.away_team}`,
          commence: hStr.replace(",", " ").replace("  ", " "),
          commence_time: g.commence_time,   // ISO – frontend formázáshoz
          odds: normOdds
        });
      }
    } catch(e) {}
  }
  console.log(`[match-list] fetchMatchListOnly kész: ${newList.length} meccs`);
  return newList;
}

// Helper: meccs lista → frontend-ready formátum (commenceHu string, odds string, Poisson badge)
function _enrichMatchesForPreview(matchArr, edgeMap) {
  return matchArr.map(m => {
    let commenceHu = m.commence || "";
    if (m.commence_time) {
      const dt = new Date(m.commence_time);
      commenceHu = dt.toLocaleString("hu-HU", {
        timeZone: "Europe/Budapest",
        month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit"
      }).replace(",", "").trim();
    }
    const oddsArr = Array.isArray(m.odds) ? m.odds : [];
    const h2h = oddsArr.filter(o => o.market === "1X2");
    const oddsStr = (h2h.length ? h2h : oddsArr.slice(0, 3))
      .map(o => `${o.name}: ${o.odds}`).join(" | ") || "–";
    const pe = edgeMap[m.match];
    const poiStr = pe
      ? (pe.hasValue
          ? ` ✅ ${(pe.valueMarkets||[]).map(v=>`${v.name}+${v.edge}%`).join(", ")}`
          : ` ⚠️ λH:${pe.lambdaHome} λA:${pe.lambdaAway}`)
      : "";
    return { ...m, commenceHu, odds: oddsStr + poiStr, commence_time: m.commence_time || "" };
  });
}

// Admin meccs előnézet – tippek.html admin panel hívja (POST /api/admin/preview-matches)
// Visszaadja az aktuális meccslistát (cache vagy friss lekérés), opcionális Poisson edge-gel.
app.post("/api/admin/preview-matches", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { fromTs, toTs } = req.body || {};
    const isCustomWindow = !!(fromTs || toTs);
    // Ha egyéni időablak van, mindig friss lekérés (ne a 24h-s cache-t szűrje)
    // Ha nincs, csak akkor frissít ha a cache régi (>30 perc)
    const cacheAge = lastMatchListTs ? (Date.now() - lastMatchListTs) / 60000 : 999;
    if (isCustomWindow || !lastMatchList.length || cacheAge > 30) {
      const newList = await fetchMatchListOnly(fromTs || null, toTs || null);
      if (newList && newList.length > 0) {
        if (!isCustomWindow) {
          // Csak a default ablakos lekérés írja felül a cache-t
          lastMatchList = newList;
          lastMatchListTs = Date.now();
          try { require("fs").writeFileSync(path.join(DATA_DIR, "last_match_list.json"), JSON.stringify(newList)); } catch(e) {}
        }
        // Egyéni ablak esetén ideiglenesen használjuk, de nem írjuk felül a cache-t
        const fresh = newList;
        // Poisson edge
        const edgeMap = {};
        try {
          const pe = await computePoissonEdge(fresh);
          for (const [matchName, data] of pe.entries()) {
            edgeMap[matchName] = { hasValue: data.hasValue, valueMarkets: data.valueMarkets, lambdaHome: data.lambdaHome, lambdaAway: data.lambdaAway };
          }
        } catch(e) { console.warn("Poisson preview hiba:", e.message); }
        const matchesForFrontend = _enrichMatchesForPreview(fresh, edgeMap);
        return res.json({ matches: matchesForFrontend, edgeMap, scanned: Object.keys(edgeMap).length, oddsHits: fresh.length, cachedAgoMin: 0, generatedAt: new Date().toISOString() });
      }
    }
    // Időszak szűrő a cache-en: frontend fromTs/toTs paramétereket küldhet
    const fromMs = fromTs ? new Date(fromTs).getTime() : Date.now() - 2 * 3600000;
    const toMs   = toTs   ? new Date(toTs).getTime()   : Date.now() + 28 * 3600000;
    const fresh = lastMatchList.filter(m => {
      // Elsősorban commence_time (ISO) alapján szűrünk
      if (m.commence_time) {
        const t = new Date(m.commence_time).getTime();
        return t >= fromMs && t <= toMs;
      }
      // Fallback: commence string parse
      if (!m.commence) return true;
      const c = String(m.commence).replace(",", " ");
      const match = c.match(/(\d{2})\.(\d{2})\.?\s+(\d{2}):(\d{2})/);
      if (!match) return true;
      const [,mm,dd,hh,min] = match;
      const d = new Date(`${new Date().getFullYear()}-${mm}-${dd}T${hh}:${min}:00+02:00`);
      return d.getTime() >= fromMs && d.getTime() <= toMs;
    });
    // Poisson edge szinkron (cache-ből – ne lassítsa a lekérést)
    const edgeMap = {};
    try {
      const pe = await computePoissonEdge(fresh);
      for (const [matchName, data] of pe.entries()) {
        edgeMap[matchName] = { hasValue: data.hasValue, valueMarkets: data.valueMarkets, lambdaHome: data.lambdaHome, lambdaAway: data.lambdaAway };
      }
    } catch(e) { console.warn("Poisson preview hiba:", e.message); }

    const matchesForFrontend = _enrichMatchesForPreview(fresh, edgeMap);
    res.json({
      matches: matchesForFrontend,
      edgeMap,
      scanned: Object.keys(edgeMap).length,
      oddsHits: fresh.length,
      cachedAgoMin: Math.round(cacheAge),
      generatedAt: new Date().toISOString()
    });
  } catch(e) {
    console.error("preview-matches hiba:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/refresh-odds-only", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const newList = await fetchMatchListOnly();
    if (newList && newList.length > 0) {
      lastMatchList = newList;
      try { require("fs").writeFileSync(path.join(DATA_DIR, "last_match_list.json"), JSON.stringify(lastMatchList)); } catch(e) {}
      console.log(`Odds frissítve (AI nélkül): ${lastMatchList.length} meccs`);
    }
    res.json({ ok: true, matches: lastMatchList.length });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Meccs lista lekérése (mondomatutit Tipp Manager számára)
let lastMatchList = [];
let lastMatchListTs = 0;
(() => {
  try {
    const saved = JSON.parse(require("fs").readFileSync(path.join(DATA_DIR, "last_match_list.json"), "utf8"));
    if (Array.isArray(saved)) lastMatchList = saved;
    console.log(`Meccs lista betöltve: ${lastMatchList.length} meccs`);
  } catch(e) {}
})();

// Külső fogyasztó: a mondomatutit AI generátor admin jelszóval hívja (X-Admin-Password header),
// ezért itt – és CSAK itt – a belépett admin mellett az ADMIN_PASSWORD is elfogadott.
const matchListFails = security.hitCounter(10, 15 * 60 * 1000);
function matchListAuth(req, res) {
  if (req.user?.isAdmin) return true;
  const key = security.clientIp(req);
  const pwd = req.get("x-admin-password") || "";
  if (ADMIN_PWD && pwd && !matchListFails.blocked(key)) {
    const h = x => require("crypto").createHash("sha256").update(String(x)).digest();
    if (require("crypto").timingSafeEqual(h(pwd), h(ADMIN_PWD))) return true;
    matchListFails.hit(key);
  }
  res.status(403).json({ error: "Hozzáférés megtagadva." });
  return false;
}
app.get("/api/match-list", async (req, res) => {
  if (!matchListAuth(req, res)) return;
  const tippedMatches = [...new Set(history
    .filter(t => t.result === "pending" && (t.type === "ai" || t.type === "combo" || t.type === "free"))
    .flatMap(t => t.type === "combo" ? (t.legs||[]).map(l => l.match) : [t.match])
    .filter(Boolean)
  )];
  const tippedPicks = history
    .filter(t => t.result === "pending" && t.type === "ai")
    .map(t => t.pick).filter(Boolean);
  // Múltbeli meccsek kiszűrése – csak a jövőbeli meccsek (max 2 óra múltban)
  console.log(`[match-list] ${lastMatchList.length} meccs a cacheben, szűrés...`);
  const now = Date.now();
  const freshMatches = lastMatchList.filter(m => {
    if (!m.commence) return true;
    // Kezeli: "08.30 12:15" és "08.30. 12:15" (hu-HU locale trailing dot) és "08.30, 12:15"
    const c = String(m.commence).replace(",", " ");
    const match = c.match(/(\d{2})\.(\d{2})\.?\s+(\d{2}):(\d{2})/);
    if (!match) return true;
    const [,mm,dd,hh,min] = match;
    // Budapest (UTC+2) → UTC korrekció
    const year = new Date().getFullYear();
    const d = new Date(`${year}-${mm}-${dd}T${hh}:${min}:00+02:00`);
    const hoursAgo = (now - d.getTime()) / 3600000;
    return hoursAgo < 2;  // max 2 óra múltban tartunk meg
  });
  console.log(`[match-list] ${freshMatches.length} friss meccs visszaadva (${lastMatchList.length - freshMatches.length} kiszűrve)`);
  // Standings gazdagítás a mondomatutit AI generátor számára
  const enrichedMatches = await Promise.all(freshMatches.map(m => enrichMatchWithStandings(m)));
  res.json({ matches: enrichedMatches, tippedMatches, tippedPicks, generatedAt: new Date().toISOString() });
});
