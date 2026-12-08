import {
  addSolField, availableSolTypes, canAddSolField, canDeleteSolField, changeSolField, deleteSolField, fieldInput,
  fieldPath, findSolField, MAX_SOL_SIZE, parseSol, parseSolPath, parseSolValue, SOL_TYPES, solPathVersion,
} from './sol-format.mjs?v=2';
import { sortSolFields } from './sol-sort.mjs';
import { mountSolScanner } from './sol-scan.mjs?v=2';

const editor = document.querySelector('[data-sol-editor]');
const find = (selector) => editor.querySelector(selector);
const picker = find('#sol-file');
const dropTarget = find('[data-sol-drop]');
const fileSummary = find('[data-sol-file-summary]');
const workspace = find('[data-sol-workspace]');
const filter = find('#sol-filter');
const rows = find('[data-sol-rows]');
const breadcrumbs = find('[data-sol-crumbs]');
const inspector = find('[data-sol-inspector]');
const inspectorTitle = find('#sol-edit-title');
const status = find('[data-sol-status]');
const error = find('[data-sol-error]');
const pageSize = find('#sol-page-size');
const pageInput = find('#sol-page-number');
const previousPage = find('[data-sol-prev]');
const nextPage = find('[data-sol-next]');
const undoButton = find('[data-sol-undo]');
const addButton = find('[data-sol-add]');
const sortButtons = Array.from(editor.querySelectorAll('[data-sol-sort]'));
const sortByMode = { list: null, directory: null };
const sortedByMode = { list: null, directory: null };

const BYTE_EDITOR_LIMIT = 65536;
const kinds = { ...SOL_TYPES, vector: '向量', dictionary: '字典', entry: '键值对', reference: '引用', unsupported: '保留类型' };
const history = [];
let historyBytes = 0;
let file;
let filename;
let originalBytes;
let downloadedBytes;
let parents = [];
let labels = [];
let selected;
let folder;
let mode = 'list';
let page = 1;
let pageCount = 1;
let revision = 0;
let loadId = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className = 'button') {
  const node = element('button', className, text);
  node.type = 'button';
  return node;
}

const clip = (text, length = 160) => text.length > length ? text.slice(0, length - 1) + '…' : text;
const nameOf = (field) => field.name || '（空名称）';

function notifyError(message = '') {
  error.textContent = message;
  error.hidden = !message;
}

function updateStatus(message = '') {
  status.textContent = [
    file.fields.length.toLocaleString() + ' 个变量',
    revision ? revision.toLocaleString() + ' 次编辑' : '暂无修改',
    message,
  ].filter(Boolean).join(' · ');
  undoButton.disabled = !history.length;
}

function describe(field) {
  const { value, kind } = field;
  if (field.children) return field.children.length.toLocaleString() + ' 项';
  if (kind === 'reference') return '引用 #' + value;
  if (kind === 'bytes') return value.length.toLocaleString() + ' 字节';
  if (kind === 'string' || kind === 'xml') return value === '' ? '（空字符串）' : clip(clip(value, 256).replace(/\s+/g, ' '), 70);
  if (kind === 'date') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '无效日期' : date.toISOString();
  }
  return value === undefined ? '—' : fieldInput(field);
}

function index(fields, parent) {
  for (const field of fields) {
    parents[field.id] = parent;
    labels[field.id] = clip(fieldPath(parent ? labels[parent.id] : '', { name: clip(field.name, 512), slot: field.slot }), 1024);
    if (field.children) index(field.children, field);
  }
}

function pathOf(field) {
  let path = [];
  for (let node = field; node; node = parents[node.id]) path.push(node);
  return path.reverse().reduce(fieldPath, '');
}

function getField(path) {
  if (!path) return undefined;
  try { return findSolField(file, path); } catch { return undefined; }
}

function setFolder(field) {
  folder = field;
  page = 1;
  filter.value = '';
  renderBrowser();
  select(field);
}

function renderBreadcrumbs() {
  breadcrumbs.hidden = mode !== 'directory';
  if (breadcrumbs.hidden) return;
  const root = button('根目录', 'sol-crumb');
  root.addEventListener('click', () => setFolder(undefined));
  breadcrumbs.replaceChildren(root);
  const trail = [];
  for (let node = folder; node; node = parents[node.id]) trail.unshift(node);
  for (const node of trail) {
    const crumb = button(clip(nameOf(node), 50), 'sol-crumb');
    crumb.title = nameOf(node);
    if (node === folder) crumb.setAttribute('aria-current', 'location');
    crumb.addEventListener('click', () => setFolder(node));
    const separator = element('span', '', '/');
    separator.setAttribute('aria-hidden', 'true');
    breadcrumbs.append(separator, crumb);
  }
}

