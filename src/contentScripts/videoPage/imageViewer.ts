/**
 * 评论图片查看器（第 82 轮首版；第 155 轮重做为页内完整查看器）。
 *
 * 能力：缩放（滚轮 / 按钮 / 键盘，带百分比）、旋转（±90°）、放大后拖拽平移、
 * 双击复位、多图切换（←/→）、底部显示所在评论正文、Esc/点空白关闭、关闭后焦点回到触发图片。
 *
 * 不引新依赖；挂到 document.body，z-index 高于视频页宿主（1000）。
 */
const VIEWER_ID = 'bewly-image-viewer'

export interface ImageViewerOptions {
  /** 要浏览的图片（通常来自同一条评论） */
  urls: string[]
  /** 起始下标 */
  index?: number
  /** 底部展示的评论正文 */
  caption?: string
}

interface ViewerState {
  urls: string[]
  index: number
  scale: number
  rotation: number
  tx: number
  ty: number
  caption: string
  trigger: Element | null
}

let state: ViewerState | null = null
let root: HTMLElement | null = null

const MIN_SCALE = 0.3
const MAX_SCALE = 5

function render(): void {
  if (!root || !state)
    return
  const img = root.querySelector<HTMLImageElement>('.bvp-viewer__img')
  if (img) {
    img.src = state.urls[state.index]
    img.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale}) rotate(${state.rotation}deg)`
  }
  const counter = root.querySelector<HTMLElement>('.bvp-viewer__counter')
  if (counter) {
    counter.textContent = state.urls.length > 1
      ? `${state.index + 1} / ${state.urls.length}`
      : ''
  }
  const zoom = root.querySelector<HTMLElement>('.bvp-viewer__zoom')
  if (zoom)
    zoom.textContent = `${Math.round(state.scale * 100)}%`

  const caption = root.querySelector<HTMLElement>('.bvp-viewer__caption')
  if (caption) {
    caption.textContent = state.caption
    caption.hidden = !state.caption
  }

  const prev = root.querySelector<HTMLElement>('.bvp-viewer__nav--prev')
  const next = root.querySelector<HTMLElement>('.bvp-viewer__nav--next')
  prev?.classList.toggle('is-hidden', state.urls.length <= 1)
  next?.classList.toggle('is-hidden', state.urls.length <= 1)
  root.classList.toggle('is-zoomed', state.scale > 1.001)
}

function step(delta: number): void {
  if (!state || state.urls.length <= 1)
    return
  state.index = (state.index + delta + state.urls.length) % state.urls.length
  state.scale = 1
  state.rotation = 0
  state.tx = 0
  state.ty = 0
  render()
}

function zoom(delta: number): void {
  if (!state)
    return
  state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number((state.scale + delta).toFixed(3))))
  if (state.scale <= 1) {
    state.tx = 0
    state.ty = 0
  }
  render()
}

function rotate(delta: 90 | -90): void {
  if (!state)
    return
  state.rotation = (state.rotation + delta) % 360
  render()
}

function resetView(): void {
  if (!state)
    return
  state.scale = 1
  state.rotation = 0
  state.tx = 0
  state.ty = 0
  render()
}

function close(): void {
  const trigger = state?.trigger
  root?.remove()
  root = null
  state = null
  window.removeEventListener('keydown', onKeyDown, true)
  if (trigger instanceof HTMLElement)
    trigger.focus({ preventScroll: true })
}

function onKeyDown(event: KeyboardEvent): void {
  if (!state)
    return
  const key = event.key
  if (key === 'Escape')
    close()
  else if (key === 'ArrowLeft')
    step(-1)
  else if (key === 'ArrowRight')
    step(1)
  else if (key === '+' || key === '=')
    zoom(0.2)
  else if (key === '-')
    zoom(-0.2)
  else if (key === 'r')
    rotate(90)
  else if (key === 'R')
    rotate(-90)
  else if (key === '0')
    resetView()
  else
    return
  event.preventDefault()
  event.stopPropagation()
}

function build(): HTMLElement {
  const shell = document.createElement('div')
  shell.className = 'bvp-viewer'
  shell.id = VIEWER_ID
  shell.setAttribute('role', 'dialog')
  shell.setAttribute('aria-modal', 'false')
  shell.setAttribute('aria-label', '图片预览')

  const stage = document.createElement('div')
  stage.className = 'bvp-viewer__stage'

  const img = document.createElement('img')
  img.className = 'bvp-viewer__img'
  img.alt = ''
  img.draggable = false
  img.referrerPolicy = 'no-referrer'
  stage.appendChild(img)

  const counter = document.createElement('div')
  counter.className = 'bvp-viewer__counter'

  const zoomLabel = document.createElement('div')
  zoomLabel.className = 'bvp-viewer__zoom'

  const caption = document.createElement('div')
  caption.className = 'bvp-viewer__caption'

  const toolbar = document.createElement('div')
  toolbar.className = 'bvp-viewer__toolbar'

  const makeBtn = (label: string, title: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'bvp-viewer__btn'
    b.textContent = label
    b.title = title
    b.setAttribute('aria-label', title)
    b.addEventListener('click', (event) => {
      event.stopPropagation()
      onClick()
    })
    return b
  }

  toolbar.append(
    makeBtn('−', '缩小（-）', () => zoom(-0.2)),
    makeBtn('+', '放大（+）', () => zoom(0.2)),
    makeBtn('↻', '顺时针旋转（R）', () => rotate(90)),
    makeBtn('↺', '逆时针旋转（Shift+R）', () => rotate(-90)),
    makeBtn('⟲', '复位（双击 / 0）', resetView),
  )

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'bvp-viewer__close'
  closeBtn.title = '关闭（Esc）'
  closeBtn.setAttribute('aria-label', '关闭（Esc）')
  closeBtn.textContent = '×'
  closeBtn.addEventListener('click', close)

  const prev = document.createElement('button')
  prev.type = 'button'
  prev.className = 'bvp-viewer__nav bvp-viewer__nav--prev'
  prev.title = '上一张（←）'
  prev.setAttribute('aria-label', '上一张（←）')
  prev.textContent = '‹'
  prev.addEventListener('click', (event) => {
    event.stopPropagation()
    step(-1)
  })

  const next = document.createElement('button')
  next.type = 'button'
  next.className = 'bvp-viewer__nav bvp-viewer__nav--next'
  next.title = '下一张（→）'
  next.setAttribute('aria-label', '下一张（→）')
  next.textContent = '›'
  next.addEventListener('click', (event) => {
    event.stopPropagation()
    step(1)
  })

  shell.append(stage, counter, zoomLabel, caption, toolbar, closeBtn, prev, next)

  shell.addEventListener('click', (event) => {
    if (event.target === shell || event.target === stage)
      close()
  })
  shell.addEventListener('wheel', (event) => {
    event.preventDefault()
    zoom(event.deltaY > 0
      ? -0.15
      : 0.15)
  }, { passive: false })

  // 拖拽平移（放大后才有意义，但允许一直拖）
  let dragging = false
  let startX = 0
  let startY = 0
  let baseTx = 0
  let baseTy = 0
  img.addEventListener('pointerdown', (event) => {
    if (!state)
      return
    dragging = true
    startX = event.clientX
    startY = event.clientY
    baseTx = state.tx
    baseTy = state.ty
    img.setPointerCapture(event.pointerId)
    img.classList.add('is-dragging')
    event.preventDefault()
  })
  img.addEventListener('pointermove', (event) => {
    if (!dragging || !state)
      return
    state.tx = baseTx + (event.clientX - startX)
    state.ty = baseTy + (event.clientY - startY)
    render()
  })
  const endDrag = (event: PointerEvent): void => {
    if (!dragging)
      return
    dragging = false
    img.classList.remove('is-dragging')
    try {
      img.releasePointerCapture(event.pointerId)
    }
    catch {}
  }
  img.addEventListener('pointerup', endDrag)
  img.addEventListener('pointercancel', endDrag)

  img.addEventListener('click', event => event.stopPropagation())
  stage.addEventListener('dblclick', (event) => {
    event.preventDefault()
    resetView()
  })

  return shell
}

/**
 * 打开预览层。
 *
 * 兼容第 82 轮的调用形态：`openImageViewer(urls, index)`。
 */
export function openImageViewer(
  urlsOrOptions: string[] | ImageViewerOptions,
  index = 0,
): void {
  const options: ImageViewerOptions = Array.isArray(urlsOrOptions)
    ? { urls: urlsOrOptions, index }
    : urlsOrOptions
  const urls = (options.urls || []).filter(Boolean)
  if (!urls.length)
    return
  close()
  root = build()
  state = {
    urls,
    index: Math.min(Math.max(0, options.index ?? 0), urls.length - 1),
    scale: 1,
    rotation: 0,
    tx: 0,
    ty: 0,
    caption: options.caption ?? '',
    trigger: document.activeElement,
  }
  document.body.appendChild(root)
  render()
  // ⚠️ 挂 window 的**捕获**阶段：videoPage 的快捷键层也挂在 window 捕获阶段且先注册，
  // 它会对 ←/→/R 等键 preventDefault + stopPropagation，挂 document 上的监听器根本收不到。
  // 同目标同阶段的监听器按注册顺序执行，后注册的我们仍能拿到事件并自行处理。
  window.addEventListener('keydown', onKeyDown, true)
  ;(root.querySelector('.bvp-viewer__close') as HTMLElement | null)?.focus({ preventScroll: true })
}

/** 卸载（页面切走时清理） */
export function closeImageViewer(): void {
  close()
}
