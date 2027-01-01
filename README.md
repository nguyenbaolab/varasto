# Varasto

Internal mobile app for tracking stock in a retail warehouse and shop floor. Staff look up where a product is stored, how many units remain, and when lots expire, without walking the warehouse first.

The app is built for a small internal team. Search by product name or barcode, then a 2D zone map highlights matching locations. Quantity is tracked per lot, with its own expiry date. Changes sync to other signed-in devices through Supabase Realtime.

## Problem

Stock sits in a back warehouse while staff work on the shop floor. Checking remaining quantity, zone, and expiry used to mean walking downstairs and looking by hand. The app puts that lookup on a phone so staff can decide whether to fetch more stock before they leave the floor.

## Main features

- **Warehouse and market maps.** Each location is a grid of named zones with one or more shelf tiers. The default grid is 6×6 and can be changed per location. Warehouse mode counts boxes; market mode counts units.
- **Lots and expiry.** A product can sit in several zones. Each lot has quantity, notes, and its own expiry date. Status colors combine stock level and expiry.
- **Search and barcode scan.** Name search ignores diacritics. Camera scan looks up lots; unknown codes can be added by hand.
- **Alerts.** A Today screen for approaching or past expiry, discounted lots and low stock, with per-product warning thresholds and discount suggestions that only apply when confirmed ([docs/MENU.md](docs/MENU.md)). An admin can enable local scheduled expiry notifications.
- **Daily operations.** Product catalog, two-level categories, picking lists that deduct stock when completed, order lists, discounted lots, internal notes, and a dashboard of stock and expiry counts.
- **Write-offs.** Record discarded stock with a reason and see a monthly loss report. Needs the `stock_write_offs` table and the `write_off_lot` function in the database; without them the feature stays off ([docs/MENU.md](docs/MENU.md)).
- **Access control.** Email and password sign-in, optional fingerprint or Face ID, logout after 20 minutes of inactivity, and roles (`super_admin`, `admin`, `staff`, `guest`). Database access is limited by Row Level Security.

## Tech stack

| Layer | Choice |
| --- | --- |
| App | React Native with Expo SDK 54, TypeScript |
| State | Zustand |
| Backend | Supabase (PostgreSQL, Realtime, Auth, Storage) |
| Navigation | React Navigation (bottom tabs and native stack) |
| Barcode | expo-camera |

**Tài liệu** (cập nhật khi đổi code có ý nghĩa — xem `docs/project/WORKFLOW.md`):

| File | Nội dung |
|------|----------|
| [docs/project/REQUIREMENTS.md](./docs/project/REQUIREMENTS.md) | PRD: F01–F25, quy tắc nghiệp vụ, màu §5, mô hình dữ liệu. |
| [docs/project/CONTEXT.md](./docs/project/CONTEXT.md) | Ngữ cảnh kỹ thuật: cấu trúc repo, navigation, store, types, conventions. |
| [docs/project/USER_GUIDE.md](./docs/project/USER_GUIDE.md) | Hướng dẫn UI / flow người dùng. |
| [docs/project/WORKFLOW.md](./docs/project/WORKFLOW.md) | Quy trình DEV/TEST và cập nhật tài liệu. |
| [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md) | Bug / sai lệch đã biết (KI-xxx). |

---

## Yêu cầu

- Node.js (LTS)
- `npm` hoặc tương đương
- Project **Supabase** (URL + anon key)

---

## Cài đặt

```bash
npm install
```

Tạo **`.env`** tại root (không commit):

```env
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=YOUR_ANON_KEY
```

---

## Chạy app

```bash
npx expo start
```

Dùng **Expo Go** trên điện thoại (khuyến nghị cho camera / barcode).

---

## Cấu trúc project (tóm tắt)

```
assets/
components/     # ZoneDetailSheet.tsx, …
docs/           # REQUIREMENTS, CONTEXT, WORKFLOW, phases, …
lib/            # supabase.ts
screens/        # Today, Map, Products, ProductDetail, AddInventory, BarcodeScanner, Orders, Settings
stores/         # warehouseStore.ts, themeStore.ts
supabase/migrations/
types/          # index.ts
App.tsx
```

Chi tiết cây file: **`docs/project/CONTEXT.md` §2**.

---

## Thực tế nhanh

- **Nhiều location** có thể có trong DB; tab Kho có **hàng nút chọn kho**. Lưới **6×6**; barcode scanner **3 mode**; `searchByBarcode` trên store local.
- **`AddInventoryScreen`**: chưa có field barcode lô (xem PLAN / KNOWN_ISSUES).
- **`low_warning_boxes`** default **3** + UI **ProductDetail**; **`low_critical_boxes`**: kế hoạch hardcode **1**, bỏ UI (xem `docs/phases/phase-1/PLAN_1.md`).
- **Màu status:** theo **REQUIREMENTS §5**; 0–1 thùng = đỏ (`critical` / KI-001 đã resolved).

---

## Database

Áp dụng migration trong `supabase/migrations/` lên project Supabase (SQL Editor hoặc CLI).

---

## License

MIT, see [LICENSE](LICENSE).