function row(field) {
  const tr = element('tr');
  const title = mode === 'list' ? labels[field.id] : nameOf(field);
  const name = button(clip(title), 'sol-item-name');
  name.title = title;
  name.dataset.field = field.id;
  name.classList.toggle('is-folder', Boolean(field.children));
  name.setAttribute('aria-pressed', String(selected === field));
  name.addEventListener('click', () => {
    select(field);
    revealInspector();
  });
  const cell = element('td');
  cell.append(name);
  const type = element('td');
  type.append(element('span', 'sol-type', kinds[field.kind]));
  const value = element('td', 'sol-cell-value', describe(field));
  const actions = element('td');
  const group = element('div', 'sol-row-actions');
  if (field.children) {
    const open = button('进入', 'sol-row-button');
    open.setAttribute('aria-label', '进入 ' + title);
    open.addEventListener('click', () => {
      mode = 'directory';
      setFolder(field);
    });
    group.append(open);
  }
  if (canDeleteSolField(field)) {
    const remove = button('删除', 'sol-row-button sol-remove');
    remove.setAttribute('aria-label', '删除 ' + title);
    remove.addEventListener('click', () => removeField(field));
    group.append(remove);
  }
  actions.append(group);
  tr.append(cell, type, value, actions);
  return tr;
}

function sortFields(fields) {
  const sort = sortByMode[mode];
  for (const control of sortButtons) {
    const heading = control.parentElement;
    const direction = control.dataset.solSort === sort?.column ? sort.direction : '';
    if (direction) heading.setAttribute('aria-sort', direction);
    else heading.removeAttribute('aria-sort');
    control.lastElementChild.textContent = direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕';
  }
  if (!sort) return fields;
  const cached = sortedByMode[mode];
  if (cached?.source === fields && cached.sort === sort) return cached.fields;

  const textKey = sort.column === 'type' ? (field) => kinds[field.kind] : (field) => {
    return mode === 'directory' ? field.name : labels[field.id];
  };
  const ordered = sortSolFields(fields, sort, textKey);
  sortedByMode[mode] = { source: fields, sort, fields: ordered };
  return ordered;
}

function renderBrowser() {
  for (const toggle of editor.querySelectorAll('[data-sol-mode]')) {
    toggle.setAttribute('aria-pressed', String(toggle.dataset.solMode === mode));
  }
  find('[data-sol-name-heading]').textContent = mode === 'list' ? '字段路径' : '字段名';
  filter.placeholder = mode === 'list' ? '搜索名称或路径' : '搜索当前目录';
  filter.setAttribute('aria-label', filter.placeholder);
  addButton.disabled = mode === 'directory' && Boolean(folder) && !canAddSolField(folder);
  addButton.title = addButton.disabled ? '此目录的结构由类或容器定义' : '';
  const query = filter.value.trim().toLocaleLowerCase();
  const fields = sortFields(mode === 'directory' ? folder?.children ?? file.roots : file.fields);
  const matched = query ? fields.filter((field) => (mode === 'directory' ? field.name : labels[field.id]).toLocaleLowerCase().includes(query)) : fields;
  const size = Number(pageSize.value);
  pageCount = Math.max(1, Math.ceil(matched.length / size));
  page = Math.max(1, Math.min(page, pageCount));
  const start = (page - 1) * size;
  const visible = matched.slice(start, start + size);
  rows.replaceChildren(...visible.map(row));
  find('.sol-table-wrap').scrollTop = 0;
  if (!visible.length) {
    const empty = element('td', 'sol-empty', query ? '没有找到匹配的变量。' : '这个目录没有变量。');
    empty.colSpan = 4;
    const tr = element('tr');
    tr.append(empty);
    rows.append(tr);
  }
  find('[data-sol-range]').textContent = matched.length
    ? (start + 1).toLocaleString() + '–' + (start + visible.length).toLocaleString() + ' / ' + matched.length.toLocaleString() + ' 项'
    : '0 项';
  pageInput.value = page;
  pageInput.max = pageCount;
  pageInput.disabled = pageCount === 1;
  find('[data-sol-go]').disabled = pageCount === 1;
  find('[data-sol-page-count]').textContent = '/ ' + pageCount;
  previousPage.disabled = page <= 1;
  nextPage.disabled = page >= pageCount;
  renderBreadcrumbs();
}

