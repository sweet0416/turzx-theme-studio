// The editor sends open and export requests with monotonically increasing ids.
// Parsing is isolated from rendering. A new document resets the original byte baseline.
import { inspectTheme, exportTheme } from './core/theme.js';
let active;
self.onmessage = ({ data }) => {
  try {
    if (data.action === 'open') {
      active = undefined;
      active = inspectTheme(new Uint8Array(data.bytes));
      self.postMessage({ id: data.id, model: active.model });
    } else if (data.action === 'export' && active) {
      const bytes = exportTheme(active, data.edits);
      self.postMessage({ id: data.id, bytes: bytes.buffer }, [bytes.buffer]);
    } else {
      throw new Error('请先打开主题');
    }
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error.message || error) });
  }
};
