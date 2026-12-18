// ── E-mail küldés ─────────────────────────────────────────
// Három mód, ebben a sorrendben:
//  1) RESEND_API_KEY → Resend HTTP API (AJÁNLOTT: a PaaS-ok néha blokkolják az SMTP portokat,
//     a HTTPS-t soha; kevesebb beállítás, megbízhatóbb).
//  2) SMTP_HOST/USER/PASS → bármely SMTP szolgáltató (Resend, Brevo, Postmark…).
//  3) Semmi → a rendszer NEM omlik össze: a levelet csak a logba írja (a linket onnan kimásolhatod).

const tiers = require("./lib/tiers");
const nodemailer = require("nodemailer");

const quota = require("./lib/mailQuota");
const RESEND_KEY = process.env.RESEND_API_KEY;
const HOST = process.env.SMTP_HOST;
const PORT = Number(process.env.SMTP_PORT || 587);
const USER = process.env.SMTP_USER;
const PASS = process.env.SMTP_PASS;
const FROM = process.env.MAIL_FROM || "90perc.hu <noreply@90perc.hu>";

const useResendApi = !!RESEND_KEY;
const useSmtp      = !useResendApi && !!(HOST && USER && PASS);
const configured   = useResendApi || useSmtp;

let transporter = null;
if (useResendApi) {
  console.log("✓ E-mail küldés bekötve (Resend HTTP API)");
} else if (useSmtp) {
  transporter = nodemailer.createTransport({
    host: HOST,
    port: PORT,
    secure: PORT === 465,          // 465 = implicit TLS, 587 = STARTTLS
    auth: { user: USER, pass: PASS },
  });
  transporter.verify()
    .then(() => console.log(`✓ E-mail küldés bekötve (SMTP ${HOST}:${PORT})`))
    .catch(e => console.warn(`⚠️  SMTP ellenőrzés sikertelen: ${e.message}`));
} else {
  console.log("ℹ️  E-mail küldés nincs beállítva – a levelek csak a logba íródnak (állítsd be a RESEND_API_KEY-t).");
}

// bulk: tömeges levél (tipp-értesítő, próbaidő-ajánlat) – csak a napi keret tartalékán felül megy ki
// (lib/mailQuota.js). A helyet a hívás elején lefoglaljuk, hiba esetén visszaadjuk – így a párhuzamos
// küldések sem lépik túl a keretet.
async function send({ to, subject, html, text, bulk = false }) {
  if (bulk && quota.bulkLeft() <= 0) {
    console.log(`📧 Kihagyva (napi e-mail keret: ${quota.used()}/${quota.LIMIT}, ${quota.RESERVE} tartalék a fontos leveleknek): ${to} – ${subject}`);
    return { ok: false, error: "napi e-mail keret", quota: true };
  }
  quota.note(1);
  if (!configured) {
    console.log(`\n📧 [E-MAIL SZIMULÁCIÓ] Címzett: ${to}\n   Tárgy: ${subject}\n   ${(text || "").split("\n").join("\n   ")}\n`);
    return { ok: true, simulated: true };
  }
  const fail = err => { quota.note(-1); return { ok: false, error: err }; };
  try {
    if (useResendApi) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: FROM, to: [to], subject, html, text }),
      });
      if (!r.ok) {
        const body = await r.text();
        console.error(`📧 Resend hiba (${to}): HTTP ${r.status} – ${body.slice(0, 200)}`);
        return fail(`HTTP ${r.status}`);
      }
    } else {
      await transporter.sendMail({ from: FROM, to, subject, html, text });
    }
    console.log(`📧 E-mail elküldve: ${to} – ${subject}`);
    return { ok: true };
  } catch (e) {
    console.error(`📧 E-mail hiba (${to}):`, e.message);
    return fail(e.message);
  }
}

