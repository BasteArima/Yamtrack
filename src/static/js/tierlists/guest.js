import { cards, data, palette, notify, pop, ok, btn, esc, serverRequest } from './ui.js'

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
  const local = card.blob ? { ...card, image: URL.createObjectURL(card.blob) } : card
  cards.set(card.key, local)
  next = Math.max(next, Number(card.key.slice(1)) + 1)
  return local
}
export function ordinarySearch(message) {
  data.fastKey = ''
  document.querySelector('.fast-search')?.remove()
  history.replaceState(null, '', location.pathname + location.search)
  notify(message + ' Включён обычный поиск.', 8000)
}

async function checkLink() {
  const hash = location.hash
  const key = new URLSearchParams(hash.slice(1)).get('fast')
  data.fastKey = ''
  if (key === null) return
  try {
    const valid =
      /^[a-f0-9]{32}$/.test(key) &&
      (await serverRequest('guest/access/', undefined, undefined, key)).fast
    if (location.hash !== hash) return
    if (valid) data.fastKey = key
    else ordinarySearch('Ссылка для друзей недействительна.')
  } catch {
    if (location.hash === hash) notify('Не удалось проверить ссылку. Доступен обычный поиск.')
  }
}

export async function initialize() {
  data.user = 'guest'
  await checkLink()
  window.addEventListener('hashchange', async () => {
    await checkLink()
    window.dispatchEvent(new Event('guestaccess'))
  })
  data.board = {
    id: 0,
    name: 'Мой тир-лист',
    type: 'mixed',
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
      data.board.type = 'mixed'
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

export function catalogueCard(card) {
  if (card.key && cards.has(card.key)) return card
  if (cards.size >= 500) throw Error('До 500 карточек на гостевой доске.')
  return restore({ ...card, key: 'i' + next++ })
}

// Draft edits and uploads stay in this browser.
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
      if (cards.get(key).ticket) return cards.get(key)
      const { blob, title, source, type } = cards.get(key)
      return { key, blob, title, source, type }
    })
    store.put({ board: { ...body, revision }, files }, 'draft')
    return { revision }
  })
}

async function sendImage(c, progress) {
  const body = new FormData()
  body.set('image', c.blob, 'card.webp')
  body.set('title', c.title || '')
  body.set('imported', '1')
  try {
    return await serverRequest('assets/', body)
  } catch (e) {
    if (e.status !== 429 || !e.retryAfter) throw e
    progress.textContent = 'Пауза перед продолжением загрузки, секунд: ' + e.retryAfter
    await new Promise((resolve) => setTimeout(resolve, 1000 * (e.retryAfter + 1)))
    return serverRequest('assets/', body)
  }
}

export function transfer() {
  const { name, layout } = structuredClone(data.board)
  const keys = [...layout.added, ...layout.rows.flatMap((row) => row.ids)]
  const images = keys.filter((k) => cards.get(k).blob).length
  if (!data.account) {
    const login = new URL(data.login, location.href)
    login.searchParams.set('next', data.base + 'guest/?transfer=1')
    location.assign(login.href)
    return
  }
  pop(
    'Сохранить в аккаунт',
    '<p>Создать личную доску «' +
      esc(name) +
      '» в аккаунте <b>' +
      esc(data.account) +
      '</b>?</p>' +
      '<p>Карточек: ' +
      keys.length +
      '. Статусы и оценки останутся без изменений. Гостевой черновик сохранится в этом браузере.</p>' +
      (images
        ? '<p>Своих изображений: ' +
          images +
          '. Они появятся в «Моих загрузках». Уже загруженные файлы останутся там, даже если перенос прервётся.</p>'
        : '') +
      '<p role="status"></p>' +
      ok('Сохранить', btn('close', 'Отмена', '', 'yghost')),
    async (_a, _n, _button, form) => {
      const progress = form.querySelector('[role=status]')
      const submit = form.querySelector('[type=submit]')
      submit.disabled = true
      const refs = {}
      let sent = 0
      try {
        for (const k of keys) {
          const c = cards.get(k)
          if (c.ticket) refs[k] = c.ticket
          else {
            progress.textContent = 'Загрузка изображений · ' + ++sent + ' из ' + images
            refs[k] = (await sendImage(c, progress)).key
            if (!form.closest('dialog')?.open) return
          }
        }
        progress.textContent = 'Создаём доску…'
        const result = await serverRequest('guest/transfer/', { name, layout, refs })
        location.replace(result.url)
      } finally {
        submit.disabled = false
        progress.textContent = ''
      }
    },
  )
}
