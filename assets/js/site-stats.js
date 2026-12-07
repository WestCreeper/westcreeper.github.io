(() => {
  'use strict';
  const display = document.querySelector('[data-site-stats]');
  if (!display) return;
  const storageKey = 'wc-stats-visitor';

  function storedVisitor() {
    try {
      const existing = localStorage.getItem(storageKey);
      if (existing) return existing;
      const created = crypto.randomUUID();
      localStorage.setItem(storageKey, created);
      return created;
    } catch {
      return null;
    }
  }

  async function fetchTotals(options = {}) {
    const response = await fetch(display.dataset.siteStats, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(6000),
      ...options,
    });
    if (!response.ok) throw new Error('Site stats unavailable');
    const totals = await response.json();
    if (!Number.isSafeInteger(totals?.pageViews) || !Number.isSafeInteger(totals?.uniqueVisitors))
      throw new Error('Invalid site stats');
    return totals;
  }

  async function showStats() {
    try {
      const { pageViews, uniqueVisitors, since } = await fetchTotals({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitorId: storedVisitor() }),
        keepalive: true,
      }).catch(() => fetchTotals());
      const number = new Intl.NumberFormat('zh-CN');
      const period = since ? ` · 自 ${since} 起` : '';
      display.textContent = `总访问量 ${number.format(pageViews)} · 独立访客 ${number.format(uniqueVisitors)}${period}`;
      display.title = '每打开一页计一次访问，独立访客按浏览器去重';
    } catch {
      display.textContent = '访问统计暂不可用';
    }
    display.hidden = false;
  }

  function countVisiblePage() {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', countVisiblePage);
    showStats();
  }

  document.addEventListener('visibilitychange', countVisiblePage);
  countVisiblePage();
})();
