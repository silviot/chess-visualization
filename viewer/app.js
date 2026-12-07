import { loadOpeningNames } from './openings.js'
import { t, html, raw, setupI18n } from './i18n.js'
import { Chess } from 'chess.js'
import { createGraph } from './graph.js'
import { createBoard } from './board.js'
import { $, number, percent, keyOf, escape, link, label, lineText, moveRows, setupTheme, setupDialog, placeTooltip, setupSearch, onKeys } from './ui.js'

setupI18n()

const families = {
  A: t('families.A'),
  B: t('families.B'),
  C: t('families.C'),
  D: t('families.D'),
  E: t('families.E')
}

const params = new URLSearchParams(location.search)
if (params.has('embed')) document.body.classList.add('embed')
if (params.get('legend') === 'off') document.body.classList.add('no-legend')

const [data, openingName] = await Promise.all([
  fetch('data/graph.json').then(response => response.json()),
  loadOpeningNames()
])
const nodes = data.nodes
const edges = data.links.map(([source, target, games, san]) => ({ source: nodes[source], target: nodes[target], games, san }))
const byKey = new Map()
for (const node of nodes) {
  node.openingOriginal = node.opening
  node.opening = openingName(node.openingOriginal)
  node.parent = node.parent >= 0 ? nodes[node.parent] : null
  node.family = families[node.eco[0]] ? node.eco[0] : ''
  node.label = node.depth ? label(node.depth, node.line.at(-1)) : t('common.start')
  node.out = []
  node.in = []
  byKey.set(keyOf(node.fen), node)
}
for (const edge of edges) {
  edge.source.out.push(edge)
  edge.target.in.push(edge)
}
for (const node of nodes) {
  node.out.sort((a, b) => b.games - a.games)
  node.in.sort((a, b) => b.games - a.games)
}

const chess = new Chess()
const state = { moves: [], node: nodes[0], path: [nodes[0]] }
const board = createBoard($('board'), { onMove: move => play(move) })
setupTheme($('theme'), params)
const graph = createGraph($('graph'), { nodes, edges }, { onPick: node => goTo(node.line), onHover: tooltip, still: params.has('still') })

$('summary').textContent = t('master.summary', { positions: t('count.positions', { count: data.meta.positions }), games: t('count.games', { count: data.meta.games }) })
renderAbout()
$('legend').innerHTML = Object.entries(families)
  .map(([letter, name]) => `<li><span class="dot" style="background: var(--eco-${letter.toLowerCase()})"></span><b>${letter}</b>${escape(name)}</li>`)
  .join('')

setupDialog($('about'), $('about-open'), $('about-close'))
$('fit').addEventListener('click', () => graph.fit())
$('back').addEventListener('click', back)
$('forward').addEventListener('click', forward)
$('start').addEventListener('click', () => goTo([]))
$('flip').addEventListener('click', () => board.flip())
$('line').addEventListener('click', event => {
  const ply = event.target.closest('button')?.dataset.ply
  if (ply) goTo(state.moves.slice(0, Number(ply)))
})
for (const id of ['next', 'previous']) {
  const list = $(id)
  list.addEventListener('click', event => {
    const row = event.target.closest('li[data-index]')
    if (!row) return
    const edge = (id === 'next' ? state.node.out : state.node.in)[row.dataset.index]
    if (id === 'next') play(edge.san)
    else goTo(edge.source.line)
  })
  list.addEventListener('pointerover', event => {
    const row = event.target.closest('li[data-index]')
    const edge = row && (id === 'next' ? state.node.out : state.node.in)[row.dataset.index]
    graph.highlight(edge ? (id === 'next' ? edge.target : edge.source) : null)
  })
  list.addEventListener('pointerleave', () => graph.highlight(null))
}

onKeys({ ArrowLeft: back, ArrowRight: forward, Home: () => goTo([]), f: () => board.flip() })

setupSearch($('search'), $('results'), { candidates: () => nodes.filter(node => node.named), choose: node => goTo(node.line) })
addEventListener('hashchange', fromHash)
fromHash()
const zoom = Number(params.get('zoom'))
if (zoom > 0) graph.settled(() => graph.frame(state.node ?? state.path.at(-1), zoom))
if (params.has('still')) graph.render()

function fromHash() {
  const moves = decodeURIComponent(location.hash.slice(1)).split(',').filter(Boolean)
  if (moves.join() !== state.moves.join() || !moves.length) goTo(moves)
}

function goTo(moves) {
  chess.reset()
  const played = []
  for (const san of moves) {
    try {
      played.push(chess.move(san).san)
    } catch {
      break
    }
  }
  update(played)
}

function play(move) {
  try {
    const done = chess.move(move)
    update([...state.moves, done.san])
  } catch {
    board.set(chess, chess.history({ verbose: true }).at(-1))
  }
}

function back() {
  if (state.moves.length) goTo(state.moves.slice(0, -1))
}

function forward() {
  const edge = state.node?.out[0]
  if (edge) play(edge.san)
}

function update(moves) {
  const replay = new Chess()
  const path = [nodes[0]]
  let opening = null
  for (const san of moves) {
    replay.move(san)
    const key = keyOf(replay.fen())
    const node = byKey.get(key)
    if (node) path.push(node)
    if (data.openings[key]) opening = data.openings[key]
  }
  state.moves = moves
  state.node = byKey.get(keyOf(chess.fen())) ?? null
  state.path = path
  state.opening = opening
  history.replaceState(null, '', moves.length ? `#${moves.join(',')}` : location.pathname + location.search)
  graph.focus(state.node, path)
  render()
}

