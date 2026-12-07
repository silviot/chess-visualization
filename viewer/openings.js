import { locale } from './i18n.js'

const translatedLanguages = new Set(['it', 'fr', 'es', 'de'])

// Catalogs use the complete English name as identity: ECO alone does not identify a variation.
export function createOpeningNames(catalog = {}) {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) catalog = {}
  return name => Object.hasOwn(catalog, name) && typeof catalog[name] === 'string' ? catalog[name] : name
}

// Fetch only the selected language. A missing catalog must not prevent playing/importing games.
export async function loadOpeningNames(language = locale, fetcher = globalThis.fetch) {
  if (!translatedLanguages.has(language)) return createOpeningNames()
  try {
    const response = await fetcher(new URL(`./opening-names/${language}.json`, import.meta.url))
    if (!response.ok) return createOpeningNames()
    return createOpeningNames(await response.json())
  } catch {
    return createOpeningNames()
  }
}

export const normalizeOpeningSearch = text => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function openingMatches(node, query) {
  const normalized = normalizeOpeningSearch(query)
  if (!normalized) return false
  return [node.opening, node.openingOriginal].some(name => normalizeOpeningSearch(name).includes(normalized))
    || normalizeOpeningSearch(node.eco) === normalized
}
