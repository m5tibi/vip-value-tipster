process.env.PAID_MODE = "true";
process.env.SESSION_SECRET = "test";
process.env.DATA_DIR = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "acc-"));
const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("../auth");

const future = new Date(Date.now() + 365 * 864e5).toISOString();
const past = new Date(Date.now() - 864e5).toISOString();

test("fizető tag a jövőbeli lejárattal hozzáfér, akkor is, ha a periódusvég és a státusz elmaradt", () => {
  assert.equal(auth.hasAccess({ plan: "pro", paidUntil: future, currentPeriodEnd: past, subscriptionStatus: "active" }), true);
  assert.equal(auth.hasAccess({ plan: "pro", paidUntil: future, currentPeriodEnd: null, subscriptionStatus: null }), true);
  assert.equal(auth.hasAccess({ plan: "pro", paidUntil: future, subscriptionStatus: "cancelled" }), true);
});

test("lejárt, nem fizető vagy kizárt tag nem fér hozzá", () => {
  assert.equal(auth.accessIssue({ plan: "pro", paidUntil: past, currentPeriodEnd: past }), "lejárt előfizetés");
  assert.equal(auth.accessIssue({ plan: "free" }), "nem fizető csomag");
  assert.equal(auth.accessIssue({ plan: "pro", paidUntil: future, disabled: true }), "kizárva");
  assert.equal(auth.hasAccess(null), false);
});

test("próbaidő és admin", () => {
  assert.equal(auth.hasAccess({ plan: "free", trialEndsAt: future }), true);
  assert.equal(auth.hasAccess({ isAdmin: true }), true);
});
