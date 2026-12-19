export interface ScrollAnchor {
  top: number
  anchorKey?: string
  offset?: number
}

export function captureScrollAnchor(root: HTMLElement, keyAttribute: string): ScrollAnchor {
  const position: ScrollAnchor = { top: root.scrollTop }
  if (position.top <= 0)
    return position

  const rootTop = root.getBoundingClientRect().top
  for (const card of Array.from(root.querySelectorAll(`[${keyAttribute}]`))) {
    const rect = card.getBoundingClientRect()
    if (rect.height > 0 && rect.bottom > rootTop + 24) {
      position.anchorKey = card.getAttribute(keyAttribute) ?? undefined
      position.offset = rect.top - rootTop
      break
    }
  }
  return position
}

export function restoreScrollAnchor(root: HTMLElement, keyAttribute: string, position: ScrollAnchor): void {
  const anchor = typeof position.anchorKey === 'string'
    ? root.querySelector(`[${keyAttribute}="${CSS.escape(position.anchorKey)}"]`)
    : null
  if (anchor && Number.isFinite(position.offset)) {
    root.scrollTop += anchor.getBoundingClientRect().top - root.getBoundingClientRect().top - position.offset!
  }
  else {
    root.scrollTop = Number.isFinite(position.top)
      ? position.top
      : 0
  }
}
