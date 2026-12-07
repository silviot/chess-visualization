# Localized opening names

The viewer localizes opening names in Italian, French, Spanish and German, as well as its interface. English keeps the original names. Both the master graph and imported games use the same catalogs for headings, tooltips, move lists and search results.

## Identity and search

A complete English name is the lookup key, **not the ECO code**: many different openings and variations share an ECO code. For example, `Sicilian Defense: Najdorf Variation` and `Sicilian Defense: Dragon Variation` have separate translations.

Original English names remain on the viewer's nodes as `openingOriginal`. Search checks the local name, the original name and the ECO code, ignoring accents, case, punctuation and spaces. Thus `siciliana`, `Sicilian Defense`, `grunfeld` and `queens gambit` can be used without knowing the source spelling exactly. Selecting a result still uses the original SAN moves and position identity.

## Catalogs and terminology

`viewer/opening-names/{it,fr,es,de}.json` contains every distinct complete name in `data/openings.tsv`: currently 3,177 names across 3,865 source rows. Each page loads **only its selected language's catalog**. English requires no extra catalog request. An unavailable catalog or an unlisted future name falls back to the original English name without blocking the graph or PGN import.

These are application-owned translations, not official translations published by Lichess. Established chess names take precedence over literal word translations, for example:

| Original | Italian | French | Spanish | German |
| --- | --- | --- | --- | --- |
| Sicilian Defense | Difesa siciliana | Défense sicilienne | Defensa siciliana | Sizilianische Verteidigung |
| Ruy Lopez | Partita spagnola | Partie espagnole | Apertura española | Spanische Partie |
| King's Indian Defense | Difesa est-indiana | Défense est-indienne | Defensa india de rey | Königsindische Verteidigung |
| Queen's Gambit Accepted | Gambetto di donna accettato | Gambit dame accepté | Gambito de dama aceptado | Angenommenes Damengambit |

Eponyms such as Najdorf, Sämisch and Short are names, not prose to translate. Coined nicknames without an established local equivalent retain their name while the opening/variation label is localized. Conventional international names such as Giuoco Piano also remain names. Explicit phrase overrides handle established equivalents such as the Fegatello attack and the dragon variation. ECO codes and move annotations such as `Bb4+` are never translated.

## Editing and rebuilding

The complete catalogs are generated from reviewable terminology tables:

- `data/i18n/opening-phrases.tsv`: established full phrases and exceptions.
- `data/i18n/opening-adjectives.tsv`: descriptive adjectives and grammatical forms (masculine, then feminine, separated by `|` where necessary).
- `data/i18n/opening-descriptors.tsv`: piece names and other compound descriptors.
- `scripts/build-opening-names.js`: composition of types, qualifiers and variants, respecting grammatical gender. It preserves proper-name labels rather than replacing arbitrary substrings.

Run:

```sh
npm run openings:build
npm test
```

The generator produces deterministic JSON catalogs. Commit them along with terminology changes so the viewer needs no translation service or build process at runtime. To review preserved proper-name labels, run `node scripts/build-opening-names.js --audit`; it writes the label list to `/tmp/opening-name-labels.txt`.

Prefer an exact phrase override for exceptions or a conventional name instead of broad word substitutions. Review generated names when updating terminology or the source opening list. Test both pages and both local and English search terms. The tests verify full key coverage, move-annotation preservation, standard opening names, safe fallback and repertoire position identity.

The source opening list is from [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (CC0). The canonical source TSV and graph remain unchanged; localization is a presentation layer and is included automatically by static export.