// ── Sablonok ──
const shell = (title, body) => `
<div style="background:#07111d;padding:24px;font-family:-apple-system,Segoe UI,Roboto,sans-serif">
  <div style="max-width:520px;margin:0 auto;background:#0d1b2a;border:1px solid #1e3a2f;border-radius:12px;padding:24px;color:#cfd8dc">
    <div style="color:#00e676;font-weight:700;font-size:19px;margin-bottom:14px">⚽ 90perc.hu</div>
    <div style="font-weight:700;font-size:16px;margin-bottom:10px;color:#e0e0e0">${title}</div>
    ${body}
    <div style="margin-top:24px;padding-top:14px;border-top:1px solid #1e3a2f;color:#546e7a;font-size:11px;line-height:1.6">
      18+ · A szerencsejáték függőséget okozhat. Segítség: 116-123<br>
      Ezt az e-mailt azért kaptad, mert fiókot hoztál létre a 90perc.hu oldalon.
    </div>
  </div>
</div>`;

const button = (url, label) =>
  `<a href="${url}" style="display:inline-block;background:#00e676;color:#07111d;font-weight:700;padding:12px 22px;border-radius:8px;text-decoration:none;margin:14px 0">${label}</a>`;

async function sendVerification(to, url) {
  return send({
    to,
    subject: "Erősítsd meg az e-mail címed – 90perc.hu",
    text: `Üdv!\n\nErősítsd meg az e-mail címed az alábbi linkre kattintva:\n${url}\n\nA link 24 óráig érvényes.\nHa nem te regisztráltál, hagyd figyelmen kívül ezt a levelet.`,
    html: shell("Erősítsd meg az e-mail címed", `
      <p style="line-height:1.7;margin:0 0 6px">Köszönjük a regisztrációt! Kattints az alábbi gombra az e-mail címed megerősítéséhez.</p>
      ${button(url, "✅ E-mail cím megerősítése")}
      <p style="color:#78909c;font-size:12px;line-height:1.6;margin:6px 0 0">
        A link <b>24 óráig</b> érvényes. Ha a gomb nem működik, másold be ezt a címet a böngésződbe:<br>
        <span style="color:#80cbc4;word-break:break-all">${url}</span><br><br>
        Ha nem te regisztráltál, egyszerűen hagyd figyelmen kívül ezt a levelet.
      </p>`),
  });
}

async function sendPasswordReset(to, url) {
  return send({
    to,
    subject: "Jelszó visszaállítása – 90perc.hu",
    text: `Jelszó visszaállítása\n\nKattints ide az új jelszó beállításához:\n${url}\n\nA link 1 óráig érvényes.\nHa nem te kérted, hagyd figyelmen kívül ezt a levelet – a jelszavad változatlan marad.`,
    html: shell("Jelszó visszaállítása", `
      <p style="line-height:1.7;margin:0 0 6px">Kérted a jelszavad visszaállítását. Kattints az alábbi gombra új jelszó beállításához.</p>
      ${button(url, "🔑 Új jelszó beállítása")}
      <p style="color:#78909c;font-size:12px;line-height:1.6;margin:6px 0 0">
        A link <b>1 óráig</b> érvényes. Ha a gomb nem működik, másold be ezt a címet a böngésződbe:<br>
        <span style="color:#80cbc4;word-break:break-all">${url}</span><br><br>
        Ha nem te kérted, hagyd figyelmen kívül ezt a levelet – a jelszavad változatlan marad.
      </p>`),
  });
}


