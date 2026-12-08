const FILE_LIMIT = 5000;
const DIRECTORY_LIMIT = 25000;
const PAGE_SIZE = 30;
const isSol = (name) => /\.sol$/i.test(name);

export function selectedSolFiles(files) {
  const result = { files: [], skipped: 0, truncated: false };
  for (const file of files) {
    if (!isSol(file.name)) continue;
    if (result.files.length >= FILE_LIMIT) {
      result.truncated = true;
      break;
    }
    const path = file.webkitRelativePath || file.name;
    const directory = path.slice(0, Math.max(0, path.lastIndexOf('/'))) || '所选文件夹';
    result.files.push({ name: file.name, directory, source: file });
  }
  return result;
}

export async function scanSolDirectory(root) {
  const result = { files: [], skipped: 0, truncated: false };
  const folders = [{ handle: root, directory: root.name }];
  let visited = 0;
  while (folders.length) {
    const { handle, directory } = folders.pop();
    if (++visited > DIRECTORY_LIMIT) return { ...result, truncated: true };
    try {
      for await (const child of handle.values()) {
        if (child.kind === 'directory') {
          if (visited + folders.length >= DIRECTORY_LIMIT) return { ...result, truncated: true };
          folders.push({ handle: child, directory: `${directory}/${child.name}` });
        } else if (isSol(child.name)) {
          if (result.files.length >= FILE_LIMIT) return { ...result, truncated: true };
          result.files.push({
            name: child.name,
            directory,
            async getFile() { return child.getFile(); },
          });
        }
      }
    } catch {
      result.skipped++;
    }
  }
  return result;
}

function desktopBridge(webview) {
  let sequence = 0;
  const pending = new Map();
  webview.addEventListener('message', ({ data }) => {
    const job = pending.get(data?.request);
    if (!job) return;
    pending.delete(data.request);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.value);
  });
  return (action, id) => new Promise((resolve, reject) => {
    const request = ++sequence;
    pending.set(request, { resolve, reject });
    try { webview.postMessage({ request, action, id }); }
    catch (error) {
      pending.delete(request);
      reject(error);
    }
  });
}

export function mountSolScanner(editor, openFile) {
  const panel = editor.querySelector('[data-sol-scanner]');
  if (!panel) return;
  const get = (name) => panel.querySelector(`[data-sol-scan-${name}]`);
  const folder = get('folder');
  const defaults = get('default');
  const picker = get('picker');
  const status = get('status');
  const filter = panel.querySelector('#sol-scan-filter');
  const results = get('results');
  const rows = get('rows');
  const range = get('range');
  const previous = get('prev');
  const next = get('next');
  const native = document.documentElement.classList.contains('sol-desktop') && window.chrome?.webview;
  const desktop = native ? desktopBridge(native) : null;
  const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  let files = [];
  let page = 1;
  let busy = false;

  function say(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function action(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sol-row-button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await handler(); }
      catch (error) { say(error.message || '无法完成此操作。'); }
      finally { button.disabled = false; }
    });
    return button;
  }

  async function load(entry) {
    if (desktop) {
      return openFile({ name: entry.name, size: entry.size, async arrayBuffer() {
        const response = await fetch(`/saves/${entry.id}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('文件已移动、无法读取或超过大小上限。请重新扫描。');
        return response.arrayBuffer();
      } });
    }
    return openFile(entry.source || await entry.getFile());
  }

  async function locate(entry) {
    if (desktop) return desktop('reveal', entry.id);
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(entry.directory);
        say(`已复制相对目录：${entry.directory}`);
        return;
      } catch { /* The selected path is also available as text. */ }
    }
    window.prompt('复制相对于所选文件夹的目录', entry.directory);
  }

  function render() {
    const query = filter.value.trim().toLowerCase();
    const matching = files.filter(({ name, directory }) => `${name} ${directory}`.toLowerCase().includes(query));
    const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
    page = Math.min(page, pages);
    const start = (page - 1) * PAGE_SIZE;
    const content = document.createDocumentFragment();
    for (const entry of matching.slice(start, start + PAGE_SIZE)) {
      const row = document.createElement('tr');
      row.insertCell().textContent = entry.name;
      row.insertCell().textContent = entry.directory;
      const actions = document.createElement('div');
      actions.className = 'sol-row-actions';
      actions.append(action('编辑', () => load(entry)), action(desktop ? '打开所在文件夹' : '复制目录', () => locate(entry)));
      row.insertCell().append(actions);
      content.append(row);
    }
    rows.replaceChildren(content);
    previous.disabled = page <= 1;
    next.disabled = page >= pages;
    range.textContent = matching.length ? `第 ${page} / ${pages} 页 · ${matching.length} 个文件` : '没有符合筛选条件的文件';
  }

  async function scan(task) {
    if (busy) return;
    busy = true;
    defaults.disabled = folder.disabled = true;
    const previousStatus = status.textContent;
    say('正在扫描 .sol 文件…');
    try {
      const found = await task();
      if (!found) { say(previousStatus); return; }
      files = found.files.sort((a, b) => compare.compare(a.name, b.name) || compare.compare(a.directory, b.directory));
      page = 1;
      filter.value = '';
      results.hidden = !files.length;
      render();
      const message = files.length ? `找到 ${files.length} 个 .sol 文件。` : '所选范围内没有找到 .sol 文件。';
      say(message + (found.truncated ? '已达到扫描上限，可以改选更小的文件夹。' : '') + (found.skipped ? `有 ${found.skipped} 个项目无法读取。` : ''));
    } catch (error) {
      say(error.name === 'AbortError' ? previousStatus : '无法扫描目录。' + error.message);
    } finally {
      busy = false;
      defaults.disabled = folder.disabled = false;
    }
  }

  panel.hidden = false;
  if (desktop) {
    defaults.hidden = false;
    get('help').textContent = '扫描 Flash Player、Ruffle 和旧版浏览器的常见存档目录，也可以选择游戏的安装或备份目录。';
    defaults.addEventListener('click', () => scan(() => desktop('scan-defaults')));
  }
  folder.addEventListener('click', () => {
    if (desktop) scan(() => desktop('scan-folder'));
    else if (window.showDirectoryPicker) scan(async () => scanSolDirectory(await window.showDirectoryPicker({ mode: 'read' })));
    else picker.click();
  });
  picker.addEventListener('change', () => {
    scan(() => selectedSolFiles(picker.files));
    picker.value = '';
  });
  filter.addEventListener('input', () => { page = 1; render(); });
  previous.addEventListener('click', () => { page--; render(); });
  next.addEventListener('click', () => { page++; render(); });
}
