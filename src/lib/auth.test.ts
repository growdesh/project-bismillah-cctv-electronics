import assert from "node:assert/strict";
import test from "node:test";
import {
  INTERNAL_AUTH_DOMAIN,
  OWNER_PHONE,
  canEditStockForRole,
  clearLocalAuthSession,
  getDefaultRouteForRole,
  internalEmailToPhone,
  isRouteAllowedForRole,
  loadAuthSession,
  mapFirebaseAuthErrorBn,
  normalizePasswordInput,
  normalizePhoneInput,
  phoneToInternalEmail,
  resolveRetailPosSubPath,
  saveAuthSession,
} from "./auth";
import {
  INITIAL_BUSINESS_CATEGORY,
  INITIAL_COMPANY_NAME,
  INITIAL_SEED_PRODUCTS,
  createRetailPosState,
} from "../demos/retail-pos/seed";
import firebaseAppletConfig from "../../firebase-applet-config.json";
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID, sanitizeInternalDomain } from "./firebase";

test("firebase client config matches provisioned firebase-applet-config.json", () => {
  assert.equal(FIREBASE_PROJECT_ID, firebaseAppletConfig.projectId);
  assert.equal(FIRESTORE_DATABASE_ID, firebaseAppletConfig.firestoreDatabaseId);
});

test("clean-start seed contains only the 4 Akij Group products totaling 33 pcs and BDT 19,831", () => {
  assert.equal(INITIAL_SEED_PRODUCTS.length, 4);
  const skus = INITIAL_SEED_PRODUCTS.map((p) => p.sku);
  assert.deepEqual(skus, ["BCE-104", "BCE-103", "BCE-102", "BCE-101"]);

  for (const product of INITIAL_SEED_PRODUCTS) {
    assert.equal(product.category, INITIAL_BUSINESS_CATEGORY);
    assert.equal(product.company, INITIAL_COMPANY_NAME);
    assert.equal(product.unit, "পিস");
    assert.equal(product.id, product.sku);
  }

  const totalQty = INITIAL_SEED_PRODUCTS.reduce((sum, p) => sum + p.paidStock + p.freeStock, 0);
  const totalPurchaseValue = INITIAL_SEED_PRODUCTS.reduce(
    (sum, p) => sum + (p.paidStock + p.freeStock) * p.purchaseRate,
    0,
  );
  assert.equal(totalQty, 33);
  assert.equal(totalPurchaseValue, 19831);

  const initialState = createRetailPosState();
  assert.equal(initialState.products.length, 4);
  assert.equal(initialState.invoices.length, 0);
  assert.equal(initialState.purchases.length, 0);
  assert.equal(initialState.customers.length, 0);
  assert.equal(initialState.suppliers.length, 0);
  assert.equal(initialState.employees.length, 0);
  assert.equal(initialState.serviceJobs.length, 0);
});