// ── Előfizetés aktiválva ──────────────────────────────────────
async function sendPlanActivated(to, paidUntil) {
  const lejarat = paidUntil
    ? new Date(paidUntil).toLocaleDateString("hu-HU", { year:"numeric", month:"long", day:"numeric" })
    : null;
  return send({
    to,
    subject: "✅ Pro előfizetésed aktív – 90perc.hu",
    text: `Üdv!\n\nPro előfizetésed aktív.${lejarat ? " Érvényes: " + lejarat + "." : ""}\n\nHozzáférsz a napi AI tippekhez és az elemzőhöz:\nhttps://90perc.hu/tippek.html`,
    html: shell("Pro előfizetésed aktív! 🎉", `
      <p style="line-height:1.7;margin:0 0 10px">Köszönjük az előfizetést! Mostantól hozzáférsz az összes napi AI tipphez és a meccs elemzőhöz.</p>
      ${lejarat ? `<p style="color:#78909c;font-size:13px;margin:0 0 14px">Előfizetés érvényes: <b style="color:#00e676">${lejarat}</b></p>` : ""}
      ${button("https://90perc.hu/tippek.html", "⚽ Megnézem a tippeket")}
      <p style="color:#78909c;font-size:12px;margin:14px 0 0">Az előfizetést bármikor kezelheted vagy mondhatod le az <a href="https://90perc.hu/elofizetes.html" style="color:#80cbc4">Előfizetés kezelése oldalon</a>.</p>
    `),
  });
}

// ── Előfizetés lemondva/lejárt ────────────────────────────────
async function sendPlanCancelled(to) {
  return send({
    to,
    subject: "Előfizetésed lejárt – 90perc.hu",
    text: `Előfizetésed lejárt vagy lemondásra került.\n\nA track record és az összesített statisztika továbbra is elérhető számodra.\nHa szeretnél újra előfizetni: https://90perc.hu/elofizetes.html`,
    html: shell("Előfizetésed lejárt", `
      <p style="line-height:1.7;margin:0 0 10px">Előfizetésed lejárt vagy lemondásra került. Sajnáljuk, hogy elmész!</p>
      <p style="line-height:1.7;margin:0 0 14px;color:#78909c">A track record és a nyilvános statisztika továbbra is elérhető számodra az <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4">Előzmény oldalon</a>.</p>
      ${button("https://90perc.hu/elofizetes.html", "🔄 Újra előfizetek")}
    `),
  });
}

// ── Új tippek értesítő ────────────────────────────────────────
// Indoklás e-mailben: HTML-escape, kattintható link, sortörés
function noteHtml(text) {
  const e = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const src = String(text || "").replace(/<br\s*\/?>/gi, "\n").trim();   // a régi, kézzel írt <br> is sortörés
  let out = "", last = 0;
  for (const m of src.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    let url = m[0];
    const trail = (url.match(/[.,;:!?)\]]+$/) || [""])[0];
    if (trail) url = url.slice(0, -trail.length);
    const href = /^https?:/i.test(url) ? url : "https://" + url;
    out += e(src.slice(last, m.index)) + `<a href="${e(href)}" style="color:#4fc3f7">${e(url)}</a>`;
    last = m.index + url.length;
  }
  return (out + e(src.slice(last))).replace(/\r?\n/g, "<br>");
}

