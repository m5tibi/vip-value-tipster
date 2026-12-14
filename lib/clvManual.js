// Záróodds-mérés (CLV) a kézzel felvitt tippekhez – tiszta segédfüggvények (tesztelhetők).
//
// A kézi tippeknek nincs Odds API-azonosítójuk (eventId), és nincs tippeléskori piaci esélyük
// (marketProb) sem. Ezért náluk:
// - a meccset név + kezdési idő alapján párosítjuk az ingyenes /events végpont listájával;
// - a CLV = a záró (lehetőleg Pinnacle) árrés nélküli esély × a BEÍRT odds − 1. Ez azt méri,
//   hogy az általunk rögzített odds jobb volt-e, mint a piac végső (legpontosabb) ára.

const BUILDER_RE = /fogad[aá]sk[eé]sz[ií]t|bet ?builder/i;

/** Fogadáskészítős tipp (erre nincs záró odds, kihagyjuk). */
function isBuilderTip(market, pick) {
  return BUILDER_RE.test(String(market || "")) || BUILDER_RE.test(String(pick || ""));
}

/** Kézi (vagy nyitó adat nélküli) tipp: a CLV-t a beírt oddshoz mérjük. */
function isManualClv(s) {
  return !(s && (s.marketProb || s.openOdds));
}

/** DNB árrés nélküli esélye az 1X2 fair esélyekből: P(győz) / (P(győz) + P(vereség)). */
function dnbFair(pTeam, pOther) {
  const a = Number(pTeam), b = Number(pOther);
  if (!(a > 0) || !(b > 0)) return null;
  return Math.round(a / (a + b) * 10000) / 10000;
}

/** A beírt odds várható értéke a záró esélyen (%-ban, egy tizedesre), vagy null. */
function manualClvPct(fairProb, odds) {
  const p = Number(fairProb), o = Number(odds);
  if (!(p > 0) || !(o > 1)) return null;
  return Math.round((p * o - 1) * 1000) / 10;
}

/**
 * A tipphez tartozó meccs kiválasztása az események közül.
 * - commence: a tipp kezdése (Date) vagy null; ha megvan, legfeljebb `toleranceH` óra eltérés lehet,
 *   ha nincs, csak a következő `aheadH` órában kezdődő meccsek jönnek szóba;
 * - már elkezdődött meccset nem párosítunk (a záró odds úgysem kérhető le);
 * - findFn(list, match): a szerver névpárosító függvénye (findMatchEntry).
 */
function pickEvent(match, commence, events, findFn, now = Date.now(), { toleranceH = 3, aheadH = 48 } = {}) {
  const cands = (events || []).filter(e => {
    const t = new Date(e.commenceTime).getTime();
    if (!(t > now)) return false;
    if (commence) return Math.abs(t - commence.getTime()) <= toleranceH * 3600e3;
    return t - now <= aheadH * 3600e3;
  });
  return cands.length ? (findFn(cands, match) || null) : null;
}

module.exports = { isBuilderTip, isManualClv, dnbFair, manualClvPct, pickEvent };
