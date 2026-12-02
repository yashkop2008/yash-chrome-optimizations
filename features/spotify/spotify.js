// Spotify: what's playing, on any device (the Mac app, a phone, a speaker), read
// from Spotify's Web API. Connecting is one time: you make a free app on
// developer.spotify.com and paste its Client ID; the extension then signs in with
// the PKCE flow (no app secret, no password) and keeps a refresh token.
//
// Stored: spotify { clientId, access, refresh, expires, lost?, noControls? }.
// Only the background renews the token (accessToken), one renewal at a time, since
// Spotify may replace the refresh token each time; pages ask it with a message.

const KEY = 'spotify'
const SCOPES = 'user-read-currently-playing user-read-playback-state user-modify-playback-state'
const API = 'https://api.spotify.com/v1'

export const redirectUri = () => chrome.identity.getRedirectURL()

export async function state() {
  const { spotify = {} } = await chrome.storage.local.get(KEY)
  return spotify
}
async function save(patch) {
  await chrome.storage.local.set({ [KEY]: { ...(await state()), ...patch } })
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function token(form) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) {
    const e = new Error(data.error_description || data.error || `Spotify answered ${res.status}.`)
    e.code = data.error
    throw e
  }
  return {
    access: data.access_token,
    refresh: data.refresh_token || form.refresh_token,
    expires: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
  }
}

// From the hub: Spotify's sign-in page in a small window, then the code for tokens.
export async function connect(clientId) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const check = b64url(crypto.getRandomValues(new Uint8Array(12)))
  const url =
    'https://accounts.spotify.com/authorize?' +
    new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      scope: SCOPES,
      redirect_uri: redirectUri(),
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state: check,
    })
  const back = new URL(await chrome.identity.launchWebAuthFlow({ url, interactive: true }))
  const err = back.searchParams.get('error')
  if (err) throw new Error(err === 'access_denied' ? 'You said no on Spotify’s page.' : `Spotify said: ${err}.`)
  if (back.searchParams.get('state') !== check || !back.searchParams.get('code')) throw new Error('Spotify sent back something unexpected. Try again.')
  const t = await token({
    grant_type: 'authorization_code',
    code: back.searchParams.get('code'),
    redirect_uri: redirectUri(),
    client_id: clientId,
    code_verifier: verifier,
  })
  await chrome.storage.local.set({ [KEY]: { clientId, ...t } })
}

export async function disconnect() {
  const { clientId } = await state()
  await chrome.storage.local.set({ [KEY]: { clientId } })
}

// Background only: a token that works, renewing it when it's old (or Spotify refused it).
let renewing = null
export async function accessToken({ force = false } = {}) {
  const s = await state()
  if (!s.refresh) return null
  if (!force && s.access && Date.now() < s.expires) return s.access
  renewing ||= token({ grant_type: 'refresh_token', refresh_token: s.refresh, client_id: s.clientId })
    .then(async (t) => {
      await save({ ...t, lost: false })
      return t.access
    })
    .catch(async (e) => {
      // The connection was undone on Spotify's side: say so in the hub.
      if (e.code === 'invalid_grant' || e.code === 'invalid_client') await save({ access: null, refresh: null, lost: true })
      throw e
    })
    .finally(() => (renewing = null))
  return renewing
}

// Pages: a Web API call, with one retry on a fresh token if the old one was refused.
export async function api(method, path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await chrome.runtime.sendMessage({ type: 'spotify-token', force: attempt > 0 }).catch(() => null)
    if (!reply?.token) return { status: 0 }
    const res = await fetch(API + path, { method, headers: { Authorization: `Bearer ${reply.token}` } })
    if (res.status === 401 && attempt === 0) continue
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {}
    return { status: res.status, data }
  }
  return { status: 401 }
}

// null: not connected or can't tell right now. { idle: true }: nothing playing.
export async function nowPlaying() {
  const r = await api('GET', '/me/player/currently-playing?additional_types=track,episode')
  if (!r.status || r.status === 429 || r.status >= 500) return null
  if (r.status === 204 || (r.status === 200 && !r.data?.item)) return { idle: true }
  if (r.status !== 200) return null
  const it = r.data.item
  if (typeof it.name !== 'string') throw new Error('Spotify’s answer didn’t look like a song.')
  return {
    playing: !!r.data.is_playing,
    title: it.name,
    by: (it.artists || []).map((a) => a.name).join(', ') || it.show?.name || '',
    uri: it.uri || '',
    progress: r.data.progress_ms || 0,
    duration: it.duration_ms || 0,
  }
}

// Play, pause, next, previous. false when Spotify won't (controls need Premium).
const COMMANDS = { play: ['PUT', '/me/player/play'], pause: ['PUT', '/me/player/pause'], next: ['POST', '/me/player/next'], prev: ['POST', '/me/player/previous'] }
export async function command(name) {
  const r = await api(...COMMANDS[name])
  if (r.status === 403) {
    await save({ noControls: true })
    return false
  }
  return r.status >= 200 && r.status < 300
}
