// Adobe Local Shared Object envelope and AMF0/AMF3 value encodings.
export const MAX_SOL_SIZE = 32 * 1024 * 1024;
const MAX_FIELDS = 200000;
const MAX_DEPTH = 64;
const SIGNATURE = [0x54, 0x43, 0x53, 0x4f, 0, 4, 0, 0, 0, 0];
const AMF_INT_MIN = -0x10000000;
const AMF_INT_MAX = 0x0fffffff;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

class SolReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
    this.fields = [];
    this.strings = [];
    this.stringTokens = [];
    this.objects = [];
    this.traits = [];
    this.objectTokens = [];
    this.traitTokens = [];
  }

  fail(message) {
    throw new Error(`${message}（位置 0x${this.pos.toString(16).toUpperCase()}）`);
  }

  reserve(length) {
    const start = this.pos;
    if (length > this.bytes.length - start) this.fail('存档数据不完整');
    this.pos += length;
    return start;
  }

  byte() { return this.view.getUint8(this.reserve(1)); }
  u16() { return this.view.getUint16(this.reserve(2)); }
  u32() { return this.view.getUint32(this.reserve(4)); }
  i32() { return this.view.getInt32(this.reserve(4)); }
  f64() { return this.view.getFloat64(this.reserve(8)); }

  octets(length) {
    const start = this.reserve(length);
    return this.bytes.subarray(start, this.pos);
  }

  text(length) {
    const bytes = this.octets(length);
    try {
      return decoder.decode(bytes);
    } catch {
      this.fail('存档包含无效的 UTF-8 字符');
    }
  }

  expect(bytes, message) {
    if (!this.octets(bytes.length).every((byte, i) => byte === bytes[i])) this.fail(message);
  }

  u29() {
    let value = 0;
    for (let i = 0; i < 3; i++) {
      const byte = this.byte();
      value = (value << 7) | (byte & 0x7f);
      if (byte < 0x80) return value;
    }
    return (value << 8) | this.byte();
  }

  lookup(table, index, name) {
    if (index >= table.length) this.fail(`无效的 AMF3 ${name}引用`);
    return table[index];
  }

  string3() {
    const start = this.pos;
    const header = this.u29();
    const index = header >>> 1;
    let value;
    if (header & 1) {
      value = this.text(index);
      if (value) this.strings.push(value);
    } else {
      value = this.lookup(this.strings, index, '字符串');
    }
    const token = { start, end: this.pos, value };
    this.stringTokens.push(token);
    return token;
  }

  makeField(name, depth) {
    if (depth > MAX_DEPTH) this.fail(`存档嵌套超过 ${MAX_DEPTH} 层`);
    if (this.fields.length >= MAX_FIELDS) this.fail(`存档字段超过 ${MAX_FIELDS.toLocaleString()} 个`);
    const node = { id: this.fields.length, name };
    this.fields.push(node);
    return node;
  }

  count(length, minBytes = 1) {
    if (length > MAX_FIELDS) this.fail(`容器字段超过 ${MAX_FIELDS.toLocaleString()} 个`);
    if (length > (this.bytes.length - this.pos) / minBytes) this.fail('容器长度超出了文件范围');
    return length;
  }

  scalar(node, kind, format, read) {
    const start = this.pos;
    const value = read();
    Object.assign(node, { kind, value, edit: { start, end: this.pos, format } });
  }

  flag() {
    return this.byte() !== 0;
  }

  properties0(node, depth) {
    const fields = [];
    for (;;) {
      const start = this.pos;
      const length = this.u16();
      if (length === 0 && this.bytes[this.pos] === 9) {
        this.byte();
        node.namedEnd = start;
        return fields;
      }
      fields.push(this.member(this.text(length), 0, depth, start, 'named'));
    }
  }

  member(name, version, depth, entry, slot) {
    return Object.assign(this.value(name, version, depth), { entry, slot });
  }

  value(name, version, depth) {
    const node = this.makeField(name, depth);
    Object.assign(node, { start: this.pos, version });
    if (version === 0) this.value0(node, depth + 1);
    else this.value3(node, depth + 1);
    node.end = this.pos;
    return node;
  }

  value0(node, depth) {
    const marker = this.byte();
    switch (marker) {
      case 0: this.scalar(node, 'number', 'f64', () => this.f64()); break;
      case 1: this.scalar(node, 'boolean', 'bool0', () => this.flag()); break;
      case 2:
      case 12: {
        // Include the marker so an edited short string can become a long one.
        this.scalar(node, 'string', 'str0', () => this.text(marker === 2 ? this.u16() : this.u32()));
        node.edit.start--;
        break;
      }
      case 3:
      case 8:
      case 16:
        node.kind = marker === 8 ? 'array' : 'object';
        if (marker === 8) this.u32(); // The ECMA-array count is advisory.
        if (marker === 16) node.detail = this.text(this.u16());
        node.children = this.properties0(node, depth);
        break;
      case 5: node.kind = 'null'; break;
      case 6: node.kind = 'undefined'; break;
      case 7: Object.assign(node, { kind: 'reference', value: this.u16() }); break;
      case 10:
        node.kind = 'array';
        node.countStart = this.pos;
        node.denseCount = this.count(this.u32());
        node.countEnd = this.pos;
        node.children = Array.from({ length: node.denseCount }, (_, i) => this.member(String(i), 0, depth, this.pos, 'dense'));
        break;
      case 11:
        this.scalar(node, 'date', 'f64', () => this.f64());
        this.u16(); // AMF0 also stores the original time-zone offset.
        break;
      case 13: node.kind = 'unsupported'; break;
      case 15: this.scalar(node, 'xml', 'text32', () => this.text(this.u32())); break;
      case 17:
        node.embedded = true;
        this.value3(node, depth);
        break;
      default: this.fail(`无法识别的 AMF0 类型 0x${marker.toString(16)}`);
    }
  }

  // Returns the inline header for an object or sets a read-only reference node.
  objectHeader(node) {
    const start = this.pos;
    const header = this.u29();
    if (!(header & 1)) {
      const index = header >>> 1;
      const target = this.lookup(this.objects, index, '对象');
      Object.assign(node, { kind: 'reference', value: index, target });
      this.objectTokens.push({ start, end: this.pos, target });
      return null;
    }
    node.reference = this.objects.length;
    this.objects.push(node);
    this.objectTokens.push({ start: node.start, target: node });
    return header;
  }

  dynamic3(node, depth) {
    const fields = [];
    for (;;) {
      const { start, value: name } = this.string3();
      if (!name) {
        node.namedEnd = start;
        return fields;
      }
      fields.push(this.member(name, 3, depth, start, 'named'));
    }
  }

  object3(node, header, depth, start) {
    let trait;
    if (header & 2) {
      const className = this.string3().value;
      const names = Array.from({ length: this.count(header >>> 4) }, () => this.string3().value);
      trait = { className, names, external: Boolean(header & 4), dynamic: Boolean(header & 8) };
      this.traits.push(trait);
      this.traitTokens.push({ start, target: trait });
    } else {
      trait = this.lookup(this.traits, header >>> 2, '类定义');
      this.traitTokens.push({ start, end: this.pos, target: trait });
    }
    node.kind = 'object';
    node.detail = trait.className;
    if (trait.external) {
      if (!['flex.messaging.io.ArrayCollection', 'flex.messaging.io.ObjectProxy', 'flex.messaging.io.ManagedObjectProxy'].includes(trait.className)) {
        this.fail(`不支持由游戏自定义序列化的类 ${trait.className || '（未命名）'}`);
      }
      node.children = [this.value('source', 3, depth)];
      return;
    }
    node.children = trait.names.map((name) => this.value(name, 3, depth));
    if (trait.dynamic) node.children = node.children.concat(this.dynamic3(node, depth));
  }

  vector3(node, length, marker, depth) {
    const fixed = this.flag();
    const type = ['int', 'uint', 'Number', 'Object'][marker - 13];
    const className = marker === 16 ? this.string3().value : type;
    node.kind = 'vector';
    node.detail = `Vector.<${className || '*'}>${fixed ? ' · 定长' : ''}`;
    const count = this.count(length, marker === 15 ? 8 : marker === 16 ? 1 : 4);
    node.children = Array.from({ length: count }, (_, index) => {
      if (marker === 16) return this.member(String(index), 3, depth, this.pos, 'vector');
      const field = this.makeField(String(index), depth);
      if (marker === 13) this.scalar(field, 'integer', 'i32', () => this.i32());
      if (marker === 14) this.scalar(field, 'integer', 'u32', () => this.u32());
      if (marker === 15) this.scalar(field, 'number', 'f64', () => this.f64());
      return field;
    });
  }

  value3(node, depth) {
    const marker = this.byte();
    switch (marker) {
      case 0: node.kind = 'undefined'; return;
      case 1: node.kind = 'null'; return;
      case 2:
      case 3:
        Object.assign(node, { kind: 'boolean', value: marker === 3, edit: { start: this.pos - 1, end: this.pos, format: 'bool3' } });
        return;
      case 4:
        this.scalar(node, 'integer', 'i29', () => (this.u29() << 3) >> 3);
        return;
      case 5: this.scalar(node, 'number', 'f64', () => this.f64()); return;
      case 6: {
        const token = this.string3();
        Object.assign(node, { kind: 'string', value: token.value, edit: { format: 'str3' } });
        token.field = node;
        return;
      }
      default:
        if (marker > 17) this.fail(`无法识别的 AMF3 类型 0x${marker.toString(16)}`);
    }

    const start = this.pos;
    const header = this.objectHeader(node);
    if (header === null) return;
    const length = header >>> 1;
    if (marker === 7 || marker === 11 || marker === 12) {
      const bytes = marker === 12;
      Object.assign(node, {
        kind: bytes ? 'bytes' : 'xml',
        value: bytes ? this.octets(length) : this.text(length),
        edit: { start, end: this.pos, format: bytes ? 'bytes3' : 'text3' },
      });
    } else if (marker === 8) {
      this.scalar(node, 'date', 'f64', () => this.f64());
    } else if (marker === 9) {
      node.kind = 'array';
      node.countStart = start;
      node.countEnd = this.pos;
      const named = this.dynamic3(node, depth);
      node.denseCount = this.count(length);
      const dense = Array.from({ length: node.denseCount }, (_, i) => this.member(String(i), 3, depth, this.pos, 'dense'));
      node.children = named.concat(dense);
    } else if (marker === 10) {
      this.object3(node, header, depth, start);
    } else if (marker >= 13 && marker <= 16) {
      this.vector3(node, length, marker, depth);
    } else {
      node.kind = 'dictionary';
      node.detail = this.flag() ? '弱键' : '';
      node.children = [];
      for (let i = 0, count = this.count(length, 2); i < count; i++) {
        const entry = this.makeField(String(i), depth);
        entry.kind = 'entry';
        entry.children = [this.value('key', 3, depth + 1), this.value('value', 3, depth + 1)];
        node.children.push(entry);
      }
    }
  }

  parse() {
    this.expect([0, 0xbf], '这不是 Flash SOL 存档');
    const declaredSize = this.u32();
    this.expect(SIGNATURE, '找不到 SOL 的 TCSO 文件签名');
    const name = this.text(this.u16());
    this.expect([0, 0, 0], 'SOL 编码标记不正确');
    const version = this.byte();
    if (version !== 0 && version !== 3) this.fail(`不支持 AMF${version} 编码`);
    const roots = [];
    while (this.pos < this.bytes.length) {
      // Some AMF0 files end with a source-path record instead of another field.
      // Keep the trailer verbatim as long as its length and path record fit.
      if (version === 0 && this.bytes.length - this.pos >= 8 && this.view.getUint16(this.pos) === 0xff) {
        const recordLength = this.view.getUint32(this.pos + 2);
        if (recordLength === this.bytes.length - this.pos - 6 && this.view.getUint16(this.pos + 6) === recordLength - 2) break;
      }
      const start = this.pos;
      const key = version === 0 ? this.text(this.u16()) : this.string3().value;
      const node = this.member(key, version, 0, start, 'root');
      this.expect([0], 'SOL 字段之间缺少分隔字节');
      node.entryEnd = this.pos;
      roots.push(node);
    }
    return {
      bytes: this.bytes, name, version, roots, fields: this.fields,
      rootEnd: this.pos, objectTokens: this.objectTokens, traitTokens: this.traitTokens,
      stringTokens: this.stringTokens, sizeMismatch: declaredSize !== this.bytes.length - 6,
    };
  }
}

