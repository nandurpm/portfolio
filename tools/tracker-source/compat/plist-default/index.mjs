// The upstream patched release removed the default export used by
// Electron's packaging libraries. Expose the existing named API as default.
import * as plist from 'plist-patched';
export * from 'plist-patched';
export default plist;
