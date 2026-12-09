import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { chooseFile } from '../src/io/files';
import { IMPORT_COLUMNS, TABLE_IMPORT_BYTES } from '../src/io/import-limits';
import { parseCSV } from '../src/io/import';
import { readBoundedWorkbookParts, validateWorkbookXml } from '../src/io/archive-limits';
import { readBoundedImportFile } from '../electron/bounded-import';

describe('import resource guards', () => {
  it('rejects an oversized browser file before asking it for bytes', async () => {
    const arrayBuffer = vi.fn();
    const input = { files: [{ name: 'report.csv', size: TABLE_IMPORT_BYTES + 1, arrayBuffer }], onchange: () => {}, click() { this.onchange(); } };
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { createElement: () => input });
    try {
      await expect(chooseFile(['xlsx', 'csv'])).rejects.toThrow('10 MB');
      expect(arrayBuffer).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('handles browser read failure without leaving the picker promise pending', async () => {
    const arrayBuffer = vi.fn().mockRejectedValue(new Error('Cannot read file.'));
    const input = { files: [{ name: 'report.csv', size: 15, arrayBuffer }], onchange: () => {}, click() { this.onchange(); } };
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { createElement: () => input });
    try { await expect(chooseFile(['csv'])).rejects.toThrow('Cannot read file.'); }
    finally { vi.unstubAllGlobals(); }
  });

  it('bounds desktop bytes with a small ordinary file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tracker-import-test-'));
    const file = join(directory, 'report.csv');
    try {
      await writeFile(file, 'Date\n');
      await expect(readBoundedImportFile(file, 4)).rejects.toThrow('Choose a file no larger');
      await expect(readBoundedImportFile(file, 5)).resolves.toEqual(Buffer.from('Date\n'));
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('counts real streamed bytes rather than relying on declared archive metadata', async () => {
    const zip = new JSZip();
    const text = '<worksheet><sheetData/></worksheet>';
    zip.file('xl/worksheets/sheet1.xml', text);
    const files = Object.values((await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).files);
    const process = vi.fn();
    await expect(readBoundedWorkbookParts(files, process, { parts: 5, partBytes: 80, expandedBytes: 25 })).rejects.toThrow('expanded files');
    expect(process).not.toHaveBeenCalled();
    await readBoundedWorkbookParts(files, process, { parts: 5, partBytes: 80, expandedBytes: 80 });
    expect(process).toHaveBeenCalledWith(expect.anything(), text);
  });

  it('counts normal namespace-prefixed worksheet cells and merge areas', () => {
    const total = { cells: 0 };
    validateWorkbookXml('<x:worksheet><x:row r="2"><x:c r="A2"/><x:c r="B2"/></x:row><x:mergeCell ref="A3:C3"/></x:worksheet>', total);
    expect(total.cells).toBe(5);
  });

  it('bounds standalone CSV column allocation', () => {
    expect(parseCSV('Date,Category\n2026-12-01,Food')).toHaveLength(2);
    expect(() => parseCSV(Array.from({ length: IMPORT_COLUMNS + 1 }, () => 'Column').join(','))).toThrow('too many columns');
  });
});