export function parseSol(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('请提供存档字节');
  if (bytes.length > MAX_SOL_SIZE) throw new Error('存档超过 32 MB 上限');
  return new SolReader(bytes).parse();
}

function concat(parts) {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let pos = 0;
  for (const part of parts) {
    bytes.set(part, pos);
    pos += part.length;
  }
  return bytes;
}

function numberBytes(size, write) {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer));
  return bytes;
}

const byte = (value) => Uint8Array.of(value);
const u16 = (value) => numberBytes(2, (view) => view.setUint16(0, value));
const u32 = (value) => numberBytes(4, (view) => view.setUint32(0, value));
const f64 = (value) => numberBytes(8, (view) => view.setFloat64(0, value));

function u29(value) {
  if (value < 0x80) return byte(value);
  if (value < 0x4000) return Uint8Array.of((value >>> 7) | 0x80, value & 0x7f);
  if (value < 0x200000) return Uint8Array.of((value >>> 14) | 0x80, ((value >>> 7) & 0x7f) | 0x80, value & 0x7f);
  return Uint8Array.of((value >>> 22) | 0x80, ((value >>> 15) & 0x7f) | 0x80, ((value >>> 8) & 0x7f) | 0x80, value & 0xff);
}

const blob3 = (bytes) => concat([u29(bytes.length * 2 + 1), bytes]);

