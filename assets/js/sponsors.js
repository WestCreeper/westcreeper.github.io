(() => {
  "use strict";
  const list = document.querySelector("[data-sponsor-list]");
  if (!list) return;
  const currentYear = new Intl.DateTimeFormat("en", {
    year: "numeric",
    timeZone: "Asia/Shanghai",
  }).format(new Date());
  const nav = list.querySelector(".sponsor-years");
  const results = list.querySelector("[data-sponsor-results]");
  const count = list.querySelector("[data-sponsor-count]");
  const retry = list.querySelector("[data-sponsor-retry]");

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function makeRecord(sponsor) {
    const row = element("li", "sponsor-record");
    const date = element("time", "", sponsor.date);
    date.dateTime = sponsor.date;
    const message = element("p", "sponsor-message");
    if (sponsor.message) message.textContent = sponsor.message;
    else message.append(element("span", "sponsor-no-message", "未留言"));
    row.append(element("span", "sponsor-name", sponsor.name), date, element("span", "sponsor-amount", "¥ " + sponsor.amount), message);
    return row;
  }

  function render(items) {
    const groups = new Map([[currentYear, []]]);
    for (const sponsor of items) {
      const year = sponsor.date.slice(0, 4);
      if (!groups.has(year)) groups.set(year, []);
      groups.get(year).push(sponsor);
    }
    const links = new Map();
    const panels = new Map();
    for (const year of [...groups.keys()].sort().reverse()) {
      const records = groups.get(year);
      const panel = element("section", "sponsor-year");
      panel.id = "sponsors-" + year;
      const title = element("h3", "", year);
      title.id = "sponsor-year-" + year;
      panel.setAttribute("aria-labelledby", title.id);
      panel.append(title);
      if (records.length) {
        title.append(element("span", "", records.length + " 笔心意"));
        const columns = element("div", "sponsor-columns");
        columns.setAttribute("aria-hidden", "true");
        columns.append(...["昵称", "日期", "金额（元）", "留言"].map((name) => element("span", "", name)));
        const rows = element("ul", "sponsor-records");
        rows.append(...records.map(makeRecord));
        panel.append(columns, rows);
      } else {
        panel.append(element("p", "", "这一年还没有赞助记录，感谢你的关注与支持。"));
      }
      const link = element("a", "", year);
      link.href = "#" + panel.id;
      link.setAttribute("aria-controls", panel.id);
      link.append(element("span", "", records.length + " 笔"));
      links.set(year, link);
      panels.set(year, panel);
    }

    let selected = currentYear;
    function show(year) {
      selected = year;
      for (const [key, panel] of panels) panel.hidden = key !== year;
      for (const [key, link] of links) {
        if (key === year) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      }
      count.textContent = "共 " + items.length + " 笔赞助 · " + year + " 年 " + groups.get(year).length + " 笔 · 按日期倒序";
    }
    function fromUrl() {
      const year = location.hash.match(/^#sponsors-(\d{4})$/)?.[1];
      show(groups.has(year) ? year : location.hash ? selected : currentYear);
    }
    for (const [year, link] of links) {
      link.addEventListener("click", (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (location.hash !== link.hash) history.pushState(null, "", link.hash);
        show(year);
      });
    }
    nav.replaceChildren(...links.values());
    results.replaceChildren(...panels.values());
    nav.hidden = false;
    fromUrl();
    addEventListener("hashchange", fromUrl);
    addEventListener("popstate", fromUrl);
  }

  async function load() {
    count.textContent = "正在读取赞助名单…";
    retry.hidden = true;
    try {
      const response = await fetch(new URL("/api/sponsors", list.dataset.api), {
        credentials: "omit",
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error();
      const { items } = await response.json();
      if (!Array.isArray(items)) throw new Error();
      render(items);
    } catch {
      count.textContent = "暂时无法读取赞助名单。";
      retry.hidden = false;
    }
  }

  retry.addEventListener("click", load);
  load();
})();
