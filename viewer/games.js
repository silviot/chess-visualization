import { loadOpeningNames } from './openings.js'
import { t, html, raw, decimal, list as formatList, setupI18n } from './i18n.js'
import { Chess } from 'chess.js'
import { createGraph } from './graph.js'
import { createBoard } from './board.js'
import { $, number, percent, keyOf, escape, link, label, lineText, moveRows, setupTheme, setupDialog, placeTooltip, setupSearch, onKeys } from './ui.js'
import { parsePgn, players, gamesOf, mergeGames } from './pgn.js'
import { speeds, fetchLichess, fetchChessCom } from './sources.js'
import { createEngine, judge, qualities, severity, formatScore, cpuThreads, maxWorkers, defaultWorkers } from './engine.js'
import { buildRepertoire } from './repertoire.js'
import * as store from './store.js'

setupI18n()

// Group colors of the graph. Later groups are drawn on top, so mistakes stay visible.
const colors = {
  start: '--fg-muted',
  pending: '--q-pending',
  other: '--q-other',
  best: '--q-best',
  good: '--q-good',
  inaccuracy: '--q-inaccuracy',
  mistake: '--q-mistake',
  blunder: '--q-blunder'
}
// Both holds all games. White and Black hold only the games where the player had that color.
const sides = ['both', 'white', 'black']
const colorOf = { both: null, white: 'w', black: 'b' }
const titles = { both: t('common.bothColors'), white: t('games.white'), black: t('games.black') }
const speedNames = {
  bullet: t('speeds.bullet'),
  blitz: t('speeds.blitz'),
  rapid: t('speeds.rapid'),
  classical: t('speeds.classical'),
  daily: t('speeds.daily'),
  correspondence: t('speeds.correspondence')
}
const defaults = { plies: 20, depth: 16 }
const firstMistakes = 8
const plural = { inaccuracy: t('quality.inaccuracies'), mistake: t('quality.mistakes'), blunder: t('quality.blunders') }
const firstGames = 6

const params = new URLSearchParams(location.search)
setupTheme($('theme'), params)
const [openings, evals, openingName] = await Promise.all([
  fetch('data/openings.json').then(response => (response.ok ? response.json() : {})).catch(() => ({})),
  store.loadEvals(),
  loadOpeningNames()
])

const chess = new Chess()
const board = createBoard($('board'), { onMove: move => play(move) })
const preview = { board: createBoard($('preview-board'), { onMove: () => {} }), edge: null }
const state = { session: null, trees: null, side: 'white', tree: null, graph: null, moves: [], node: null, path: [], opening: null, lineEdges: [], allMistakes: false, mistakes: [], shown: new Set(Object.keys(plural)), hideOnce: false }
const analysis = { engine: null, queue: [], running: 0, total: 0, done: 0, generation: 0, depth: defaults.depth, failed: null, unsaved: new Map(), saveTimer: 0, threads: defaultWorkers(), paused: false }
const importer = { tab: 'lichess', controller: null, files: [] }
let liveTimer = 0

renderAbout()
renderLegend()
setupImport()
setupThreads()
$('hide-once').addEventListener('change', () => {
  state.hideOnce = $('hide-once').checked
  state.graph?.setVisible(visibleTest())
})
setupDialog($('about'), $('about-open'), $('about-close'))
$('back').addEventListener('click', back)
$('forward').addEventListener('click', forward)
$('start').addEventListener('click', () => goTo([]))
$('flip').addEventListener('click', () => board.flip())
$('line').addEventListener('click', event => {
  const ply = event.target.closest('button')?.dataset.ply
  if (ply) goTo(state.moves.slice(0, Number(ply)))
})
for (const button of document.querySelectorAll('[data-side]')) {
  button.addEventListener('click', () => {
    if (state.trees && button.dataset.side !== state.side) showSide(button.dataset.side, knownMoves(state.trees[button.dataset.side], state.moves))
  })
}
setupList('next', row => (row.dataset.best ? null : state.node?.out[row.dataset.index]?.target), row => {
  if (row.dataset.best) play({ from: row.dataset.best.slice(0, 2), to: row.dataset.best.slice(2, 4), promotion: row.dataset.best[4] })
  else play(state.node.out[row.dataset.index].san)
})
setupList('previous', row => state.node?.in[row.dataset.index]?.source, row => goTo(state.node.in[row.dataset.index].source.line))
setupList('mistakes', row => state.mistakes[row.dataset.index]?.target, row => {
  const edge = state.mistakes[row.dataset.index]
  hidePreview()
  // In Both, look at a mistake from the side that made it.
  if (state.side === 'both') board.orient(edge.source.turn)
  goTo(edge.source.line)
})
$('mistakes').addEventListener('pointerover', event => {
  const row = event.target.closest('li[data-index]')
  if (row && event.pointerType !== 'touch') showPreview(state.mistakes[row.dataset.index], row)
})
$('mistakes').addEventListener('pointerleave', hidePreview)
for (const button of document.querySelectorAll('[data-quality]')) {
  button.addEventListener('click', () => {
    const quality = button.dataset.quality
    if (!state.shown.delete(quality)) state.shown.add(quality)
    state.allMistakes = false
    hidePreview()
    renderMistakes()
  })
}
document.querySelector('.side').addEventListener('scroll', hidePreview)
addEventListener('scroll', hidePreview, { passive: true })
$('mistakes-more').addEventListener('click', () => {
  state.allMistakes = !state.allMistakes
  renderMistakes()
})
$('empty-action').addEventListener('click', () => {
  if ($('empty-action').dataset.side) showSide($('empty-action').dataset.side, [])
  else openImport()
})
onKeys({ ArrowLeft: back, ArrowRight: forward, Home: () => goTo([]), f: () => board.flip() })
setupSearch($('search'), $('results'), {
  candidates: () => state.tree?.nodes.filter(node => node.named) ?? [],
  choose: node => goTo(node.line),
  empty: t('search.noPlayerOpening')
})
addEventListener('hashchange', () => {
  if (!state.trees) return
  const { side, moves } = readHash()
  if (side && side !== state.side) showSide(side, moves)
  else if (moves.join() !== state.moves.join()) goTo(moves)
})

