import type { HomeCard } from './types'
import type { ScrollAnchor } from '~/utils/scrollAnchor'
import { createHistorySnapshots, getHistoryEntryKey } from '~/utils/historySnapshots'
import { captureScrollAnchor, restoreScrollAnchor } from '~/utils/scrollAnchor'
import { HOME_MAX_PAGES } from './constants'

interface HomePosition extends ScrollAnchor {
  activeKey?: string
  focusKey?: string
}

export interface HomeVisit {
  cards: HomeCard[]
  freshIdx: number
  noMore: boolean
  position?: HomePosition
}

const CARD_KEY = 'data-bewly-home-card'
const CARD_SELECTOR = `[${CARD_KEY}]`
const snapshots = createHistorySnapshots<HomeVisit>('bewly-home-visits-v2')

export function getHomeVisitKey(userId: string): string | undefined {
  const entryKey = getHistoryEntryKey()
  if (entryKey)
    return `${userId}:${entryKey}`
}

export function readHomeVisit(key?: string): HomeVisit | undefined {
  const visit = snapshots.read(key)
  if (!visit?.cards?.length || !Array.isArray(visit.cards)
    || !Number.isInteger(visit.freshIdx) || visit.freshIdx < 1 || visit.freshIdx > HOME_MAX_PAGES
    || !visit.cards.every(card => typeof card?.key === 'string' && typeof card.video?.title === 'string')) {
    return
  }
  return visit
}

export function saveHomeVisit(key: string, visit: HomeVisit, persist: boolean): void {
  snapshots.save(key, visit.cards.length ? visit : undefined, persist)
}

export function captureHomePosition(root: HTMLElement): HomePosition {
  const position: HomePosition = captureScrollAnchor(root, CARD_KEY)
  position.activeKey = root.querySelector('[data-keyboard-active]')
    ?.closest<HTMLElement>(CARD_SELECTOR)
    ?.dataset
    .bewlyHomeCard
  const focused = document.activeElement
  if (focused && root.contains(focused) && focused.matches(':focus-visible'))
    position.focusKey = focused.closest<HTMLElement>(CARD_SELECTOR)?.dataset.bewlyHomeCard
  return position
}

export function findHomeCard(root: HTMLElement, key?: string): HTMLElement | null {
  if (typeof key !== 'string')
    return null
  return root.querySelector(`[${CARD_KEY}="${CSS.escape(key)}"] [data-video-card]`)
}

export function restoreHomePosition(root: HTMLElement, position: HomePosition): void {
  restoreScrollAnchor(root, CARD_KEY, position)
}
