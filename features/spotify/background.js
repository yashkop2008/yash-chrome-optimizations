// Spotify: pages ask here for a token, so renewing it happens in one place, once.
import { isEnabled } from '../../core/settings.js'
import { accessToken } from './spotify.js'

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'spotify-token') return
  ;(async () => ((await isEnabled('spotify')) ? accessToken({ force: !!msg.force }) : null))().then(
    (token) => reply({ token }),
    (e) => reply({ error: e.message }),
  )
  return true
})
