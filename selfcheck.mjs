import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const failures = []

function requireCheck(condition, message) {
  if (!condition) failures.push(message)
}

async function listJavaScriptFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await listJavaScriptFiles(path))
    } else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

const packageText = await readFile(join(root, 'package.json'), 'utf8')
const manifest = JSON.parse(packageText)
const bundlePatch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')

requireCheck(manifest.name === 'dsh-dafeiyu-surf', 'package name must match the product package')
requireCheck(manifest.version === '0.1.0', 'package version must be 0.1.0')
requireCheck(manifest.private === true, 'npm publishing must remain disabled')
requireCheck(manifest.engines?.node === '>=22', 'the Node.js host range must be explicit')
requireCheck(manifest.engines?.dsh === '>=0.3.0-rc.2 <0.4.0-0', 'the DSH Engine range must match the inspected DSH Go v2.3.3 runtime')
requireCheck(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'the Cordis bundle patch must be declared')
requireCheck(manifest.dshGo?.v === 1, 'the DSH Go native manifest version must be 1')
requireCheck(bundlePatch.includes('id: dsh-dafeiyu-surf'), 'the Cordis patch must use the package id')
requireCheck(bundlePatch.includes('name: dsh-dafeiyu-surf'), 'the Cordis patch must use the package name')

const runtimeFiles = [join(root, 'index.js'), ...await listJavaScriptFiles(join(root, 'lib'))]
const forbiddenPatterns = [
  { pattern: /\bfetch\s*\(/, message: 'runtime code must not make direct network requests' },
  { pattern: /\bhttps?\.request\s*\(/, message: 'runtime code must not use direct HTTP requests' },
  { pattern: /\bsetInterval\s*\(/, message: 'runtime code must not add a private scheduler' },
  { pattern: /ctx\.agents\.(?:create|resume)\s*\(/, message: 'runtime code must not create a second Agent' },
]

for (const path of runtimeFiles) {
  const source = await readFile(path, 'utf8')
  for (const { pattern, message } of forbiddenPatterns) {
    requireCheck(!pattern.test(source), message + ' (' + path + ')')
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error('[FAIL] ' + failure)
  process.exitCode = 1
} else {
  console.log('[PASS] package identity and inspected host range')
  console.log('[PASS] DSH Go and Cordis manifest wiring')
  console.log('[PASS] runtime excludes direct network, new Agents, and private timers')
}
