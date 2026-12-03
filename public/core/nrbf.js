// Inert reader for the MS-NRBF records used in TURZX V3 theme files.
// Nothing in the stream is treated as a JavaScript property name, code, or URL.
export const MAX_THEME_BYTES = 40 * 1024 * 1024;
const MAX_RECORDS = 60_000;
const MAX_SLOTS = 180_000;
const MAX_FIELDS = 256;
const MAX_STRING_BYTES = 256 * 1024;
const MAX_TOTAL_STRING_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 64;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const primitives = new Map([
  [1, ['Boolean', 1, 'getUint8']], [2, ['Byte', 1, 'getUint8']],
  [6, ['Double', 8, 'getFloat64']], [7, ['Int16', 2, 'getInt16']],
  [8, ['Int32', 4, 'getInt32']], [9, ['Int64', 8, 'getBigInt64']],
  [10, ['SByte', 1, 'getInt8']], [11, ['Single', 4, 'getFloat32']],
  [12, ['TimeSpan', 8, 'getBigInt64']], [13, ['DateTime', 8, 'getBigUint64']],
  [14, ['UInt16', 2, 'getUint16']], [15, ['UInt32', 4, 'getUint32']],
  [16, ['UInt64', 8, 'getBigUint64']],
]);

function invalid(reason) {
  throw new Error('NRBF: ' + reason);
}

