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
  const toggle = $('#toggle-all')
  const boxes = all('[name=keys]', dialog)
  toggle.onchange = () => boxes.forEach((n) => (n.checked = toggle.checked))
  for (const box of boxes)
    box.onchange = () => {
      const count = boxes.filter((n) => n.checked).length
      toggle.checked = count === boxes.length
      toggle.indeterminate = count > 0 && !toggle.checked
    }
}
export function exportUploads() {
  const uploads = [...cards.values()].filter((c) => c.source === 'upload')
  pop(
    'Экспорт своих карточек',
    `<p>Выберите до 100 карточек из «Моих загрузок». В ZIP войдут картинки в WebP и файл cards.json с названиями, описаниями, типами и ссылками. Доступ к доске останется прежним.</p>${chooser(uploads, false)}${ok('Скачать ZIP')}`,
    async (_, n, button, form) => {
      const keys = selected(form, 'keys')
      if (!keys.length || keys.length > 100) throw Error('Выберите от 1 до 100 карточек.')
      const query = new URLSearchParams(keys.map((key) => ['card', key]))
      const res = await fetch(data.base + 'assets/export/?' + query, { cache: 'no-store' })
      if (res.redirected || !res.ok || res.headers.get('Content-Type') !== 'application/zip')
        throw Error('Не удалось скачать карточки. Обновите страницу и повторите попытку.')
      const a = document.createElement('a')
      a.href = URL.createObjectURL(await res.blob())
      a.download = 'yamtrack-cards.zip'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 60000)
      if (form.isConnected) close()
    },
    true,
  )
  bindAll()
}
function shareUrl(l) {
  return new URL(l.url, location.href).href
}
function links() {
  return data.links
    .map(
      (link, n) =>
        `<div class="shareLink"><a target="_blank" rel="noopener noreferrer" href="${esc(link.url)}">${esc(link.name)} ${icon('external-link')}<small>${link.bundle ? 'Набор' : 'Версия'} · ${new Date(link.created).toLocaleString('ru', { dateStyle: 'short', timeStyle: 'short' })} · ${link.copy ? 'копирование разрешено' : 'просмотр'}</small></a>${tool('copy:' + n, 'copy', 'Копировать ссылку')}${tool('revoke:' + n, 'trashcan', 'Отозвать ссылку')}</div>`,
    )
    .join('')
}
export function sharing(board, draw) {
  const ranked = board.layout.rows.flatMap((row) => row.ids)
  const uploads = [...cards.values()].filter((c) => c.source === 'upload')
  const missing = ranked.filter((k) => !cards.get(k)?.title).length
  pop(
    'Доступ к тир-листу',
    `<p>Черновик виден только вам. Каждая ссылка открывает версию доски на момент создания ссылки. Смотреть её можно без входа в Yamtrack. Чтобы показать новые правки, создайте новую ссылку.</p>
<p>На снимке видны расстановка, обложки, названия, описания и ссылки карточек. Оценки, статусы, карточки без тира и будущие правки останутся скрытыми.</p>
${missing ? `<p>Без названия · ${missing}. Можно поделиться как есть.</p>` : ''}
<label><input name="copy" type="checkbox">Разрешить сохранить свою версию</label>
<p>Для копирования нужен аккаунт. После отзыва ссылки сохранённые копии останутся у получателей.</p>
<div class="ygroup">${btn('snapshot', 'Создать ссылку', 'link', 'yb yac')}${uploads.length ? btn('bundle', 'Набор карточек', 'image') : ''}</div>
${data.links.length ? '<hr><b>Действующие ссылки</b>' + links() : ''}<hr><a class="detailLink" href="${esc(data.base)}guest/" target="_blank" rel="noopener">Пустой редактор для гостей ↗</a><p>Друзья могут собрать свой тир-лист без регистрации. Изображения останутся в их браузере.</p>`,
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
      `<input type="text" readonly autofocus aria-label="Ссылка" value="${esc(shareUrl(l))}"><p>По этой ссылке доступен ${l.bundle ? 'набор' : 'снимок доски'}. ${l.copy ? 'Можно сохранить копии.' : 'Только просмотр.'}</p>${['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? '<p class="warn">Локальная ссылка откроется только на этом устройстве.</p>' : ''}${btn('copy', 'Копировать', 'copy', 'yb yac')}`,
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
