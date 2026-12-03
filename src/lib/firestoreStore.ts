import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
  writeBatch,
  type QueryConstraint,
} from "firebase/firestore";
import { INITIAL_SEED_COMPANIES, INITIAL_SEED_PRODUCTS } from "../demos/retail-pos/seed";
import type {
  DemoAccount,
  DemoCompany,
  DemoCustomer,
  DemoInvoice,
  DemoLedgerEntry,
  DemoOrg,
  DemoProduct,
  DemoReturn,
  DemoSettings,
  DemoState,
  DemoSupplier,
  PosAuthUser,
  PosEmployee,
  PosNotification,
  PosSalaryPayment,
  PosServiceJob,
} from "../demos/shared/demoTypes";
import { canEditStockForRole, normalizePhoneInput, type UserProfileDoc } from "./auth";
import { auth, db, handleFirestoreError, OperationType } from "./firebase";

const APP_CONFIG_DOC_ID = "main";
const INVOICE_WINDOW_DAYS = 180;
const NOTIFICATION_WINDOW_DAYS = 30;
const QUERY_DOC_LIMIT = 250;

export interface AppConfigDocument {
  activeOrgId: string;
  orgs: DemoOrg[];
  categories: string[];
  companies: DemoCompany[];
  accounts: DemoAccount[];
  settings: DemoSettings;
  updatedAt: string;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

/**
 * Sanitizes a SKU string into a valid Firestore document ID matching `^[a-zA-Z0-9_\-]+$`.
 */
export function sanitizeProductDocId(rawSkuOrId: string, fallbackId?: string): string {
  const cleaned = String(rawSkuOrId || "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9_-]/g, "");
  if (cleaned.length >= 1 && cleaned.length <= 64) return cleaned;
  if (fallbackId && /^[a-zA-Z0-9_-]{1,64}$/.test(fallbackId)) return fallbackId;
  return `BCE-${Date.now().toString(36).toUpperCase()}`;
}

/**
 * Reconciles `employees` with `users` (role === "staff") for Admin so both the Staff page
 * and Servicing job assignment picker always stay 100% consistent.
 * - Excludes admin users and any deactivated staff (`active === false`).
 * - Backfills any active `staff` user in `users` that lacks a matching `employees` document.
 */
export function reconcileAdminEmployees(
  rawEmployees: PosEmployee[],
  rawUsers: UserProfileDoc[],
): { employees: PosEmployee[]; missingEmployeeDocs: PosEmployee[] } {
  const inactiveUids = new Set<string>();
  const inactivePhones = new Set<string>();
  const activeStaffUsers: UserProfileDoc[] = [];

  for (const user of rawUsers) {
    if (user.role !== "staff") continue;
    const uid = user.uid || user.staffId || "";
    const phone = normalizePhoneInput(user.phone || "");
    if (user.active === false) {
      if (uid) inactiveUids.add(uid);
      if (user.staffId) inactiveUids.add(user.staffId);
      if (phone) inactivePhones.add(phone);
      continue;
    }
    activeStaffUsers.push({
      ...user,
      uid,
      phone,
    });
  }

  const normalizedEmployees: PosEmployee[] = [];
  const seenIds = new Set<string>();
  const seenAuthUids = new Set<string>();
  const seenPhones = new Set<string>();

  for (const emp of rawEmployees) {
    if (emp.active === false) continue;
    const authUid = emp.authUid || emp.id;
    const phone = normalizePhoneInput(emp.phone || "");
    if (inactiveUids.has(emp.id) || inactiveUids.has(authUid)) continue;
    if (phone && inactivePhones.has(phone)) continue;
    if (seenIds.has(emp.id) || (authUid && seenAuthUids.has(authUid))) continue;

    const cleanEmp: PosEmployee = {
      ...emp,
      authUid,
      phone: phone || emp.phone,
      address: emp.address || "—",
      monthlySalary: Math.max(0, Math.round(Number(emp.monthlySalary) || 0)),
      active: true,
      role: "staff",
      roleType: "staff",
    };

    normalizedEmployees.push(cleanEmp);
    seenIds.add(cleanEmp.id);
    if (authUid) seenAuthUids.add(authUid);
    if (phone) seenPhones.add(phone);
  }

  const missingEmployeeDocs: PosEmployee[] = [];
  const fallbackNow = new Date().toISOString();

  for (const staffUser of activeStaffUsers) {
    const uid = staffUser.uid || staffUser.staffId || "";
    if (!uid) continue;
    const phone = normalizePhoneInput(staffUser.phone || "");
    const alreadyExists =
      seenIds.has(uid) ||
      seenAuthUids.has(uid) ||
      (staffUser.staffId ? seenIds.has(staffUser.staffId) : false) ||
      (phone ? seenPhones.has(phone) : false);

    if (alreadyExists) continue;

    const syncedEmp: PosEmployee = {
      id: uid,
      authUid: uid,
      name: staffUser.name?.trim() || "স্টাফ",
      phone: phone || staffUser.phone || "",
      address: "—",
      monthlySalary: 0,
      joinedAt: staffUser.createdAt || fallbackNow,
      active: true,
      role: "staff",
      roleType: "staff",
      passwordUpdatedAt: staffUser.passwordUpdatedAt || staffUser.createdAt || fallbackNow,
    };

    normalizedEmployees.push(syncedEmp);
    missingEmployeeDocs.push(syncedEmp);
    seenIds.add(uid);
    seenAuthUids.add(uid);
    if (phone) seenPhones.add(phone);
  }

  normalizedEmployees.sort((a, b) => (b.joinedAt || "").localeCompare(a.joinedAt || ""));

  return { employees: normalizedEmployees, missingEmployeeDocs };
}

async function safeGetCollection<T>(
  colName: string,
  constraints: QueryConstraint[] = [],
): Promise<T[]> {
  try {
    const colRef = collection(db, colName);
    const q = constraints.length > 0 ? query(colRef, ...constraints) : colRef;
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }) as T);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colName);
  }
}

