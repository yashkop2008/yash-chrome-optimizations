// The new tab page: the next ASCII creature in the rotation, full screen, what's
// due on Canvas in the top-left corner, what's playing on Spotify in the top-right,
// and your most visited sites as plain names that only appear when the mouse goes
// to the bottom of the page. Each part follows its own switch in the hub.
import { isEnabled } from '../../core/settings.js'
import { keepToNegativeSpace } from '../../core/negative-space.js'
import { nextCreature } from './creatures.js'
import { cached, refresh, dueLabel, order } from '../canvas-todo/canvas.js'
import { state as spotifyState, nowPlaying, command } from '../spotify/spotify.js'
import { report } from '../../core/health.js'

const canvas = document.querySelector('.creatures')
const nav = document.querySelector('.shortcuts')
const todo = document.querySelector('.todo')
const np = document.querySelector('.np')
const dark = matchMedia('(prefers-color-scheme: dark)')

/* ---------- the creature ---------- */

let engine = null
if (await isEnabled('newtab-creatures')) {
  const creature = await nextCreature()
  const start = async () => {
    engine?.destroy()
    engine = await creature.start(canvas, dark.matches ? 'dark' : 'light')
  }
  dark.addEventListener('change', start)
  await start()
  document.documentElement.dataset.creature = creature.id
} else {
  canvas.remove()
}

// The creature swims around whatever is showing: the to-do list, the song, and the shortcuts while open.
let open = false
const reclip = canvas.isConnected
  ? keepToNegativeSpace(canvas, () => [todo, np, open ? nav : null], { pad: 16 })
  : () => {}

/* ---------- Canvas to-do ---------- */

const SHOW = 5

function renderTodo(c) {
  todo.replaceChildren()
  if (!c) return (todo.hidden = true)
  const link = (cls, href, text) => {
    const a = document.createElement('a')
    a.className = cls
    a.href = href
    a.textContent = text
    return a
  }
  const home = `https://${c.domain}/`
  if (c.state === 'signed-out') {
    todo.append(link('todo-quiet', home, 'Open Canvas to see what’s due'))
  } else if (!c.items.length) {
    if (c.state === 'ok') todo.append(Object.assign(document.createElement('div'), { className: 'todo-quiet', textContent: 'Nothing due this week' }))
  } else {
    // Late as of now, not as of when the list was read.
    const items = c.items.map((it) => ({ ...it, late: it.due < Date.now() })).sort(order)
    for (const it of items.slice(0, SHOW)) {
      const a = link(`todo-row${it.late ? ' late' : ''}`, it.url, '')
      a.title = it.course ? `${it.title} · ${it.course}` : it.title
      a.append(
        Object.assign(document.createElement('span'), { className: 'todo-title', textContent: it.title }),
        Object.assign(document.createElement('span'), { className: 'todo-due', textContent: dueLabel(it.due) }),
      )
      todo.append(a)
    }
    if (c.items.length > SHOW) todo.append(link('todo-quiet', home, `+ ${c.items.length - SHOW} more`))
  }
  todo.hidden = !todo.childElementCount
  reclip()
}

if (await isEnabled('canvas-todo')) {
  // What we knew last time straight away, then whatever Canvas says now.
  renderTodo(await cached())
  refresh().then(renderTodo)
}

/* ---------- Spotify ---------- */

const ICON = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>',
  prev: '<path d="M6 5h2v14H6zM20 5v14L9 12z"/>',
  next: '<path d="M16 5h2v14h-2zM4 5v14l11-7z"/>',
}
const svg = (name) => `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON[name]}</svg>`

if (await isEnabled('spotify')) {
  np.innerHTML = `
    <span class="np-ctl">
      <button type="button" data-c="prev" aria-label="Previous">${svg('prev')}</button>
      <button type="button" data-c="toggle" aria-label="Play or pause"></button>
      <button type="button" data-c="next" aria-label="Next">${svg('next')}</button>
    </span>
    <span class="np-icon"></span>
    <a class="np-text"><span class="np-title"></span><span class="np-by"></span></a>`
  const $ = (s) => np.querySelector(s)
  let current = null // what's playing, or { idle: true }
  let connected = false
  let noControls = false
  let timer = 0

  const render = () => {
    np.hidden = !connected || !current || current.idle
    if (!np.hidden) {
      np.classList.toggle('paused', !current.playing)
      $('.np-icon').innerHTML = svg(current.playing ? 'play' : 'pause')
      $('[data-c=toggle]').innerHTML = svg(current.playing ? 'pause' : 'play')
      $('.np-title').textContent = current.title
      $('.np-by').textContent = current.by
      $('.np-by').hidden = !current.by
      $('.np-text').href = current.uri || 'https://open.spotify.com/'
      $('.np-text').title = current.by ? `${current.title} · ${current.by}` : current.title
      $('.np-ctl').hidden = noControls
    }
    reclip()
  }

  // Every few seconds while the tab is in front, and right when the song should end.
  const tick = async () => {
    clearTimeout(timer)
    if (document.hidden || !connected) return render()
    try {
      const now = await nowPlaying()
      if (now) current = now // null is a hiccup: keep what we had
      report('spotify', null)
    } catch (e) {
      report('spotify', `${e.message} Spotify may have changed its API.`)
    }
    render()
    const left = current?.playing && current.duration ? current.duration - current.progress + 600 : Infinity
    timer = setTimeout(tick, Math.max(800, Math.min(5000, left)))
  }

  const sync = async () => {
    const s = await spotifyState()
    connected = !!s.refresh
    noControls = !!s.noControls
    tick()
  }
  chrome.storage.onChanged.addListener((c) => 'spotify' in c && sync())
  document.addEventListener('visibilitychange', tick)

  $('.np-ctl').addEventListener('click', async (e) => {
    const b = e.target.closest('button')
    if (!b || !current || current.idle) return
    const name = b.dataset.c === 'toggle' ? (current.playing ? 'pause' : 'play') : b.dataset.c
    if (b.dataset.c === 'toggle') {
      current = { ...current, playing: !current.playing } // feels instant; the next check confirms
      render()
    }
    await command(name)
    setTimeout(tick, 400)
  })
  sync()
}

/* ---------- quiet shortcuts ---------- */

const ZONE = 140 // how close to the bottom the mouse has to be
let closeTimer = 0

function setOpen(next) {
  clearTimeout(closeTimer)
  if (next === open) return
  if (next) {
    open = true
    nav.classList.add('open')
    reclip()
  } else {
    closeTimer = setTimeout(() => {
      open = false
      nav.classList.remove('open')
      reclip()
    }, 300)
  }
}

function label(url) {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return host
}

if (await isEnabled('newtab-shortcuts')) {
  let sites = []
  try {
    sites = await chrome.topSites.get()
  } catch {}
  const seen = new Set()
  for (const s of sites) {
    if (!/^https?:/.test(s.url)) continue
    const name = label(s.url)
    if (seen.has(name)) continue
    seen.add(name)
    const a = document.createElement('a')
    a.href = s.url
    a.textContent = name
    a.title = s.title || name
    nav.append(a)
    if (seen.size === 8) break
  }
  if (seen.size) {
    nav.hidden = false
    document.addEventListener(
      'mousemove',
      (e) => setOpen(e.clientY >= innerHeight - ZONE),
      { passive: true },
    )
    document.addEventListener('mouseleave', () => setOpen(false))
  }
}
