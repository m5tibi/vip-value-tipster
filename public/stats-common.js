// ── Közös statisztika-szabály (tippek.html track record sáv, statisztika.html) ──
// UGYANEZ a szabály és kerekítés fut a szerveren is (server.js: isStatTip / statProfit,
// /api/public-stats), így minden kijelzés ugyanazt a számot mutatja.

var STAT_SETTLED = ['won', 'lost', 'push', 'half_won', 'half_lost'];

// Publikált (jóváhagyott), lezárt foci single, free és kombi tippek számítanak.
// A 🎉 buli szelvények NEM (saját összesítőjük van: statBuliTip).
function statTip(t) {
  if (t.type === 'value' || t.approved === false) return false;
  if (statIsBuli(t)) return false;
  if (STAT_SETTLED.indexOf(t.result) === -1) return false;
  return t.type === 'combo' || t.type === 'free' || /soccer|foci|⚽/i.test((t.sport || '') + ' ' + (t.sportLabel || ''));
}

// Tippszintek és tétek – UGYANAZ, mint a szerveren (lib/tiers.js)
var STAT_TIERS = {
  value:     { label: '💎 Value-tipp',    short: 'VALUE',      stake: 1,    combo: false },
  extra:     { label: '⭐ Extra tipp',     short: 'EXTRA',      stake: 0.5,  combo: false },
  kombi:     { label: '🎰 Napi VIP-kombi', short: 'NAPI KOMBI', stake: 0.5,  combo: true  },
  nagykombi: { label: '🎉 Nagy kombi',     short: 'NAGY KOMBI', stake: 0.25, combo: true  },
  buli:      { label: '🎉 Buli szelvény',  short: 'BULI',       stake: 0.1,  combo: true  }
};
var BULI_NOTE = '🎉 Buli szelvény – csak az izgalom kedvéért, nem számít bele a statisztikába';
function statIsFree(t) { return t.type === 'free' || (t.type === 'combo' && !!t.free); }
function statIsCombo(t) { return t.type === 'combo' || (Array.isArray(t.legs) && t.legs.length > 0); }
function statIsBuli(t) { return statIsCombo(t) && t.tier === 'buli'; }
// Lezárt, publikált buli szelvény (a külön buli-összesítőbe)
function statBuliTip(t) { return statIsBuli(t) && t.approved !== false && STAT_SETTLED.indexOf(t.result) !== -1; }
function statTierOf(t) {
  if (statIsBuli(t)) return 'buli';
  if (statIsFree(t)) return 'free';
  if (STAT_TIERS[t.tier] && STAT_TIERS[t.tier].combo === statIsCombo(t)) return t.tier;
  return statIsCombo(t) ? 'kombi' : 'value';
}
function statStake(t) {
  var s = parseFloat(t.stake);
  if (s > 0) return s;                 // a free tipp is megtartja a szintje tétjét
  if (statIsFree(t)) return 1;
  return STAT_TIERS[t.tier] ? STAT_TIERS[t.tier].stake : 1;
}
function statStakeLabel(s) { return String(+(+s).toFixed(2)).replace('.', ',') + ' egység'; }

// Tippenkénti profit egységben (a tipp tétjével szorozva), 2 tizedesre kerekítve
function statProfit(t) {
  return +(statUnitProfit(t) * statStake(t)).toFixed(2);
}
// 1 egység tétre számolt profit
function statUnitProfit(t) {
  if (t.type === 'combo') {
    if (['won', 'lost', 'push'].indexOf(t.result) === -1) return 0;
    var payout = (typeof t.comboPayout === 'number' && t.comboPayout > 0)
      ? t.comboPayout
      : (t.result === 'won' ? (parseFloat(t.odds) || 0) : t.result === 'push' ? 1 : 0);
    return +(payout - 1).toFixed(2);
  }
  var o = parseFloat(t.odds) || 1;
  if (t.result === 'won')       return +(o - 1).toFixed(2);
  if (t.result === 'lost')      return -1;
  if (t.result === 'half_won')  return +((o - 1) / 2).toFixed(2);
  if (t.result === 'half_lost') return -0.5;
  return 0;
}