// The imported games live in this page only, so every visit starts with the import dialog.
showEmpty('start')
openImport()

// Sessions and sides

function start(session, { side = null, moves = [] } = {}) {
  state.session = session
  const { plies, depth } = session.settings
  analysis.depth = depth
  state.trees = Object.fromEntries(sides.map(side => [side, buildRepertoire(session.games, { color: colorOf[side], plies, openings, openingName })]))
  document.body.classList.remove('no-games')
  for (const side of sides) $(`count-${side}`).textContent = number(state.trees[side].games.length)
  const names = [...new Set(session.games.map(game => game.player))]
  $('summary').textContent = t('games.summary', { names: names.length > 2 ? t('games.moreNames', { names: names.slice(0, 2).join(", "), count: names.length - 2 }) : names.join(", "), games: t('count.games', { count: session.games.length }) })
  showSide(side && state.trees[side].games.length ? side : 'both', moves)
  analyze()
}

function showSide(side, moves = []) {
  state.side = side
  state.tree = state.trees[side]
  state.allMistakes = false
  for (const button of document.querySelectorAll('[data-side]')) button.setAttribute('aria-pressed', String(button.dataset.side === side))
  state.graph?.destroy()
  state.graph = null
  $('tooltip').hidden = true
  hidePreview()
  clearCanvas()
  const tree = state.tree
  if (tree.games.length) {
    showEmpty(null)
    for (const node of tree.nodes) node.vx = node.vy = 0
    // Sizes are relative to at least 25 games, so a handful of games does not fill the screen with big nodes.
    const scale = Math.max(tree.root.games, 25)
    state.graph = createGraph($('graph'), tree, {
      onPick: node => goTo(node.line),
      onHover: tooltip,
      still: params.has('still'),
      colors,
      nodeGroup,
      edgeGroup,
      radius: node => 2 + 22 * Math.sqrt(node.games / scale),
      edgeWidth: edge => 1 + 2.5 * Math.sqrt(edge.games / scale),
      minRadius: { inaccuracy: 2.5, mistake: 3.5, blunder: 4 },
      visible: visibleTest()
    })
    const once = tree.nodes.filter(node => node.games === 1).length
    $('hide-once-label').title = t('games.hideOnceHint', { count: once, hidden: once, total: tree.nodes.length })
  } else {
    showEmpty('side')
  }
  board.orient(colorOf[side] ?? 'w')
  sortQueue()
  goTo(moves)
}

function showEmpty(kind) {
  $('empty').hidden = !kind
  const action = $('empty-action')
  delete action.dataset.side
  if (kind === 'start') {
    $('empty-title').textContent = t('games.emptyTitle')
    $('empty-text').textContent = t('games.emptyDescription')
    action.textContent = t('import.open')
  } else if (kind === 'side') {
    $('empty-title').textContent = t('games.noColorTitle', { color: titles[state.side] })
    $('empty-text').textContent = t('games.noColorDescription', { color: titles[state.side] })
    action.textContent = t('games.showAll')
    action.dataset.side = 'both'
  }
}

// Positions from only one game are hidden from the graph drawing when the box is checked. Only the drawing changes.
function visibleTest() {
  return state.hideOnce ? node => node.games > 1 : null
}

function clearCanvas() {
  const canvas = $('graph')
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height)
}

// The first moves that stay in the positions of this tree.
function knownMoves(tree, moves) {
  const replay = new Chess()
  const known = []
  for (const san of moves) {
    try {
      replay.move(san)
    } catch {
      break
    }
    if (!tree.byKey.has(keyOf(replay.fen()))) break
    known.push(san)
  }
  return known
}

function readHash() {
  const [first = '', rest = ''] = decodeURIComponent(location.hash.slice(1)).split('/')
  const side = sides.includes(first) ? first : null
  return { side, moves: (side ? rest : first).split(',').filter(Boolean) }
}

// Colors

function judged(edge) {
  if (edge.judged) return edge.judged
  const before = evals.get(edge.source.key)
  const after = evals.get(edge.target.key)
  if (!before || !after) return null
  edge.judged = judge(edge.source.turn, edge.uci, before, after)
  return edge.judged
}

function nodeGroup(node) {
  if (!node.via) return 'start'
  if (!node.via.mine) return 'other'
  return judged(node.via)?.quality ?? 'pending'
}