function revealInspector() {
  if (window.matchMedia('(max-width: 900px)').matches) {
    inspectorTitle.scrollIntoView({ block: 'start' });
    inspectorTitle.focus({ preventScroll: true });
  }
}

function typeOptions(select, types, preferred) {
  const options = types.map((kind) => {
    const option = element('option', '', kinds[kind]);
    option.value = kind;
    return option;
  });
  select.replaceChildren(...options);
  select.value = types.includes(preferred) ? preferred : 'string';
}

function inputFor(kind, value) {
  let node;
  if (kind === 'boolean') {
    node = element('select');
    for (const [value, label] of [['true', '真（true）'], ['false', '假（false）']]) {
      const option = element('option', '', label);
      option.value = value;
      node.append(option);
    }
  } else if (['string', 'bytes', 'xml'].includes(kind)) {
    node = element('textarea');
    node.rows = kind === 'string' ? 3 : 5;
    node.spellcheck = false;
  } else {
    node = element('input');
    node.type = 'text';
    node.autocomplete = 'off';
  }
  node.id = 'sol-value';
  node.value = value;
  return node;
}

function defaultInput(kind) {
  if (kind === 'boolean') return 'false';
  if (['number', 'integer', 'date'].includes(kind)) return '0';
  return '';
}

function valueEditor(form, type, field) {
  const group = element('div');
  const label = element('label');
  label.htmlFor = 'sol-value';
  group.append(label);
  let input;
  let lastKind = type.value;
  const drafts = new Map();
  function sync() {
    if (input) drafts.set(lastKind, input.value);
    input?.remove();
    input = undefined;
    const kind = type.value;
    lastKind = kind;
    group.hidden = ['null', 'undefined', 'object', 'array'].includes(kind);
    if (group.hidden) return;
    const startValue = field?.kind === kind ? fieldInput(field) : defaultInput(kind);
    label.textContent = { date: '时间戳（毫秒）', bytes: '十六进制字节' }[kind] ?? '变量值';
    input = inputFor(kind, drafts.get(kind) ?? startValue);
    group.append(input);
  }
  form.append(group);
  type.addEventListener('change', sync);
  sync();
  return {
    read() {
      const value = parseSolValue(type.value, input?.value ?? '', field);
      if (type.value === 'bytes' && value.length > BYTE_EDITOR_LIMIT) throw new Error('字节数组超过 64 KiB 编辑上限');
      return value;
    },
    sync,
  };
}

function fieldLabel(name, target) {
  const label = element('label', '', name);
  label.htmlFor = target;
  return label;
}

function select(field) {
  selected = field;
  for (const name of rows.querySelectorAll('[data-field]')) name.setAttribute('aria-pressed', String(Number(name.dataset.field) === field?.id));
  inspectorTitle.textContent = '变量详情';
  inspector.replaceChildren();
  if (!field) {
    inspector.append(element('p', 'sol-hint', '选择一个变量即可查看或编辑。'));
    return;
  }
  const path = pathOf(field);
  inspector.append(element('p', 'sol-path', path));
  inspector.append(element('p', 'sol-hint', [kinds[field.kind], field.detail, field.children ? describe(field) : ''].filter(Boolean).join(' · ')));
  const types = availableSolTypes(field.embedded ? 3 : field.version, field);
  if (types.length && (field.kind !== 'bytes' || field.value.length <= BYTE_EDITOR_LIMIT)) {
    const form = element('form', 'sol-form');
    const type = element('select');
    type.id = 'sol-type';
    typeOptions(type, types, field.kind);
    type.disabled = types.length === 1;
    form.append(fieldLabel('变量类型', type.id), type);
    const value = valueEditor(form, type, field);
    const feedback = element('p', 'sol-field-note');
    feedback.setAttribute('role', 'status');
    const formActions = element('div', 'sol-actions');
    const apply = button('应用修改', 'button button-primary');
    apply.type = 'submit';
    formActions.append(apply);
    form.append(feedback, formActions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        const next = changeSolField(file, field, type.value, value.read());
        if (next === file) {
          feedback.textContent = '变量没有变化。';
          return;
        }
        if (field.children?.length && type.value !== field.kind && !window.confirm('转换类型会移除该变量的子项。继续吗？')) return;
        commit(next, '修改已应用', path, field.id);
      } catch (exception) {
        feedback.textContent = exception.message;
      }
    });
    inspector.append(form);
  } else if (!field.children) {
    inspector.append(element('p', 'sol-hint', describe(field) + '（只读）'));
  }
  const actions = element('div', 'sol-actions sol-inspector-actions');
  if (field.children) {
    const open = button('查看目录');
    open.addEventListener('click', () => {
      mode = 'directory';
      setFolder(field);
      find('#sol-fields-title').scrollIntoView({ block: 'nearest' });
    });
    actions.append(open);
    if (canAddSolField(field)) {
      const add = button('在此新建');
      add.addEventListener('click', () => showAdd(field));
      actions.append(add);
    }
  }
  if (field.target) {
    const jump = button('查看被引用变量');
    jump.addEventListener('click', () => select(field.target));
    actions.append(jump);
  }
  if (canDeleteSolField(field)) {
    const remove = button('删除变量', 'button sol-remove');
    remove.addEventListener('click', () => removeField(field));
    actions.append(remove);
  }
  if (actions.children.length) inspector.append(actions);
}

