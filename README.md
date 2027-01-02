# Varasto

A mobile app for tracking stock in a small retail warehouse and shop floor: where a product is stored, how much is left, and when each lot expires.

The app's interface is in Vietnamese, the language of the team it is built for.

## Problem

Stock sits in a back warehouse while staff work on the shop floor. Checking the remaining quantity, location and expiry date used to mean walking to the warehouse and looking by hand. Expired goods were easy to miss, and nothing recorded what had been thrown away.

Varasto puts that lookup on a phone, lists the lots that need attention today, and keeps a record of discarded stock.

## Screenshots

All screenshots use invented sample data and a local stand-in for the backend. They were taken from a temporary web build, so they can differ slightly from the app on a phone.

| Today: expiry worklist | Warehouse map |
| --- | --- |
| <img src="docs/screenshots/today.png" alt="Today screen listing overdue and near-expiry lots" width="320"> | <img src="docs/screenshots/map.png" alt="Warehouse map with named zones and status dots" width="320"> |

| Write-off | Monthly loss report |
| --- | --- |
| <img src="docs/screenshots/write-off.png" alt="Write-off form with quantity and reason" width="320"> | <img src="docs/screenshots/loss-report.png" alt="Loss report by reason and product" width="320"> |

## Main features

- **Warehouse and shop-floor maps.** Each location is a grid (6×6 by default) of named zones with one or more shelf tiers. Warehouses count boxes; the shop floor counts items.
- **Lots and expiry.** A product can sit in several zones. Each lot has its own quantity, expiry date and notes, and a status color.
- **Today screen.** Expiring lots, discounted lots and low stock in one place. Discount suggestions change nothing until confirmed.
- **Write-offs and loss report.** Record discarded stock with a reason (expired, damaged, lost, other) and see a monthly report. The database does the deduction, so resending after a lost reply does not deduct twice.
- **Search and barcode scan.** Name search ignores diacritics; the camera looks up lots by barcode.
- **Daily operations.** Product catalog, two-level categories, picking lists that deduct stock when completed, purchase lists, internal notes, a dashboard and optional local expiry reminders.
- **Access control.** Email and password sign-in, optional fingerprint or Face ID, logout after 20 minutes of inactivity, roles (`super_admin`, `admin`, `staff`, `guest`) and Row Level Security in the database.

> **Write-off setup:** write-offs need the `stock_write_offs` table and the `write_off_lot` function. `schema.sql` includes them; for an existing database run [`20270101000000_add_stock_write_offs.sql`](supabase/migrations/20270101000000_add_stock_write_offs.sql). Without them the write-off button is hidden, the report says the feature is not installed, and the rest of the app works.

### Companion web viewer

`varasto-viewer` is a separate web app (its repository is not public) that uses the same Supabase project and accounts. It shows lots with search, filters and barcode scan, and lets staff prepare draft picking lists. It cannot edit stock; completing a picking list stays in the mobile app.

<img src="docs/screenshots/viewer.png" alt="varasto-viewer showing lots with expiry status" width="720">

### Languages

The interface is available in Vietnamese and English. On first run it follows the device language (Vietnamese for `vi`, English otherwise); the VI/EN switch on the sign-in and Settings screens is remembered. Data typed by users is never translated.

In the code, the Vietnamese text passed to `tr()` is the key and `utils/i18n.en.ts` holds the English. `npm test` fails when an entry is missing or unused.

## Architecture

The app talks to Supabase directly with the anon key; there is no custom server. Access rules are enforced by Row Level Security.

![Architecture diagram: Expo app, Supabase and the web viewer](docs/architecture/architecture.png)

The diagram source is [docs/architecture/architecture.json](docs/architecture/architecture.json).

## Tech stack

| Layer | Choice |
| --- | --- |
| App | React Native with Expo SDK 54, TypeScript |
| State | Zustand |
| Backend | Supabase (PostgreSQL, Auth, Realtime, Storage) |
| Navigation | React Navigation (bottom tabs and native stacks) |
| Barcode | expo-camera |
| Tests | Node.js built-in test runner |

## Run it

You need Node.js 22.18 or newer, npm and a Supabase project.

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Set up the database: on a **new, empty** Supabase project, run [`supabase/migrations/schema.sql`](supabase/migrations/schema.sql) in the SQL Editor. The other files in that folder are the history of changes for existing databases.

3. Copy `.env.example` to `.env` and fill in your project's values:

   ```env
   EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   EXPO_PUBLIC_SUPABASE_ANON_KEY=YOUR_ANON_KEY
   ```

4. Create a user in the Supabase dashboard (Authentication → Users). New users get the `staff` role. To make the first administrator, run this in the SQL Editor:

   ```sql
   update public.user_profiles set role = 'super_admin'
   where id = (select id from auth.users where email = 'you@example.com');
   ```

5. Start the development server and open the app on a phone with an Expo client that supports SDK 54:

   ```bash
   npx expo start
   ```

## Test it

```bash
npm test
npm run typecheck
```

The tests run against in-memory stand-ins for Supabase and native modules, so they need no `.env`, database or phone.

## Documentation

- [Menu, Today screen, write-offs and discount suggestions](docs/MENU.md)
- [Expiry rules](docs/EXPIRY.md)
- [Creating thumbnails for old images](docs/THUMBNAIL_BACKFILL.md)
- [Known issues](docs/KNOWN_ISSUES.md) and the [internal project notes](docs/project/) (mostly in Vietnamese)

## License

MIT, see [LICENSE](LICENSE).
