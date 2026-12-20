const test = require("node:test");
const assert = require("node:assert/strict");
const { BONUS, bonusActive, bonusDue } = require("../lib/promo");

test("az év végi akció 12.20-tól 12.31. 23:59:59-ig (budapesti idő) él", () => {
  assert.equal(bonusActive(Date.parse("2026-12-19T23:59:59+01:00")), false);
  assert.equal(bonusActive(Date.parse("2026-12-20T08:00:00+01:00")), true);
  assert.equal(bonusActive(Date.parse("2026-12-31T23:59:59+01:00")), true);
  assert.equal(bonusActive(Date.parse("2027-01-01T00:00:00+01:00")), false);
});

test("a bónusz csak akciós Checkoutnál és csak egyszer jár", () => {
  assert.equal(bonusDue({ metadata: { promo: BONUS.id } }, { id: "u" }), true);
  assert.equal(bonusDue({ metadata: { promo: BONUS.id } }, { id: "u", promoBonus: BONUS.id }), false);
  assert.equal(bonusDue({ metadata: {} }, { id: "u" }), false);
  assert.equal(bonusDue({ metadata: { promo: "MAS" } }, { id: "u" }), false);
});
