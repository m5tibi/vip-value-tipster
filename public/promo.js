/* Akciós sáv – a /api/promo alapján jelenik meg, visszaszámlálóval. Két fajta akció van:
 *  - kind "discount" (Black November): százalékos kedvezmény az első hónapokra, áthúzott árral;
 *  - kind "bonus" (Év végi akció): 1 hónap áráért 2 hónap – az ár nem változik, csak a szöveg.
 * Beillesztés: <script src="/promo.js" defer></script>. Ha nincs aktív akció, nem csinál semmit.
 * Az előfizetés oldalon (elofizetes.html) az árat is átírja: áthúzott alapár + akciós ár. */
(function () {
  const lang = () => (window.getLang ? window.getLang() : 'hu');
  const fmt  = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const TXT = {
    hu: {
      bar:   (p) => `🖤 <b>BLACK NOVEMBER</b> – az első ${p.months} hónap <b>−${p.percentOff}%</b>: <b>${fmt(p.promoPrice)} Ft/hó</b>`,
      cta:   'Előfizetek →',
      left:  'Még',
      d: 'nap', h: 'óra', m: 'perc',
      sub:   (p) => `Az első ${p.months} hónapban ${fmt(p.promoPrice)} Ft/hó, utána ${fmt(p.basePrice)} Ft/hó – bármikor lemondható.`,
      badge: (p) => `🖤 BLACK NOVEMBER · −${p.percentOff}%`,
      ends:  'Az akció vége:',
      bBar:   (p) => `🎁 <b>ÉV VÉGI AKCIÓ</b> – fizess elő most, és <b>1 hónap áráért 2 hónap VIP</b>-et kapsz!`,
      bSub:   (p) => `Most 1 hónap áráért 2 hónap VIP: a második hónap ajándék, a következő terhelés csak 2 hónap múlva jön. Utána ${fmt(p.basePrice)} Ft/hó, bármikor lemondható.`,
      bBadge: () => `🎁 ÉV VÉGI AKCIÓ · 2 HÓNAP AZ 1 ÁRÁÉRT`,
      pTag:   'ÉV VÉGI AKCIÓ',
      pTitle: '2 HÓNAP VIP',
      pSub:   'az 1 hónap áráért!',
      pList:  ['Napi VIP-tippek és kombik', 'Telegram-értesítő minden tippnél', 'A második hónap ajándék'],
      pCta:   'Kérem az akciót →',
      pLater: 'Most nem',
      pEnds:  'Csak december 31. 23:59-ig!',
    },
    en: {
      bar:   (p) => `🖤 <b>BLACK NOVEMBER</b> – first ${p.months} months <b>−${p.percentOff}%</b>: <b>${fmt(p.promoPrice)} HUF/mo</b>`,
      cta:   'Subscribe →',
      left:  '',
      d: 'd', h: 'h', m: 'min',
      sub:   (p) => `${fmt(p.promoPrice)} HUF/mo for the first ${p.months} months, then ${fmt(p.basePrice)} HUF/mo – cancel anytime.`,
      badge: (p) => `🖤 BLACK NOVEMBER · −${p.percentOff}%`,
      ends:  'Offer ends:',
      bBar:   (p) => `🎁 <b>YEAR-END OFFER</b> – subscribe now and get <b>2 months of VIP for the price of 1</b>!`,
      bSub:   (p) => `2 months of VIP for the price of 1: the second month is free, the next charge comes only after 2 months. Then ${fmt(p.basePrice)} HUF/mo, cancel anytime.`,
      bBadge: () => `🎁 YEAR-END OFFER · 2 MONTHS FOR 1`,
      pTag:   'YEAR-END OFFER',
      pTitle: '2 MONTHS VIP',
      pSub:   'for the price of 1!',
      pList:  ['Daily VIP tips and combos', 'Telegram alert for every tip', 'The second month is free'],
      pCta:   'Get the offer →',
      pLater: 'Not now',
      pEnds:  'Only until 31 December 23:59!',
    },
  };
  const isBonus = p => p && p.kind === 'bonus';
  const T = () => TXT[lang()] || TXT.hu;

  function remaining(endsAt) {
    const ms = new Date(endsAt).getTime() - Date.now();
    if (ms <= 0) return null;
    const d = Math.floor(ms / 86400000), h = Math.floor(ms / 3600000) % 24, m = Math.floor(ms / 60000) % 60;
    const t = T();
    return `${t.left ? t.left + ' ' : ''}${d ? d + ' ' + t.d + ' ' : ''}${h} ${t.h} ${m} ${t.m}`;
  }

  function injectStyles() {
    const css = `
      #promo-bar{position:relative;z-index:50;background:linear-gradient(90deg,#000,#1b1b1b 50%,#000);
        border-bottom:1px solid #00e676;color:#f2f2f2;font:500 13px/1.4 Inter,system-ui,sans-serif;
        padding:9px 16px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;justify-content:center;text-align:center}
      #promo-bar b{color:#00e676}
      #promo-bar .pb-time{color:#9fb3c8;font-variant-numeric:tabular-nums}
      #promo-bar a{background:#00e676;color:#060e1b;font-weight:700;text-decoration:none;
        padding:5px 12px;border-radius:6px;white-space:nowrap}
      .promo-old{font-size:20px;color:#5d7a96;text-decoration:line-through;margin-right:4px}
      .promo-badge{display:inline-block;background:#000;color:#00e676;border:1px solid #00e676;
        font-size:11px;font-weight:700;letter-spacing:1.5px;padding:4px 10px;border-radius:999px;margin-bottom:14px}
      .promo-ends{font-size:12px;color:#9fb3c8;margin:-18px 0 22px;text-align:center}
      #promo-bar.pb-bottom{position:fixed;left:0;right:0;bottom:0;border-bottom:none;border-top:1px solid #00e676;box-shadow:0 -6px 20px rgba(0,0,0,.5)}`;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  }

  function renderBar(p) {
    if (document.getElementById('promo-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'promo-bar';
    const onPricing = /elofizetes\.html$/.test(location.pathname);
    bar.innerHTML = `<span>${isBonus(p) ? T().bBar(p) : T().bar(p)}</span><span class="pb-time"></span>` +
      (onPricing ? '' : `<a href="/elofizetes.html">${T().cta}</a>`);
    // Ha az oldal navigációja fix/ragadós, a sáv a képernyő aljára kerül (különben a nav eltakarná)
    const nav = document.querySelector('nav');
    const navPos = nav ? getComputedStyle(nav).position : '';
    if (navPos === 'fixed' || navPos === 'sticky') {
      bar.classList.add('pb-bottom');
      document.body.appendChild(bar);
      document.body.style.paddingBottom = (bar.offsetHeight + 4) + 'px';
    } else {
      document.body.insertBefore(bar, document.body.firstChild);
    }
    const tick = () => {
      const r = remaining(p.endsAt);
      if (!r) { bar.remove(); return; }
      bar.querySelector('.pb-time').textContent = '⏳ ' + r;
    };
    tick(); setInterval(tick, 30000);
  }

  function renderPricing(p) {
    const amount = document.querySelector('.plan-price .amount');
    if (!amount || amount.dataset.promo) return;
    amount.dataset.promo = '1';
    if (!isBonus(p)) {
      const old = document.createElement('span');
      old.className = 'promo-old'; old.textContent = fmt(p.basePrice);
      amount.parentNode.insertBefore(old, amount);
      amount.textContent = fmt(p.promoPrice);
    }
    const sub = document.querySelector('.plan-sub');
    if (sub) { sub.removeAttribute('data-i18n'); sub.textContent = isBonus(p) ? T().bSub(p) : T().sub(p); }
    const card = document.querySelector('.plan-card');
    if (card) {
      const badge = document.createElement('div');
      badge.className = 'promo-badge'; badge.textContent = isBonus(p) ? T().bBadge(p) : T().badge(p);
      card.insertBefore(badge, card.firstChild);
    }
    const subLine = document.querySelector('.pricing-wrap .sub');
    if (subLine) {
      const ends = document.createElement('p');
      ends.className = 'promo-ends';
      ends.textContent = `${T().ends} ${new Date(p.endsAt).toLocaleString(lang() === 'en' ? 'en-GB' : 'hu-HU',
        { timeZone: 'Europe/Budapest', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
      subLine.after(ends);
    }
  }

  // Felugró ablak (csak a bónuszakciónál): a hirdetésből érkezők azonnal lássák.
  // Az előfizetés oldalon nem jelenik meg (ott a jelvény és a szöveg van). Bezárás után 12 óráig nem jön elő újra,
  // kivéve ha a link ?akcio=1 paramétert tartalmaz (pl. Facebook-hirdetés).
  const POP_KEY = 'promoPopupClosed';
  function popupAllowed() {
    if (/elofizetes\.html$/.test(location.pathname)) return false;
    if (/[?&]akcio=1\b/.test(location.search)) return true;
    try { const t = +localStorage.getItem(POP_KEY) || 0; return Date.now() - t > 12 * 3600000; } catch (e) { return true; }
  }
  function renderPopup(p) {
    if (document.getElementById('promo-pop')) return;
    const t = T();
    const css = `
      #promo-pop{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:18px;
        font-family:Inter,system-ui,sans-serif;animation:ppIn .25s ease-out}
      @keyframes ppIn{from{opacity:0}to{opacity:1}}
      #promo-pop .pp-box{position:relative;max-width:400px;width:100%;text-align:center;color:#fff;border-radius:18px;padding:28px 24px 22px;
        background:radial-gradient(ellipse at 50% 0%,#14402e,#081a14 60%,#050c0a);border:2px solid #00e676;box-shadow:0 20px 60px rgba(0,0,0,.6)}
      #promo-pop .pp-x{position:absolute;top:8px;right:12px;background:none;border:none;color:#9fb3c8;font-size:26px;cursor:pointer;line-height:1}
      #promo-pop .pp-tag{display:inline-block;background:#00e676;color:#04140c;font-weight:900;letter-spacing:2px;font-size:13px;padding:5px 14px;transform:skew(-8deg)}
      #promo-pop .pp-gift{font-size:56px;margin:10px 0 2px}
      #promo-pop .pp-title{font-size:42px;font-weight:900;line-height:1;background:linear-gradient(180deg,#fff7c2,#ffd54f 45%,#ffb300);
        -webkit-background-clip:text;background-clip:text;color:transparent}
      #promo-pop .pp-sub{font-size:20px;font-weight:800;margin-top:4px}
      #promo-pop ul{list-style:none;text-align:left;margin:16px auto 0;max-width:290px;font-size:14px;line-height:1.9;color:#dfe7ee}
      #promo-pop li::before{content:'✓';color:#00e676;font-weight:900;margin-right:8px}
      #promo-pop .pp-ends{display:inline-block;margin-top:14px;border:2px solid #ffd54f;color:#ffd54f;border-radius:10px;padding:6px 12px;font-weight:800;font-size:13px}
      #promo-pop .pp-cta{display:block;margin-top:16px;background:#00e676;color:#04140c;font-weight:900;font-size:16px;text-decoration:none;padding:13px;border-radius:10px}
      #promo-pop .pp-later{margin-top:10px;background:none;border:none;color:#78909c;font-size:13px;cursor:pointer}`;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const pop = document.createElement('div');
    pop.id = 'promo-pop';
    pop.setAttribute('role', 'dialog');
    pop.innerHTML = `<div class="pp-box">
        <button class="pp-x" aria-label="Bezárás">×</button>
        <div class="pp-tag">${t.pTag}</div>
        <div class="pp-gift">🎁</div>
        <div class="pp-title">${t.pTitle}</div>
        <div class="pp-sub">${t.pSub}</div>
        <ul>${t.pList.map(x => `<li>${x}</li>`).join('')}</ul>
        <div class="pp-ends">⏳ ${t.pEnds}</div>
        <a class="pp-cta" href="/elofizetes.html?akcio=1">${t.pCta}</a>
        <button class="pp-later">${t.pLater}</button>
      </div>`;
    const close = () => { pop.remove(); try { localStorage.setItem(POP_KEY, String(Date.now())); } catch (e) {} };
    pop.querySelector('.pp-x').onclick = close;
    pop.querySelector('.pp-later').onclick = close;
    pop.addEventListener('click', e => { if (e.target === pop) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    document.body.appendChild(pop);
  }

  async function init() {
    let p;
    try { const r = await fetch('/api/promo'); if (!r.ok) return; p = await r.json(); } catch (e) { return; }
    if (!p || !p.active || !remaining(p.endsAt)) return;
    injectStyles();
    renderBar(p);
    renderPricing(p);
    if (isBonus(p) && popupAllowed()) {
      // Fizető előfizetőnek és adminnak nem ugrik fel (nekik nem szól az akció)
      let me = null;
      try { const r = await fetch('/api/auth/me'); if (r.ok) me = await r.json(); } catch (e) {}
      const payer = me && (me.isAdmin || (me.user && me.user.plan === 'pro'));
      if (!payer) setTimeout(() => renderPopup(p), /[?&]akcio=1\b/.test(location.search) ? 300 : 1500);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
