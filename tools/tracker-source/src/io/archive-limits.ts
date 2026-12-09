import type { JSZipObject } from 'jszip';
import {
  IMPORT_ARCHIVE_BYTES,
  IMPORT_ARCHIVE_PARTS,
  IMPORT_CELLS,
  IMPORT_COLUMNS,
  IMPORT_PART_BYTES,
  IMPORT_ROWS,
} from './import-limits';

const expandedError = () => Error('Choose a smaller workbook. Its expanded files exceed the import limit.');
export const workbookDimensionsError = () =>
  Error('Choose a smaller workbook. It has too many rows, columns or cells to import safely.');

// JSZip supports internalStream in the browser bundle. Its published .d.ts omits this helper.
interface ArchiveStream {
  on(event: 'data', listener: (bytes: Uint8Array) => void): void;
  on(event: 'end' | 'error', listener: () => void): void;
  pause(): void;
  resume(): void;
}
type StreamablePart = JSZipObject & { internalStream(type: 'uint8array'): ArchiveStream };

/**
 * ExcelJS materializes spreadsheet XML. Bound the bytes actually inflated by
 * JSZip before handing it the workbook, not just declared archive sizes.
 */
export async function readBoundedWorkbookParts<T>(
  files: JSZipObject[],
  processXml: (file: JSZipObject, text: string) => T,
  limits = { parts: IMPORT_ARCHIVE_PARTS, partBytes: IMPORT_PART_BYTES, expandedBytes: IMPORT_ARCHIVE_BYTES },
) {
  if (files.length > limits.parts)
    throw Error('Choose a workbook with fewer archive parts.');
  let expanded = 0;
  for (const file of files) {
    if (file.name.length > 512 || file.name.split('/').length > 24)
      throw Error('Choose an Excel workbook with shorter archive paths.');
    if (file.dir) continue;
    const keep = /\.(xml|rels)$/i.test(file.name);
    const xml = await new Promise<string>((resolve, reject) => {
      const stream = (file as StreamablePart).internalStream('uint8array');
      const decoder = new TextDecoder();
      const parts: string[] = [];
      let size = 0, stopped = false;
      stream.on('data', (bytes) => {
        if (stopped) return;
        size += bytes.byteLength;
        expanded += bytes.byteLength;
        if (size > limits.partBytes || expanded > limits.expandedBytes) {
          stopped = true;
          stream.pause();
          reject(expandedError());
          return;
        }
        if (keep) parts.push(decoder.decode(bytes, { stream: true }));
      });
      stream.on('error', () => reject(Error('Choose a valid, unencrypted Excel workbook.')));
      stream.on('end', () => {
        if (stopped) return;
        if (keep) parts.push(decoder.decode());
        resolve(parts.join(''));
      });
      stream.resume();
    });
    if (keep) processXml(file, xml);
  }
}

function cellPosition(address: string) {
  const match = /^([A-Z]+)(\d+)$/i.exec(address);
  if (!match?.[1] || !match[2]) throw workbookDimensionsError();
  const row = Number(match[2]);
  let column = 0;
  for (const ch of match[1].toUpperCase()) {
    column = column * 26 + ch.charCodeAt(0) - 64;
    if (column > IMPORT_COLUMNS) throw workbookDimensionsError();
  }
  if (row < 1 || row > IMPORT_ROWS) throw workbookDimensionsError();
  return { row, column };
}
const tagPrefix = '(?:[A-Za-z_][\\w.-]*:)?';

export function validateWorkbookXml(xml: string, totals: { cells: number }) {
  const worksheet = new RegExp(`<${tagPrefix}worksheet(?=[\\s>/])`).test(xml);
  if (!worksheet && !new RegExp(`<${tagPrefix}sst(?=[\\s>/])`).test(xml)) return;
  // Remove non-markup sections so text that happens to mention XML tags is not counted.
  const markup = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (!worksheet) {
    for (const _match of markup.matchAll(new RegExp(`<${tagPrefix}si(?=[\\s>/])`, 'g'))) {
      if (++totals.cells > IMPORT_CELLS) throw workbookDimensionsError();
    }
    return;
  }
  let rows = 0;
  const tags = new RegExp(`<${tagPrefix}(row|c|mergeCell)(?=[\\s>/])([^>]*?)>`, 'g');
  for (const match of markup.matchAll(tags)) {
    const [, tag, fields] = match;
    if (!fields) {
      if (tag === 'row' && ++rows > IMPORT_ROWS) throw workbookDimensionsError();
      if (tag === 'c' && ++totals.cells > IMPORT_CELLS) throw workbookDimensionsError();
      continue;
    }
    const attr = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`).exec(fields)?.[2];
    if (tag === 'row') {
      const raw = attr('r');
      const row = raw ? Number(raw) : 0;
      if (++rows > IMPORT_ROWS || (raw && (!Number.isInteger(row) || row < 1 || row > IMPORT_ROWS)))
        throw workbookDimensionsError();
    } else if (tag === 'c') {
      const reference = attr('r');
      if (reference !== undefined) cellPosition(reference);
      if (++totals.cells > IMPORT_CELLS) throw workbookDimensionsError();
    } else {
      const [first, last] = (attr('ref') ?? '').split(':');
      if (!first) throw workbookDimensionsError();
      const a = cellPosition(first), b = cellPosition(last ?? first);
      totals.cells += (Math.abs(a.row - b.row) + 1) * (Math.abs(a.column - b.column) + 1);
      if (totals.cells > IMPORT_CELLS) throw workbookDimensionsError();
    }
  }
}
