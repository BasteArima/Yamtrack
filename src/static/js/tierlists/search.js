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
  request,
  serverRequest,
  storage,
  search,
  scoreText,
  statuses,
  tool,
  types,
} from './ui.js'

function catalogueMenu(kinds, current, onSelect, hideHits) {
  const root = $('#search-type')
  root.innerHTML = `<button type="button" class="ycatalogue" aria-haspopup="menu" aria-expanded="false" aria-controls="catalogues"></button>
    <span id="catalogues" role="menu" aria-label="Где искать" hidden>
      ${kinds.map((k) => `<button type="button" tabindex="-1" role="menuitemradio" data-kind="${k}">${icon(k)}<span>${types[k]}</span>${icon('checkmark')}</button>`).join('')}
    </span>`
  const toggle = $('.ycatalogue', root)
  const menu = $('#catalogues', root)
  const items = all('button', menu)
  function display(kind) {
    toggle.innerHTML = `${icon(kind)}<span>${types[kind]}</span>${icon('chevron-down')}`
    toggle.setAttribute('aria-label', 'Искать в каталоге · ' + types[kind])
    for (const item of items) item.setAttribute('aria-checked', String(item.dataset.kind === kind))
  }
  function close() {
    menu.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
  }
  function open() {
    hideHits()
    menu.hidden = false
    toggle.setAttribute('aria-expanded', 'true')
    $('[aria-checked="true"]', menu).focus()
  }
  display(current)
  toggle.onclick = () => (menu.hidden ? open() : close())
  menu.onclick = (e) => {
    const kind = e.target.closest('button')?.dataset.kind
    if (!kind) return
    display(kind)
    close()
    onSelect(kind)
    search.focus({ preventScroll: true })
  }
  root.onkeydown = (e) => {
    const index = items.indexOf(e.target)
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }
    if (e.key === 'Escape' && !menu.hidden) {
      close()
      toggle.focus()
    } else if (Object.hasOwn(next, e.key)) {
      if (menu.hidden) open()
      else items[(next[e.key] + items.length) % items.length].focus()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  root.onfocusout = (e) => {
    if (e.relatedTarget && !root.contains(e.relatedTarget)) close()
  }
  document.addEventListener('click', (e) => {
    if (!root.contains(e.target)) close()
  })
  return close
}

export function initSearch(choose, place, zone) {
  const hit = $('.yhits')
  const kind = data.board.type
  const choices = data.types.filter((k) => k !== 'season' || !data.guest)
  const preference = data.guest && storage.read('catalogue')
  const fixed = choices.includes(kind)
  let media = fixed ? kind : choices.includes(preference) ? preference : 'game'
  const libraries = new Map()
  const recent = new Map()
  document.addEventListener('visibilitychange', () => libraries.clear())
  const closeMenu = catalogueMenu(
    choices,
    media,
    (k) => {
      media = k
      if (data.guest) storage.write('catalogue', k)
    },
    hide,
  )
  search.placeholder = data.guest ? 'Найти в каталоге…' : 'Найти тайтл или свою карточку…'
  let awaitingQuery = false
  let timer,
    controller,
    matches = []
  function hide() {
    hit.hidden = true
    clearTimeout(timer)
    timer = undefined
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
    closeMenu()
    hide()
    awaitingQuery = false
    const q = search.value.trim()
    const lowered = q.toLowerCase()
    const task = new AbortController()
    controller = task
    const selected = media
    let extra = [],
      external = [],
      info = ''
    const short = data.guest && [...q].length < 3
    function update() {
      if (task.signal.aborted) return
      const available = [...cards.values()].filter(
        (c) => c.type === selected || c.source === 'upload' || c.source === 'local',
      )
      available.push(...extra.filter((c) => !cards.has(c.key)))
      const subset = available.filter((c) => caption(c).toLowerCase().includes(lowered)).slice(0, 12)
      const more = []
      for (const c of external) {
        const known = available.find(
          (x) => x.source === c.source && x.type === c.type && String(x.mediaId) === String(c.mediaId),
        )
        if (!known) more.push(c)
        else if (!subset.includes(known)) subset.push(known)
      }
      if (!q && !subset.length && !info) hit.hidden = true
      else render(subset, more, info)
    }
    // Load only the requested category. Its titles stay outside the board until picked.
    if (fixed && selected !== kind && !data.guest) {
      if (!libraries.has(selected))
        libraries.set(
          selected,
          request(data.board.id + '/library/?type=' + encodeURIComponent(selected)),
        )
      libraries
        .get(selected)
        .then((result) => {
          extra = result.cards
          update()
        })
        .catch((e) => {
          libraries.delete(selected)
          if (!task.signal.aborted && !q) render([], [], e.message)
        })
    }
    if (!q || selected === 'season') {
      if (selected === 'season') info = 'Поиск сезонов доступен в вашей библиотеке.'
      update()
      return
    }
    if (short && !data.fastKey && explicit !== true) {
      awaitingQuery = true
      info = 'Чтобы найти «' + q + '», нажмите Enter или лупу.'
      update()
      return
    }
    // Keep signed results briefly on this page. Guest access is checked on every search.
    const query = new URLSearchParams({ q, type: selected }).toString()
    const cached = recent.get(query)
    if (cached && Date.now() < cached.until) {
      external = cached.cards
      update()
      return
    }
    info = 'Ищем в каталоге…'
    update()
    timer = setTimeout(
      async () => {
        timer = undefined
        try {
          const result = await serverRequest(
            (data.guest ? 'guest/search/?' : 'search/?') + query,
            undefined,
            task.signal,
            data.fastKey,
          )
          if (task.signal.aborted) return
          external = result.cards
          if (!data.guest && external.length) {
            recent.set(query, { cards: external, until: Date.now() + 120000 })
            if (recent.size > 20) recent.delete(recent.keys().next().value)
          }
          info = short && !external.length ? 'Попробуйте другое название или загрузите обложку.' : ''
          update()
        } catch (e) {
          if (!task.signal.aborted && e.status === 410 && data.fastKey) {
            const guest = await import('./guest.js')
            guest.ordinarySearch(e.message)
            results()
            return
          }
          info = e.message
          update()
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
    }
    cards.set(c.key, c)
    search.value = ''
    search.blur()
    if (a === 'quick') place([c.key])
    else choose(c.key)
  })
  search.onfocus = results
  search.oninput = results
  if (data.guest) $('#guest-find').onclick = () => results(true)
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
      if (awaitingQuery || (!lines.length && timer)) results(true)
      else lines[0]?.click()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = lines.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
      if (index < 0) search.focus()
      else lines[index]?.focus()
    }
  }
}
