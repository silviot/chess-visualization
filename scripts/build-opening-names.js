import { readFile, mkdir, writeFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const languages = ['it', 'fr', 'es', 'de']
async function table(path) {
  const [header, ...lines] = (await readFile(new URL(path, root), 'utf8')).trimEnd().split(/\r?\n/).map(line => line.split('\t'))
  if (new Set(lines.map(columns => columns[0])).size !== lines.length) throw new Error(`Duplicate translation key in ${path}`)
  return Object.fromEntries(lines.map(columns => {
    if (columns.length !== header.length || columns.some(value => !value)) throw new Error(`Invalid translation row: ${columns[0]}`)
    return [columns[0], Object.fromEntries(header.slice(1).map((lang, i) => [lang, columns[i + 1]]))]
  }))
}
const phrases = await table('data/i18n/opening-phrases.tsv')
const adjectives = await table('data/i18n/opening-adjectives.tsv')
const descriptors = await table('data/i18n/opening-descriptors.tsv')
// Label, Romance grammatical gender, German grammatical gender.
const types = {
  Opening: ['apertura', 'ouverture', 'apertura', 'Eröffnung', 'f', 'f'],
  Defense: ['difesa', 'défense', 'defensa', 'Verteidigung', 'f', 'f'],
  Game: ['partita', 'partie', 'partida', 'Spiel', 'f', 'n'],
  Variation: ['variante', 'variante', 'variante', 'Variante', 'f', 'f'],
  Line: ['linea', 'ligne', 'línea', 'Variante', 'f', 'f'],
  Attack: ['attacco', 'attaque', 'ataque', 'Angriff', 'm', 'm'],
  Counterattack: ['contrattacco', 'contre-attaque', 'contraataque', 'Gegenangriff', 'm', 'm'],
  Gambit: ['gambetto', 'gambit', 'gambito', 'Gambit', 'm', 'n'],
  Countergambit: ['controgambetto', 'contre-gambit', 'contragambito', 'Gegengambit', 'm', 'n'],
  System: ['sistema', 'système', 'sistema', 'System', 'm', 'n'],
  Formation: ['formazione', 'formation', 'formación', 'Aufbau', 'f', 'm'],
  Setup: ['impianto', 'dispositif', 'esquema', 'Aufbau', 'm', 'm'],
  Trap: ['trappola', 'piège', 'trampa', 'Falle', 'f', 'f'],
  Plan: ['piano', 'plan', 'plan', 'Plan', 'm', 'm'],
  Position: ['posizione', 'position', 'posición', 'Stellung', 'f', 'f'],
  Retreat: ['ritirata', 'retraite', 'retirada', 'Rückzug', 'f', 'm'],
  Extension: ['estensione', 'extension', 'extensión', 'Erweiterung', 'f', 'f'],
  Invitation: ['invito', 'invitation', 'invitación', 'Einladung', 'm', 'f'],
  Hybrid: ['ibrido', 'hybride', 'híbrido', 'Hybrid', 'm', 'm'],
  Refutation: ['confutazione', 'réfutation', 'refutación', 'Widerlegung', 'f', 'f'],
  Transfer: ['trasposizione', 'transposition', 'transposición', 'Übergang', 'f', 'm'],
  Sacrifice: ['sacrificio', 'sacrifice', 'sacrificio', 'Opfer', 'm', 'n']
}
const genderFor = (type, language) => language === 'fr' ? ({ Attack: 'f', Counterattack: 'f', Invitation: 'f', Trap: 'm' }[type] ?? types[type][4]) : types[type][4]
const capitalize = text => text[0].toUpperCase() + text.slice(1)
const typePattern = new RegExp(`^(.*?) (${Object.keys(types).join('|')})$`)
const properNames = new Set()
const germanAdjectiveStarts = new Set([...Object.values(adjectives), ...Object.values(descriptors)].flatMap(row => ['e', 'er', 'es'].map(ending => capitalize(row.de) + ending)))
const lowerGermanAdjective = text => { const first = text.split(' ')[0]; return germanAdjectiveStarts.has(first) ? first.toLowerCase() + text.slice(first.length) : text }
function grammaticalForm(value, language, gender = 'f', germanGender = 'f') {
  if (language === 'de') return capitalize(value) + ({ f: 'e', m: 'er', n: 'es' }[germanGender])
  const forms = value.split('|')
  return forms[gender === 'f' && forms.length > 1 ? 1 : 0]
}
function descriptor(name, language, gender, germanGender) {
  if (language === 'de' && ['Exchange', 'Advance', 'Main'].includes(name)) return { value: adjectives[name][language], compound: true }
  if (adjectives[name]) return { value: grammaticalForm(adjectives[name][language], language, gender, germanGender), adjective: true }
  if (descriptors[name]) {
    const value = descriptors[name][language]
    const adjective = value.includes('|') || (language === 'de' && /(?:isch|genommen)$/.test(value))
    return { value: adjective ? grammaticalForm(value, language, gender, germanGender) : value, adjective, compound: language === 'de' && !adjective }
  }
  const nested = typePattern.exec(name)
  if (nested) {
    const translated = phrase(name, language)
    if (language === 'de') return { value: translated }
    const articles = { it: { Attack: 'dell’', Opening: 'dell’', Defense: 'della ', Gambit: 'del ', Countergambit: 'del ', Game: 'della ' }, fr: { Attack: 'de l’', Opening: 'de l’', Defense: 'de la ', Gambit: 'du ', Countergambit: 'du ', Game: 'de la ' }, es: { Attack: 'del ', Opening: 'de la ', Defense: 'de la ', Gambit: 'del ', Countergambit: 'del ', Game: 'de la ' } }
    return { value: (articles[language][nested[2]] ?? {it:'di ',fr:'de ',es:'de '}[language]) + translated[0].toLowerCase() + translated.slice(1) }
  }
  const last = name.split(' ').at(-1)
  if (adjectives[last] && name.includes(' ')) {
    const rest = descriptor(name.slice(0, -last.length - 1), language, gender, germanGender)
    const adjective = grammaticalForm(adjectives[last][language], language, gender, germanGender)
    return { value: language === 'de' ? `${adjective} ${rest.value}` : `${rest.value} ${adjective}` }
  }
  const first = name.split(' ')[0]
  if (adjectives[first] && name.includes(' ')) {
    const rest = descriptor(name.slice(first.length + 1), language, gender, germanGender)
    const adjective = grammaticalForm(adjectives[first][language], language, gender, germanGender)
    return { value: language === 'de' ? `${adjective} ${rest.value}` : `${rest.value} ${adjective}`, adjective: false }
  }
  // Eponyms, geographic labels and coined nicknames are names, not English prose.
  // Never translate substrings inside a person's name (e.g. "Short" or "Bird").
  const value = name.replace(/'s$/, '').replace(/ and /g, { it: ' e ', fr: ' et ', es: ' y ', de: ' und ' }[language])
  properNames.add(name)
  return { value, adjective: false }
}
function phrase(name, language) {
  if (phrases[name]) return phrases[name][language]
  const withMove = /^with (.+)$/.exec(name)
  if (withMove && typePattern.test(withMove[1])) return `${{it:'con',fr:'avec',es:'con',de:'mit'}[language]} ${phrase(withMove[1], language)}`
  if (withMove) return `${{ it: 'con', fr: 'avec', es: 'con', de: 'mit' }[language]} ${withMove[1].replace(/ and /g, { it: ' e ', fr: ' et ', es: ' y ', de: ' und ' }[language])}`
  if (name.startsWith('Reversed ')) {
    const base = phrase(name.slice(9), language)
    return `${base} ${{it:'a colori invertiti',fr:'inversée',es:'invertida',de:'mit vertauschten Farben'}[language]}`
  }
  if (/^(Early|Delayed) (?:\.\. )?[a-hNBKRQ]/.test(name) && /[a-h][1-8]/.test(name)) {
    const [modifier, ...move] = name.split(' ')
    return `${move.join(' ')} ${{it:modifier==='Early'?'precoce':'ritardata',fr:modifier==='Early'?'précoce':'différé',es:modifier==='Early'?'temprano':'diferido',de:modifier==='Early'?'früh':'verzögert'}[language]}`
  }
  if (/^(Anti|Pseudo)-/.test(name) && adjectives[name.slice(name.indexOf('-') + 1)]) {
    const split = name.indexOf('-')
    return name.slice(0, split + 1) + phrase(name.slice(split + 1), language).toLowerCase()
  }
  const suffix = /^(.*?) (Accepted|Declined|Deferred|Reversed)$/.exec(name)
  if (suffix) {
    const type = typePattern.exec(suffix[1])?.[2] ?? 'Gambit'
    const gender = genderFor(type, language), germanGender = types[type][5]
    const base = phrase(suffix[1], language)
    if (language === 'de' && suffix[2] === 'Reversed') return `${base} mit vertauschten Farben`
    const adjective = grammaticalForm(adjectives[suffix[2]][language], language, gender, germanGender)
    return language === 'de' ? `${adjective} ${lowerGermanAdjective(base)}` : `${base} ${adjective}`
  }
  const typed = typePattern.exec(name)
  if (typed) {
    const labels = types[typed[2]], label = labels[languages.indexOf(language)]
    const part = descriptor(typed[1], language, labels[4], labels[5])
    if (language === 'de') {
      if (part.adjective) return `${part.value} ${label}`
      if (part.compound) return part.value + label.toLowerCase()
      // Adjectives attached to an eponym keep the compound at the end.
      const split = part.value.lastIndexOf(' ')
      if (adjectives[typed[1].split(' ')[0]] && split > 0) return `${part.value.slice(0, split + 1)}${part.value.slice(split + 1)}-${label}`
      return `${part.value}-${label}`
    }
    const gender = genderFor(typed[2], language)
    const translated = gender === labels[4] ? part : descriptor(typed[1], language, gender, labels[5])
    return capitalize(`${label} ${translated.value}`)
  }
  if (types[name]) return capitalize(types[name][languages.indexOf(language)])
  if (adjectives[name]) return capitalize(grammaticalForm(adjectives[name][language], language))
  if (descriptors[name]) return capitalize(descriptor(name, language, 'f', 'f').value)
  if (adjectives[name.split(' ')[0]] && name.includes(' ')) return capitalize(descriptor(name, language, 'f', 'f').value)
  return name
}
const rows = (await readFile(new URL('data/openings.tsv', root), 'utf8')).trimEnd().split(/\r?\n/).slice(1).map(line => line.split('\t'))
const names = [...new Set(rows.map(row => row[1]))].sort()
await mkdir(new URL('viewer/opening-names/', root), { recursive: true })
for (const language of languages) {
  const catalog = Object.fromEntries(names.map(name => [name, name.split(':').map(clause => clause.trim().split(',').map(part => phrase(part.trim(), language)).join(', ')).join(language === 'fr' ? ' : ' : ': ')]))
  const file = new URL(`viewer/opening-names/${language}.json`, root)
  const content = JSON.stringify(catalog, null, 2) + '\n'
  if (process.argv.includes('--check')) {
    if (await readFile(file, 'utf8') !== content) throw new Error(`Stale ${language} opening catalog; run npm run openings:build`)
  } else await writeFile(file, content)
  console.log(`${language}: ${names.length} opening names`)
}
if (process.argv.includes('--audit')) {
  await writeFile('/tmp/opening-name-labels.txt', [...properNames].sort().join('\n') + '\n')
  console.log('Review preserved labels in /tmp/opening-name-labels.txt')
}