function edgeGroup(edge) {
  return edge.mine ? judged(edge)?.quality ?? 'pending' : null
}

// Stockfish

function analyze() {
  const depth = state.session.settings.depth
  const generation = ++analysis.generation
  const positions = new Map()
  for (const tree of Object.values(state.trees)) {
    for (const node of tree.nodes) {
      const job = positions.get(node.key)
      if (job) {
        job.games += node.games
        job.colors.add(tree.color)
      } else {
        positions.set(node.key, { key: node.key, fen: node.fen, games: node.games, ply: node.depth, colors: new Set([tree.color]), generation })
      }
    }
  }
  analysis.depth = depth
  analysis.total = positions.size
  analysis.queue = [...positions.values()].filter(job => !isDone(job.key))
  analysis.done = analysis.total - analysis.queue.length
  sortQueue()
  pump()
}

function isDone(key) {
  return (evals.get(key)?.depth ?? 0) >= analysis.depth
}

// The positions of the side on screen first, then the most played, then the earliest.
function sortQueue() {
  const color = colorOf[state.side]
  analysis.queue.sort((a, b) => (color ? b.colors.has(color) - a.colors.has(color) : 0) || b.games - a.games || a.ply - b.ply)
}

// Moves the positions around the selected one to the front of the queue.
function prioritize(keys, fen) {
  const wanted = new Set(keys)
  const front = []
  const rest = []
  for (const job of analysis.queue) (wanted.has(job.key) ? front : rest).push(job)
  analysis.queue = [...front, ...rest]
  if (fen && !isDone(keyOf(fen)) && !front.length) {
    analysis.queue.unshift({ key: keyOf(fen), fen, games: 0, ply: 0, colors: new Set(), extra: true })
  }
  pump()
}

function pump() {
  if (analysis.failed || analysis.paused || !analysis.queue.length) return renderProgress()
  try {
    analysis.engine ??= createEngine('vendor/stockfish.js', analysis.threads)
  } catch (error) {
    return fail(error)
  }
  while (analysis.running < analysis.threads && analysis.queue.length) {
    const job = analysis.queue.shift()
    const counts = !job.extra && job.generation === analysis.generation
    if (isDone(job.key)) {
      if (counts) analysis.done++
      continue
    }
    analysis.running++
    analysis.engine.analyze(job.fen, analysis.depth)
      .then(result => {
        setEval(job.key, result)
        if (counts && job.generation === analysis.generation) analysis.done++
      }, error => {
        if (error.message === 'Stockfish stopped') analysis.queue.push(job)
        else fail(error)
      })
      .finally(() => {
        analysis.running--
        pump()
      })
  }
  renderProgress()
}

function fail(error) {
  analysis.failed = error
  analysis.queue = []
  renderProgress()
  renderLive()
}

function setEval(key, result) {
  const old = evals.get(key)
  if (old && old.depth > result.depth) return
  evals.set(key, result)
  analysis.unsaved.set(key, result)
  if (!analysis.saveTimer) {
    analysis.saveTimer = setTimeout(() => {
      const entries = [...analysis.unsaved]
      analysis.unsaved.clear()
      analysis.saveTimer = 0
      store.saveEvals(entries)
    }, 1500)
  }
  for (const tree of Object.values(state.trees ?? {})) {
    const node = tree.byKey.get(key)
    if (node) for (const edge of [...node.in, ...node.out]) edge.judged = null
  }
  // Redraw the graph and the side panel a few times a second, not after every position.
  if (!liveTimer) {
    liveTimer = setTimeout(() => {
      liveTimer = 0
      state.graph?.refresh()
      renderLive()
    }, 250)
  }
}

function renderProgress() {
  const box = $('progress')
  box.classList.toggle('failed', !!analysis.failed)
  $('legend').classList.toggle('analyzing', analysis.done < analysis.total)
  if (analysis.failed) {
    box.hidden = false
    $('progress-text').textContent = t('analysis.failed', { error: analysis.failed.message })
    return
  }
  if (!state.session || !analysis.total) {
    box.hidden = true
    return
  }
  box.hidden = false
  const done = Math.min(analysis.done, analysis.total)
  $('progress-text').textContent = done < analysis.total
    ? t('analysis.progress', { engine: analysis.paused ? t('analysis.paused') : "Stockfish", count: done, done, total: analysis.total })
    : t('analysis.complete', { count: analysis.total, depth: analysis.depth })
  $('progress-bar').style.width = `${(done / analysis.total) * 100}%`
  box.classList.toggle('done', done >= analysis.total)
}

// How much of the computer Stockfish takes: pause it, or change the number of workers. A change takes effect at once.
function setupThreads() {
  const slider = $('threads')
  slider.max = String(maxWorkers())
  slider.value = String(analysis.threads)
  renderThreads()
  slider.addEventListener('input', renderThreads)
  slider.addEventListener('change', () => {
    analysis.threads = Number(slider.value)
    analysis.engine?.resize(analysis.threads)
    pump()
  })
  $('pause').addEventListener('click', () => {
    analysis.paused = !analysis.paused
    const name = analysis.paused ? t('analysis.resume') : t('analysis.pause')
    $('pause').setAttribute('aria-pressed', String(analysis.paused))
    $('pause').setAttribute('aria-label', name)
    $('pause').title = name
    pump()
  })
}

