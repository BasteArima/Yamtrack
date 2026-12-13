import { cards, data, palette, notify } from './ui.js'

let db
let next = 1

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('yamtrack-guest-tiers', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('local')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
}

function transaction(mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('local', mode)
    const store = tx.objectStore('local')
    const get = store.get('draft')
    let value
    get.onsuccess = () => {
      try {
        value = fn(get.result, store)
      } catch (e) {
        tx.abort()
        reject(e)
      }
    }
    tx.oncomplete = () => resolve(value)
    tx.onabort = () => reject(tx.error || Error('Не удалось сохранить черновик в браузере'))
  })
}
function restore(card) {
  const local = { ...card, image: URL.createObjectURL(card.blob) }
  cards.set(card.key, local)
  next = Math.max(next, Number(card.key.slice(1)) + 1)
  return local
}
export async function initialize() {
  data.user = 'guest'
  data.board = {
    id: 0,
    name: 'Мой тир-лист',
    type: 'custom',
    revision: 0,
    layout: {
      rows: [...'SABCD'].map((name, i) => ({ name, color: palette[i], ids: [] })),
      added: [],
      excluded: [],
      ratings: false,
      live: false,
      query: '',
      statuses: [],
      ratio: 'portrait',
      fit: 'cover',
    },
  }
  try {
    db = await open()
    const saved = await transaction('readonly', (entry) => entry)
    if (saved) {
      Object.assign(data.board, saved.board)
      saved.files.forEach(restore)
    }
  } catch {
    db = null
    notify('Хранилище браузера недоступно. Скачайте PNG до закрытия страницы.', 15000)
  }
}
async function add(body) {
  const file = body.get('image')
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw Error('Выберите PNG, JPEG или WebP до 10 МБ.')
  if (cards.size >= 500) throw Error('До 500 картинок на гостевой доске.')
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  try {
    if (bitmap.width * bitmap.height > 24000000) throw Error('Изображение больше 24 мегапикселей.')
    const factor = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * factor))
    canvas.height = Math.max(1, Math.round(bitmap.height * factor))
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9))
  if (!blob) throw Error('Не удалось прочитать изображение.')
  return restore({ key: 'a' + next++, title: body.get('title'), type: '', source: 'local', blob })
}

// The editor routes every guest command here, without a network fallback.
export async function localRequest(path, body) {
  if (path === 'assets/') return add(body)
  if (path === '0/library/') return { revision: data.board.revision, cards: [...cards.values()] }
  if (!db) throw Error('Хранилище браузера недоступно. Скачайте PNG.')
  return transaction('readwrite', (old, store) => {
    if ((old?.board.revision ?? 0) !== body.revision) {
      const error = Error('Доска изменилась в другой вкладке.')
      error.status = 409
      throw error
    }
    if (path === '0/delete/') {
      store.delete('draft')
      return {}
    }
    if (path !== '0/save/') throw Error('Доступно после входа в Yamtrack.')
    const revision = body.revision + 1
    const keys = [...body.layout.added, ...body.layout.rows.flatMap((row) => row.ids)]
    const files = keys.map((key) => {
      const { blob, title, source, type } = cards.get(key)
      return { key, blob, title, source, type }
    })
    store.put({ board: { ...body, revision }, files }, 'draft')
    return { revision }
  })
}
