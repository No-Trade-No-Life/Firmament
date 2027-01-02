import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createRequire } from "node:module"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function loadTs(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const mod = { exports: {} }
  runInNewContext(compiled.outputText, {
    exports: mod.exports,
    module: mod,
    require: createRequire(import.meta.url),
    window: undefined,
    navigator: undefined,
  })
  return mod.exports
}

test("zh and en i18n dictionaries share identical non-empty flat keys", () => {
  const i18n = loadTs("../src/lib/i18n.ts")
  const zhKeys = Object.keys(i18n.copy.zh).sort()
  const enKeys = Object.keys(i18n.copy.en).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.equal(typeof i18n.copy.zh[key], "string", `zh.${key} must be string`)
    assert.equal(typeof i18n.copy.en[key], "string", `en.${key} must be string`)
    assert.ok(i18n.copy.zh[key].trim().length > 0, `zh.${key} must be non-empty`)
    assert.ok(i18n.copy.en[key].trim().length > 0, `en.${key} must be non-empty`)
  }
})

test("dataset id and schema presets validate cleanly", () => {
  const i18n = loadTs("../src/lib/i18n.ts")
  const schema = loadTs("../src/lib/schema.ts")
  const t = i18n.copy.zh

  assert.equal(schema.datasetIdProblem("", t), null)
  assert.equal(schema.datasetIdProblem("okx-btc-swap-1m", t), null)
  assert.equal(schema.datasetIdProblem("-bad-start", t), t.datasetIdInvalid)
  assert.equal(schema.datasetIdProblem("bad_underscore", t), t.datasetIdInvalid)
  assert.equal(schema.datasetIdProblem("a".repeat(65), t), t.datasetIdInvalid)

  for (const preset of [schema.starterColumns(), schema.marketBarColumns(), schema.eventLogColumns()]) {
    assert.equal(schema.schemaProblem(preset, t), null)
    const spec = schema.buildTableSpec(preset, "day")
    assert.ok(spec.primary_key.includes(spec.time_column))
    assert.ok(spec.columns.length >= 2)
  }
})
