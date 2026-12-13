import {
  $,
  back,
  btn,
  cards,
  caption,
  checks,
  close,
  data,
  detail,
  dialog,
  esc,
  galleryUrl,
  icon,
  image,
  main,
  notify,
  ok,
  onAction,
  options,
  palette,
  pop,
  ratios,
  request,
  scoreText,
  selected,
  storage,
  statuses,
  tool,
  types,
} from './ui.js'
import {
  begin,
  board,
  change,
  conflict,
  discard,
  flush,
  recoverCopy,
  refresh,
  syncStatus,
  undo,
} from './draft.js'
import { download, pngWidth, widths } from './png.js'
import { exportUploads, sharing } from './sharing.js'
import { initUploads, uploadForm, editUpload } from './uploads.js'
import { initSearch } from './search.js'

let side = storage.read('side') === true
let size = storage.read('size') || 64
let sort = 'recent',
  tab = !data.guest && board.type === 'custom' ? 'uploads' : 'pool',
  query = '',
  hidden = false
let zones = new Map()
const colorText = (color) => {
  return parseInt(color.slice(1, 3), 16) * 0.299 +
    parseInt(color.slice(3, 5), 16) * 0.587 +
    parseInt(color.slice(5, 7), 16) * 0.114 >
    144
    ? '#171a1f'
    : '#fff'
}
export function poster(key, ratings = false, drag = true) {
  const c = cards.get(key)
  const label = c
    ? caption(c) + (ratings && c.score != null ? ' · ' + scoreText(c.score) + '/10' : '')
    : 'Карточка недоступна'
  return `<button type="button" class="yposter" draggable="${drag}" data-action="card:${key}" data-key="${key}" aria-label="${esc(label)}" title="${esc(label)}">${image(c)}${ratings && c?.score != null ? `<span class="yrate">${scoreText(c.score)}</span>` : ''}</button>`
}
export function boardHTML(layout, readonly = false) {
  return `<div class="yboard ${readonly ? 'readBoard' : ''}">${layout.rows
    .map((r, i) => {
      const tag = readonly ? 'span' : 'button'
      return `<div class="yline"><${tag} class="ylab ${r.name.length > 2 ? 'long' : ''}" style="--clr:${r.color};color:${colorText(r.color)}" data-action="row:${i}">${esc(r.name)}</${tag}><div class="yzone" data-zone="${i}">${r.ids.map((key) => poster(key, layout.ratings, !readonly)).join('') || '<span class="yempty">' + (readonly ? '—' : 'Перетащите обложку') + '</span>'}</div>${readonly ? '' : tool('row:' + i, 'ellipsis', 'Настройки ряда ' + r.name)}</div>`
    })
    .join('')}</div>`
}

function inLibrary(card) {
  return card?.status && (board.type === 'mixed' || board.type === 'custom' || card.type === board.type)
}
function pool() {
  const d = board.layout
  const ids = new Set(d.added)
  if (d.live)
    for (const c of cards.values()) {
      if (
        inLibrary(c) &&
        d.statuses.includes(c.status) &&
        !zones.has(c.key) &&
        c.title.toLowerCase().includes(d.query.toLowerCase())
      )
        ids.add(c.key)
    }
  for (const k of d.excluded) ids.delete(k)
  return Array.from(ids)
}
function trayCards() {
  const list =
    tab === 'pool'
      ? pool()
      : [...cards.keys()].filter(
          (k) => !zones.has(k) && (tab === 'uploads' ? k.startsWith('a') : inLibrary(cards.get(k))),
        )
  const found = list.filter(
    (k) => !query || caption(cards.get(k)).toLowerCase().includes(query.toLowerCase()),
  )
  const c = (k) => cards.get(k) || {}
  if (sort === 'title') found.sort((a, b) => caption(c(a)).localeCompare(caption(c(b)), 'ru'))
  if (sort === 'score') found.sort((a, b) => (c(b).score ?? -1) - (c(a).score ?? -1))
  if (sort === 'time') found.sort((a, b) => (c(b).progress || 0) - (c(a).progress || 0))
  if (sort === 'date')
    found.sort((a, b) => String(c(b).date || '').localeCompare(String(c(a).date || '')))
  return found
}
const sources = data.guest
  ? { pool: 'Без тира' }
  : { pool: 'Без тира', library: 'Моя библиотека', uploads: 'Мои загрузки' }
