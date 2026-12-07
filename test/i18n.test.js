import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createI18n, detectLocale, resolveLocale, locales, raw, translatePage } from '../viewer/i18n.js'
import english from '../viewer/locales/en.js'
import { parsePgn, gamesOf } from '../viewer/pgn.js'
import { buildRepertoire } from '../viewer/repertoire.js'
import { formatScore, judge, MATE } from '../viewer/engine.js'
import { fetchLichess, fetchChessCom, ImportError } from '../viewer/sources.js'

// Synthetic messages exercise reordering and additional plural categories.
const catalogs = {
  ...locales,
  xx: { name: 'Test', format: 'de-DE', messages: { 'count.games': { one: 'ONE {count}', other: 'OTHER {count}' }, 'common.after': '{moves} BEFORE' } },
  yy: { name: 'Plural test', format: 'ru-RU', messages: { 'count.games': { one: 'one {count}', few: 'few {count}', many: 'many {count}', other: 'other {count}' } } }
}
const en = createI18n()
const xx = createI18n('xx', catalogs)

test('locale resolution handles regions, case and unsupported languages', () => {
  assert.equal(resolveLocale('EN_us'), 'en')
  assert.equal(resolveLocale('xx-XX', catalogs), 'xx')
  assert.equal(resolveLocale('it-IT'), 'it')
  assert.equal(resolveLocale('fr-CA'), 'fr')
  assert.equal(resolveLocale('es-MX'), 'es')
  assert.equal(resolveLocale('de-AT'), 'de')
  assert.equal(resolveLocale('zz-ZZ'), null)
  assert.equal(resolveLocale(null), null)
  assert.equal(createI18n('unknown').locale, 'en')
})

test('language priority is URL, saved preference, browser, then English', () => {
  const storage = { getItem: () => 'xx' }
  assert.equal(detectLocale({ search: '?lang=en', storage, languages: ['yy'] }, catalogs), 'en')
  assert.equal(detectLocale({ search: '?lang=invalid', storage, languages: ['yy'] }, catalogs), 'xx')
  assert.equal(detectLocale({ languages: ['unsupported', 'xx-XX', 'en'] }, catalogs), 'xx')
  assert.equal(detectLocale({ languages: ['it-IT'] }), 'it')
  assert.equal(detectLocale({ languages: ['zz-ZZ'] }), 'en')
  assert.equal(detectLocale({ storage: { getItem() { throw new Error('Storage disabled') } }, languages: ['xx'] }, catalogs), 'xx')
  assert.equal(detectLocale(), 'en')
})

test('English plurals cover zero, one, many and numeric interpolation', () => {
  assert.equal(en.t('count.games', { count: 0 }), '0 games')
  assert.equal(en.t('count.games', { count: 1 }), '1 game')
  assert.equal(en.t('count.games', { count: 1000 }), '1,000 games')
  assert.equal(en.t('import.partial', { count: 1 }), 'Import the game read so far')
  assert.equal(en.t('import.partial', { count: 2 }), 'Import the 2 games read so far')
  assert.equal(en.t('analysis.threads', { used: 1, count: 1 }), '1 of 1 thread')
})

test('translations can reorder named parameters and use locale plural rules', () => {
  assert.equal(xx.t('common.after', { moves: '1. e4' }), '1. e4 BEFORE')
  assert.equal(xx.t('count.games', { count: 1000 }), 'OTHER 1.000')
  const plural = createI18n('yy', catalogs)
  assert.equal(plural.t('count.games', { count: 1 }), 'one 1')
  assert.equal(plural.t('count.games', { count: 2 }), 'few 2')
  assert.equal(plural.t('count.games', { count: 5 }), 'many 5')
})

test('missing messages fall back to English using English grammar', () => {
  assert.equal(xx.t('common.start'), 'Start')
  // In Russian 21 is "one", but the English fallback must still say "moves".
  assert.equal(createI18n('yy', catalogs).t('count.moves', { count: 21 }), '21 moves')
  assert.equal(xx.t('unknown.key'), 'unknown.key')
  assert.equal(en.t('common.after'), 'after {moves}')
  assert.equal(en.t('common.after', { moves: '{count}' }), 'after {count}')
})

