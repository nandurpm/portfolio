const MiB = 1024 * 1024;
export const TABLE_IMPORT_BYTES = 10 * MiB;
export const JSON_IMPORT_BYTES = 100 * MiB;
export const IMPORT_ROWS = 50_000;
export const IMPORT_COLUMNS = 256;
export const IMPORT_CELLS = 500_000;
export const IMPORT_ARCHIVE_PARTS = 512;
export const IMPORT_ARCHIVE_BYTES = 64 * MiB;
export const IMPORT_PART_BYTES = 24 * MiB;

export function importFileLimit(extensions: string[]) {
  if (!extensions.length || extensions.some((ext) => !['xlsx', 'csv', 'json'].includes(ext)))
    throw Error('Choose Excel, CSV or JSON files only.');
  return extensions.every((ext) => ext === 'json') ? JSON_IMPORT_BYTES : TABLE_IMPORT_BYTES;
}

export const importSizeError = (maxBytes: number) =>
  `Choose a file no larger than ${maxBytes / MiB} MB.`;

export function checkImportSize(bytes: number, maxBytes: number) {
  if (bytes > maxBytes) throw Error(importSizeError(maxBytes));
}
