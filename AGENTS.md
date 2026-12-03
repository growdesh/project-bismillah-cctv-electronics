# বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স (PRJ-104) — POS & Servicing Software

Production Retail, Wholesale & Servicing POS Management Software for **বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স** (Bismillah CCTV & Electronics), deployed at `bismillah-cctv-electronics.growdeshit.com` and powered by React, TypeScript, Vite, installable PWA shell, Firebase Authentication, and Cloud Firestore.

## Business Identity & Domain

- **Shop Name (BN / EN):** বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স / Bismillah CCTV & Electronics
- **Project Code / Shop Code:** `PRJ-104` / `BCE-01`
- **Owner / Primary Admin:** মোঃ তারিকুল ইসলাম (মামুন) — Mobile: `01609099713`
- **Core Business Verticals:**
  1. Retail & Wholesale POS sales for CCTV, electronics, and Akij Group lighting (`BCE-xxx` SKUs)
  2. Servicing & Repair Center job intake, technician assignment, status tracking, and delivery billing
  3. Inventory & Stock Management with per-item purchase/sale pricing and valuation
  4. Customer Due & Supplier Payables Ledgers
  5. Staff Accounts, Role Access, Salary Ledgers, Expense Tracking, Notifications, and P&L / Cashflow Reports

## Firebase Architecture (Spark Free-Tier Safe, Online-Only)

- **Provisioned Firebase Config:** `firebase-applet-config.json` (project `music-emon`, dedicated Firestore database `ai-studio-project104bismil-ec597c45-9688-4c96-a891-7f5d873e93b6` in `asia-south1`).
- **Client SDK Initialization:** `src/lib/firebase.ts` imports `firebase-applet-config.json` (no external `.env` required) and initializes Firestore with `memoryLocalCache()` (`online-only`) targeting `firebaseConfig.firestoreDatabaseId`.
- **Offline & Push Policy:**
  - **NO** IndexedDB offline Firestore persistence (`persistentLocalCache` / offline sync queues are forbidden).
  - **NO** Firebase Cloud Messaging (FCM) push notifications.
  - **KEEP** the installable PWA shell (`vite-plugin-pwa`, manifest, icons, install prompt, and offline banner).
- **Spark Read Optimization:**
  - Store shop metadata, invoice sequences, categories, and companies in a single compact document (`app_config/main`) rather than per-key documents.
  - Use on-demand date-scoped queries (`getDocs` with `limit`) for `sales`, `purchases`, `serviceJobs`, `expenses`, `salaryPayments`, `ledgerEntries`, and `notifications` instead of permanent full-collection `onSnapshot` listeners.
  - Support manual/on-demand cleanup (`cleanupExpiredFirestoreRecords`) for notifications older than 30 days and settled operational records older than 180 days, plus JSON backup export (`downloadPosBackupJson`).

## Authentication & Role-Based Access Control (RBAC)

- **Auth Method:** Firebase **Email/Password ONLY**. **NEVER** enable or add Google Sign-In (`GoogleAuthProvider`, `signInWithPopup`, `signInWithRedirect`) anywhere in the codebase.
- **Hidden-Domain Mobile Login (`src/lib/auth.ts`, `src/components/LoginPage.tsx`):**
  - Login-only UI (no public self-signup) showing **ONLY** `মোবাইল নম্বর` and `পাসওয়ার্ড`.
  - Normalize Bengali digits (`০-৯`) → English (`0-9`), strip non-digits and `+88`/`880`/`00880` country prefixes, and silently map to `<11-digit-mobile>@growdeshit.com`.
  - **NEVER** display an email input or leak `@growdeshit.com` in any UI copy, alert, toast, or error message.
- **Roles (`users/{uid}`) — Strict 2-Role RBAC (`admin` & `staff` ONLY):**
  - `admin` — Full access across Dashboard, POS, Servicing (creates & assigns jobs to `staff`, settles bills), Stock (including purchase prices, `মোট ক্রয়মূল্য`, and `এডিট` modal), Purchases, Suppliers, Customers, Expenses, Staff provisioning, Reports, and System controls.
  - `staff` — Field / home-visit servicing technicians. Default landing route is `/servicing`. Can access **ONLY** `/servicing` (explicitly assigned jobs) and `/notifications`; all other routes (including `/stock`, `/`, `/sales*`, `/customers`, `/purchases`, `/suppliers`, `/reports`, `/staff`, `/settings`) are hidden from navigation and redirect to `/servicing`. Inside an assigned job, `staff` can update status, add `fieldNotes`, and log `partsUsed` (showing only name, SKU, selling rate, and qty — never `purchaseRate` or Stock valuation), which atomically updates the job bill (`serviceCharge + partsTotal`) and decrements `products/{sku}.paidStock`.
