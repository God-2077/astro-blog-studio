import { get, promisifyRequest, type UseStore } from 'idb-keyval';
import type { BackupRecord } from './model';

// 解密不能跨越 IDB 事务。先核对完整版本，再在同一读写事务里比较原始信封并删除。
export async function removeVersion<T extends BackupRecord>(
  store: UseStore,
  slot: string,
  expected: T,
  decode: (slot: string, value: unknown) => Promise<T | null>,
): Promise<boolean> {
  const raw = await get<unknown>(slot, store);
  if (raw === undefined) return true;
  const current = await decode(slot, raw);
  if (!current || JSON.stringify(current) !== JSON.stringify(expected)) return false;
  const serialized = JSON.stringify(raw);
  return store('readwrite', async (rows) => {
    const done = promisifyRequest(rows.transaction);
    const request = rows.get(slot);
    let removed = false;
    request.onsuccess = () => {
      if (JSON.stringify(request.result) === serialized) {
        rows.delete(slot);
        removed = true;
      }
    };
    await done;
    return removed;
  });
}