test("normalizes Bangladeshi phone numbers (Bengali digits, +880, punctuation) and passwords cleanly", () => {
  assert.equal(normalizePhoneInput("01609099713"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("+880 1609-099713"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("8801609099713"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("008801609099713"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("+88 ০১৬০৯-০৯৯৭১৩"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("1609099713"), OWNER_PHONE);
  assert.equal(normalizePhoneInput("   "), "");

  assert.equal(normalizePasswordInput("  ০১৬০৯০৯৯৭১৩  "), "01609099713");
  assert.equal(normalizePasswordInput(" Pass@১২৩৪ "), "Pass@1234");
});

test("silently maps mobile numbers to hidden internal email and strips domain cleanly", () => {
  assert.equal(phoneToInternalEmail("01609099713"), `01609099713@${INTERNAL_AUTH_DOMAIN}`);
  assert.equal(phoneToInternalEmail("+88 ০১৭১৮-৫৫৪৪১১"), `01718554411@${INTERNAL_AUTH_DOMAIN}`);
  assert.equal(phoneToInternalEmail("12345"), "");

  assert.equal(internalEmailToPhone(`01609099713@${INTERNAL_AUTH_DOMAIN}`), "01609099713");
  assert.equal(internalEmailToPhone(null), "");

  assert.equal(
    sanitizeInternalDomain(`Error for 01609099713@${INTERNAL_AUTH_DOMAIN}`),
    "Error for 01609099713",
  );
});

test("maps Firebase Auth errors to Bengali without ever leaking @growdeshit.com", () => {
  const codes = [
    "auth/invalid-credential",
    "auth/user-not-found",
    "auth/wrong-password",
    "auth/invalid-email",
    "auth/too-many-requests",
    "auth/network-request-failed",
    "auth/weak-password",
    "auth/email-already-in-use",
    "auth/user-disabled",
    "auth/operation-not-allowed",
  ];

  for (const code of codes) {
    const msg = mapFirebaseAuthErrorBn({ code, message: `Firebase: ${code} (01609099713@growdeshit.com)` });
    assert.ok(msg.length > 0);
    assert.equal(msg.toLowerCase().includes("growdeshit"), false);
    assert.equal(msg.includes("@"), false);
  }

  const invalidMsg = mapFirebaseAuthErrorBn({ code: "auth/invalid-credential" });
  assert.match(invalidMsg, /মোবাইল নম্বর বা পাসওয়ার্ড সঠিক নয়/);
});

test("memory auth session saves, normalizes phone, and clears cleanly", () => {
  clearLocalAuthSession();
  assert.equal(loadAuthSession(), null);

  saveAuthSession(
    {
      id: "uid-admin-1",
      name: "Admin",
      phone: "+8801609099713",
      role: "admin",
    },
    "firebase-id-token-abc",
  );

  assert.equal(loadAuthSession()?.user.phone, OWNER_PHONE);
  assert.equal(loadAuthSession()?.token, "firebase-id-token-abc");

  clearLocalAuthSession();
  assert.equal(loadAuthSession(), null);
});

test("enforces strict 2-role RBAC (admin & staff only) for routes, default landing, and Stock", () => {
  // Default landing routes
  assert.equal(getDefaultRouteForRole("admin"), "/");
  assert.equal(getDefaultRouteForRole("staff"), "/servicing");

  // Admin has full access to all modules
  assert.equal(isRouteAllowedForRole("/", "admin"), true);
  assert.equal(isRouteAllowedForRole("/stock", "admin"), true);
  assert.equal(isRouteAllowedForRole("/reports", "admin"), true);
  assert.equal(isRouteAllowedForRole("/staff", "admin"), true);
  assert.equal(isRouteAllowedForRole("/purchases", "admin"), true);
  assert.equal(isRouteAllowedForRole("/servicing", "admin"), true);

  // Staff can access ONLY Servicing and Notifications
  assert.equal(isRouteAllowedForRole("/servicing", "staff"), true);
  assert.equal(isRouteAllowedForRole("/notifications", "staff"), true);

  // Staff is blocked from Stock, Dashboard, POS Sales, Customers, Purchases, Suppliers, Reports, Staff, Settings
  assert.equal(isRouteAllowedForRole("/stock", "staff"), false);
  assert.equal(isRouteAllowedForRole("/", "staff"), false);
  assert.equal(isRouteAllowedForRole("/sales/new", "staff"), false);
  assert.equal(isRouteAllowedForRole("/sales", "staff"), false);
  assert.equal(isRouteAllowedForRole("/customers", "staff"), false);
  assert.equal(isRouteAllowedForRole("/suppliers", "staff"), false);
  assert.equal(isRouteAllowedForRole("/purchases", "staff"), false);
  assert.equal(isRouteAllowedForRole("/money", "staff"), false);
  assert.equal(isRouteAllowedForRole("/reports", "staff"), false);
  assert.equal(isRouteAllowedForRole("/staff", "staff"), false);
  assert.equal(isRouteAllowedForRole("/settings", "staff"), false);
  assert.equal(isRouteAllowedForRole("/more", "staff"), false);

  // Stock edit permission strictly Admin-only
  assert.equal(canEditStockForRole("admin"), true);
  assert.equal(canEditStockForRole("staff"), false);
});

test("resolves root and legacy /demo/retail-pos paths cleanly", () => {
  assert.equal(resolveRetailPosSubPath("/"), "/");
  assert.equal(resolveRetailPosSubPath("/sales/new"), "/sales/new");
  assert.equal(resolveRetailPosSubPath("/demo/retail-pos"), "/");
  assert.equal(resolveRetailPosSubPath("/demo/retail-pos/"), "/");
  assert.equal(resolveRetailPosSubPath("/demo/retail-pos/stock"), "/stock");
  assert.equal(resolveRetailPosSubPath("/demo/retail-pos/sales/new/"), "/sales/new");
});

test("reconcileAdminEmployees syncs missing active staff users and filters inactive/admin profiles", async () => {
  const { reconcileAdminEmployees } = await import("./firestoreStore");
  const result = reconcileAdminEmployees(
    [
      {
        id: "uid-existing",
        authUid: "uid-existing",
        name: "সচল কর্মী",
        phone: "01711000111",
        address: "সিলেট",
        monthlySalary: 12000,
        joinedAt: "2026-11-01T10:00:00.000Z",
        active: true,
        role: "staff",
        roleType: "staff",
      },
      {
        id: "uid-deactivated",
        authUid: "uid-deactivated",
        name: "নিষ্ক্রিয় কর্মী",
        phone: "01711000222",
        address: "সিলেট",
        monthlySalary: 10000,
        joinedAt: "2026-11-02T10:00:00.000Z",
        active: true,
        role: "staff",
        roleType: "staff",
      },
    ],
    [
      {
        uid: "uid-admin",
        name: "অ্যাডমিন",
        phone: OWNER_PHONE,
        role: "admin",
        active: true,
      },
      {
        uid: "uid-existing",
        name: "সচল কর্মী",
        phone: "01711000111",
        role: "staff",
        staffId: "uid-existing",
        active: true,
      },
      {
        uid: "uid-deactivated",
        name: "নিষ্ক্রিয় কর্মী",
        phone: "01711000222",
        role: "staff",
        staffId: "uid-deactivated",
        active: false,
      },
      {
        uid: "uid-missing-emp",
        name: "নতুন ফিল্ড স্টাফ",
        phone: "01711000333",
        role: "staff",
        staffId: "uid-missing-emp",
        active: true,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    ],
  );

  assert.equal(result.employees.length, 2);
  assert.equal(result.employees[0].id, "uid-missing-emp");
  assert.equal(result.employees[0].authUid, "uid-missing-emp");
  assert.equal(result.employees[0].role, "staff");
  assert.equal(result.employees[1].id, "uid-existing");
  assert.equal(result.missingEmployeeDocs.length, 1);
  assert.equal(result.missingEmployeeDocs[0].id, "uid-missing-emp");
});
