import { inflateSync } from "node:zlib";

/** One file of a pack, as it was before Workbench compressed it. */
export interface PakFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * The files in a `data.pak`, as Workbench writes it (seen in the packs of game
 * 1.9.0.42; the format has no public description). It is an IFF file: `FORM`,
 * its size, `PAC1`, then chunks of a name, a big-endian size and their bytes.
 * `FILE` is the tree of names; every number in it is little-endian. An entry is
 * a kind (0 a directory, 1 a file) and a name with its length before it. A
 * directory goes on with the number of its entries and the entries. A file goes
 * on with 24 bytes: where its bytes start in the pack, their size there, their
 * size unpacked, six bytes of zero, whether zlib packed them, the level, and a
 * time. Anything else throws.
 */
export const readPak = (pak: Buffer): ReadonlyArray<PakFile> => {
  const tag = (at: number): string => pak.toString("latin1", at, at + 4);
  if (tag(0) !== "FORM" || tag(8) !== "PAC1") throw new Error("it does not begin as a pack does");
  let at = 12;
  while (tag(at) !== "FILE") at += 8 + pak.readUInt32BE(at + 4);
  at += 8;

  const files: Array<PakFile> = [];
  const entry = (parent: string): void => {
    const kind = pak.readUInt8(at);
    const nameEnd = at + 2 + pak.readUInt8(at + 1);
    const path = parent + pak.toString("utf8", at + 2, nameEnd);
    at = nameEnd;
    if (kind === 0) {
      const entries = pak.readUInt32LE(at);
      at += 4;
      for (let index = 0; index < entries; index += 1) entry(path === "" ? "" : `${path}/`);
      return;
    }
    if (kind !== 1) throw new Error(`${path} is of an unknown kind, ${kind}`);
    const start = pak.readUInt32LE(at);
    const stored = pak.subarray(start, start + pak.readUInt32LE(at + 4));
    const bytes = pak.readUInt8(at + 18) === 1 ? inflateSync(stored) : stored;
    if (bytes.length !== pak.readUInt32LE(at + 8)) throw new Error(`${path} is cut short`);
    files.push({ path, bytes });
    at += 24;
  };
  entry("");
  return files;
};
