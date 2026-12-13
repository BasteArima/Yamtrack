import {
  $,
  all,
  cards,
  caption,
  data,
  esc,
  icon,
  image,
  onAction,
  options,
  request,
  serverRequest,
  storage,
  search,
  scoreText,
  statuses,
  tool,
  types,
} from './ui.js'
export function initSearch(choose, place, zone) {
  const hit = $('.yhits'),
    type = $('#search-type')
  const kind = data.board.type
  const multiple = kind === 'mixed' || kind === 'custom'
  const choices = Object.fromEntries(data.types.filter((k) => k !== 'season').map((k) => [k, types[k]]))
  const preference = data.guest && storage.read('catalogue')
  const initial = Object.hasOwn(choices, preference) ? preference : 'game'
  type.innerHTML = multiple
    ? `<select aria-label="Искать в каталоге">${options(choices, initial)}</select>`
    : icon(kind) + types[kind]
  search.placeholder = data.guest ? 'Найти в каталоге…' : 'Найти тайтл или свою карточку…'
  let awaitingQuery = false
  let timer,
    controller,
    matches = []
  function hide() {
    hit.hidden = true
    clearTimeout(timer)
    controller?.abort()
  }
  function render(local, external, info = '') {
    matches = []
    const groups = [
      [
        data.guest ? 'На устройстве' : 'В библиотеке и на доске',
        local.filter((c) => c.source !== 'upload'),
      ],
      ['Мои загрузки', local.filter((c) => c.source === 'upload')],
      ['Каталог', external],
    ]
    hit.innerHTML =
      groups
        .map(([label, rows]) =>
          !rows.length
            ? ''
            : `<div class="yminor">${label}</div>` +
              rows
                .map((c) => {
                  const i = matches.push(c) - 1
                  const meta = [
                    types[c.type],
                    !['upload', 'local'].includes(c.source) ? c.source.toUpperCase() : '',
                    c.year,
                    statuses[c.status],
                    c.score != null ? '★ ' + scoreText(c.score) : '',
                    zone(c.key) ? 'Тир ' + zone(c.key) : '',
                  ].filter(Boolean)
                  return `<section class="yhit"><button data-action="choose:${i}">${image(c)}<span>${esc(caption(c))}<small>${esc(meta.join(' · '))}</small></span></button>${zone(c.key) ? tool('choose:' + i, 'chevron-right', 'Изменить тир') : tool('quick:' + i, 'plus', 'Добавить без тира')}</section>`
                })
                .join(''),
        )
        .join('') +
      (info
        ? `<div class="yminor">${esc(info)}</div>`
        : matches.length
          ? ''
          : '<div>Ничего не найдено</div>')
    hit.hidden = false
  }
  function results(explicit = false) {
    hide()
    awaitingQuery = false
    const q = search.value.trim()
    const lowered = q.toLowerCase()
    const local = [...cards.values()].filter((c) => caption(c).toLowerCase().includes(lowered))
    const subset = local.slice(0, 12)
    const media = multiple ? $('select', type).value : kind
    if (!q || media === 'season') {
      render(
        subset,
        [],
        data.fastKey
          ? 'Выберите тип справа. Поиск начнётся с первого символа.'
          : data.guest
            ? 'Выберите тип справа. Для коротких названий нажмите Enter или лупу.'
            : '',
      )
      return
    }
    const short = data.guest && [...q].length < 3
    if (short && !data.fastKey && explicit !== true) {
      awaitingQuery = true
      render(subset, [], 'Чтобы найти «' + q + '», нажмите Enter или лупу.')
      return
    }
    render(subset, [], 'Ищем в каталоге…')
    const task = new AbortController()
    controller = task
    timer = setTimeout(
      async () => {
        try {
          const result = await serverRequest(
            (data.guest ? 'guest/search/?' : 'search/?') + new URLSearchParams({ q, type: media }),
            undefined,
            task.signal,
            data.fastKey,
          )
          if (task.signal.aborted) return
          const match = (c) =>
            [...cards.values()].find(
              (x) =>
                x.source === c.source && x.type === c.type && String(x.mediaId) === String(c.mediaId),
            )
          const more = []
          for (const c of result.cards) {
            const known = match(c)
            if (!known) more.push(c)
            else if (!subset.includes(known)) subset.push(known)
          }
          render(
            subset,
            more,
            short && !result.cards.length
              ? 'Нет совпадений. Попробуйте другое название или загрузите обложку.'
              : '',
          )
        } catch (e) {
          if (!task.signal.aborted && e.status === 410 && data.fastKey) {
            const guest = await import('./guest.js')
            guest.ordinarySearch(e.message)
            results()
            return
          }
          if (!task.signal.aborted) render(subset, [], e.message)
        }
      },
      explicit === true || data.fastKey ? 0 : data.guest ? 500 : 300,
    )
  }
  onAction(hit, async (a, n) => {
    let c = matches[n]
    hide()
    if (data.guest && c.ticket) {
      c = (await import('./guest.js')).catalogueCard(c)
    } else if (c.ticket) {
      c = await request(data.board.id + '/pick/', { ticket: c.ticket })
      cards.set(c.key, c)
    }
    search.value = ''
    search.blur()
    if (a === 'quick') place([c.key])
    else choose(c.key)
  })
  search.onfocus = results
  search.oninput = results
  if (data.guest) $('#guest-find').onclick = () => results(true)
  if (multiple)
    $('select', type).onchange = (e) => {
      if (data.guest) storage.write('catalogue', e.target.value)
      results()
    }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.yfind')) hide()
  })
  $('.yfind').onkeydown = (e) => {
    if (e.key === 'Escape') {
      hide()
      search.blur()
      return
    }
    if (hit.hidden) return
    const lines = all('.yhit button:first-child', hit)
    if (e.key === 'Enter' && e.target === search) {
      e.preventDefault()
      if (data.guest && (awaitingQuery || !lines.length)) results(true)
      else lines[0]?.click()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (e.target.tagName === 'SELECT') return
      e.preventDefault()
      const index = lines.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
      if (index < 0) search.focus()
      else lines[index]?.focus()
    }
  }
}
