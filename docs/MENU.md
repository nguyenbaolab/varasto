# Menu, Today screen and discount suggestions

Since 2026-12-28. Status of a lot (overdue, today, near expiry) follows [`EXPIRY.md`](./EXPIRY.md).

## Tabs

| Tab | Holds |
|---|---|
| Hôm nay (first screen) | Expiry worklist, lots on discount, low stock |
| Kho / Siêu thị | Map of the current mode |
| Sản phẩm | Catalogue, with the «Không nhập nữa» (discontinued) filter and «Nhập lại» |
| Lấy hàng | Picking lists and purchase lists |
| Cài đặt | Settings, overview, notes, «Checklist hàng đặc biệt», history |

There is one lot editor (`components/LotEditor.tsx`, product page and zone sheet),
one create-product form (`components/ProductCreateForm.tsx`, catalogue and
stock-in) and one discount box (`components/DiscountSheet.tsx`).

## Today

Three lists, filtered together by the place filter, the name search and the
barcode button:

- **Hạn sử dụng.** Lots with stock, one card per lot, grouped as overdue, today
  and near expiry, or by a date range.
- **Đang giảm giá.** Every lot with stock that is marked reduced; add lots, edit,
  export PDF.
- **Sắp hết hàng.** Products at or under their low-stock threshold; «Thêm vào
  danh sách nhập» adds one box to a draft purchase list, «Không nhập nữa» marks
  the product discontinued.

### «Vẫn ổn»

Hides a lot from the expiry list on this phone until the next calendar day. It
comes back earlier if its status, date, zone or discount changes. A change of
quantity alone does not bring it back. «Hiện lại» shows all hidden lots. Nothing
is written to the database.

## Write-offs and the loss report

«Huỷ hàng» (on the Today expiry list and on a lot in the product page) records
that part of a lot was thrown away: a quantity and a reason (expired, damaged,
lost, other). Guests do not get the button. «Báo cáo thất thoát», opened from
the overview, sums one month by reason and by product; boxes and single items
are never added together. A write-off cannot be edited or undone in the app.

The database does the deduction (`write_off_lot`, which also writes
`stock_write_offs`). Each form sends its own id, so sending again after a lost
reply does not deduct twice, and the database refuses if the lot changed since
the form opened. While the table is not installed the button is hidden, the
report says so, and everything else works as before.

Other quantity writes no longer overwrite a write-off: the lot editor writes the
quantity only when it was changed and only over the value it was changed from;
completing a picking list and adding to an existing lot apply their change to
the quantity the lot holds at that moment.

Completing a picking list closes it before stock is touched, so the same line is
never deducted twice (retry, second device, lost reply). If only some lines
could be deducted, those move to a completed list named «… (đã trừ)» and the
original reopens with the rest; lines whose write got no reply move to
«… (cần kiểm tra)» for a manual stock check. If that separation fails, the list
stays completed.

## Discount suggestions

The app only suggests. It never discounts, raises a percentage or moves a lot by
itself; every change needs a confirmation.

Default levels, by whole days left:

| Days left | Suggested |
|---|---|
| 0–2 | 50% |
| 3–7 | 30% |
| 8–14 | 20% |
| overdue | none: «Lấy khỏi kệ» |

Rules (`utils/discountSuggestion.ts`):

- No suggestion for an empty lot, an archived product, or a product with expiry
  warnings turned off.
- A product whose warning threshold (`warning_days`, default 30) is shorter than
  the level is only suggested once the lot is inside that threshold.
- A lot in a warehouse: take it to the shop floor first. Moving it moves the whole
  lot; the user counts the pieces, because warehouses count boxes and the shop
  floor counts pieces.
- A lot already reduced gets «Giảm thêm» only when the level is higher than its
  current percentage.

If someone else changes the discount while the box is open, nothing is saved; the
box shows their value and asks again. If the lot runs out, nothing is saved.

The levels can be edited under Cài đặt → «Mức gợi ý giảm giá»: day limits must
rise, percentages are whole numbers from 1 to 99. They are stored **on the
phone**, not in the database, so each phone has its own.

## Roles

Guests see all three lists and the notes on a lot, but get no buttons that write
(discount, move, «Vẫn ổn», add to purchase list, discontinue), and can only read
the levels. Other roles are unchanged.
