// Bun (1.3.0) has no CompressionStream yet: the same raw DEFLATE from zlib, for tests only. Browsers and Node have it.
import { deflateRawSync, inflateRawSync } from "node:zlib";

function polyfill(name: "CompressionStream" | "DecompressionStream", fn: (b: Buffer) => Buffer) {
  if (name in globalThis) return;
  (globalThis as any)[name] = class {
    constructor(format: string) {
      if (format !== "deflate-raw") throw new Error(`test polyfill: ${format} not supported`);
      const chunks: Uint8Array[] = [];
      return new TransformStream<Uint8Array, Uint8Array>({
        transform: (c) => void chunks.push(c),
        flush: (out) => out.enqueue(new Uint8Array(fn(Buffer.concat(chunks)))),
      });
    }
  };
}
polyfill("CompressionStream", deflateRawSync);
polyfill("DecompressionStream", inflateRawSync);
