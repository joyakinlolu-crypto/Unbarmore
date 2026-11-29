import { db } from '../db/supabase.js';

/**
 * Old generated pictures and videos are deleted so storage does not grow forever. Logos and PDF receipts/invoices/statements are never touched.
 * Videos have been delivered long before this (WhatsApp keeps its own copy in the owner's chat).
 */
export const RETENTION_DAYS = Number(process.env.STORAGE_RETENTION_DAYS) || 45;
export const CLEANUP_BUCKETS = ['videos', 'cleaned-images', 'raw-images'] as const;

export interface StoredFile { name: string; id: string | null; created_at?: string | null }

/** Names under `prefix` that are old enough to delete. Folders (no id), logos and anything without a date are kept. Pure. */
export function selectExpired(files: StoredFile[], prefix: string, cutoffMs: number): string[] {
  return files
    .filter((f) => f.id && f.created_at && Date.parse(f.created_at) < cutoffMs && !/^logo(-auto)?\./i.test(f.name))
    .map((f) => (prefix ? `${prefix}/${f.name}` : f.name));
}

export interface CleanupResult { checked: number; deleted: number; dryRun: boolean; byBucket: Record<string, number> }

async function listAll(bucket: string, prefix: string): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  for (let offset = 0; offset < 20_000; offset += 1000) {
    const { data, error } = await db.storage.from(bucket).list(prefix, { limit: 1000, offset, sortBy: { column: 'created_at', order: 'asc' } });
    if (error || !data?.length) break;
    out.push(...(data as unknown as StoredFile[]));
    if (data.length < 1000) break;
  }
  return out;
}

/** Delete generated files older than RETENTION_DAYS. `dryRun` only counts. Stops after `budgetMs` and carries on the next day. */
export async function cleanupStorage(opts: { dryRun?: boolean; now?: number; budgetMs?: number } = {}): Promise<CleanupResult> {
  const now = opts.now ?? Date.now(), cutoff = now - RETENTION_DAYS * 86_400_000, budget = now + (opts.budgetMs ?? 4 * 60_000);
  const res: CleanupResult = { checked: 0, deleted: 0, dryRun: !!opts.dryRun, byBucket: {} };
  for (const bucket of CLEANUP_BUCKETS) {
    res.byBucket[bucket] = 0;
    const top = await listAll(bucket, '');
    const day = Math.floor(now / 86_400_000), folders = top.filter((f) => !f.id), start = folders.length ? (day * 37) % folders.length : 0;
    const order = [...folders.slice(start), ...folders.slice(0, start)];            // a different shop first each day, so a time-limited run still reaches everyone
    for (const folder of order) {
      if (Date.now() > budget) return res;
      const level1 = await listAll(bucket, folder.name);
      const targets: { prefix: string; files: StoredFile[] }[] = [{ prefix: folder.name, files: level1 }];
      for (const sub of level1.filter((f) => !f.id)) targets.push({ prefix: `${folder.name}/${sub.name}`, files: await listAll(bucket, `${folder.name}/${sub.name}`) });
      for (const t of targets) {
        res.checked += t.files.filter((f) => f.id).length;
        const old = selectExpired(t.files, t.prefix, cutoff);
        if (!old.length) continue;
        if (!opts.dryRun) {
          for (let i = 0; i < old.length; i += 100) {
            const { error } = await db.storage.from(bucket).remove(old.slice(i, i + 100));
            if (error) console.error('[cleanup] could not delete', bucket, error.message);
          }
        }
        res.deleted += old.length; res.byBucket[bucket] = (res.byBucket[bucket] ?? 0) + old.length;
      }
    }
  }
  return res;
}
