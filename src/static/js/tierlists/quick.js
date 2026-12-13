import { catalogueMenu } from './catalogue.js'

function bind() {
  const form = document.querySelector('#quick-search')
  if (!form || form.dataset.ready) return
  form.dataset.ready = '1'
  const search = form.elements.q,
    kind = form.elements.media_type,
    box = form.querySelector('.yhits')
  const icons = {},
    types = {}
  for (const el of form.querySelector('template').content.children) {
    icons[el.dataset.icon] = el.innerHTML
    if (el.dataset.label) types[el.dataset.icon] = el.dataset.label
  }
  function select(key) {
    kind.value = key
    search.placeholder =
      (document.documentElement.lang.startsWith('ru') ? 'Поиск · ' : 'Search ') +
      types[key].toLowerCase() +
      '...'
  }
  select(Object.hasOwn(types, kind.value) ? kind.value : Object.keys(types)[0])
  const closeMenu = catalogueMenu(Object.keys(types), kind.value, select, hide, {
    search,
    types,
    icon: (k) => icons[k],
  })
  let task, timer, localTimer
  function hide() {
    box.hidden = true
    task?.abort()
    clearTimeout(timer)
    clearTimeout(localTimer)
  }
  function find() {
    closeMenu()
    hide()
    const q = search.value.trim()
    if (!q) return
    const params = new URLSearchParams({ q, type: kind.value })
    task = new AbortController()
    const { signal } = task
    const local = [],
      external = []
    let pending = true,
      error = ''
    function render() {
      if (signal.aborted) return
      const fragment = document.createDocumentFragment()
      function note(label) {
        const div = document.createElement('div')
        div.className = 'yminor'
        div.textContent = label
        fragment.append(div)
      }
      const seen = new Set()
      for (const [label, cards] of [
        ['В моей библиотеке', local],
        ['Каталог', external],
      ]) {
        let first = true
        for (const c of cards) {
          const id = c.source + ':' + c.mediaId
          if (seen.has(id)) continue
          seen.add(id)
          if (first) note(label)
          first = false
          const a = document.createElement('a')
          a.href = c.link
          if (c.image) {
            const img = document.createElement('img')
            img.alt = ''
            img.referrerPolicy = 'no-referrer'
            img.src = c.image
            a.append(img)
          }
          const span = document.createElement('span')
          span.textContent = c.title
          const small = document.createElement('small')
          small.textContent = [
            c.source.toUpperCase(),
            c.year,
            c.status,
            c.score != null ? '★ ' + Number(c.score).toLocaleString('ru') : '',
          ]
            .filter(Boolean)
            .join(' · ')
          span.append(small)
          a.append(span)
          fragment.append(a)
        }
      }
      if (pending) note('Ищем в каталоге…')
      else if (error || !seen.size) note(error || 'Нет совпадений')
      const more = document.createElement('a')
      more.className = 'qAll'
      more.href = form.action + '?' + new URLSearchParams({ q, media_type: kind.value })
      more.textContent = 'Все результаты по запросу «' + q + '» ↵'
      fragment.append(more)
      const active = box.contains(document.activeElement) && document.activeElement.href
      box.replaceChildren(fragment)
      box.hidden = false
      if (active)
        Array.from(box.querySelectorAll('a'))
          .find((el) => el.href === active)
          ?.focus()
    }
    async function fetchGroup(url, list) {
      try {
        const res = await fetch(url + '?' + params, { signal, cache: 'no-store' })
        const body = await res.json()
        if (!res.ok) throw Error()
        list.push(...body.cards)
      } catch {
        if (list === external) error = 'Каталог временно недоступен'
      }
      if (list === external) pending = false
      render()
    }
    localTimer = setTimeout(() => fetchGroup(form.dataset.library, local), 100)
    timer = setTimeout(() => fetchGroup(form.dataset.catalogue, external), 300)
  }
  search.oninput = find
  search.onfocus = find
  form.onsubmit = hide
  form.onfocusout = (e) => {
    if (e.relatedTarget && !form.contains(e.relatedTarget)) hide()
  }
  form.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      hide()
      search.focus()
      hide()
      return
    }
    if (box.hidden || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const links = Array.from(box.querySelectorAll('a'))
    const n = links.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
    if (n < 0) search.focus()
    else links[n]?.focus()
  }
  document.addEventListener('pointerdown', function outside(e) {
    if (!form.isConnected) document.removeEventListener('pointerdown', outside)
    else if (!form.contains(e.target)) {
      hide()
      closeMenu()
    }
  })
}
bind()
document.addEventListener('htmx:load', bind)