function render() {
  const node = state.node
  const [eco, name] = node?.opening ? [node.eco, node.opening] : state.opening ? [state.opening[0], openingName(state.opening[1])] : ['', '']
  $('title').textContent = name || t('common.startingPosition')
  $('title').title = name
  $('eco').hidden = !eco
  $('eco').textContent = eco
  board.set(chess, chess.history({ verbose: true }).at(-1))
  $('status').textContent = node ? '' : t('master.notInGraph')
  $('back').disabled = !state.moves.length
  $('forward').disabled = !node?.out.length
  $('line').innerHTML = moveRows(state.moves, state.moves.length - 1) || `<li class="empty">${escape(t('common.makeMove'))}</li>`
  renderResults(node)
  renderNext(node)
  renderPrevious(node)
}

function renderResults(node) {
  $('games').textContent = node ? t('count.games', { count: node.games }) : ''
  if (!node) {
    $('results-body').innerHTML = `<p class="note">${escape(t('master.positionMissing'))}</p>`
    return
  }
  const total = node.white + node.draws + node.black
  $('results-body').innerHTML = `${bar(node)}
    <ul class="facts">
      <li><i style="background: var(--result-white)"></i>${escape(t('common.white'))} <b>${percent(node.white, total)}</b></li>
      <li><i style="background: var(--result-draw)"></i>${escape(t('results.draw'))} <b>${percent(node.draws, total)}</b></li>
      <li><i style="background: var(--result-black)"></i>${escape(t('common.black'))} <b>${percent(node.black, total)}</b></li>
    </ul>`
}

function bar(node) {
  const total = node.white + node.draws + node.black || 1
  return `<div class="bar"><span class="w" style="width: ${(node.white / total) * 100}%"></span><span class="d" style="width: ${(node.draws / total) * 100}%"></span><span class="b" style="width: ${(node.black / total) * 100}%"></span></div>`
}

function renderNext(node) {
  const list = node?.out ?? []
  $('next-caption').textContent = list.length ? t('master.inGraph', { count: number(list.length) }) : ''
  $('next').innerHTML = list.length
    ? list.map((edge, i) => `<li data-index="${i}" title="${escape(edge.target.opening)}">
        <span class="move">${escape(label(state.moves.length + 1, edge.san))}</span>
        <span class="share">${bar(edge.target)}</span>
        <span class="count">${number(edge.games)} · ${percent(edge.games, node.games)}</span>
      </li>`).join('')
    : `<li class="empty">${escape(node ? t('master.noNext') : t('master.backForMoves'))}</li>`
}

function renderPrevious(node) {
  const list = node?.in ?? []
  $('previous-caption').textContent = list.length > 1 ? t('count.moveOrders', { count: list.length }) : ''
  $('previous').innerHTML = list.length
    ? list.map((edge, i) => `<li data-index="${i}" title="${escape(edge.source.line.join(' '))}">
        <span class="move">${escape(label(edge.source.depth + 1, edge.san))}</span>
        <span class="from">${escape(t('common.after', { moves: edge.source.depth ? lineText(edge.source.line) : t('common.theStart') }))}</span>
        <span class="count">${number(edge.games)}</span>
      </li>`).join('')
    : `<li class="empty">${escape(node?.depth === 0 ? t('common.isStart') : t('master.noPrevious'))}</li>`
}

function tooltip(node, event) {
  const tip = $('tooltip')
  if (!node || !event) {
    tip.hidden = true
    return
  }
  const total = node.white + node.draws + node.black
  tip.innerHTML = `<div class="head"><b>${escape(node.label)}</b><span>${escape(node.opening || t('common.startingPosition'))}</span></div>
    <div>${escape(lineText(node.line) || t('common.noMoves'))}</div>
    <div>${escape(t('master.tooltipResults', { games: t('count.games', { count: node.games }), white: percent(node.white, total), draw: percent(node.draws, total), black: percent(node.black, total) }))}</div>`
  placeTooltip(tip, event)
}

function renderAbout() {
  const { meta } = data
  const source = meta.source ? (meta.sourceUrl ? link(meta.sourceUrl, meta.source) : escape(meta.source)) : escape(t('about.ownPgn'))
  $('about-body').innerHTML = `
    <p>${html('about.masterGraph', { moves: Math.ceil(meta.plies / 2), games: number(meta.games) })}</p>
    <p>${escape(t('about.explore'))}</p>
    <p>${html('about.yourGames')}</p>
    <h3>${escape(t('about.credits'))}</h3>
    <ul>
      <li>${html('about.gamesSource', { source: raw(source), sourceNote: raw(meta.sourceNote ? `<span>${escape(meta.sourceNote)}</span>` : '') })}</li>
      <li>${html('about.openingNames', { openings: raw(link('https://github.com/lichess-org/chess-openings', 'lichess-org/chess-openings')) })}</li>
      <li>${html('about.pieces', { artist: raw(link('https://commons.wikimedia.org/wiki/User:Cburnett', 'Colin M.L. Burnett')), license: raw(link('https://creativecommons.org/licenses/by-sa/3.0/', 'CC BY-SA 3.0')) })}</li>
      <li>${html('about.libraries', { chess: raw(link('https://github.com/jhlywa/chess.js', 'chess.js')), force: raw(link('https://d3js.org/d3-force', 'd3-force')) })}</li>
    </ul>
    <h3>${escape(t('about.sourceCode'))}</h3>
    <p>${html('about.repository', { repository: raw(link('https://github.com/joshuadam/chess-visualization', 'joshuadam/chess-visualization')) })}</p>
    <p>${escape(t('about.independent'))}</p>`
}
