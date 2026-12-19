import type { SearchRouteState, SearchVideoPage } from './types'
import type { ScrollAnchor } from '~/utils/scrollAnchor'
import { getUserID } from '~/utils/cookie'
import { createHistorySnapshots, getHistoryEntryKey } from '~/utils/historySnapshots'
import { buildSearchUrl } from './utils'

export interface SearchVisit extends Omit<SearchVideoPage, 'pageSize'> {
  position: ScrollAnchor
  activeKey?: string
  focusKey?: string
}

const snapshots = createHistorySnapshots<SearchVisit>('bewly-search-visits-v1')

export function getSearchVisitKey(route: SearchRouteState, newEntry = false): string | undefined {
  const key = getHistoryEntryKey(newEntry)
  if (!key)
    return
  const url = buildSearchUrl(location.pathname, route.keyword, route.page, route.filters)
  return `${getUserID()}:${key}:${url}`
}

export function readSearchVisit(key?: string): SearchVisit | undefined {
  const visit = snapshots.read(key)
  if (visit && Array.isArray(visit.items) && Number.isFinite(visit.position?.top)
    && Number.isInteger(visit.page) && visit.page > 0
    && Number.isFinite(visit.total) && Number.isFinite(visit.numPages)
    && visit.items.every(item => item && (typeof item.bvid === 'string' || typeof item.aid === 'number'))) {
    return visit
  }
}

export const saveSearchVisit = snapshots.save
