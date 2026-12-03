import { inspectTheme, exportTheme } from './core/theme.js';

export function createHandler() {
  let document;
  let documentId = 0;
  return (data) => {
    if (data.action === 'open') {
      if (!(data.bytes instanceof ArrayBuffer) || data.bytes.byteLength > 40 * 1024 * 1024) {
        throw new Error('请选择 40 MiB 以内的原生主题文件');
      }
      const next = inspectTheme(new Uint8Array(data.bytes));
      document = next;
      documentId++;
      return { id: data.id, documentId, model: next.model };
    }
    if (data.action !== 'export') throw new Error('未知操作');
    if (!document || data.documentId !== documentId) throw new Error('当前主题已改变，请重新导出');
    const result = exportTheme(document, data.edits);
    // Always transfer fresh storage, including when the adapter returns the source.
    return { id: data.id, documentId, bytes: result.slice().buffer };
  };
}

if (typeof self !== 'undefined' && typeof Window === 'undefined') {
  const handle = createHandler();
  self.onmessage = ({ data }) => {
    try {
      const result = handle(data);
      self.postMessage(result, result.bytes ? [result.bytes] : []);
    } catch (error) {
      self.postMessage({ id: data?.id, error: error.message || '无法处理主题' });
    }
  };
}
