import { mkdir, readFile, writeFile } from 'node:fs/promises'
import Ajv2020 from 'ajv/dist/2020.js'
import standalone from 'ajv/dist/standalone/index.js'
import addFormats from 'ajv-formats'

const schema = JSON.parse(await readFile(new URL('../docs/nutrition-schema-v1.json', import.meta.url), 'utf8'))
const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true, code: { source: true, esm: true } })
addFormats(ajv)
ajv.addSchema(schema, 'nutrition')
for (const key of ['entry', 'day', 'tombstone']) {
  ajv.addSchema({ $ref: 'nutrition#/$defs/' + key }, key)
}
const code = standalone(ajv, { validate: 'nutrition', validateEntry: 'entry', validateDay: 'day', validateTombstone: 'tombstone' })
const imports = [...new Set([...code.matchAll(/require\(("([^"]+)")\)(\.default)?/g)].map(match => match[2]))]
const prefix = imports.map((specifier, index) => 'import module' + index + ' from ' + JSON.stringify(specifier + (specifier.startsWith('ajv/') ? '.js' : ''))).join('\n')
const esm = code.replace(/require\("([^"]+)"\)(\.default)?/g, (_, specifier, accessor) => {
  const name = 'module' + imports.indexOf(specifier)
  return accessor ? '(' + name + '.default ?? ' + name + ')' : name
})
const dir = new URL('../src/core/generated/', import.meta.url)
await mkdir(dir, { recursive: true })
await writeFile(new URL('nutrition.js', dir), prefix + '\n' + esm)
await writeFile(new URL('nutrition.d.ts', dir),
  ['validate', 'validateEntry', 'validateDay', 'validateTombstone'].map(name => 'export const ' + name + ': import("ajv").ValidateFunction').join('\n'))
