// End-to-end checks against a fake YouTube and a fake GitHub, in headless Chromium.
//
//   node tests/run.js [screenshot-dir]
//
// Needs Playwright with a Chromium build (`npm i -D playwright` then
// `npx playwright install chromium` if it isn't already on the machine).
// Prints one line per check and exits non-zero if any fail.
const { chromium } = require('playwright')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const EXT = path.resolve(__dirname, '..')
const SHOTS = process.argv[2]
const EXPECTED_ID = 'pjmhgefekklkhikffpjdpidfhbbmcmed'
let failed = 0
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!cond) failed++
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

/* ---------- fake YouTube ---------- */

const vr = (id, title, ch) => ({
  videoRenderer: { videoId: id, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: ch }] }, lengthText: { simpleText: '4:20' }, viewCountText: { simpleText: '1M views' } },
})
const searchData = (q) => ({
  contents: [vr(`c1${q.length}xxxxxxxx`.slice(0, 11), `Cats being cats (${q})`, 'Paws'), vr(`c2${q.length}xxxxxxxx`.slice(0, 11), 'Kitten vs mirror', 'Whisker'), vr(`d1${q.length}xxxxxxxx`.slice(0, 11), 'Top dog tricks', 'Doggo')],
})
const fernData = { contents: [1, 2, 3, 4, 5].map((n) => ({ lockupViewModel: { contentId: `fern000000${n}`, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: `Fern documentary ${n}` }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: '2M views' } }] }] } } } } } })) }
const dataPage = (d) => `<html><body><script>var ytInitialData = ${JSON.stringify(d)};</script></body></html>`
const homeIds = Array.from({ length: 12 }, (_, i) => `HOMEVID${String(i).padStart(4, '0')}`)
const home = `<!doctype html><html dark><head><meta charset="utf-8"><style>body{margin:0;background:#0f0f0f;color:#fff;font-family:sans-serif}
#contents{display:flex;flex-wrap:wrap;gap:16px;padding:24px}ytd-rich-item-renderer{display:block;width:300px}.t{height:170px;background:#333;border-radius:12px}</style></head>
<body><ytd-browse page-subtype="home"><div id="primary"><div id="contents">${homeIds
  .map((id, i) => `<ytd-rich-item-renderer><a href="/watch?v=${id}"><div class="t"></div></a><p>Home video ${i + 1}</p></ytd-rich-item-renderer>`)
  .join('')}</div></div></ytd-browse></body></html>`

/* ---------- fake GitHub: serves this very folder as version 9.9.9 ---------- */

