// Visszaállítás egy Supabase-mentésből (lib/backup.js csomag) a DATA_DIR-be.
// Használat (Render Shell-ben):
//   node scripts/restore-backup.js                     – a tárolóban lévő mentések listája
//   node scripts/restore-backup.js 2026-12-30          – az adott napi mentés kiírása (csak megmutatja)
//   node scripts/restore-backup.js 2026-12-30 --write  – visszaírja a fájlokat (a meglévőket .bak-ba menti)
// Visszaírás után a szolgáltatást újra kell indítani (Render: Manual Deploy / Restart), mert a
// szerver induláskor olvassa be az adatokat.
const fs = require("fs"), path = require("path"), zlib = require("zlib"), fetch = require("node-fetch");
const backup = require("../lib/backup");

(async () => {
  const [day, flag] = process.argv.slice(2);
  if (!backup.configured()) throw new Error("SUPABASE_URL és SUPABASE_SERVICE_KEY kell.");
  const { bucket } = backup.status();
  if (!day) {
    for (const b of await backup.listBackups()) console.log(b.name, b.size != null ? `${(b.size / 1024).toFixed(0)} KB` : "");
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("A dátum formája: ÉÉÉÉ-HH-NN");
  const base = String(process.env.SUPABASE_URL).replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}/napi/${day}.json.gz`,
    { headers: { Authorization: `Bearer ${key}`, apikey: key } });
  if (!r.ok) throw new Error(`Letöltés sikertelen: HTTP ${r.status} ${await r.text()}`);
  const bundle = JSON.parse(zlib.gunzipSync(await r.buffer()).toString("utf8"));
  const dir = process.env.DATA_DIR || "/data";
  console.log(`Mentés: ${bundle.createdAt}, ${Object.keys(bundle.files).length} fájl → ${dir}`);
  for (const [name, content] of Object.entries(bundle.files)) {
    if (name.includes("/") || name.includes("..")) continue;
    const f = path.join(dir, name);
    console.log(`  ${name} (${(Buffer.byteLength(content) / 1024).toFixed(0)} KB)${fs.existsSync(f) ? " – felülírná a meglévőt" : ""}`);
    if (flag === "--write") {
      if (fs.existsSync(f)) fs.copyFileSync(f, f + ".bak");
      fs.writeFileSync(f, content);
    }
  }
  console.log(flag === "--write" ? "Kész. Indítsd újra a szolgáltatást!" : "Csak megmutattam. Visszaíráshoz: --write");
})().catch(e => { console.error("Hiba:", e.message); process.exit(1); });