test('number, decimal, percentage, list and date formatting follow the locale', () => {
  assert.equal(en.number(12345), '12,345')
  assert.equal(xx.number(12345), '12.345')
  assert.equal(en.decimal(1.5, 2), '1.50')
  assert.equal(xx.decimal(1.5, 2), '1,50')
  assert.equal(en.percent(1, 3), '33%')
  assert.equal(en.percent(0, 0), '0%')
  assert.equal(xx.percent(1, 3), new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 0 }).format(1 / 3))
  assert.equal(en.list(['inaccuracies', 'mistakes', 'blunders']), 'inaccuracies, mistakes, or blunders')
  assert.equal(en.date(new Date('2026-12-01T00:00:00Z'), { month: 'long', year: 'numeric', timeZone: 'UTC' }), 'December 2026')
  assert.equal(xx.date(new Date('2026-12-01T00:00:00Z'), { month: 'long', year: 'numeric', timeZone: 'UTC' }), 'Dezember 2026')
})

test('rich translations escape untrusted parameters and preserve trusted links', () => {
  assert.equal(en.html('analysis.bestMove', { move: '<img src=x onerror="bad()">' }), 'Best move <b>&lt;img src=x onerror=&quot;bad()&quot;&gt;</b>')
  assert.equal(en.t('common.after', { moves: '<b>e4</b>' }), 'after <b>e4</b>')
  assert.equal(en.html('about.gamesSource', { source: raw('<a href="https://example.com">Games</a>'), sourceNote: '' }), 'Games from <a href="https://example.com">Games</a>')
  assert.equal(en.html('common.after', { moves: "<>&\"'" }), 'after &lt;&gt;&amp;&quot;&#39;')
})

test('DOM translation covers text, metadata and accessibility attributes', () => {
  const makeElement = attributes => ({
    attributes, dataset: { i18n: attributes['data-i18n'], i18nHtml: attributes['data-i18n-html'], i18nAttrs: attributes['data-i18n-attrs'] },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name) },
    getAttribute(name) { return this.attributes[name] ?? null },
    setAttribute(name, value) { this.attributes[name] = value }
  })
  const text = makeElement({ 'data-i18n': 'count.games', 'data-i18n-params': '{"count":1000}' })
  const html = makeElement({ 'data-i18n-html': 'import.dropFiles' })
  const input = makeElement({ 'data-i18n-attrs': 'placeholder:search.masterPlaceholder;aria-label:search.masterPlaceholder' })
  const meta = makeElement({ 'data-i18n-attrs': 'content:meta.masterDescription' })
  translatePage({ querySelectorAll: () => [text, html, input, meta] })
  assert.equal(text.textContent, '1,000 games')
  assert.equal(html.innerHTML, '<b>Choose PGN files</b> or drop them here')
  assert.equal(input.attributes.placeholder, 'Search openings')
  assert.equal(input.attributes['aria-label'], 'Search openings')
  assert.equal(meta.attributes.content, english['meta.masterDescription'])
})