function numberInput(text) {
  const value = text.trim();
  if (/^(NaN|[+-]?Infinity)$/.test(value)) return Number(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) {
    throw new Error('请输入有效的数字');
  }
  return Number(value);
}

const intRanges = { i29: [AMF_INT_MIN, AMF_INT_MAX], i32: [-0x80000000, 0x7fffffff], u32: [0, 0xffffffff] };

export function parseFieldInput(node, input) {
  if (!node.edit) throw new Error('这个字段是只读的');
  if (node.kind === 'boolean') return input === 'true';
  if (node.kind === 'string' || node.kind === 'xml') return input;
  if (node.kind === 'bytes') {
    const hex = input.replace(/\s+/g, '');
    if (hex.length % 2 || /[^0-9a-f]/i.test(hex)) throw new Error('请输入成对的十六进制字符，例如 0A FF');
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }
  const value = numberInput(input);
  if (node.kind === 'integer') {
    const [min, max] = intRanges[node.edit.format];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`请输入 ${min} 到 ${max} 之间的整数`);
  }
  if (node.kind === 'date' && !Number.isFinite(value)) throw new Error('请输入有效的毫秒时间戳');
  return value;
}

export function fieldInput(node, value = node.value) {
  if (node.kind === 'bytes') return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return Object.is(value, -0) ? '-0' : String(value);
}

