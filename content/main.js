// Main-world content script. Runs before page scripts (document_start).
// Job 1: fake portal ad SDKs.
// Job 2: daily reset — time travel + hide daily/claim state from storage reads.
(() => {
  'use strict';

  const cfg = { ads: true, daily: true, dayBoost: 0 };

  // Sync seed: popup / previous message writes this before reload, so the boosted clock is
  // live at document_start before the page reads the time. Message below keeps it updated.
  try {
    const seed = Math.floor(Number(sessionStorage.getItem('__spiritBoost')));
    if (isFinite(seed) && seed > 0) cfg.dayBoost = seed;
  } catch (e) {}

  // Keys that look like daily-claim state.
  const DAILY_KEY_RE = /(daily|claim|offer|streak|checkin|check_in|cooldown|nextclaim|next_claim|lastclaim|last_claim|lastreward|last_reward|rewardtime|reward_time|reset_?time|resettime|last_?reset|lastreset|last_?daily|lastdaily|last_?offer|lastoffer|next_?claim|nextclaim|claim_?time|claimtime|last_?played|lastplayed|consecutive)/i;

  // ---------- Settings channel (fed by bridge.js) ----------
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__spiritCfg === undefined) return;
    const next = e.data.__spiritCfg;
    cfg.ads = next.ads !== false;
    cfg.daily = next.daily !== false;
    cfg.dayBoost = Math.max(0, Math.floor(Number(next.dayBoost) || 0));
    try { sessionStorage.setItem('__spiritBoost', String(cfg.dayBoost)); } catch (e) {}
    const want = computeOffset();
    if (want !== offset) offset = want;
  }, true);

  // ---------- Daily reset time travel ----------
  const RealDate = Date;
  let offset = computeOffset();

  function computeOffset() {
    if (!cfg.daily) return 0;
    const now = new RealDate();
    // unmatched-ego's daily cycle flips at local noon (countdown = noon - now), not midnight.
    // Land just past noon; midnight would fall inside the still-claimed morning cycle.
    const noon = new RealDate(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 5).getTime();
    const nextNoon = noon > RealDate.now() ? noon : noon + 86400000;
    // +2 days base breaks "24h since last claim" checks; RESET DAILY NOW adds dayBoost
    // so each press jumps into a fresh noon-to-noon cycle even if the save can't be wiped.
    return (nextNoon + (2 + cfg.dayBoost) * 86400000) - RealDate.now();
  }

  let dateCalls = 0;
  const now = () => { dateCalls++; return RealDate.now() + offset; };

  const FakeDate = new Proxy(RealDate, {
    construct(target, args) {
      return args.length ? new RealDate(...args) : new RealDate(now());
    },
    apply() {
      return new RealDate(now()).toString();
    },
    get(target, prop) {
      if (prop === 'now') return () => now();
      if (prop === 'parse') return (s) => RealDate.parse(s);
      if (prop === 'UTC') return (...a) => RealDate.UTC(...a);
      return Reflect.get(target, prop, target);
    },
  });

  window.Date = FakeDate;
  window.__dailyReset = {
    get offset() { return offset; },
    get enabled() { return cfg.daily; },
    get dayBoost() { return cfg.dayBoost; },
    get dateCalls() { return dateCalls; },
    fakeNow() { return new RealDate(now()); },
  };

  // ---------- Daily state hiding ----------
  // Removes daily-looking fields from plain objects, recursively.
  function stripDailyFields(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 5) return false;
    let changed = false;
    if (Array.isArray(obj)) {
      for (const v of obj) if (stripDailyFields(v, depth + 1)) changed = true;
      return changed;
    }
    for (const k of Object.keys(obj)) {
      if (DAILY_KEY_RE.test(k)) {
        try { delete obj[k]; changed = true; } catch (e) {}
      } else if (obj[k] && typeof obj[k] === 'object') {
        if (stripDailyFields(obj[k], depth + 1)) changed = true;
      }
    }
    return changed;
  }

  // Given a stored value, return a "never claimed" view of it.
  function sanitizeRead(raw) {
    if (raw == null) return raw;
    if (typeof raw === 'string') {
      const t = raw.trim();
      if (t.length > 1 && (t[0] === '{' || t[0] === '[')) {
        try {
          const obj = JSON.parse(raw);
          if (stripDailyFields(obj, 0)) return JSON.stringify(obj);
        } catch (e) {}
      }
      return raw;
    }
    if (typeof raw === 'object') {
      stripDailyFields(raw, 0);
      return raw;
    }
    return raw;
  }

  // Wrap localStorage/sessionStorage reads: daily keys look unset, JSON saves lose their daily fields.
  try {
    const sp = Storage.prototype;
    const origGet = sp.getItem;
    sp.getItem = function (k) {
      const raw = origGet.call(this, k);
      if (!cfg.daily || raw == null) return raw;
      try {
        if (DAILY_KEY_RE.test(String(k))) return null;
        return sanitizeRead(raw);
      } catch (e) { return raw; }
    };
  } catch (e) {}

  // CrazyGames cloud data store, if the SDK exposes SDK.data.
  function patchCrazyData(data) {
    if (!data || typeof data !== 'object') return;
    const origGet = typeof data.getItem === 'function' ? data.getItem.bind(data) : null;
    const origSet = typeof data.setItem === 'function' ? data.setItem.bind(data) : null;

    if (origGet) {
      hookMethod(data, 'getItem', function (k) {
        if (cfg.daily && DAILY_KEY_RE.test(String(k))) {
          const r = origGet(k);
          return (r && typeof r.then === 'function') ? r.then(() => null) : null;
        }
        const r = origGet(k);
        if (!cfg.daily) return r;
        if (r && typeof r.then === 'function') return r.then((v) => sanitizeRead(v));
        return sanitizeRead(r);
      });
    }
    if (origSet) {
      hookMethod(data, 'setItem', function (k, v) {
        if (cfg.daily && DAILY_KEY_RE.test(String(k))) {
          const r = origSet(k, '');
          return r;
        }
        return origSet(k, v);
      });
    }
  }

  // ---------- Ad SDK stubs ----------
  const patched = new WeakSet();
  const noop = () => {};
  const ok = () => Promise.resolve(true);

  function hookMethod(obj, key, value) {
    if (!obj) return;
    try {
      Object.defineProperty(obj, key, { configurable: true, writable: true, enumerable: true, value });
    } catch (e) {
      try { obj[key] = value; } catch (e2) {}
    }
  }

  // Poki — the core script ends with `window.PokiSDK[k] = real[k]`, overwriting plain
  // methods. Lock ours behind no-op setters so core's assignments are swallowed.
  const POKI_STUBS = {
    init: () => Promise.resolve(),
    gameLoadingFinished: noop,
    gameLoadingProgress: noop,
    gameLoadingStart: noop,
    gameInteractive: noop,
    gameplayStart: noop,
    gameplayStop: noop,
    roundStart: noop,
    roundEnd: noop,
    happyTime: noop,
    commercialBreak: (cb) => {
      if (typeof cb === 'function') setTimeout(() => { try { cb(); } catch (e) {} }, 0);
      return Promise.resolve();
    },
    rewardedBreak: (arg) => {
      let cb = null;
      if (typeof arg === 'function') cb = arg;
      else if (arg && typeof arg === 'object' && typeof arg.onStart === 'function') cb = arg.onStart;
      if (cb) setTimeout(() => { try { cb(); } catch (e) {} }, 0);
      return Promise.resolve(true);
    },
    displayAd: (a, b, c, d) => {
      const done = typeof d === 'function' ? d : (typeof c === 'function' ? c : null);
      const start = typeof a === 'function' ? a : null;
      if (start) setTimeout(() => { try { start(); } catch (e) {} }, 0);
      if (done) setTimeout(() => { try { done(); } catch (e) {} }, 0);
      return Promise.resolve();
    },
    destroyAd: () => Promise.resolve(),
    isAdBlocked: () => false,
    getLeaderboard: () => Promise.resolve({}),
    getUser: () => Promise.resolve(null),
    getToken: () => Promise.resolve(null),
    login: () => Promise.resolve(),
  };

  function lockMethod(obj, key, value) {
    try {
      Object.defineProperty(obj, key, {
        configurable: true,
        enumerable: true,
        get() { return value; },
        set() {},
      });
      return true;
    } catch (e) {
      try { obj[key] = value; } catch (e2) {}
      return false;
    }
  }

  function patchPoki(sdk) {
    if (!sdk || (typeof sdk !== 'object' && typeof sdk !== 'function')) return;
    for (const k of Object.keys(POKI_STUBS)) lockMethod(sdk, k, POKI_STUBS[k]);
  }

  // CrazyGames — only the ad surface is faked; init()/game handshake stay real.
  function fakeCrazyRequestAd(type, callbacks) {
    const cb = typeof callbacks === 'function' ? { adFinished: callbacks } : (callbacks || {});
    const fire = (name) => {
      try { if (typeof cb[name] === 'function') cb[name](); } catch (e) {}
    };
    setTimeout(() => fire('adStarted'), 0);
    setTimeout(() => fire('adFinished'), 25);
    return Promise.resolve();
  }

  function patchCrazy(cg) {
    const sdk = cg && (cg.SDK || cg);
    if (!sdk || typeof sdk !== 'object') return;
    const ad = sdk.ad;
    if (ad && typeof ad === 'object') {
      hookMethod(ad, 'requestAd', fakeCrazyRequestAd);
      hookMethod(ad, 'isAdblocked', () => false);
      hookMethod(ad, 'hasAdblock', false);
    }
    if (sdk.data && typeof sdk.data === 'object') patchCrazyData(sdk.data);
  }

  // GameDistribution
  function patchGD(gd) {
    if (!gd || (typeof gd !== 'object' && typeof gd !== 'function') || patched.has(gd)) return;
    hookMethod(gd, 'showAd', () => Promise.resolve());
    hookMethod(gd, 'preloadAd', () => Promise.resolve());
    hookMethod(gd, 'cancelAd', noop);
    hookMethod(gd, 'openConsole', noop);
    patched.add(gd);
  }

  function tryPatch() {
    if (cfg.ads) {
      try { if (window.PokiSDK) patchPoki(window.PokiSDK); } catch (e) {}
      try { if (window.gdsdk) patchGD(window.gdsdk); } catch (e) {}
      try { if (window.GD) patchGD(window.GD); } catch (e) {}
    }
    try { if (window.CrazyGames) patchCrazy(window.CrazyGames); } catch (e) {}
  }

  function watchGlobal(name) {
    let current = window[name];
    if (current) tryPatch();
    try {
      const desc = Object.getOwnPropertyDescriptor(window, name);
      if (desc && desc.configurable === false) return;
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get() { return current; },
        set(v) {
          current = v;
          tryPatch();
          setTimeout(tryPatch, 0);
          setTimeout(tryPatch, 250);
        },
      });
    } catch (e) {}
  }

  ['PokiSDK', 'CrazyGames', 'gdsdk', 'GD'].forEach(watchGlobal);

  setInterval(tryPatch, 100);
  window.addEventListener('DOMContentLoaded', tryPatch, true);
  window.addEventListener('load', tryPatch, true);

  // ---------- Popup / click-through ad blocking ----------
  const AD_HOST_RE = /(doubleclick|googlesyndication|googleadservices|adservice\.google|adnxs|pubmatic|rubiconproject|criteo|taboola|outbrain|unityads|applovin|supersonic|adcolony|vungle|ironsrc|chartboost|mgid|propellerads|popads|adsterra|onclickads|adcash|exoclick|juicyads|trafficjunky)/i;

  const realOpen = window.open;
  window.open = function (url) {
    if (cfg.ads && url && AD_HOST_RE.test(String(url))) return null;
    return realOpen.apply(window, arguments);
  };

  // ---------- DOM cleanup: ad iframes + exact-token reward overlays ----------
  const AD_FRAME_RE = /(doubleclick|googlesyndication|google_ads|adservice\.google|adsafeprotected|moatads|amazon-adsystem|pubmatic|rubiconproject|criteo|taboola|outbrain|unityads|applovin|supersonic|ads\.poki|adnxs|adsystem|exoclick|trafficjunky)/i;

  // Exact tokens only. Never substring matching: "loading" contains "ad".
  const AD_TOKENS = new Set([
    'ad-overlay', 'ad-wrapper', 'ad-container', 'ad-modal', 'ad-popup', 'ad-screen',
    'ads-overlay', 'ads-wrapper', 'ads-container',
    'advert-overlay', 'advertisement-overlay',
    'rewarded-ad', 'reward-ad', 'reward-overlay', 'rewarded-overlay', 'rewarded-ad-overlay',
    'ad-reward', 'ad-reward-overlay', 'ad-reward-wrapper',
    'interstitial-ad', 'ad-interstitial',
  ]);

  function hasAdToken(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.id && AD_TOKENS.has(el.id.toLowerCase())) return true;
    if (typeof el.className === 'string') {
      const tokens = el.className.toLowerCase().split(/\s+/);
      return tokens.some((t) => AD_TOKENS.has(t));
    }
    return false;
  }

  function coversViewport(el) {
    try {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') return false;
      const r = el.getBoundingClientRect();
      return r.width >= innerWidth * 0.5 && r.height >= innerHeight * 0.5;
    } catch (e) { return false; }
  }

  function sweep(root) {
    if (!cfg.ads) return;
    let frames;
    try {
      frames = (root || document).querySelectorAll('iframe, ins.adsbygoogle');
    } catch (e) { return; }
    frames.forEach((f) => {
      const src = (f.getAttribute && (f.getAttribute('src') || f.getAttribute('data-src'))) || '';
      if (AD_FRAME_RE.test(src)) { try { f.remove(); } catch (e) {} }
    });
    let overlays;
    try { overlays = (root || document).querySelectorAll('[id], [class]'); } catch (e) { return; }
    overlays.forEach((el) => {
      if (hasAdToken(el) && coversViewport(el)) { try { el.remove(); } catch (e) {} }
    });
  }

  const observer = new MutationObserver((muts) => {
    if (!cfg.ads) return;
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (hasAdToken(n) && coversViewport(n)) { try { n.remove(); continue; } catch (e) {} }
        if (n.tagName === 'IFRAME' || n.tagName === 'INS') sweep(n.parentNode || document);
        else if (n.querySelectorAll) sweep(n);
      }
    }
  });

  function bootDom() {
    if (cfg.ads) {
      try {
        const style = document.createElement('style');
        style.textContent = [
          'iframe[src*="doubleclick"], iframe[src*="googlesyndication"], iframe[src*="adservice.google"],',
          'iframe[src*="adnxs"], iframe[src*="pubmatic"], iframe[src*="rubiconproject"],',
          'iframe[src*="criteo"], iframe[src*="taboola"], iframe[src*="outbrain"],',
          'iframe[src*="unityads"], iframe[src*="applovin"], iframe[src*="ironsrc"],',
          'iframe[src*="supersonicads"], iframe[src*="ads.poki"], iframe[id*="google_ads_iframe"],',
          'iframe[name^="google_ads_iframe"], ins.adsbygoogle { display: none !important; }',
        ].join('\n');
        (document.head || document.documentElement).appendChild(style);
      } catch (e) {}
      sweep(document);
    }
    try {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  if (document.documentElement) bootDom();
  else document.addEventListener('readystatechange', bootDom, { once: true });
})();
