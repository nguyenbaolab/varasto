/**
 * Runs `task` unless one for `key` is still running; the key is freed however
 * the task ends. `onChange` gets the busy keys, to grey out their buttons.
 */
export async function runExclusive(
  busy: Set<string>,
  key: string,
  task: () => Promise<void>,
  onChange: (busy: ReadonlySet<string>) => void,
): Promise<void> {
  if (busy.has(key)) return
  busy.add(key)
  onChange(new Set(busy))
  try {
    await task()
  } finally {
    busy.delete(key)
    onChange(new Set(busy))
  }
}
