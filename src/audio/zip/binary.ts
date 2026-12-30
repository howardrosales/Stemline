/** Little-endian reads and the ZIP record signatures. */

export const EOCD_SIGNATURE = 0x06054b50;
export const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
export const ZIP64_EOCD_SIGNATURE = 0x06064b50;
export const CD_HEADER_SIGNATURE = 0x02014b50;
export const LOCAL_HEADER_SIGNATURE = 0x04034b50;

export function readUint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

export function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

export function readUint64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}
