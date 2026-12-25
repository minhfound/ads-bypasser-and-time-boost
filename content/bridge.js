// Isolated-world bridge: reads extension settings and hands them to main.js.
(() => {
  'use strict';

  const DEFAULTS = { ads: true, daily: true, dayBoost: 0 };

  function push() {
    chrome.storage.local.get(DEFAULTS).then((cfg) => {
      window.postMessage({ __spiritCfg: { ads: cfg.ads, daily: cfg.daily, dayBoost: cfg.dayBoost } }, '*');
    });
  }

  push();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') push();
  });
})();