test('every statically referenced message exists in the source catalog', async () => {
  const files = (await readdir(new URL('../viewer/', import.meta.url))).filter(name => /\.(js|html)$/.test(name))
  let references = 0
  for (const name of files) {
    const source = await readFile(new URL('../viewer/' + name, import.meta.url), 'utf8')
    for (const match of source.matchAll(/\b(?:t|html)\(['"]([^'"]+)['"]/g)) {
      assert.ok(Object.hasOwn(english, match[1]), `${name}: missing ${match[1]}`)
      references++
    }
    for (const match of source.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)) assert.ok(Object.hasOwn(english, match[1]), `${name}: missing ${match[1]}`)
    for (const match of source.matchAll(/data-i18n-attrs="([^"]+)"/g)) {
      for (const entry of match[1].split(';')) assert.ok(Object.hasOwn(english, entry.split(':')[1]), `${name}: missing ${entry}`)
    }
    // Translated text must never be used as a DOM identifier or API value.
    assert.doesNotMatch(source, /(?:\$|setupList)\(t\(/, `${name}: translated DOM identifier`)
  }
  assert.ok(references > 100)
  for (const theme of ['system', 'light', 'dark']) assert.ok(english[`theme.${theme}`])
  for (const quality of ['inaccuracy', 'mistake', 'blunder']) assert.ok(english[`quality.${quality}Plural`])
})

test('registered catalogs use valid keys, plural forms and named placeholders', () => {
  const placeholders = value => new Set([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]))
  for (const [locale, { messages }] of Object.entries(locales)) {
    for (const [key, value] of Object.entries(messages)) {
      assert.ok(Object.hasOwn(english, key), `${locale}: unknown key ${key}`)
      const forms = typeof value === 'string' ? [value] : Object.values(value)
      if (typeof value !== 'string') assert.equal(typeof value.other, 'string', `${key}: missing other form`)
      const reference = typeof english[key] === 'string' ? english[key] : Object.values(english[key]).join(' ')
      for (const text of forms) {
        assert.equal(typeof text, 'string')
        for (const parameter of placeholders(text)) assert.ok(placeholders(reference).has(parameter), `${locale}/${key}: unknown parameter ${parameter}`)
        assert.doesNotMatch(text, /\$\{/, `${key}: JS interpolation in catalog`)
      }
    }
  }
})

test('PGN parsing, repertoire identifiers and Stockfish judgements stay unchanged', () => {
  const parsed = parsePgn('[White "Tester"]\n[Black "Opponent"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0')
  const { games } = gamesOf(parsed, ['Tester'], 'file')
  const tree = buildRepertoire(games, { plies: 4, openings: {} })
  assert.equal(tree.nodes.length, 5)
  assert.equal(tree.root.label, 'Start')
  assert.equal(tree.root.out[0].san, 'e4')
  assert.equal(tree.paths.length, 1)
  assert.equal(formatScore(125), '+1.25')
  assert.equal(formatScore(-125), '−1.25')
  assert.equal(formatScore(0), '0.00')
  assert.equal(formatScore(MATE), 'Checkmate')
  assert.equal(judge('w', 'e2e4', { cp: 10, best: 'e2e4' }, { cp: 0 }).quality, 'best')
})

test('API errors are translated messages and retain import recovery metadata', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ status: 404, ok: false }))
  await assert.rejects(fetchLichess('Tester', { max: 25, speeds: ['blitz'] }), error => error instanceof ImportError && error.message === 'Lichess has no player called “Tester”.' && error.file === false)
  await assert.rejects(fetchChessCom('Tester', { max: 25, speeds: ['blitz'] }), error => error instanceof ImportError && error.message === 'Chess.com has no player called “Tester”.')
})


for (const [locale, { messages }] of Object.entries(locales).filter(([locale]) => locale !== 'en')) {
  test(`${locale} catalog is complete and preserves all named parameters and HTML structure`, () => {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(english).sort())
    const parameters = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort()
    const tags = text => text.match(/<[^>]*>/g) ?? []
    const compare = (translated, source, key) => {
      assert.equal(typeof translated, 'string', key)
      assert.ok(translated.trim().length, key)
      assert.deepEqual(parameters(translated), parameters(source), key)
      assert.deepEqual(tags(translated), tags(source), key)
    }
    for (const [key, source] of Object.entries(english)) {
      const translated = messages[key]
      if (typeof source === 'string') compare(translated, source, key)
      else {
        for (const [form, text] of Object.entries(source)) compare(translated[form], text, `${key}.${form}`)
      }
    }
  })
}