function renderThreads() {
  const threads = Number($('threads').value)
  $('threads-text').textContent = t('analysis.threads', { used: number(threads), count: cpuThreads() })
}

// Moving around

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
    board.set(chess, chess.history({ verbose: true }).at(-1), arrows())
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
  const tree = state.tree
  const replay = new Chess()
  const path = [tree.root]
  const lineEdges = []
  let opening = null
  let previous = tree.root
  for (const san of moves) {
    replay.move(san)
    const key = keyOf(replay.fen())
    const node = tree.byKey.get(key)
    lineEdges.push(previous && node ? previous.out.find(edge => edge.target === node) ?? null : null)
    if (node) path.push(node)
    previous = node
    if (openings[key]) opening = openings[key]
  }
  state.moves = moves
  state.node = tree.byKey.get(keyOf(chess.fen())) ?? null
  state.path = path
  state.lineEdges = lineEdges
  state.opening = opening
  history.replaceState(null, '', `#${state.side}${moves.length ? `/${moves.join(',')}` : ''}`)
  state.graph?.focus(state.node, path)
  const node = state.node
  prioritize(node ? [node.key, ...node.out.map(edge => edge.target.key)] : [], node ? null : chess.fen())
  render()
}

// The side panel

function render() {
  const node = state.node
  const [eco, original] = state.opening ?? ['', '']
  const name = openingName(original)
  $('title').textContent = name || t('common.startingPosition')
  $('title').title = name
  $('eco').hidden = !eco
  $('eco').textContent = eco
  board.set(chess, chess.history({ verbose: true }).at(-1), arrows())
  $('status').textContent = node || !state.trees ? '' : t('games.notInGames')
  $('back').disabled = !state.moves.length
  $('forward').disabled = !node?.out.length
  renderResults(node)
  renderPrevious(node)
  renderLive()
}

// The parts that change when Stockfish finishes a position.
function renderLive() {
  if (!state.tree) return
  board.arrows(arrows())
  renderEval()
  renderLine()
  renderNext(state.node)
  renderStats()
  renderMistakes()
}

// Your inaccuracies, mistakes and blunders from this position in their colors, and Stockfish's best move on top.
function arrows() {
  const list = []
  for (const edge of state.node?.out ?? []) {
    const judgement = edge.mine ? judged(edge) : null
    if (judgement && severity[judgement.quality]) list.push(arrow(edge.uci, judgement.quality))
  }
  const best = evals.get(keyOf(chess.fen()))?.best
  if (best) list.push(arrow(best, 'best'))
  return list
}

function arrow(uci, kind) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), kind }
}

function renderEval() {
  const evaluation = evals.get(keyOf(chess.fen()))
  if (!evaluation) {
    $('eval').innerHTML = `<span class="note">${escape(analysis.failed ? t('analysis.unavailable') : t('analysis.waiting'))}</span>`
    return
  }
  const best = evaluation.best ? sanOf(chess.fen(), evaluation.best) : ''
  $('eval').innerHTML = `<span class="score">${escape(formatScore(evaluation.cp))}</span>
    ${best ? `<span>${html('analysis.bestMove', { move: label(state.moves.length + 1, best) })}</span>` : ''}
    <span class="note">${escape(t('analysis.depth', { depth: evaluation.depth }))}</span>`
}

function renderLine() {
  const classes = state.lineEdges.map(edge => {
    const judgement = edge?.mine ? judged(edge) : null
    return judgement && severity[judgement.quality] ? `q-${judgement.quality}` : ''
  })
  $('line').innerHTML = moveRows(state.moves, state.moves.length - 1, classes) || `<li class="empty">${escape(t('common.makeMove'))}</li>`
}

function renderNext(node) {
  const list = node?.out ?? []
  const evaluation = evals.get(keyOf(chess.fen()))
  // In Both a position can be your move in some games and your opponent's in others.
  const yours = node?.yours ?? 0
  const suggest = yours > 0 && evaluation?.best && !list.some(edge => edge.uci === evaluation.best)
  $('next-caption').textContent = list.length ? (yours === node.games ? t('games.yourMovesCaption') : yours ? t('games.sharedMovesCaption') : t('games.opponentsMovesCaption')) : ''
  const rows = list.map((edge, i) => {
    const judgement = edge.mine ? judged(edge) : null
    const tag = !edge.mine
      ? '<span class="tag"></span>'
      : judgement
        ? `<span class="tag q-${judgement.quality}">${escape(qualities[judgement.quality])}</span>`
        : `<span class="tag pending">${escape(t('analysis.waitingShort'))}</span>`
    const shared = edge.mine && edge.mine < edge.games ? t('games.sharedMove', { count: edge.mine, played: edge.mine, total: edge.games }) : ''
    const title = [judgement ? describe(edge, judgement) : edge.target.opening, shared].filter(Boolean).join(' · ')
    return `<li data-index="${i}" title="${escape(title)}">
        <span class="move">${escape(label(state.moves.length + 1, edge.san))}</span>
        ${tag}
        <span class="share">${bar(edge.target)}</span>
        <span class="count">${number(edge.games)} · ${percent(edge.games, node.games)}</span>
      </li>`
  })
  if (suggest) {
    const san = sanOf(chess.fen(), evaluation.best)
    rows.push(`<li data-best="${escape(evaluation.best)}" class="suggest" title="${escape(t('analysis.suggestedHint'))}">
        <span class="move">${escape(label(state.moves.length + 1, san))}</span>
        <span class="tag q-best">${escape(t('quality.best'))}</span>
        <span class="share note">${escape(t('analysis.notPlayed'))}</span>
        <span class="count"></span>
      </li>`)
  }
  $('next').innerHTML = rows.join('') || `<li class="empty">${escape(node ? t('games.noNext') : t('games.backForMoves'))}</li>`
}

