/**
 * Reads the package name and version out of an APK, so the admin cannot label an upload
 * with the wrong version. An APK is a zip whose AndroidManifest.xml is binary XML.
 */
import zlib from 'node:zlib';

const MANIFEST = 'AndroidManifest.xml';
const MAX_MANIFEST = 8 * 1024 * 1024;
const VERSION_CODE = 0x0101021b; // android.R.attr.versionCode
const VERSION_NAME = 0x0101021c;

function manifestBytes(zip) {
  let end = zip.length - 22;
  const oldest = Math.max(0, end - 0xffff); // the trailing comment is at most 64 KB
  while (end >= oldest && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < oldest) throw new Error('not a zip');
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n -= 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad directory');
    const nameLength = zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === MANIFEST) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 0 ? data
        : zlib.inflateRawSync(data, { maxOutputLength: MAX_MANIFEST });
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error('no manifest');
}

function stringPool(xml, chunk) {
  const utf8 = Boolean(xml.readUInt32LE(chunk + 16) & 0x100);
  const base = chunk + xml.readUInt32LE(chunk + 20);
  return (index) => {
    if (index === 0xffffffff) return null;
    let at = base + xml.readUInt32LE(chunk + 28 + index * 4);
    if (utf8) {
      at += xml[at] & 0x80 ? 2 : 1; // length in characters, then in bytes
      let size = xml[at++];
      if (size & 0x80) size = ((size & 0x7f) << 8) | xml[at++];
      return xml.toString('utf8', at, at + size);
    }
    let size = xml.readUInt16LE(at);
    at += 2;
    if (size & 0x8000) { size = ((size & 0x7fff) << 16) | xml.readUInt16LE(at); at += 2; }
    return xml.toString('utf16le', at, at + size * 2);
  };
}

/** @returns {{package: string, versionCode: number, versionName: string} | null} null when it is not a readable APK */
export function readApk(zip) {
  try {
    const xml = manifestBytes(zip);
    let text;
    let ids = () => 0;
    for (let at = xml.readUInt16LE(2); at < xml.length; at += xml.readUInt32LE(at + 4)) {
      const type = xml.readUInt16LE(at);
      const size = xml.readUInt32LE(at + 4);
      if (size < 8) return null;
      if (type === 0x0001) text = stringPool(xml, at);
      else if (type === 0x0180) {
        const start = at;
        const count = (size - 8) / 4;
        ids = (i) => (i < count ? xml.readUInt32LE(start + 8 + i * 4) : 0);
      } else if (type === 0x0102) { // the first element is <manifest>
        const found = {};
        const first = at + 16 + xml.readUInt16LE(at + 24);
        const step = xml.readUInt16LE(at + 26);
        for (let i = 0; i < xml.readUInt16LE(at + 28); i += 1) {
          const attribute = first + i * step;
          const name = xml.readUInt32LE(attribute + 4);
          const data = xml.readUInt32LE(attribute + 16);
          if (ids(name) === VERSION_CODE) found.versionCode = data;
          else if (ids(name) === VERSION_NAME) found.versionName = xml[attribute + 15] === 3 ? text(data) : null;
          else if (text(name) === 'package') found.package = text(data);
        }
        return found.package && found.versionName && found.versionCode ? found : null;
      }
    }
    return null;
  } catch {
    return null; // truncated or not an APK at all
  }
}