function scalarBytes(format, value) {
  switch (format) {
    case 'f64': return f64(value);
    case 'i29': return u29(value & 0x1fffffff);
    case 'i32': return numberBytes(4, (view) => view.setInt32(0, value));
    case 'u32': return u32(value);
    case 'bool0': return byte(value ? 1 : 0);
    case 'bool3': return byte(value ? 3 : 2);
    case 'bytes3': return blob3(value);
    case 'text3': return blob3(encoder.encode(value));
    case 'text32': {
      const bytes = encoder.encode(value);
      return concat([u32(bytes.length), bytes]);
    }
    case 'str0': {
      const bytes = encoder.encode(value);
      return bytes.length <= 0xffff
        ? concat([byte(2), u16(bytes.length), bytes])
        : concat([byte(12), u32(bytes.length), bytes]);
    }
    default: throw new Error('无法写入此字段类型');
  }
}

export function exportSol(file, edits) {
  if (edits.size === 0) return file.bytes.slice();
  const patches = [];
  let rebuildStrings = false;
  for (const [id, value] of edits) {
    const node = file.fields[id];
    if (!node?.edit) throw new Error('无法写入只读字段');
    const { start, end, format } = node.edit;
    if (format === 'str3') rebuildStrings = true;
    else patches.push({ start, end, bytes: scalarBytes(format, value) });
  }

  if (rebuildStrings) {
    // Reindex every AMF3 string, including keys and traits, so an edit to a
    // referenced value cannot rename a property or change a different value.
    const strings = new Map();
    for (const token of file.stringTokens) {
      const value = edits.get(token.field?.id) ?? token.value;
      let bytes = byte(1);
      if (value) {
        if (strings.has(value)) bytes = u29(strings.get(value) * 2);
        else {
          strings.set(value, strings.size);
          bytes = blob3(encoder.encode(value));
        }
      }
      patches.push({ start: token.start, end: token.end, bytes });
    }
  }

  return applyPatches(file, patches);
}

