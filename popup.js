const DEFAULTS = { ads: true, daily: true };

const adsEl = document.getElementById('ads');
const dailyEl = document.getElementById('daily');
const boostRowEl = document.getElementById('boostRow');
const boostEl = document.getElementById('boost');
const boostMinusEl = document.getElementById('boostMinus');
const boostPlusEl = document.getElementById('boostPlus');
const resetEl = document.getElementById('reset');
const diagEl = document.getElementById('diag');
const statusEl = document.getElementById('status');
const diagBox = document.getElementById('diagbox');
const pillEl = document.getElementById('pill');
const pillTxtEl = document.getElementById('pillTxt');

function updatePill() {
  pillEl.classList.toggle('off', !adsEl.checked);
  pillTxtEl.textContent = adsEl.checked ? 'Enabled' : 'Disabled';
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function reloadTab(tabId) {
  try { await chrome.tabs.reload(tabId); } catch (e) {}
}

function clampBoost(v) {
  const n = Math.floor(Number(v));
  if (!isFinite(n) || n < 0) return 0;
  return n > 3650 ? 3650 : n;
}

async function load() {
  const s = await chrome.storage.local.get({ ...DEFAULTS, dayBoost: 0 });
  adsEl.checked = s.ads !== false;
  dailyEl.checked = s.daily !== false;
  boostEl.value = String(clampBoost(s.dayBoost));
  boostRowEl.classList.toggle('hide', !dailyEl.checked);
  updatePill();
}

// Synchronous seed for main.js in every frame before the reload starts.
function seedBoostInPage(n) {
  try { sessionStorage.setItem('__spiritBoost', String(Number(n) || 0)); } catch (e) {}
}

let boostReloadTimer = null;

async function applyBoost(n) {
  n = clampBoost(n);
  boostEl.value = String(n);
  await chrome.storage.local.set({ dayBoost: n });
  statusEl.textContent = n === 0
    ? 'boost cleared — clock → noon + 2 days · reloading…'
    : 'boost +' + n + ' days — clock → noon + ' + (2 + n) + ' days · reloading…';
  const tab = await activeTab();
  if (!tab || tab.id == null) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      func: seedBoostInPage,
      args: [n],
    });
  } catch (e) {}
  // Debounce so several +/- clicks reload once with the final number.
  if (boostReloadTimer) clearTimeout(boostReloadTimer);
  boostReloadTimer = setTimeout(() => {
    boostReloadTimer = null;
    reloadTab(tab.id);
  }, 450);
}

boostMinusEl.addEventListener('click', () => { applyBoost(Number(boostEl.value) - 1); });
boostPlusEl.addEventListener('click', () => { applyBoost(Number(boostEl.value) + 1); });
boostEl.addEventListener('change', () => { applyBoost(boostEl.value); });

adsEl.addEventListener('change', async () => {
  await chrome.storage.local.set({ ads: adsEl.checked });
  updatePill();
  statusEl.textContent = adsEl.checked ? 'ad bypass on — reloading…' : 'ad bypass off — reloading…';
  const tab = await activeTab();
  if (tab && tab.id != null) reloadTab(tab.id);
});

dailyEl.addEventListener('change', async () => {
  boostRowEl.classList.toggle('hide', !dailyEl.checked);
  await chrome.storage.local.set({ daily: dailyEl.checked });
  statusEl.textContent = dailyEl.checked ? 'time travel on — reloading…' : 'real clock — reloading…';
  const tab = await activeTab();
  if (tab && tab.id != null) reloadTab(tab.id);
});

