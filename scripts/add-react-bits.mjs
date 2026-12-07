// Usage: node scripts/add-react-bits.mjs SplitText [Aurora ...] [--variant=JS-TW]
// Pulls components from the React Bits registry (https://reactbits.dev) into
// src/components/react-bits/ and reports any npm deps still missing.
// Used because the shadcn CLI's own install step fails with this npm setup.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const variant = (args.find((a) => a.startsWith('--variant=')) || '--variant=JS-TW').split('=')[1]
const names = args.filter((a) => !a.startsWith('--'))
if (!names.length) {
  console.error('Pass at least one component name, e.g. SplitText')
  process.exit(1)
}

const outDir = join(process.cwd(), 'src', 'components', 'react-bits')
const deps = new Set()

for (const name of names) {
  const res = await fetch(`https://reactbits.dev/r/${name}-${variant}.json`)
  if (!res.ok) {
    console.error(`${name}-${variant}: HTTP ${res.status}`)
    process.exitCode = 1
    continue
  }
  const item = await res.json()
  for (const f of item.files) {
    const dest = join(outDir, f.path)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, f.content)
    console.log('wrote', dest)
  }
  for (const d of item.dependencies || []) deps.add(d)
}

const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
const installed = { ...pkg.dependencies, ...pkg.devDependencies }
const missing = [...deps].filter((d) => !(d.replace(/@[^@/]+$/, '') in installed))
if (missing.length) {
  console.log('Missing deps - run: npm install ' + missing.join(' '))
}