function describe(edge, judgement) {
  const best = evals.get(edge.source.key)?.best
  const parts = [qualities[judgement.quality]]
  if (judgement.pawns >= 0.05 && judgement.quality !== 'best') {
    const pawns = Number(judgement.pawns.toFixed(1))
    parts.push(t('analysis.losesPawns', { count: pawns, pawns: decimal(pawns, 1) }))
  }
  if (best && best !== edge.uci) parts.push(t('analysis.bestWas', { move: label(edge.source.depth + 1, sanOf(edge.source.fen, best)) }))
  return parts.join(' · ')
}

// How your moves in the first moves of your games split into best, good, inaccuracies, mistakes and blunders,
// counted once for every game, and how many games have a mistake or a blunder.
function renderStats() {
  const counts = Object.fromEntries(Object.keys(qualities).map(quality => [quality, 0]))
  let waiting = 0
  let withMistake = 0
  let withBlunder = 0
  for (const { game, edges } of state.tree.paths) {
    let worst = 0
    for (const edge of edges) {
      if (edge.source.turn !== game.color) continue
      const judgement = judged(edge)
      if (!judgement) {
        waiting++
        continue
      }
      counts[judgement.quality]++
      worst = Math.max(worst, severity[judgement.quality])
    }
    if (worst >= severity.mistake) withMistake++
    if (worst >= severity.blunder) withBlunder++
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const games = state.tree.paths.length
  $('stats-caption').textContent = t('games.firstMoves', { count: number(state.session.settings.plies / 2) })
  if (!total) {
    $('stats-body').innerHTML = `<p class="note">${escape(analysis.failed ? t('analysis.notJudged') : t('analysis.checking'))}</p>`
    return
  }
  $('stats-body').innerHTML = `<div class="bar">${Object.entries(qualities).map(([quality, name]) =>
      `<span style="width: ${(counts[quality] / total) * 100}%; background: var(--q-${quality})" title="${escape(name)} · ${escape(t('count.moves', { count: counts[quality] }))}"></span>`).join('')}</div>
    <ul class="facts stats">${Object.entries(qualities).map(([quality, name]) =>
      `<li title="${escape(t('games.moveShare', { count: counts[quality], total }))}"><i style="background: var(--q-${quality})"></i>${escape(name)} <b>${percent(counts[quality], total)}</b></li>`).join('')}</ul>
    <p class="note stats-note">${waiting
      ? escape(t('analysis.judgedProgress', { done: number(total), total: number(total + waiting) }))
      : html(state.side === 'both' ? 'games.mistakeRate' : 'games.colorMistakeRate', { blunder: percent(withBlunder, games), mistake: percent(withMistake, games), color: titles[state.side] })}</p>`
}

function renderMistakes() {
  const tree = state.tree
  const mine = tree.edges.filter(edge => edge.mine)
  const waiting = mine.filter(edge => !judged(edge)).length
  const all = mine.filter(edge => severity[edge.judged?.quality] > 0)
  state.mistakes = all
    .filter(edge => state.shown.has(edge.judged.quality))
    .sort((a, b) => b.mine - a.mine || severity[b.judged.quality] - severity[a.judged.quality] || b.judged.drop - a.judged.drop)
  const list = state.allMistakes ? state.mistakes : state.mistakes.slice(0, firstMistakes)
  for (const button of document.querySelectorAll('[data-quality]')) {
    const quality = button.dataset.quality
    const name = t(`quality.${quality}Plural`)
    button.setAttribute('aria-pressed', String(state.shown.has(quality)))
    button.title = `${name}: ${number(all.filter(edge => edge.judged.quality === quality).length)}`
  }
  const shown = Object.keys(plural).filter(quality => state.shown.has(quality)).map(quality => plural[quality])
  const none = formatList(shown)
  const empty = analysis.failed
    ? t('analysis.notJudged')
    : waiting
      ? t('analysis.checking')
      : !shown.length
        ? t('games.enableQualities')
        : t(state.side === 'both' ? 'games.noMistakes' : 'games.noColorMistakes', { qualities: none, moves: number(state.session.settings.plies / 2), color: titles[state.side] })
  $('mistakes').innerHTML = list.length
    ? list.map((edge, i) => {
        const { quality, pawns } = edge.judged
        const best = evals.get(edge.source.key)?.best
        return `<li data-index="${i}" title="${escape(describe(edge, edge.judged))}">
          <span class="move"><i class="dot q-${quality}"></i>${escape(label(edge.source.depth + 1, edge.san))}</span>
          <span class="from">${escape(t('common.after', { moves: edge.source.depth ? lineText(edge.source.line) : t('common.theStart') }))}</span>
          <span class="count">${escape(t('count.games', { count: edge.mine }))}</span>
          <span class="detail"><span class="q-text q-${quality}">${escape(qualities[quality])}</span> · −${decimal(pawns, 1)}${best ? ` · ${escape(t('analysis.bestShort', { move: label(edge.source.depth + 1, sanOf(edge.source.fen, best)) }))}` : ''}</span>
        </li>`
      }).join('')
    : `<li class="empty">${escape(empty)}</li>`
  $('mistakes-foot').hidden = state.mistakes.length <= firstMistakes
  $('mistakes-more').textContent = state.allMistakes ? t('common.showFewer') : t('common.showAll', { count: number(state.mistakes.length) })
}

// A small board next to a hovered mistake: the position before it, with the mistake and the best move as arrows.
function showPreview(edge, row) {
  if (!edge?.judged) return
  const box = $('preview')
  if (preview.edge !== edge) {
    preview.edge = edge
    const { source, judged: judgement } = edge
    const best = evals.get(source.key)?.best
    const list = [arrow(edge.uci, judgement.quality)]
    if (best && best !== edge.uci) list.push(arrow(best, 'best'))
    const last = source.via ? arrow(source.via.uci) : null
    preview.board.orient(source.turn)
    preview.board.set(new Chess(source.fen), last, list)
    $('preview-text').innerHTML = `<p>${html('games.previewMove', { move: label(source.depth + 1, edge.san), previous: source.depth ? lineText(source.line) : t('common.theStart') })}</p>
      <p><span class="q-text q-${judgement.quality}">${escape(describe(edge, judgement))}</span></p>`
  }
  box.hidden = false
  const rect = row.getBoundingClientRect()
  const width = box.offsetWidth
  const height = box.offsetHeight
  let x = rect.left - width - 12
  let y = rect.top + rect.height / 2 - height / 2
  if (x < 8) {
    // No room left of the side panel, as on a narrow screen: above the row, or below it.
    x = Math.min(Math.max(8, rect.left), innerWidth - width - 8)
    y = rect.top - height - 8 >= 8 ? rect.top - height - 8 : rect.bottom + 8
  }
  box.style.left = `${x}px`
  box.style.top = `${Math.min(Math.max(8, y), innerHeight - height - 8)}px`
}

function hidePreview() {
  $('preview').hidden = true
  preview.edge = null
}

function renderResults(node) {
  $('games-caption').textContent = node ? t('count.games', { count: node.games }) : ''
  if (!node) {
    $('results-body').innerHTML = `<p class="note">${escape(t('games.positionMissing'))}</p>`
    $('game-list').innerHTML = ''
    return
  }
  const total = node.win + node.draw + node.loss
  $('results-body').innerHTML = `${bar(node)}
    <ul class="facts">
      <li><i style="background: var(--result-win)"></i>${escape(t('results.won'))} <b>${percent(node.win, total)}</b></li>
      <li><i style="background: var(--result-draw)"></i>${escape(t('results.drawn'))} <b>${percent(node.draw, total)}</b></li>
      <li><i style="background: var(--result-loss)"></i>${escape(t('results.lost'))} <b>${percent(node.loss, total)}</b></li>
    </ul>`
  const words = { win: t('results.gameWon'), draw: t('results.gameDrawn'), loss: t('results.gameLost') }
  const rows = node.list.slice(0, firstGames).map(game => {
    const name = `${game.opponent}${game.opponentElo ? ` (${game.opponentElo})` : ''}`
    const speed = game.speed === 'daily' && game.source !== 'chesscom' ? speedNames.correspondence : speedNames[game.speed]
    const when = [game.date, speed].filter(Boolean).join(' · ')
    const inner = `<span class="result r-${game.outcome ?? 'none'}">${escape(words[game.outcome] ?? '–')}</span>
      <span class="opponent">${escape(t('games.versus', { name }))}</span>
      <span class="count">${escape(when)}</span>`
    return game.url ? `<li><a href="${escape(game.url)}" target="_blank" rel="noopener" title="${escape(t('games.openGame'))}">${inner}</a></li>` : `<li><div class="game">${inner}</div></li>`
  })
  if (node.list.length > firstGames) rows.push(`<li class="empty">${escape(t('games.moreGames', { count: node.list.length - firstGames }))}</li>`)
  $('game-list').innerHTML = rows.join('')
}

function bar(node) {
  const total = node.win + node.draw + node.loss || 1
  return `<div class="bar"><span class="win" style="width: ${(node.win / total) * 100}%"></span><span class="d" style="width: ${(node.draw / total) * 100}%"></span><span class="loss" style="width: ${(node.loss / total) * 100}%"></span></div>`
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
    : `<li class="empty">${escape(node?.depth === 0 ? t('common.isStart') : t('games.noPrevious'))}</li>`
}

function setupList(id, target, choose) {
  const list = $(id)
  list.addEventListener('click', event => {
    const row = event.target.closest('li[data-index], li[data-best]')
    if (row) choose(row)
  })
  list.addEventListener('pointerover', event => {
    const row = event.target.closest('li[data-index], li[data-best]')
    state.graph?.highlight(row ? target(row) ?? null : null)
  })
  list.addEventListener('pointerleave', () => state.graph?.highlight(null))
}

function tooltip(node, event) {
  const tip = $('tooltip')
  if (!node || !event) {
    tip.hidden = true
    return
  }
  const total = node.win + node.draw + node.loss
  const judgement = node.via?.mine ? judged(node.via) : null
  tip.innerHTML = `<div class="head"><b>${escape(node.label)}</b><span>${escape(node.opening || t('common.startingPosition'))}</span></div>
    <div>${escape(lineText(node.line) || t('common.noMoves'))}</div>
    <div>${escape(t('games.tooltipResults', { games: t('count.games', { count: node.games }), won: percent(node.win, total), drawn: percent(node.draw, total), lost: percent(node.loss, total) }))}</div>
    ${judgement ? `<div><span class="q-text q-${judgement.quality}">${escape(describe(node.via, judgement))}</span></div>` : ''}`
  placeTooltip(tip, event)
}

function sanOf(fen, uci) {
  try {
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san
  } catch {
    return uci
  }
}

function renderLegend() {
  $('legend').innerHTML = [
    ...Object.entries(qualities).map(([quality, name]) => `<li><span class="dot" style="background: var(--q-${quality})"></span>${escape(name)}</li>`),
    `<li><span class="dot" style="background: var(--q-other)"></span>${escape(t('games.opponentMove'))}</li>`,
    `<li class="waiting"><span class="dot" style="background: var(--q-pending)"></span>${escape(t('analysis.notAnalyzed'))}</li>`
  ].join('')
}

// Importing

function setupImport() {
  setupDialog($('import'), null, $('import-close'))
  $('import-open').addEventListener('click', openImport)
  for (const tab of document.querySelectorAll('[data-tab]')) tab.addEventListener('click', () => setTab(tab.dataset.tab))
  $('import-form').addEventListener('submit', event => {
    event.preventDefault()
    runImport()
  })
  $('import-cancel').addEventListener('click', () => {
    if (importer.controller) importer.controller.abort()
    else $('import').close()
  })
  $('import').addEventListener('close', () => importer.controller?.abort())
  $('files').addEventListener('change', () => readFiles($('files').files))
  const drop = $('drop')
  drop.addEventListener('dragover', event => {
    event.preventDefault()
    drop.classList.add('over')
  })
  drop.addEventListener('dragleave', () => drop.classList.remove('over'))
  drop.addEventListener('drop', event => {
    event.preventDefault()
    drop.classList.remove('over')
    readFiles(event.dataTransfer.files)
  })
  for (const id of ['username', 'player']) $(id).addEventListener('input', () => { $(id).dataset.auto = 'false' })
  let pasteTimer = 0
  $('paste').addEventListener('input', () => {
    clearTimeout(pasteTimer)
    pasteTimer = setTimeout(detectPlayer, 300)
  })
  $('apply').addEventListener('click', () => {
    const session = { ...state.session, settings: readSettings() }
    $('import').close()
    start(session, { side: state.side, moves: state.moves })
  })
  setTab('lichess')
}

function openImport() {
  prepareImport()
  $('import').showModal()
}

function prepareImport() {
  const settings = state.session?.settings ?? defaults
  $('plies').value = String(settings.plies)
  $('depth').value = String(settings.depth)
  $('keep-label').hidden = !state.session
  $('keep').checked = false
  $('apply').hidden = !state.session
  setTab(importer.tab)
}

function setTab(tab) {
  importer.tab = tab
  for (const button of document.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === tab))
  document.querySelector('[data-panel="online"]').hidden = tab === 'file'
  document.querySelector('[data-panel="file"]').hidden = tab !== 'file'
  if (tab !== 'file') {
    $('speeds').innerHTML = Object.entries(speeds[tab])
      .map(([value, name]) => `<label class="chip"><input type="checkbox" value="${value}" checked><span>${escape(name)}</span></label>`)
      .join('')
    $('online-note').textContent = tab === 'lichess'
      ? t('import.lichessNote')
      : t('import.chesscomNote')
    const last = state.session?.games.find(game => game.source === tab)?.player
    if (last && (!$('username').value || $('username').dataset.auto === 'true')) {
      $('username').value = last
      $('username').dataset.auto = 'true'
    }
  }
  message('')
}

