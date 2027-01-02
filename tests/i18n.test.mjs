import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import ts from 'typescript'

const { tr, setLanguage, locale, resolveLanguage, languageFromDevice } = await import('../utils/i18n.ts')
const { en } = await import('../utils/i18n.en.ts')
const { chooseLanguage, loadLanguage } = await import('../lib/language.ts')

const VIETNAMESE = /[ăâđêôơưàáảãạèéẻẽẹìíỉĩịòóỏõọùúủũụỳýỷỹỵằắẳẵặầấẩẫậềếểễệồốổỗộờớởỡợừứửữự]/i
const ROOT = new URL('../', import.meta.url)

const list = (dir) =>
  readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? list(`${dir}${entry.name}/`) : /\.tsx?$/.test(entry.name) ? [`${dir}${entry.name}`] : [],
  )

// textUtils holds the accent folding tables and the language toggle names each language in itself.
const SOURCES = ['App.tsx', ...['components/', 'lib/', 'screens/', 'stores/', 'types/', 'utils/'].flatMap(list)].filter(
  (file) => !['utils/i18n.ts', 'utils/i18n.en.ts', 'utils/textUtils.ts', 'components/LanguageToggle.tsx'].includes(file),
)

/** Every key passed to tr(), plus anything that would escape translation. */
function scan() {
  const keys = new Set()
  const problems = []
  for (const file of SOURCES) {
    const source = ts.createSourceFile(file, readFileSync(new URL(file, ROOT), 'utf8'), ts.ScriptTarget.Latest, true)
    const report = (node, what) =>
      problems.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`)
    const visit = (node, inFunction) => {
      if (ts.isCallExpression(node) && node.expression.getText() === 'tr') {
        const [key, ...rest] = node.arguments
        if (!ts.isStringLiteralLike(key)) report(node, 'key is not a literal')
        else keys.add(key.text)
        // At module level the text would be fixed in the language the app started with.
        if (!inFunction) report(node, 'tr() outside a function')
        for (const argument of rest) visit(argument, inFunction)
        return
      }
      const isText =
        ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) || ts.isJsxText(node)
      if (isText && VIETNAMESE.test(node.text)) report(node, `untranslated text: ${node.text.trim().slice(0, 60)}`)
      ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node)))
    }
    visit(source, false)
  }
  return { keys, problems }
}

const names = (text) => new Set([...text.matchAll(/\{(\w+)(?:\|[^{}|]*\|[^{}|]*)?\}/g)].map((match) => match[1]))

afterEach(() => setLanguage('vi'))

test('all text the user sees goes through tr()', () => {
  assert.deepEqual(scan().problems, [])
})

test('both languages have the same keys', () => {
  const { keys } = scan()
  assert.deepEqual([...keys].filter((key) => !(key in en)), [], 'missing in English')
  assert.deepEqual(Object.keys(en).filter((key) => !keys.has(key)), [], 'English entries nothing uses')
})

test('English entries are filled in and use the same placeholders', () => {
  for (const [vi, text] of Object.entries(en)) {
    assert.ok(text.trim(), vi)
    assert.ok(!VIETNAMESE.test(text), `${vi} -> ${text}`)
    assert.deepEqual([...names(text)].sort(), [...names(vi)].sort(), vi)
  }
})

test('Vietnamese devices start in Vietnamese, all others in English', () => {
  for (const tag of ['vi', 'vi-VN', 'vi_VN', 'VI']) assert.equal(languageFromDevice(tag), 'vi', tag)
  for (const tag of ['en-US', 'fi-FI', 'vie', '', undefined, null]) assert.equal(languageFromDevice(tag), 'en', String(tag))
})

test('a saved choice wins over the device', () => {
  assert.equal(resolveLanguage('en', 'vi-VN'), 'en')
  assert.equal(resolveLanguage('vi', 'en-US'), 'vi')
  assert.equal(resolveLanguage(null, 'en-US'), 'en')
  assert.equal(resolveLanguage('fr', 'vi-VN'), 'vi')
})

test('the choice is remembered', async () => {
  await chooseLanguage('en')
  setLanguage('vi')
  // A fresh start: the module keeps an explicit choice, so read it through a new copy.
  const fresh = await import('../lib/language.ts?restart')
  await fresh.loadLanguage()
  assert.equal(tr('Đóng'), 'Close')
  await loadLanguage()
})

test('fills values, picks singular or plural, and drops the context suffix', () => {
  assert.equal(tr('Sản phẩm||1'), 'Sản phẩm')
  assert.equal(tr('{count} kho', { count: 2 }), '2 kho')
  assert.equal(locale(), 'vi-VN')
  setLanguage('en')
  assert.equal(tr('{count} kho', { count: 1 }), '1 warehouse')
  assert.equal(tr('{count} kho', { count: 2 }), '2 warehouses')
  assert.equal(tr('Sản phẩm||1'), 'Product')
  assert.equal(tr('Sản phẩm'), 'Products')
  assert.equal(locale(), 'en-GB')
})
