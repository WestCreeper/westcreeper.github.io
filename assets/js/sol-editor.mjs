import { exportSol, fieldInput, MAX_SOL_SIZE, parseFieldInput, parseSol, sampleSol } from './sol-format.mjs';

const editor = document.querySelector('[data-sol-editor]');
const find = (selector) => editor.querySelector(selector);
const picker = find('#sol-file');
const dropTarget = find('[data-sol-drop]');
const fileSummary = find('[data-sol-file-summary]');
const workspace = find('[data-sol-workspace]');
const filter = find('#sol-filter');
const tree = find('[data-sol-tree]');
const inspector = find('[data-sol-inspector]');
const status = find('[data-sol-status]');
const error = find('[data-sol-error]');
const edits = new Map();
const BYTE_EDITOR_LIMIT = 65536;
const PAGE_SIZE = 100;
const kinds = {
  object: '对象', array: '数组', vector: '向量', dictionary: '字典', entry: '键值对', reference: '引用',
  number: '数字', integer: '整数', boolean: '布尔值', string: '字符串', date: '日期', xml: 'XML', bytes: '字节数组',
  null: 'null', undefined: 'undefined', unsupported: '保留类型',
};
let file;
let filename;
let selected;
let paths = [];
let loadId = 0;
let downloaded = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const fieldName = (field) => field.name || '（空名称）';
const truncate = (value, length = 64) => value.length > length ? `${value.slice(0, length)}…` : value;
const currentValue = (field) => edits.has(field.id) ? edits.get(field.id) : field.value;
const editable = (field) => field.edit && (field.kind !== 'bytes' || currentValue(field).length <= BYTE_EDITOR_LIMIT);

function notifyError(message = '') {
  error.textContent = message;
  error.hidden = !message;
}

function updateStatus(message = '') {
  status.textContent = [
    `${file.fields.length.toLocaleString()} 个字段`,
    edits.size ? `已修改 ${edits.size.toLocaleString()} 项` : '暂无修改',
    message,
  ].filter(Boolean).join(' · ');
}

function describe(field) {
  const value = currentValue(field);
  if (field.children) return `${kinds[field.kind]} · ${field.children.length.toLocaleString()} 项`;
  if (field.kind === 'reference') return `引用 #${value}`;
  if (field.kind === 'bytes') return `${value.length.toLocaleString()} 字节`;
  if (field.kind === 'string' || field.kind === 'xml') return value === '' ? '（空字符串）' : truncate(truncate(value, 256).replace(/\s+/g, ' '));
  if (field.kind === 'date') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '无效日期' : date.toISOString();
  }
  if (field.kind === 'boolean') return value ? 'true' : 'false';
  return value === undefined ? kinds[field.kind] : fieldInput(field, value);
}

function labelRow(field, path) {
  const label = path ? paths[field.id].label : fieldName(field);
  const name = element('span', 'sol-key', truncate(label, 180));
  const value = element('span', 'sol-preview', describe(field));
  const row = document.createDocumentFragment();
  row.append(name, value);
  return row;
}

function fieldRow(field, searchResult) {
  const item = element('li', 'sol-node');
  if (field.children?.length && !searchResult) {
    const group = element('details', 'sol-branch');
    const summary = element('summary', 'sol-row');
    summary.append(labelRow(field, false));
    group.append(summary);
    group.addEventListener('toggle', () => {
      if (group.open && !group.querySelector('ul')) group.append(fieldList(field.children));
    });
    item.append(group);
  } else {
    const button = element('button', 'sol-row');
    button.type = 'button';
    button.dataset.solField = field.id;
    button.setAttribute('aria-pressed', String(selected === field));
    button.append(labelRow(field, searchResult));
    item.append(button);
  }
  return item;
}

function fieldList(fields, searchResults = false) {
  const list = element('ul', 'sol-list');
  let rendered = 0;
  function appendPage() {
    list.querySelector(':scope > .sol-more')?.remove();
    for (const field of fields.slice(rendered, rendered + PAGE_SIZE)) list.append(fieldRow(field, searchResults));
    rendered += PAGE_SIZE;
    if (rendered >= fields.length) return;
    const extra = element('li', 'sol-more');
    const button = element('button', 'button', `再显示 ${Math.min(PAGE_SIZE, fields.length - rendered)} 项`);
    button.type = 'button';
    button.addEventListener('click', () => {
      const firstNew = list.childElementCount - 1;
      appendPage();
      const item = list.children[firstNew];
      item?.querySelector('button, summary')?.focus();
    }, { once: true });
    extra.append(button);
    list.append(extra);
  }
  appendPage();
  return list;
}

function renderTree() {
  const query = filter.value.trim().toLocaleLowerCase();
  const fields = query ? file.fields.filter((field) => paths[field.id].search.includes(query)) : file.roots;
  tree.replaceChildren(fields.length ? fieldList(fields, Boolean(query)) : element('p', 'sol-hint', query ? '没有找到匹配字段。' : '此存档还没有字段。'));
}

function refreshRow(field) {
  const row = tree.querySelector(`[data-sol-field="${field.id}"]`);
  if (row) row.querySelector('.sol-preview').textContent = describe(field);
}

function sameValue(left, right) {
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    return left.length === right.length && left.every((value, i) => value === right[i]);
  }
  return Object.is(left, right);
}