async function sendNewTips(to, tips, combos, frees = [], opts = {}) {
  if (!tips.length && !combos.length && !frees.length) return;

  const freeRows = frees.map(t => {
    const note = (t.note || t.ai_note || "").trim();
    return `<tr>
      <td colspan="4" style="padding:8px 6px 2px;border-bottom:none;background:rgba(139,92,246,.08)">
        <span style="color:#c084fc;font-weight:700;font-size:12px">🆓 INGYENES TIPP</span>
        ${t.sportLabel && t.sportLabel.trim() !== "⚽" ? `<span style="color:#b39ddb;font-size:12px;margin-left:8px">${t.sportLabel}</span>` : ""}
        <span style="color:#e0e0e0;font-weight:600;margin-left:8px">${t.match}</span>
        <span style="color:#80cbc4;font-size:12px;margin-left:8px">${t.market || ''}</span>
        <span style="color:#e0e0e0;margin-left:8px">${t.pick}</span>
        <span style="color:#f59e0b;font-weight:700;margin-left:8px">@ ${t.odds}</span>
        ${t.commence ? `<span style="color:#546e7a;font-size:11px;margin-left:8px">🕐 ${t.commence}</span>` : ''}
      </td>
    </tr>
    ${note ? `<tr><td colspan="4" style="padding:2px 6px 8px;border-bottom:1px solid #2d1f4e;color:#c084fc;font-size:12px;line-height:1.5;background:rgba(139,92,246,.05)">${noteHtml(note)}</td></tr>` : '<tr><td colspan="4" style="border-bottom:1px solid #2d1f4e;background:rgba(139,92,246,.05)"></td></tr>'}`;
  }).join("");

  const tipRows = tips.map(t => {
    const note = (t.note || t.ai_note || "").trim();
    return `<tr>
      <td colspan="4" style="padding:8px 6px 2px;border-bottom:none">
        <div style="color:#ffcc80;font-size:11px;font-weight:700;margin-bottom:2px">${tiers.tierLabel(t)}</div>
        <span style="color:#e0e0e0;font-weight:600">${t.match}</span>
        <span style="color:#80cbc4;font-size:12px;margin-left:8px">${t.market}</span>
        <span style="color:#e0e0e0;margin-left:8px">${t.pick}</span>
        <span style="color:#f59e0b;font-weight:700;margin-left:8px">@ ${t.odds}</span>
        ${t.commence ? `<span style="color:#546e7a;font-size:11px;margin-left:8px">🕐 ${t.commence}</span>` : ''}
      </td>
    </tr>
    ${note ? `<tr><td colspan="4" style="padding:2px 6px 8px;border-bottom:1px solid #1e3a2f;color:#A0A0C0;font-size:12px;line-height:1.5">${noteHtml(note)}</td></tr>` : '<tr><td colspan="4" style="border-bottom:1px solid #1e3a2f"></td></tr>'}`;
  }).join("");

  const comboRows = combos.map(c =>
    `<tr>
      <td colspan="4" style="padding:8px 6px;border-bottom:1px solid #1e3a2f;color:#ffcc80">
        <b>${tiers.tierLabel(c)}</b> · ${c.legs.length} lábas kombi @ <b>${c.odds}</b>
        ${c.legs.map(l => `<div style="color:#cfd8dc;font-size:12px;margin-top:4px">• ${l.sportLabel && l.sportLabel.trim() !== "⚽" ? `<span style="color:#b39ddb">${l.sportLabel}</span> · ` : ""}${l.match}${l.commence ? ` <span style="color:#78909c">(${l.commence})</span>` : ""}<br>&nbsp;&nbsp;${l.market ? `<span style="color:#80cbc4">${l.market}:</span> ` : ""}<b>${l.pick}</b> @ ${l.odds}</div>`).join("")}
      </td>
    </tr>`
  ).join("");

  // Tárgy és cím dinamikusan
  const parts = [];
  if (tips.length)   parts.push(`${tips.length} új VIP tipp`);
  if (combos.length) parts.push(`${combos.length} kombi`);
  if (frees.length)  parts.push(`🆓 ingyenes tipp`);
  const subject = `⚽ ${parts.join(" + ")} – 90perc.hu`;
  const title   = parts.join(" + ");

  return send({
    to, bulk: true,
    subject,
    text: [...tips, ...frees].map(t => `${t.match}: ${t.pick} @ ${t.odds}`).join("\n"),
    html: shell(title, `
      <table style="width:100%;border-collapse:collapse;margin:10px 0">
        <thead>
          <tr style="color:#546e7a;font-size:11px;text-transform:uppercase">
            <th style="padding:6px;text-align:left;border-bottom:1px solid #1e3a2f">Meccs</th>
            <th style="padding:6px;text-align:left;border-bottom:1px solid #1e3a2f">Piac</th>
            <th style="padding:6px;text-align:left;border-bottom:1px solid #1e3a2f">Tipp</th>
            <th style="padding:6px;text-align:left;border-bottom:1px solid #1e3a2f">Odds</th>
          </tr>
        </thead>
        <tbody>${freeRows}${tipRows}${comboRows}</tbody>
      </table>
      ${button("https://90perc.hu/tippek.html", "⚽ Megnézem az összes tippet")}
      <p style="color:#546e7a;font-size:11px;margin:10px 0 0">A tippek kizárólag tájékoztató jellegűek. A fogadás pénzügyi veszteséggel járhat.</p>
    `),
  });
}