function drawTray() {
  const visible = trayCards()
  $('#tray-tab').selectedOptions[0].textContent = `${sources[tab]} (${visible.length})`
  $('.ytray .yzone').innerHTML =
    visible.map((k) => poster(k, board.layout.ratings)).join('') ||
    `<div class="yempty">${query ? 'Нет совпадений' : 'Перетащите сюда изображения или найдите тайтл в поиске'}</div>`
}
function draw() {
  const d = board.layout
  const scroll = $('.ytray .yzone')?.scrollTop || 0
  zones = new Map()
  d.rows.forEach((row, i) => row.ids.forEach((id) => zones.set(id, i)))
  main.style.setProperty('--cw', size + 'px')
  main.style.setProperty('--aspect', ratios[d.ratio])
  main.style.setProperty('--fit', d.fit)
  const hasUploads = [...cards.values()].some((c) => c.source === 'upload')
  const shared = data.links.filter((link) => !link.bundle).length
  const tray = `<section class="ytray" aria-label="Библиотека">
<div class="tray-tools">
<label class="tray-find">${icon('search')}<input type="search" class="tray-search" aria-label="Поиск в библиотеке" placeholder="Поиск в библиотеке…" value="${esc(query)}"></label>
<select aria-label="Источник карточек" id="tray-tab">${options(sources, tab)}</select>
<div class="tray-actions">${btn('upload', 'Загрузить', 'upload')}${hasUploads ? btn('export', 'Экспорт', 'download') : ''}${data.guest ? '' : tool('filter', 'funnel', 'Статусы и обновление библиотеки')}${tool('sort', 'arrows-up-down', 'Сортировка')}</div></div>
<div class="yzone" data-zone="-1"></div></section>`
  const guestInfo = `<span>Гостевой режим · ${data.fastKey ? '<span class="fast-search">Быстрый поиск · </span>' : ''}Черновик хранится в этом браузере. В одной доске можно сочетать разные типы медиа.</span>`
  main.innerHTML = `<div class="ycrumb">${data.guest ? guestInfo : back + icon('chevron-right') + types[board.type]}</div>
<div class="yflex"><div class="ytitle"><h2>${esc(board.name)}</h2>${tool('rename', 'edit', 'Изменить название')}</div>
<div class="ygroup tools">${tool('undo', 'circle-spinning-counter-clockwise', 'Отменить (Ctrl+Z)')}${tool('redo', 'circle-spinning-clockwise', 'Повторить (Ctrl+Y)')}
${data.guest ? '' : btn('auto', 'По оценкам', 'wand')}${btn('png', 'PNG', 'download')}${data.guest ? btn('transfer', 'Сохранить в аккаунт', 'save', 'yb yac') : btn('share', 'Поделиться', 'link', 'yb yac')}${tool('settings', 'settings', 'Настройки доски')}</div></div>
<div class="yflex yinfo"><div class="ygroup yminor">${data.guest ? '' : `<button class="yaccess" data-action="access" title="Управление доступом">${icon(shared ? 'link' : 'padlock')}${data.links.some((l) => l.profile) ? 'В профиле' : shared ? 'Доступ по ссылке (' + shared + ')' : 'Только я'}${icon('chevron-down')}</button> ·`}<span>Распределено ${zones.size} из ${zones.size + pool().length}</span></div>
<button class="yminor" id="tier-save" data-action="sync" aria-live="polite"></button></div>
<div class="${side && !hidden ? 'yright' : 'ybelow'}"><div>${boardHTML(d)}
<div class="yflex yadd">${btn('add', 'Добавить тир', 'plus', 'yghost')}<div class="ygroup">${data.guest ? '' : btn('ratings', d.ratings ? 'Скрыть оценки' : 'Показать оценки', 'star', 'yghost')}
${btn('collapse', hidden ? 'Показать библиотеку' : 'Скрыть библиотеку', hidden ? 'eye' : 'eye-closed', 'yghost')}</div></div></div>${hidden ? '' : tray}</div>`
  if (!hidden) {
    $('#tray-tab').onchange = (e) => {
      tab = e.target.value
      query = ''
      draw()
    }
    $('.tray-search').oninput = (e) => {
      query = e.target.value
      drawTray()
    }
    drawTray()
    $('.ytray .yzone').scrollTop = scroll
  }
  syncStatus()
}
function place(keys, target = -1, before) {
  if (keys.length === 1 && keys[0] === before) return
  const set = new Set(keys)
  if (target === -1) {
    tab = 'pool'
    query = ''
    hidden = false
  }
  change((d) => {
    for (const row of d.rows) row.ids = row.ids.filter((k) => !set.has(k))
    d.added = d.added.filter((k) => !set.has(k))
    d.excluded = d.excluded.filter((k) => !set.has(k))
    if (target === -2) {
      d.excluded.push(...keys.filter((k) => inLibrary(cards.get(k)) && d.live))
      return
    }
    const list = target < 0 ? d.added : d.rows[target].ids
    let index = list.indexOf(before)
    if (index < 0) index = target < 0 ? 0 : list.length
    list.splice(index, 0, ...keys)
  })
}
function choose(key) {
  const d = board.layout,
    c = cards.get(key),
    z = zones.get(key)
  if (!c) {
    if (confirm('Карточка недоступна. Убрать с доски?')) place([key], -2)
    return
  }
  const list = d.rows[z]?.ids,
    at = list?.indexOf(key)
  const used = z != null || pool().includes(key)
  const controls = d.rows
    .map(
      (row, k) =>
        `<button type="button" class="yswatch ${z === k ? 'chosen' : ''}" style="--clr:${row.color};color:${colorText(row.color)}" data-action="to:${k}">${esc(row.name)}</button>`,
    )
    .join('')
  pop(
    'Выбрать тир',
    detail(c) +
      (!data.guest && key.startsWith('i') && !c.status
        ? btn('track', 'Добавить в библиотеку', 'plus')
        : '') +
      `<div class="ygroup">${controls}</div>
${list ? `<div class="yfoot">${tool('left', 'chevron-left', 'Левее', at === 0)}${tool('right', 'chevron-right', 'Правее', at === list.length - 1)}</div>` : ''}
<div class="yfoot">${used ? btn('remove', 'Убрать с доски', '', 'yremove') : ''}${z != null || !used ? btn('pool', 'Без тира') : ''}
${!data.guest && c.source === 'upload' ? `<a class="yb" href="${esc(c.image)}?full=1" download="card-${key}.webp">${icon('download')}Скачать WebP</a>` + btn('edit', 'Изменить', 'edit') : ''}</div>`,
    async (a, n) => {
      if (a === 'track') {
        await flush()
        pop(
          'Добавить в библиотеку',
          detail(c) +
            `<label>Статус<select name="status">${options(statuses, 'Planning')}</select></label>
          <label>Оценка<input class="threshold" name="score" type="number" min="0" max="10" step="0.1" placeholder="0–10"></label>
          <p>Появится запись в Yamtrack. Позиция карточки в тир-листе сохранится.</p>${ok('Добавить', btn('close', 'Отмена', '', 'yghost'))}`,
          async (_, v, b, f) => {
            const result = await request(board.id + '/track/', {
              key,
              status: f.elements.status.value,
              score: f.elements.score.value,
            })
            Object.assign(c, result)
            close()
            draw()
            notify('Добавлено в библиотеку')
          },
        )
        return
      }
      if (a === 'edit') {
        await flush()
        await editUpload(c, draw)
        return
      }
      if (a === 'left' || a === 'right') {
        change(() => {
          list.splice(at, 1)
          list.splice(at + (a === 'left' ? -1 : 1), 0, key)
        })
        choose(key)
        return
      }
      if (a === 'to' && z !== Number(n)) place([key], Number(n))
      if (a === 'remove') place([key], -2)
      if (a === 'pool') place([key])
      close()
    },
  )
}
function editRow(index, inserting = false) {
  const rows = board.layout.rows,
    r = inserting ? null : rows[index]
  if (!r && rows.length === 32) throw Error('На доске уже 32 тира.')
  const color = r?.color || palette[rows.length % palette.length]
  const swatches = palette
    .map(
      (c) =>
        `<button type="button" class="yswatch small" aria-label="${c}" data-action="color:${c}" style="--clr:${c};color:${colorText(c)}">${icon('checkmark')}</button>`,
    )
    .join('')
  pop(
    r ? 'Изменить тир' : 'Добавить тир',
    `<div class="row-title"><input type="text" name="label" aria-label="Название тира" placeholder="Название тира" maxlength="32" required autofocus value="${esc(r?.name)}">
${r ? tool('up', 'chevron-up', 'Передвинуть выше', index === 0) + tool('down', 'chevron-down', 'Передвинуть ниже', index === rows.length - 1) : ''}</div>
<div class="row-swatches">${swatches}</div>
<label class="row-custom"><span class="color-wheel"></span>Свой цвет<input type="color" name="shade" aria-label="Свой цвет" value="${color}"><output></output><span class="color-preview"></span></label>
${
  r
    ? `<div class="row-actions">${rows.length < 32 ? btn('above', 'Добавить выше', 'plus') + btn('below', 'Добавить ниже', 'plus') : ''}
<button type="button" data-action="clear" class="yb" ${r.ids.length ? '' : 'disabled'}>Очистить тир (${r.ids.length})</button>
${rows.length > 1 ? btn('del', 'Удалить тир', 'trashcan', 'yremove') : ''}</div>
<p>При очистке или удалении карточки вернутся в «Без тира».</p>`
    : ''
}
${ok(r ? 'Сохранить' : 'Добавить тир', btn('close', 'Отмена', '', 'yghost'))}`,
    (a, n, b, f) => {
      if (a === 'color') {
        f.elements.shade.value = n
        updateColor()
        return
      }
      if (a === 'above' || a === 'below') {
        editRow(index + Number(a === 'below'), true)
        return
      }
      const name = f.elements.label.value.trim()
      if (!name && a !== 'del' && a !== 'clear') throw Error('Введите название тира')
      change((d) => {
        if (a === 'del' || a === 'clear') {
          d.added.unshift(...r.ids.splice(0))
          if (a === 'del') rows.splice(index, 1)
          tab = 'pool'
          hidden = false
          query = ''
          return
        }
        const entry = { name, color: f.elements.shade.value, ids: r?.ids || [] }
        if (r) rows.splice(index, 1)
        rows.splice(index + (a === 'up' ? -1 : a === 'down' ? 1 : 0), 0, entry)
      })
      close()
    },
  )
  const picker = $('input[name=shade]', dialog)
  function updateColor() {
    const color = picker.value
    for (const swatch of dialog.querySelectorAll('.yswatch')) {
      swatch.setAttribute('aria-pressed', String(swatch.dataset.action === 'color:' + color))
    }
    $('.row-custom output', dialog).value = color.toUpperCase()
    $('.color-preview', dialog).style.backgroundColor = color
  }
  picker.oninput = updateColor
  updateColor()
}
function automatic() {
  const rows = board.layout.rows
  const rated = pool()
    .filter((k) => cards.get(k)?.score != null)
    .sort((a, b) => cards.get(b).score - cards.get(a).score)
  pop(
    'Распределить по оценкам',
    `<p>С оценкой без тира — ${rated.length}. Уже расставленные карточки и баллы не изменятся.</p>
${rows.map((r, i) => `<label><span class="yswatch" style="--clr:${r.color};color:${colorText(r.color)}">${esc(r.name)}</span>${i === rows.length - 1 ? 'Остальные с оценкой' : `от <input class="threshold" type="number" name="cut" min="0.1" max="10" step="0.1" required value="${rows.length < 10 ? 9 - i : Math.round(((rows.length - i - 1) * 100) / rows.length) / 10}">`}</label>`).join('')}${rated.length ? ok('Распределить') : ''}`,
    (_, n, b, f) => {
      const cuts = selected(f, 'cut').map(Number)
      if (cuts.some((v, i) => i && v >= cuts[i - 1])) throw Error('Пороги должны убывать сверху вниз.')
      cuts.push(0)
      const set = new Set(rated)
      change((d) => {
        d.added = d.added.filter((k) => !set.has(k))
        for (const key of rated) rows[cuts.findIndex((v) => cards.get(key).score >= v)].ids.push(key)
      })
      close()
    },
  )
}
function settings() {
  const d = board.layout
  pop(
    'Настройки доски',
    `<label>Библиотека<select name="position">${options({ bottom: 'Снизу', right: 'Справа' }, side ? 'right' : 'bottom')}</select></label>
<p>На узких экранах библиотека всегда снизу.</p>
<label>Пропорции<select name="ratio">${options({ portrait: '2:3 · Постер', square: '1:1 · Квадрат', wide: '16:9 · Кадр' }, d.ratio)}</select></label>
<label>Изображения<select name="fit">${options({ cover: 'Заполнить', contain: 'Вписать' }, d.fit)}</select></label>
<label>Размер<input type="range" min="44" max="124" name="size" value="${size}"></label>
<label>Оформление PNG<select name="pngTheme">${options({ dark: 'Тёмное', light: 'Светлое', transparent: 'Без фона' }, storage.read('pngTheme') || 'dark')}</select></label>
<label><input name="pngTitle" type="checkbox" ${storage.read('pngTitle') ? 'checked' : ''}>Название доски в PNG</label>
<label>Ширина PNG<select name="pngWidth">${options(widths, pngWidth())}</select></label>
<p>Для очень длинных досок ширина уменьшится автоматически, чтобы поместились все ряды.</p>
${ok('Сохранить', btn('delete', 'Удалить доску', 'trashcan', 'yremove'))}`,
    async (a, n, b, f) => {
      if (a === 'delete') {
        if (
          !confirm(
            data.guest
              ? 'Удалить черновик и его изображения из этого браузера?'
              : 'Удалить доску и отозвать все её ссылки? Ваши загрузки сохранятся.',
          )
        )
          return
        await flush()
        await request(board.id + '/delete/', { revision: board.revision })
        location.replace(data.guest ? location.href : data.base)
        return
      }
      size = Number(f.elements.size.value)
      storage.write('size', size)
      storage.write('pngWidth', Number(f.elements.pngWidth.value))
      storage.write('pngTheme', f.elements.pngTheme.value)
      storage.write('pngTitle', f.elements.pngTitle.checked)
      const right = f.elements.position.value === 'right'
      if (right !== side) hidden = false
      side = right
      storage.write('side', side)
      const fit = f.elements.fit.value,
        ratio = f.elements.ratio.value
      if (d.fit !== fit || d.ratio !== ratio) change((doc) => Object.assign(doc, { fit, ratio }))
      else draw()
      close()
    },
  )
}
function filters() {
  const d = board.layout
  pop(
    'Подбор из библиотеки',
    `<label class="toggle"><input name="live" type="checkbox" ${d.live ? 'checked' : ''}>Обновлять из библиотеки</label>
<p>При отключении текущий набор фиксируется. Расставленные и добавленные вручную карточки остаются на месте.</p>
${checks(d.statuses)}<input type="text" aria-label="Фильтр по названию" name="query" placeholder="Фильтр по названию" maxlength="200" value="${esc(d.query)}">${ok('Применить')}`,
    (_, n, b, f) => {
      tab = 'pool'
      change((doc) => {
        doc.statuses = selected(f, 'statuses')
        doc.query = f.elements.query.value.trim()
        if (doc.live && !f.elements.live.checked) doc.added = pool()
        doc.live = f.elements.live.checked
      })
      close()
    },
  )
}
async function actions(a, n, button) {
  switch (a) {
    case 'undo':
      undo()
      break
    case 'redo':
      undo(true)
      break
    case 'collapse':
      hidden = !hidden
      draw()
      break
    case 'rename':
      pop(
        'Название тир-листа',
        `<input type="text" required autofocus maxlength="100" aria-label="Название" value="${esc(board.name)}">${ok()}`,
        (_, n, b, f) => {
          const v = $('input', f).value.trim()
          if (v) change(() => (board.name = v))
          close()
        },
      )
      break
    case 'add':
      if (board.layout.rows.length < 32) editRow(board.layout.rows.length)
      else notify('До 32 тиров')
      break
    case 'row':
      editRow(Number(n))
      break
    case 'card':
      choose(n)
      break
    case 'auto':
      automatic()
      break
    case 'upload':
      uploadForm(place)
      break
    case 'export':
      exportUploads()
      break
    case 'access':
    case 'share':
      await flush()
      sharing(board, draw)
      break
    case 'transfer':
      await flush()
      ;(await import('./guest.js')).transfer()
      break
    case 'png':
      button.disabled = true
      try {
        await download(board)
      } finally {
        button.disabled = false
      }
      break
    case 'settings':
      settings()
      break
    case 'filter':
      filters()
      break
    case 'sort':
      pop(
        'Порядок обложек',
        Object.entries({
          recent: 'По умолчанию',
          title: 'По названию',
          score: 'Сначала высокая оценка',
          date: 'По дате завершения',
          time: 'По прогрессу',
        })
          .map(([v, t]) => btn('sort:' + v, t, v === sort ? 'checkmark' : '', 'ylist'))
          .join(''),
        (_, v) => {
          sort = v
          close()
          drawTray()
        },
      )
      break
    case 'ratings':
      change((d) => (d.ratings = !d.ratings))
      break
    case 'sync':
      if (conflict())
        pop(
          data.guest ? 'Другая вкладка изменила черновик' : 'Другая версия на сервере',
          (data.guest
            ? '<p>Скачайте текущую раскладку в PNG перед перезагрузкой.</p>'
            : '<p>В другой вкладке доску уже изменили. Сохраните местные правки отдельной доской, чтобы оставить обе версии.</p>' +
              btn('fork', 'Сохранить отдельной доской', 'plus', 'yb yac')) +
            btn('export', 'Скачать PNG', 'download') +
            btn('reload', data.guest ? 'Загрузить последнюю версию' : 'Загрузить серверную версию'),
          async (v) => {
            if (v === 'fork') await recoverCopy()
            else if (v === 'export') await download(board)
            else if (confirm('Удалить локальный черновик?')) discard()
          },
        )
      else {
        await flush()
        await refresh()
      }
      break
  }
}
export function start() {
  begin(draw)
  onAction(main, actions)
  initUploads(place)
  initSearch(choose, place, zonesFor)
  if (data.guest) window.addEventListener('guestaccess', draw)
  if (data.guest && data.account && new URLSearchParams(location.search).get('transfer') === '1') {
    history.replaceState(null, '', location.pathname)
    import('./guest.js').then((guest) => guest.transfer())
  }
  function zonesFor(k) {
    return board.layout.rows[zones.get(k)]?.name
  }
  document.addEventListener('keydown', (e) => {
    if (
      dialog.open ||
      !(e.ctrlKey || e.metaKey) ||
      e.target.closest('input,textarea,select,[contenteditable]')
    )
      return
    const redo = e.code === 'KeyY' || (e.shiftKey && e.code === 'KeyZ')
    if (redo || e.code === 'KeyZ') {
      e.preventDefault()
      undo(redo)
    }
  })
  main.addEventListener('click', async (e) => {
    const a = e.target.closest('a')
    if (a?.href === galleryUrl()) {
      e.preventDefault()
      try {
        await flush()
        location.assign(a.href)
      } catch (err) {
        notify(err.message)
      }
    }
  })
}
