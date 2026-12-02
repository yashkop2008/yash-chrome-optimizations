// Hub panel: connect Spotify once (a free app on developer.spotify.com and its
// Client ID), or see that it's connected and disconnect.
import { state, connect, disconnect, redirectUri } from './spotify.js'

export async function mount(box) {
  box.innerHTML = `
    <div data-el="setup">
      <div class="prow">
        <div class="prow-text">
          <div class="prow-title">Connect once</div>
          <div class="prow-desc">On <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">developer.spotify.com</a>: Create app, add the redirect URI below, tick Web API, Save. Then paste the app’s Client ID here.</div>
        </div>
      </div>
      <div class="prow">
        <div class="prow-text"><div class="prow-title">Redirect URI</div></div>
        <div class="copy">
          <code class="mono uri" data-el="uri"></code>
          <button class="btn-ghost" type="button" data-el="copy">Copy</button>
        </div>
      </div>
      <form class="add" data-el="form" autocomplete="off">
        <input class="field mono" data-el="id" placeholder="Client ID" spellcheck="false" aria-label="Spotify Client ID" />
        <button class="btn-light" type="submit">Connect</button>
      </form>
    </div>
    <div class="prow" data-el="done" hidden>
      <div class="prow-text">
        <div class="prow-title">Connected</div>
        <div class="prow-desc" data-el="done-desc">Shows on the new tab while something’s playing.</div>
      </div>
      <button class="btn-ghost" type="button" data-el="off">Disconnect</button>
    </div>
    <p class="health" data-el="msg" hidden></p>`
  const el = Object.fromEntries([...box.querySelectorAll('[data-el]')].map((n) => [n.dataset.el, n]))
  el.uri.textContent = redirectUri()

  const say = (text) => {
    el.msg.hidden = !text
    el.msg.textContent = text || ''
  }
  async function render() {
    const s = await state()
    el.setup.hidden = !!s.refresh
    el.done.hidden = !s.refresh
    if (s.clientId && document.activeElement !== el.id) el.id.value = s.clientId
    el['done-desc'].textContent = s.noControls
      ? 'Shows on the new tab while something’s playing. Play and skip need Spotify Premium.'
      : 'Shows on the new tab while something’s playing.'
    if (s.lost) say('Spotify ended the connection. Connect again.')
  }

  el.copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(redirectUri()).catch(() => {})
    el.copy.textContent = 'Copied'
    setTimeout(() => (el.copy.textContent = 'Copy'), 1500)
  })
  el.form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const id = el.id.value.trim()
    if (!/^[0-9a-f]{32}$/i.test(id)) return say('That doesn’t look like a Client ID: 32 letters and numbers, from your app’s Settings.')
    say('')
    try {
      await connect(id)
    } catch (err) {
      say(/redirect/i.test(err.message) ? 'Spotify doesn’t know this redirect URI. Add it to your app exactly as shown, then try again.' : err.message)
    }
  })
  el.off.addEventListener('click', () => disconnect())
  chrome.storage.onChanged.addListener((c) => 'spotify' in c && render())
  render()
}