function buildRelease(dir) {
  const top = path.join(dir, 'yashkop2008-yash-chrome-optimizations-abc1234')
  fs.cpSync(EXT, top, { recursive: true, filter: (p) => !p.includes(`${path.sep}.git`) && !p.includes('node_modules') })
  const m = JSON.parse(fs.readFileSync(path.join(top, 'manifest.json'), 'utf8'))
  m.version = '9.9.9'
  fs.writeFileSync(path.join(top, 'manifest.json'), JSON.stringify(m, null, 2))
  fs.writeFileSync(path.join(top, 'NEW-IN-9.txt'), 'new file')
  execFileSync('zip', ['-qr', 'release.zip', path.basename(top)], { cwd: dir })
  return { zip: fs.readFileSync(path.join(dir, 'release.zip')), manifest: JSON.stringify(m), config: fs.readFileSync(path.join(top, 'updater/config.json')) }
}

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yco-test-'))
  const profile = path.join(tmp, 'profile')
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true })
  // Developer mode on, as with "Load unpacked"; otherwise Chrome disables
  // the extension the moment it reloads itself.
  fs.writeFileSync(path.join(profile, 'Default/Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }))
  const release = buildRelease(tmp)

  const ctx = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1366, height: 768 },
    colorScheme: 'dark',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  })
  const errors = []
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`)))
  await ctx.route(/i\.ytimg\.com/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="#8a7"/></svg>' }))
  await ctx.route(/youtube\.com/, (r) => {
    const u = new URL(r.request().url())
    if (u.pathname === '/results') return r.fulfill({ contentType: 'text/html', body: breakYouTube ? '<html><body>redesigned</body></html>' : dataPage(searchData(u.searchParams.get('search_query'))) })
    if (u.pathname.startsWith('/@fern-tv')) return r.fulfill({ contentType: 'text/html', body: dataPage(fernData) })
    if (u.pathname === '/watch') return r.fulfill({ contentType: 'text/html', body: '<html><body>watch</body></html>' })
    r.fulfill({ contentType: 'text/html', body: home })
  })
  let breakYouTube = false // makes YouTube's search results unreadable, to trip the health check
  await ctx.route(/reddit\.com|x\.com|tracker\.gg|example\.org/, (r) => {
    const u = new URL(r.request().url())
    r.fulfill({ contentType: 'text/html', body: `<html><head><title>${u.hostname}</title></head><body>${u.pathname}</body></html>` })
  })
  // Fake Canvas: its planner API as a signed-in browser gets it (with the "while(1);" guard),
  // or "unauthenticated" when the request carries no session cookie.
  const H = 36e5
  const plan = (type, id, title, dueIn, extra = {}) => ({
    context_type: 'Course', course_id: 7, plannable_id: id, plannable_type: type, new_activity: false,
    planner_override: null, plannable_date: new Date(Date.now() + dueIn * H).toISOString(), context_name: 'Chemistry',
    html_url: `/courses/7/${type}s/${id}`, plannable: { id, title, due_at: new Date(Date.now() + dueIn * H).toISOString(), points_possible: 10 },
    submissions: { submitted: false, excused: false, graded: false, late: false, missing: false, needs_grading: false, has_feedback: false, redo_request: false },
    ...extra,
  })
  const plannerItems = [
    plan('assignment', 1, 'Late lab report', -48, { submissions: { submitted: false, missing: true } }),
    plan('assignment', 2, 'Already handed in', 20, { submissions: { submitted: true } }),
    plan('quiz', 3, 'Reading quiz', 3),
    plan('assignment', 4, 'Problem set 7', 26),
    plan('assignment', 5, 'Far-off essay', 24 * 10),
    plan('planner_note', 6, 'Email Ms. Lee', 50, { submissions: false, context_type: null, context_name: null, html_url: '/api/v1/planner_notes/6' }),
    plan('assignment', 8, 'Ticked off in Canvas', 30, { planner_override: { marked_complete: true } }),
    plan('announcement', 9, 'Field trip forms', 5),
  ]
  // A profile whose cookie settings keep the sign-in off the extension's own requests:
  // only Canvas's own pages (same-origin) get through.
  let canvasBlocksExtension = false
  await ctx.route(/school\.instructure\.com/, async (r) => {
    const u = new URL(r.request().url())
    const headers = await r.request().allHeaders()
    const fromCanvasPage = (headers.referer || '').startsWith('https://school.instructure.com/')
    const cookie = canvasBlocksExtension && !fromCanvasPage ? '' : headers.cookie || ''
    if (!u.pathname.startsWith('/api/v1/planner/items')) return r.fulfill({ contentType: 'text/html', body: '<html><body>Canvas</body></html>' })
    const auth = (await r.request().allHeaders()).authorization || ''
    if (auth === 'Bearer test-token') return r.fulfill({ contentType: 'application/json', body: JSON.stringify(plannerItems) })
    if (!/_normandy_session=/.test(cookie)) return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ status: 'unauthenticated', errors: [{ message: 'user authorization required' }] }) })
    r.fulfill({ contentType: 'application/json', body: 'while(1);' + JSON.stringify(plannerItems) })
  })
  // Fake Spotify: sign-in (PKCE, checked like Spotify does), tokens that expire, the player.
  const spot = { challenge: '', access: '', refresh: '', playing: true, idle: false, premium: true, commands: [] }
  const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  await ctx.route(/accounts\.spotify\.com/, async (r) => {
    const u = new URL(r.request().url())
    if (u.pathname === '/authorize') {
      spot.challenge = u.searchParams.get('code_challenge')
      const back = `${u.searchParams.get('redirect_uri')}?code=c1&state=${u.searchParams.get('state')}`
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ back }) })
    }
    const form = new URLSearchParams(r.request().postData() || '')
    const grant = (access, refresh) => {
      Object.assign(spot, { access, refresh })
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ access_token: access, token_type: 'Bearer', scope: 'user-read-currently-playing', expires_in: 3600, refresh_token: refresh }) })
    }
    if (form.get('grant_type') === 'authorization_code') {
      const proof = b64url(require('crypto').createHash('sha256').update(form.get('code_verifier') || '').digest())
      if (form.get('code') !== 'c1' || proof !== spot.challenge) return r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grant"}' })
      return grant('a1', 'r1')
    }
    if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === spot.refresh) return grant(spot.access === 'a1' ? 'a2' : 'a3', spot.refresh === 'r1' ? 'r2' : 'r3')
    r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grant","error_description":"Invalid refresh token"}' })
  })
  await ctx.route(/api\.spotify\.com/, async (r) => {
    const u = new URL(r.request().url())
    const auth = (await r.request().allHeaders()).authorization || ''
    if (auth !== `Bearer ${spot.access}`) return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"status":401,"message":"The access token expired"}}' })
    if (u.pathname === '/v1/me/player/currently-playing') {
      if (spot.idle) return r.fulfill({ status: 204, body: '' })
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({
        timestamp: Date.now(), progress_ms: 61000, is_playing: spot.playing, currently_playing_type: 'track',
        item: { type: 'track', name: 'Redbone', uri: 'spotify:track:0wXuerDYiBnERgIpbb3JBR', duration_ms: 326933,
          artists: [{ name: 'Childish Gambino', type: 'artist' }], album: { name: 'Awaken, My Love!', images: [] } },
        actions: { disallows: { resuming: true } } }) })
    }
    spot.commands.push(`${r.request().method()} ${u.pathname}`)
    if (!spot.premium) return r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } }) })
    r.fulfill({ status: 204, body: '' })
  })
  await ctx.route(/google\.com|bing\.com/, (r) => r.fulfill({ contentType: 'text/html', body: '<html><head><title>Search</title></head><body>results</body></html>' }))
  await ctx.route(/api\.github\.com/, (r) => {
    const u = new URL(r.request().url())
    if (u.pathname.endsWith('/contents/manifest.json')) return r.fulfill({ contentType: 'application/json', body: release.manifest })
    if (u.pathname.endsWith('/contents/updater/config.json')) return r.fulfill({ contentType: 'application/json', body: release.config })
    if (u.pathname.endsWith('/commits')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify([{ commit: { message: 'Test release', author: { date: new Date().toISOString() } } }]) })
    if (u.pathname.includes('/zipball/')) return r.fulfill({ contentType: 'application/zip', body: release.zip })
    r.fulfill({ status: 404, body: '{}' })
  })

  let [sw] = ctx.serviceWorkers()
  if (!sw) sw = await ctx.waitForEvent('serviceworker')
  const id = new URL(sw.url()).host
  ok('extension id is fixed by the manifest key', id === EXPECTED_ID, id)
  await wait(800)
  const page = async (p) => {
    const pg = await ctx.newPage()
    await pg.goto(`chrome-extension://${id}/${p}`)
    return pg
  }

  /* hub & registration */
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'))
  ok('toolbar icon opens the hub, not a popup', !manifest.action.default_popup)
  const settings = await page('yash.html')
  await wait(800)
  ok('hub shows YouTube, and the paused Address bar group is gone', (await settings.locator('#groups .sec h2').allTextContents()).join('|') === 'Focus|YouTube|New tab' && !(await settings.locator('#address-bar').count()))
  ok('header is just the name, no logo', !(await settings.locator('.bar img').count()))
  ok('hub has a switch per feature plus one per group', (await settings.locator('.row > .switch, .all .switch').count()) === 8 + 3)
  const fish = await settings.evaluate(() => {
    const c = document.querySelector('.ocean')
    const px = c.getContext('2d').getImageData(1, c.height - 2, 1, 1).data
    return { clip: c.style.clipPath.startsWith('path(evenodd'), clicks: getComputedStyle(c).pointerEvents, corner: px[3] }
  })
  ok('hub fish: clipped to the empty space, never block clicks, no backdrop', fish.clip && fish.clicks === 'none' && fish.corner === 0, JSON.stringify(fish))
  const overlap = await settings.evaluate(() =>
    import('../core/negative-space.js').then(({ cells }) => {
      // Two padded boxes that overlap, like the sidebar's and the content's.
      const parts = cells([{ left: 0, right: 100, top: 0, bottom: 100 }, { left: 80, right: 300, top: 0, bottom: 200 }])
      const covering = (x, y) => parts.filter((c) => x > c.left && x < c.right && y > c.top && y < c.bottom).length
      return [covering(90, 50), covering(50, 50), covering(200, 150), covering(50, 150)]
    }),
  )
  ok('cut-outs that overlap still hide the fish (each spot covered once)', overlap.join() === '1,1,1,0', overlap.join())
  ok('groups start folded', (await settings.locator('#groups .sec.folded').count()) === 3 && !(await settings.isVisible('#youtube .group')))
  ok('folded groups say nothing when everything is on', (await settings.textContent('#youtube .count')) === '')
  await settings.click('#youtube .sec-toggle')
  await settings.click('#focus .sec-toggle')
  await wait(300)
  ok('the arrow opens a group', await settings.isVisible('#youtube .group'))
  const regs = await settings.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id))
  ok('content scripts registered per feature', regs.length === 4, regs.join(', '))
  // Flip the YouTube group off and on in quick bursts, as the "All" switch does.
  const burst = await settings.evaluate(async () => {
    const m = await import('../core/settings.js')
    const ids = ['youtube-gate', 'youtube-feeds', 'youtube-fresh-feed']
    for (let i = 0; i < 6; i++) await Promise.all(ids.map((id) => m.setEnabled(id, i % 2 === 1)))
    await new Promise((r) => setTimeout(r, 1500))
    return (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).sort()
  })
  ok('rapid switching leaves exactly the right scripts registered', burst.join() === regs.slice().sort().join(), burst.join(', '))

  /* gate */
  const yt = await ctx.newPage()
  await yt.goto('https://www.youtube.com/').catch(() => {})
  await wait(600)
  ok('youtube.com lands on the gate', yt.url().endsWith('/focus.html'), yt.url())
  await wait(1500)
  const spiders = await yt.evaluate(() => {
    const c = document.querySelector('.spiders')
    return c && { clip: c.style.clipPath.startsWith('path(evenodd'), clicks: getComputedStyle(c).pointerEvents, corner: c.getContext('2d').getImageData(1, 1, 1, 1).data[3] }
  })
  ok('gate spiders: clipped to the empty space, never block clicks, no backdrop', spiders && spiders.clip && spiders.clicks === 'none' && spiders.corner === 0, JSON.stringify(spiders))
  await shot(yt, 'gate')

  /* switching the gate off */
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', false)))
  await wait(800)
  await yt.goto('https://www.youtube.com/').catch(() => {})
  await wait(800)
  ok('gate switched off lets YouTube through', yt.url() === 'https://www.youtube.com/', yt.url())
  const regsOff = await settings.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id))
  ok('switched-off feature unregisters its scripts', !regsOff.some((s) => s.startsWith('gate:')))

  /* fresh feed + corner (gate off, so no pass needed) */
  await yt.goto('https://www.youtube.com/')
  await wait(2600)
  await yt.goto('https://www.youtube.com/')
  await wait(1800)
  const hidden = await yt.evaluate(() => document.querySelectorAll('[data-rh-passed]').length)
  ok('fresh feed hides videos seen on the last visit', hidden > 0, `${hidden} hidden`)
  const cornerClosed = await yt.evaluate(() => document.querySelector('yco-corner')?.hasAttribute('data-open'))
  await yt.mouse.move(120, 740)
  await wait(300)
  const cornerOpen = await yt.evaluate(() => document.querySelector('yco-corner')?.hasAttribute('data-open'))
  ok('corner panel hidden until hovered', cornerClosed === false && cornerOpen === true)
  await shot(yt, 'corner')

  /* cats / fern */
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'cats' }))
  await wait(1500)
  const cats = await sw.evaluate(async () => (await chrome.storage.local.get('feedCache')).feedCache?.cats?.items || [])
  ok('cats feed keeps only cat videos', cats.length > 0 && cats.every((v) => /cat|kitten/i.test(v.title)), `${cats.length} items`)
  ok('cats feed replaces the home grid', await yt.evaluate(() => document.documentElement.classList.contains('rh-themed') && !!document.querySelector('yco-feed')))
  await yt.mouse.move(800, 300)
  await wait(400)
  await shot(yt, 'cats')
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'fern' }))
  await wait(1200)
  const fern = await sw.evaluate(async () => (await chrome.storage.local.get('feedCache')).feedCache?.fern?.items || [])
  ok('fern feed reads the channel page', fern.length === 5 && fern[0].channel === 'Fern')
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'normal' }))

  ok('no status in the Focus header while the gate is off', !(await settings.isVisible('#focus .status')))
  const folded = await settings.evaluate(() => chrome.storage.local.get('hubCollapsed'))
  ok('open/folded state is remembered', folded.hubCollapsed?.youtube === false)

  /* address bar: paused, so it must leave history and Chrome's settings alone */
  const hist = (text) => settings.evaluate((t) => chrome.history.search({ text: t, startTime: 0, maxResults: 1000 }).then((r) => r.map((h) => h.url)), text)
  await yt.goto('https://www.google.com/search?q=male+turkey+name')
  await wait(800)
  await yt.goto('https://www.youtube.com/watch?v=abcdefghijk')
  await wait(1500)
  ok('paused: searches stay in history', (await hist('turkey')).length === 1)
  ok('paused: youtube pages stay in history', (await hist('abcdefghijk')).length === 1)
  const lv = await settings.evaluate(() => chrome.privacy.services.searchSuggestEnabled.get({}))
  ok("paused: Google's suggestions are left to Chrome", lv.levelOfControl !== 'controlled_by_this_extension', JSON.stringify(lv))
  const paused = await settings.evaluate(() => import('../core/settings.js').then((m) => m.enabledMap()))
  ok('paused: every address bar feature counts as off', !paused['forget-searches'] && !paused['site-pages'] && !paused['forget-pages'] && !paused['live-suggestions'])

  /* the gate shows up as YouTube itself */
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', true)))
  await wait(800)
  await yt.goto('https://www.youtube.com/feed/subscriptions').catch(() => {})
  await wait(800)
  ok('the gate presents itself as YouTube', (await yt.title()) === 'YouTube')
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', false)))
  await wait(600)

  /* gate back on, hub panels */
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', true)))
  await wait(900)
  ok('hub shows a panel under each enabled feature that has one', (await settings.locator('.panel:not([hidden])').count()) === 7)
  ok('gate status shows in the Focus header', (await settings.textContent('#focus .status-text')) === 'Guarding')
  await settings.setViewportSize({ width: 1366, height: 2200 })
  await wait(300)
  await shot(settings, 'hub')
  await settings.click('#youtube .all .switch')
  await wait(600)
  const ytOff = await settings.evaluate(() => import('../core/settings.js').then((m) => m.enabledMap()))
  ok('the group switch turns all of YouTube off', !ytOff['youtube-feeds'] && !ytOff['youtube-fresh-feed'] && ytOff['youtube-gate'])
  ok('a group says how many are on once some are off', (await settings.textContent('#youtube .count')) === '0 of 2 on')
  await settings.click('#youtube .all .switch')
  await wait(400)

  /* focus gate: every listed site, passes scoped to one site, school hours */
  await yt.goto('https://www.reddit.com/r/all').catch(() => {})
  await wait(1200)
  const redditGate = await yt.evaluate(() => ({ h: document.getElementById('headline')?.textContent, search: document.getElementById('row-search')?.hidden, title: document.title })).catch(() => ({}))
  ok('other listed sites land on the gate too', yt.url().endsWith('/focus.html') && redditGate.h === 'You were about to open reddit.com.', `${yt.url()} ${redditGate.h}`)
  ok('the gate takes the site’s name; YouTube-only search hidden elsewhere', redditGate.search === true && redditGate.title === 'reddit.com', JSON.stringify(redditGate))
  await yt.goto('https://twitter.com/home').catch(() => {})
  await wait(800)
  ok('aliases count as the site (twitter.com is x.com)', yt.url().endsWith('/focus.html'))
  await settings.evaluate(() => chrome.runtime.sendMessage({ type: 'grant-browse', minutes: 5, site: 'reddit.com' }))
  await wait(800)
  await yt.goto('https://www.reddit.com/r/all').catch(() => {})
  await wait(800)
  const onReddit = yt.url()
  await yt.goto('https://www.youtube.com/').catch(() => {})
  await wait(800)
  ok('a pass opens only the site it was taken for', onReddit === 'https://www.reddit.com/r/all' && yt.url().endsWith('/focus.html'), `${onReddit} / ${yt.url()}`)
  await settings.evaluate(() => chrome.runtime.sendMessage({ type: 'end-pass' }))
  await wait(800)
  await settings.evaluate(() => chrome.storage.local.set({ gateSites: ['youtube.com', 'x.com', 'reddit.com', 'tiktok.com', 'instagram.com', 'tracker.gg'] }))
  await wait(1200)
  await yt.goto('https://tracker.gg/valorant').catch(() => {})
  await wait(800)
  ok('a site added in the hub is guarded', yt.url().endsWith('/focus.html'), yt.url())
  await settings.evaluate(() => {
    const d = new Date()
    const away = (d.getDay() + 3) % 7 // a day that isn't today
    return chrome.storage.local.set({ gateHours: { on: true, days: [away], from: '00:00', to: '23:59' } })
  })
  await wait(1200)
  await yt.goto('https://tracker.gg/valorant').catch(() => {})
  await wait(800)
  ok('outside school hours sites open normally', yt.url() === 'https://tracker.gg/valorant', yt.url())
  await settings.evaluate(() => chrome.storage.local.set({ gateHours: { on: true, days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '23:59' } }))
  await wait(1500)
  ok('when school hours start, open tabs get the time-up screen and the gate', (await yt.url()).endsWith('/focus.html'), yt.url())
  await settings.evaluate(() => chrome.storage.local.set({ gateHours: { on: false } }))
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', false)))
  await wait(800)

  /* health: a feature says when YouTube changed under it */
  breakYouTube = true
  await settings.evaluate(() => chrome.storage.local.remove('feedCache'))
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'cats' }))
  await yt.goto('https://www.youtube.com/').catch(() => {})
  await wait(2500)
  const sick = await settings.evaluate(() => chrome.storage.local.get('health').then((h) => h.health || {}))
  ok('health: a feed that can’t read YouTube reports it', /cat feed/.test(sick['youtube-feeds']?.problem || ''), JSON.stringify(sick))
  await wait(600)
  const shown = await settings.evaluate(() => {
    const row = [...document.querySelectorAll('#youtube .feature')].find((f) => /Cats or Fern/.test(f.textContent))
    return { text: row?.querySelector('.health')?.hidden === false && row.querySelector('.health').textContent, dot: document.getElementById('youtube').classList.contains('unwell') }
  })
  ok('health: the hub shows it on that feature, with a dot on its group', /cat feed/.test(shown.text || '') && shown.dot, JSON.stringify(shown))
  breakYouTube = false
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'normal' }))
  await wait(300)
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'cats' }))
  await yt.goto('https://www.youtube.com/').catch(() => {})
  await wait(2500)
  const well = await settings.evaluate(() => chrome.storage.local.get('health').then((h) => h.health || {}))
  ok('health: it clears itself once things work again', !well['youtube-feeds'], JSON.stringify(well))
  await settings.evaluate(() => chrome.storage.local.set({ feedMode: 'normal' }))
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('youtube-gate', true)))
  await wait(600)

  /* Canvas to-do on the new tab */
  await settings.evaluate(() => chrome.history.addUrl({ url: 'https://school.instructure.com/courses/7' }))
  await settings.evaluate(() => chrome.storage.local.remove(['canvasDomain', 'canvasCache']))
  const readTodo = async () => {
    const t = await ctx.newPage()
    await t.goto('chrome://newtab/').catch(() => {})
    await wait(1500)
    const out = await t.evaluate(() => ({
      rows: [...document.querySelectorAll('.todo-row')].map((a) => [a.querySelector('.todo-title').textContent, a.querySelector('.todo-due').textContent, a.classList.contains('late'), a.href]),
      quiet: document.querySelector('.todo-quiet')?.textContent || '',
      clipped: document.querySelector('.creatures')?.style.clipPath.split('M').length > 2,
    }))
    await t.close()
    return out
  }
  const signedOut = await readTodo()
  const found = await settings.evaluate(() => chrome.storage.local.get('canvasDomain').then((s) => s.canvasDomain))
  ok('canvas: finds your school’s Canvas in history', found === 'school.instructure.com', found)
  ok('canvas: signed out, it says so instead of listing', !signedOut.rows.length && /Open Canvas/.test(signedOut.quiet), JSON.stringify(signedOut))
  // A token, for a Canvas where signing in isn't enough.
  await settings.evaluate(() => chrome.storage.local.set({ canvasToken: 'test-token' }).then(() => chrome.storage.local.remove('canvasCache')))
  const byToken = await readTodo()
  ok('canvas: an access token works too', byToken.rows.length === 4, JSON.stringify(byToken.rows.map((r) => r[0])))
  await settings.evaluate(() => chrome.storage.local.remove(['canvasToken', 'canvasCache']))
  // Signed in: Canvas's session cookie is SameSite=None (it has a _legacy_ twin for old browsers).
  await ctx.addCookies([{ name: '_normandy_session', value: 'x', domain: 'school.instructure.com', path: '/', secure: true, httpOnly: true, sameSite: 'None' }])
  const todoList = await readTodo()
  const titles = todoList.rows.map((r) => r[0]).join(' | ')
  ok('canvas: your browser’s Canvas session is enough (no token)', todoList.rows.length > 0, JSON.stringify(todoList))
  ok('canvas: late first, then soonest; done, far-off and non-work left out', titles === 'Late lab report | Reading quiz | Problem set 7 | Email Ms. Lee', titles)
  ok('canvas: late work is marked late, the rest say when', todoList.rows[0]?.[1] === 'late' && todoList.rows[0]?.[2] && todoList.rows[1]?.[1] === 'in 3h', JSON.stringify(todoList.rows.map((r) => r[1])))
  ok('canvas: each links into Canvas', todoList.rows[0]?.[3] === 'https://school.instructure.com/courses/7/assignments/1', todoList.rows[0]?.[3])
  ok('canvas: the creature swims around the list', todoList.clipped)
  // A profile that won't send the sign-in with the extension's requests: opening Canvas fills it in.
  canvasBlocksExtension = true
  await settings.evaluate(() => chrome.storage.local.remove('canvasCache'))
  const blocked = await readTodo()
  const canvasTab = await ctx.newPage()
  await canvasTab.goto('https://school.instructure.com/courses/7').catch(() => {})
  await wait(1500)
  await canvasTab.close()
  const fromPage = await settings.evaluate(() => chrome.storage.local.get('canvasCache').then((s) => s.canvasCache))
  const afterVisit = await readTodo()
  ok('canvas: where the extension can’t get through, it says to open Canvas', !blocked.rows.length && /Open Canvas/.test(blocked.quiet), JSON.stringify(blocked))
  ok('canvas: opening any Canvas page reads the list there', fromPage?.source === 'page' && fromPage.items.length === 4, JSON.stringify(fromPage && { source: fromPage.source, n: fromPage.items.length }))
  ok('canvas: and the new tab shows it, even though its own check is still turned away', afterVisit.rows.map((r) => r[0]).join(' | ') === titles, JSON.stringify(afterVisit.rows.map((r) => r[0])))
  canvasBlocksExtension = false
  // Signed out a moment ago, signed in now: the next new tab shouldn't still say signed out.
  await settings.evaluate(() => chrome.storage.local.set({ canvasCache: { domain: 'school.instructure.com', at: Date.now(), checked: Date.now(), source: 'direct', state: 'signed-out', items: [] } }))
  const justSignedIn = await readTodo()
  ok('canvas: a “signed out” answer isn’t kept once you sign in', justSignedIn.rows.length === 4, JSON.stringify(justSignedIn))
  await settings.evaluate(() => chrome.storage.local.set({ canvasDomain: 'canvas.myschool.edu' }))
  await wait(500)
  const own = await settings.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['canvas:own-domain'] }))[0]?.matches?.join() || '')
  ok('canvas: a school’s own Canvas address gets the page script too', own === 'https://canvas.myschool.edu/*', own)
  await settings.evaluate(() => chrome.storage.local.set({ canvasDomain: 'school.instructure.com' }))
  await wait(300)
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('canvas-todo', false)))
  const todoOff = await readTodo()
  ok('canvas: switched off, nothing in the corner', !todoOff.rows.length && !todoOff.quiet, JSON.stringify(todoOff))
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('canvas-todo', true)))
  await settings.evaluate(() => chrome.storage.local.set({ ntNext: 0 })) // the creature checks start from the first

  /* Spotify on the new tab */
  await settings.evaluate(() => chrome.storage.local.remove('spotify'))
  await settings.reload()
  await wait(1200)
  await settings.evaluate(() => document.querySelector('#new-tab .sec-toggle')?.click())
  await wait(300)
  const uri = await settings.textContent('[data-el=uri]')
  ok('spotify: the hub shows the exact redirect URI to give Spotify', uri === `https://${id}.chromiumapp.org/`, uri)
  // Chrome's sign-in window (launchWebAuthFlow) doesn't open under headless test runs, so it's
  // stood in for: the real authorize URL still goes to the fake Spotify, which keeps the PKCE
  // challenge and sends back where Spotify would redirect.
  await settings.evaluate(() => {
    Object.defineProperty(chrome.identity, 'launchWebAuthFlow', {
      configurable: true,
      value: async ({ url }) => (await (await fetch(url)).json()).back,
    })
  })
  await settings.fill('[aria-label="Spotify Client ID"]', '0123456789abcdef0123456789abcdef')
  await settings.click('[data-el=form] .btn-light')
  await wait(2500)
  const linked = await settings.evaluate(() => chrome.storage.local.get('spotify').then((s) => s.spotify || {}))
  ok('spotify: Connect signs in once (PKCE) and keeps a refresh token', linked.refresh === 'r1' && linked.access === 'a1', JSON.stringify({ refresh: linked.refresh }))
  ok('spotify: the hub then just says connected', (await settings.isVisible('[data-el=done]')) && !(await settings.isVisible('[data-el=setup]')))
  const readSong = async (act) => {
    const t = await ctx.newPage()
    await t.goto('chrome://newtab/').catch(() => {})
    await wait(1500)
    if (act) await act(t)
    const out = await t.evaluate(() => {
      const np = document.querySelector('.np')
      return { shown: !!np && !np.hidden, title: np?.querySelector('.np-title')?.textContent, by: np?.querySelector('.np-by')?.textContent, href: np?.querySelector('.np-text')?.getAttribute('href'), paused: np?.classList.contains('paused'), controls: !!np && !np.querySelector('.np-ctl')?.hidden }
    })
    await t.close()
    return out
  }
  const song = await readSong()
  ok('spotify: the new tab shows what’s playing', song.shown && song.title === 'Redbone' && song.by === 'Childish Gambino', JSON.stringify(song))
  ok('spotify: the song opens in the Spotify app', song.href === 'spotify:track:0wXuerDYiBnERgIpbb3JBR', song.href)
  await settings.evaluate(() => chrome.storage.local.get('spotify').then((s) => chrome.storage.local.set({ spotify: { ...s.spotify, expires: 0 } })))
  const renewed = await readSong()
  const afterRenew = await settings.evaluate(() => chrome.storage.local.get('spotify').then((s) => s.spotify))
  ok('spotify: an expired token renews by itself', renewed.shown && afterRenew.access === 'a2' && afterRenew.refresh === 'r2', JSON.stringify({ shown: renewed.shown, refresh: afterRenew.refresh }))
  spot.playing = false
  const songPaused = await readSong()
  ok('spotify: paused shows dimmed', songPaused.shown && songPaused.paused, JSON.stringify(songPaused))
  spot.playing = true
  spot.idle = true
  const idle = await readSong()
  ok('spotify: nothing playing, nothing shown', !idle.shown, JSON.stringify(idle))
  spot.idle = false
  await readSong(async (t) => {
    await t.hover('.np')
    await t.click('.np [data-c=next]')
    await wait(800)
  })
  ok('spotify: skip works from the new tab', spot.commands.includes('POST /v1/me/player/next'), spot.commands.join(', '))
  spot.premium = false
  const free = await readSong(async (t) => {
    await t.hover('.np')
    await t.click('.np [data-c=toggle]')
    await wait(800)
  })
  ok('spotify: without Premium the controls step aside', free.shown && !free.controls, JSON.stringify(free))
  spot.premium = true
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('spotify', false)))
  const spotOff = await readSong()
  ok('spotify: switched off, nothing in the corner', !spotOff.shown, JSON.stringify(spotOff))
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('spotify', true)))
  await settings.evaluate(() => chrome.storage.local.set({ ntNext: 0 }))

  /* new tab: rotating creatures and quiet shortcuts */
  const tabs = []
  for (let i = 0; i < 3; i++) {
    const t = await ctx.newPage()
    await t.goto('chrome://newtab/').catch(() => {})
    await wait(1200)
    tabs.push({ url: t.url(), creature: await t.evaluate(() => document.documentElement.dataset.creature).catch(() => null), page: t })
  }
  ok('new tab is replaced by ours', tabs[0].url.endsWith('/newtab.html'), tabs[0].url)
  ok('consecutive new tabs take turns', tabs.map((t) => t.creature).join() === 'sharks,spiders,whale-sharks', tabs.map((t) => t.creature).join())
  // Every creature draws something on its own, without errors.
  const drawn = {}
  for (let i = 0; i < 8; i++) {
    await settings.evaluate((n) => chrome.storage.local.set({ ntNext: n }), i)
    const c = await ctx.newPage()
    await c.goto('chrome://newtab/').catch(() => {})
    await wait(2500)
    drawn[await c.evaluate(() => document.documentElement.dataset.creature)] = await c.evaluate(() => {
      const cv = document.querySelector('.creatures')
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data
      let n = 0
      for (let k = 3; k < d.length; k += 16) if (d[k] > 0) n++
      return n
    })
    await c.close()
  }
  ok('every creature draws', ['sharks', 'spiders', 'whale-sharks', 'golden-orbs', 'bait-ball', 'manta-rays', 'orcas', 'koi-pond'].every((k) => drawn[k] > 20), JSON.stringify(drawn))
  // The pond and the pod behave: food scattered by a click gets eaten, orcas come up to breathe.
  const life = await settings.evaluate(async () => {
    const { OceanEngine } = await import('../vendor/ascii-sharks/ascii-sharks.js')
    const cv = document.createElement('canvas')
    cv.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:600px;pointer-events:none'
    document.body.append(cv)
    const pond = new OceanEngine(cv, [{ kind: 'koi', size: 0.7 }, { kind: 'koi', size: 0.6 }], { fish: 0, contain: true, pointer: false })
    pond.world.splash(450, 300)
    const scattered = pond.world.food.length
    for (let i = 0; i < 60 * 25; i++) pond.world.step(1 / 60)
    const left = pond.world.food.length
    pond.destroy()
    // Once the food is gone the koi spread out again instead of staying in one pile:
    // count pairs whose bodies overlap, 3 to 8 seconds after the last pellet.
    let piled = 0
    let samples = 0
    for (let trial = 0; trial < 3; trial++) {
      const koi = new OceanEngine(cv, [0.9, 0.82, 0.76, 0.7, 0.62, 0.56].map((size) => ({ kind: 'koi', size })), { fish: 0, contain: true, pointer: false })
      const w = koi.world
      for (let i = 0; i < 600; i++) w.step(1 / 60)
      w.splash(450, 300)
      for (let i = 0; w.food.length && i < 60 * 40; i++) w.step(1 / 60)
      for (let i = 0; i < 60 * 8; i++) {
        w.step(1 / 60)
        if (i < 60 * 3 || i % 15) continue
        const S = w.sharks
        for (let a = 0; a < S.length; a++)
          for (let b = a + 1; b < S.length; b++) {
            const lim = (S[a].length + S[b].length) * 0.09
            let hit = false
            for (let m = 0; m < 16 && !hit; m++)
              for (let n = 0; n < 16 && !hit; n++)
                hit = Math.hypot(S[a].nodes[m * 2] - S[b].nodes[n * 2], S[a].nodes[m * 2 + 1] - S[b].nodes[n * 2 + 1]) < lim
            if (hit) piled++
          }
        samples++
      }
      koi.destroy()
    }
    const pile = +(piled / samples).toFixed(2)
    const pod = new OceanEngine(cv, [{ kind: 'orca', size: 1 }, { kind: 'orca', size: 0.6 }], { contain: true, pointer: false })
    let breaths = 0
    for (let i = 0; i < 60 * 30; i++) {
      pod.world.step(1 / 60)
      breaths += pod.world.events.filter((e) => e.kind === 'breath').length
      pod.world.events.length = 0
    }
    pod.destroy()
    cv.remove()
    return { scattered, left, breaths, pile }
  })
  ok('koi pond: a click scatters food and the koi eat it', life.scattered >= 6 && life.left < life.scattered, JSON.stringify(life))
  ok('orcas surface to breathe', life.breaths >= 2, JSON.stringify(life))
  ok('koi pond: after eating, the koi spread out again (overlapping pairs of 15)', life.pile < 2.5, JSON.stringify(life))
  const nt = tabs[2].page
  const ntInfo = await nt.evaluate(() => {
    const c = document.querySelector('.creatures')
    return { transparent: c.getContext('2d').getImageData(1, 1, 1, 1).data[3] === 0, clicks: getComputedStyle(c).pointerEvents, links: document.querySelectorAll('.shortcuts a').length }
  })
  ok('creatures never block clicks and paint no backdrop', ntInfo.transparent && ntInfo.clicks === 'none', JSON.stringify(ntInfo))
  if (ntInfo.links) {
    const shown = () => nt.evaluate(() => getComputedStyle(document.querySelector('.shortcuts')).opacity)
    await nt.mouse.move(400, 100)
    await wait(400)
    const before = await shown()
    await nt.mouse.move(400, 740)
    await wait(400)
    const after = await shown()
    const clipped = await nt.evaluate(() => document.querySelector('.creatures').style.clipPath.split('M').length > 2)
    ok('shortcuts stay hidden until the mouse nears the bottom', before === '0' && after === '1', `${before} -> ${after}`)
    ok('while shown, creatures swim behind them', clipped)
  } else console.log('SKIP  no most-visited sites in this profile, shortcuts not shown')
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('newtab-creatures', false)))
  await wait(400)
  const blank = await ctx.newPage()
  await blank.goto('chrome://newtab/').catch(() => {})
  await wait(800)
  ok('creatures switched off: a plain page', !(await blank.evaluate(() => !!document.querySelector('.creatures'))))
  await settings.evaluate(() => import('../core/settings.js').then((m) => m.setEnabled('newtab-creatures', true)))
  for (const t of [...tabs.map((t) => t.page), blank]) await t.close()

  /* chrome theme status (not installed in this browser) */
  await settings.click('#updates .sec-toggle')
  await wait(400)
  ok('hub says when the Chrome theme isn’t installed', /Not installed/.test(await settings.textContent('#theme-row .row-desc')))

  /* updater */
  const upd = await page('updates.html')
  ok('updates page lives at …/updates.html', upd.url().endsWith('/updates.html'))
  await wait(1500)
  const msg = await upd.textContent('#message')
  ok('updater finds the newer version in the repo', /9\.9\.9/.test(msg), msg)
  await shot(upd, 'updates')
  const result = await upd.evaluate(async () => {
    const m = await import('./updater/updater.js')
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('ext', { create: true })
    // A stand-in for the real folder: same updater id, so it's accepted.
    const u = await dir.getDirectoryHandle('updater', { create: true })
    const w = await (await u.getFileHandle('config.json', { create: true })).createWritable()
    await w.write(JSON.stringify({ id: 'yash-chrome-optimizations' }))
    await w.close()
    const mf = await (await dir.getFileHandle('manifest.json', { create: true })).createWritable()
    await mf.write('{}')
    await mf.close()
    chrome.runtime.reload = () => {}
    await m.install(dir)
    const names = []
    for await (const [k] of dir.entries()) names.push(k)
    const man = JSON.parse(await (await (await dir.getFileHandle('manifest.json')).getFile()).text())
    let wrong = ''
    try {
      const other = await (await navigator.storage.getDirectory()).getDirectoryHandle('other', { create: true })
      await other.getFileHandle('manifest.json', { create: true })
      await m.install(other)
    } catch (e) {
      wrong = e.message
    }
    return { version: man.version, names, wrong }
  })
  ok('install writes the new version', result.version === '9.9.9')
  ok('install skips repo-only files', !result.names.includes('tests') && !result.names.includes('CLAUDE.md'), result.names.join(' '))
  ok('install refuses a folder holding another extension', /isn’t this extension|different extension/.test(result.wrong), result.wrong)

  /* quiet tabs (last: it closes everything idle, test pages included) */
  const q = await ctx.newPage()
  await q.goto(`chrome-extension://${id}/yash.html`)
  await wait(500)
  for (const u of ['https://example.org/a', 'https://example.org/b', 'https://example.org/b', 'https://example.org/pinned']) {
    const t = await ctx.newPage()
    await t.goto(u).catch(() => {})
  }
  await q.evaluate(async () => {
    const [pinned] = await chrome.tabs.query({ url: 'https://example.org/pinned' })
    await chrome.tabs.update(pinned.id, { pinned: true })
    await chrome.storage.local.set({ tabsIdleHours: 0.0003 }) // about a second, for the test
  })
  await wait(1500)
  await q.bringToFront()
  await wait(300)
  const tidied = await q.evaluate(() => chrome.runtime.sendMessage({ type: 'quiet-tabs-tidy' }))
  await wait(800)
  const afterTidy = await q.evaluate(async () => ({
    open: (await chrome.tabs.query({})).map((t) => t.url),
    parked: (await chrome.storage.local.get('parkedTabs')).parkedTabs.map((p) => p.url),
  }))
  ok('quiet tabs: duplicates merge (the two example.org/b tabs become one)', tidied.duplicates >= 1 && [...afterTidy.open, ...afterTidy.parked].filter((u) => u === 'https://example.org/b').length === 1, JSON.stringify(tidied))
  ok('quiet tabs: idle tabs close into the parked list', afterTidy.parked.includes('https://example.org/a') && afterTidy.parked.includes('https://example.org/b') && !afterTidy.open.includes('https://example.org/a'), JSON.stringify(afterTidy))
  ok('quiet tabs: pinned and current tabs are never touched', afterTidy.open.includes('https://example.org/pinned') && afterTidy.open.some((u) => u.endsWith('/yash.html')))
  await q.evaluate(() => import('../features/quiet-tabs/tabs.js').then((m) => m.restore('https://example.org/a')))
  await wait(800)
  const back = await q.evaluate(async () => ({
    open: (await chrome.tabs.query({})).map((t) => t.url),
    parked: (await chrome.storage.local.get('parkedTabs')).parkedTabs.map((p) => p.url),
  }))
  ok('quiet tabs: one click reopens a parked tab', back.open.includes('https://example.org/a') && !back.parked.includes('https://example.org/a'))
  const extra = await q.evaluate(async () => {
    const a = await chrome.tabs.create({ url: 'chrome://newtab/', active: false })
    const b = await chrome.tabs.create({ url: 'chrome://newtab/', active: false })
    await new Promise((r) => setTimeout(r, 1200))
    const ids = (await chrome.tabs.query({})).map((t) => t.id)
    return [a.id, b.id].filter((x) => ids.includes(x)).length
  })
  ok('quiet tabs: extra empty new tabs go', extra <= 1, `${extra} left`)

  ok('no page errors', errors.length === 0, errors.join(' | '))
  await ctx.close()

  /* chrome theme status with an out-of-date theme loaded beside the extension */
  {
    const themeCopy = path.join(tmp, 'theme-old')
    fs.cpSync(path.join(EXT, 'theme'), themeCopy, { recursive: true })
    const tm = JSON.parse(fs.readFileSync(path.join(themeCopy, 'manifest.json'), 'utf8'))
    tm.version = '1.0.0'
    fs.writeFileSync(path.join(themeCopy, 'manifest.json'), JSON.stringify(tm))
    const prof2 = path.join(tmp, 'profile2')
    fs.mkdirSync(path.join(prof2, 'Default'), { recursive: true })
    fs.writeFileSync(path.join(prof2, 'Default/Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }))
    const ctx2 = await chromium.launchPersistentContext(prof2, {
      headless: true,
      channel: 'chromium',
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${EXT},${themeCopy}`, `--load-extension=${EXT},${themeCopy}`],
    })
    let [sw2] = ctx2.serviceWorkers()
    if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker')
    const hub2 = await ctx2.newPage()
    await hub2.goto(`chrome-extension://${new URL(sw2.url()).host}/yash.html`)
    await wait(1200)
    const stale = await hub2.textContent('#theme-row .row-desc')
    const count = await hub2.textContent('#updates-count')
    ok('hub says when the Chrome theme needs its reload arrow', /1\.0\.0 is loaded/.test(stale) && /theme needs a reload/.test(count), `${stale} | ${count}`)
    const themeId = await hub2.evaluate(async () => (await chrome.management.getAll()).find((e) => e.type === 'theme').id)
    await hub2.evaluate((id) => chrome.management.setEnabled(id, false), themeId)
    await wait(800)
    const off = await hub2.textContent('#theme-row .row-desc')
    await hub2.click('#updates .sec-toggle')
    await wait(300)
    await hub2.click('#theme-row button')
    await wait(800)
    const backOn = await hub2.evaluate(async (id) => (await chrome.management.get(id)).enabled, themeId)
    ok('a switched-off theme is noticed, and one click switches it back on', /switched off/.test(off) && backOn, off)
    await ctx2.close()
  }
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
  process.exit(failed ? 1 : 0)
})()
