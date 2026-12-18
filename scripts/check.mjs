/**
 * Bundle checks that do not require installing DSH: manifest exports, locale
 * metadata, patch, icon, and the Client's theme-token discipline.
 */
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const require = (condition, message) => {
  if (!condition) failures.push(message)
}

const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
require(manifest.name === 'dsh-session-trash', 'package.json name must be dsh-session-trash')
require(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version), 'package.json must have a SemVer version')
require(manifest.type === 'module', 'package.json must declare type: module')
require(manifest.exports?.['.'] === './index.js', 'exports "." must target ./index.js')
require(manifest.exports?.['./client'] === './client.js', 'exports "./client" must target ./client.js')
require(manifest.exports?.['./icon'] === './icon.svg', 'exports "./icon" must target ./icon.svg')
require(manifest.exports?.['./locale/*.json'] === './locale/*.json', 'exports must include locale JSON files')
require(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch must name cordis.patch.yml')
require(manifest.dsh?.client?.platform === 'web', 'dsh.client.platform must be web')
require(Array.isArray(manifest.dsh?.client?.inject) && manifest.dsh.client.inject.length > 0, 'dsh.client.inject must list the UI packages it extends')
require(manifest.engines?.dsh === '^0.3.0-rc.4', 'engines.dsh must target the verified ^0.3.0-rc.4 line')
require(manifest.engines?.node !== undefined, 'engines.node must be declared')

const listedFiles = manifest.files ?? []
for (const expected of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE', 'locale/*.json']) {
  require(listedFiles.includes(expected), `files must include ${expected}`)
}

for (const [file, minimum] of [['index.js', 1], ['client.js', 1], ['cordis.patch.yml', 1], ['icon.svg', 1], ['README.md', 1], ['LICENSE', 1]]) {
  const info = await stat(resolve(root, file))
  require(info.isFile() && info.size >= minimum, `${file} must be a non-empty file`)
}

const patch = await readFile(resolve(root, 'cordis.patch.yml'), 'utf8')
require(patch.includes('id: session-trash'), 'cordis.patch.yml must declare the session-trash row')
require(patch.includes('name: dsh-session-trash'), 'cordis.patch.yml must insert package dsh-session-trash')

const icon = await readFile(resolve(root, 'icon.svg'), 'utf8')
require(/^<svg\b/.test(icon.trim()), 'icon.svg must be standalone SVG')
require(icon.length < 256 * 1024, 'icon.svg must stay under 256 KiB')
require(!/<script\b|on\w+=|foreignObject|<style\b/i.test(icon), 'icon.svg must not contain scripts, handlers, foreignObject, or styles')

for (const locale of ['en', 'zh']) {
  const file = resolve(root, 'locale', `${locale}.json`)
  const data = JSON.parse(await readFile(file, 'utf8'))
  require(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${locale}.json meta.title is required`)
  require(typeof data.meta?.description === 'string' && data.meta.description.length > 20, `locale/${locale}.json meta.description is required`)
}

const client = await readFile(resolve(root, 'client.js'), 'utf8')
require(!/#[0-9a-fA-F]{3,8}\b/.test(client), 'client.js must not hard-code hex colors')
require(!/\brgba?\s*\(|\bhsla?\s*\(/.test(client), 'client.js must not hard-code rgb/hsl colors')
require(!/document\.body|document\.head|createElement\(['"]div['"]\)/.test(client), 'client.js must not write DOM outside React slots')
require(!/@deepseek-ai\//.test(client), 'client.js must not import Harness Client packages')

const en = evaluateDictionary(client, 'EN')
const zh = evaluateDictionary(client, 'ZH')
const keySetsEqual = JSON.stringify(Object.keys(en).sort()) === JSON.stringify(Object.keys(zh).sort())
require(keySetsEqual, 'Client English and Chinese dictionaries must have identical key sets')

const usedKeys = new Set()
for (const match of client.matchAll(/(?<![A-Za-z0-9_$])(?:translate|t)\('([A-Za-z0-9_.-]+)'/g)) usedKeys.add(match[1])
for (const key of usedKeys) {
  require(Object.hasOwn(en, key), `static client key ${key} is missing from the English dictionary`)
  require(Object.hasOwn(zh, key), `static client key ${key} is missing from the Chinese dictionary`)
}

if (failures.length > 0) {
  console.error(`check failed:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log(`check passed: ${Object.keys(en).length} UI strings in 2 locales, ${usedKeys.size} static keys checked`)
}

function evaluateDictionary(source, binding) {
  const start = source.indexOf(`const ${binding} = {`)
  if (start < 0) throw new Error(`missing dictionary ${binding}`)
  const end = source.indexOf('\n    }\n', start)
  if (end < 0) throw new Error(`unterminated dictionary ${binding}`)
  const objectSource = source.slice(start + `const ${binding} = `.length, end + 6)
  // The dictionaries are JSON-compatible object literals; evaluate the
  // literal, not any surrounding browser code.
  return Function(`"use strict"; return (${objectSource})`)()
}
