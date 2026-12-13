import { $, cards, data, dialog, notify, request, storage } from './ui.js'

export const board = data.board || data.shared
const pendingKey = 'pending:' + board.id
let changes = 0,
  synced = 0,
  pending,
  timer,
  blocked = false,
  message = data.guest ? 'Только в этом браузере' : 'Сохранено'
let past = [],
  future = []
let render
const snapshot = () => structuredClone({ name: board.name, layout: board.layout })
function status(text) {
  message = text
  const el = $('#tier-save')
  if (el) {
    el.textContent = message
    el.classList.toggle('warn', blocked || synced !== changes)
  }
}
export function syncStatus() {
  status(message)
  $('[data-action="undo"]').disabled = !past.length
  $('[data-action="redo"]').disabled = !future.length
}
function preserve() {
  if (data.guest) return false
  return storage.write(pendingKey, { revision: board.revision, ...snapshot() })
}
function schedule() {
  changes++
  preserve()
  clearTimeout(timer)
  timer = setTimeout(() => flush().catch(() => {}), 400)
  render()
  status(blocked ? 'Конфликт версий · Разрешить' : 'Сохранение…')
}
export function change(fn) {
  past.push(snapshot())
  if (past.length > 40) past.shift()
  future = []
  fn(board.layout)
  schedule()
}
export function undo(redo = false) {
  const from = redo ? future : past,
    to = redo ? past : future
  if (!from.length) return
  to.push(snapshot())
  Object.assign(board, from.pop())
  schedule()
}
export async function flush() {
  clearTimeout(timer)
  if (blocked) throw Error('Выберите версию доски, нажав на предупреждение.')
  if (pending) {
    await pending
    return flush()
  }
  if (synced === changes) return
  const seq = changes
  pending = request(board.id + '/save/', { revision: board.revision, ...snapshot() })
    .then((response) => {
      board.revision = response.revision
      synced = seq
      if (changes === seq) {
        const local = storage.read(pendingKey)
        if (!local || local.revision === board.revision - 1) storage.write(pendingKey, null)
        status(data.guest ? 'Сохранено в браузере' : 'Сохранено')
      } else preserve()
    })
    .catch((e) => {
      if (e.status === 409) blocked = true
      const saved = preserve()
      status(
        blocked
          ? 'Конфликт версий · Разрешить'
          : saved
            ? 'Локальный черновик · Повторить'
            : 'Ошибка сохранения · Повторить',
      )
      throw e
    })
    .finally(() => (pending = null))
  await pending
  if (changes !== synced) return flush()
}
export async function refresh() {
  if (data.guest || blocked || pending || changes !== synced) return
  const before = board.revision
  const fresh = await request(board.id + '/library/')
  if (before !== board.revision || pending || changes !== synced) return
  if (fresh.revision !== before) {
    location.reload()
    return
  }
  const incoming = new Set(fresh.cards.map((c) => c.key))
  for (const [k, c] of cards)
    if (!incoming.has(k)) {
      if (k.startsWith('a')) cards.delete(k)
      else {
        delete c.status
        delete c.score
      }
    }
  fresh.cards.forEach((c) => cards.set(c.key, c))
  if (!dialog.open) render()
}
export function conflict() {
  return blocked
}
export async function recoverCopy() {
  const result = await request(board.id + '/fork/', snapshot())
  discard(result.url)
}
export function discard(url) {
  storage.write(pendingKey, null)
  synced = changes
  if (url) location.replace(url)
  else location.reload()
}
export function begin(draw) {
  render = draw
  const draft = !data.guest && storage.read(pendingKey)
  if (draft?.layout) {
    // PostgreSQL JSONB does not preserve the insertion order of object keys.
    const normalize = (v) =>
      JSON.stringify(v, (_, obj) =>
        obj && typeof obj === 'object' && !Array.isArray(obj)
          ? Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)))
          : obj,
      )
    const same = normalize(draft.layout) === normalize(board.layout) && draft.name === board.name
    if (same) storage.write(pendingKey, null)
    else {
      blocked = draft.revision !== board.revision
      Object.assign(board, { layout: draft.layout, name: draft.name })
      schedule()
    }
  }
  draw()
  window.addEventListener('online', () => flush().catch(() => {}))
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush().catch(() => {})
    else refresh().catch(() => notify('Не удалось обновить библиотеку'))
  })
  window.addEventListener('beforeunload', (event) => {
    if (changes !== synced) {
      event.preventDefault()
      event.returnValue = true
    }
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) refresh().catch(() => {})
  })
}
