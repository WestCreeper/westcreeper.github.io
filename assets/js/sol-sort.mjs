const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function valueKey(field) {
  const { kind, value, children } = field;
  if (children) return { group: 4, value: children.length };
  if (value === undefined || value === null || Number.isNaN(value)) return null;

  switch (kind) {
    case 'integer':
    case 'number': return { group: 0, value };
    case 'boolean': return { group: 1, value: Number(value) };
    case 'date': return { group: 2, value };
    case 'string':
    case 'xml': return { group: 3, value };
    case 'bytes': return { group: 5, value: value.length };
    case 'reference': return { group: 6, value };
    default: return null;
  }
}

function compareValues(left, right, order) {
  // Null and undefined have no displayed value and stay at the end.
  if (!left || !right) return Number(!left) - Number(!right);
  if (left.group !== right.group) return order * (left.group - right.group);
  if (left.value === right.value) return 0;
  const comparison = typeof left.value === 'string'
    ? collator.compare(left.value, right.value)
    : (left.value < right.value ? -1 : 1);
  return order * comparison;
}

export function sortSolFields(fields, { column, direction }, textKey) {
  const order = direction === 'ascending' ? 1 : -1;
  if (column !== 'value') {
    return fields.slice().sort((left, right) => order * collator.compare(textKey(left), textKey(right)));
  }
  return fields.map((field) => ({ field, key: valueKey(field) }))
    .sort((left, right) => compareValues(left.key, right.key, order))
    .map(({ field }) => field);
}
