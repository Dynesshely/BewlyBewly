/**
 * 列表页（稍后再看 / 历史 / 收藏）共用的批量选择状态机。
 *
 * # 为什么抽成 composable
 *
 * 三个页面的批量选择行为必须完全一致：进入 / 退出、全选、反选、Esc、写操作在途时
 * 禁止重复提交、逐条串行的进度、失败条数统计、失败项保留选中以便重试。
 * 这些逻辑写三遍必然漂移，所以这里只做一件事：把「选择 + 批量执行」收敛成一份，
 * 页面只负责「拿哪些 key」和「每条 key 调哪个写接口」。
 *
 * # 写操作为什么不用 Promise.all
 *
 * B 站写接口有风控（-352 / -412），fetcher 里已有 300ms 串行闸门，
 * 这里再保持**严格串行**：一次只发一个请求，边发边更新进度，
 * 中途失败也不会把后面的请求一起带崩。
 *
 * # 失败项的处置
 *
 * 成功的条目由调用方（hook 的 removeOne / unfavorite）从本地列表移除；
 * 这里只把**失败**的 key 留在选中集合里，选择模式也不退出 ——
 * 用户能直接再点一次「删除所选」重试，而不是得到一句「失败了」然后对着不确定的列表。
 */
import { computed, ref } from 'vue'

/** 批量执行的实时进度 */
export interface BatchProgress {
  /** 总条数 */
  total: number
  /** 已处理条数（成功 + 失败） */
  done: number
  /** 成功条数 */
  removed: number
  /** 失败条数 */
  failed: number
}

/** 批量执行结果 */
export interface BatchOutcome {
  total: number
  removed: number
  failed: number
  /** 失败的 key（已被留在选中集合里，可直接重试） */
  failedKeys: string[]
}

export function useBatchSelection() {
  /** 是否处于批量选择模式 */
  const selectMode = ref(false)
  /** 已选卡片的 key */
  const selectedKeys = ref<string[]>([])
  /** 写操作在途（期间禁止重复提交 / 改选择 / 退出） */
  const busy = ref(false)
  /** 在途时的进度；不在途时为 null */
  const progress = ref<BatchProgress | null>(null)
  /** 上一轮批量执行的结果（只有失败时保留，用于操作条上的「成功 N / 失败 M」） */
  const lastOutcome = ref<{ removed: number, failed: number } | null>(null)

  const selectedCount = computed(() => selectedKeys.value.length)

  function isSelected(key: string): boolean {
    return selectedKeys.value.includes(key)
  }

  /** 给定 key 集合是否全被选中（空集合视为未全选） */
  function isAllSelected(keys: string[]): boolean {
    return keys.length > 0 && keys.every(key => isSelected(key))
  }

  function clearSelection() {
    if (busy.value)
      return
    selectedKeys.value = []
    lastOutcome.value = null
  }

  /** 单条从选中集合里移除（单条删除成功后调用；在途时由 runBatch 自己收尾） */
  function deselect(key: string) {
    if (busy.value)
      return
    selectedKeys.value = selectedKeys.value.filter(item => item !== key)
  }

  function exitSelectMode() {
    if (busy.value)
      return
    selectMode.value = false
    selectedKeys.value = []
    progress.value = null
    lastOutcome.value = null
  }

  function toggleSelectMode() {
    if (busy.value)
      return
    if (selectMode.value) {
      exitSelectMode()
      return
    }
    selectMode.value = true
    progress.value = null
    lastOutcome.value = null
  }

  function toggleSelect(key: string) {
    if (busy.value)
      return
    selectedKeys.value = isSelected(key)
      ? selectedKeys.value.filter(item => item !== key)
      : [...selectedKeys.value, key]
    lastOutcome.value = null
  }

  /** 全选一组 key（页面传「当前过滤结果」，不是整份历史） */
  function selectAll(keys: string[]) {
    if (busy.value)
      return
    selectedKeys.value = [
      ...new Set(keys),
    ]
    lastOutcome.value = null
  }

  /**
   * 逐条串行执行批量写操作。
   *
   * @param keys 要处理的 key（自动去重）
   * @param task 单条任务；返回 null 表示成功，否则是失败原因
   */
  async function runBatch(
    keys: string[],
    task: (key: string) => Promise<string | null>,
  ): Promise<BatchOutcome> {
    const uniqueKeys = [
      ...new Set(keys),
    ]
    if (!uniqueKeys.length || busy.value) {
      return {
        total: 0,
        removed: 0,
        failed: 0,
        failedKeys: [],
      }
    }

    busy.value = true
    progress.value = {
      total: uniqueKeys.length,
      done: 0,
      removed: 0,
      failed: 0,
    }
    lastOutcome.value = null
    const failedKeys: string[] = []

    try {
      for (const key of uniqueKeys) {
        let reason: string | null
        try {
          reason = await task(key)
        }
        catch (error) {
          reason = error instanceof Error
            ? error.message
            : String(error)
        }

        const snapshot = progress.value
        if (!snapshot)
          break
        if (reason) {
          failedKeys.push(key)
          snapshot.failed++
        }
        else {
          snapshot.removed++
        }
        snapshot.done++
      }

      return {
        total: uniqueKeys.length,
        removed: progress.value?.removed ?? 0,
        failed: failedKeys.length,
        failedKeys,
      }
    }
    finally {
      const final = progress.value
      busy.value = false
      // 失败项保留选中，方便原地重试；全部成功则直接退出选择模式
      selectedKeys.value = [...failedKeys]
      if (failedKeys.length && final) {
        lastOutcome.value = {
          removed: final.removed,
          failed: final.failed,
        }
        progress.value = null
      }
      else {
        selectMode.value = false
        progress.value = null
        lastOutcome.value = null
      }
    }
  }

  return {
    selectMode,
    selectedKeys,
    selectedCount,
    busy,
    progress,
    lastOutcome,
    isSelected,
    isAllSelected,
    toggleSelectMode,
    exitSelectMode,
    toggleSelect,
    selectAll,
    clearSelection,
    deselect,
    runBatch,
  }
}