function valueForm(field) {
  const form = element('form', 'sol-form');
  const label = element('label', '', field.kind === 'date' ? '时间戳（毫秒）' : field.kind === 'bytes' ? '十六进制字节' : '字段值');
  label.htmlFor = 'sol-value';
  let input;
  if (field.kind === 'boolean') {
    input = element('select');
    for (const [value, text] of [['true', '真（true）'], ['false', '假（false）']]) {
      const option = element('option', '', text);
      option.value = value;
      input.append(option);
    }
  } else if (['xml', 'bytes', 'string'].includes(field.kind)) {
    input = element('textarea');
    input.rows = field.kind === 'string' ? 3 : 6;
    input.spellcheck = false;
  } else {
    input = element('input');
    input.type = 'text';
    input.autocomplete = 'off';
  }
  input.id = 'sol-value';
  input.value = fieldInput(field, currentValue(field));
  const note = element('p', 'sol-field-note');
  note.id = 'sol-field-message';
  note.setAttribute('role', 'status');
  input.setAttribute('aria-describedby', note.id);
  const actions = element('div', 'sol-actions');
  const apply = element('button', 'button button-primary', '应用修改');
  apply.type = 'submit';
  const restore = element('button', 'button button-text', '恢复原值');
  restore.type = 'button';
  restore.disabled = !edits.has(field.id);
  actions.append(apply, restore);
  form.append(label, input, note, actions);

  function applyValue(value, message) {
    if (sameValue(value, field.value)) edits.delete(field.id);
    else edits.set(field.id, value);
    downloaded = false;
    input.removeAttribute('aria-invalid');
    note.textContent = message;
    restore.disabled = !edits.has(field.id);
    refreshRow(field);
    updateStatus();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const value = parseFieldInput(field, input.value);
      if (field.kind === 'bytes' && value.length > BYTE_EDITOR_LIMIT) throw new Error('字节数组超过 64 KiB 编辑上限');
      applyValue(value, '已应用。');
    } catch (exception) {
      input.setAttribute('aria-invalid', 'true');
      note.textContent = exception.message;
      input.focus();
    }
  });
  restore.addEventListener('click', () => {
    input.value = fieldInput(field);
    applyValue(field.value, '已恢复原值。');
    input.focus();
  });
  return form;
}

function select(field) {
  const previous = tree.querySelector('[aria-pressed="true"]');
  previous?.setAttribute('aria-pressed', 'false');
  selected = field;
  inspector.replaceChildren();
  if (!field) {
    inspector.append(element('p', 'sol-hint', '选择一个字段即可查看或编辑。'));
    return;
  }
  tree.querySelector(`[data-sol-field="${field.id}"]`)?.setAttribute('aria-pressed', 'true');
  inspector.append(
    element('p', 'sol-path', paths[field.id].label),
    element('p', 'sol-hint', [kinds[field.kind], field.detail, field.reference === undefined ? '' : `对象 #${field.reference}`].filter(Boolean).join(' · ')),
  );
  if (editable(field)) {
    inspector.append(valueForm(field));
  } else {
    inspector.append(element('p', 'sol-hint', `${describe(field)}（只读）`));
    if (field.target) {
      const button = element('button', 'button', '查看被引用字段');
      button.type = 'button';
      button.addEventListener('click', () => select(field.target));
      inspector.append(button);
    }
  }
}

function indexFields(fields, parent = '') {
  for (const field of fields) {
    const name = fieldName(field);
    const label = truncate(parent ? `${parent} › ${name}` : name, 200);
    paths[field.id] = { label, search: `${label} ${truncate(name, 1024)}`.toLocaleLowerCase() };
    if (field.children) indexFields(field.children, label);
  }
}

function load(bytes, name) {
  const next = parseSol(bytes);
  file = next;
  filename = name;
  downloaded = false;
  edits.clear();
  paths = [];
  indexFields(file.roots);
  filter.value = '';
  selected = undefined;
  const sharedName = file.name && file.name !== filename.replace(/\.sol$/i, '') ? ` · ${file.name}` : '';
  fileSummary.textContent = `${filename} · AMF${file.version}${sharedName}`;
  workspace.hidden = false;
  renderTree();
  select(file.roots.find(editable));
  updateStatus(file.sizeMismatch ? '文件头的长度与实际大小不同，导出修改时会重算' : '');
}

function mayReplace() {
  return edits.size === 0 || downloaded || window.confirm('当前存档有尚未下载的修改。要打开其他文件吗？');
}

async function openFile(selectedFile) {
  if (!selectedFile || !mayReplace()) return;
  const currentLoad = ++loadId;
  notifyError();
  try {
    if (selectedFile.size > MAX_SOL_SIZE) throw new Error('存档超过 32 MB 上限');
    const bytes = new Uint8Array(await selectedFile.arrayBuffer());
    if (currentLoad === loadId) load(bytes, selectedFile.name);
  } catch (exception) {
    if (currentLoad === loadId) notifyError(`无法打开存档。${exception.message}`);
  }
}

find('[data-sol-controls]').hidden = false;
find('[data-sol-open]').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  openFile(picker.files[0]);
  picker.value = '';
});
find('[data-sol-sample]').addEventListener('click', () => {
  if (!mayReplace()) return;
  ++loadId;
  notifyError();
  load(sampleSol(), 'demo-save.sol');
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
filter.addEventListener('input', renderTree);
tree.addEventListener('click', (event) => {
  const button = event.target.closest('[data-sol-field]');
  if (button) {
    select(file.fields[Number(button.dataset.solField)]);
    if (window.matchMedia('(max-width: 700px)').matches) inspector.closest('.sol-panel').scrollIntoView({ block: 'nearest' });
  }
});
find('[data-sol-download]').addEventListener('click', () => {
  notifyError();
  try {
    const bytes = exportSol(file, edits);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = element('a');
    link.href = url;
    link.download = /\.sol$/i.test(filename) ? filename : `${filename}.sol`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    downloaded = true;
    updateStatus('已生成下载文件');
  } catch (exception) {
    notifyError(`无法导出存档。${exception.message}`);
  }
});
