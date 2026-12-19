interface Snapshot<T> {
  key: string
  savedAt: number
  value: T
}

const ENTRY_STATE = '__bewlyHistoryEntry'
const MAX_AGE = 15 * 60 * 1000
const MAX_ENTRIES = 3
const MAX_STORAGE_LENGTH = 750_000

/** Navigation API 的 key 不受 URL replaceState 影响，也不用改站点的 state。 */
export function getHistoryEntryKey(newEntry = false): string | undefined {
  const key = (window as Window & { navigation?: { currentEntry?: { key: string } } }).navigation?.currentEntry?.key
  if (key)
    return key

  try {
    const state: unknown = history.state
    if (state !== null && Object.getPrototypeOf(state) !== Object.prototype)
      return
    const record = state as Record<string, unknown> | null
    const saved = record?.[ENTRY_STATE]
    if (!newEntry && typeof saved === 'string')
      return saved
    const id = crypto.randomUUID()
    history.replaceState({ ...record, [ENTRY_STATE]: id }, '')
    return id
  }
  catch {
    // 无法写入历史条目标识时，正常加载页面。
  }
}

export function createHistorySnapshots<T>(storageKey: string) {
  const memory = new Map<string, Snapshot<T>>()
  const isRecent = (entry: Snapshot<T>) => entry.savedAt > Date.now() - MAX_AGE

  function readStored(): Snapshot<T>[] {
    try {
      const raw = sessionStorage.getItem(storageKey)
      if (!raw || raw.length > MAX_STORAGE_LENGTH)
        return []
      const entries: Snapshot<T>[] = JSON.parse(raw)
      return entries.filter(entry => entry && isRecent(entry))
    }
    catch {
      return []
    }
  }

  function read(key?: string): T | undefined {
    if (!key)
      return
    const local = memory.get(key)
    if (local && isRecent(local))
      return local.value
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    if (navigation?.type === 'back_forward')
      return readStored().find(entry => entry.key === key)?.value
  }

  function save(key: string, value: T | undefined, persist: boolean): void {
    const savedAt = Date.now()
    memory.delete(key)
    if (value !== undefined)
      memory.set(key, { key, value, savedAt })
    const oldest = memory.keys().next().value
    if (memory.size > MAX_ENTRIES && oldest !== undefined)
      memory.delete(oldest)

    if (!persist)
      return
    try {
      const entries = readStored().filter(entry => entry.key !== key)
      if (value !== undefined)
        entries.unshift({ key, value, savedAt })
      entries.length = Math.min(entries.length, MAX_ENTRIES)
      while (entries.length) {
        const raw = JSON.stringify(entries)
        if (raw.length <= MAX_STORAGE_LENGTH) {
          sessionStorage.setItem(storageKey, raw)
          return
        }
        entries.pop()
      }
      sessionStorage.removeItem(storageKey)
    }
    catch {
      // 禁用存储或配额不足时，下次仍可正常加载。
    }
  }

  return { read, save }
}