test('Italian messages, plurals, formats and explicit selection work', () => {
  const it = createI18n('it-IT')
  assert.equal(it.locale, 'it')
  assert.equal(it.t('common.startingPosition'), 'Posizione iniziale')
  assert.equal(it.t('count.games', { count: 0 }), '0 partite')
  assert.equal(it.t('count.games', { count: 1 }), '1 partita')
  assert.equal(it.t('count.games', { count: 2 }), '2 partite')
  assert.equal(it.t('quality.blunder'), 'Errore grave')
  assert.equal(it.t('families.A'), 'Aperture di fianco')
  assert.equal(it.t('speeds.rapid'), 'Rapid')
  assert.equal(it.t('results.gameWon'), 'Vinta')
  assert.equal(it.t('results.won'), 'Vinte')
  assert.equal(it.t('games.moreGames', { count: 1 }), 'e un’altra')
  assert.equal(it.t('games.moreGames', { count: 3 }), 'e altre 3')
  assert.equal(it.t('games.moreNames', { names: 'A, B', count: 1 }), 'A, B e un altro')
  assert.equal(it.t('analysis.progress', { engine: 'Stockfish', count: 1, done: 1, total: 20 }), 'Stockfish · 1 posizione su 20')
  assert.equal(it.t('import.partial', { count: 1 }), 'Importa la partita letta finora')
  assert.equal(it.t('import.partial', { count: 2 }), 'Importa le 2 partite lette finora')
  assert.equal(it.number(12345), '12.345')
  assert.equal(it.decimal(1.25, 2), '1,25')
  assert.equal(it.date(new Date('2026-12-01T00:00:00Z'), { month: 'long', year: 'numeric', timeZone: 'UTC' }), 'dicembre 2026')
  assert.equal(it.list(['imprecisioni', 'errori', 'errori gravi']), 'imprecisioni, errori o errori gravi')
  assert.equal(it.html('analysis.bestMove', { move: '<img>' }), 'Mossa migliore <b>&lt;img&gt;</b>')
  assert.equal(detectLocale({ search: '?lang=it', languages: ['en'] }), 'it')
  assert.equal(detectLocale({ search: '?lang=en', languages: ['it-IT'] }), 'en')
})


