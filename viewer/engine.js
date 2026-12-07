import { t, decimal } from './i18n.js'
// Runs Stockfish in Web Workers. Each worker is one single-threaded engine, so several positions are analyzed at the same time
// without SharedArrayBuffer or special server headers. Every worker keeps one CPU thread fully busy, and a browser cannot
// lower their priority, so the number of workers is how much of the computer Stockfish takes.

export const MATE = 100000

export function cpuThreads() {
  return navigator.hardwareConcurrency || 2
}

// The most workers: one thread is always left for the page, and more than 16 only costs memory.
export function maxWorkers() {
  return Math.max(1, Math.min(16, cpuThreads() - 1))
}

// A quarter of the threads by default, so the computer stays usable.
export function defaultWorkers() {
  return Math.max(1, Math.min(maxWorkers(), Math.floor(cpuThreads() / 4)))
}

export function createEngine(url, initial = defaultWorkers()) {
  const queue = []
  let size = initial
  const slots = Array.from({ length: size }, () => spawn())
  let failure = null

  function spawn() {
    const slot = { worker: new Worker(url), job: null, info: null, ready: false, dead: false }
    slot.worker.onmessage = ({ data }) => {
      if (typeof data !== 'string') return
      if (data === 'uciok') {
        slot.worker.postMessage('setoption name Hash value 16')
        slot.worker.postMessage('isready')
      } else if (data === 'readyok' && !slot.ready) {
        slot.ready = true
        dispatch()
      } else if (slot.job) {
        read(slot, data)
      }
    }
    slot.worker.onerror = event => {
      event.preventDefault?.()
      slot.dead = true
      slot.job?.reject(new Error('Stockfish stopped'))
      slot.job = null
      if (slots.every(other => other.dead)) {
        failure = new Error(event.message || t('analysis.cannotStart'))
        for (const job of queue.splice(0)) job.reject(failure)
      } else {
        dispatch()
      }
    }
    slot.worker.postMessage('uci')
    return slot
  }

  // Stops idle workers above the size. A busy one stops when its position is done.
  function retire() {
    let extra = slots.filter(slot => !slot.dead).length - size
    for (const slot of [...slots].reverse()) {
      if (extra <= 0) return
      if (slot.dead || slot.job) continue
      slot.worker.terminate()
      slots.splice(slots.indexOf(slot), 1)
      extra--
    }
  }

  function read(slot, line) {
    if (line.startsWith('info ') && line.includes(' score ') && !line.includes('bound')) {
      const depth = /\bdepth (\d+)/.exec(line)
      const score = /\bscore (cp|mate) (-?\d+)/.exec(line)
      const pv = /\bpv (.+)$/.exec(line)
      if (depth && score) slot.info = { depth: Number(depth[1]), kind: score[1], value: Number(score[2]), pv: pv ? pv[1].split(' ').slice(0, 8) : [] }
    } else if (line.startsWith('bestmove')) {
      const job = slot.job
      const best = line.split(' ')[1]
      slot.job = null
      job.resolve(result(job, slot.info, best === '(none)' ? null : best))
      retire()
      dispatch()
    }
  }

  // The score from White's point of view, in centipawns. A mate in n is MATE - n, so 0 moves to mate is the biggest.
  function result(job, info, best) {
    const turn = job.fen.split(' ')[1]
    const { kind = 'mate', value = 0, depth = 0, pv = [] } = info ?? {}
    const cp = kind === 'cp' ? value : value > 0 ? MATE - value : -MATE - value
    return { depth: Math.max(depth, job.depth), cp: turn === 'w' ? cp : -cp, best, pv }
  }

  function dispatch() {
    let busy = slots.filter(slot => slot.job).length
    for (const slot of slots) {
      if (!queue.length || busy >= size) return
      if (!slot.ready || slot.dead || slot.job) continue
      busy++
      const job = queue.shift()
      slot.job = job
      slot.info = null
      slot.worker.postMessage(`position fen ${job.fen}`)
      slot.worker.postMessage(`go depth ${job.depth}`)
    }
  }

  return {
    get size() {
      return size
    },
    // Starts workers at once when the size grows. When it shrinks, the extra workers stop after their position.
    resize(next) {
      size = Math.max(1, next)
      while (slots.filter(slot => !slot.dead).length < size) slots.push(spawn())
      retire()
      dispatch()
    },
    analyze(fen, depth) {
      if (failure) return Promise.reject(failure)
      return new Promise((resolve, reject) => {
        queue.push({ fen, depth, resolve, reject })
        dispatch()
      })
    },
    terminate() {
      for (const slot of slots) slot.worker.terminate()
    }
  }
}

// The chance to win, from -1 to 1, as Lichess computes it from centipawns.
export function winChance(cp) {
  if (Math.abs(cp) > MATE - 1000) return Math.sign(cp)
  const clamped = Math.max(-1000, Math.min(1000, cp))
  return 2 / (1 + Math.exp(-0.00368208 * clamped)) - 1
}

export const qualities = {
  best: t('quality.best'),
  good: t('quality.good'),
  inaccuracy: t('quality.inaccuracy'),
  mistake: t('quality.mistake'),
  blunder: t('quality.blunder')
}
export const severity = { best: 0, good: 0, inaccuracy: 1, mistake: 2, blunder: 3 }

// Judges a move by how much it lowers the mover's chance to win, with the thresholds of Lichess:
// 0.1 is an inaccuracy, 0.2 a mistake and 0.3 a blunder, on the scale from -1 to 1.
export function judge(turn, uci, before, after) {
  const sign = turn === 'w' ? 1 : -1
  const drop = Math.max(0, sign * (winChance(before.cp) - winChance(after.cp)))
  const clamp = cp => Math.max(-1000, Math.min(1000, cp))
  const pawns = Math.max(0, sign * (clamp(before.cp) - clamp(after.cp))) / 100
  const quality = uci === before.best ? 'best' : drop < 0.1 ? 'good' : drop < 0.2 ? 'inaccuracy' : drop < 0.3 ? 'mistake' : 'blunder'
  return { quality, drop, pawns }
}

export function formatScore(cp) {
  const minus = '−'
  if (Math.abs(cp) > MATE - 1000) {
    const moves = MATE - Math.abs(cp)
    return moves === 0 ? t('analysis.checkmate') : `${cp < 0 ? minus : ''}#${moves}`
  }
  const pawns = decimal(cp / 100, 2)
  return cp > 0 ? `+${pawns}` : cp < 0 ? pawns.replace('-', minus) : decimal(0, 2)
}