async function readFiles(files) {
  importer.files = await Promise.all([...files].map(async file => ({ name: file.name, text: await file.text() })))
  detectPlayer()
}

function detectPlayer() {
  const text = [...importer.files.map(file => file.text), $('paste').value].join('\n\n')
  const parsed = text.trim() ? parsePgn(text) : []
  const names = players(parsed)
  $('player-list').innerHTML = names.slice(0, 8).map(entry => `<option value="${escape(entry.name)}">${escape(t('count.games', { count: entry.games }))}</option>`).join('')
  if (names.length && (!$('player').value || $('player').dataset.auto === 'true')) {
    $('player').value = names[0].name
    $('player').dataset.auto = 'true'
  }
  const fileNames = importer.files.map(file => file.name).join(', ')
  $('files-note').textContent = parsed.length
    ? t(names.length ? 'import.detectedPlayerGames' : 'import.detectedGames', { files: fileNames ? t('import.filePrefix', { files: fileNames }) : "", count: parsed.length, name: names[0]?.name, played: names[0]?.games ?? 0 })
    : t('import.filesNote')
}

// partial, when given, holds games Chess.com sent before it stopped answering: { text, count, names }.
async function runImport(partial = null) {
  if (importer.controller) return
  const controller = new AbortController()
  importer.controller = controller
  setBusy(true)
  let names = []
  try {
    let text
    const tab = importer.tab
    if (partial) {
      text = partial.text
      names = partial.names
    } else if (tab === 'file') {
      text = [...importer.files.map(file => file.text), $('paste').value].join('\n\n')
      names = [$('player').value]
      if (!text.trim()) throw new Error(t('import.choosePgn'))
      if (!names[0].trim()) throw new Error(t('import.enterPlayer'))
    } else {
      const username = $('username').value.trim()
      const chosen = [...$('speeds').querySelectorAll('input:checked')].map(input => input.value)
      if (!username) throw new Error(t('import.enterUsername'))
      if (!chosen.length) throw new Error(t('import.chooseSpeed'))
      const options = { max: Number($('max').value), speeds: chosen, signal: controller.signal, onProgress: message }
      names = [username]
      text = tab === 'lichess' ? await fetchLichess(username, options) : await fetchChessCom(username, options)
    }
    message(t('import.reading'))
    const parsed = parsePgn(text)
    const { games } = gamesOf(parsed, names, tab)
    if (!games.length) {
      throw new Error(parsed.length
        ? t('import.noStandardGames', { count: parsed.length, name: names[0] })
        : t('import.noGames'))
    }
    const keep = $('keep').checked && state.session
    const session = { games: mergeGames(keep ? state.session.games : [], games), settings: readSettings(), imported: new Date().toISOString() }
    $('import').close()
    start(session)
  } catch (error) {
    if (error.name === 'AbortError') return message(t('import.stopped'))
    const actions = []
    if (error.partial) actions.push({ label: t('import.partial', { count: error.partial.count }), run: () => runImport({ ...error.partial, names }) })
    if (error.file) actions.push({ label: t('import.usePgn'), run: showFileHelp })
    message(error.message, true, actions)
  } finally {
    importer.controller = null
    setBusy(false)
  }
}

