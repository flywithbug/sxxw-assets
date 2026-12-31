'use strict'
const get = selector => document.querySelector(selector)
const regions = {CN:'中国大陆',TW:'中国台湾',JP:'日本',KR:'韩国',US:'美国',AU:'澳大利亚',GB:'英国',FR:'法国',DE:'德国',RU:'俄罗斯'}
const root = './timetrails/yearbook/'
const region = get('#region'), year = get('#year'), alternate = get('#alternate')
const message = get('#message'), image = get('img')
image.onerror = () => { image.hidden = true; get('#error').hidden = false }
image.onload = () => { image.hidden = false; get('#error').hidden = true }

async function start() {
  const response = await fetch(root + 'manifest.json')
  if (!response.ok) throw Error()
  const {items} = await response.json()
  if (!items.length) throw Error()
  let selected = 0
  for (const [code, name] of Object.entries(regions)) region.add(new Option(name, code))
  function show() {
    const options = items.filter(entry => entry.code === region.value && entry.year === Number(year.value))
    const card = options[selected]
    get('figure').hidden = false
    get('article').lang = get('figcaption').lang = card.locale
    get('#place').textContent = card.date + '　·　' + card.place
    get('#title').textContent = card.title
    get('#caption').textContent = card.caption
    get('#stamp').textContent = card.year
    get('#slogan').textContent = card.slogan
    alternate.hidden = options.length < 2
    alternate.textContent = card.altTheme ? '查看主封面' : '查看探月篇'
    alternate.onclick = () => { selected = (selected + 1) % options.length; show() }
    get('#error').hidden = true
    image.hidden = true
    image.src = root + card.image
  }
  function setRegion() {
    const chosen = year.value
    year.replaceChildren()
    const years = items.filter(entry => entry.code === region.value && !entry.altTheme).map(entry => entry.year)
    for (const value of years.sort((a,b) => b-a)) year.add(new Option(String(value), value))
    if (years.includes(Number(chosen))) year.value = chosen
    selected = 0
    show()
  }
  region.onchange = setRegion
  year.onchange = () => { selected = 0; show() }
  message.onchange = () => { get('#slogan').hidden = !message.checked }
  setRegion()
  get('.controls').hidden = get('.options').hidden = false
}
start().catch(() => { get('#caption').textContent = '封面目录暂时无法加载，请稍后再试。' })