// ── Heti összefoglaló ─────────────────────────────────────────
// stats: weeklyStats() (server.js) – { from, to, total, vip, free, open }; mindegyik a statisztika
// oldal szabályaival (publikált, lezárt tippek, a meccs dátuma szerint).
async function sendWeeklySummary(to, stats) {
  const { total: T, vip, free } = stats;
  const sg = x => (x >= 0 ? "+" : "") + x.toFixed(2);
  const col = x => x >= 0 ? "#00e676" : "#ef4444";
  const hd = d => new Date(d + "T12:00:00Z").toLocaleDateString("hu-HU", { month: "short", day: "numeric" });
  const range = `${hd(stats.from)} – ${hd(stats.to)}`;
  const tile = (val, label, color = "#fff") => `<div style="background:#07111d;border-radius:8px;padding:14px;text-align:center">
          <div style="font-size:28px;font-weight:700;color:${color}">${val}</div>
          <div style="font-size:11px;color:#546e7a;margin-top:4px">${label}</div></div>`;
  const row = (name, x) => x.settled
    ? `<tr><td style="padding:6px 8px;color:#cfd8dc">${name}</td><td style="padding:6px 8px;text-align:center">${x.settled}</td>
         <td style="padding:6px 8px;text-align:center">${x.won} / ${x.lost}</td>
         <td style="padding:6px 8px;text-align:right;color:${col(x.profit)};font-weight:700">${sg(x.profit)}</td>
         <td style="padding:6px 8px;text-align:right;color:${col(x.profit)}">${x.roi >= 0 ? "+" : ""}${x.roi}%</td></tr>`
    : `<tr><td style="padding:6px 8px;color:#cfd8dc">${name}</td><td colspan="4" style="padding:6px 8px;color:#546e7a">nem volt lezárt tipp</td></tr>`;
  return send({
    to,
    subject: `📊 Heti összefoglaló (${range}) – 90perc.hu`,
    text: `Heti eredmények (${range}, a meccsek dátuma szerint):\nLezárt tippek: ${T.settled} (${T.won} nyert, ${T.lost} vesztett)\n` +
      `Profit: ${sg(T.profit)} egység | ROI: ${T.roi}% | Nyerési arány: ${T.winRate ?? "–"}%\n` +
      `VIP: ${vip.settled} tipp, ${sg(vip.profit)} egység · Free: ${free.settled} tipp, ${sg(free.profit)} egység`,
    html: shell("Heti összefoglaló", `
      <p style="color:#78909c;margin:0 0 14px">${range} meccsei – a publikált, lezárt tippek (single, kombi és free), ugyanazzal a számítással, mint a <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4">statisztika oldalon</a>:</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0">
        ${tile(T.settled, "Lezárt tipp")}
        ${tile((T.winRate ?? "–") + "%", "Nyerési arány", "#00e676")}
        ${tile(sg(T.profit), "Egységnyi profit", col(T.profit))}
        ${tile((T.roi >= 0 ? "+" : "") + T.roi + "%", "ROI", col(T.profit))}
      </div>
      <p style="color:#546e7a;font-size:12px;margin:8px 0">${T.won} nyert · ${T.lost} vesztett · ${T.halfWon + T.halfLost} fél · ${T.push} visszajár${stats.open ? ` · ${stats.open} tipp még nyitott (nincs benne)` : ""}</p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;color:#b0bec5;margin:10px 0">
        <tr style="color:#546e7a;font-size:11px"><td style="padding:4px 8px"></td><td style="padding:4px 8px;text-align:center">Tipp</td>
          <td style="padding:4px 8px;text-align:center">Nyert / veszt.</td><td style="padding:4px 8px;text-align:right">Profit</td><td style="padding:4px 8px;text-align:right">ROI</td></tr>
        ${row("💎 VIP", vip)}
        ${row("🆓 Free", free)}
      </table>
      ${button("https://90perc.hu/statisztika.html", "📊 Teljes track record")}
    `),
  });
}


