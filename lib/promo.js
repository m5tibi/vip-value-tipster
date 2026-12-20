// Év végi bónuszakció: aki az akció ideje alatt fizet elő, 1 hónap áráért 2 hónapot kap.
// A második hónapot úgy adjuk, hogy a Stripe-ban a következő terhelést 30 nappal kitoljuk
// (trial_end, arányosítás nélkül) – ugyanaz a mechanizmus, mint a kézi hosszabbításnál.
// Felülírható env-ből: BONUS_PROMO_END (ISO), BONUS_PROMO_OFF=0 (kikapcsolás).
const BONUS = {
  id:        "EVVEGE2026",
  name:      "Év végi akció",
  bonusDays: 30,
  startsAt:  process.env.BONUS_PROMO_START || "2026-12-20T00:00:00+01:00",
  endsAt:    process.env.BONUS_PROMO_END   || "2026-12-31T23:59:59+01:00",
};

function bonusActive(now = Date.now()) {
  if (process.env.BONUS_PROMO_OFF === "0") return false;
  return now >= Date.parse(BONUS.startsAt) && now <= Date.parse(BONUS.endsAt);
}

// Jár-e a bónusz ennek a fizetésnek: a Checkout az akció alatt jött létre (metadata), és a tag még nem kapta meg.
function bonusDue(session, user) {
  return !!session && !!user && session.metadata && session.metadata.promo === BONUS.id && !user.promoBonus;
}

module.exports = { BONUS, bonusActive, bonusDue };
