// ── Mentés a Supabase Storage-ba ─────────────────────────────
// A DATA_DIR minden .json fájlját (tippek: history.json, tagok: users.json, próbaidők, elemző
// előzmények stb.) egyetlen tömörített csomagba teszi, és feltölti egy PRIVÁT Supabase
// tárolóba (bucket):
//   napi/YYYY-MM-DD.json.gz  – a napi teljes mentés (BACKUP_KEEP_DAYS napig marad meg)
//   latest/history.json      – a tippek legfrissebb másolata, tömörítetlenül (gyors letöltéshez)
// Környezeti változók: SUPABASE_URL, SUPABASE_SERVICE_KEY (service_role kulcs),
// opcionálisan SUPABASE_BACKUP_BUCKET (alap: 90perc-backup), BACKUP_KEEP_DAYS (alap: 30).
const fs    = require("fs");
const path  = require("path");
const zlib  = require("zlib");
const fetch = require("node-fetch");

const DATA_DIR  = () => process.env.DATA_DIR || "/data";
const BASE      = () => String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const KEY       = () => process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const BUCKET    = () => process.env.SUPABASE_BACKUP_BUCKET || "90perc-backup";
const KEEP_DAYS = () => Math.max(1, parseInt(process.env.BACKUP_KEEP_DAYS, 10) || 30);
const MAX_FILE  = 40 * 1024 * 1024;              // ennél nagyobb fájlt kihagyunk (Supabase: 50 MB / feltöltés)

const configured = () => !!(BASE() && KEY());
const huDay = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });

let lastResult = null;                           // { ok, at, name, files, bytes, error }
let running = false;

async function sb(method, p, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const r = await fetch(`${BASE()}/storage/v1/${p}`, {
    method,
    headers: { Authorization: `Bearer ${KEY()}`, apikey: KEY(),
               ...(body !== undefined && !isBuf ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : isBuf ? body : JSON.stringify(body),
    timeout: 60000,
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { ok: r.ok, status: r.status, data };
}
const errText = res => `HTTP ${res.status}: ${typeof res.data === "string" ? res.data : (res.data?.message || res.data?.error || JSON.stringify(res.data))}`.slice(0, 300);

async function ensureBucket() {
  const g = await sb("GET", `bucket/${encodeURIComponent(BUCKET())}`);
  if (g.ok) return;
  const c = await sb("POST", "bucket", { id: BUCKET(), name: BUCKET(), public: false });
  if (!c.ok && !/exist/i.test(JSON.stringify(c.data))) throw new Error(`Tároló létrehozása sikertelen – ${errText(c)}`);
}

async function upload(objPath, buf, contentType) {
  const res = await sb("POST", `object/${encodeURIComponent(BUCKET())}/${objPath}`, buf,
    { "Content-Type": contentType, "x-upsert": "true" });
  if (!res.ok) throw new Error(`Feltöltés sikertelen (${objPath}) – ${errText(res)}`);
}

/** A DATA_DIR .json fájljai egy csomagban: { createdAt, files: { név: tartalom } } */
function collect() {
  const dir = DATA_DIR(), files = {}, skipped = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    const f = path.join(dir, name);
    let st; try { st = fs.statSync(f); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_FILE) { skipped.push(name); continue; }
    files[name] = fs.readFileSync(f, "utf8");
  }
  return { createdAt: new Date().toISOString(), dataDir: dir, files, skipped };
}

/** A KEEP_DAYS napnál régebbi napi mentések törlése. */
async function prune() {
  const l = await sb("POST", `object/list/${encodeURIComponent(BUCKET())}`,
    { prefix: "napi", limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } });
  if (!l.ok || !Array.isArray(l.data)) return 0;
  const cutoff = huDay(new Date(Date.now() - KEEP_DAYS() * 86400000));
  const old = l.data.map(o => o.name).filter(n => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(n) && n.slice(0, 10) < cutoff);
  if (!old.length) return 0;
  const d = await sb("DELETE", `object/${encodeURIComponent(BUCKET())}`, { prefixes: old.map(n => `napi/${n}`) });
  return d.ok ? old.length : 0;
}

/** Mentés most. Visszaad: { ok, name, files, bytes, pruned } vagy hibánál kivételt dob. */
async function runBackup() {
  if (!configured()) throw new Error("Nincs beállítva a SUPABASE_URL és a SUPABASE_SERVICE_KEY környezeti változó.");
  if (running) throw new Error("Már fut egy mentés.");
  running = true;
  try {
    await ensureBucket();
    const bundle = collect();
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(bundle)), { level: 9 });
    const name = `napi/${huDay()}.json.gz`;
    await upload(name, gz, "application/gzip");
    if (bundle.files["history.json"] != null)
      await upload("latest/history.json", Buffer.from(bundle.files["history.json"]), "application/json");
    let pruned = 0; try { pruned = await prune(); } catch (e) { /* a törlés hibája nem rontja el a mentést */ }
    lastResult = { ok: true, at: new Date().toISOString(), name, files: Object.keys(bundle.files).length,
                   bytes: gz.length, skipped: bundle.skipped, pruned };
    return lastResult;
  } catch (e) {
    lastResult = { ok: false, at: new Date().toISOString(), error: e.message };
    throw e;
  } finally {
    running = false;
  }
}

/** A tárolóban lévő mentések listája (legújabb elöl). */
async function listBackups() {
  if (!configured()) return [];
  const l = await sb("POST", `object/list/${encodeURIComponent(BUCKET())}`,
    { prefix: "napi", limit: 1000, offset: 0, sortBy: { column: "name", order: "desc" } });
  if (!l.ok) throw new Error(errText(l));
  return (Array.isArray(l.data) ? l.data : []).filter(o => o.name && o.name.endsWith(".json.gz"))
    .map(o => ({ name: `napi/${o.name}`, size: o.metadata?.size ?? null, updatedAt: o.updated_at || o.created_at || null }));
}

module.exports = { runBackup, listBackups, collect, configured, status: () => ({ configured: configured(), bucket: BUCKET(), keepDays: KEEP_DAYS(), running, last: lastResult }) };
