import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createOpeningNames, loadOpeningNames, openingMatches } from '../viewer/openings.js'
import { buildRepertoire } from '../viewer/repertoire.js'
import { parsePgn, gamesOf } from '../viewer/pgn.js'
import { loadOpenings } from '../src/graph.js'

const source = (await readFile(new URL('../data/openings.tsv', import.meta.url), 'utf8')).trimEnd().split(/\r?\n/).slice(1).map(line => line.split('\t'))
const names = [...new Set(source.map(row => row[1]))].sort()
const catalogs = Object.fromEntries(await Promise.all(['it', 'fr', 'es', 'de'].map(async language => [language, JSON.parse(await readFile(new URL(`../viewer/opening-names/${language}.json`, import.meta.url), 'utf8'))])))

for (const [language, catalog] of Object.entries(catalogs)) {
  test(`${language} covers every complete opening name without changing move annotations`, () => {
    assert.deepEqual(Object.keys(catalog).sort(), names)
    for (const [name, translated] of Object.entries(catalog)) {
      assert.equal(typeof translated, 'string', name)
      assert.ok(translated.trim().length, name)
      assert.doesNotMatch(translated, /\b(?:Defense|Opening|Countergambit|Attack|Move Order)\b/, name)
      if (['it', 'es'].includes(language)) assert.doesNotMatch(translated, /\b(?:Variation|Gambit|System|Formation)\b/, name)
      const moves = text => text.match(/\b(?:[KQRBN]?[a-h][1-8][+#]?|[1-9]\d?\.)\b/g) ?? []
      assert.deepEqual(moves(translated), moves(name), name)
    }
  })
}

test('common openings use local chess names, not word-for-word translations', () => {
  const expected = {
    it: ['Difesa siciliana', 'Partita spagnola', 'Difesa est-indiana', 'Gambetto di donna accettato'],
    fr: ['Défense sicilienne', 'Partie espagnole', 'Défense est-indienne', 'Gambit dame accepté'],
    es: ['Defensa siciliana', 'Apertura española', 'Defensa india de rey', 'Gambito de dama aceptado'],
    de: ['Sizilianische Verteidigung', 'Spanische Partie', 'Königsindische Verteidigung', 'Angenommenes Damengambit']
  }
  for (const [language, values] of Object.entries(expected)) {
    const name = createOpeningNames(catalogs[language])
    assert.deepEqual(['Sicilian Defense', 'Ruy Lopez', "King's Indian Defense", "Queen's Gambit Accepted"].map(name), values)
    assert.match(name('Sicilian Defense: Najdorf Variation'), /Najdorf/)
    assert.notEqual(name('Sicilian Defense: Najdorf Variation'), name('Sicilian Defense: Dragon Variation'))
  }
})

test('lookup is exact, retains unknown names and ignores object prototype properties', () => {
  const name = createOpeningNames(catalogs.it)
  assert.equal(name('Future Opening: Unlisted Variation'), 'Future Opening: Unlisted Variation')
  assert.equal(name(''), '')
  assert.equal(name('constructor'), 'constructor')
  assert.equal(createOpeningNames()('Ruy Lopez'), 'Ruy Lopez')
  assert.equal(createOpeningNames(null)('Ruy Lopez'), 'Ruy Lopez')
  assert.equal(createOpeningNames([])('Ruy Lopez'), 'Ruy Lopez')
})

test('search accepts localized names, English names, ECO and accent-free queries', () => {
  const node = { opening: 'Difesa Grünfeld', openingOriginal: 'Grünfeld Defense', eco: 'D70' }
  for (const query of ['difesa grunfeld', 'Grünfeld Defense', 'grunfeld', 'd70']) assert.equal(openingMatches(node, query), true, query)
  assert.equal(openingMatches(node, 'D7'), false)
  assert.equal(openingMatches(node, 'French'), false)
  assert.equal(openingMatches(node, ''), false)
  assert.equal(openingMatches({ opening: 'Gambetto di donna', openingOriginal: "Queen's Gambit", eco: 'D06' }, 'queens gambit'), true)
})

test('only the selected catalog is fetched and failures fall back to English', async () => {
  const requested = []
  const fetcher = async url => { requested.push(url.pathname); return { ok: true, json: async () => catalogs.it } }
  assert.equal((await loadOpeningNames('en', fetcher))('Sicilian Defense'), 'Sicilian Defense')
  assert.equal((await loadOpeningNames('unsupported', fetcher))('Sicilian Defense'), 'Sicilian Defense')
  assert.deepEqual(requested, [])
  assert.equal((await loadOpeningNames('it', fetcher))('Sicilian Defense'), 'Difesa siciliana')
  assert.equal(requested.length, 1)
  assert.match(requested[0], /opening-names\/it\.json$/)
  for (const failing of [async () => { throw new Error('Offline') }, async () => ({ ok: false }), async () => ({ ok: true, json: async () => { throw new Error('Invalid JSON') } })]) {
    assert.equal((await loadOpeningNames('it', failing))('Sicilian Defense'), 'Sicilian Defense')
  }
})

test('repertoire localizes inherited names but preserves chess identity and original search names', async () => {
  const parsed = parsePgn('[White "Tester"]\n[Black "Opponent"]\n[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 1-0')
  const { games } = gamesOf(parsed, ['Tester'], 'file')
  const openings = await loadOpenings()
  const canonical = JSON.stringify(openings)
  const original = buildRepertoire(games, { plies: 6, openings })
  const localized = buildRepertoire(games, { plies: 6, openings, openingName: createOpeningNames(catalogs.it) })
  assert.equal(JSON.stringify(openings), canonical)
  assert.deepEqual(localized.nodes.map(node => [node.key, node.eco, node.games, node.line]), original.nodes.map(node => [node.key, node.eco, node.games, node.line]))
  assert.ok(localized.nodes.some(node => node.opening.startsWith('Difesa siciliana')))
  for (let i = 0; i < original.nodes.length; i++) assert.equal(localized.nodes[i].openingOriginal, original.nodes[i].opening)
})

test('generated opening catalogs match their checked-in terminology sources', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/build-opening-names.js', import.meta.url)), '--check'], { stdio: 'pipe' })
})


test('grammatical exceptions and surnames are preserved in generated variations', () => {
  const attack = Object.entries(catalogs.fr).find(([name]) => name.includes('Max Lange Attack Accepted'))
  assert.ok(attack)
  assert.match(attack[1], /Attaque Max Lange acceptée/)
  const system = Object.entries(catalogs.fr).find(([name]) => name.includes('Normal System'))
  assert.ok(system)
  assert.match(system[1], /Système normal/)
  for (const [language, catalog] of Object.entries(catalogs)) {
    const short = Object.entries(catalog).find(([name]) => name.includes('Short Variation'))
    assert.ok(short, language)
    assert.match(short[1], /Short/, language)
  }
})