// ── Előfizetés lemondva (de még aktív az időszak végéig) ─────
async function sendSubscriptionCancelled(to, activeUntil) {
  const dateStr = activeUntil
    ? new Date(activeUntil).toLocaleDateString("hu-HU", { year:"numeric", month:"long", day:"numeric" })
    : null;
  return send({
    to,
    subject: "Az előfizetésed lemondásra került – 90perc.hu",
    text: `Lemondtad a 90perc.hu előfizetésedet.${dateStr ? ` A hozzáférésed ${dateStr}-ig aktív marad.` : ""} Köszönjük, hogy velünk voltál!`,
    html: shell("Előfizetés lemondva", `
      <p style="line-height:1.7;margin:0 0 10px">Lemondtad a 90perc.hu előfizetésedet.</p>
      ${dateStr
        ? `<p style="line-height:1.7;margin:0 0 14px">Hozzáférésed még aktív marad <b style="color:#00e676">${dateStr}</b>-ig – addig továbbra is eléred az összes tippet és az elemzőt.</p>`
        : `<p style="line-height:1.7;margin:0 0 14px;color:#78909c">Hozzáférésed hamarosan megszűnik.</p>`
      }
      ${button("https://90perc.hu/elofizetes.html", "🔄 Újra előfizetek")}
      <p style="color:#78909c;font-size:12px;margin:14px 0 0">Köszönjük, hogy velünk voltál! A track record és a statisztika ezután is szabadon megtekinthető a <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4">Statisztika oldalon</a>.</p>
    `),
  });
}

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ── Előfizetés meghosszabbítva (kompenzáció, pl. tippmentes napok miatt) ──
// kind: "renewing" (Stripe-os, megújuló: a terhelés is később lesz) | "ending" (lemondott vagy kézi) | "trial"
async function sendSubscriptionExtended(to, days, newEnd, reason, kind = "ending") {
  const isTrial = kind === "trial";
  const dateStr = new Date(newEnd).toLocaleDateString("hu-HU", { timeZone: "Europe/Budapest", year:"numeric", month:"long", day:"numeric" });
  const what = isTrial ? "VIP próbaidődet" : "VIP előfizetésedet";
  const why  = reason ? `${reason.replace(/[.!\s]+$/, "")} – ezért ` : "";
  return send({
    to, bulk: true,
    subject: `🎁 +${days} nap VIP ajándékba – 90perc.hu`,
    text: `Üdv!\n\n${why}${days} nappal meghosszabbítottuk a ${what}, ajándékba.\nÚj lejárat: ${dateStr}.${kind !== "renewing" ? "" : "\nA következő terhelés is ennyivel később lesz, többet nem fizetsz érte."}\n\nhttps://90perc.hu/tippek.html`,
    html: shell(`+${days} nap VIP ajándékba 🎁`, `
      <p style="line-height:1.7;margin:0 0 10px">${reason ? esc(reason.replace(/[.!\s]+$/, "")) + " – ezért " : ""}<b>${days} nappal</b> meghosszabbítottuk a ${what}, ajándékba.</p>
      <p style="line-height:1.7;margin:0 0 14px">Új lejárat: <b style="color:#00e676">${dateStr}</b>${kind !== "renewing" ? "" : "<br><span style=\"color:#78909c;font-size:13px\">A következő terhelés is ennyivel később lesz – többet nem fizetsz érte.</span>"}</p>
      ${button("https://90perc.hu/tippek.html", "⚽ Megnézem a tippeket")}
    `),
  });
}

