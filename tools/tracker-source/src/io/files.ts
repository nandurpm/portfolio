import { checkImportSize, importFileLimit } from './import-limits';

export async function saveBytes(name: string, bytes: Uint8Array, extension: string) {
  if (window.desktop) return window.desktop.saveFile(name, bytes, extension);
  const blob = new Blob([new Uint8Array(bytes)], {
    type:
      extension === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : extension === 'json'
          ? 'application/json'
          : 'text/csv',
  });
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return name;
}
export const saveText = (name: string, text: string, extension: string) =>
  saveBytes(name, new TextEncoder().encode(text), extension);
export async function chooseFile(
  extensions: string[],
): Promise<{ name: string; bytes: Uint8Array } | null> {
  const maxBytes = importFileLimit(extensions);
  if (window.desktop) {
    const file = await window.desktop.openFile(extensions);
    if (file) checkImportSize(file.bytes.byteLength, maxBytes);
    return file;
  }
  return new Promise((resolve, reject) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = extensions.map((e) => '.' + e).join(',');
    i.onchange = async () => {
      const f = i.files?.[0];
      if (!f) { resolve(null); return; }
      try {
        checkImportSize(f.size, maxBytes);
        const bytes = new Uint8Array(await f.arrayBuffer());
        checkImportSize(bytes.byteLength, maxBytes);
        resolve({ name: f.name, bytes });
      } catch (error) {
        reject(error);
      }
    };
    i.oncancel = () => resolve(null);
    i.click();
  });
}
export const xmlEscape = (s: unknown) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );
