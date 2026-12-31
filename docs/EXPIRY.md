# Expiry rules

One rule, in `utils/lotStatus.ts`, is used by every screen, count, color and reminder.

## Lot status

"Today" is the calendar date on the phone (never UTC). Days are whole calendar days, so daylight saving changes do not move a boundary. `daysUntilExpiry()` returns the number of days left.

| Status | Days left | Label in the app |
|---|---|---|
| expired | below 0 | Quá hạn |
| today | 0 | Hết hạn hôm nay |
| soon | 1 to `warning_days` (at least 1) | Sắp hết hạn |
| ok | above that | Còn hạn |
| none | no date | Không có hạn |

A lot is left out of warnings, lists and counts when it has 0 boxes, its product is archived, or the product has `ignore_expiry_warning`. Counts are numbers of lots.

## Local reminders

`utils/expiryReminders.ts` plans one dated notification per day for the next 30 days, each computed for its own day, at the time set in `app_settings`. Monday adds the next 7 days, the 1st of the month adds the rest of the month. A day with nothing to report gets no notification. After the last day a single message asks to open the app.

The schedule is rebuilt after login, after a save made on this phone (one minute after editing pauses, or at once when the app goes to the background), and when the app comes back after 10 minutes or on a new day. It is removed on manual logout and when the account is disabled or has no profile at login. It is kept through the automatic idle logout and app restarts.

Limits: the content reflects the data known at the last rebuild. Changes made on other phones appear after this phone opens the app again.

## Picking

Order: dated lots that are not overdue (earliest first), then lots without a date, then overdue lots. The first stocked lot that is not overdue is ticked in advance, and the user can change it. In the product list, warehouse lots are preferred. When every stocked lot is overdue nothing is ticked. Adding an overdue lot, or marking one as picked, asks for confirmation. Stock is deducted only when the picking list is completed.

## Date input

`ExpiryDateField` accepts typing (`DD/MM/YYYY`, or `MM/YYYY` for the 1st of the month; `/`, `.` or `-`) and has a calendar written in JavaScript, with no native module. Impossible dates and years more than 10 back or 30 ahead are rejected. Dates are stored as `YYYY-MM-DD` with no time zone conversion.

## varasto-viewer

The viewer uses the same day boundaries and labels on the viewer's machine: a lot expiring today is not expired, and "Ẩn hàng hết hạn" keeps it. The open page updates when the day changes. Unlike the app, it does not leave out empty lots, archived products or products with `ignore_expiry_warning`.
