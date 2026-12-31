// Ismétlődés-szűrés a kombikban (🎰 napi kombi és 🎉 buli szelvény): ugyanaz a választás
// (meccs + piac + tipp) nem szerepelhet két nyitott kombiban, és egy kombin belül sem kétszer.
// Single tipp lehet láb (az nem számít ismétlődésnek).
const normKey = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9.+-]/g, "");
const legKey = l => `${normKey(l.match)}|${normKey(l.market)}|${normKey(l.pick)}`;

/** Az ismétlődő lábak leírása. openCombos: a többi nyitott kombi; label(c): a kombi neve az üzenetben. */
function findDuplicates(legs, openCombos, label = c => "másik kombi") {
  const seen = new Set(), dup = [];
  for (const l of legs) {
    const k = legKey(l);
    if (seen.has(k)) dup.push(`${l.match} – ${l.pick} (ebben a kombiban kétszer)`);
    seen.add(k);
  }
  for (const l of legs) {
    const other = openCombos.find(c => (c.legs || []).some(x => legKey(x) === legKey(l)));
    if (other) dup.push(`${l.match} – ${l.pick} (már szerepel: ${label(other)}, össz odds ${other.odds})`);
  }
  return dup;
}

module.exports = { legKey, findDuplicates };
