// Creates the missing thumbnails for images uploaded before the app made them.
// Step-by-step guide: docs/THUMBNAIL_BACKFILL.md
//
//   node --env-file=.env tools/backfill-thumbnails.mjs              dry run
//   node --env-file=.env tools/backfill-thumbnails.mjs --backup     copy originals to this computer
//   node --env-file=.env tools/backfill-thumbnails.mjs --apply      create up to 10 thumbnails
//   node --env-file=.env tools/backfill-thumbnails.mjs --apply --all
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { createClient } from '@supabase/supabase-js'
import { IMAGE_BUCKET } from '../utils/thumbnails.ts'
import { fetchAllRows } from '../utils/fetchAllRows.ts'
import { runBackfill, runBackup } from './backfill-core.mjs'
import { resizeToThumbnail } from './resize.mjs'

const USAGE = `Options:
  (none)       dry run: show what would be created, write nothing
  --backup     copy all original images into thumbnail-backfill-logs/backup/
  --apply      create thumbnails (10 unless --limit or --all is given)
  --limit N    process at most N images
  --all        process every image that has no thumbnail`

function parseArgs(args) {
  const options = { apply: false, backup: false, limit: 10 }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') options.apply = true
    else if (args[i] === '--backup') options.backup = true
    else if (args[i] === '--all') options.limit = Infinity
    else if (args[i] === '--limit' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) {
      options.limit = Number(args[++i])
    } else throw new Error(`Unknown or incomplete option "${args[i]}".\n${USAGE}`)
  }
  return options
}

function ask(question, { hidden = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  return new Promise((done) => {
    rl.question(question, (answer) => {
      rl.close()
      if (hidden) process.stdout.write('\n')
      done(answer.trim())
    })
    // Do not echo the password.
    if (hidden) rl._writeToOutput = () => {}
  })
}

const LOG_DIR = 'thumbnail-backfill-logs'

function localTarget(root) {
  const base = resolve(root)
  const fileFor = (path) => {
    const file = resolve(join(base, path))
    if (!file.startsWith(base + sep)) throw new Error(`Unsafe file name: ${path}`)
    return file
  }
  return {
    has: async (path) => stat(fileFor(path)).then((s) => s.size > 0, () => false),
    write: async (path, bytes) => {
      const file = fileFor(path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, bytes)
    },
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL
  const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error(
      'EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY are not set. Run with: node --env-file=.env ...',
    )
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } })
  const email = process.env.VARASTO_EMAIL || (await ask('Varasto email: '))
  const password = process.env.VARASTO_PASSWORD || (await ask('Password: ', { hidden: true }))
  const { error: authError } = await supabase.auth.signInWithPassword({ email, password })
  if (authError) throw new Error(`Sign-in failed: ${authError.message}`)

  const bucket = supabase.storage.from(IMAGE_BUCKET)
  let result
  try {
    if (options.backup) {
      const root = join(LOG_DIR, 'backup')
      result = await runBackup({ bucket, target: localTarget(root), log: console.log })
      console.log(
        `\nBackup in ${root}: ${result.saved} saved, ${result.alreadyThere} already there, ${result.failures.length} failed (of ${result.total}).`,
      )
    } else {
      const rows = []
      for (const source of ['products', 'internal_notes']) {
        const loaded = await fetchAllRows((countOption) =>
          supabase.from(source).select('id, image_url', countOption).not('image_url', 'is', null),
        )
        if (loaded.error) throw new Error(`Cannot read ${source}: ${loaded.error.message}`)
        rows.push(...loaded.data.map((row) => ({ ...row, source })))
      }
      result = await runBackfill({
        bucket,
        rows,
        resize: resizeToThumbnail,
        apply: options.apply,
        limit: options.limit,
        log: console.log,
      })
      console.log(
        `\nImages: ${result.total}. Already have a thumbnail: ${result.alreadyDone}. Missing: ${result.missing}.` +
          (result.notManaged ? ` Skipped (not stored by this app): ${result.notManaged}.` : ''),
      )
      if (!options.apply) {
        console.log('DRY RUN: nothing was written. Add --apply to create the thumbnails listed above.')
      } else {
        console.log(
          `Created: ${result.created} (${Math.round(result.originalBytes / 1024)} KB of originals -> ${Math.round(result.thumbnailBytes / 1024)} KB of thumbnails). Failed: ${result.failures.length}.`,
        )
        if (result.stoppedEarly) {
          console.log('Stopped early: several uploads in a row were refused. Check the account role (staff or higher) and the network.')
        }
        if (result.missing > result.created) console.log('Run again to continue; finished images are skipped.')
      }
    }
  } finally {
    await supabase.auth.signOut()
  }

  if (result.failures.length > 0) {
    await mkdir(LOG_DIR, { recursive: true })
    const file = join(LOG_DIR, `errors-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    await writeFile(file, JSON.stringify(result.failures, null, 2))
    console.log(`Failed images are listed in ${file}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  // Never let a key reach the screen, even inside a library error message.
  const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  const message = String(error?.message ?? error)
  console.error(key ? message.replaceAll(key, '[key]') : message)
  process.exitCode = 1
})
