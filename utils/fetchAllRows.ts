/**
 * Loads a whole table past the Data API's per-request row limit.
 *
 * Pages by primary key (`id > last id`) instead of by offset, so rows added or
 * removed while loading cannot shift a page and duplicate or skip other rows.
 * Any failed page fails the whole load: callers must never treat part of the
 * table as all of it.
 *
 * Plain module (no runtime imports): the app, the backfill tool and the tests use it.
 */

export const PAGE_SIZE = 1000

type PageResult = {
  data: unknown[] | null
  error: unknown
  count?: number | null
}

type PageQuery = {
  gt(column: string, value: string): PageQuery
  order(column: string): PageQuery
  limit(count: number): PageQuery
} & PromiseLike<PageResult>

export type AllRows<T> = { data: T[]; error: null } | { data: null; error: unknown }

/**
 * `buildQuery` returns a fresh query with its filters applied, and passes
 * `countOption` to `select` as the second argument. Do not add order or limit;
 * the selected columns must include `id`. Rows come back ordered by `id`.
 */
export async function fetchAllRows<T extends { id: string }>(
  buildQuery: (countOption: { count: 'exact' } | undefined) => unknown,
  pageSize: number = PAGE_SIZE,
): Promise<AllRows<T>> {
  const rows: T[] = []
  let total: number | null = null
  let lastId: string | null = null

  try {
    for (;;) {
      const first: boolean = lastId === null
      let query = buildQuery(first ? { count: 'exact' } : undefined) as PageQuery
      if (lastId !== null) query = query.gt('id', lastId)
      const { data, error, count }: PageResult = await query.order('id').limit(pageSize)

      if (error || !data) return { data: null, error: error ?? new Error('Empty response') }
      if (first) total = count ?? null

      const page = data as T[]
      if (page.length === 0) break
      rows.push(...page)

      const nextId = page[page.length - 1].id
      // Guards against a server that ignores the filter and would loop forever.
      if (nextId === lastId) return { data: null, error: new Error('Paging did not advance') }
      lastId = nextId

      // A short page is only the last one if the count agrees: the server's own
      // row limit may be lower than pageSize.
      if (page.length < pageSize && total !== null && rows.length >= total) break
    }
  } catch (error) {
    return { data: null, error }
  }

  return { data: rows, error: null }
}