function applyPatches(file, patches) {
  patches.sort((left, right) => left.start - right.start || left.end - right.end);
  const length = patches.reduce((length, patch) => length + patch.bytes.length - (patch.end - patch.start), file.bytes.length);
  if (length > MAX_SOL_SIZE) throw new Error('编辑后的存档超过 32 MB 上限');
  const parts = [];
  let offset = 0;
  for (const { start, end, bytes } of patches) {
    parts.push(file.bytes.subarray(offset, start), bytes);
    offset = end;
  }
  parts.push(file.bytes.subarray(offset));
  const output = concat(parts);
  new DataView(output.buffer).setUint32(2, output.length - 6);
  return output;
}

const namedSyntax = /^[^.[\]\s"\\]+$/u;

export function fieldPath(parent, field) {
  if (field.slot === 'dense') return `${parent}[${field.name}]`;
  if (!namedSyntax.test(field.name) || field.name === '$' || /^\d+$/.test(field.name)) return `${parent}[${JSON.stringify(field.name)}]`;
  return parent ? `${parent}.${field.name}` : field.name;
}

export function parseSolPath(input) {
  const path = input.trim().replace(/^\$(?=\.|\[|$)\.?/, '');
  const parts = [];
  const segment = /(?:\[(\d+|"(?:[^"\\]|\\.)*")\]|([^.[\]\s"\\]+))/uy;
  let position = 0;
  while (position < path.length) {
    segment.lastIndex = position;
    const match = segment.exec(path);
    if (!match) throw new Error('路径格式不正确，例如 progress.gold、items[0] 或 ["带点.的名称"]');
    let name = match[2] ?? match[1];
    const quoted = name.startsWith('"');
    if (quoted) {
      try { name = JSON.parse(name); } catch { throw new Error('路径中的引号或转义无效'); }
    }
    parts.push({ name, index: !quoted && /^(0|[1-9]\d*)$/.test(name) });
    position = segment.lastIndex;
    if (path[position] === '.') {
      position++;
      if (position === path.length || path[position] === '[') throw new Error('字段路径中有空段');
    } else if (position < path.length && path[position] !== '[') {
      throw new Error('字段路径缺少分隔符');
    }
  }
  if (!parts.length || parts.length > MAX_DEPTH) throw new Error('请输入有效的字段路径');
  return parts;
}

