// Lets plain `node --test` load the app's TypeScript modules: resolves their
// extensionless imports, transpiles them with the TypeScript already in the repo,
// and swaps native modules and the Supabase client for fakes.
import { registerHooks } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

globalThis.__DEV__ = false

const mockUrl = (name) => new URL(`./mocks/${name}.mjs`, import.meta.url).href

const MOCKS = {
  '@react-native-async-storage/async-storage': 'async-storage',
  'expo-file-system/legacy': 'expo-file-system',
  'expo-image-manipulator': 'expo-image-manipulator',
  'expo-image-picker': 'expo-image-picker',
  'expo-notifications': 'expo-notifications',
  'react-native': 'react-native',
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (MOCKS[specifier]) return { url: mockUrl(MOCKS[specifier]), shortCircuit: true }
    const sibling = specifier === './supabase' && context.parentURL?.includes('/lib/')
    if (sibling || /\/lib\/supabase$/.test(specifier)) return { url: mockUrl('supabase'), shortCircuit: true }
    if (specifier.startsWith('.') && !/\.(m?js|tsx?|json)$/.test(specifier)) {
      for (const suffix of ['.ts', '.tsx', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL)
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && /\.tsx?$/.test(url)) {
      const fileName = fileURLToPath(url)
      const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
        fileName,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      })
      return { format: 'module', source: outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})