function showAdd(parent) {
  inspectorTitle.textContent = '新增变量';
  const form = element('form', 'sol-form');
  const path = element('input');
  path.id = 'sol-new-path';
  path.type = 'text';
  path.autocomplete = 'off';
  path.required = true;
  path.placeholder = '例如 progress.gold';
  if (parent) path.value = pathOf(parent) + (parent.denseCount !== undefined ? '[' + parent.denseCount + ']' : '.');
  const help = element('p', 'sol-hint', '支持点号和 [索引]。缺少的中间层会自动创建。');
  help.id = 'sol-new-path-note';
  path.setAttribute('aria-describedby', help.id);
  const type = element('select');
  type.id = 'sol-new-type';
  typeOptions(type, availableSolTypes(parent?.embedded ? 3 : parent?.version ?? file.version), 'string');
  form.append(fieldLabel('字段路径', path.id), path, help, fieldLabel('变量类型', type.id), type);
  const value = valueEditor(form, type);
  path.addEventListener('input', () => {
    try {
      const version = solPathVersion(file, parseSolPath(path.value));
      const types = availableSolTypes(version);
      if (type.options.length !== types.length) {
        typeOptions(type, types, type.value);
        value.sync();
      }
    } catch {
      // An unfinished path is validated on submission.
    }
  });
  const feedback = element('p', 'sol-field-note');
  feedback.setAttribute('role', 'status');
  const actions = element('div', 'sol-actions');
  const create = button('创建变量', 'button button-primary');
  create.type = 'submit';
  const cancel = button('取消');
  cancel.addEventListener('click', () => select(selected));
  actions.append(create, cancel);
  form.append(feedback, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const parts = parseSolPath(path.value);
      const next = addSolField(file, parts, type.value, value.read());
      commit(next, '已新增变量', path.value);
    } catch (exception) {
      feedback.textContent = exception.message;
    }
  });
  inspector.replaceChildren(form);
  revealInspector();
  path.focus({ preventScroll: true });
}

function removeField(field) {
  if (field.children?.length || field.slot === 'dense') {
    const prompt = field.slot === 'dense'
      ? '删除数组项后，后续索引会前移。要删除 ' + clip(nameOf(field), 50) + ' 吗？'
      : '删除 ' + clip(nameOf(field), 50) + ' 及其中的变量吗？';
    if (!window.confirm(prompt)) return;
  }
  try {
    const parent = parents[field.id];
    const currentFolder = folder === field ? parent : folder;
    commit(deleteSolField(file, field, parent), '已删除变量', pathOf(parent), undefined, currentFolder);
  } catch (exception) {
    notifyError(exception.message);
    error.scrollIntoView({ block: 'nearest' });
  }
}

function showFile(next, folderPath, selectPath, selectedId) {
  file = next;
  sortedByMode.list = sortedByMode.directory = null;
  parents = [];
  labels = [];
  index(file.roots);
  folder = getField(folderPath);
  if (!folder?.children) folder = undefined;
  selected = getField(selectPath) ?? file.fields[selectedId];
  renderBrowser();
  select(selected);
}

function commit(next, message, selectPath, selectedId, nextFolder = folder) {
  const entry = { bytes: file.bytes, folder: pathOf(folder), selected: pathOf(selected) };
  history.push(entry);
  historyBytes += entry.bytes.length;
  while (history.length > 1 && (history.length > 20 || historyBytes > MAX_SOL_SIZE)) historyBytes -= history.shift().bytes.length;
  revision++;
  notifyError();
  showFile(next, pathOf(nextFolder), selectPath, selectedId);
  updateStatus(message);
  const feedback = inspector.querySelector('.sol-field-note');
  if (feedback) feedback.textContent = message;
}

