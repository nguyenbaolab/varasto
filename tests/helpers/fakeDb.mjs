// A small stand-in for the PostgREST query builder: enough filters for the app's
// loads, a server-side row cap, and failures on chosen requests.
export function fakeDb(tables, { maxRows = 1000, failRequest, onRequest } = {}) {
  const requests = []
  /** Every insert, update and delete that reached the server. */
  const writes = []
  function from(table) {
    const state = { filters: [], order: null, limit: null, count: false, head: false }
    const builder = {
      insert(payload) {
        state.insert = payload
        return builder
      },
      update(patch) {
        state.update = patch
        return builder
      },
      delete() {
        state.remove = true
        return builder
      },
      single() {
        return builder.maybeSingle()
      },
      select(columns, options = {}) {
        state.columns = columns
        state.count = options.count === 'exact'
        state.head = options.head === true
        return builder
      },
      eq: (column, value) => filter((row) => row[column] === value),
      in: (column, values) => filter((row) => values.includes(row[column])),
      gt: (column, value) => filter((row) => row[column] > value),
      gte: (column, value) => filter((row) => row[column] >= value),
      lt: (column, value) => filter((row) => row[column] < value),
      not: (column) => filter((row) => row[column] != null),
      is: (column, value) => filter((row) => (row[column] ?? null) === value),
      ilike: (column, pattern) => {
        const needle = pattern.replaceAll('%', '').toLowerCase()
        return filter((row) => String(row[column] ?? '').toLowerCase().includes(needle))
      },
      order(column) {
        state.order = column
        return builder
      },
      limit(count) {
        state.limit = count
        return builder
      },
      maybeSingle() {
        const rows = builder.then((result) => ({ ...result, data: result.data?.[0] ?? null }))
        return rows
      },
      then(resolve, reject) {
        return Promise.resolve().then(run).then(resolve, reject)
      },
    }
    function filter(predicate) {
      state.filters.push(predicate)
      return builder
    }
    function run() {
      const request = { table, number: requests.length + 1, columns: state.columns }
      requests.push(request)
      onRequest?.(request, tables)
      const failed = failRequest?.(request)
      // `failRequest` may return the error itself, e.g. one with a Postgres code.
      if (failed) return { data: null, error: typeof failed === 'object' ? failed : { message: 'boom' }, count: null }
      let rows = (tables[table] ?? []).filter((row) => state.filters.every((keep) => keep(row)))
      if (state.insert) {
        const added = [state.insert].flat().map((row, i) => ({ id: `new-${writes.length}-${i}`, ...row }))
        ;(tables[table] ??= []).push(...added)
        writes.push({ table, type: 'insert', rows: added })
        rows = added
      } else if (state.update) {
        for (const row of rows) Object.assign(row, state.update)
        writes.push({ table, type: 'update', patch: state.update, ids: rows.map((row) => row.id) })
        rows = rows.map((row) => ({ ...row }))
      } else if (state.remove) {
        tables[table] = (tables[table] ?? []).filter((row) => !rows.includes(row))
        writes.push({ table, type: 'delete', ids: rows.map((row) => row.id) })
      }
      const count = state.count ? rows.length : null
      if (state.order) {
        rows = [...rows].sort((a, b) => String(a[state.order]).localeCompare(String(b[state.order])))
      }
      rows = rows.slice(0, Math.min(state.limit ?? maxRows, maxRows))
      return { data: state.head ? null : rows, error: null, count }
    }
    return builder
  }
  return { from, requests, writes }
}

/** Deterministic ids that do not sort in insertion order. */
export const makeId = (prefix, n) =>
  `${prefix}-${String((n * 7919) % 100003).padStart(6, '0')}`

export function makeLots(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: makeId('lot', i),
    product_id: makeId('product', i % 600),
    zone_id: `zone-${i % 10}`,
    tier: 1,
    quantity_boxes: i % 8,
    expiry_date: i % 3 === 0 ? null : '2030-01-01',
    is_price_reduced: i % 50 === 0,
    is_special: false,
    is_checked: false,
    barcode: null,
  }))
}
