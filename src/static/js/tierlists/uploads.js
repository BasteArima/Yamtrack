import {
  $,
  all,
  btn,
  cards,
  close,
  dialog,
  esc,
  image,
  main,
  notify,
  ok,
  options,
  pop,
  request,
  types,
  data,
} from './ui.js'

const files = $('#tier-files')
function guess(file) {
  const name = file.name
    .replace(/\.[^.]*$/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
  return /^(image|screenshot|clipboard|pasted image|скриншот|img\b|\d+$|[a-f\d]{16,})/i.test(name)
    ? ''
    : name.slice(0, 160)
}
let busy = false
async function send(list, zone, before, place) {
  if (!list.length || busy) return
  if (list.length > 100) throw Error('До 100 изображений за один раз.')
  busy = true
  const added = [],
    failed = []
  let reason = ''
  try {
    for (const entry of list) {
      const file = entry.image || entry
      notify(`Загрузка ${added.length + failed.length + 1} из ${list.length}…`, 30000)
      const body = new FormData()
      body.set('image', file)
      body.set('title', guess(file))
      if (data.types.includes(data.board.type)) body.set('type', data.board.type)
      if (entry.meta) {
        for (const field of ['title', 'description', 'type', 'link']) body.set(field, entry.meta[field])
        body.set('imported', '1')
      }
      try {
        const c = await request('assets/', body)
        const present =
          entry.meta &&
          (data.board.layout.added.includes(c.key) ||
            data.board.layout.rows.some((r) => r.ids.includes(c.key)))
        cards.set(c.key, c)
        if (!present && !added.includes(c.key)) added.push(c.key)
      } catch (e) {
        failed.push(entry)
        reason = e.message
      }
    }
    if (added.length) place(added, zone, before)
    if (failed.length) {
      notify('Загрузка завершена с ошибками')
      pop(
        'Не все файлы загружены',
        `<p>${esc(reason)}</p><p>${failed.map((f) => esc((f.image || f).name)).join(', ')}</p>${ok('Повторить для этих файлов')}`,
        async () => {
          close()
          await send(failed, zone, before, place)
        },
      )
    } else notify(`Загружено · ${added.length}`)
  } finally {
    busy = false
  }
}
export function uploadForm(place) {
  pop(
    'Свои обложки',
    `<button type="button" class="filedrop" data-action="pick">Перетащите изображения или выберите файлы</button><p>PNG, JPEG или WebP до 10 МБ. Можно вставить из буфера обмена. ${data.guest ? 'Изображения останутся в этом браузере.' : 'Созданные карточки останутся в «Моих загрузках».'}</p>${data.guest ? '' : btn('archive', 'Импорт ZIP из Yamtrack', 'upload')}`,
    (a) => (a === 'archive' ? $('#tier-archive').click() : files.click()),
  )
  const drop = $('.filedrop')
  drop.ondragover = (e) => {
    e.preventDefault()
    e.stopPropagation()
  }
  drop.ondrop = (e) => {
    e.preventDefault()
    e.stopPropagation()
    close()
    send([...e.dataTransfer.files], -1, null, place).catch((e) => notify(e.message))
  }
}
export async function editUpload(c, draw) {
  const path = 'assets/' + c.key.slice(1) + '/'
  const { titles } = await request(path + 'boards/')
  if (!dialog.open) return
  pop(
    'Своя карточка',
    `<div class="yrow"><div class="ycover">${image(c)}</div><label>Заменить изображение<input type="file" name="image" accept="image/png,image/jpeg,image/webp"></label></div>
<input type="text" name="title" maxlength="160" placeholder="Название (необязательно)" value="${esc(c.title)}">
<textarea name="description" rows="3" maxlength="1200" placeholder="Описание">${esc(c.description)}</textarea>
<input name="link" type="url" maxlength="1000" placeholder="https://…" value="${esc(c.link)}">
<select name="type" aria-label="Категория">${options({ '': 'Без категории', ...Object.fromEntries(data.types.map((k) => [k, types[k]])) }, c.type)}</select>
<p>${titles.length ? 'Правки затронут ' + titles.map((t) => '«' + esc(t) + '»').join(', ') + '. Перед удалением уберите карточку из этих досок. ' : ''}Опубликованные копии сохранятся.</p>
${ok('Сохранить', titles.length ? '' : btn('remove', 'Удалить из загрузок', 'trashcan', 'yremove'))}`,
    async (a, n, b, f) => {
      if (a === 'remove') {
        if (!confirm('Удалить карточку из коллекции?')) return
        await request(path + 'remove/', {})
        cards.delete(c.key)
      } else {
        const form = new FormData(f)
        if (!form.get('image').size) form.delete('image')
        const updated = await request(path, form)
        cards.set(c.key, updated)
      }
      close()
      draw()
    },
  )
}
export function initUploads(place) {
  if (!data.guest)
    $('#tier-archive').onchange = async (e) => {
      const file = e.target.files[0]
      e.target.value = ''
      if (!file) return
      close()
      try {
        const entries = await (await import('./archive.js')).unpack(file)
        if (
          confirm(
            `Добавить карточки из архива (${entries.length}) в «Мои загрузки» и «Без тира»? Расставленные карточки останутся на месте.`,
          )
        )
          await send(entries, -1, null, place)
      } catch (error) {
        notify(error.message)
      }
    }
  files.onchange = () => {
    const list = [...files.files]
    files.value = ''
    close()
    send(list, -1, null, place).catch((e) => notify(e.message))
  }
  document.addEventListener('paste', (event) => {
    if ((dialog.open && !$('.filedrop')) || event.target.closest('input,textarea,[contenteditable]'))
      return
    const list = [...event.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (list.length) {
      event.preventDefault()
      close()
      send(list, -1, null, place).catch((e) => notify(e.message))
    }
  })
  let dragged, marker
  const clean = () =>
    all('.over,.before,.after', main).forEach((n) => n.classList.remove('over', 'before', 'after'))
  main.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-key]')
    if (!el) return
    dragged = el.dataset.key
    el.classList.add('dragging')
    e.dataTransfer.setData('text/plain', dragged)
    e.dataTransfer.effectAllowed = 'move'
  })
  document.addEventListener('dragover', (e) => {
    if (!dragged && !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    clean()
    marker = null
    const zone = e.target.closest('[data-zone]')
    if (!zone) return
    zone.classList.add('over')
    const tiles = all('.yposter', zone).filter((x) => x.dataset.key !== dragged)
    const next = tiles.find((x) => {
      const r = x.getBoundingClientRect()
      return e.clientY < r.top - 3 || (e.clientY <= r.bottom + 3 && e.clientX < r.left + r.width / 2)
    })
    marker = next?.dataset.key
    if (zone.dataset.zone !== '-1') {
      if (next) next.classList.add('before')
      else tiles.at(-1)?.classList.add('after')
    }
  })
  document.addEventListener('drop', (e) => {
    if (!dragged && !e.dataTransfer.files.length) return
    e.preventDefault()
    clean()
    if (dialog.open) return
    const target = e.target.closest('[data-zone]'),
      zone = Number(target?.dataset.zone ?? -1)
    if (dragged && target) place([dragged], zone, marker)
    else if (!dragged)
      send([...e.dataTransfer.files], zone, marker, place).catch((e) => notify(e.message))
    dragged = null
  })
  document.addEventListener('dragend', () => {
    dragged = null
    clean()
    $('.dragging', main)?.classList.remove('dragging')
  })
}
