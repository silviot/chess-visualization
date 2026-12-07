import english from './locales/en.js'
import italian from './locales/it.js'
import french from './locales/fr.js'
import spanish from './locales/es.js'
import german from './locales/de.js'

// Register future translations here. Missing messages fall back to English.
export const locales = {
  en: { name: 'English', format: 'en-US', messages: english },
  it: { name: 'Italiano', format: 'it-IT', messages: italian },
  fr: { name: 'Français', format: 'fr-FR', messages: french },
  es: { name: 'Español', format: 'es-ES', messages: spanish },
  de: { name: 'Deutsch', format: 'de-DE', messages: german }
}
export const defaultLocale = 'en'

export function resolveLocale(requested, catalogs = locales) {
  if (typeof requested !== 'string') return null
  const tag = requested.toLowerCase().replaceAll('_', '-')
  return Object.keys(catalogs).find(key => key.toLowerCase() === tag)
    ?? Object.keys(catalogs).find(key => key.toLowerCase() === tag.split('-')[0])
    ?? null
}

// URL > saved choice > browser languages > English. No storage is required.
export function detectLocale({ search = '', storage, languages = [] } = {}, catalogs = locales) {
  const query = resolveLocale(new URLSearchParams(search).get('lang'), catalogs)
  if (query) return query
  try {
    const saved = resolveLocale(storage?.getItem('language'), catalogs)
    if (saved) return saved
  } catch {}
  for (const language of languages) {
    const match = resolveLocale(language, catalogs)
    if (match) return match
  }
  return defaultLocale
}

export const escapeHtml = text => String(text).replace(/[&<>"']/g, c => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)
const trusted = Symbol('trusted translation markup')
// Only use with markup built by the application, never with raw user/API data.
export const raw = value => ({ [trusted]: true, value: String(value) })

// Pure factory: also used by tests and tooling, without a DOM or browser globals.
export function createI18n(requested = defaultLocale, catalogs = locales) {
  const locale = resolveLocale(requested, catalogs) ?? defaultLocale
  const format = catalogs[locale].format ?? locale
  const plurals = new Intl.PluralRules(format)
  const fallbackPlurals = new Intl.PluralRules(catalogs[defaultLocale].format ?? defaultLocale)
  const numberFormat = new Intl.NumberFormat(format)
  const percentFormat = new Intl.NumberFormat(format, { style: 'percent', maximumFractionDigits: 0 })
  const decimalFormats = new Map()

  function message(key, params) {
    const localized = catalogs[locale].messages[key]
    const fallback = catalogs[defaultLocale].messages[key]
    if (localized && typeof localized === 'object') {
      return localized[plurals.select(Number(params.count))] ?? localized.other
        ?? (typeof fallback === 'object' ? fallback[fallbackPlurals.select(Number(params.count))] ?? fallback.other : fallback) ?? key
    }
    if (typeof localized === 'string') return localized
    if (fallback && typeof fallback === 'object') return fallback[fallbackPlurals.select(Number(params.count))] ?? fallback.other ?? key
    return fallback ?? key
  }

  function render(key, params, html) {
    return message(key, params).replace(/\{(\w+)\}/g, (placeholder, name) => {
      if (!Object.hasOwn(params, name)) return placeholder
      const value = typeof params[name] === 'number' ? numberFormat.format(params[name]) : params[name]
      if (html && value?.[trusted]) return value.value
      return html ? escapeHtml(value) : String(value)
    })
  }

  return {
    locale,
    t: (key, params = {}) => render(key, params, false),
    // Catalog markup is trusted; interpolated values are escaped unless explicitly marked raw().
    html: (key, params = {}) => render(key, params, true),
    number: value => numberFormat.format(value),
    decimal: (value, digits = 2) => {
      if (!decimalFormats.has(digits)) decimalFormats.set(digits, new Intl.NumberFormat(format, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }))
      return decimalFormats.get(digits).format(value)
    },
    percent: (value, total) => percentFormat.format(total ? value / total : 0),
    date: (value, options = {}) => new Intl.DateTimeFormat(format, options).format(value),
    list: (values, type = 'disjunction') => new Intl.ListFormat(format, { style: 'long', type }).format(values)
  }
}

let storage
try { storage = globalThis.localStorage } catch {}
const active = createI18n(detectLocale({ search: globalThis.location?.search, storage, languages: globalThis.navigator?.languages }))
export const { locale, t, html, number, decimal, percent, date, list } = active

export function translatePage(root = document) {
  for (const element of root.querySelectorAll('[data-i18n], [data-i18n-html], [data-i18n-attrs]')) {
    const params = JSON.parse(element.getAttribute('data-i18n-params') ?? '{}')
    if (element.hasAttribute('data-i18n')) element.textContent = t(element.dataset.i18n, params)
    if (element.hasAttribute('data-i18n-html')) element.innerHTML = html(element.dataset.i18nHtml, params)
    for (const entry of (element.dataset.i18nAttrs ?? '').split(';').filter(Boolean)) {
      const [attribute, key] = entry.split(':')
      element.setAttribute(attribute, t(key, params))
    }
  }
}

// Apply before fetching data, so labels/metadata do not depend on network requests.
export function setupI18n() {
  document.documentElement.lang = locale
  translatePage()
  if (new URLSearchParams(location.search).has('lang')) {
    try { storage?.setItem('language', locale) } catch {}
  }
  // Preserve explicit language in navigation, including when storage is disabled.
  function localizeLink(anchor) {
    const url = new URL(anchor.href, location.href)
    if (url.origin !== location.origin || !/\/(?:index\.html|games\.html)?$/.test(url.pathname)) return
    url.searchParams.set('lang', locale)
    anchor.href = url.href
  }
  for (const anchor of document.querySelectorAll('a[href]')) localizeLink(anchor)
  // Includes dynamically rendered About links and opening links in a new tab.
  const onLink = event => {
    const anchor = event.target.closest?.('a[href]')
    if (anchor) localizeLink(anchor)
  }
  document.addEventListener('click', onLink)
  document.addEventListener('auxclick', onLink)
  // No redundant selector while English is the only registered language.
  if (Object.keys(locales).length < 2) return
  const select = document.createElement('select')
  select.className = 'language-select btn btn-sm'
  select.setAttribute('aria-label', t('language.select'))
  for (const [value, { name }] of Object.entries(locales)) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = name
    option.selected = value === locale
    select.append(option)
  }
  select.addEventListener('change', () => {
    try { storage?.setItem('language', select.value) } catch {}
    const url = new URL(location.href)
    url.searchParams.set('lang', select.value)
    location.assign(url.href)
  })
  document.querySelector('.actions')?.prepend(select)
}