// ── Előfizetés lejárt (időszak vége, hozzáférés megszűnt) ────
async function sendSubscriptionExpired(to) {
  return send({
    to,
    subject: "Előfizetésed lejárt – 90perc.hu",
    text: `A 90perc.hu előfizetésed lejárt, hozzáférésed megszűnt. Ha folytatni szeretnéd, iratkozz fel újra: https://90perc.hu/elofizetes.html`,
    html: shell("Előfizetésed lejárt", `
      <p style="line-height:1.7;margin:0 0 10px">A 90perc.hu előfizetésed lejárt, és a hozzáférésed megszűnt.</p>
      <p style="line-height:1.7;margin:0 0 14px;color:#78909c">Ha újra szeretnél hozzáférni a napi tippekhez és az elemzőhöz, egyszerűen iratkozz fel újra az alábbi gombbal.</p>
      ${button("https://90perc.hu/elofizetes.html", "🔄 Újra előfizetek – 14 990 Ft/hó")}
      <p style="color:#78909c;font-size:12px;margin:14px 0 0">A track record és a statisztika ezután is szabadon megtekinthető a <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4">Statisztika oldalon</a>.</p>
    `),
  });
}

// ── VIP próbaidő ─────────────────────────────────────────────
const huLongDate = iso => new Date(iso).toLocaleDateString("hu-HU", { timeZone: "Europe/Budapest", month: "long", day: "numeric" });
// Eredmény-blokk az emlékeztetőbe / lejárati levélbe – CSAK pozitív eredményt mutatunk:
// 1) a próbaidő alatti VIP tippek eredménye, ha pozitív; 2) különben a hosszú távú track record,
// ha az pozitív; 3) különben semmit. (stats: { settled, won, lost, profit }, overall: { settled, profit, roi })
const sgn = x => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
function trialResults(stats, overall) {
  if (stats && stats.settled && stats.profit > 0) return {
    html: `A próbaidőd alatt lezárt VIP tippek: <b>${stats.settled}</b> db · ✅ ${stats.won} nyert · ❌ ${stats.lost} veszett<br>
       Eredmény: <b style="color:#00e676">${sgn(stats.profit)} egység</b> <span style="color:#78909c;font-size:12px">(1 egység = 1 tét)</span>`,
    text: `A próbaidőd alatt lezárt VIP tippek: ${stats.settled} db (${stats.won} nyert, ${stats.lost} veszett), eredmény: ${sgn(stats.profit)} egység.`,
  };
  if (overall && overall.settled && overall.profit > 0) return {
    html: `Hosszú távú eredményünk: <b>${overall.settled}</b> lezárt tipp · <b style="color:#00e676">${sgn(overall.profit)} egység</b>${overall.roi > 0 ? ` · ROI <b style="color:#00e676">+${overall.roi}%</b>` : ""}<br>
       <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4;font-size:12px">Minden tipp nyilvános – nézd meg a teljes track recordot</a>`,
    text: `Hosszú távú eredményünk: ${overall.settled} lezárt tipp, ${sgn(overall.profit)} egység${overall.roi > 0 ? ` (ROI +${overall.roi}%)` : ""} – https://90perc.hu/statisztika.html`,
  };
  return null;
}
const trialStatsHtml = (st, ov) => { const r = trialResults(st, ov); return r
  ? `<div style="background:#07111d;border:1px solid #1e3a2f;border-radius:8px;padding:12px 14px;margin:12px 0;font-size:14px;line-height:1.7">${r.html}</div>` : ""; };
const trialStatsText = (st, ov) => { const r = trialResults(st, ov); return r ? `\n${r.text}\n` : ""; };