- **Staff Provisioning:** Always create new `staff` Firebase Auth accounts using the isolated secondary Firebase App helper (`withSecondaryAuth` in `src/lib/firebase.ts`) with an explicit password (`>= 6` characters) so the signed-in Admin session is never replaced. Never use weak `phone === password` defaults.
- **Security Rules (`firestore.rules`):** Default-deny catch-all, separated `allow list` vs single-doc `isValidId()` checks, strict 2-role `admin`/`staff` RBAC enforcement, Admin-only `serviceJobs` creation and Stock management, `staff` `paidStock`-decrement-only updates on `products`, owner bootstrap (`01609099713@growdeshit.com`), and record-level isolation on `serviceJobs` and `notifications`.

## Inventory, Stock Editing & Initial Clean-Start Seed

- **Stock Edit Modal (`src/demos/shared/screens/LedgerListScreens.tsx`):**
  - Restricted strictly to **`admin`** (`canEditStockForRole`). `staff` cannot view or route to Stock.
  - Every desktop table row and mobile stock card renders an `এডিট` button (`>= 44px` height, pencil icon) opening a pre-filled 7-field modal:
    1. `পণ্যের নাম` (name)
    2. `পণ্য কোড / SKU` (code)
    3. `কোম্পানি / ব্র্যান্ড` (company)
    4. `ক্যাটাগরি / শাখা` (category)
    5. `ক্রয় দর (৳)` (purchaseRate)
    6. `বিক্রয় দর (৳)` (saleRate)
    7. `স্টক পরিমাণ (পিস)` (stock)
  - Persists directly to Firestore, recalculates `মোট ক্রয়মূল্য`, and displays toast `পণ্যের তথ্য আপডেট হয়েছে`.
- **Idempotent 4-Product Clean-Start Seed (`src/demos/retail-pos/seed.ts`, `src/lib/firestoreStore.ts`):**
  - Deterministic Firestore doc IDs match each product's SKU (`BCE-104`, `BCE-103`, `BCE-102`, `BCE-101`).
  - Zero dummy sales, invoices, customers, suppliers, expenses, or staff balances.
  - Category: `বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স` | Company: `আকিজ গ্রুপ` | Unit: `পিস`

| SKU | পণ্যের নাম | ক্রয় দর (৳) | বিক্রয় দর (৳) | স্টক (পিস) | মোট ক্রয়মূল্য (৳) |
| --- | --- | ---: | ---: | ---: | ---: |
| `BCE-104` | আকিজ ১৮ওয়াড প্যানেল লাইট | 630 | 120 | 20 | 12,600 |
| `BCE-103` | আকিজ ১৮ ওয়াড ইমারজেন্সী | 675 | 900 | 3 | 2,025 |
| `BCE-102` | আকিজ ১২ওয়াড লাইট ইমারজেন্সী | 580 | 750 | 4 | 2,320 |
| `BCE-101` | আকিজ ১২ওয়াড প্যানেল লাইট | 481 | 600 | 6 | 2,886 |
| **মোট** | **৪টি পণ্য** | — | — | **33 পিস** | **৳ 19,831** |

## UI, Locale & Formatting Standards

- **Language:** Bengali-first UI (`lang="bn"`) using self-hosted Noto Sans Bengali fonts (`public/demos/shared/fonts/`).
- **Currency & Timezone:** Bangladeshi Taka (`৳`, BDT) and `Asia/Dhaka` (`UTC+06:00`), formatted as `dd/mm/yy HH:mm` or `DD/MM/YYYY`.
- **Mobile Ergonomics:** Keep all primary touch controls and buttons at least `44px` tall. Maintain responsive desktop tables and mobile card stacks across 320px–1440px viewports.

## Key Files

| Purpose | File Path |
| --- | --- |
| Firebase SDK config & secondary auth | `src/lib/firebase.ts` |
| Firestore data access, seeding & cleanup | `src/lib/firestoreStore.ts` |
| Firestore security rules & blueprint | `firestore.rules`, `firebase-blueprint.json` |
| Auth, phone normalization & RBAC | `src/lib/auth.ts`, `src/lib/auth.test.ts` |
| POS pricing engine | `src/lib/posPricing.ts`, `src/lib/posPricing.test.ts` |
| Clean-start seed definitions | `src/demos/retail-pos/seed.ts` |
| Application state provider | `src/demos/shared/demoStore.tsx`, `src/demos/shared/demoTypes.ts` |
| Login screen | `src/components/LoginPage.tsx` |
| Stock & ledger screens (with Edit modal) | `src/demos/shared/screens/LedgerListScreens.tsx` |
| Staff provisioning screen | `src/demos/shared/screens/StaffScreen.tsx` |
| System seed, backup & cleanup screen | `src/demos/shared/screens/SystemScreens.tsx` |
| Dev/static Express SPA server | `server.ts` |
| Vercel SPA rewrite config | `vercel.json` |

## Commands & Verification

```sh
npm run dev
npm run typecheck
npm run lint
npm run build
npx tsx --test src/lib/auth.test.ts src/lib/posPricing.test.ts
```