const newLocaleCases = [
  {
    locale: 'fr', region: 'fr-CA', start: 'Position initiale', zero: '0 partie', one: '1 partie', two: '2 parties',
    number: '12\u202f345', month: 'décembre 2026', mate: 'Échec et mat', partial: 'Importer les 2 parties déjà lues',
    bestMove: 'Meilleur coup <b>&lt;img&gt;</b>', familyB: 'Débuts semi-ouverts', daily: 'Différé', gameWon: 'Gagnée',
    onePawn: 'perd 1,5 pion', twoPawns: 'perd 2,0 pions', zeroReading: 'Lecture de mai 2026 depuis Chess.com… 0 partie sur 100',
    moreOne: 'et une autre', noColorMistakes: 'Vos 10 premiers coups avec les Blancs sont sans imprécisions, erreurs ou gaffes.'
  },
  {
    locale: 'es', region: 'es-MX', start: 'Posición inicial', zero: '0 partidas', one: '1 partida', two: '2 partidas',
    number: '12.345', month: 'diciembre de 2026', mate: 'Jaque mate', partial: 'Importar las 2 partidas leídas hasta ahora',
    bestMove: 'Mejor jugada <b>&lt;img&gt;</b>', familyB: 'Aperturas semiabiertas', daily: 'Diario', gameWon: 'Ganada',
    onePawn: 'pierde 1,0 peón', twoPawns: 'pierde 1,5 peones', zeroReading: 'Leyendo mayo de 2026 de Chess.com… 0 de 100 partidas',
    moreOne: 'y una más', noColorMistakes: 'No hay imprecisiones, errores o errores graves en tus primeras 10 jugadas con blancas.'
  },
  {
    locale: 'de', region: 'de-AT', start: 'Ausgangsstellung', zero: '0 Partien', one: '1 Partie', two: '2 Partien',
    number: '12.345', month: 'Dezember 2026', mate: 'Schachmatt', partial: 'Die bisher gelesenen 2 Partien importieren',
    bestMove: 'Bester Zug <b>&lt;img&gt;</b>', familyB: 'Halboffene Spiele', daily: 'Täglich', gameWon: 'Gewonnen',
    onePawn: 'verliert 1,0 Bauern', twoPawns: 'verliert 2,0 Bauern', zeroReading: 'Mai 2026 wird von Chess.com gelesen… 0 von 100 Partien',
    moreOne: 'und eine weitere', noColorMistakes: 'Deine ersten 10 Züge mit Weiß blieben ohne Ungenauigkeiten, Fehler oder grobe Fehler.'
  }
]
for (const expected of newLocaleCases) {
  test(`${expected.locale} messages, regional detection, plural rules and formatting work`, () => {
    const translated = createI18n(expected.region)
    assert.equal(translated.locale, expected.locale)
    assert.equal(translated.t('common.startingPosition'), expected.start)
    assert.equal(translated.t('count.games', { count: 0 }), expected.zero)
    assert.equal(translated.t('count.games', { count: 1 }), expected.one)
    assert.equal(translated.t('count.games', { count: 2 }), expected.two)
    assert.equal(translated.number(12345), expected.number)
    assert.equal(translated.decimal(1.25, 2), '1,25')
    assert.equal(translated.date(new Date('2026-12-01T00:00:00Z'), { month: 'long', year: 'numeric', timeZone: 'UTC' }), expected.month)
    assert.equal(translated.t('analysis.checkmate'), expected.mate)
    assert.equal(translated.t('import.partial', { count: 2 }), expected.partial)
    assert.equal(translated.html('analysis.bestMove', { move: '<img>' }), expected.bestMove)
    assert.equal(translated.t('families.B'), expected.familyB)
    assert.equal(translated.t('speeds.daily'), expected.daily)
    assert.equal(translated.t('results.gameWon'), expected.gameWon)
    const lowPawns = expected.locale === 'fr' ? 1.5 : 1.0
    const highPawns = expected.locale === 'es' ? 1.5 : 2.0
    assert.equal(translated.t('analysis.losesPawns', { count: lowPawns, pawns: translated.decimal(lowPawns, 1) }), expected.onePawn)
    assert.equal(translated.t('analysis.losesPawns', { count: highPawns, pawns: translated.decimal(highPawns, 1) }), expected.twoPawns)
    const may = translated.date(new Date('2026-05-01T00:00:00Z'), { month: 'long', year: 'numeric', timeZone: 'UTC' })
    assert.equal(translated.t('import.readingMonth', { when: may, count: 0, max: 100 }), expected.zeroReading)
    assert.equal(translated.t('games.moreGames', { count: 1 }), expected.moreOne)
    const qualities = translated.list([translated.t('quality.inaccuracies'), translated.t('quality.mistakes'), translated.t('quality.blunders')])
    assert.equal(translated.t('games.noColorMistakes', { qualities, moves: 10, color: translated.t('games.white') }), expected.noColorMistakes)
    assert.equal(detectLocale({ languages: [expected.region, 'en'] }), expected.locale)
    assert.equal(detectLocale({ search: `?lang=${expected.locale}`, languages: ['en'] }), expected.locale)
    assert.equal(detectLocale({ search: '?lang=en', languages: [expected.region] }), 'en')
    assert.equal(detectLocale({ storage: { getItem: () => expected.locale }, languages: ['en'] }), expected.locale)
  })
}

test('reviewed summaries and single-position analysis use the correct singular', () => {
  const expected = {
    en: { positions: '1 position', games: '1 game', complete: '1 position analyzed · depth 16', pawn: 'loses 1.0 pawn' },
    it: { positions: '1 posizione', games: '1 partita', complete: '1 posizione analizzata · profondità 16', pawn: 'perde 1,0 pedone' },
    fr: { positions: '1 position', games: '1 partie', complete: '1 position analysée · profondeur 16', pawn: 'perd 1,0 pion' },
    es: { positions: '1 posición', games: '1 partida', complete: '1 posición analizada · profundidad 16', pawn: 'pierde 1,0 peón' },
    de: { positions: '1 Stellung', games: '1 Partie', complete: '1 Stellung analysiert · Tiefe 16', pawn: 'verliert 1,0 Bauern' }
  }
  for (const [locale, text] of Object.entries(expected)) {
    const translated = createI18n(locale)
    assert.equal(translated.t('master.summary', { positions: translated.t('count.positions', { count: 1 }), games: translated.t('count.games', { count: 1 }) }), `${text.positions} · ${text.games}`)
    assert.equal(translated.t('analysis.complete', { count: 1, depth: 16 }), text.complete)
    assert.equal(translated.t('analysis.losesPawns', { count: 1, pawns: translated.decimal(1, 1) }), text.pawn)
  }
})