// Runs inside every frame of the game tab (MAIN world). Self-contained: serialized by chrome.scripting.
async function resetDailyInPage(nextBoost) {
  const removed = [];
  const notes = [];
  const stats = { ts: 0 };
  const KEY_RE = /(daily|claim|offer|streak|checkin|check_in|cooldown|nextclaim|next_claim|lastclaim|last_claim|lastreward|last_reward|rewardtime|reward_time|reset_?time|resettime|last_?reset|lastreset|last_?daily|lastdaily|last_?offer|lastoffer|claim_?time|claimtime|last_?played|lastplayed|consecutive)/i;
  const SHIFT_MS = 7 * 86400000;
  const SHIFT_S = 7 * 86400;
  const SHIFT_TICKS = SHIFT_MS * 10000;
  const MAX_BIN = 1048576;
  const hook0 = window.__dailyReset;
  const offset0 = hook0 && hook0.enabled ? (Number(hook0.offset) || 0) : 0;

  // Real clock even when window.Date is time-travel shifted.
  function realNow() {
    try {
      if (typeof performance !== 'undefined' && performance.timeOrigin) {
        return Math.round(performance.timeOrigin + performance.now());
      }
    } catch (e) {}
    return Date.now();
  }
  function pad(n, w) { let s = String(n); while (s.length < w) s = '0' + s; return s; }

  // Rewind date-like text by 7 days: ISO dates, 18-digit ticks, 13-digit ms, 10-digit sec.
  function rewindText(s) {
    if (typeof s !== 'string' || s.length < 8) return s;
    let out = s;
    try {
      const DATE_RE = /(\d{4})-(\d{2})-(\d{2})(?:([T ])(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:?\d{2})?)?/g;
      out = out.replace(DATE_RE, (m, Y, Mo, D, sep, h, mi, sec, frac, tz) => {
        try {
          const y = +Y, mo = +Mo, d0 = +D;
          if (mo < 1 || mo > 12 || d0 < 1 || d0 > 31) return m;
          const base = sep === undefined
            ? Date.UTC(y, mo - 1, d0)
            : Date.UTC(y, mo - 1, d0, +h, +mi, +sec, frac ? +(frac + '00').slice(0, 3) : 0);
          if (!isFinite(base)) return m;
          const chk = new Date(base);
          if (chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d0) return m;
          if (sep !== undefined && (+h > 23 || +mi > 59 || +sec > 59)) return m;
          const nd = new Date(base - SHIFT_MS);
          let res = nd.getUTCFullYear() + '-' + pad(nd.getUTCMonth() + 1, 2) + '-' + pad(nd.getUTCDate(), 2);
          if (sep !== undefined) {
            res += sep + pad(nd.getUTCHours(), 2) + ':' + pad(nd.getUTCMinutes(), 2) + ':' + pad(nd.getUTCSeconds(), 2);
            if (frac !== undefined) res += '.' + pad(nd.getUTCMilliseconds(), 3).slice(0, frac.length);
            if (tz) res += tz;
          }
          return res;
        } catch (e) { return m; }
      });
      out = out.replace(/(?<!\d)(\d{18})(?!\d)/g, (m, d) => {
        const n = Number(d);
        if (!(n >= 6.2e17 && n <= 6.6e17)) return m;
        return String(Math.round(n - SHIFT_TICKS));
      });
      out = out.replace(/(?<!\d)(\d{13})(?!\d)/g, (m, d) => {
        const n = Number(d);
        if (n < 1500000000000 || n > 2200000000000) return m;
        return String(n - SHIFT_MS);
      });
      out = out.replace(/(?<!\d)(\d{10})(?!\d)/g, (m, d) => {
        const n = Number(d);
        if (n < 1500000000 || n > 2100000000) return m;
        return String(n - SHIFT_S);
      });
    } catch (e) {}
    return out;
  }

  // Rewind a numeric timestamp (epoch ms/sec, .NET ticks) by 7 days.
  function rewindNumber(n, wide) {
    if (typeof n !== 'number' || !isFinite(n) || Math.abs(n) < 1e8) return n;
    const now = realNow() + offset0;
    const DAY = 86400000;
    const lo = now - (wide ? 400 : 3) * DAY;
    const hi = now + (wide ? 30 : 4) * DAY;
    if (n >= lo && n <= hi) return n - SHIFT_MS;
    const Y2K = 946684800000;
    if (n >= lo - Y2K && n <= hi - Y2K) return n - SHIFT_MS;
    const T0 = 62135596800000;
    const tlo = (lo + T0) * 10000, thi = (hi + T0) * 10000;
    if (n >= tlo && n <= thi) return n - SHIFT_TICKS;
    const slo = lo / 1000, shi = hi / 1000;
    if (n >= slo && n <= shi) return n - SHIFT_S;
    if (n >= slo - 946684800 && n <= shi - 946684800) return n - SHIFT_S;
    if (n >= slo - 978307200 && n <= shi - 978307200) return n - SHIFT_S;
    return n;
  }

  // Walk any structured-clone value: strip daily fields, rewind embedded timestamps, rewind IDBFS bytes.
  async function processValue(v, ctx, depth) {
    if (v == null || depth > 6) return { value: v, changed: false };
    if (typeof v === 'string') {
      const nv = rewindText(v);
      if (nv !== v) { stats.ts++; return { value: nv, changed: true }; }
      return { value: v, changed: false };
    }
    if (typeof v === 'number') {
      const nv = rewindNumber(v, true);
      if (nv !== v) { stats.ts++; return { value: nv, changed: true }; }
      return { value: v, changed: false };
    }
    if (typeof v !== 'object') return { value: v, changed: false };
    if (v instanceof Date) return { value: v, changed: false };
    const isBin = v instanceof ArrayBuffer || ArrayBuffer.isView(v) || (typeof Blob !== 'undefined' && v instanceof Blob);
    if (isBin) {
      if (!ctx.isIdbfs) return { value: v, changed: false };
      let size = 0;
      try { size = v instanceof Blob ? v.size : (v.byteLength || 0); } catch (e) {}
      if (!size || size > MAX_BIN) return { value: v, changed: false };
      let src;
      if (v instanceof ArrayBuffer) src = new Uint8Array(v);
      else if (ArrayBuffer.isView(v)) src = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      else src = new Uint8Array(await v.arrayBuffer());
      const r = rewindBytes(src, ctx);
      if (!r.changed) return { value: v, changed: false };
      stats.ts += r.hits;
      let out;
      if (typeof Blob !== 'undefined' && v instanceof Blob) out = new Blob([r.u8], { type: v.type });
      else if (v instanceof ArrayBuffer) out = r.u8.byteOffset === 0 && r.u8.byteLength === r.u8.buffer.byteLength ? r.u8.buffer : r.u8.slice().buffer;
      else out = new Uint8Array(r.u8);
      return { value: out, changed: true };
    }
    if (Array.isArray(v)) {
      let changed = false;
      const out = new Array(v.length);
      for (let i = 0; i < v.length; i++) {
        const r = await processValue(v[i], ctx, depth + 1);
        if (r.changed) changed = true;
        out[i] = r.value;
      }
      return changed ? { value: out, changed: true } : { value: v, changed: false };
    }
    let changed = false;
    const out = {};
    for (const k of Object.keys(v)) {
      if (KEY_RE.test(k)) {
        changed = true;
        removed.push('field:' + ctx.db + '/' + ctx.store + '.' + k);
        continue;
      }
      const r = await processValue(v[k], ctx, depth + 1);
      if (r.changed) changed = true;
      out[k] = r.value;
    }
    return changed ? { value: out, changed: true } : { value: v, changed: false };
  }

  // Rewind text + binary timestamps in a byte buffer (IDBFS file contents).
  function rewindBytes(src, ctx) {
    let u8 = src;
    let changed = false;
    let hits = 0;
    let textHit = 0, binHits = 0;
    try {
      let text = '';
      const CH = 0x8000;
      for (let i = 0; i < u8.length; i += CH) {
        text += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CH, u8.length)));
      }
      const nt = rewindText(text);
      if (nt !== text) {
        const b = new Uint8Array(nt.length);
        for (let i = 0; i < nt.length; i++) b[i] = nt.charCodeAt(i) & 0xff;
        u8 = b;
        changed = true;
        textHit = 1;
        hits++;
      }
    } catch (e) {}
    if (ctx.isIdbfs && u8.length >= 8 && u8.length <= MAX_BIN) {
      try {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const n = u8.length;
        const used = new Uint8Array(n);
        // Anchor on the game's visible clock (fake when travel is on): timestamps it wrote
        // sit around fake now, not real now.
        const anchor = BigInt(Math.round(realNow() + offset0));
        const DAYMS = 86400000n;
        const loMs = anchor - 3n * DAYMS;
        const hiMs = anchor + 2n * DAYMS;
        const shiftMs = BigInt(SHIFT_MS);
        const shiftSec = BigInt(SHIFT_S);
        const T0 = 62135596800000n;
        const loTicks = (loMs + T0) * 10000n;
        const hiTicks = (hiMs + T0) * 10000n;
        const shiftTicks = shiftMs * 10000n;
        const TOP = 0xC000000000000000n;
        const LOW = 0x3FFFFFFFFFFFFFFFn;
        const Y2K_MS = 946684800000n;
        const Y2K_S = 946684800n;
        const COCOA_S = 978307200n;
        const loSec = loMs / 1000n, hiSec = hiMs / 1000n;
        const loMsN = Number(loMs), hiMsN = Number(hiMs);
        const loSecN = Number(loSec), hiSecN = Number(hiSec);
        const nowDays = Math.floor((realNow() + offset0) / 86400000);
        for (let off = 0; off + 8 <= n; off++) {
          let blocked = false;
          for (let j = 0; j < 8; j++) { if (used[off + j]) { blocked = true; break; } }
          if (blocked) continue;
          const big = dv.getBigUint64(off, true);
          let outBig = null;
          const tm = big & LOW;
          if (tm >= loTicks && tm <= hiTicks) outBig = (big & TOP) | (tm - shiftTicks);
          else if (big >= loMs && big <= hiMs) outBig = big - shiftMs;
          else if (big >= loMs - Y2K_MS && big <= hiMs - Y2K_MS) outBig = big - shiftMs;
          else if (big >= loSec && big <= hiSec) outBig = big - shiftSec;
          else if (big >= loSec - Y2K_S && big <= hiSec - Y2K_S) outBig = big - shiftSec;
          else if (big >= loSec - COCOA_S && big <= hiSec - COCOA_S) outBig = big - shiftSec;
          if (outBig !== null) {
            dv.setBigUint64(off, outBig, true);
            used.fill(1, off, off + 8);
            binHits++;
            continue;
          }
          const f = dv.getFloat64(off, true);
          if (isFinite(f) && f >= loMsN && f <= hiMsN) {
            dv.setFloat64(off, f - SHIFT_MS, true);
            used.fill(1, off, off + 8);
            binHits++;
            continue;
          }
          if (isFinite(f) && f >= loSecN && f <= hiSecN) {
            dv.setFloat64(off, f - SHIFT_S, true);
            used.fill(1, off, off + 8);
            binHits++;
            continue;
          }
          const d32 = dv.getInt32(off, true);
          if (d32 >= nowDays - 3 && d32 <= nowDays + 4) {
            dv.setInt32(off, d32 - 7, true);
            used.fill(1, off, off + 8);
            binHits++;
          }
        }
        if (binHits) changed = true;
      } catch (e) { notes.push('bin: ' + (e.message || e)); }
    }
    if (hits) {
      const label = ctx.key || ctx.store || ctx.db || '';
      notes.push('rewound ' + hits + ' in ' + label + (textHit ? ' [text]' : '') + (binHits ? ' [bin:' + binHits + ']' : ''));
    }
    return { u8, changed, hits };
  }

  async function wipeStore(store, label) {
    let keys = [];
    try { for (let i = 0; i < store.length; i++) keys.push(store.key(i)); } catch (e) { return; }
    for (const k of keys) {
      if (!k) continue;
      if (KEY_RE.test(k)) {
        try { store.removeItem(k); removed.push(label + ':' + k); } catch (e) {}
        continue;
      }
      let raw;
      try { raw = store.getItem(k); } catch (e) { continue; }
      if (typeof raw === 'string' && /^\s*[\[{]/.test(raw)) {
        try {
          const obj = JSON.parse(raw);
          const r = await processValue(obj, { db: label, store: '', isIdbfs: false, key: k }, 0);
          if (r.changed) store.setItem(k, JSON.stringify(r.value));
        } catch (e) {}
      }
    }
  }
  await wipeStore(localStorage, 'ls');
  await wipeStore(sessionStorage, 'ss');

  try {
    const cookies = document.cookie ? document.cookie.split(';') : [];
    for (const c of cookies) {
      const name = c.split('=')[0].trim();
      if (name && KEY_RE.test(name)) {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.' + location.hostname.replace(/^www\./, '');
        removed.push('cookie:' + name);
      }
    }
  } catch (e) {}

  function reqP(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('request failed'));
    });
  }
  function txDone(tx) {
    return new Promise((resolve) => {
      tx.oncomplete = () => resolve('complete');
      tx.onerror = () => resolve('error');
      tx.onabort = () => resolve('abort');
    });
  }
  function openDb(name, version) {
    return new Promise((resolve, reject) => {
      let r;
      try { r = version ? indexedDB.open(name, version) : indexedDB.open(name); } catch (e) { reject(e); return; }
      r.onsuccess = () => {
        const db = r.result;
        try { db.onversionchange = () => { try { db.close(); } catch (e) {} }; } catch (e) {}
        resolve(db);
      };
      r.onerror = () => reject(r.error || new Error('open error'));
      r.onblocked = () => reject(new Error('blocked'));
    });
  }
  function applyStore(db, dbName, storeName, keyPath, ops) {
    return new Promise((resolve) => {
      let tx;
      try { tx = db.transaction([storeName], 'readwrite'); } catch (e) { notes.push('tx ' + dbName + '/' + storeName + ': ' + (e.message || e)); resolve(); return; }
      let bad = false;
      tx.oncomplete = () => resolve();
      tx.onerror = () => { if (!bad) notes.push('tx error ' + dbName + '/' + storeName); resolve(); };
      tx.onabort = () => { if (!bad) notes.push('tx abort ' + dbName + '/' + storeName); resolve(); };
      let os;
      try { os = tx.objectStore(storeName); } catch (e) { notes.push('store ' + storeName + ': ' + (e.message || e)); resolve(); return; }
      for (const op of ops) {
        try {
          let rq;
          if (op.kind === 'del') rq = os.delete(op.key);
          else rq = keyPath != null ? os.put(op.value) : os.put(op.value, op.key);
          rq.onerror = () => { bad = true; notes.push('request error ' + dbName + '/' + storeName + ' (' + op.kind + ')'); };
        } catch (e) { notes.push('op ' + storeName + ' ' + op.kind + ': ' + (e.message || e)); }
      }
    });
  }

  // IndexedDB: read whole stores outside a transaction, transform, write back in one hold.
  try {
    if (window.indexedDB && indexedDB.databases) {
      const dbs = await indexedDB.databases();
      for (const info of dbs) {
        if (!info || !info.name) continue;
        let db;
        try { db = await openDb(info.name, info.version); } catch (e) { notes.push('open ' + info.name + ': ' + (e.message || e)); continue; }
        try {
          for (const sname of Array.from(db.objectStoreNames)) {
            let keyPath = null, keys = [], vals = [];
            try {
              const tx = db.transaction([sname], 'readonly');
              const done = txDone(tx);
              const os = tx.objectStore(sname);
              keyPath = os.keyPath;
              const keysP = reqP(os.getAllKeys());
              const valsP = reqP(os.getAll());
              keys = await keysP;
              vals = await valsP;
              await done;
            } catch (e) { notes.push('read ' + info.name + '/' + sname + ': ' + (e.message || e)); continue; }
            const ctx = { db: info.name, store: sname, isIdbfs: /idbfs/i.test(info.name) || /FILE_DATA/i.test(sname), key: String(keys[i]) };
            const ops = [];
            for (let i = 0; i < keys.length; i++) {
              const k = keys[i];
              const ks = String(k);
              if (KEY_RE.test(ks)) {
                ops.push({ kind: 'del', key: k });
                removed.push('idb:' + info.name + '/' + sname + ':' + ks);
                continue;
              }
              let r;
              try { r = await processValue(vals[i], ctx, 0); } catch (e) { notes.push('proc ' + sname + ': ' + (e.message || e)); continue; }
              if (r.changed) ops.push({ kind: 'put', key: k, value: r.value });
            }
            if (ops.length) {
              const puts = ops.filter((o) => o.kind === 'put').length;
              const dels = ops.filter((o) => o.kind === 'del').length;
              notes.push('idb ' + info.name + '/' + sname + ': ' + puts + ' rewritten, ' + dels + ' deleted');
              await applyStore(db, info.name, sname, keyPath, ops);
            }
          }
        } finally { try { db.close(); } catch (e) {} }
      }
    }
  } catch (e) { notes.push('idb: ' + (e.message || e)); }

  const hook = window.__dailyReset;
  try { sessionStorage.setItem('__spiritBoost', String(Number(nextBoost) || 0)); } catch (e) {}
  let lsKeys = [];
  try { for (let i = 0; i < localStorage.length && i < 40; i++) lsKeys.push(localStorage.key(i)); } catch (e) {}

  return {
    removed,
    notes,
    ts: stats.ts,
    href: location.href,
    hook: hook ? 'yes' : 'NO',
    dateCalls: hook ? hook.dateCalls : -1,
    fakeNow: hook ? hook.fakeNow().toString() : '(real) ' + new Date().toString(),
    lsKeys,
  };
}
// Read-only diagnostic, runs in every frame.
async function diagnosePage() {
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const txEnd = (tx) => new Promise((res) => { tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res(); });
  const printable = (u8, max) => {
    let s = '';
    const n = Math.min(u8.length, max);
    for (let i = 0; i < n; i++) {
      const b = u8[i];
      s += (b >= 32 && b <= 126) ? String.fromCharCode(b) : (b === 0 ? '·' : '.');
    }
    return s;
  };
  const hexOf = (u8, max) => {
    let s = '';
    const n = Math.min(u8.length, max);
    for (let i = 0; i < n; i++) s += u8[i].toString(16).padStart(2, '0');
    return s;
  };
  async function describe(v, depth) {
    try {
      if (v === null || v === undefined) return String(v);
      if (typeof v === 'string') return 'str(' + v.length + ') ' + JSON.stringify(v.slice(0, depth === 0 ? 600 : 200));
      if (typeof v !== 'object') return typeof v + ' ' + String(v);
      if (v instanceof Date) return 'Date(' + v.toISOString() + ')';
      let u8 = null;
      if (v instanceof ArrayBuffer) u8 = new Uint8Array(v);
      else if (ArrayBuffer.isView(v)) u8 = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      else if (typeof Blob !== 'undefined' && v instanceof Blob) u8 = new Uint8Array(await v.arrayBuffer());
      if (u8) {
        const name = (v.constructor && v.constructor.name) || 'bin';
        return name + '(' + u8.length + ') text:' + JSON.stringify(printable(u8, depth === 0 ? 600 : 300)) + ' hex:' + hexOf(u8, 48);
      }
      const isArr = Array.isArray(v);
      let keys;
      try { keys = isArr ? v.map((_, i) => String(i)) : Object.keys(v); } catch (e) { return '<keys err>'; }
      if (depth >= 2) return (isArr ? 'array(' + keys.length + ')' : 'obj{' + keys.slice(0, 16).join(',') + '}');
      const parts = [];
      for (const k of keys.slice(0, 14)) {
        parts.push(k + '=' + (await describe(v[k], depth + 1)));
      }
      if (keys.length > 14) parts.push('…+' + (keys.length - 14));
      return (isArr ? '[' + parts.join(', ') + ']' : '{' + parts.join(', ') + '}');
    } catch (e) { return '<preview err ' + (e && e.message) + '>'; }
  }

  const out = [];
  const keysOf = (s) => { try { const a = []; for (let i = 0; i < s.length && i < 40; i++) a.push(s.key(i)); return a; } catch (e) { return ['<err>']; } };
  const hook = window.__dailyReset;
  out.push('url: ' + location.href);
  out.push('hook: ' + (hook ? 'yes (travel=' + hook.enabled + ', dateCalls=' + hook.dateCalls + ', offsetH=' + Math.round(hook.offset / 3600000) + ', dayBoost=' + hook.dayBoost + ')' : 'NO — content script did not reach this frame'));
  out.push('pageDate: ' + new Date().toString());
  try { out.push('realDate: ' + new Date(performance.timeOrigin + performance.now()).toString()); } catch (e) {}
  out.push('ls: ' + JSON.stringify(keysOf(localStorage)));
  const ss = keysOf(sessionStorage);
  if (ss.length) out.push('ss: ' + JSON.stringify(ss));
  try { if (window.CrazyGames) out.push('CrazyGames: sdk=' + !!window.CrazyGames.SDK + ' data=' + !!(window.CrazyGames.SDK && window.CrazyGames.SDK.data) + ' ad=' + !!(window.CrazyGames.SDK && window.CrazyGames.SDK.ad)); } catch (e) {}
  try { if (window.PokiSDK) out.push('PokiSDK: yes'); } catch (e) {}
  try {
    if (window.indexedDB && indexedDB.databases) {
      const dbs = await indexedDB.databases();
      out.push('idb: ' + JSON.stringify(dbs.map((d) => d.name)));
      for (const info of dbs) {
        if (!info || !info.name || !/idbfs/i.test(info.name)) continue;
        let db;
        try {
          db = await new Promise((res, rej) => { const r = indexedDB.open(info.name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        } catch (e) { out.push('idb ' + info.name + ': open failed ' + (e && e.message)); continue; }
        try {
          const stores = Array.from(db.objectStoreNames);
          out.push('idb ' + info.name + ' (v' + db.version + ') stores: ' + JSON.stringify(stores));
          for (const sname of stores) {
            try {
              const tx = db.transaction([sname], 'readonly');
              const done = txEnd(tx);
              const os = tx.objectStore(sname);
              const keysP = req(os.getAllKeys());
              const valsP = req(os.getAll());
              const keys = await keysP;
              const vals = await valsP;
              await done;
              out.push(' [' + sname + '] ' + keys.length + ' entries' + (os.keyPath != null ? ' keyPath=' + JSON.stringify(os.keyPath) : ''));
              const cap = Math.min(keys.length, 12);
              for (let i = 0; i < cap; i++) {
                const pv = await describe(vals[i], 0);
                out.push('  k=' + JSON.stringify(String(keys[i]).slice(0, 90)) + ' => ' + pv);
              }
              if (keys.length > cap) out.push('  … +' + (keys.length - cap) + ' more');
            } catch (e) { out.push(' [' + sname + '] read failed: ' + (e && e.message)); }
          }
        } finally { try { db.close(); } catch (e) {} }
      }
    }
  } catch (e) { out.push('idb scan error: ' + (e && e.message)); }
  return out.join('\n');
}

diagEl.addEventListener('click', async () => {
  diagBox.classList.add('on');
  diagBox.textContent = 'probing frames…';
  try {
    const tab = await activeTab();
    if (!tab || tab.id == null) throw new Error('no active tab');
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      func: diagnosePage,
    });
    diagBox.textContent = (results || []).map((r, i) => '── frame ' + i + ' ──\n' + (r && r.result ? r.result : '<no result>')).join('\n\n');
  } catch (e) {
    diagBox.textContent = 'probe failed: ' + (e.message || e) + '\n(tab not on a matched portal domain, or extension needs a reload)';
  }
});

resetEl.addEventListener('click', async () => {
  resetEl.disabled = true;
  statusEl.textContent = 'clearing daily keys…';
  if (boostReloadTimer) { clearTimeout(boostReloadTimer); boostReloadTimer = null; }
  let nextBoost = 0;
  try {
    // Each press bumps the fake calendar forward 2 days -> a brand-new noon-to-noon cycle,
    // even if the game's claim flag is stored in a format the wipe can't touch.
    const cur = await chrome.storage.local.get({ dayBoost: 0 });
    nextBoost = Math.max(0, Math.floor(Number(cur.dayBoost) || 0)) + 2;
    await chrome.storage.local.set({ daily: true, dayBoost: nextBoost });
    dailyEl.checked = true;
    boostRowEl.classList.remove('hide');
    boostEl.value = String(nextBoost);

    const tab = await activeTab();
    if (!tab || tab.id == null) throw new Error('no active tab');

    let removed = [];
    let notes = [];
    let ts = 0;
    let frames = 0;
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: 'MAIN',
        func: resetDailyInPage,
        args: [nextBoost],
      });
      frames = results ? results.length : 0;
      for (const r of results || []) {
        const res = r && r.result;
        if (!res) continue;
        if (res.removed) removed.push(...res.removed);
        if (res.notes) notes.push(...res.notes);
        if (res.ts) ts += res.ts;
      }
    } catch (e) {
      statusEl.textContent = 'inject failed (' + (e.message || e) + ') — reloading anyway…';
    }

    if (frames) {
      statusEl.textContent = `cleared ${removed.length} · rewound ${ts} timestamp${ts === 1 ? '' : 's'} · day +${nextBoost} · ${frames} frames · reloading…`;
      diagBox.classList.add('on');
      const lines = [];
      for (const x of removed.slice(0, 25)) lines.push('− ' + x);
      if (removed.length > 25) lines.push('… +' + (removed.length - 25) + ' more cleared');
      for (const x of notes.slice(0, 25)) lines.push('· ' + x);
      diagBox.textContent = lines.length ? lines.join('\n') : '(nothing matched — run DIAGNOSE to see IDB contents)';
    }
    await chrome.tabs.reload(tab.id);
  } catch (e) {
    statusEl.textContent = 'failed: ' + (e.message || e);
    resetEl.disabled = false;
  }
});

load();
