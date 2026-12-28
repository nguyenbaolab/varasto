# Creating thumbnails for old images

The app now stores a small copy (thumbnail) of every new image under `thumbs/` in the
`product-images` bucket. Images uploaded earlier have none, so lists still download the
large original. `tools/backfill-thumbnails.mjs` creates the missing thumbnails.

What the tool can and cannot do:

- It only **adds** files under `thumbs/`. It never deletes or replaces an original image
  and never changes the database.
- Without `--apply` it writes nothing to the server.
- With `--apply` it handles 10 images unless you ask for more.
- Running it again skips images that already have a thumbnail.

## Before you start

1. Install [Node.js](https://nodejs.org) version 22.18 or newer. Check with `node --version`.
2. Open a terminal in the project folder (the folder that contains `package.json`) and run
   `npm install` once.
3. The project folder needs the `.env` file the app already uses, with
   `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Do not send this file
   to anyone and do not commit it.
4. Have a Varasto account with the role **staff** or higher. The tool asks for its email
   and password. The password is not shown while you type. Do not use the Supabase
   `service_role` key.
5. Choose a quiet time, on Wi-Fi.

## Step 1: save a copy of all images

```
node --env-file=.env tools/backfill-thumbnails.mjs --backup
```

The originals are copied to `thumbnail-backfill-logs/backup/`. Wait for the last line and
check that it says `0 failed`. If some failed, run the same command again: saved files are
skipped. Open a few pictures from that folder to make sure they display, then copy the
folder somewhere safe (another drive or cloud storage). It contains real data, so keep it
private.

## Step 2: dry run

```
node --env-file=.env tools/backfill-thumbnails.mjs
```

This prints how many images have no thumbnail yet and lists the first 10 that would be
created. Nothing is written.

## Step 3: try 10 images

```
node --env-file=.env tools/backfill-thumbnails.mjs --apply
```

Then open the app and look at the product list. Check that the small pictures look right
and that tapping one still opens the large picture. A thumbnail is a square cut from the
middle of the picture, the same crop the list shows.

## Step 4: the rest

```
node --env-file=.env tools/backfill-thumbnails.mjs --apply --all
```

Use `--limit 100` instead of `--all` to go in smaller batches. If the run is interrupted,
run the command again.

## If something goes wrong

- **Failed images** are listed in `thumbnail-backfill-logs/errors-<time>.json`. The app keeps
  showing the original for them. Run step 4 again to retry.
- **"Stopped early: several uploads in a row were refused"**: check that the account is staff
  or higher and that the internet connection works.
- **"Sign-in failed"**: check the email and password by signing in to the app.
- **The thumbnails look wrong**: in the Supabase dashboard open Storage, then
  `product-images`, and delete the `thumbs` folder **only**. The app goes back to showing the
  originals and you can run the tool again. Never delete files outside `thumbs/`.
