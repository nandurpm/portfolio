import { open } from 'node:fs/promises';
import { checkImportSize } from '../src/io/import-limits';

export async function readBoundedImportFile(filename: string, maxBytes: number) {
  const file = await open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error('Choose a regular file.');
    checkImportSize(stat.size, maxBytes);
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      // Cap reads even if the file grows after stat. At most one extra byte is used to detect growth.
      const chunk = Buffer.allocUnsafe(Math.min(maxBytes - total + 1, 64 * 1024));
      const { bytesRead } = await file.read(chunk);
      if (!bytesRead) break;
      total += bytesRead;
      checkImportSize(total, maxBytes);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await file.close();
  }
}