undoButton.addEventListener('click', () => {
  const entry = history.pop();
  if (!entry) return;
  historyBytes -= entry.bytes.length;
  revision--;
  notifyError();
  showFile(parseSol(entry.bytes), entry.folder, entry.selected);
  updateStatus('已撤销上一步');
});

function load(bytes, name) {
  const next = parseSol(bytes);
  filename = name;
  originalBytes = next.bytes;
  downloadedBytes = undefined;
  revision = 0;
  history.length = 0;
  historyBytes = 0;
  page = 1;
  filter.value = '';
  workspace.hidden = false;
  showFile(next, '', '', next.roots.find((field) => field.edit)?.id);
  const sharedName = next.name && next.name !== filename.replace(/\.sol$/i, '') ? ' · ' + next.name : '';
  fileSummary.textContent = filename + ' · AMF' + next.version + sharedName;
  updateStatus(next.sizeMismatch ? '原存档的文件头长度与实际大小不同' : '');
}

function mayReplace() {
  return !file || file.bytes === originalBytes || file.bytes === downloadedBytes || window.confirm('当前存档有尚未下载的修改。要打开其他文件吗？');
}

async function openFile(selectedFile) {
  if (!selectedFile || !mayReplace()) return;
  const currentLoad = ++loadId;
  notifyError();
  try {
    if (selectedFile.size > MAX_SOL_SIZE) throw new Error('存档超过 32 MB 上限');
    const bytes = new Uint8Array(await selectedFile.arrayBuffer());
    if (currentLoad !== loadId) return;
    if (bytes.byteLength > MAX_SOL_SIZE) throw new Error('存档超过 32 MB 上限');
    load(bytes, selectedFile.name);
    return true;
  } catch (exception) {
    if (currentLoad === loadId) notifyError('无法打开存档。' + exception.message);
  }
}

find('[data-sol-controls]').hidden = false;
mountSolScanner(editor, async (source) => {
  if (await openFile(source)) workspace.scrollIntoView({ block: 'start' });
});
find('[data-sol-open]').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  openFile(picker.files[0]);
  picker.value = '';
});
dropTarget.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  dropTarget.classList.add('is-dragging');
});
dropTarget.addEventListener('dragleave', (event) => {
  if (!dropTarget.contains(event.relatedTarget)) dropTarget.classList.remove('is-dragging');
});
dropTarget.addEventListener('drop', (event) => {
  event.preventDefault();
  dropTarget.classList.remove('is-dragging');
  if (event.dataTransfer.files.length > 1) notifyError('请一次拖入一个 .sol 文件。');
  else openFile(event.dataTransfer.files[0]);
});
for (const toggle of editor.querySelectorAll('[data-sol-mode]')) {
  toggle.addEventListener('click', () => {
    if (mode === toggle.dataset.solMode) return;
    mode = toggle.dataset.solMode;
    page = 1;
    renderBrowser();
  });
}
for (const control of sortButtons) {
  control.addEventListener('click', () => {
    const column = control.dataset.solSort;
    const previous = sortByMode[mode];
    const direction = previous?.column === column && previous.direction === 'ascending' ? 'descending' : 'ascending';
    sortByMode[mode] = { column, direction };
    page = 1;
    renderBrowser();
  });
}
filter.addEventListener('input', () => {
  page = 1;
  renderBrowser();
});
pageSize.addEventListener('change', () => {
  page = 1;
  renderBrowser();
});
previousPage.addEventListener('click', () => { page--; renderBrowser(); });
nextPage.addEventListener('click', () => { page++; renderBrowser(); });
find('[data-sol-page-jump]').addEventListener('submit', (event) => {
  event.preventDefault();
  page = Math.trunc(Number(pageInput.value)) || 1;
  renderBrowser();
});
addButton.addEventListener('click', () => showAdd(mode === 'directory' ? folder : undefined));
find('[data-sol-download]').addEventListener('click', () => {
  notifyError();
  const url = URL.createObjectURL(new Blob([file.bytes], { type: 'application/octet-stream' }));
  const link = element('a');
  link.href = url;
  link.download = /\.sol$/i.test(filename) ? filename : filename + '.sol';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  downloadedBytes = file.bytes;
  updateStatus('已生成下载文件');
});
