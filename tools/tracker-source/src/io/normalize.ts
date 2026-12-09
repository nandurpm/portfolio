import { readBoundedWorkbookParts, validateWorkbookXml } from './archive-limits';
import { checkImportSize, IMPORT_ARCHIVE_BYTES, IMPORT_PART_BYTES, TABLE_IMPORT_BYTES } from './import-limits';

/** ExcelJS 4.x expects unprefixed SpreadsheetML elements. Preserve values/formulas while
 * normalizing equivalent namespace-prefixed OOXML (including the supplied workbook). */
export async function excelCompatible(bytes: Uint8Array): Promise<Uint8Array> {
  checkImportSize(bytes.byteLength, TABLE_IMPORT_BYTES);
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes).catch(() => {
    throw Error('Choose a valid, unencrypted Excel workbook.');
  });
  let changed = false;
  const totals = { cells: 0 };
  // Limit the accumulated added characters from path rewrites as well as the input archive.
  let rewrittenGrowth = 0;
  await readBoundedWorkbookParts(Object.values(zip.files), (file, original) => {
    validateWorkbookXml(original, totals);
    let xml = original;
    if (file.name.endsWith('.rels')) {
      const directory = file.name.replace(/(?:^|\/)_rels\/[^/]+$/, '');
      xml = xml.replace(/Target="\/([^"#]+)"/g, (_match, target: string) => {
        const from = directory.split('/').filter(Boolean),
          to = target.split('/');
        while (from.length && to.length && from[0] === to[0]) {
          from.shift();
          to.shift();
        }
        const replacement = `Target="${'../'.repeat(from.length)}${to.join('/')}"`;
        rewrittenGrowth += Math.max(0, replacement.length - _match.length);
        if (rewrittenGrowth > Math.min(IMPORT_ARCHIVE_BYTES / 32, IMPORT_PART_BYTES - original.length))
          throw Error('Choose a smaller workbook. It has too many internal links.');
        changed = true;
        return replacement;
      });
      if (xml !== original) zip.file(file.name, xml);
      return;
    }
    const namespaces = new Map<string, string>();
    for (const match of xml.matchAll(/xmlns:([A-Za-z_][\w.-]*)=["']http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main["']/g)) {
      if (match[1]) namespaces.set(match[1], match[0]);
      if (namespaces.size > 12) throw Error('Choose a simpler Excel workbook with fewer namespace declarations.');
    }
    const hasDates = /<c\b[^>]*\bt=["']d["']/.test(xml);
    if (!namespaces.size && !hasDates) return;
    for (const [name, declaration] of namespaces) {
      const prefix = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      xml = xml
        .replace(new RegExp(`(<\\/?)(?:${prefix}):`, 'g'), '$1')
        .replaceAll(declaration, 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"');
    }
    xml = xml.replace(/(<c\b[^>]*\bt=)["']d["']/g, '$1"str"');
    zip.file(file.name, xml);
    changed = true;
  });
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : bytes;
}
