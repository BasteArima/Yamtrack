import {
  $,
  all,
  back,
  btn,
  cards,
  caption,
  close,
  data,
  detail,
  dialog,
  esc,
  icon,
  image,
  main,
  notify,
  ok,
  onAction,
  options,
  pop,
  ratios,
  request,
  selected,
  tool,
  types,
} from './ui.js'

function chooser(list, checked = true) {
  return `<label class="choose-all"><input type="checkbox" id="toggle-all" ${checked ? 'checked' : ''}>Выбрать все (${list.length})</label><div class="pickImages">${list.map((c) => `<label title="${esc(caption(c))}"><input type="checkbox" name="keys" value="${c.key}" ${checked ? 'checked' : ''}>${image(c)}<span>${esc(caption(c))}</span></label>`).join('')}</div>`
}
function bindAll() {
  $('#toggle-all').onchange = (e) =>
    all('[name=keys]', dialog).forEach((n) => (n.checked = e.target.checked))
}
function shareUrl(l) {
  return new URL(l.url, location.href).href
}
function links() {
  return data.links
    .map(
      (link, n) =>
        `<div class="shareLink"><a target="_blank" rel="noopener noreferrer" href="${esc(link.url)}">${esc(link.name)} ${icon('external-link')}<small>${link.bundle ? 'Набор' : 'Снимок'} · ${link.copy ? 'копирование разрешено' : 'просмотр'}</small></a>${tool('copy:' + n, 'copy', 'Копировать ссылку')}${tool('revoke:' + n, 'trashcan', 'Отозвать ссылку')}</div>`,
    )
    .join('')
}
export function sharing(board, draw) {
  const ranked = board.layout.rows.flatMap((row) => row.ids)
  const uploads = [...cards.values()].filter((c) => c.source === 'upload')
  const missing = ranked.filter((k) => !cards.get(k)?.title).length
  pop(
    'Поделиться',
    `<p>Все, у кого есть ссылка, увидят текущую расстановку, обложки, названия, описания и ссылки карточек. Оценки, статусы, нераспределённые элементы и будущие правки останутся скрытыми.</p>
${missing ? `<p>Без названия · ${missing}. Можно поделиться как есть.</p>` : ''}
<label><input name="copy" type="checkbox">Разрешить сохранить свою версию</label>
<p>Сохранённые копии останутся у получателей после отзыва ссылки.</p>
<div class="ygroup">${btn('snapshot', 'Создать ссылку', 'link', 'yb yac')}${uploads.length ? btn('bundle', 'Набор картинок', 'image') : ''}</div>
${data.links.length ? '<hr>' + links() : ''}`,
    async (a, n, b, f) => {
      if (a === 'bundle') {
        pop(
          'Поделиться набором',
          `<input type="text" name="title" maxlength="100" placeholder="Название набора" required><p>Передаются выбранные изображения, подписи, ссылки и описания. Получатель сможет сохранить независимые копии. Отзыв ссылки закроет доступ к набору, но не удалит копии.</p>${chooser(uploads, false)}${ok('Создать ссылку')}`,
          async (_, v, button, form) => {
            await publish({
              bundle: true,
              copy: true,
              name: form.elements.title.value,
              keys: selected(form, 'keys'),
            })
          },
          true,
        )
        bindAll()
        return
      }
      if (a === 'snapshot') {
        await publish({ copy: f.elements.copy.checked })
        return
      }
      const link = data.links[n]
      if (a === 'revoke' && confirm('Отозвать эту ссылку?')) {
        await request('s/' + link.token + '/revoke/', {})
        data.links.splice(n, 1)
        draw()
        sharing(board, draw)
      }
      if (a === 'copy') await copyLink(shareUrl(link))
    },
  )
  async function publish(values) {
    const l = await request(board.id + '/share/', { revision: board.revision, ...values })
    data.links.unshift(l)
    draw()
    pop(
      'Ссылка готова',
      `<input type="text" readonly autofocus aria-label="Ссылка" value="${esc(shareUrl(l))}"><p>По этой ссылке доступен ${l.bundle ? 'набор' : 'снимок доски'}. ${l.copy ? 'Можно сохранить копии.' : 'Только просмотр.'}</p>${btn('copy', 'Копировать', 'copy', 'yb yac')}`,
      () => copyLink(shareUrl(l)),
    )
  }
}
async function copyLink(url) {
  try {
    await navigator.clipboard.writeText(url)
    notify('Ссылка скопирована')
    close()
  } catch {
    window.prompt('Скопируйте ссылку', url)
  }
}
export async function readOnly() {
  const { boardHTML } = await import('./editor.js')
  const s = data.shared
  main.style.setProperty('--aspect', ratios[s.ratio])
  main.style.setProperty('--fit', s.fit)
  const available = [...cards.values()].filter((c) => c.source !== 'manual')
  main.innerHTML = `${data.user ? '<div class="ycrumb">' + back + '</div>' : ''}
<div class="ghead"><h2>${esc(s.name)}</h2>${s.copy && data.user && available.length ? btn('import', 'Сохранить себе', 'copy', 'yb yac') : ''}</div>
<p class="yminor">${types[s.type]} · ${cards.size} ${s.copy && !data.user ? ' · Войдите, чтобы сохранить себе' : ''}</p>
<div class="sharedBoard">${boardHTML(s, true)}</div>`
  onAction(main, (a, n) => {
    if (a === 'card') {
      pop('Подробности', detail(cards.get(n)), () => {})
      return
    }
    if (a !== 'import') return
    const choices = { new: 'Новый тир-лист' }
    if (available.every((c) => c.source === 'upload')) choices.assets = 'Только мои загрузки'
    for (const l of data.targets) choices['b' + l.id] = 'Добавить в ' + l.title
    pop(
      'Сохранить себе',
      `<select aria-label="Куда сохранить" name="target">${options(choices, 'new')}</select>
${s.bundle ? '' : '<label id="positions"><input type="checkbox" name="positions">Сохранить расстановку автора на новой доске</label>'}
${available.length !== cards.size ? '<p>Личные записи Yamtrack недоступны для копирования.</p>' : ''}
${chooser(available)}${ok('Сохранить')}`,
      async (_, v, b, f) => {
        const val = f.elements.target.value
        const result = await request('s/' + s.token + '/copy/', {
          keys: selected(f, 'keys'),
          positions: !!f.elements.positions?.checked,
          target: val === 'new' ? null : val === 'assets' ? val : Number(val.slice(1)),
        })
        location.assign(result.url)
      },
      true,
    )
    bindAll()
    if ($('#positions'))
      $('select', dialog).onchange = (e) => ($('#positions').hidden = e.target.value !== 'new')
  })
}
