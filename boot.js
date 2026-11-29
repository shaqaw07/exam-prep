'use strict';
/* Exam Prep v2.2.1 Mobile: start-up. Opens IndexedDB storage first, then loads the app, then registers the offline worker. */
(function () {
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
      document.body.appendChild(s);
    });
  }

  function showUpdateBar(reg) {
    if (document.getElementById('updateBar')) return;
    const bar = document.createElement('div');
    bar.id = 'updateBar';
    const msg = document.createElement('span');
    msg.textContent = 'A new version is ready.';
    const btn = document.createElement('button');
    btn.textContent = 'Update now';
    btn.addEventListener('click', () => {
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
      if (reg.waiting) reg.waiting.postMessage('SKIP_WAITING'); else location.reload();
    });
    const later = document.createElement('button');
    later.textContent = 'Later';
    later.addEventListener('click', () => bar.remove());
    bar.append(msg, btn, later);
    document.body.appendChild(bar);
  }

  function registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    navigator.serviceWorker.register('sw.js').then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(reg); });
      });
      // check for a new version each time the app is opened or comes back to the front
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => { /* offline support is optional */ });
  }

  (async function start() {
    try {
      const store = await window.MobileStore.init();
      if (store) { window.ExamStore = store; store.requestPersist(); }
      else window.__storageNote = 'IndexedDB is not available, so browser storage is used instead.';
    } catch (e) {
      window.__storageNote = 'IndexedDB could not be opened (' + (e && e.message || e) + '), so browser storage is used instead.';
    }
    await loadScript('ui.js');
    registerWorker();
  })().catch((e) => {
    const p = document.createElement('p');
    p.style.cssText = 'padding:16px;color:#b3261e';
    p.textContent = 'The app could not start: ' + (e && e.message || e) + '. Close and reopen it.';
    document.body.appendChild(p);
  });
})();
