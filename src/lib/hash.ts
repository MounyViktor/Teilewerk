// Prüfsummen für das Archiv (GoBD: Unveränderbarkeit nachweisbar machen).
//
// SHA-256 hier bewusst synchron in JavaScript: IndexedDB-Transaktionen enden von selbst, sobald man auf etwas
// anderes als die Datenbank wartet (z. B. crypto.subtle). So lassen sich Belege und Protokolleinträge in
// derselben Transaktion prüfen und verketten, in der sie gespeichert werden.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 als Hex-Text, synchron. */
export function sha256Sync(input: ArrayBuffer | Uint8Array | string): string {
  const data = typeof input === "string" ? new TextEncoder().encode(input)
    : input instanceof Uint8Array ? input : new Uint8Array(input);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const len = data.length;
  // Nachricht + 0x80 + Nullen + Länge in Bit (64 Bit, big endian), aufgefüllt auf Vielfache von 64 Byte.
  const total = Math.ceil((len + 9) / 64) * 64;
  const tail = new Uint8Array(total - Math.floor(len / 64) * 64);
  const fullBlocks = Math.floor(len / 64);
  tail.set(data.subarray(fullBlocks * 64));
  tail[len - fullBlocks * 64] = 0x80;
  const bits = len * 8;
  const tv = new DataView(tail.buffer);
  tv.setUint32(tail.length - 8, Math.floor(bits / 0x100000000));
  tv.setUint32(tail.length - 4, bits >>> 0);

  const block = (src: Uint8Array, off: number) => {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (src[j] << 24) | (src[j + 1] << 16) | (src[j + 2] << 8) | src[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  };

  for (let i = 0; i < fullBlocks; i++) block(data, i * 64);
  for (let off = 0; off < tail.length; off += 64) block(tail, off);
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

/** JSON mit sortierten Schlüsseln: derselbe Inhalt ergibt immer denselben Text und damit dieselbe Prüfsumme. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

// --- Verkettetes Änderungsprotokoll ---
//
// Jeder neue Eintrag enthält die Prüfsumme seines Vorgängers (`prev`) und seine eigene (`hash`).
// Wird ein Eintrag geändert, gelöscht oder eingeschoben, passt die Kette ab dieser Stelle nicht mehr.
// Einträge ohne Prüfsumme (vor der Einführung oder von einer älteren App-Version) werden durch einen
// Eintrag „protokoll_versiegelt“ festgehalten: Er trägt eine Prüfsumme über genau diese Einträge.

export const GENESIS = "0".repeat(64);
export const SEAL_ACTION = "protokoll_versiegelt";

export interface ChainFields { id: number; at: string; action: string; entity: string; entity_id: number | null; details: Record<string, unknown> }

export function entryHash(e: ChainFields, prev: string): string {
  return sha256Sync(canonical({ id: e.id, at: e.at, action: e.action, entity: e.entity, entity_id: e.entity_id, details: e.details ?? {}, prev }));
}

/** Prüfsumme über Einträge ohne eigene Verkettung, in der Reihenfolge ihrer Nummern. */
export function sealDigest(entries: ChainFields[]): string {
  return sha256Sync([...entries].sort((a, b) => a.id - b.id)
    .map((e) => canonical({ id: e.id, at: e.at, action: e.action, entity: e.entity, entity_id: e.entity_id, details: e.details ?? {} }))
    .join("\n"));
}