// The PGN file tab, with the explanation of how to download your games open.
function showFileHelp() {
  setTab('file')
  document.querySelector('.howto').open = true
}

function readSettings() {
  return { plies: Number($('plies').value), depth: Number($('depth').value) }
}

function setBusy(busy) {
  $('import-submit').disabled = busy
  $('import-cancel').textContent = busy ? t('common.stop') : t('common.cancel')
  for (const element of $('import-form').querySelectorAll('input, select, textarea, [data-tab], #apply')) element.disabled = busy
}

// actions: buttons under the message, as [{ label, run }].
function message(text, error = false, actions = []) {
  const box = $('import-message')
  box.textContent = text
  box.classList.toggle('error', error)
  if (!actions.length) return
  const row = document.createElement('span')
  row.className = 'message-actions'
  for (const { label, run } of actions) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.addEventListener('click', run)
    row.append(button)
  }
  box.append(row)
}

function renderAbout() {
  $('about-body').innerHTML = `
    <p>${escape(t('about.playerGraph'))}</p>
    <p>${escape(t('about.judging'))}</p>
    <p>${escape(t('about.privacy'))}</p>
    <h3>${escape(t('about.credits'))}</h3>
    <ul>
      <li>${html('about.stockfish', { worker: raw(link('https://github.com/nmrugg/stockfish.js', 'Stockfish.js')), engine: raw(link('https://stockfishchess.org', 'Stockfish')), license: raw(link('vendor/stockfish.LICENSE.txt', 'GPL 3.0')), source: raw(link('https://github.com/nmrugg/stockfish.js', 'nmrugg/stockfish.js')) })}</li>
      <li>${html('about.apis', { lichess: raw(link('https://lichess.org/api', t('about.lichessApi'))), chesscom: raw(link('https://www.chess.com/news/view/published-data-api', t('about.chesscomApi'))) })}</li>
      <li>${html('about.openingNames', { openings: raw(link('https://github.com/lichess-org/chess-openings', 'lichess-org/chess-openings')) })}</li>
      <li>${html('about.pieces', { artist: raw(link('https://commons.wikimedia.org/wiki/User:Cburnett', 'Colin M.L. Burnett')), license: raw(link('https://creativecommons.org/licenses/by-sa/3.0/', 'CC BY-SA 3.0')) })}</li>
      <li>${html('about.libraries', { chess: raw(link('https://github.com/jhlywa/chess.js', 'chess.js')), force: raw(link('https://d3js.org/d3-force', 'd3-force')) })}</li>
    </ul>
    <h3>${escape(t('about.sourceCode'))}</h3>
    <p>${html('about.repository', { repository: raw(link('https://github.com/joshuadam/chess-visualization', 'joshuadam/chess-visualization')) })}</p>
    <p>${escape(t('about.independent'))}</p>`
}
