export const $ = (s, root = document) => root.querySelector(s)
export const all = (s, root = document) => Array.from(root.querySelectorAll(s))
export const data = JSON.parse($('#tier-data').textContent)
export const main = $('#tiers .ymain'),
  dialog = $('#tiers dialog'),
  search = $('#global-search')
export const cards = new Map(
  (data.cards || Object.values(data.shared?.cards || {})).map((c) => [c.key, c]),
)
export const types = {
  game: 'Игры',
  movie: 'Фильмы',
  tv: 'Сериалы',
  season: 'Сезоны',
  anime: 'Аниме',
  manga: 'Манга',
  book: 'Книги',
  comic: 'Комиксы',
  boardgame: 'Настольные игры',
  mixed: 'Смешанный',
  custom: 'Произвольный',
}
export const statuses = {
  Completed: 'Завершено',
  'In progress': 'В процессе',
  Paused: 'На паузе',
  Dropped: 'Брошено',
  Planning: 'В планах',
}
export const palette = [
  '#fa8789',
  '#ffb573',
  '#f9d776',
  '#86d8ac',
  '#86b7f4',
  '#c0a3ff',
  '#e894c5',
  '#aebccd',
]
export const ratios = { portrait: 2 / 3, square: 1, wide: 16 / 9 }
export const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const icons = Object.fromEntries(
  all('[data-icon]', $('#tier-icons').content).map((el) => [el.dataset.icon, el.innerHTML]),
)
export const icon = (n) => (n ? icons[n] || icons.grid : '')
export function btn(a, label, ico = '', style = 'yb') {
  return `<button type="button" class="${style}" data-action="${esc(a)}">${icon(ico)}${esc(label)}</button>`
}
export function tool(a, ico, label, disabled = false) {
  return `<button type="button" class="yghost" data-action="${esc(a)}" title="${esc(label)}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>${icon(ico)}</button>`
}
export function options(map, value) {
  return Object.entries(map)
    .map(
      ([v, name]) =>
        `<option value="${esc(v)}" ${String(value) === v ? 'selected' : ''}>${esc(name)}</option>`,
    )
    .join('')
}
export function safeUrl(url) {
  if (!url) return ''
  try {
    const u = new URL(url, location.href)
    return ['http:', 'https:'].includes(u.protocol) ||
      (data.guest && u.protocol === 'blob:' && u.origin === location.origin)
      ? u.href
      : ''
  } catch {
    return ''
  }
}
export const caption = (c) => c?.title || 'Без названия'
const scoreFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
export const scoreText = (score) => scoreFormat.format(Number(score))
export function image(c, lazy = true) {
  const src = safeUrl(c?.image)
  return src
    ? `<img draggable="false" alt="" referrerpolicy="no-referrer" ${lazy ? 'loading="lazy"' : ''} src="${esc(src)}">`
    : icon('image')
}
export function detail(c) {
  const name = esc(caption(c)),
    href = safeUrl(c.link)
  const rating = c.score != null ? `★ ${scoreText(c.score)} / 10` : ''
  return `<div class="yrow"><div class="ycover">${image(c, false)}</div><div><b>${href ? `<a class="detailLink" target="_blank" rel="noopener noreferrer" href="${esc(href)}">${name} ${icon('external-link')}</a>` : name}</b>
<p>${esc([c.year, types[c.type], statuses[c.status], rating].filter(Boolean).join(' · '))}</p>
${c.description ? `<p>${esc(c.description)}</p>` : ''}</div></div>`
}
let timer
export function notify(msg, delay = 4100) {
  const box = $('#tier-notice')
  box.hidden = false
  box.textContent = msg
  clearTimeout(timer)
  timer = setTimeout(() => (box.hidden = true), delay)
}
export async function request(path, body, signal) {
  if (data.guest) return (await import('./guest.js')).localRequest(path, body)
  return serverRequest(path, body, signal)
}
export async function serverRequest(path, body, signal, guestKey) {
  const init = { signal, headers: { Accept: 'application/json' }, cache: 'no-store' }
  if (guestKey) init.headers['X-Guest-Key'] = guestKey
  if (body !== undefined) {
    init.method = 'POST'
    init.headers['X-CSRFToken'] = $('#tiers input[name=csrfmiddlewaretoken]').value
    if (body instanceof FormData) init.body = body
    else {
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
  }
  const res = await fetch(data.base + path, init)
  if (res.redirected) throw Error('Сессия истекла. Войдите в Yamtrack в другой вкладке.')
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = new Error(json.error || `Не удалось выполнить действие (HTTP ${res.status}).`)
    e.status = res.status
    e.retryAfter = Number(res.headers.get('Retry-After'))
    throw e
  }
  return json
}
export function onAction(el, fn) {
  el.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-action]')
    if (!button || !el.contains(button) || button.disabled) return
    const [a, n] = button.dataset.action.split(':')
    try {
      await fn(a, n, button, e)
    } catch (err) {
      notify(err.message)
    }
  })
}
export function close() {
  dialog.close()
}
export function pop(title, html, fn, wide = false) {
  dialog.classList.toggle('wideDialog', wide)
  dialog.innerHTML = `<div class="yflex"><h3 id="dialog-heading">${esc(title)}</h3>${tool('close', 'x', 'Закрыть')}</div><form>${html}<div role="alert"></div></form>`
  const form = $('form', dialog)
  let busy = false
  async function handle(a, n, button) {
    if (busy) return
    if (a === 'close') {
      close()
      return
    }
    try {
      busy = true
      await fn(a, n, button, form)
    } catch (e) {
      if (form.isConnected) $('[role=alert]', form).textContent = e.message
      else notify(e.message)
    } finally {
      busy = false
    }
  }
  dialog.onclick = (e) => {
    if (e.target === dialog && e.target.getBoundingClientRect().width > 0) {
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
    }
    const b = e.target.closest('button[data-action]')
    if (b) {
      const [action, value] = b.dataset.action.split(':')
      handle(action, value, b)
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    handle('ok')
  }
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  $('input[autofocus]', form)?.select()
}
export const ok = (label = 'Готово', extra = '') =>
  `<div class="yfoot">${extra}<button type="submit" class="yb yac">${esc(label)}</button></div>`
export function checks(values) {
  return Object.entries(statuses)
    .map(
      ([k, v]) =>
        `<label><input type="checkbox" name="statuses" value="${k}" ${values.includes(k) ? 'checked' : ''}>${v}</label>`,
    )
    .join('')
}
export const selected = (form, name) => new FormData(form).getAll(name)
export function galleryUrl() {
  const url = new URL(data.base, location.href)
  const params = new URLSearchParams(location.search)
  for (const key of ['q', 'type', 'order']) {
    if (data.board && params.has(key)) url.searchParams.set(key, params.get(key))
  }
  return url.href
}
export const back = `<a href="${esc(galleryUrl())}">${icon('chevron-left')} Тир-листы</a>`
export const storage = {
  read(k) {
    try {
      return JSON.parse(localStorage.getItem('yam:tiers:' + data.user + ':' + k))
    } catch {
      return null
    }
  },
  write(k, v) {
    try {
      const key = 'yam:tiers:' + data.user + ':' + k
      if (v === null) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(v))
      return true
    } catch {
      return false
    }
  },
}