/** Read a single rooted graph. Offsets are relative to the supplied byte view. */
export function parseNrbf(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_THEME_BYTES) {
    invalid('主题超过大小限制或输入无效');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  let recordCount = 0;
  let slotCount = 0;
  let stringBytes = 0;
  const objects = new Map();
  const libraries = new Set();
  const schemas = new Map();
  const refs = new Set();

  function take(length) {
    if (length < 0 || length > bytes.length - pos) invalid('记录被截断');
    const start = pos;
    pos += length;
    return start;
  }
  const u8 = () => view.getUint8(take(1));
  const i32 = () => view.getInt32(take(4), true);

  function chargeSlots(count) {
    if (count < 0 || count > MAX_SLOTS - slotCount) invalid('字段或数组超过限制');
    slotCount += count;
  }

  function str() {
    let length = 0;
    let multiplier = 1;
    for (let i = 0; i < 5; i++) {
      const b = u8();
      length += (b & 127) * multiplier;
      if (length > MAX_STRING_BYTES) invalid('字符串过长');
      if (b < 128) {
        stringBytes += length;
        if (stringBytes > MAX_TOTAL_STRING_BYTES) invalid('文本总量超过限制');
        const begin = take(length);
        return decoder.decode(bytes.subarray(begin, pos));
      }
      multiplier *= 128;
    }
    invalid('无效的字符串长度');
  }

  function primitiveType(tag) {
    const entry = primitives.get(tag);
    if (!entry) invalid('不支持的基本类型 ' + tag);
    return entry;
  }

  function primitive(tag) {
    const [type, size, method] = primitiveType(tag);
    const start = take(size);
    let value = view[method](start, true);
    if (type === 'Boolean') {
      if (value > 1) invalid('无效的布尔字段');
      value = value === 1;
    }
    return { type, value, start, end: pos };
  }

  function register(node) {
    if (!node.id || objects.has(node.id) || libraries.has(node.id)) invalid('重复或无效的记录 ID');
    objects.set(node.id, node);
    return { ref: node.id };
  }

  function checkLibrary(id) {
    if (!libraries.has(id)) invalid('类库未定义');
  }

  function readType(kind) {
    if (kind < 0 || kind > 7) invalid('不支持的成员类型 ' + kind);
    if (kind === 0 || kind === 7) {
      const tag = u8();
      primitiveType(tag);
      return { kind, tag };
    }
    if (kind === 3 || kind === 4) {
      str(); // Declared type name. The actual value is read as an inert record.
      if (kind === 4) checkLibrary(i32());
    }
    return { kind };
  }

  function readSchema(tag) {
    const className = str();
    const count = i32();
    if (count < 0 || count > MAX_FIELDS) invalid('类字段数量无效');
    const names = Array.from({ length: count }, str);
    if (new Set(names).size !== count) invalid('字段名称重复');
    const kinds = Array.from({ length: count }, u8);
    const types = kinds.map(readType);
    if (tag === 5) checkLibrary(i32());
    return { className, names, types };
  }

  function readClass(tag, start, depth) {
    const id = i32();
    let schema;
    if (tag === 1) {
      schema = schemas.get(i32());
      if (!schema) invalid('未定义的类元数据');
    } else {
      schema = readSchema(tag);
      schemas.set(id, schema);
    }
    chargeSlots(schema.names.length);
    const node = { kind: 'class', id, className: schema.className, fields: new Map(), start };
    const ref = register(node);
    for (let i = 0; i < schema.names.length; i++) {
      const { kind, tag: fieldTag } = schema.types[i];
      if (kind === 0) {
        node.fields.set(schema.names[i], primitive(fieldTag));
      } else {
        const fieldStart = pos;
        const value = valueRecord(depth + 1);
        node.fields.set(schema.names[i], { value, start: fieldStart, end: pos, type: 'record' });
      }
    }
    node.end = pos;
    return ref;
  }

  function readArray(tag, start, depth) {
    const id = i32();
    if (tag === 7 && (u8() !== 0 || i32() !== 1)) invalid('仅支持一维零基数组');
    const lengthStart = pos;
    const length = i32();
    if (length < 0) invalid('数组长度为负');
    let type = { kind: 2 };
    if (tag === 7) type = readType(u8());
    if (tag === 15) type = { kind: 0, tag: u8() };

    if (type.kind === 0 && type.tag === 2) {
      const dataStart = take(length);
      return register({ kind: 'bytes', id, start, lengthStart, dataStart, end: pos,
        bytes: bytes.subarray(dataStart, pos) });
    }
    chargeSlots(length);
    const node = { kind: 'array', id, items: [], start, lengthStart };
    const ref = register(node);
    while (node.items.length < length) {
      if (type.kind === 0) {
        node.items.push(primitive(type.tag).value);
      } else {
        const value = valueRecord(depth + 1, true);
        if (value?.nullCount !== undefined) {
          if (value.nullCount < 1 || value.nullCount > length - node.items.length) invalid('无效的空值序列');
          for (let n = 0; n < value.nullCount; n++) node.items.push(null);
        } else {
          node.items.push(value);
        }
      }
    }
    node.end = pos;
    return ref;
  }

  function nextTag() {
    if (++recordCount > MAX_RECORDS) invalid('记录数量超过限制');
    return u8();
  }

  function readLibrary() {
    const id = i32();
    if (id <= 0 || libraries.has(id) || objects.has(id)) invalid('无效的类库 ID');
    str();
    libraries.add(id);
  }

  function readValue(tag, start, depth, inArray = false) {
    switch (tag) {
      case 1: case 4: case 5: return readClass(tag, start, depth);
      case 6: {
        const id = i32();
        return register({ kind: 'string', id, value: str(), start, end: pos });
      }
      case 7: case 15: case 16: case 17: return readArray(tag, start, depth);
      case 8: return primitive(u8()).value;
      case 9: {
        const ref = i32();
        refs.add(ref);
        return { ref };
      }
      case 10: return null;
      case 13: case 14:
        if (!inArray) invalid('空值序列仅可用于数组');
        return { nullCount: tag === 13 ? u8() : i32() };
      default: invalid('不支持的记录 ' + tag + '（位置 ' + start + '）');
    }
  }

  function valueRecord(depth, inArray = false) {
    if (depth > MAX_DEPTH) invalid('结构嵌套超过限制');
    let tag = nextTag();
    while (tag === 12) {
      readLibrary();
      tag = nextTag();
    }
    return readValue(tag, pos - 1, depth, inArray);
  }

  if (u8() !== 0) invalid('缺少序列化头');
  const rootId = i32();
  if (i32() !== -1 || i32() !== 1 || i32() !== 0) invalid('不支持的序列化头');
  while (true) {
    const start = pos;
    const tag = nextTag();
    if (tag === 11) break;
    if (tag === 12) readLibrary();
    else if ([1, 4, 5, 6, 7, 15, 16, 17].includes(tag)) readValue(tag, start, 0);
    else invalid('顶层记录无效 ' + tag);
  }
  // V3 files commonly contain zero padding after MessageEnd. Preserve it for output.
  const messageEnd = pos;
  for (; pos < bytes.length; pos++) if (bytes[pos] !== 0) invalid('流结尾出现未知数据');
  for (const ref of refs) if (!objects.has(ref)) invalid('引用记录不存在');
  const root = objects.get(rootId);
  if (!root) invalid('根记录不存在');
  function resolve(value) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, 'ref')) return value;
    const node = objects.get(value.ref);
    return node?.kind === 'string' ? node.value : node;
  }
  return { root, objects, resolve, messageEnd };
}