// Nyerési arány (push és fél-eredmény súlyozva), profit, ROI
function statCalc(tips) {
  var settled = tips.filter(function (t) { return STAT_SETTLED.indexOf(t.result) !== -1; });
  var cnt = function (r) { return settled.filter(function (t) { return t.result === r; }).length; };
  var won = cnt('won'), lost = cnt('lost'), halfWon = cnt('half_won'), halfLost = cnt('half_lost');
  var decN = won + lost + halfWon + halfLost;
  var winRate = decN ? (((won + halfWon * 0.5) / decN) * 100).toFixed(1) : null;
  var profit = settled.reduce(function (sum, t) { return sum + statProfit(t); }, 0);
  var staked = settled.reduce(function (sum, t) { return sum + statStake(t); }, 0);
  var roi = staked ? ((profit / staked) * 100).toFixed(1) : null;
  return { settled: settled.length, winRate: winRate, profit: parseFloat(profit.toFixed(2)), roi: roi };
}

// Melyik hónaphoz tartozik egy dátum ("2026. 7. 30. …", "2026-07-30…", "09. 17. 21:00")
function statYearMonth(dateStr) {
  if (!dateStr) return null;
  var s = String(dateStr);
  var iso = s.match(/^(\d{4})-(\d{2})/);
  if (iso) return iso[1] + '-' + iso[2];
  var hu = s.match(/^(\d{4})\.\s*(\d{1,2})\./);
  if (hu) return hu[1] + '-' + ('0' + hu[2]).slice(-2);
  var cm = s.match(/^(\d{2})\.\s*(\d{2})/);
  if (cm) return new Date().getFullYear() + '-' + ('0' + (+cm[1])).slice(-2);
  var d = new Date(s);
  if (!isNaN(d.getTime())) return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  return null;
}
// Egy tipp napja ("YYYY-MM-DD") és hónapja ("YYYY-MM") a MECCS dátuma szerint (nem a felvételé):
// a szeptember 30-án felvett, október 1-jei meccsre szóló tipp októberbe tartozik – ugyanígy
// csoportosít az Előzmények fül és a napi Telegram-összesítő is. A kezdési idő ("10. 01. 20:45")
// évet nem tartalmaz: az évet a felvétel dátumából vesszük (decemberben felvett januári meccs → +1 év).
// Kombinál az utolsó láb meccsnapja számít. Ha nincs kezdési idő, a felvétel napja.
function statAddedDay(t) {
  var s = String(t.addedAt || '');
  var p = function (n) { return ('0' + n).slice(-2); };
  var hu = s.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
  if (hu) return hu[1] + '-' + p(hu[2]) + '-' + p(hu[3]);
  var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[1] + '-' + iso[2] + '-' + iso[3];
  var d = new Date(s);
  if (s && !isNaN(d.getTime())) return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  return null;
}
function statCommenceDay(commence, addedDay) {
  var cm = String(commence || '').match(/^(\d{1,2})\.\s*(\d{1,2})/);
  if (!cm) return null;
  var p = function (n) { return ('0' + n).slice(-2); };
  var mo = +cm[1], dy = +cm[2];
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return null;
  var year = addedDay ? +addedDay.slice(0, 4) : new Date().getFullYear();
  var addedMo = addedDay ? +addedDay.slice(5, 7) : mo;
  if (mo < addedMo - 6) year++;            // pl. decemberben felvett januári meccs
  else if (mo > addedMo + 6) year--;       // pl. januárban felvett, decemberi (régi) meccs
  return year + '-' + p(mo) + '-' + p(dy);
}
function statTipDay(t) {
  var added = statAddedDay(t);
  var day = null;
  if (t.type === 'combo' && Array.isArray(t.legs) && t.legs.length) {
    t.legs.forEach(function (l) {
      var d = statCommenceDay(l.commence, added);
      if (d && (!day || d > day)) day = d;
    });
  }
  if (!day) day = statCommenceDay(t.commence, added);
  return day || added;
}
function statTipMonth(t) {
  var d = statTipDay(t);
  return d ? d.slice(0, 7) : statYearMonth(t.addedAt || t.commence);
}
