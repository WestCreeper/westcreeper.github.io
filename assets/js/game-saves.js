(() => {
  "use strict";
  const shell = document.querySelector("[data-player-shell]");
  const dialog = document.querySelector("[data-save-dialog]");
  if (!shell || !dialog) return;
  const list = dialog.querySelector("[data-save-list]"),
    status = dialog.querySelector("[data-save-status]");
  const fileInput = dialog.querySelector("[data-save-file]"),
    exportButton = dialog.querySelector("[data-save-export]"),
    downloads = dialog.querySelector("[data-save-downloads]");
  const applyButton = dialog.querySelector("[data-save-apply]"),
    cancelButton = dialog.querySelector("[data-save-cancel-import]");
  const swf = new URL(shell.dataset.swf, document.baseURI);
  const gameId = shell.dataset.gameId;
  const maxEncodedSize = 6 * 1024 * 1024;
  const maxBackupSize = 8 * 1024 * 1024;
  const maxEntries = 256;
  const moviePath = swf.pathname.replace(/^\/|\/$/g, "");
  // Ruffle 0.6.0 uses host/localPath/name (root scope has two slashes).
  // Only accept this SWF's exact scope or an ancestor scope with a single name
  // (or #name/with/slashes), never a sibling game's path.
  const scopes = [];
  let path = moviePath;
  while (true) {
    scopes.push({
      prefix: `${swf.hostname}/${path}/`,
      shared: path !== moviePath,
    });
    if (!path) break;
    const slash = path.lastIndexOf("/");
    path = slash < 0 ? "" : path.slice(0, slash);
  }
  const scopeOf = (key) => {
    if (
      typeof key !== "string" ||
      key.length > 2048 ||
      key.split("/").some((part) => part.startsWith(".")) ||
      /[\x00-\x1f\\]/.test(key)
    )
      return null;
    return scopes.find(({ prefix }) => {
      if (!key.startsWith(prefix)) return false;
      const name = key.slice(prefix.length);
      return name && (!name.includes("/") || name.startsWith("#"));
    });
  };
  function solHeader(bytes) {
    if (bytes.length < 22 || bytes.length > maxEncodedSize * 3 / 4) return null;
    const signature = [84, 67, 83, 79, 0, 4, 0, 0, 0, 0];
    if (
      bytes[0] !== 0 ||
      bytes[1] !== 191 ||
      !signature.every((value, i) => bytes[6 + i] === value)
    ) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nameEnd = 18 + view.getUint16(16);
    if (nameEnd + 4 > bytes.length || ![0, 3].includes(view.getUint32(nameEnd))) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(18, nameEnd),
      );
    } catch {
      return null;
    }
  }
  function decodeSOL(value) {
    if (typeof value !== "string" || value.length > maxEncodedSize) return null;
    try {
      const binary = atob(value);
      if (!binary.startsWith("\x00\xbf") || binary.slice(6, 16) !== "TCSO\x00\x04\x00\x00\x00\x00") return null;
      return binary;
    } catch {
      return null;
    }
  }
  const byteArray = (binary) => Uint8Array.from(binary, (char) => char.charCodeAt(0));
  function encodeSOL(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }
  function saveFilename(key, nameInFile) {
    const scope = scopeOf(key);
    const slot = key.slice(scope.prefix.length);
    const portable = encodeURIComponent(slot).replace(
      /[~!'()*]/g,
      (char) => "%" + char.charCodeAt(0).toString(16),
    );
    // A SOL header holds only the final name segment. The filename preserves
    // the archive and storage location for restoration on another device.
    const name = `wc-sol~${gameId}~${scopes.indexOf(scope)}~${portable}.sol`;
    return slot.split("/").at(-1) === nameInFile && name.length <= 230
      ? name
      : `${gameId}-save.sol`;
  }
  function downloadSOL(entry) {
    const binary = decodeSOL(entry.data);
    if (!binary) return;
    const bytes = byteArray(binary);
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/octet-stream" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = saveFilename(entry.key, solHeader(bytes));
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function importSOL(filename, bytes, name) {
    const tagged = filename.match(
      /^wc-sol~([^~]+)~(\d+)~([^~]+?)(?: \(\d+\))?\.sol$/i,
    );
    const data = encodeSOL(bytes);
    if (tagged) {
      if (tagged[1] !== gameId) throw new Error("这份 .sol 是从其他游戏页面导出的。");
      let slot;
      try {
        slot = decodeURIComponent(tagged[3]);
      } catch {
        throw new Error("存档文件名中的位置信息无效。");
      }
      const scope = scopes[Number(tagged[2])];
      const key = scope ? scope.prefix + slot : null;
      if (!scope || scopeOf(key) !== scope || slot.split("/").at(-1) !== name) {
        throw new Error("文件名与内置存档名称或当前游戏位置不匹配。");
      }
      return { key, data };
    }
    if (!name || name.includes("/") || !scopeOf(scopes[0].prefix + name)) {
      throw new Error("此 .sol 的内置存档名称无法映射到当前游戏。");
    }
    const existing = Object.keys(localStorage).filter(
      (key) => scopeOf(key) && key.split("/").at(-1) === name && decodeSOL(localStorage.getItem(key)),
    );
    const choices = [...new Set([...existing, ...scopes.map(({ prefix }) => prefix + name)])];
    return {
      key: existing.length > 1 ? null : existing[0] || choices[0],
      data,
      choices,
      name,
    };
  }
  function legacyEntries(value) {
    if (value?.format !== "westcreeper-flash-save" || value.version !== 1 || value.game !== gameId) {
      throw new Error("请选择本站为当前游戏导出的 JSON 备份。");
    }
    if (!Array.isArray(value.entries) || !value.entries.length || value.entries.length > maxEntries) {
      throw new Error("备份中的存档列表无效。");
    }
    const keys = new Set();
    for (const entry of value.entries) {
      if (!entry || !scopeOf(entry.key) || !decodeSOL(entry.data) || keys.has(entry.key)) {
        throw new Error("备份包含无效、重复或不属于当前游戏位置的条目，未修改任何存档。");
      }
      keys.add(entry.key);
    }
    return value.entries;
  }
  let rows = [],
    importing = false,
    reading = false,
    pausedPlayer = null,
    resumeOnClose = false,
    readVersion = 0;
  const selected = () =>
    rows.filter(
      (entry, i) => entry.key && list.querySelector(`[data-save-index="${i}"]`)?.checked,
    );
  const clearDownloads = () => {
    downloads.replaceChildren();
    downloads.hidden = true;
  };
  const updateButtons = () => {
    const empty = reading || !selected().length;
    exportButton.disabled = importing || empty;
    applyButton.disabled = empty;
  };
  const render = (entries, isImport) => {
    rows = entries;
    importing = isImport;
    list.replaceChildren();
    clearDownloads();
    entries.forEach((entry, index) => {
      const item = document.createElement("div");
      const label = document.createElement("label");
      label.className = "save-row";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.saveIndex = index;
      const text = document.createElement("span"),
        title = document.createElement("strong"),
        detail = document.createElement("small");
      function showDestination() {
        const scope = scopeOf(entry.key);
        checkbox.disabled = !scope;
        checkbox.checked = Boolean(scope && !scope.shared);
        title.textContent = scope ? entry.key.slice(scope.prefix.length) : entry.name;
        const place = !scope
          ? "请选择恢复位置"
          : scope.shared ? "共享位置 · 请核对归属" : "当前游戏专属位置";
        detail.textContent = `${place} · ${Math.ceil((entry.data.length * 3) / 4 / 1024)} KB${entry.key ? ` · ${entry.key}` : ""}`;
      }
      showDestination();
      text.append(title, detail);
      label.append(checkbox, text);
      item.append(label);
      if (entry.choices?.length > 1) {
        const destination = document.createElement("label");
        destination.className = "save-destination";
        destination.textContent = "恢复位置";
        const picker = document.createElement("select");
        if (!entry.key) {
          const empty = document.createElement("option");
          empty.value = "";
          empty.textContent = "请选择";
          picker.append(empty);
        }
        for (const key of entry.choices) {
          const option = document.createElement("option");
          option.value = key;
          option.textContent = `${scopeOf(key).shared ? "共享" : "游戏专属"} · ${key}`;
          picker.append(option);
        }
        picker.value = entry.key ?? "";
        picker.addEventListener("change", () => {
          entry.key = picker.value || null;
          showDestination();
          updateButtons();
        });
        destination.append(picker);
        item.append(destination);
      }
      list.append(item);
    });
    applyButton.hidden = cancelButton.hidden = !isImport;
    status.textContent = entries.length
      ? isImport
        ? "已读取备份，请核对并选择需要恢复的条目。"
        : "选择要备份的存档，然后导出 .sol。"
      : "未发现当前游戏专属或共享位置的存档。请先在游戏内保存，再打开这里。";
    updateButtons();
  };
  const refresh = () => {
    try {
      const entries = Object.keys(localStorage)
        .filter((key) => scopeOf(key))
        .map((key) => ({ key, data: localStorage.getItem(key) }))
        .filter((entry) => decodeSOL(entry.data));
      render(entries, false);
    } catch {
      render([], false);
      status.textContent = "浏览器阻止了存储访问，无法读取或恢复游戏存档。";
    }
  };
  list.addEventListener("change", () => {
    clearDownloads();
    updateButtons();
  });
  shell.querySelector("[data-player-saves]").addEventListener("click", () => {
    pausedPlayer = shell.querySelector("ruffle-player");
    resumeOnClose = false;
    try {
      const api = pausedPlayer?.ruffle();
      resumeOnClose = api && !api.suspended;
      api?.suspend();
    } catch {
      /* Player may still be loading. */
    }
    refresh();
    dialog.showModal();
  });
  dialog
    .querySelector("[data-save-close]")
    .addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    readVersion++;
    reading = false;
    if (resumeOnClose && pausedPlayer?.isConnected) {
      try {
        pausedPlayer.ruffle().resume();
      } catch {
        /* Failed player stays stopped. */
      }
    }
    pausedPlayer = null;
    resumeOnClose = false;
    fileInput.value = "";
    clearDownloads();
  });
  cancelButton.addEventListener("click", () => {
    readVersion++;
    reading = false;
    fileInput.value = "";
    refresh();
  });
  exportButton.addEventListener("click", () => {
    const entries = selected();
    if (reading || importing || !entries.length) return;
    clearDownloads();
    if (entries.length === 1) {
      downloadSOL(entries[0]);
      status.textContent = "已生成原始 .sol 存档。";
      return;
    }
    for (const entry of entries) {
      const scope = scopeOf(entry.key);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `${entry.key.slice(scope.prefix.length)}.sol${scope.shared ? "（共享）" : ""}`;
      button.title = entry.key;
      button.addEventListener("click", () => downloadSOL(entry));
      downloads.append(button);
    }
    downloads.hidden = false;
    status.textContent = `选中了 ${entries.length} 条存档，点击对应文件逐个下载。`;
  });
  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files);
    if (!files.length) return;
    const version = ++readVersion;
    reading = true;
    clearDownloads();
    status.textContent = "正在读取存档…";
    updateButtons();
    try {
      if (
        files.length > maxEntries ||
        files.reduce((total, file) => total + file.size, 0) > maxBackupSize
      ) {
        throw new Error("每批最多导入 256 个文件、合计 8 MB。");
      }
      const entries = [];
      for (const file of files) {
        const buffer = new Uint8Array(await file.arrayBuffer());
        if (version !== readVersion || !dialog.open) return;
        const name = solHeader(buffer);
        if (name !== null) entries.push(importSOL(file.name, buffer, name));
        else {
          if ((buffer[0] === 0 && buffer[1] === 191) || /\.sol$/i.test(file.name)) {
            throw new Error("无法读取这份 .sol，或该文件超过浏览器存档大小限制。");
          }
          if (files.length !== 1) {
            throw new Error("请单独导入旧版 JSON 备份，或一次选择多个 .sol。");
          }
          entries.push(...legacyEntries(JSON.parse(new TextDecoder().decode(buffer))));
        }
      }
      render(entries, true);
    } catch (error) {
      if (version !== readVersion) return;
      refresh();
      status.textContent =
        error instanceof SyntaxError
          ? "文件不是有效的 JSON 备份，未修改任何存档。"
          : error.message;
    } finally {
      if (version === readVersion) {
        reading = false;
        fileInput.value = "";
        updateButtons();
      }
    }
  });
  applyButton.addEventListener("click", () => {
    const entries = selected();
    if (reading || !importing || !entries.length) return;
    if (new Set(entries.map((entry) => entry.key)).size !== entries.length) {
      status.textContent = "多份存档选中了同一恢复位置，请只选一份或调整恢复位置。";
      return;
    }
    const shared = entries.some((entry) => scopeOf(entry.key).shared);
    if (
      !confirm(
        `导入 ${entries.length} 条存档将结束当前这一局并覆盖同名进度。${shared ? "包含共享位置，可能影响其他游戏。" : ""}请确认已备份旧进度并关闭其他游戏标签页。继续导入？`,
      )
    )
      return;
    let backup = [],
      written = [];
    try {
      // Disconnect destroys Ruffle and flushes old data BEFORE replacing it.
      shell.dispatchEvent(new Event("player-stop-for-import"));
      resumeOnClose = false;
      backup = entries.map((entry) => ({
        key: entry.key,
        data: localStorage.getItem(entry.key),
      }));
      for (const entry of entries) {
        localStorage.setItem(entry.key, entry.data);
        written.push(entry.key);
      }
      refresh();
      status.textContent =
        "导入完成。关闭此窗口，点击「开始游戏」读取恢复的进度。";
    } catch {
      let restored = true;
      for (const entry of backup
        .filter((item) => written.includes(item.key))
        .reverse()) {
        try {
          if (entry.data === null) localStorage.removeItem(entry.key);
          else localStorage.setItem(entry.key, entry.data);
        } catch {
          restored = false;
        }
      }
      status.textContent = restored
        ? "导入失败，可能是存储空间不足或浏览器限制；已撤回本次写入。"
        : "导入失败，部分旧存档未能恢复。请保留备份文件，释放空间后重新导入。";
    }
  });
})();
