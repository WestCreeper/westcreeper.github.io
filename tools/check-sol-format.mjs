import assert from 'node:assert/strict';
import test from 'node:test';
import { exportSol, fieldInput, parseFieldInput, parseSol, sampleSol } from '../assets/js/sol-format.mjs';

function fixture(version, body) {
  const header = Buffer.from('00bf 00000000 5443534f000400000000 0004 74657374 00000000'.replaceAll(' ', ''), 'hex');
  header[header.length - 1] = version;
  const bytes = Buffer.concat([header, Buffer.from(body.replace(/\s/g, ''), 'hex')]);
  bytes.writeUInt32BE(bytes.length - 6, 2);
  return new Uint8Array(bytes);
}

test('AMF0 edits nested scalars and upgrades long UTF-8 strings', () => {
  const bytes = sampleSol();
  const file = parseSol(bytes);
  const [gold, player, progress] = file.roots;
  const [level, unlocked] = progress.children;
  assert.equal(file.name, 'demo-save');
  assert.equal(player.value, '小小冒险家');
  assert.deepEqual(exportSol(file, new Map()), bytes);
  const text = '保存'.repeat(12000);
  const edited = exportSol(file, new Map([[gold.id, -0], [player.id, text], [unlocked.id, false]]));
  const next = parseSol(edited);
  assert.equal(next.sizeMismatch, false);
  assert.equal(next.roots[0].value, -0);
  assert.equal(next.roots[1].value, text);
  assert.deepEqual(next.roots[2].children.map((node) => node.value), [level.value, false]);
  assert.equal(fieldInput(next.roots[0]), '-0');
});

test('AMF0 leaves a final source path record byte-for-byte intact', () => {
  const bytes = fixture(0, '0001 61 01 00 00 00ff 00000004 0002 2f61');
  const file = parseSol(bytes);
  const edited = exportSol(file, new Map([[0, true]]));
  assert.deepEqual(edited.slice(-10), bytes.slice(-10));
  assert.equal(parseSol(edited).roots[0].value, true);
});

test('AMF3 string edits preserve shared values, root names, keys and cyclic references', () => {
  const bytes = fixture(3, `
    03 73 06 07 6f6c64 00
    00 06 02 00
    02 04 ffffffff 00
    03 61 0a 0b 01 02 03 09 73656c66 0a 00 01 00
    03 78 0a 13 03 43 02 04 7f 00
    03 79 0a 05 04 8100 00
  `);
  const parsed = parseSol(bytes);
  assert.deepEqual(exportSol(parsed, new Map()), bytes);
  for (const replacement of ['', '新值', 'old', 'self', 's']) {
    const edits = new Map([[parsed.roots[0].id, replacement], [parsed.roots[2].id, -0x10000000]]);
    const file = parseSol(exportSol(parsed, edits));
    const [changed, shared, integer, object, firstTyped, secondTyped] = file.roots;
    assert.equal(changed.value, replacement);
    assert.deepEqual([shared.name, shared.value, integer.name, integer.value], ['s', 'old', 'old', -0x10000000]);
    assert.equal(object.children[0].name, 'old');
    assert.equal(object.children[1].target, object);
    assert.deepEqual([firstTyped.detail, secondTyped.detail], ['C', 'C']);
    assert.deepEqual(firstTyped.children.map((node) => [node.name, node.value]), [['old', 127]]);
    assert.deepEqual(secondTyped.children.map((node) => [node.name, node.value]), [['old', 128]]);
    assert.equal(file.sizeMismatch, false);
  }
});

test('AMF3 byte arrays, vectors and out-of-range inputs', () => {
  const file = parseSol(fixture(3, '03 62 0c 05 00ff 00 03 76 0d 03 01 7fffffff 00 03 72 0c 00 00'));
  const [bytes, vector] = file.roots;
  const [integer] = vector.children;
  assert.equal(fieldInput(bytes), '00 ff');
  assert.throws(() => parseFieldInput(bytes, '123'), /十六进制/);
  assert.throws(() => parseFieldInput(integer, '2147483648'), /整数/);
  const edited = exportSol(file, new Map([[bytes.id, parseFieldInput(bytes, 'aB 12 Cd')], [integer.id, -2147483648]]));
  const next = parseSol(edited);
  assert.equal(fieldInput(next.roots[0]), 'ab 12 cd');
  assert.equal(next.roots[1].children[0].value, -2147483648);
  assert.equal(next.roots[2].target, next.roots[0]);
});

test('rejects truncated data, dangling AMF3 references and unknown externalizable classes', () => {
  assert.throws(() => parseSol(sampleSol().slice(0, -1)), /不完整/);
  assert.throws(() => parseSol(fixture(3, '03 73 06 02 00')), /字符串引用/);
  assert.throws(() => parseSol(fixture(3, '03 78 0a 07 03 58 00')), /自定义序列化的类 X/);
});
