// 🎉 Buli szelvények: VIP-tartalom, 0,1 egység, a fő statisztikába nem számít bele
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const tiers = require("../lib/tiers");

const buli = (o = {}) => ({ type: "combo", legs: [{ pick: "A" }, { pick: "B" }, { pick: "C" }], tier: "buli", stake: 0.1, approved: true, ...o });

test("szerver: buli szint, 0,1 egység, VIP, külön a többi kombitól", () => {
  assert.deepEqual(tiers.tierFields("buli", true), { tier: "buli", stake: 0.1 });
  assert.deepEqual(tiers.tierFields("kombi", true), { tier: "kombi", stake: 0.5 });
  assert.equal(tiers.cleanTier("buli", false), null);          // singlehez nem választható
  assert.equal(tiers.tierOf(buli()), "buli");
  assert.equal(tiers.isFree(buli()), false);                   // nem nyilvános
  assert.equal(tiers.isBuli(buli()), true);
  assert.equal(tiers.isBuli({ type: "combo", legs: [{}, {}], tier: "kombi" }), false);
  assert.equal(tiers.stakeOf(buli({ stake: undefined })), 0.1);
  assert.match(tiers.tierLabel(buli()), /Buli szelvény · 0,1 egység/);
});

test("szerver: a buli a szintenkénti bontásba nem kerül be", () => {
  const unit = t => t.result === "won" ? t.comboPayout - 1 : -1;
  const out = tiers.byTier([buli({ result: "won", comboPayout: 12 }), { type: "ai", tier: "value", stake: 1, result: "lost" }], unit);
  assert.deepEqual(Object.keys(out), ["value"]);
  const s = tiers.summarize([buli({ result: "won", comboPayout: 12 }), buli({ result: "lost" })], unit);
  assert.equal(s.profit, 1);          // 0,1 × 11 − 0,1
  assert.equal(s.staked, 0.2);
});

test("kliens (stats-common.js): statTip kihagyja, statBuliTip csak a lezárt, publikáltakat veszi", () => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(__dirname + "/../public/stats-common.js", "utf8"), ctx);
  assert.equal(ctx.statTip(buli({ result: "won", comboPayout: 5 })), false);
  assert.equal(ctx.statTip({ type: "combo", legs: [{}, {}], tier: "kombi", result: "won", comboPayout: 2.5 }), true);
  assert.equal(ctx.statBuliTip(buli({ result: "won", comboPayout: 5 })), true);
  assert.equal(ctx.statBuliTip(buli({ result: "pending" })), false);
  assert.equal(ctx.statBuliTip(buli({ result: "won", approved: false })), false);
  assert.equal(ctx.statTierOf(buli()), "buli");
  assert.equal(ctx.statStake(buli({ stake: undefined })), 0.1);
  assert.equal(ctx.statProfit(buli({ result: "won", comboPayout: 21 })), 2);
});

test("kombi-ismétlődés: ugyanaz a választás két nyitott kombiban vagy egy kombin belül kétszer", () => {
  const { findDuplicates } = require("../lib/combos");
  const open = [{ odds: 3.2, legs: [{ match: "Fulham vs Arsenal", market: "1X2", pick: "Arsenal" }] }];
  assert.equal(findDuplicates([{ match: "Fulham vs Arsenal", market: "1X2", pick: "Arsenal" }, { match: "A vs B", market: "1X2", pick: "A" }], open).length, 1);
  assert.equal(findDuplicates([{ match: "Fulham  vs  Arsenal", market: "1x2", pick: "arsenal" }], open).length, 1);   // kis-/nagybetű, szóköz
  assert.equal(findDuplicates([{ match: "Fulham vs Arsenal", market: "Gólszám", pick: "Több mint 2,5" }], open).length, 0); // másik piac
  assert.equal(findDuplicates([{ match: "A vs B", market: "1X2", pick: "A" }, { match: "A vs B", market: "1X2", pick: "A" }], []).length, 1);
});