function findMember(fields, part, parent) {
  const matches = fields.filter((field) => field.name === part.name && (parent?.denseCount === undefined || (field.slot === 'dense') === part.index));
  if (matches.length > 1) throw new Error('路径匹配多个同名字段，请在目录中选择');
  return matches[0];
}

export function findSolField(file, path) {
  let fields = file.roots;
  let node;
  for (const part of parseSolPath(path)) {
    node = findMember(fields, part, node);
    if (!node) return undefined;
    fields = node.children ?? [];
  }
  return node;
}

export function solPathVersion(file, parts) {
  let fields = file.roots;
  let parent;
  for (const part of parts) {
    const node = findMember(fields, part, parent);
    if (!node) break;
    parent = node;
    fields = node.children ?? [];
  }
  return parent?.embedded ? 3 : parent?.version ?? file.version;
}

export const SOL_TYPES = {
  number: '数字', integer: '整数', boolean: '布尔值', string: '字符串', date: '日期',
  xml: 'XML', bytes: '字节数组', null: 'null', undefined: 'undefined', object: '对象', array: '数组',
};

export function availableSolTypes(version, field) {
  if (field?.kind === 'reference' || field?.kind === 'unsupported') return [];
  if (field && (field.start === undefined || field.slot === 'vector')) return field.edit ? [field.kind] : [];
  if (field && !(field.kind in SOL_TYPES)) return [];
  return Object.keys(SOL_TYPES).filter((kind) => version === 3 || !['integer', 'bytes'].includes(kind));
}

export function parseSolValue(kind, input, field) {
  if (['null', 'undefined', 'object', 'array'].includes(kind)) return undefined;
  const node = field?.kind === kind && field.edit ? field : { kind, edit: { format: kind === 'integer' ? 'i29' : 'f64' } };
  return parseFieldInput(node, input);
}

function shortText(value) {
  const bytes = encoder.encode(value);
  if (bytes.length > 0xffff) throw new Error('字段名的 UTF-8 编码超过 65,535 字节');
  return concat([u16(bytes.length), bytes]);
}

function solValue0(kind, value, children = []) {
  switch (kind) {
    case 'number': return concat([byte(0), f64(value)]);
    case 'boolean': return Uint8Array.of(1, value ? 1 : 0);
    case 'string': return scalarBytes('str0', value);
    case 'null': return byte(5);
    case 'undefined': return byte(6);
    case 'date': return concat([byte(11), f64(value), u16(0)]);
    case 'xml': return concat([byte(15), scalarBytes('text32', value)]);
    case 'object': return concat([byte(3), ...children.flatMap((child) => [shortText(child.name), solValue0(child.kind, child.value, child.children)]), Uint8Array.of(0, 0, 9)]);
    case 'array': return concat([byte(10), u32(children.length), ...children.map((child) => solValue0(child.kind, child.value, child.children))]);
    default: throw new Error('AMF0 不支持这种字段类型');
  }
}

function writeString3(context, value) {
  if (!value) return byte(1);
  const reference = context.strings.get(value);
  if (reference !== undefined) return u29(reference * 2);
  context.strings.set(value, context.strings.size);
  return blob3(encoder.encode(value));
}