export async function saveAppConfigDoc(state: DemoState): Promise<void> {
  const payload: AppConfigDocument = {
    activeOrgId: state.activeOrgId,
    orgs: state.orgs,
    categories: state.categories,
    companies: state.companies,
    accounts: state.accounts,
    settings: state.settings,
    updatedAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, "app_config", APP_CONFIG_DOC_ID), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `app_config/${APP_CONFIG_DOC_ID}`);
  }
}

/**
 * Idempotently seeds `app_config/main` and the exact 4 initial products (`BCE-101` .. `BCE-104`)
 * using SKU codes as deterministic Firestore doc IDs so re-running never creates duplicates.
 */
export async function seedInitialInventoryToFirestore(seed: DemoState): Promise<DemoProduct[]> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  // Ensure app_config/main includes the initial category & company without wiping customized org settings
  const configRef = doc(db, "app_config", APP_CONFIG_DOC_ID);
  let existingConfig: Partial<AppConfigDocument> | null = null;
  try {
    const cfgSnap = await getDoc(configRef);
    if (cfgSnap.exists()) {
      existingConfig = cfgSnap.data() as Partial<AppConfigDocument>;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `app_config/${APP_CONFIG_DOC_ID}`);
  }

  const mergedCategories = Array.from(
    new Set([...(existingConfig?.categories ?? []), ...seed.categories]),
  );
  const existingCompanies = existingConfig?.companies ?? [];
  const companyMap = new Map<string, DemoCompany>();
  for (const c of INITIAL_SEED_COMPANIES) companyMap.set(c.id, { ...c });
  for (const c of existingCompanies) companyMap.set(c.id, c);

  const nextConfig: AppConfigDocument = {
    activeOrgId: existingConfig?.activeOrgId || seed.activeOrgId,
    orgs:
      Array.isArray(existingConfig?.orgs) && existingConfig.orgs.length > 0
        ? existingConfig.orgs
        : seed.orgs,
    categories: mergedCategories,
    companies: Array.from(companyMap.values()),
    accounts:
      Array.isArray(existingConfig?.accounts) && existingConfig.accounts.length > 0
        ? existingConfig.accounts
        : seed.accounts,
    settings: existingConfig?.settings ? { ...seed.settings, ...existingConfig.settings } : seed.settings,
    updatedAt: nowIso,
  };

  batch.set(configRef, nextConfig);

  const seededProducts: DemoProduct[] = INITIAL_SEED_PRODUCTS.map((item) => ({
    ...item,
  }));

  for (const product of seededProducts) {
    const docId = sanitizeProductDocId(product.sku, product.id);
    batch.set(
      doc(db, "products", docId),
      stripUndefined({
        ...product,
        id: docId,
        sku: product.sku,
        updatedAt: nowIso,
      }),
    );
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, "products/seed");
  }

  return seededProducts;
}

