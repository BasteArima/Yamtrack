import {
  $,
  btn,
  cards,
  checks,
  data,
  esc,
  icon,
  image,
  main,
  notify,
  onAction,
  options,
  back,
  palette,
  request,
  search,
  selected,
  statuses,
  types,
} from './ui.js'

function mini(list) {
  const n = list.rows.reduce((sum, r) => sum + r.ids.length, 0)
  const art = list.rows
    .slice(0, 3)
    .map(
      (r) =>
        `<span class="gtier"><span class="gletter" style="background:${r.color}">${esc(r.name.length > 3 ? r.name.slice(0, 2) + '…' : r.name)}</span><span class="gposters">${r.ids
          .slice(0, 7)
          .map((id) => image(cards.get(id)))
          .join('')}${r.ids.length > 7 ? `<small>+${r.ids.length - 7}</small>` : ''}</span></span>`,
    )
    .join('')
  return `<a class="gtile" href="${esc(list.url)}"><span class="gmini">${art}</span><span class="gtext"><strong>${esc(list.name)}</strong><span class="gmeta"><span>${icon(list.type)} ${types[list.type]} · ${n}</span><span class="gdate">${new Date(list.updated).toLocaleDateString('ru', { day: 'numeric', month: 'short', year: 'numeric' })}</span></span></span></a>`
}
function gallery() {
  search.placeholder = 'Найти тир-лист или тайтл…'
  $('#search-type').hidden = true
  const params = new URLSearchParams(location.search)
  let type = params.get('type') || '',
    order = params.get('order') || 'recent'
  search.value = params.get('q') || ''
  const kinds = [...new Set(data.lists.map((l) => l.type))]
  if (!kinds.includes(type)) type = ''
  function render() {
    const q = search.value.toLowerCase().trim()
    const matches = data.lists.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.rows.some((r) => r.ids.some((id) => cards.get(id)?.title.toLowerCase().includes(q))),
    )
    const filtered = matches.filter((l) => !type || l.type === type)
    const size = (l) => l.rows.reduce((n, r) => n + r.ids.length, 0)
    if (order === 'abc') filtered.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    if (order === 'size') filtered.sort((a, b) => size(b) - size(a))
    const filters =
      kinds.length < 2
        ? ''
        : ['', ...kinds]
            .map(
              (k) =>
                `<button data-action="filter:${k}" aria-pressed="${k === type}">${types[k] || 'Все'} <span>${matches.filter((l) => !k || l.type === k).length}</span></button>`,
            )
            .join('')
    const create = `<a class="yb yac" href="?new=game">${icon('plus')} Создать тир-лист</a>`
    main.innerHTML = `<div class="ghead"><h2>Тир-листы</h2><div class="ygroup">${btn('guests', 'Гостевой режим', 'link')}${data.lists.length ? create : ''}</div></div>
${data.lists.length ? `<div class="gtools"><div class="gfilters">${filters}</div><div class="goptions"><label>${icon('arrows-up-down')}<select class="gsort" aria-label="Сортировка">${options({ recent: 'Сначала новые', abc: 'По названию', size: 'По размеру' }, order)}</select></label></div></div>` : ''}
${filtered.length ? `<div class="ggrid">${filtered.map(mini).join('')}</div>` : `<div class="gnone">${icon('grid')}<h3>${data.lists.length ? 'Ничего не найдено' : 'Создайте первый тир-лист'}</h3>${data.lists.length ? '<a class="yb" href=".">Сбросить фильтры</a>' : create}</div>`}`
    if ($('.gsort'))
      $('.gsort').onchange = (e) => {
        order = e.target.value
        render()
      }
    const url = new URL(location.href)
    for (const [k, v] of Object.entries({
      q: search.value,
      type,
      order: order === 'recent' ? '' : order,
    })) {
      if (v) url.searchParams.set(k, v)
      else url.searchParams.delete(k)
    }
    history.replaceState(null, '', url)
    for (const tile of main.querySelectorAll('.gtile')) {
      const editor = new URL(tile.href)
      editor.search = url.search
      tile.href = editor.href
    }
  }
  onAction(main, async (action, k) => {
    if (action === 'guests') return (await import('./sharing.js')).guestLinks()
    type = k
    render()
  })
  search.oninput = render
  render()
}

