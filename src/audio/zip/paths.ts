/** Entry names inside a ZIP, and the titles made from them. */

export function normalizePath(entryName: string): string {
  return entryName.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function getDirName(entryName: string): string {
  const norm = normalizePath(entryName);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

/** File name without its folders, lower-cased. */
export function getBaseName(entryName: string): string {
  const norm = normalizePath(entryName);
  const idx = norm.lastIndexOf('/');
  return (idx === -1 ? norm : norm.slice(idx + 1)).toLowerCase();
}

/** Folders and the metadata macOS adds to archives. */
export function isIgnorableEntry(entryName: string): boolean {
  const norm = normalizePath(entryName);
  if (!norm || norm.endsWith('/')) return true;
  if (norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return true;
  const base = getBaseName(norm);
  return base.startsWith('._') || base === '.ds_store';
}

export function humanizeSlug(name: string): string {
  return name
    .replace(/\.(zip|json|mp3|flac|m4a|ogg|wav)$/i, '')
    .replace(/^stemline[_-]?(bundle|batch)$/i, 'Imported Track')
    .replace(/[_-]+/g, ' ')
    .trim();
}