/**
 * Loads POS state on demand from the provisioned Firestore database with Spark free-tier read budgets:
 * - Single compact config doc (`app_config/main`)
 * - On-demand date-scoped collection queries (no permanent full-collection `onSnapshot`)
 * - Auto-seeds the 4 Akij Group products if `products` is empty and user is Admin
 * - Enforces role scoping for staff/servicing queries
 */
export async function loadInitialPosState(
  user: PosAuthUser,
  seed: DemoState,
): Promise<DemoState> {
  const isAdmin = user.role === "admin";
  const canSeePurchasePrice = canEditStockForRole(user.role);
  const staffKey = user.staffId || user.id;

  // 1. Load compact app_config/main (1 read)
  let configDoc: Partial<AppConfigDocument> | null = null;
  try {
    const cfgSnap = await getDoc(doc(db, "app_config", APP_CONFIG_DOC_ID));
    if (cfgSnap.exists()) {
      configDoc = cfgSnap.data() as Partial<AppConfigDocument>;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `app_config/${APP_CONFIG_DOC_ID}`);
  }

  // 2. Load products catalog
  let products = await safeGetCollection<DemoProduct>("products", [limit(500)]);

  // Auto-seed exact 4 initial products if empty and user is Admin
  if (products.length === 0 && isAdmin) {
    products = await seedInitialInventoryToFirestore(seed);
    if (!configDoc) {
      configDoc = {
        activeOrgId: seed.activeOrgId,
        orgs: seed.orgs,
        categories: seed.categories,
        companies: seed.companies,
        accounts: seed.accounts,
        settings: seed.settings,
      };
    }
  }

  // Sort deterministic BCE-104..BCE-101 cleanly (newest SKU first, matching table order)
  products.sort((a, b) => b.sku.localeCompare(a.sku, "en", { numeric: true }));

  const scopedProducts = canSeePurchasePrice
    ? products
    : products.map((p) => ({ ...p, purchaseRate: 0 }));

  const invoiceSince = isoDaysAgo(INVOICE_WINDOW_DAYS);
  const notifSince = isoDaysAgo(NOTIFICATION_WINDOW_DAYS);

  // 3. Load operational collections in parallel with date/role bounds
  // Strict 2-role RBAC: staff loads ONLY assigned serviceJobs & notifications (never customers/invoices/suppliers/finance)
  const [
    customers,
    invoices,
    serviceJobs,
    notifications,
    suppliers,
    purchases,
    ledger,
    rawEmployees,
    rawUsers,
    salaryPayments,
    returns,
  ] = await Promise.all([
    isAdmin
      ? safeGetCollection<DemoCustomer>("customers", [limit(QUERY_DOC_LIMIT)])
      : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<DemoInvoice>("invoices", [
          where("date", ">=", invoiceSince),
          orderBy("date", "desc"),
          limit(QUERY_DOC_LIMIT),
        ]).catch(() => safeGetCollection<DemoInvoice>("invoices", [limit(QUERY_DOC_LIMIT)]))
      : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<PosServiceJob>("serviceJobs", [
          orderBy("createdAt", "desc"),
          limit(QUERY_DOC_LIMIT),
        ]).catch(() => safeGetCollection<PosServiceJob>("serviceJobs", [limit(QUERY_DOC_LIMIT)]))
      : safeGetCollection<PosServiceJob>("serviceJobs", [
          where("staffIds", "array-contains", staffKey),
          limit(QUERY_DOC_LIMIT),
        ]),
    isAdmin
      ? safeGetCollection<PosNotification>("notifications", [
          where("createdAt", ">=", notifSince),
          orderBy("createdAt", "desc"),
          limit(150),
        ]).catch(() => safeGetCollection<PosNotification>("notifications", [limit(150)]))
      : safeGetCollection<PosNotification>("notifications", [
          where("assignedStaffIds", "array-contains", staffKey),
          limit(150),
        ]),
    isAdmin ? safeGetCollection<DemoSupplier>("suppliers", [limit(QUERY_DOC_LIMIT)]) : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<DemoInvoice>("purchases", [
          where("date", ">=", invoiceSince),
          orderBy("date", "desc"),
          limit(QUERY_DOC_LIMIT),
        ]).catch(() => safeGetCollection<DemoInvoice>("purchases", [limit(QUERY_DOC_LIMIT)]))
      : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<DemoLedgerEntry>("ledger", [
          where("date", ">=", invoiceSince),
          orderBy("date", "desc"),
          limit(QUERY_DOC_LIMIT),
        ]).catch(() => safeGetCollection<DemoLedgerEntry>("ledger", [limit(QUERY_DOC_LIMIT)]))
      : Promise.resolve([]),
    isAdmin ? safeGetCollection<PosEmployee>("employees", [limit(200)]) : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<UserProfileDoc>("users", [limit(200)]).catch(() => [])
      : Promise.resolve([]),
    isAdmin
      ? safeGetCollection<PosSalaryPayment>("salaryPayments", [
          orderBy("paidAt", "desc"),
          limit(QUERY_DOC_LIMIT),
        ]).catch(() => safeGetCollection<PosSalaryPayment>("salaryPayments", [limit(QUERY_DOC_LIMIT)]))
      : Promise.resolve([]),
    isAdmin ? safeGetCollection<DemoReturn>("returns", [limit(QUERY_DOC_LIMIT)]) : Promise.resolve([]),
  ]);

  let employees: PosEmployee[] = [];
  if (isAdmin) {
    const reconciled = reconcileAdminEmployees(rawEmployees, rawUsers);
    employees = reconciled.employees;
    if (reconciled.missingEmployeeDocs.length > 0) {
      const backfillBatch = writeBatch(db);
      for (const emp of reconciled.missingEmployeeDocs) {
        backfillBatch.set(doc(db, "employees", emp.id), stripUndefined({ ...emp }));
      }
      void backfillBatch.commit().catch(() => {});
    }
  }

  const rawAccounts =
    Array.isArray(configDoc?.accounts) && configDoc.accounts.length > 0
      ? configDoc.accounts
      : seed.accounts;
  const scopedAccounts = isAdmin
    ? rawAccounts
    : rawAccounts.map((a) => ({ ...a, balance: 0 }));

  const derivedCategories = Array.from(
    new Set([
      ...(Array.isArray(configDoc?.categories) ? configDoc.categories : seed.categories),
      ...scopedProducts.map((p) => p.category).filter(Boolean),
    ]),
  );

  // Non-admin only sees invoices linked to their servicing jobs or created by them
  const visibleJobIds = new Set(serviceJobs.map((j) => j.id));
  const linkedInvoiceIds = new Set(serviceJobs.flatMap((j) => j.linkedInvoiceIds || []));
  const scopedInvoices = isAdmin
    ? invoices
    : invoices.filter(
        (inv) =>
          (inv as DemoInvoice & { createdByUid?: string }).createdByUid === user.id ||
          (inv.serviceJobId && visibleJobIds.has(inv.serviceJobId)) ||
          linkedInvoiceIds.has(inv.id),
      );

  return {
    ...seed,
    activeOrgId: configDoc?.activeOrgId || seed.activeOrgId,
    orgs:
      Array.isArray(configDoc?.orgs) && configDoc.orgs.length > 0 ? configDoc.orgs : seed.orgs,
    categories: derivedCategories.length > 0 ? derivedCategories : seed.categories,
    companies:
      Array.isArray(configDoc?.companies) && configDoc.companies.length > 0
        ? configDoc.companies
        : seed.companies,
    accounts: scopedAccounts,
    settings: configDoc?.settings ? { ...seed.settings, ...configDoc.settings } : seed.settings,
    products: scopedProducts,
    customers,
    suppliers,
    invoices: scopedInvoices,
    purchases,
    ledger,
    employees,
    salaryPayments,
    serviceJobs,
    notifications,
    returns,
  };
}