function createForm(params) {
  $('.yfind').hidden = true
  const type = Object.hasOwn(types, params.get('new')) ? params.get('new') : 'game'
  const defaults = Object.keys(statuses).filter((k) => k !== 'Planning')
  const status = params.get('status')
  const sources = { library: 'Моя библиотека', empty: 'Пустая доска' }
  for (const l of data.sources) sources[l.id] = 'Список · ' + l.name
  const patterns = {
    classic: 'S, A, B, C, D',
    extended: 'S+, S, A, B, C, D, F',
    number: '10, 9, 8, 7, 6, 5, 4, 3, 2, 1',
    own: 'Другие названия',
  }
  main.innerHTML = `<div class="ycrumb">${back}</div><h2>Новый тир-лист</h2>
<form class="gform">
<label>Название<input name="title" type="text" required autofocus maxlength="100" placeholder="Например, Хочу перепройти"></label>
<div class="fieldPair"><label>Тип контента<select name="kind">${options(types, type)}</select></label>
<label>Источник<select name="source"><option value="library">Моя библиотека</option><option value="empty">Пустая доска</option>${options(Object.fromEntries(data.sources.map((l) => [l.id, sources[l.id]])))}</select></label></div>
<div class="libraryFields">Статусы<div class="gchoose">${checks(Object.hasOwn(statuses, status) ? [status] : status === 'All' ? Object.keys(statuses) : defaults)}</div>
<label>Фильтр по названию<input name="query" type="text" maxlength="200" value="${esc(params.get('q'))}" placeholder="Вся выборка"></label>
<label class="toggle"><input name="live" type="checkbox" checked>Обновлять из библиотеки при возвращении</label></div>
<label class="pattern">Начальные тиры<select name="pattern">${options(patterns, 'classic')}</select></label>
<input name="custom" aria-label="Названия тиров через запятую" type="text" placeholder="Отлично, Хорошо, Средне" hidden>
<div class="gpalette"></div>
<div class="gsubmit"><a class="yb" href=".">Отмена</a><button type="submit" class="yb yac">Создать тир-лист</button></div></form>`
  const form = $('.gform'),
    f = form.elements
  function rows() {
    const names = f.pattern.value === 'own' ? f.custom.value : patterns[f.pattern.value]
    return names
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name, k) => ({ name, color: palette[k % palette.length], ids: [] }))
  }
  function update() {
    const custom = f.kind.value === 'custom'
    if (custom) f.source.value = 'empty'
    f.source.disabled = custom
    $('.libraryFields').hidden = f.source.value !== 'library'
    f.custom.hidden = f.pattern.value !== 'own'
    $('.gpalette').innerHTML = rows()
      .map((r) => `<span style="background:${r.color}">${esc(r.name)}</span>`)
      .join('')
  }
  form.oninput = update
  update()
  form.onsubmit = async (e) => {
    e.preventDefault()
    const source = f.source.value
    const layout = {
      rows: rows(),
      statuses: selected(form, 'statuses'),
      live: source === 'library' && f.live.checked,
      query: source === 'library' ? f.query.value.trim() : '',
      ratio: f.kind.value === 'custom' ? 'square' : 'portrait',
      fit: 'cover',
    }
    if (!layout.rows.length || layout.rows.length > 32 || layout.rows.some((r) => r.name.length > 32)) {
      notify('Укажите от 1 до 32 тиров с названиями до 32 символов.')
      return
    }
    e.submitter.disabled = true
    try {
      const result = await request('new/', {
        name: f.title.value.trim(),
        type: f.kind.value,
        layout,
        source: Number(source) || source,
      })
      location.assign(result.url)
    } catch (err) {
      notify(err.message)
      e.submitter.disabled = false
    }
  }
}
const params = new URLSearchParams(location.search)
if (data.guest) {
  await (await import('./guest.js')).initialize()
  ;(await import('./editor.js')).start()
} else if (data.shared) (await import('./sharing.js')).readOnly()
else if (data.board) (await import('./editor.js')).start()
else if (params.has('new')) createForm(params)
else gallery()
