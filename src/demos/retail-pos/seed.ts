import { BUSINESS } from "../../lib/config";
import type { DemoCompany, DemoProduct, DemoState } from "../shared/demoTypes";
import { baseAccounts } from "../shared/seedHelpers";

export const INITIAL_BUSINESS_CATEGORY = "বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স";
export const INITIAL_COMPANY_NAME = "আকিজ গ্রুপ";
export const INITIAL_UNIT = "পিস";

export const INITIAL_SEED_COMPANIES: readonly DemoCompany[] = [
  {
    id: "comp-akij-group",
    name: INITIAL_COMPANY_NAME,
    code: "AKIJ",
    mobile: "",
  },
];

/**
 * Exact 4 clean-start products for Bismillah CCTV & Electronics (PRJ-104).
 * Uses SKU code (`BCE-101` .. `BCE-104`) as deterministic Firestore document ID
 * so seeding is 100% idempotent.
 *
 * Exact verified totals:
 * - Total Stock: 20 + 3 + 4 + 6 = 33 পিস
 * - Total Purchase Value (মোট ক্রয়মূল্য): 12,600 + 2,025 + 2,320 + 2,886 = ৳ 19,831
 */
export const INITIAL_SEED_PRODUCTS: readonly DemoProduct[] = [
  {
    id: "BCE-104",
    name: "আকিজ ১৮ওয়াড প্যানেল লাইট",
    sku: "BCE-104",
    barcode: "BCE-104",
    category: INITIAL_BUSINESS_CATEGORY,
    company: INITIAL_COMPANY_NAME,
    unit: INITIAL_UNIT,
    purchaseRate: 630,
    saleRate: 120,
    paidStock: 20,
    freeStock: 0,
    minStock: 5,
  },
  {
    id: "BCE-103",
    name: "আকিজ ১৮ ওয়াড ইমারজেন্সী",
    sku: "BCE-103",
    barcode: "BCE-103",
    category: INITIAL_BUSINESS_CATEGORY,
    company: INITIAL_COMPANY_NAME,
    unit: INITIAL_UNIT,
    purchaseRate: 675,
    saleRate: 900,
    paidStock: 3,
    freeStock: 0,
    minStock: 5,
  },
  {
    id: "BCE-102",
    name: "আকিজ ১২ওয়াড লাইট ইমারজেন্সী",
    sku: "BCE-102",
    barcode: "BCE-102",
    category: INITIAL_BUSINESS_CATEGORY,
    company: INITIAL_COMPANY_NAME,
    unit: INITIAL_UNIT,
    purchaseRate: 580,
    saleRate: 750,
    paidStock: 4,
    freeStock: 0,
    minStock: 5,
  },
  {
    id: "BCE-101",
    name: "আকিজ ১২ওয়াড প্যানেল লাইট",
    sku: "BCE-101",
    barcode: "BCE-101",
    category: INITIAL_BUSINESS_CATEGORY,
    company: INITIAL_COMPANY_NAME,
    unit: INITIAL_UNIT,
    purchaseRate: 481,
    saleRate: 600,
    paidStock: 6,
    freeStock: 0,
    minStock: 5,
  },
];

export function createRetailPosState(): DemoState {
  return {
    mode: "retail-pos",
    activeOrgId: "org-bismillah-cctv",
    orgs: [
      {
        id: "org-bismillah-cctv",
        name: BUSINESS.nameBn,
        address: BUSINESS.address,
        phone: BUSINESS.phoneDisplay,
        email: BUSINESS.email,
        ownerName: BUSINESS.ownerBn,
        initials: BUSINESS.initials,
        dealerCode: BUSINESS.shopCode,
        tradeLicense: "TRAD/BCE/2026-0148",
        bin: "004912854-0102",
      },
    ],
    categories: [INITIAL_BUSINESS_CATEGORY],
    products: INITIAL_SEED_PRODUCTS.map((p) => ({ ...p })),
    customers: [],
    suppliers: [],
    invoices: [],
    purchases: [],
    ledger: [],
    accounts: baseAccounts(0, 0, 0, 0),
    orders: [],
    staff: [],
    employees: [],
    salaryPayments: [],
    serviceJobs: [],
    notifications: [],
    routes: [],
    returns: [],
    companies: INITIAL_SEED_COMPANIES.map((c) => ({ ...c })),
    settings: {
      invoicePrefix: "BCE",
      invoiceFooter: `ধন্যবাদ! আবার আসবেন — ${BUSINESS.nameBn} (${BUSINESS.phoneDisplay})`,
      invoiceTemplate: "compact",
      allowNegativeStock: false,
      vatEnabled: false,
    },
  };
}