export async function upsertProductDoc(
  product: DemoProduct,
  previousId?: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const targetId = sanitizeProductDocId(product.id || product.sku);
  const payload = stripUndefined({
    ...product,
    id: targetId,
    updatedAt: nowIso,
  });

  if (previousId && previousId !== targetId) {
    const batch = writeBatch(db);
    batch.set(doc(db, "products", targetId), payload);
    batch.delete(doc(db, "products", previousId));
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `products/${targetId}`);
    }
    return;
  }

  try {
    await setDoc(doc(db, "products", targetId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `products/${targetId}`);
  }
}

export async function updateProductsCategoryBatch(products: DemoProduct[]): Promise<void> {
  if (products.length === 0) return;
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  for (const p of products) {
    batch.set(doc(db, "products", p.id), stripUndefined({ ...p, updatedAt: nowIso }));
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, "products");
  }
}

export async function saveSaleTransaction(params: {
  user: PosAuthUser;
  invoice: DemoInvoice;
  updatedProducts: DemoProduct[];
  updatedCustomer?: DemoCustomer;
  updatedServiceJob?: PosServiceJob;
  newLedgerEntry?: DemoLedgerEntry;
  nextStateForConfig: DemoState;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  batch.set(
    doc(db, "invoices", params.invoice.id),
    stripUndefined({
      ...params.invoice,
      createdAt: params.invoice.date || nowIso,
      createdByUid: params.user.id,
    }),
  );

  for (const prod of params.updatedProducts) {
    batch.set(
      doc(db, "products", prod.id),
      stripUndefined({
        ...prod,
        updatedAt: nowIso,
      }),
      { merge: true },
    );
  }

  if (params.updatedCustomer) {
    batch.set(
      doc(db, "customers", params.updatedCustomer.id),
      stripUndefined({
        ...params.updatedCustomer,
        updatedAt: nowIso,
      }),
    );
  }

  if (params.updatedServiceJob) {
    batch.set(
      doc(db, "serviceJobs", params.updatedServiceJob.id),
      stripUndefined({
        ...params.updatedServiceJob,
        updatedAt: nowIso,
      }),
    );
  }

  if (params.user.role === "admin") {
    if (params.newLedgerEntry) {
      batch.set(
        doc(db, "ledger", params.newLedgerEntry.id),
        stripUndefined({
          ...params.newLedgerEntry,
          createdAt: params.newLedgerEntry.date || nowIso,
        }),
      );
    }
    batch.set(doc(db, "app_config", APP_CONFIG_DOC_ID), {
      activeOrgId: params.nextStateForConfig.activeOrgId,
      orgs: params.nextStateForConfig.orgs,
      categories: params.nextStateForConfig.categories,
      companies: params.nextStateForConfig.companies,
      accounts: params.nextStateForConfig.accounts,
      settings: params.nextStateForConfig.settings,
      updatedAt: nowIso,
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invoices/${params.invoice.id}`);
  }
}

export async function savePurchaseTransaction(params: {
  purchase: DemoInvoice;
  updatedProducts: DemoProduct[];
  updatedSupplier?: DemoSupplier;
  newLedgerEntry?: DemoLedgerEntry;
  nextStateForConfig: DemoState;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  batch.set(
    doc(db, "purchases", params.purchase.id),
    stripUndefined({
      ...params.purchase,
      createdAt: params.purchase.date || nowIso,
    }),
  );

  for (const prod of params.updatedProducts) {
    batch.set(
      doc(db, "products", prod.id),
      stripUndefined({ ...prod, updatedAt: nowIso }),
    );
  }

  if (params.updatedSupplier) {
    batch.set(
      doc(db, "suppliers", params.updatedSupplier.id),
      stripUndefined({ ...params.updatedSupplier, updatedAt: nowIso }),
    );
  }

  if (params.newLedgerEntry) {
    batch.set(
      doc(db, "ledger", params.newLedgerEntry.id),
      stripUndefined({
        ...params.newLedgerEntry,
        createdAt: params.newLedgerEntry.date || nowIso,
      }),
    );
  }

  batch.set(doc(db, "app_config", APP_CONFIG_DOC_ID), {
    activeOrgId: params.nextStateForConfig.activeOrgId,
    orgs: params.nextStateForConfig.orgs,
    categories: params.nextStateForConfig.categories,
    companies: params.nextStateForConfig.companies,
    accounts: params.nextStateForConfig.accounts,
    settings: params.nextStateForConfig.settings,
    updatedAt: nowIso,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `purchases/${params.purchase.id}`);
  }
}

export async function saveCustomerDoc(customer: DemoCustomer): Promise<void> {
  try {
    await setDoc(
      doc(db, "customers", customer.id),
      stripUndefined({ ...customer, updatedAt: new Date().toISOString() }),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `customers/${customer.id}`);
  }
}

export async function deleteCustomerDoc(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, "customers", id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `customers/${id}`);
  }
}

export async function saveSupplierDoc(supplier: DemoSupplier): Promise<void> {
  try {
    await setDoc(
      doc(db, "suppliers", supplier.id),
      stripUndefined({ ...supplier, updatedAt: new Date().toISOString() }),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `suppliers/${supplier.id}`);
  }
}

export async function saveEmployeeDoc(employee: PosEmployee & { authUid?: string }): Promise<void> {
  const uid = employee.authUid || employee.id;
  const payload = stripUndefined({
    ...employee,
    id: employee.id,
    authUid: uid,
    role: "staff",
    roleType: "staff",
    active: employee.active !== false,
  });
  try {
    await setDoc(doc(db, "employees", employee.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `employees/${employee.id}`);
  }
}

export async function deleteEmployeeDoc(
  id: string,
  options?: { authUid?: string; phone?: string },
): Promise<void> {
  const currentAdminUid = auth.currentUser?.uid || "";
  const batch = writeBatch(db);
  batch.delete(doc(db, "employees", id));

  const candidateUids = new Set<string>([id]);
  if (options?.authUid) candidateUids.add(options.authUid);

  try {
    for (const uid of candidateUids) {
      if (!uid || uid === currentAdminUid) continue;
      const userRef = doc(db, "users", uid);
      const snap = await getDoc(userRef);
      if (snap.exists() && snap.data()?.role === "staff") {
        batch.delete(userRef);
      }
    }

    const cleanPhone = normalizePhoneInput(options?.phone || "");
    if (cleanPhone) {
      const usersSnap = await getDocs(
        query(collection(db, "users"), where("phone", "==", cleanPhone), limit(20)),
      );
      for (const userDoc of usersSnap.docs) {
        if (userDoc.id === currentAdminUid) continue;
        if (userDoc.data()?.role === "staff") {
          batch.delete(userDoc.ref);
          if (userDoc.id !== id) {
            batch.delete(doc(db, "employees", userDoc.id));
          }
        }
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `employees/${id}`);
  }
}

export async function saveSalaryPaymentTransaction(params: {
  payment: PosSalaryPayment;
  ledgerEntry: DemoLedgerEntry;
  nextStateForConfig: DemoState;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(doc(db, "salaryPayments", params.payment.id), stripUndefined({ ...params.payment }));
  batch.set(
    doc(db, "ledger", params.ledgerEntry.id),
    stripUndefined({ ...params.ledgerEntry, createdAt: nowIso }),
  );
  batch.set(doc(db, "app_config", APP_CONFIG_DOC_ID), {
    activeOrgId: params.nextStateForConfig.activeOrgId,
    orgs: params.nextStateForConfig.orgs,
    categories: params.nextStateForConfig.categories,
    companies: params.nextStateForConfig.companies,
    accounts: params.nextStateForConfig.accounts,
    settings: params.nextStateForConfig.settings,
    updatedAt: nowIso,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `salaryPayments/${params.payment.id}`);
  }
}

export async function saveLedgerTransaction(params: {
  entry: DemoLedgerEntry;
  updatedCustomer?: DemoCustomer;
  updatedSupplier?: DemoSupplier;
  nextStateForConfig: DemoState;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(
    doc(db, "ledger", params.entry.id),
    stripUndefined({ ...params.entry, createdAt: params.entry.date || nowIso }),
  );
  if (params.updatedCustomer) {
    batch.set(
      doc(db, "customers", params.updatedCustomer.id),
      stripUndefined({ ...params.updatedCustomer, updatedAt: nowIso }),
    );
  }
  if (params.updatedSupplier) {
    batch.set(
      doc(db, "suppliers", params.updatedSupplier.id),
      stripUndefined({ ...params.updatedSupplier, updatedAt: nowIso }),
    );
  }
  batch.set(doc(db, "app_config", APP_CONFIG_DOC_ID), {
    activeOrgId: params.nextStateForConfig.activeOrgId,
    orgs: params.nextStateForConfig.orgs,
    categories: params.nextStateForConfig.categories,
    companies: params.nextStateForConfig.companies,
    accounts: params.nextStateForConfig.accounts,
    settings: params.nextStateForConfig.settings,
    updatedAt: nowIso,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `ledger/${params.entry.id}`);
  }
}

export async function saveServiceJobWithNotifications(params: {
  job: PosServiceJob;
  notifications: PosNotification[];
  updatedCustomer?: DemoCustomer;
  newLedgerEntry?: DemoLedgerEntry;
  nextStateForConfig?: DemoState;
  isAdmin: boolean;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(
    doc(db, "serviceJobs", params.job.id),
    stripUndefined({ ...params.job, updatedAt: nowIso }),
  );
  for (const ntf of params.notifications) {
    batch.set(doc(db, "notifications", ntf.id), stripUndefined({ ...ntf }));
  }
  if (params.updatedCustomer) {
    batch.set(
      doc(db, "customers", params.updatedCustomer.id),
      stripUndefined({ ...params.updatedCustomer, updatedAt: nowIso }),
    );
  }
  if (params.isAdmin) {
    if (params.newLedgerEntry) {
      batch.set(
        doc(db, "ledger", params.newLedgerEntry.id),
        stripUndefined({ ...params.newLedgerEntry, createdAt: nowIso }),
      );
    }
    if (params.nextStateForConfig) {
      batch.set(doc(db, "app_config", APP_CONFIG_DOC_ID), {
        activeOrgId: params.nextStateForConfig.activeOrgId,
        orgs: params.nextStateForConfig.orgs,
        categories: params.nextStateForConfig.categories,
        companies: params.nextStateForConfig.companies,
        accounts: params.nextStateForConfig.accounts,
        settings: params.nextStateForConfig.settings,
        updatedAt: nowIso,
      });
    }
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `serviceJobs/${params.job.id}`);
  }
}

/**
 * Atomically logs products/parts used on a servicing job and deducts `paidStock`
 * from each used product document in Firestore.
 * Uses `batch.update` with ONLY `{ paidStock, updatedAt }` so `staff` security rules
 * allow decrementing stock without granting any price or metadata edit permission.
 */
export async function saveServiceJobPartsTransaction(params: {
  job: PosServiceJob;
  productDeductions: { productId: string; nextPaidStock: number }[];
  notifications: PosNotification[];
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(
    doc(db, "serviceJobs", params.job.id),
    stripUndefined({ ...params.job, updatedAt: nowIso }),
  );
  for (const deduction of params.productDeductions) {
    batch.update(doc(db, "products", sanitizeProductDocId(deduction.productId)), {
      paidStock: Math.max(0, Math.round(deduction.nextPaidStock)),
      updatedAt: nowIso,
    });
  }
  for (const ntf of params.notifications) {
    batch.set(doc(db, "notifications", ntf.id), stripUndefined({ ...ntf }));
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `serviceJobs/${params.job.id}`);
  }
}

export async function saveNotificationsBatch(notifications: PosNotification[]): Promise<void> {
  if (notifications.length === 0) return;
  const batch = writeBatch(db);
  for (const ntf of notifications) {
    batch.set(doc(db, "notifications", ntf.id), stripUndefined({ ...ntf }));
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, "notifications");
  }
}

/**
 * Spark Free-Tier retention helper (Admin-only):
 * Removes notifications older than 30 days and settled invoices/purchases/ledger older than 180 days.
 */
export async function cleanupExpiredFirestoreRecords(): Promise<number> {
  const notifCutoff = isoDaysAgo(NOTIFICATION_WINDOW_DAYS);
  const recordCutoff = isoDaysAgo(INVOICE_WINDOW_DAYS);

  const [oldNotifs, oldInvoices, oldPurchases, oldLedger] = await Promise.all([
    safeGetCollection<PosNotification>("notifications", [
      where("createdAt", "<", notifCutoff),
      limit(100),
    ]).catch(() => []),
    safeGetCollection<DemoInvoice>("invoices", [
      where("date", "<", recordCutoff),
      limit(100),
    ]).catch(() => []),
    safeGetCollection<DemoInvoice>("purchases", [
      where("date", "<", recordCutoff),
      limit(100),
    ]).catch(() => []),
    safeGetCollection<DemoLedgerEntry>("ledger", [
      where("date", "<", recordCutoff),
      limit(100),
    ]).catch(() => []),
  ]);

  const settledInvoices = oldInvoices.filter((inv) => inv.due <= 0);
  const settledPurchases = oldPurchases.filter((pur) => pur.due <= 0);

  const batch = writeBatch(db);
  let count = 0;

  for (const n of oldNotifs) {
    batch.delete(doc(db, "notifications", n.id));
    count += 1;
  }
  for (const inv of settledInvoices) {
    batch.delete(doc(db, "invoices", inv.id));
    count += 1;
  }
  for (const pur of settledPurchases) {
    batch.delete(doc(db, "purchases", pur.id));
    count += 1;
  }
  for (const ldg of oldLedger) {
    batch.delete(doc(db, "ledger", ldg.id));
    count += 1;
  }

  if (count > 0) {
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, "retention-cleanup");
    }
  }
  return count;
}

export function downloadPosBackupJson(state: DemoState): void {
  if (typeof window === "undefined") return;
  const payload = {
    exportedAt: new Date().toISOString(),
    business: state.orgs[0]?.name || "বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স",
    state,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bismillah-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