function solValue3(context, kind, value, children = []) {
  switch (kind) {
    case 'undefined': return byte(0);
    case 'null': return byte(1);
    case 'boolean': return byte(value ? 3 : 2);
    case 'integer': return concat([byte(4), u29(value & 0x1fffffff)]);
    case 'number': return concat([byte(5), f64(value)]);
    case 'string': return concat([byte(6), writeString3(context, value)]);
    case 'xml':
    case 'bytes':
    case 'date':
      context.objects.size++;
      if (kind === 'xml') return concat([byte(11), scalarBytes('text3', value)]);
      if (kind === 'bytes') return concat([byte(12), scalarBytes('bytes3', value)]);
      return concat([Uint8Array.of(8, 1), f64(value)]);
    case 'array':
      context.objects.size++;
      return concat([byte(9), u29(children.length * 2 + 1), byte(1), ...children.map((child) => solValue3(context, child.kind, child.value, child.children))]);
    case 'object':
      context.objects.size++;
      context.traits.size++;
      return concat([Uint8Array.of(10, 11, 1), ...children.flatMap((child) => [writeString3(context, child.name), solValue3(context, child.kind, child.value, child.children)]), byte(1)]);
    default: throw new Error('无法写入此字段类型');
  }
}

function rewriteSol(file, change, extra = []) {
  const { start, end } = change;
  const context = { strings: new Map(), objects: { size: 0, positions: new Map() }, traits: { size: 0, positions: new Map() } };
  const keep = (token) => token.start < start || token.start >= end;
  const events = [change];
  for (const token of file.stringTokens) {
    if (keep(token)) events.push({ ...token, write: () => writeString3(context, token.value) });
  }
  function reindex(tokens, table, marker) {
    for (const token of tokens) {
      if (!keep(token)) continue;
      events.push({ ...token, write: () => {
        if (token.end === undefined) {
          table.positions.set(token.target, table.size++);
          return undefined;
        }
        const index = table.positions.get(token.target);
        if (index === undefined) throw new Error('其他字段仍引用此对象或类定义，无法删除或替换');
        return u29(marker === 0 ? index * 2 : index * 4 + marker);
      } });
    }
  }
  reindex(file.objectTokens, context.objects, 0);
  reindex(file.traitTokens, context.traits, 1);
  // An insertion at a token boundary must run before that original token.
  events.sort((left, right) => left.start - right.start);
  const patches = extra.slice();
  for (const event of events) {
    const bytes = event.write(context);
    if (bytes) patches.push({ start: event.start, end: event.end, bytes });
  }
  return parseSol(applyPatches(file, patches));
}

function guardLegacyReferences(file, start, end, addsComplex = false) {
  if (file.version !== 0) return;
  const complex = ['object', 'array', 'xml', 'date'];
  const hasLegacyReference = file.fields.some((field) => field.version === 0 && !field.embedded && field.kind === 'reference' && !(field.start >= start && field.start < end));
  if (hasLegacyReference && (addsComplex || file.fields.some((field) => field.version === 0 && !field.embedded && field.start >= start && field.start < end && complex.includes(field.kind)))) {
    throw new Error('此 AMF0 存档含对象引用，不能安全地改变其对象结构');
  }
}

function arrayCount(parent, count) {
  const bytes = parent.version === 3 || parent.embedded ? u29(count * 2 + 1) : u32(count);
  return [{ start: parent.countStart, end: parent.countEnd, bytes }];
}

const isComplex = (kind) => ['object', 'array', 'xml', 'date'].includes(kind);

export function canDeleteSolField(node) {
  return ['root', 'named', 'dense'].includes(node?.slot);
}

export function canAddSolField(parent) {
  return !parent || parent.namedEnd !== undefined || parent.denseCount !== undefined;
}

export function deleteSolField(file, node, parent) {
  if (!canDeleteSolField(node)) throw new Error('此字段的结构由类或容器定义，无法删除');
  const { entry: start, entryEnd: end = node.end } = node;
  guardLegacyReferences(file, start, end);
  const counts = node.slot === 'dense' ? arrayCount(parent, parent.denseCount - 1) : [];
  return rewriteSol(file, { start, end, write: () => new Uint8Array() }, counts);
}