async function sendTrialOffer(to, url, days, validDays = 7) {
  return send({
    to, bulk: true,
    subject: `🎁 ${days} nap VIP ajándékba – 90perc.hu`,
    text: `Üdv!\n\nAjándékba ${days} napos VIP próbaidőt kapsz a 90perc.hu-n: minden napi AI tippet és kombit látsz, és e-mailben is megkapod őket. Bankkártya nem kell, a próbaidő magától lejár.\n\nAktiválás egy kattintással (a ${days} nap az aktiváláskor indul, a link ${validDays} napig érvényes):\n${url}\n\nMinden tippünk eredménye nyilvános: https://90perc.hu/statisztika.html`,
    html: shell(`🎁 ${days} nap VIP ajándékba`, `
      <p style="line-height:1.7;margin:0 0 10px">Ajándékba <b>${days} napos VIP próbaidőt</b> kapsz: minden napi AI tippet és kombit látsz, és e-mailben is megkapod őket.</p>
      <p style="line-height:1.7;margin:0 0 6px;color:#78909c">Bankkártya nem kell, a próbaidő magától lejár. A ${days} nap az aktiváláskor indul – az aktiváló link ${validDays} napig érvényes.</p>
      ${button(url, `💎 Aktiválom a ${days} napot`)}
      <p style="color:#78909c;font-size:12px;margin:10px 0 0">Minden tippünk eredménye nyilvános, nem törlünk semmit: <a href="https://90perc.hu/statisztika.html" style="color:#80cbc4">track record</a>.</p>
    `),
  });
}

async function sendTrialReminder(to, endsAt, stats, overall) {
  const until = huLongDate(endsAt);
  return send({
    to, bulk: true,
    subject: "⏳ Holnap lejár a VIP próbaidőd – 90perc.hu",
    text: `Üdv!\n\nA VIP próbaidőd ${until}-ig tart.${trialStatsText(stats, overall)}\nHa továbbra is kérnéd a napi tippeket, itt fizethetsz elő (havonta lemondható):\nhttps://90perc.hu/elofizetes.html`,
    html: shell("⏳ Holnap lejár a VIP próbaidőd", `
      <p style="line-height:1.7;margin:0 0 6px">A VIP próbaidőd <b>${until}</b>-ig tart.</p>
      ${trialStatsHtml(stats, overall)}
      <p style="line-height:1.7;margin:0 0 6px">Ha továbbra is kérnéd a napi tippeket, fizess elő – havonta lemondható.</p>
      ${button("https://90perc.hu/elofizetes.html", "⭐ Előfizetek")}
    `),
  });
}

async function sendTrialExpired(to, stats, overall) {
  return send({
    to, bulk: true,
    subject: "Lejárt a VIP próbaidőd – 90perc.hu",
    text: `Üdv!\n\nLejárt a VIP próbaidőd.${trialStatsText(stats, overall)}\nAz ingyenes tippeket továbbra is látod. A VIP tippekhez itt fizethetsz elő (havonta lemondható):\nhttps://90perc.hu/elofizetes.html`,
    html: shell("Lejárt a VIP próbaidőd", `
      <p style="line-height:1.7;margin:0 0 6px">Köszönjük, hogy kipróbáltad a VIP tippeket!</p>
      ${trialStatsHtml(stats, overall)}
      <p style="line-height:1.7;margin:0 0 6px;color:#78909c">Az ingyenes tippeket és a track recordot továbbra is látod. A VIP tippekhez fizess elő – havonta lemondható.</p>
      ${button("https://90perc.hu/elofizetes.html", "⭐ Előfizetek")}
    `),
  });
}

module.exports = { send, sendTrialOffer, sendTrialReminder, sendTrialExpired, sendVerification, sendPasswordReset, sendPlanActivated, sendPlanCancelled, sendSubscriptionCancelled, sendSubscriptionExpired, sendSubscriptionExtended, sendNewTips, sendWeeklySummary, configured };
