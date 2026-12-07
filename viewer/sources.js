import { t, number, date } from './i18n.js'
// Reads games from the public APIs of Lichess and Chess.com, straight from the browser. Both send CORS headers.

export const speeds = {
  lichess: { bullet: t('speeds.bullet'), blitz: t('speeds.blitz'), rapid: t('speeds.rapid'), classical: t('speeds.classical'), daily: t('speeds.correspondence') },
  chesscom: { bullet: t('speeds.bullet'), blitz: t('speeds.blitz'), rapid: t('speeds.rapid'), daily: t('speeds.daily') }
}

// An error to show in the import dialog. file is true when importing a PGN file is the way around it.
// partial holds the games read before Chess.com stopped answering, as { text, count }, so they can still be imported.
export class ImportError extends Error {
  constructor(message, { file = true, partial = null } = {}) {
    super(message)
    this.name = 'ImportError'
    this.file = file
    this.partial = partial
  }
}

const lichessPerfs = { bullet: ['ultraBullet', 'bullet'], blitz: ['blitz'], rapid: ['rapid'], classical: ['classical'], daily: ['correspondence'] }

// Seconds to wait before asking Chess.com again after it answers 429 Too Many Requests.
const retries = [2, 5, 10]

// Lichess streams the games as PGN, newest first. Without a token it sends about 20 games a second.
// After a 429 Lichess wants a full minute of rest, so there is no retry here.
export async function fetchLichess(username, { max, speeds: chosen, signal, onProgress }) {
  const url = new URL(`https://lichess.org/api/games/user/${encodeURIComponent(username)}`)
  url.searchParams.set('max', max)
  url.searchParams.set('perfType', chosen.flatMap(speed => lichessPerfs[speed]).join(','))
  url.searchParams.set('clocks', 'false')
  url.searchParams.set('evals', 'false')
  url.searchParams.set('opening', 'false')
  const response = await request(url, { headers: { Accept: 'application/x-chess-pgn' }, signal }, 'Lichess')
  if (response.status === 404) throw new ImportError(t('import.playerMissing', { site: "Lichess", username }), { file: false })
  check(response, 'Lichess')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let count = 0
  let from = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
      for (let at = text.indexOf('[Event ', from); at >= 0; at = text.indexOf('[Event ', at + 1)) {
        count++
        from = at + 1
      }
      onProgress?.(t('import.fetching', { count: number(count), max: number(max) }))
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new ImportError(t('import.connectionBroke', { count: number(count) }))
  }
  return text + decoder.decode()
}

// Chess.com keeps games in one archive per month. Read the months newest first until there are enough games.
// The requests go one after the other, as Chess.com asks, and a 429 is tried again a few times after a pause.
export async function fetchChessCom(username, { max, speeds: chosen, signal, onProgress }) {
  const name = username.trim().toLowerCase()
  const response = await chessCom(`https://api.chess.com/pub/player/${encodeURIComponent(name)}/games/archives`, { signal, onProgress })
  if (response.status === 404) throw new ImportError(t('import.playerMissing', { site: "Chess.com", username }), { file: false })
  check(response, 'Chess.com')
  const { archives = [] } = await response.json()
  const pgns = []
  for (const url of [...archives].reverse()) {
    const [year, month] = url.split('/').slice(-2)
    const when = date(new Date(Date.UTC(Number(year), Number(month) - 1)), { month: 'long', year: 'numeric', timeZone: 'UTC' })
    onProgress?.(t('import.readingMonth', { when, count: number(pgns.length), max: number(max) }))
    let games
    try {
      const archive = await chessCom(url, { signal, onProgress })
      check(archive, 'Chess.com')
      games = (await archive.json()).games ?? []
    } catch (error) {
      if (error.name === 'AbortError' || !pgns.length) throw error
      throw new ImportError(t('import.monthFailed', { when, count: number(pgns.length), max: number(max) }), {
        partial: { text: pgns.join('\n\n'), count: pgns.length }
      })
    }
    const list = games
      .filter(game => game.rules === 'chess' && game.pgn && chosen.includes(game.time_class))
      .sort((a, b) => b.end_time - a.end_time)
    for (const game of list) {
      if (pgns.length >= max) break
      pgns.push(game.pgn)
    }
    if (pgns.length >= max) break
  }
  return pgns.join('\n\n')
}

async function chessCom(url, { signal, onProgress }) {
  for (let attempt = 0; ; attempt++) {
    const response = await request(url, { signal }, 'Chess.com')
    if (response.status !== 429 || attempt === retries.length) return response
    onProgress?.(t('import.retry', { seconds: number(retries[attempt]) }))
    await wait(retries[attempt] * 1000, signal)
  }
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new DOMException('Stopped', 'AbortError'))
    }, { once: true })
  })
}

// A failed fetch is a network error, or a block: an answer without CORS headers looks the same to the page.
async function request(url, init, site) {
  try {
    return await fetch(url, init)
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new ImportError(t('import.networkError', { site }))
  }
}

function check(response, site) {
  if (response.status === 429) throw new ImportError(t('import.rateLimit', { site }))
  if (response.status === 403) throw new ImportError(t('import.forbidden', { site }))
  if (!response.ok) throw new ImportError(t('import.httpError', { site, status: response.status }))
}
