const test = require("node:test");
const assert = require("node:assert/strict");
const tiers = require("../lib/tiers");

const unit = t => {
  if (t.type === "combo") return t.result === "won" ? t.comboPayout - 1 : t.result === "push" ? 0 : -1;
  const o = t.odds;
  return t.result === "won" ? o - 1 : t.result === "lost" ? -1 : t.result === "half_won" ? (o - 1) / 2 : t.result === "half_lost" ? -0.5 : 0;
};

test("tét: tárolt érték, szint alapértéke, régi tipp 1, free a saját tétjével", () => {
  assert.equal(tiers.stakeOf({ type: "ai", tier: "extra", stake: 0.5 }), 0.5);
  assert.equal(tiers.stakeOf({ type: "ai", tier: "extra" }), 0.5);
  assert.equal(tiers.stakeOf({ type: "combo", legs: [{}, {}], tier: "nagykombi" }), 0.25);
  assert.equal(tiers.stakeOf({ type: "ai" }), 1);
  assert.equal(tiers.stakeOf({ type: "combo", legs: [{}, {}] }), 1);       // régi kombi
  assert.equal(tiers.stakeOf({ type: "free", tier: "extra", stake: 0.5 }), 0.5);   // Extraból lett free
  assert.equal(tiers.stakeOf({ type: "combo", legs: [{}, {}], free: true, tier: "kombi", stake: 0.5 }), 0.5);
  assert.equal(tiers.stakeOf({ type: "free" }), 1);                                // régi free
});

test("szint: free, régi single = value, régi kombi = kombi, rossz fajtájú szint figyelmen kívül", () => {
  assert.equal(tiers.tierOf({ type: "free" }), "free");
  assert.equal(tiers.tierOf({ type: "ai" }), "value");
  assert.equal(tiers.tierOf({ type: "ai", tier: "extra" }), "extra");
  assert.equal(tiers.tierOf({ type: "combo", legs: [{}, {}] }), "kombi");
  assert.equal(tiers.tierOf({ type: "combo", legs: [{}, {}], tier: "nagykombi" }), "nagykombi");
  assert.equal(tiers.tierOf({ type: "ai", tier: "nagykombi" }), "value");
});

test("szint ellenőrzése és mezők új tipphez", () => {
  assert.equal(tiers.cleanTier("extra", false), "extra");
  assert.equal(tiers.cleanTier("extra", true), null);
  assert.equal(tiers.cleanTier("valami", false), null);
  assert.deepEqual(tiers.tierFields("nagykombi", true), { tier: "nagykombi", stake: 0.25 });
  assert.deepEqual(tiers.tierFields(undefined, false), { tier: "value", stake: 1 });
  assert.deepEqual(tiers.tierFields("extra", true), { tier: "kombi", stake: 0.5 });
});

test("címke magyar tizedesvesszővel", () => {
  assert.equal(tiers.stakeLabel(0.25), "0,25 egység");
  assert.equal(tiers.stakeLabel(1), "1 egység");
  assert.equal(tiers.tierLabel({ type: "ai", tier: "extra", stake: 0.5 }), "⭐ Extra tipp · 0,5 egység");
  assert.equal(tiers.tierLabel({ type: "free" }), "🆓 Free");
});

test("összesítés: profit a téttel súlyozva, ROI az összes tétre vetítve", () => {
  const tips = [
    { type: "ai", tier: "value", stake: 1, odds: 2, result: "won" },          // +1
    { type: "ai", tier: "extra", stake: 0.5, odds: 2, result: "lost" },       // −0,5
    { type: "combo", legs: [{}, {}, {}, {}], tier: "nagykombi", stake: 0.25, comboPayout: 13, result: "won" }, // +3
  ];
  const s = tiers.summarize(tips, unit);
  assert.equal(s.profit, 3.5);
  assert.equal(s.staked, 1.75);
  assert.equal(s.roi, 200);
  assert.equal(s.won, 2);
  assert.equal(s.lost, 1);
});

test("bontás szintenként", () => {
  const tips = [
    { type: "ai", odds: 1.9, result: "won" },                                 // régi → value
    { type: "ai", tier: "extra", stake: 0.5, odds: 2.1, result: "won" },
    { type: "free", odds: 2.5, result: "lost" },
  ];
  const b = tiers.byTier(tips, unit);
  assert.deepEqual(Object.keys(b), ["value", "extra", "free"]);
  assert.equal(b.extra.profit, 0.55);
  assert.equal(b.extra.roi, 110);
  assert.equal(b.free.profit, -1);
});
