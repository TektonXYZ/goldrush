// Builds every rock chunk of the mine in parallel module workers (falls back to the main thread if workers
// are unavailable). Returns the meshes grouped by level / shaft, plus the field for placing things on rock.
import type * as THREE from "three";
import type { MineLevel } from "../../core/types";
import { buildField, meshChunkRaw, toGeometry, type BakeSpec, type CaveField, type FieldDesc, type RawChunk } from "./cave";
import { bakeLamps, buildFieldDesc, chunkJobs, type ChunkJob } from "./levels";

export interface CaveBuild {
  desc: FieldDesc;
  field: CaveField;
  chunks: Array<{ group: MineLevel | "shaft"; geometry: THREE.BufferGeometry; tris: number }>;
  ms: number;
  workers: number;
}

function runSync(field: CaveField, jobs: ChunkJob[], bake: BakeSpec): Array<RawChunk | null> {
  return jobs.map((j) => meshChunkRaw(field, j.spec, bake));
}

async function runWorkers(desc: FieldDesc, jobs: ChunkJob[], bake: BakeSpec, n: number): Promise<Array<RawChunk | null>> {
  const results: Array<RawChunk | null> = new Array(jobs.length).fill(null);
  // biggest first so the long chunks start early
  const order = jobs.map((j, i) => ({ i, vol: (j.spec.max[0] - j.spec.min[0]) * (j.spec.max[1] - j.spec.min[1]) * (j.spec.max[2] - j.spec.min[2]) })).sort((a, b) => b.vol - a.vol);
  let next = 0;
  const key = `cave-${desc.seed}-${desc.prims.length}`;
  const workers: Worker[] = [];
  try {
    await Promise.all(
      Array.from({ length: n }, () =>
        new Promise<void>((resolve, reject) => {
          const w = new Worker(new URL("./cave.worker.ts", import.meta.url), { type: "module" });
          workers.push(w);
          let sentDesc = false;
          const give = () => {
            if (next >= order.length) {
              resolve();
              return;
            }
            const { i } = order[next++];
            w.onmessage = (e: MessageEvent<{ id: number; raw?: RawChunk | null; error?: string }>) => {
              if (e.data.error) {
                reject(new Error(e.data.error));
                return;
              }
              results[e.data.id] = e.data.raw ?? null;
              give();
            };
            w.postMessage({ id: i, key, desc: sentDesc ? undefined : desc, spec: jobs[i].spec, bake });
            sentDesc = true;
          };
          w.onerror = (e) => reject(new Error(e.message || "cave worker failed"));
          give();
        }),
      ),
    );
  } finally {
    for (const w of workers) w.terminate();
  }
  return results;
}

export async function buildCave(): Promise<CaveBuild> {
  const t0 = performance.now();
  const desc = buildFieldDesc();
  const field = buildField(desc);
  const jobs = chunkJobs();
  const bake = bakeLamps();
  let raws: Array<RawChunk | null>;
  let n = Math.max(1, Math.min(jobs.length, (navigator.hardwareConcurrency || 4) - 1, 10));
  try {
    if (typeof Worker === "undefined") throw new Error("no workers");
    raws = await runWorkers(desc, jobs, bake, n);
  } catch (e) {
    console.warn("[mine] cave workers unavailable, meshing on the main thread:", (e as Error)?.message ?? e);
    n = 0;
    raws = runSync(field, jobs, bake);
  }
  const chunks: CaveBuild["chunks"] = [];
  raws.forEach((r, i) => {
    if (r) chunks.push({ group: jobs[i].group, geometry: toGeometry(r), tris: r.tris });
  });
  return { desc, field, chunks, ms: performance.now() - t0, workers: n };
}
