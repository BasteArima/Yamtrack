export function catalogueMenu(kinds, current, onSelect, hideHits, { search, types, icon }) {
  const $ = (s, root = document) => root.querySelector(s)
  const all = (s, root = document) => Array.from(root.querySelectorAll(s))
  const root = $('#search-type', search.form || search.parentElement)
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
  return close
}
