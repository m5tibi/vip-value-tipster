const test = require("node:test");
const assert = require("node:assert/strict");
const { isBuilderTip, isManualClv, dnbFair, manualClvPct, pickEvent } = require("../lib/clvManual");

test("fogadáskészítő felismerése", () => {
  assert.equal(isBuilderTip("Fogadáskészítő", "Sevilla nyer és gólszám kevesebb mint 4,5"), true);
  assert.equal(isBuilderTip("1X2", "Almería"), false);
});

test("kézi tipp: nincs nyitó piaci adat", () => {
  assert.equal(isManualClv({ odds: 1.8 }), true);
  assert.equal(isManualClv({ odds: 1.8, marketProb: 0.55 }), false);
  assert.equal(isManualClv({ odds: 1.8, openOdds: 1.85 }), false);
});

test("DNB fair esély az 1X2-ből", () => {
  assert.equal(dnbFair(0.5, 0.25), 0.6667);
  assert.equal(dnbFair(null, 0.3), null);
});

test("kézi CLV: záró esély × beírt odds − 1", () => {
  assert.equal(manualClvPct(0.58, 1.80), 4.4);
  assert.equal(manualClvPct(0.5, 1.8), -10);
  assert.equal(manualClvPct(0.5, 1), null);
});

test("meccs kiválasztása kezdés és név alapján", () => {
  const now = Date.parse("2026-12-11T10:00:00Z");
  const events = [
    { match: "Almeria vs Albacete", commenceTime: "2026-12-11T19:30:00Z", eventId: "a" },
    { match: "Almeria vs Albacete", commenceTime: "2026-12-20T19:30:00Z", eventId: "b" },
    { match: "Elche vs Sevilla", commenceTime: "2026-12-11T09:00:00Z", eventId: "c" },
  ];
  const find = (list, m) => list.find(e => e.match.toLowerCase().replace(/í/g, "i") === m.toLowerCase().replace(/í/g, "i"));
  // megadott kezdés: a 3 órás tűrésen belüli meccs
  assert.equal(pickEvent("Almería vs Albacete", new Date("2026-12-11T19:30:00Z"), events, find, now).eventId, "a");
  // kezdés nélkül: csak a következő 48 óra
  assert.equal(pickEvent("Almería vs Albacete", null, events, find, now).eventId, "a");
  // már elkezdődött meccset nem párosítunk
  assert.equal(pickEvent("Elche vs Sevilla", null, events, find, now), null);
  // rossz nap: nincs találat
  assert.equal(pickEvent("Almería vs Albacete", new Date("2026-12-15T19:30:00Z"), events, find, now), null);
});
