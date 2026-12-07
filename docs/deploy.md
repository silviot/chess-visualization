# Deploy to pgs.sh

The project is deployed to `pgs.sh:/aperture/` as static files. An SSH key authorized on pgs.sh and `rsync` are required. No games are uploaded by visitors: PGN imports and Stockfish analysis run in their browser.

## Prepare the dataset

Use a graph generated from your own licensed PGN files, or reuse the public master-game graph from the original project:

```sh
npm ci
mkdir -p output
curl --fail --location --show-error \
  https://chess-visualization.joshuadam.com/data/graph.json \
  --output output/graph.json
```

This public graph contains 5,000 positions from 425,573 games in the Lichess broadcast database. The graph is prepared by [joshuadam/chess-visualization](https://github.com/joshuadam/chess-visualization), and its data is licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Keep the source, license and attribution when republishing it. Its nodes, links and counts are not changed by localization.

## Review, commit and export

Run `npm test`, review the diff, commit and push before deploying. Then export the current committed viewer while preserving the original graph metadata and attribution:

```sh
node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const { meta } = JSON.parse(fs.readFileSync('output/graph.json', 'utf8'))
const attribution = 'Graph from https://chess-visualization.joshuadam.com by joshuadam/chess-visualization; https://creativecommons.org/licenses/by-sa/4.0/.'
execFileSync('npm', [
  'run', 'export', '--', '--out', 'site',
  '--source', meta.source,
  '--source-url', meta.sourceUrl,
  '--source-note', `${meta.sourceNote} ${attribution}`
], { stdio: 'inherit' })
fs.writeFileSync('site/data/ATTRIBUTION.txt', [
  'Opening graph: https://chess-visualization.joshuadam.com/data/graph.json',
  'Prepared by: joshuadam/chess-visualization (https://github.com/joshuadam/chess-visualization)',
  `Source: ${meta.source} (${meta.sourceUrl})`,
  meta.sourceNote,
  'License: CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)',
  'Graph nodes, links and counts unchanged; interface localized in this fork.',
  ''
].join('\n'))
fs.writeFileSync('site/deployment.json', JSON.stringify({
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  deployedAt: new Date().toISOString(),
  languages: ['en', 'it', 'fr', 'es', 'de'],
  openingNames: Object.keys(JSON.parse(fs.readFileSync('site/opening-names/it.json', 'utf8'))).length,
  positions: meta.positions,
  games: meta.games
}, null, 2) + '\n')
JS
```

For a different graph, use its own metadata and license rather than the attribution above. `site/` and `output/` are generated and intentionally ignored by Git. Exporting copies the JavaScript catalogs, chess pieces, vendor libraries and licenses, including the Stockfish WebAssembly engine.

## Upload and verify

```sh
rsync --delete -rv site/ pgs.sh:/aperture/
```

The trailing slash uploads the *contents* of `site/`. This replaces only the files in the `aperture` project, not other pgs.sh projects. For an existing deployment, download a backup first:

```sh
rsync -rv pgs.sh:/aperture/ /tmp/aperture-before-deploy/
```

Use the public URL printed by pgs.sh. Check `deployment.json` against the pushed commit and test:

- The main graph and `data/graph.json` (5,000 positions for the master dataset).
- Both pages in all five languages, including `?lang=it`, `?lang=fr`, `?lang=es` and `?lang=de`.
- Language switching, position hashes and navigation between pages.
- Localized opening names on both pages; searches using local names, original English names, ECO codes and accent-free spelling.
- PGN import, Stockfish analysis and the `.wasm` response.
- The populated sidebar at desktop and mobile widths, not just the empty import screen.
- The About dialog, attribution and vendor license files.

Changing language reloads the page and clears imported games, as documented in [i18n.md](i18n.md).