export function changeSolField(file, node, kind, value) {
  const version = node.embedded ? 3 : node.version;
  if (!availableSolTypes(version, node).includes(kind)) throw new Error('此字段无法转换为选中的类型');
  if (kind === node.kind) {
    const same = value instanceof Uint8Array ? value.length === node.value.length && value.every((byte, index) => byte === node.value[index]) : Object.is(value, node.value);
    return !node.edit || same ? file : parseSol(exportSol(file, new Map([[node.id, value]])));
  }
  const { start, end } = node;
  guardLegacyReferences(file, start, end, version === 0 && isComplex(kind));
  return rewriteSol(file, { start, end, write: (context) => {
    const bytes = version === 3 ? solValue3(context, kind, value) : solValue0(kind, value);
    return node.embedded ? concat([byte(17), bytes]) : bytes;
  } });
}

function makeMissing(part, remaining, kind, value) {
  if (!remaining.length) return { name: part.name, kind, value };
  const [next, ...rest] = remaining;
  if (next.index && next.name !== '0') throw new Error('新数组从索引 0 开始');
  if (!next.name) throw new Error('新增嵌套对象的字段名不能为空');
  return { name: part.name, kind: next.index ? 'array' : 'object', children: [makeMissing(next, rest, kind, value)] };
}

export function addSolField(file, parts, kind, value) {
  let fields = file.roots;
  let parent;
  for (const [index, part] of parts.entries()) {
    const node = findMember(fields, part, parent);
    if (node) {
      if (index === parts.length - 1) throw new Error('这个路径已经有变量');
      if (!node.children) throw new Error('路径经过一个无法容纳子字段的变量');
      parent = node;
      fields = node.children;
      continue;
    }
    if (!canAddSolField(parent)) throw new Error('这个目录的结构由类或容器定义，无法直接新增');
    const version = parent ? (parent.embedded ? 3 : parent.version) : file.version;
    if (!availableSolTypes(version).includes(kind)) throw new Error(`AMF${version} 不支持这种类型`);
    const field = makeMissing(part, parts.slice(index + 1), kind, value);
    const dense = parent?.denseCount !== undefined && part.index;
    if (dense && Number(part.name) !== parent.denseCount) throw new Error(`下一项的数组索引是 ${parent.denseCount}`);
    if (!dense && (!part.name || (parent && parent.namedEnd === undefined))) throw new Error('请输入字段名，密集数组请用下一个数字索引');
    const start = parent ? (dense ? parent.end : parent.namedEnd) : file.rootEnd;
    guardLegacyReferences(file, start, start, version === 0 && isComplex(field.kind));
    const counts = dense ? arrayCount(parent, parent.denseCount + 1) : [];
    return rewriteSol(file, { start, end: start, write: (context) => {
      const name = dense ? new Uint8Array() : version === 3 ? writeString3(context, part.name) : shortText(part.name);
      const data = version === 3 ? solValue3(context, field.kind, field.value, field.children) : solValue0(field.kind, field.value, field.children);
      return concat(parent ? [name, data] : [name, data, byte(0)]);
    } }, counts);
  }
  throw new Error('请输入有效的字段路径');
}

export function sampleSol() {
  const short = (text) => {
    const bytes = encoder.encode(text);
    return concat([u16(bytes.length), bytes]);
  };
  const field = (name, value) => concat([short(name), value]);
  const number = (value) => concat([byte(0), f64(value)]);
  const string = (value) => concat([byte(2), short(value)]);
  const progress = concat([byte(3), field('level', number(3)), field('unlocked', Uint8Array.of(1, 1)), Uint8Array.of(0, 0, 9)]);
  const content = concat([
    Uint8Array.from(SIGNATURE), short('demo-save'), u32(0),
    field('gold', number(120)), byte(0), field('player', string('小小冒险家')), byte(0), field('progress', progress), byte(0),
  ]);
  return concat([Uint8Array.of(0, 0xbf), u32(content.length), content]);
}
