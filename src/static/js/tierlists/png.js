import { cards, caption, data, notify, ratios, safeUrl, storage } from './ui.js'

export const widths = { 1280: '1280 px', 1920: '1920 px', 2560: '2560 px', 3840: '3840 px' }
export function pngWidth() {
  const choice = Number(storage.read('pngWidth'))
  return Object.hasOwn(widths, choice) ? choice : 1920
}

function loadImage(card) {
  return new Promise((resolve, reject) => {
    const src = safeUrl(card?.image)
    if (!src) {
      reject(Error('Нет изображения'))
      return
    }
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    img.crossOrigin = 'anonymous'
    let timer
    let retry = card?.source === 'tmdb' && (card.ticket || !data.guest)
    function start(url) {
      timer = setTimeout(() => img.onerror(), 12000)
      img.src = url
    }
    img.onload = () => {
      clearTimeout(timer)
      resolve(img)
    }
    img.onerror = () => {
      clearTimeout(timer)
      if (retry) {
        retry = false
        const params = card.ticket ? { ticket: card.ticket } : { key: card.key }
        start(data.base + 'poster/?' + new URLSearchParams(params))
        return
      }
      reject(Error('Нет доступа'))
    }
    start(src + (card.source === 'upload' ? '?full=1' : ''))
  })
}
function paint(ctx, img, x, y, w, h, fit) {
  const factor = (fit === 'cover' ? Math.max : Math.min)(w / img.width, h / img.height)
  const sw = img.width * factor,
    sh = img.height * factor
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.drawImage(img, x + (w - sw) / 2, y + (h - sh) / 2, sw, sh)
  ctx.restore()
}
function label(ctx, row, left, y, h) {
  ctx.fillStyle = row.color
  ctx.fillRect(0, y, left, h)
  const channels = row.color
    .slice(1)
    .match(/../g)
    .map((s) => parseInt(s, 16))
  ctx.fillStyle =
    channels[0] * 0.299 + channels[1] * 0.587 + channels[2] * 0.114 > 144 ? '#171a1f' : 'white'
  ctx.font = 'bold 34px sans-serif'
  const lines = []
  let line = ''
  for (const ch of Array.from(row.name)) {
    if (ctx.measureText(line + ch).width > left - 20) {
      lines.push(line)
      line = ''
    }
    line += ch
  }
  lines.push(line)
  const gap = Math.min(41, (h - 12) / lines.length)
  ctx.font = 'bold ' + Math.min(34, gap * 0.87) + 'px sans-serif'
  lines.forEach((s, i) =>
    ctx.fillText(s, left / 2, y + h / 2 + (i - (lines.length - 1) / 2) * gap, left - 10),
  )
}
export async function download(board) {
  const { rows, ratio, fit } = structuredClone(board.layout)
  const width = 1920,
    left = 180,
    gap = 10,
    cols = { portrait: 12, square: 10, wide: 7 }[ratio]
  const w = (width - left - gap * (cols + 1)) / cols,
    h = Math.round(w / ratios[ratio])
  const heights = rows.map((r) => Math.max(1, Math.ceil(r.ids.length / cols)) * (h + gap) + gap)
  const titleHeight = storage.read('pngTitle') ? 102 : 0
  const theme = storage.read('pngTheme') || 'dark'
  const height = heights.reduce((s, n) => s + n + 2, -2) + titleHeight
  const scale = Math.min(pngWidth() / width, 15500 / height, Math.sqrt(23500000 / (height * width)))
  if (scale < 0.15) throw Error('Доска слишком длинная для одного PNG. Разделите её на несколько досок.')
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Недостаточно памяти для экспорта PNG')
  await document.fonts.ready
  ctx.scale(scale, scale)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (theme !== 'transparent') {
    ctx.fillStyle = theme === 'light' ? '#cdd4df' : '#353b42'
    ctx.fillRect(0, 0, width, height)
  }
  if (titleHeight) {
    ctx.font = 'bold 46px sans-serif'
    ctx.fillStyle = theme === 'dark' ? '#fff' : '#20252c'
    if (theme === 'transparent') {
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 6
      ctx.strokeText(board.name, width / 2, titleHeight / 2, width - 60)
    }
    ctx.fillText(board.name, width / 2, titleHeight / 2, width - 60)
  }
  const queue = [],
    failed = []
  let y = titleHeight
  rows.forEach((row, i) => {
    if (theme !== 'transparent') {
      ctx.fillStyle = theme === 'light' ? '#f8fafc' : '#1a1d20'
      ctx.fillRect(0, y, width, heights[i])
    }
    label(ctx, row, left, y, heights[i])
    row.ids.forEach((k, j) =>
      queue.push({
        card: cards.get(k),
        x: left + gap + (j % cols) * (w + gap),
        y: y + gap + Math.floor(j / cols) * (h + gap),
      }),
    )
    y += heights[i] + 2
  })
  notify('Готовим PNG…', 20000)
  async function worker() {
    while (queue.length) {
      const job = queue.shift()
      try {
        paint(ctx, await loadImage(job.card), job.x, job.y, w, h, fit)
      } catch {
        failed.push(caption(job.card))
        ctx.fillStyle = '#39404b'
        ctx.fillRect(job.x, job.y, w, h)
        ctx.fillStyle = '#fff'
        ctx.font = '16px sans-serif'
        ctx.fillText(caption(job.card), job.x + w / 2, job.y + h / 2, w - 10)
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker))
  if (
    failed.length &&
    !confirm(
      `Не удалось загрузить обложки (${failed.length}), в том числе «${failed[0]}». Сохранить с названиями вместо них?`,
    )
  ) {
    notify('Экспорт отменён')
    return
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw Error('Недостаточно памяти для экспорта PNG')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = board.name + '.png'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  notify(`PNG · ${canvas.width} × ${canvas.height}`)
}
