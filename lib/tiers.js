// Tippszintek és tétek (egységben). A szint a tippen tárolódik (tier), a tét is (stake),
// így ha később változik az alapértelmezett tét, a régi tippek eredménye nem íródik át.
//
// - value:     💎 Value-tipp – a szigorú szűrőn átment single (+3% / +5% EV), 1 egység
// - extra:     ⭐ Extra tipp – határeset (+0–3% EV), 0,5 egység
// - kombi:     🎰 Napi VIP-kombi – 2–3 láb, 2–3-as eredő odds, 0,5 egység
// - nagykombi: 🎉 Nagy kombi – 3–6 láb, 3 feletti eredő odds, 0,25 egység (2026-12-31-ig; a régi tippek miatt marad)
// - buli:      🎉 Buli szelvény – 2026-12-31-től, napi 3–4 db odds-sávonként (3–6, 8–15, 20–50, 80+), 0,1 egység.
//              A VIP-előfizetés része (csak VIP-tagok látják), de NEM számít bele a fő statisztikába:
//              saját, külön összesítője van. Lábként single tipp is szerepelhet.
//
// A szint nélküli (régi) tippek tétje 1 egység; a statisztikában a single "value", a kombi "kombi"
// sorba kerül, a free tippek külön ("free"). A VIP-ből free-vé tett tipp megtartja a tétjét.

const TIERS = {
  value:     { label: "💎 Value-tipp",     short: "VALUE",      stake: 1,    combo: false },
  extra:     { label: "⭐ Extra tipp",      short: "EXTRA",      stake: 0.5,  combo: false },
  kombi:     { label: "🎰 Napi VIP-kombi",  short: "NAPI KOMBI", stake: 0.5,  combo: true  },
  nagykombi: { label: "🎉 Nagy kombi",      short: "NAGY KOMBI", stake: 0.25, combo: true  },
  buli:      { label: "🎉 Buli szelvény",   short: "BULI",       stake: 0.1,  combo: true  },
};
const BULI_NOTE = "🎉 Buli szelvény – csak az izgalom kedvéért, nem számít bele a statisztikába";
const SINGLE_TIERS = ["value", "extra"];
const COMBO_TIERS = ["kombi", "nagykombi", "buli"];

const isCombo = t => !!t && (t.type === "combo" || Array.isArray(t.legs) && t.legs.length > 0);
const isFree = t => !!t && (t.type === "free" || (t.type === "combo" && !!t.free));
/** Buli szelvény: kombi "buli" szinttel – a fő statisztikából kimarad. */
const isBuli = t => isCombo(t) && t.tier === "buli";

/** A kérésben kapott szint ellenőrzése a tipp fajtájához (single / kombi). Rossz értéknél null. */
function cleanTier(tier, combo) {
  const k = String(tier || "").trim();
  return (combo ? COMBO_TIERS : SINGLE_TIERS).includes(k) ? k : null;
}

/** A tipp szintje a statisztikához: free, value, extra, kombi, nagykombi. */
function tierOf(t) {
  if (isBuli(t)) return "buli";
  if (isFree(t)) return "free";
  if (t && TIERS[t.tier] && TIERS[t.tier].combo === isCombo(t)) return t.tier;
  return isCombo(t) ? "kombi" : "value";
}

/** A tipp tétje egységben: a tárolt tét, különben a szint alapértéke, régi tippnél 1. */
function stakeOf(t) {
  if (!t) return 1;
  const s = parseFloat(t.stake);
  if (s > 0) return s;                           // a free tipp is megtartja a szintje tétjét (pl. Extra → 0,5)
  if (isFree(t)) return 1;                       // régi, szint nélküli free tipp
  return TIERS[t.tier] ? TIERS[t.tier].stake : 1;
}

/** Új vagy átsorolt tipp mezői: { tier, stake }. Free tippnél nincs szint. */
function tierFields(tier, combo) {
  const k = cleanTier(tier, combo) || (combo ? "kombi" : "value");
  return { tier: k, stake: TIERS[k].stake };
}

/** Tét kiírása magyarul: 1 → "1 egység", 0.5 → "0,5 egység". */
function stakeLabel(stake) {
  return `${String(+(+stake).toFixed(2)).replace(".", ",")} egység`;
}

/** Szint + tét címke (pl. "⭐ Extra tipp · 0,5 egység"). */
function tierLabel(t) {
  const k = tierOf(t);
  if (k === "free") return "🆓 Free";
  return `${TIERS[k].label} · ${stakeLabel(stakeOf(t))}`;
}

/**
 * Összesítés tétekkel súlyozva. `unitProfit(t)` a tipp profitja 1 egység tétre.
 * ROI = profit / összes tét.
 */
function summarize(tips, unitProfit) {
  const n = r => tips.filter(t => t.result === r).length;
  const won = n("won"), lost = n("lost"), halfWon = n("half_won"), halfLost = n("half_lost"), push = n("push");
  const decN = won + lost + halfWon + halfLost;
  const profit = Math.round(tips.reduce((a, t) => a + unitProfit(t) * stakeOf(t), 0) * 100) / 100;
  const staked = Math.round(tips.reduce((a, t) => a + stakeOf(t), 0) * 100) / 100;
  return { settled: tips.length, won, lost, halfWon, halfLost, push, profit, staked,
           winRate: decN ? +(((won + halfWon * 0.5) / decN) * 100).toFixed(1) : null,
           roi: staked ? +((profit / staked) * 100).toFixed(1) : null };
}

/** Bontás szintenként (csak a ténylegesen előforduló szintek). */
function byTier(tips, unitProfit) {
  const order = ["value", "extra", "kombi", "nagykombi", "free"];
  const out = {};
  for (const k of order) {
    const sub = tips.filter(t => tierOf(t) === k);
    if (sub.length) out[k] = { label: k === "free" ? "🆓 Free" : TIERS[k].label, ...summarize(sub, unitProfit) };
  }
  return out;
}

module.exports = { BULI_NOTE, isBuli, TIERS, SINGLE_TIERS, COMBO_TIERS, cleanTier, tierOf, stakeOf, tierFields, stakeLabel, tierLabel, summarize, byTier, isFree, isCombo };
