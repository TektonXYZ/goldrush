// Meshes cave chunks off the main thread. The field is rebuilt once per description (`key`) and reused for
// every chunk this worker is handed; results come back as transferable typed arrays.
import { buildField, meshChunkRaw, type BakeSpec, type CaveField, type ChunkSpec, type FieldDesc } from "./cave";

interface Job {
  id: number;
  key: string;
  desc?: FieldDesc;
  spec: ChunkSpec;
  bake: BakeSpec;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null;
  postMessage(msg: unknown, opts?: { transfer?: Transferable[] }): void;
};

let cached: { key: string; field: CaveField } | null = null;

scope.onmessage = (e) => {
  const { id, key, desc, spec, bake } = e.data;
  try {
    if (!cached || cached.key !== key) {
      if (!desc) throw new Error("no field description");
      cached = { key, field: buildField(desc) };
    }
    const raw = meshChunkRaw(cached.field, spec, bake);
    if (!raw) {
      scope.postMessage({ id, raw: null });
      return;
    }
    scope.postMessage({ id, raw }, { transfer: [raw.pos.buffer, raw.normal.buffer, raw.color.buffer, raw.light.buffer, raw.misc.buffer, raw.tier.buffer, raw.index.buffer] });
  } catch (err) {
    scope.postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
