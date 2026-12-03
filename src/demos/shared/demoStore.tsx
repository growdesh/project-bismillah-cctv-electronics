import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  canEditStockForRole,
  normalizePasswordInput,
  normalizePhoneInput,
  provisionStaffFirebaseAccount,
  updateCurrentAdminPassword,
} from "../../lib/auth";
import { BUSINESS } from "../../lib/config";
import {
  cleanupExpiredFirestoreRecords,
  deleteCustomerDoc,
  deleteEmployeeDoc,
  loadInitialPosState,
  sanitizeProductDocId,
  saveAppConfigDoc,
  saveCustomerDoc,
  saveLedgerTransaction,
  saveNotificationsBatch,
  savePurchaseTransaction,
  saveSalaryPaymentTransaction,
  saveSaleTransaction,
  saveServiceJobPartsTransaction,
  saveServiceJobWithNotifications,
  saveSupplierDoc,
  seedInitialInventoryToFirestore,
  updateProductsCategoryBatch,
  upsertProductDoc,
} from "../../lib/firestoreStore";
import { formatDateBn, type DemoMode } from "../../lib/global";
import { navigate } from "../../lib/router";
import type {
  DemoCapabilities,
  DemoCustomer,
  DemoHandover,
  DemoInvoice,
  DemoLedgerEntry,
  DemoOrder,
  DemoOrderStatus,
  DemoOrg,
  DemoProduct,
  DemoRole,
  DemoStaff,
  DemoState,
  DemoStoreValue,
  DemoSupplier,
  DemoTradeInput,
  PosAuthUser,
  PosNotification,
  PosSalaryPayment,
  PosServiceJob,
  ServiceJobStatus,
  ServiceJobUsedPart,
} from "./demoTypes";

const DemoContext = createContext<DemoStoreValue | null>(null);

const ORDER_PIPELINE: readonly DemoOrderStatus[] = [
  "submitted",
  "unassigned",
  "ready",
  "in_transit",
  "delivered",
  "collection_due",
  "completed",
];

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function buildDemoRouteHref(
  basePath: string,
  subRoute: string,
  _mode: DemoMode,
  _role: DemoRole,
  _staffId?: string,
): string {
  const cleanBase = basePath.replace(/\/+$/, "");
  const cleanSub = subRoute.startsWith("/") ? subRoute : `/${subRoute}`;
  return cleanSub === "/" ? cleanBase || "/" : `${cleanBase}${cleanSub}`;
}

function resolveAccountId(state: DemoState, preferredId?: string, method?: string): string {
  if (preferredId && state.accounts.some((a) => a.id === preferredId)) {
    return preferredId;
  }
  const normalized = (method || "").toLowerCase();
  const byType = state.accounts.find((a) => {
    if (normalized.includes("bkash")) return a.type === "bkash";
    if (normalized.includes("nagad")) return a.type === "nagad";
    if (normalized.includes("bank") || normalized.includes("ব্যাংক")) return a.type === "bank";
    return a.type === "cash";
  });
  return byType?.id ?? state.accounts[0]?.id ?? "acc-cash";
}

function buildInvoiceRecord(
  prefix: string,
  count: number,
  input: DemoTradeInput,
): DemoInvoice {
  const nowIso = new Date().toISOString();
  const mappedItems = input.items.map((item) => ({
    ...item,
    total: Math.round(item.qty * item.rate),
  }));
  const partsSubtotal = mappedItems.reduce((sum, item) => sum + item.total, 0);
  const serviceCharge = Math.max(0, Math.round(input.serviceCharge ?? 0));
  const subTotal = partsSubtotal + serviceCharge;
  const discount = Math.max(0, Math.min(subTotal, input.discount ?? 0));
  const total = Math.max(0, subTotal - discount);
  const paid = Math.max(0, Math.min(total, input.paid));
  const due = Math.max(0, total - paid);
  const status: DemoInvoice["status"] =
    due === 0 ? "paid" : paid > 0 ? "partial" : "due";
  const seq = String(count + 110).padStart(4, "0");

  return {
    id: makeId("inv"),
    number: `${prefix}-2611-${seq}`,
    date: nowIso,
    timeLabel: formatDateBn(nowIso, true),
    partyName: input.partyName.trim() || "নগদ কাস্টমার",
    partyMobile: input.partyMobile?.trim() || "—",
    itemsCount: mappedItems.reduce((sum, item) => sum + item.qty, 0),
    total,
    paid,
    due,
    method: input.method || "cash",
    status,
    items: mappedItems,
    serviceJobId: input.serviceJobId,
    serviceJobNo: input.serviceJobNo,
    serviceCharge: serviceCharge > 0 ? serviceCharge : undefined,
    partsSubtotal,
    discount: discount > 0 ? discount : undefined,
  };
}

export interface DemoProviderProps {
  mode: DemoMode;
  role?: DemoRole;
  currentUser?: PosAuthUser;
  staffId?: string;
  basePath: string;
  subPath: string;
  createState: () => DemoState;
  getCapabilities: (org: DemoOrg) => DemoCapabilities;
  onOpenRoleModal?: () => void;
  onLogout?: () => void;
  children: ReactNode;
}

const DEFAULT_ADMIN_USER: PosAuthUser = {
  id: "usr-admin",
  name: BUSINESS.ownerBn,
  phone: BUSINESS.phoneDisplay,
  role: "admin",
};

export function DemoProvider({
  mode,
  role = "admin",
  currentUser = DEFAULT_ADMIN_USER,
  staffId,
  basePath,
  subPath,
  createState,
  getCapabilities,
  onOpenRoleModal,
  onLogout,
  children,
}: DemoProviderProps) {
  const [state, setState] = useState<DemoState>(() => createState());
  const stateRef = useRef<DemoState>(state);
  stateRef.current = state;

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const toast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3400);
  }, []);

  const refreshData = useCallback(async () => {
    const seed = createState();
    try {
      const loaded = await loadInitialPosState(currentUser, seed);
      setState(loaded);
    } catch {
      toast("অনলাইন ডাটাবেস লোড করতে সমস্যা হয়েছে। ইন্টারনেট সংযোগ পরীক্ষা করুন।");
    }
  }, [createState, currentUser, toast]);

  useEffect(() => {
    let cancelled = false;
    const seed = createState();
    setState(seed);

    loadInitialPosState(currentUser, seed)
      .then((loaded) => {
        if (!cancelled) {
          setState(loaded);
        }
      })
      .catch(() => {
        if (!cancelled) {
          toast("Firestore সংযোগে সমস্যা হয়েছে। অনলাইন সংযোগ পরীক্ষা করুন।");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [createState, currentUser, toast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const activeOrg = useMemo(
    () => state.orgs.find((org) => org.id === state.activeOrgId) ?? state.orgs[0],
    [state.orgs, state.activeOrgId],
  );

  const activeRole: DemoRole = role;
  const activeStaff = null as DemoStaff | null;
  const capabilities = useMemo(() => getCapabilities(activeOrg), [getCapabilities, activeOrg]);

  const visibleServiceJobs = useMemo(() => {
    if (currentUser.role === "admin") {
      return state.serviceJobs;
    }
    const myStaffId = currentUser.staffId || currentUser.id;
    const myPhone = normalizePhoneInput(currentUser.phone);
    return state.serviceJobs.filter((job) => {
      if (job.staffIds.includes(myStaffId) || job.staffIds.includes(currentUser.id)) return true;
      const assignedEmps = state.employees.filter((e) => job.staffIds.includes(e.id));
      return assignedEmps.some((e) => normalizePhoneInput(e.phone) === myPhone);
    });
  }, [state.serviceJobs, state.employees, currentUser]);

  const visibleNotifications = useMemo(() => {
    if (currentUser.role === "admin") {
      return state.notifications;
    }
    const myStaffId = currentUser.staffId || currentUser.id;
    const myPhone = normalizePhoneInput(currentUser.phone);
    return state.notifications.filter((ntf) => {
      if (ntf.assignedStaffIds.includes(myStaffId) || ntf.assignedStaffIds.includes(currentUser.id)) {
        return true;
      }
      const assignedEmps = state.employees.filter((e) => ntf.assignedStaffIds.includes(e.id));
      return assignedEmps.some((e) => normalizePhoneInput(e.phone) === myPhone);
    });
  }, [state.notifications, state.employees, currentUser]);

  const unreadNotificationsCount = useMemo(
    () => visibleNotifications.filter((ntf) => !ntf.readByUserIds.includes(currentUser.id)).length,
    [visibleNotifications, currentUser.id],
  );

  const go = useCallback(
    (subRoute: string) => {
      const target = buildDemoRouteHref(basePath, subRoute, mode, activeRole, staffId);
      navigate(target);
    },
    [basePath, mode, activeRole, staffId],
  );

  const openRoleModal = useCallback(() => {
    onOpenRoleModal?.();
  }, [onOpenRoleModal]);

  const setOrgId = useCallback(
    (orgId: string) => {
      const prev = stateRef.current;
      if (!prev.orgs.some((o) => o.id === orgId)) return;
      const next: DemoState = { ...prev, activeOrgId: orgId };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      toast("প্রতিষ্ঠান পরিবর্তন হয়েছে");
    },
    [currentUser.role, toast],
  );

  const addSale = useCallback(
    (input: DemoTradeInput): DemoInvoice => {
      const prev = stateRef.current;
      const invoice = buildInvoiceRecord(
        prev.settings.invoicePrefix || "BCE",
        prev.invoices.length,
        input,
      );

      const qtyByProduct = new Map<string, number>();
      for (const item of input.items) {
        qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.qty);
      }

      const updatedProducts: DemoProduct[] = [];
      const products = prev.products.map((p) => {
        const soldQty = qtyByProduct.get(p.id) ?? 0;
        if (!soldQty) return p;
        const nextProd: DemoProduct = prev.settings.allowNegativeStock
          ? { ...p, paidStock: p.paidStock - soldQty }
          : (() => {
              const nextPaid = Math.max(0, p.paidStock - soldQty);
              const leftover = Math.max(0, soldQty - p.paidStock);
              const nextFree = Math.max(0, p.freeStock - leftover);
              return { ...p, paidStock: nextPaid, freeStock: nextFree };
            })();
        updatedProducts.push(nextProd);
        return nextProd;
      });

      let updatedCustomer: DemoCustomer | undefined;
      const customers = prev.customers.map((c) => {
        if (c.name !== invoice.partyName) return c;
        updatedCustomer = { ...c, due: c.due + invoice.due };
        return updatedCustomer;
      });

      const accountId = resolveAccountId(prev, input.accountId, invoice.method);
      const accounts = prev.accounts.map((acc) =>
        acc.id === accountId ? { ...acc, balance: acc.balance + invoice.paid } : acc,
      );

      const newLedgerEntry: DemoLedgerEntry | undefined =
        invoice.paid > 0
          ? {
              id: makeId("ldg"),
              party: invoice.partyName,
              date: invoice.date,
              amount: invoice.paid,
              direction: "in",
              kind: "sale",
              note: invoice.serviceJobNo
                ? `${invoice.number} (${invoice.serviceJobNo})`
                : invoice.number,
            }
          : undefined;

      const ledger = newLedgerEntry ? [newLedgerEntry, ...prev.ledger] : prev.ledger;

      let updatedServiceJob: PosServiceJob | undefined;
      const serviceJobs = input.serviceJobId
        ? prev.serviceJobs.map((job) => {
            if (job.id !== input.serviceJobId) return job;
            const nextCharge =
              input.serviceCharge !== undefined && input.serviceCharge > 0
                ? Math.round(input.serviceCharge)
                : job.serviceCharge;
            const nextPaid =
              input.serviceCharge !== undefined && input.serviceCharge > 0
                ? Math.min(nextCharge, invoice.paid)
                : job.paidCharge;
            const nextDue = Math.max(0, nextCharge - nextPaid);
            const nextPayStatus: "paid" | "partial" | "due" =
              nextCharge > 0 && nextDue === 0
                ? "paid"
                : nextPaid > 0
                  ? "partial"
                  : "due";
            updatedServiceJob = {
              ...job,
              serviceCharge: nextCharge,
              paidCharge: nextPaid,
              dueCharge: nextDue,
              paymentStatus: nextPayStatus,
              linkedInvoiceIds: job.linkedInvoiceIds.includes(invoice.id)
                ? job.linkedInvoiceIds
                : [invoice.id, ...job.linkedInvoiceIds],
            };
            return updatedServiceJob;
          })
        : prev.serviceJobs;

      const next: DemoState = {
        ...prev,
        products,
        customers,
        accounts,
        ledger,
        serviceJobs,
        invoices: [invoice, ...prev.invoices],
      };

      setState(next);
      void saveSaleTransaction({
        user: currentUser,
        invoice,
        updatedProducts,
        updatedCustomer,
        updatedServiceJob,
        newLedgerEntry,
        nextStateForConfig: next,
      }).catch(() => {
        toast("বিক্রয় Firestore-এ সংরক্ষণ করতে সমস্যা হয়েছে");
      });

      toast(`বিক্রয় সম্পন্ন হয়েছে (${invoice.number})`);
      return invoice;
    },
    [currentUser, toast],
  );

  const addPurchase = useCallback(
    (input: DemoTradeInput): DemoInvoice => {
      const prev = stateRef.current;
      const purchase = buildInvoiceRecord("PUR", prev.purchases.length, input);

      const qtyByProduct = new Map<string, number>();
      for (const item of input.items) {
        qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.qty);
      }

      const updatedProducts: DemoProduct[] = [];
      const products = prev.products.map((p) => {
        const boughtQty = qtyByProduct.get(p.id) ?? 0;
        if (!boughtQty) return p;
        const nextProd = { ...p, paidStock: p.paidStock + boughtQty };
        updatedProducts.push(nextProd);
        return nextProd;
      });

      let updatedSupplier: DemoSupplier | undefined;
      const suppliers = prev.suppliers.map((s) => {
        if (s.name !== purchase.partyName) return s;
        updatedSupplier = {
          ...s,
          due: s.due + purchase.due,
          lastTxn: formatDateBn(purchase.date),
        };
        return updatedSupplier;
      });

      const accountId = resolveAccountId(prev, input.accountId, purchase.method);
      const accounts = prev.accounts.map((acc) =>
        acc.id === accountId
          ? { ...acc, balance: Math.max(0, acc.balance - purchase.paid) }
          : acc,
      );

      const newLedgerEntry: DemoLedgerEntry | undefined =
        purchase.paid > 0
          ? {
              id: makeId("ldg"),
              party: purchase.partyName,
              date: purchase.date,
              amount: purchase.paid,
              direction: "out",
              kind: "payment",
              note: purchase.number,
            }
          : undefined;

      const ledger = newLedgerEntry ? [newLedgerEntry, ...prev.ledger] : prev.ledger;

      const next: DemoState = {
        ...prev,
        products,
        suppliers,
        accounts,
        ledger,
        purchases: [purchase, ...prev.purchases],
      };

      setState(next);
      void savePurchaseTransaction({
        purchase,
        updatedProducts,
        updatedSupplier,
        newLedgerEntry,
        nextStateForConfig: next,
      }).catch(() => {
        toast("ক্রয় Firestore-এ সংরক্ষণ করতে সমস্যা হয়েছে");
      });

      toast(`ক্রয় সম্পন্ন হয়েছে (${purchase.number})`);
      return purchase;
    },
    [toast],
  );

  const addCustomer = useCallback<DemoStoreValue["addCustomer"]>(
    (input) => {
      const customer: DemoCustomer = {
        id: makeId("cust"),
        name: input.name.trim(),
        mobile: input.mobile.trim(),
        area: input.area?.trim() || "ঢাকা",
        due: Math.max(0, input.due ?? 0),
      };
      setState((prev) => ({
        ...prev,
        customers: [customer, ...prev.customers],
      }));
      void saveCustomerDoc(customer).catch(() => {
        toast("কাস্টমার সংরক্ষণ করতে সমস্যা হয়েছে");
      });
      toast(`নতুন কাস্টমার যোগ হয়েছে: ${customer.name}`);
      return customer;
    },
    [toast],
  );

  const deleteCustomer = useCallback(
    (id: string) => {
      setState((prev) => ({
        ...prev,
        customers: prev.customers.filter((c) => c.id !== id),
      }));
      void deleteCustomerDoc(id).catch(() => {
        toast("কাস্টমার মুছতে সমস্যা হয়েছে");
      });
      toast("কাস্টমার তালিকা থেকে সরানো হয়েছে");
    },
    [toast],
  );

  const addProduct = useCallback<DemoStoreValue["addProduct"]>(
    (input) => {
      const prev = stateRef.current;
      const num = String(prev.products.length + 101);
      const cleanSku = input.sku?.trim() || `BCE-${num}`;
      const docId = sanitizeProductDocId(cleanSku);
      const product: DemoProduct = {
        id: docId,
        name: input.name.trim(),
        sku: cleanSku,
        barcode: input.barcode?.trim() || cleanSku,
        category: input.category.trim() || "বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স",
        company: input.company?.trim() || "আকিজ গ্রুপ",
        unit: input.unit.trim() || "পিস",
        purchaseRate: Math.max(0, Number(input.purchaseRate) || 0),
        saleRate: Math.max(0, Number(input.saleRate) || 0),
        paidStock: Math.max(0, Math.round(Number(input.paidStock) || 0)),
        freeStock: Math.max(0, Math.round(Number(input.freeStock) || 0)),
        minStock: Math.max(0, Math.round(Number(input.minStock) || 5)),
      };

      const nextCategories = prev.categories.includes(product.category)
        ? prev.categories
        : [...prev.categories, product.category];

      const next: DemoState = {
        ...prev,
        categories: nextCategories,
        products: [product, ...prev.products.filter((p) => p.id !== product.id)],
      };

      setState(next);
      void upsertProductDoc(product)
        .then(() => {
          if (currentUser.role === "admin" && nextCategories.length !== prev.categories.length) {
            return saveAppConfigDoc(next);
          }
        })
        .catch(() => {
          toast("পণ্য Firestore-এ সংরক্ষণ করতে সমস্যা হয়েছে");
        });

      toast(`নতুন পণ্য যোগ হয়েছে: ${product.name}`);
      return product;
    },
    [currentUser.role, toast],
  );

  const updateProduct = useCallback<DemoStoreValue["updateProduct"]>(
    async (productId, patch) => {
      if (!canEditStockForRole(currentUser.role)) {
        toast("শুধুমাত্র অ্যাডমিন পণ্য এডিট করতে পারবেন");
        return false;
      }

      const prev = stateRef.current;
      const existing = prev.products.find((p) => p.id === productId);
      if (!existing) {
        toast("পণ্যটি খুঁজে পাওয়া যায়নি");
        return false;
      }

      const cleanName = patch.name.trim();
      const cleanSku = patch.sku.trim() || existing.sku;
      const cleanCompany = patch.company.trim() || existing.company || "আকিজ গ্রুপ";
      const cleanCategory =
        patch.category.trim() || existing.category || "বিসমিল্লাহ সিসিটিভি এন্ড ইলেকট্রনিক্স";
      const nextDocId = sanitizeProductDocId(cleanSku, existing.id);

      if (!cleanName) {
        toast("পণ্যের নাম লিখুন");
        return false;
      }

      const updated: DemoProduct = {
        ...existing,
        id: nextDocId,
        name: cleanName,
        sku: cleanSku,
        barcode: existing.barcode === existing.sku ? cleanSku : existing.barcode || cleanSku,
        company: cleanCompany,
        category: cleanCategory,
        unit: patch.unit?.trim() || existing.unit || "পিস",
        purchaseRate: Math.max(0, Number(patch.purchaseRate) || 0),
        saleRate: Math.max(0, Number(patch.saleRate) || 0),
        paidStock: Math.max(0, Math.round(Number(patch.paidStock) || 0)),
        freeStock:
          patch.freeStock !== undefined
            ? Math.max(0, Math.round(Number(patch.freeStock) || 0))
            : existing.freeStock,
      };

      try {
        await upsertProductDoc(updated, existing.id !== nextDocId ? existing.id : undefined);

        const nextCategories = prev.categories.includes(updated.category)
          ? prev.categories
          : [...prev.categories, updated.category];
        const nextProducts = prev.products.map((p) => (p.id === productId ? updated : p));
        const nextState: DemoState = {
          ...prev,
          categories: nextCategories,
          products: nextProducts,
        };
        setState(nextState);

        if (currentUser.role === "admin" && nextCategories.length !== prev.categories.length) {
          void saveAppConfigDoc(nextState).catch(() => {});
        }

        toast("পণ্যের তথ্য আপডেট হয়েছে");
        return true;
      } catch {
        toast("পণ্যের তথ্য আপডেট করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।");
        return false;
      }
    },
    [currentUser.role, toast],
  );

  const addCategory = useCallback<DemoStoreValue["addCategory"]>(
    (name) => {
      const clean = name.trim();
      if (!clean) return null;
      const prev = stateRef.current;
      if (prev.categories.some((c) => c.toLowerCase() === clean.toLowerCase())) {
        toast(`ক্যাটাগরিটি আগে থেকেই আছে: ${clean}`);
        return clean;
      }
      const next: DemoState = { ...prev, categories: [...prev.categories, clean] };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      toast(`নতুন ক্যাটাগরি যোগ হয়েছে: ${clean}`);
      return clean;
    },
    [currentUser.role, toast],
  );

  const renameCategory = useCallback<DemoStoreValue["renameCategory"]>(
    (oldName, newName) => {
      const cleanOld = oldName.trim();
      const cleanNew = newName.trim();
      if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;
      const prev = stateRef.current;
      const nextCategories = Array.from(
        new Set(prev.categories.map((c) => (c === cleanOld ? cleanNew : c))),
      );
      const changedProducts: DemoProduct[] = [];
      const nextProducts = prev.products.map((p) => {
        if (p.category !== cleanOld) return p;
        const updated = { ...p, category: cleanNew };
        changedProducts.push(updated);
        return updated;
      });
      const next: DemoState = {
        ...prev,
        categories: nextCategories,
        products: nextProducts,
      };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      if (canEditStockForRole(currentUser.role) && changedProducts.length > 0) {
        void updateProductsCategoryBatch(changedProducts).catch(() => {});
      }
      toast(`ক্যাটাগরি আপডেট হয়েছে: ${cleanNew}`);
    },
    [currentUser.role, toast],
  );

  const deleteCategory = useCallback<DemoStoreValue["deleteCategory"]>(
    (name) => {
      const clean = name.trim();
      if (!clean) return;
      const prev = stateRef.current;
      const fallbackCat = "সাধারণ";
      const changedProducts: DemoProduct[] = [];
      const nextProducts = prev.products.map((p) => {
        if (p.category !== clean) return p;
        const updated = { ...p, category: fallbackCat };
        changedProducts.push(updated);
        return updated;
      });
      const next: DemoState = {
        ...prev,
        categories: prev.categories.filter((c) => c !== clean),
        products: nextProducts,
      };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      if (canEditStockForRole(currentUser.role) && changedProducts.length > 0) {
        void updateProductsCategoryBatch(changedProducts).catch(() => {});
      }
      toast(`ক্যাটাগরি মুছে ফেলা হয়েছে: ${clean}`);
    },
    [currentUser.role, toast],
  );

  const updateProductCategory = useCallback<DemoStoreValue["updateProductCategory"]>(
    (productId, category) => {
      if (!canEditStockForRole(currentUser.role)) {
        toast("শুধুমাত্র অ্যাডমিন ক্যাটাগরি পরিবর্তন করতে পারবেন");
        return;
      }
      const clean = category.trim() || "সাধারণ";
      const prev = stateRef.current;
      let targetProduct: DemoProduct | undefined;
      const nextProducts = prev.products.map((p) => {
        if (p.id !== productId) return p;
        targetProduct = { ...p, category: clean };
        return targetProduct;
      });
      const nextCategories = prev.categories.includes(clean)
        ? prev.categories
        : [...prev.categories, clean];
      const next: DemoState = {
        ...prev,
        categories: nextCategories,
        products: nextProducts,
      };
      setState(next);
      if (targetProduct) {
        void upsertProductDoc(targetProduct).catch(() => {});
      }
      if (currentUser.role === "admin" && nextCategories.length !== prev.categories.length) {
        void saveAppConfigDoc(next).catch(() => {});
      }
      toast(`পণ্যের ক্যাটাগরি পরিবর্তন হয়েছে: ${clean}`);
    },
    [currentUser.role, toast],
  );

  const addEmployee = useCallback<DemoStoreValue["addEmployee"]>(
    async (input) => {
      if (currentUser.role !== "admin") {
        toast("শুধুমাত্র অ্যাডমিন নতুন স্টাফ যোগ করতে পারবেন");
        return null;
      }
      const cleanName = input.name.trim();
      const cleanPhone = normalizePhoneInput(input.phone);
      const cleanPw = normalizePasswordInput(input.password || "");
      const roleType: "staff" = "staff";

      if (!cleanName) {
        toast("কর্মীর নাম লিখুন");
        return null;
      }
      if (!cleanPhone || cleanPhone.length < 10) {
        toast("সঠিক মোবাইল নম্বর লিখুন");
        return null;
      }
      if (cleanPw.length < 6) {
        toast("পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে");
        return null;
      }

      const provisioned = await provisionStaffFirebaseAccount({
        name: cleanName,
        phone: cleanPhone,
        password: cleanPw,
        address: input.address.trim() || "—",
        monthlySalary: Math.max(0, Math.round(input.monthlySalary)),
        roleType,
      });

      if (!provisioned.ok) {
        toast(provisioned.error);
        return null;
      }

      const employee = provisioned.employee;
      setState((prev) => ({
        ...prev,
        employees: [employee, ...prev.employees.filter((e) => e.id !== employee.id)],
      }));

      toast(`নতুন স্টাফ ও লগইন অ্যাকাউন্ট তৈরি হয়েছে: ${employee.name}`);
      return employee;
    },
    [currentUser.role, toast],
  );

  const updateEmployeePassword = useCallback<DemoStoreValue["updateEmployeePassword"]>(
    async (_employeeId, _newPassword) => {
      toast(
        "নিরাপত্তার জন্য অন্য কর্মীর পাসওয়ার্ড পরিবর্তন করতে Firebase Console → Authentication → Users ব্যবহার করুন।",
      );
      return false;
    },
    [toast],
  );

  const updateAdminPassword = useCallback<DemoStoreValue["updateAdminPassword"]>(
    async (newPassword) => {
      if (currentUser.role !== "admin") {
        toast("শুধুমাত্র অ্যাডমিন পাসওয়ার্ড পরিবর্তন করতে পারবেন");
        return false;
      }
      const res = await updateCurrentAdminPassword(newPassword);
      if (!res.ok) {
        toast(res.error);
        return false;
      }
      toast("অ্যাডমিনের পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে");
      return true;
    },
    [currentUser.role, toast],
  );

  const deleteEmployee = useCallback<DemoStoreValue["deleteEmployee"]>(
    async (id) => {
      if (currentUser.role !== "admin") {
        toast("শুধুমাত্র অ্যাডমিন স্টাফ মুছতে পারবেন");
        return false;
      }
      const target = stateRef.current.employees.find((e) => e.id === id);
      try {
        await deleteEmployeeDoc(id, {
          authUid: target?.authUid || id,
          phone: target?.phone,
        });
        setState((prev) => ({
          ...prev,
          employees: prev.employees.filter((e) => e.id !== id),
        }));
        toast("স্টাফ তালিকা থেকে সরানো ও লগইন অ্যাকাউন্ট বাতিল করা হয়েছে");
        return true;
      } catch {
        toast("স্টাফ মুছতে সমস্যা হয়েছে। আবার চেষ্টা করুন।");
        return false;
      }
    },
    [currentUser.role, toast],
  );

  const paySalary = useCallback<DemoStoreValue["paySalary"]>(
    (input) => {
      const prev = stateRef.current;
      const target = prev.employees.find((e) => e.id === input.employeeId);
      if (!target) return null;
      const amount = Math.max(0, Math.round(input.amount));
      if (amount <= 0) return null;

      const resolvedAccId = resolveAccountId(prev, input.accountId, input.method);
      const payment: PosSalaryPayment = {
        id: makeId("sal"),
        employeeId: target.id,
        employeeName: target.name,
        month: input.month.trim() || "চলতি মাস",
        amount,
        paidAt: new Date().toISOString(),
        accountId: resolvedAccId,
        method: input.method || "cash",
        note: input.note?.trim() || undefined,
      };

      const accounts = prev.accounts.map((acc) =>
        acc.id === resolvedAccId
          ? { ...acc, balance: Math.max(0, acc.balance - payment.amount) }
          : acc,
      );
      const ledgerEntry: DemoLedgerEntry = {
        id: makeId("ldg"),
        party: `${target.name} (বেতন)`,
        date: payment.paidAt,
        amount: payment.amount,
        direction: "out",
        kind: "expense",
        note: payment.note ? `${payment.month} · ${payment.note}` : `বেতন — ${payment.month}`,
      };
      const next: DemoState = {
        ...prev,
        accounts,
        ledger: [ledgerEntry, ...prev.ledger],
        salaryPayments: [payment, ...prev.salaryPayments],
      };

      setState(next);
      void saveSalaryPaymentTransaction({
        payment,
        ledgerEntry,
        nextStateForConfig: next,
      }).catch(() => {
        toast("বেতন এন্ট্রি Firestore-এ সংরক্ষণ করতে সমস্যা হয়েছে");
      });

      toast(`${target.name}-এর বেতন এন্ট্রি সংরক্ষণ হয়েছে`);
      return payment;
    },
    [toast],
  );

  const addServiceJob = useCallback<DemoStoreValue["addServiceJob"]>(
    (input) => {
      const prev = stateRef.current;
      const seq = String(prev.serviceJobs.length + 101).padStart(3, "0");
      const rawStaffIds = [...input.staffIds];
      const selfKey = currentUser.staffId || currentUser.id;
      if (currentUser.role !== "admin" && selfKey && !rawStaffIds.includes(selfKey)) {
        rawStaffIds.push(selfKey);
      }
      const uniqueIds = Array.from(new Set(rawStaffIds));
      const staffNames = uniqueIds
        .map((id) => prev.employees.find((e) => e.id === id)?.name)
        .filter((n): n is string => Boolean(n));

      const charge = Math.max(0, Math.round(input.serviceCharge ?? 0));
      const paid = Math.max(0, Math.min(charge, Math.round(input.paidCharge ?? 0)));
      const due = Math.max(0, charge - paid);
      const paymentStatus: "paid" | "partial" | "due" =
        input.paymentStatus || (charge > 0 && due === 0 ? "paid" : paid > 0 ? "partial" : "due");

      const deviceName = input.deviceName.trim();
      const problemDescription = input.problemDescription.trim();
      const title = input.title?.trim() || `${deviceName} — ${problemDescription.slice(0, 42)}`;
      const nowIso = new Date().toISOString();

      const job: PosServiceJob = {
        id: makeId("srv"),
        jobNo: `SRV-${seq}`,
        title,
        deviceName,
        problemDescription,
        description: input.description?.trim() || "",
        customerName: input.customerName.trim() || "সাধারণ কাস্টমার",
        customerMobile: input.customerMobile.trim() || "—",
        location: input.location.trim() || "ঢাকা",
        entryDate: input.entryDate.trim(),
        entryTime: input.entryTime.trim(),
        expectedDeliveryDate: input.expectedDeliveryDate?.trim() || undefined,
        staffIds: uniqueIds,
        staffNames,
        status: input.status || "pending",
        paymentStatus,
        serviceCharge: charge,
        partsUsed: [],
        partsTotal: 0,
        fieldNotes: "",
        paidCharge: paid,
        dueCharge: due,
        paymentMethod: input.paymentMethod,
        accountId: input.accountId,
        createdAt: nowIso,
        linkedInvoiceIds: [],
      };

      const entryNotif: PosNotification = {
        id: makeId("ntf"),
        type: "new_entry",
        title: `নতুন সার্ভিসিং এন্ট্রি (${job.jobNo})`,
        message: `${job.customerName} (${job.location}) — ${job.deviceName}: ${job.problemDescription}। তারিখ: ${job.entryDate} (${job.entryTime})। নিয়োজিত: ${staffNames.join(", ") || "নির্ধারিত নয়"}`,
        serviceJobId: job.id,
        jobNo: job.jobNo,
        assignedStaffIds: uniqueIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      const notificationsToSave: PosNotification[] = [entryNotif];
      if (uniqueIds.length > 0) {
        notificationsToSave.unshift({
          id: makeId("ntf"),
          type: "assignment",
          title: `নতুন সার্ভিসিং অ্যাসাইনমেন্ট (${job.jobNo})`,
          message: `${job.deviceName} (${job.customerName}, ${job.location}) কাজের জন্য ${staffNames.join(", ")}-কে অ্যাসাইন করা হয়েছে।`,
          serviceJobId: job.id,
          jobNo: job.jobNo,
          assignedStaffIds: uniqueIds,
          createdAt: nowIso,
          readByUserIds: [],
        });
      }

      setState((curr) => ({
        ...curr,
        serviceJobs: [job, ...curr.serviceJobs],
        notifications: [...notificationsToSave, ...curr.notifications],
      }));

      void saveServiceJobWithNotifications({
        job,
        notifications: notificationsToSave,
        isAdmin: currentUser.role === "admin",
      }).catch(() => {
        toast("সার্ভিসিং কাজ Firestore-এ সংরক্ষণ করতে সমস্যা হয়েছে");
      });

      toast(`নতুন সার্ভিসিং কাজ যোগ হয়েছে (${job.jobNo})`);
      return job;
    },
    [currentUser.id, currentUser.role, currentUser.staffId, toast],
  );

  const updateServiceJobStaff = useCallback<DemoStoreValue["updateServiceJobStaff"]>(
    (jobId, staffIds) => {
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === jobId);
      if (!target) return;

      const uniqueIds = Array.from(new Set(staffIds));
      const nowIso = new Date().toISOString();
      const staffNames = uniqueIds
        .map((id) => prev.employees.find((e) => e.id === id)?.name)
        .filter((n): n is string => Boolean(n));

      const updatedJob: PosServiceJob = { ...target, staffIds: uniqueIds, staffNames };
      const assignNotif: PosNotification = {
        id: makeId("ntf"),
        type: "assignment",
        title: `সার্ভিসিং কর্মী অ্যাসাইনমেন্ট (${target.jobNo})`,
        message: `${target.jobNo} (${target.customerName}) কাজে নিয়োজিত কর্মী: ${staffNames.join(", ") || "কেউ নয়"}।`,
        serviceJobId: target.id,
        jobNo: target.jobNo,
        assignedStaffIds: uniqueIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      setState((curr) => ({
        ...curr,
        serviceJobs: curr.serviceJobs.map((j) => (j.id === jobId ? updatedJob : j)),
        notifications: [assignNotif, ...curr.notifications],
      }));

      void saveServiceJobWithNotifications({
        job: updatedJob,
        notifications: [assignNotif],
        isAdmin: currentUser.role === "admin",
      }).catch(() => {});

      toast("সার্ভিসিং কাজের কর্মী তালিকা আপডেট হয়েছে");
    },
    [currentUser.role, toast],
  );

  const updateServiceJobStatus = useCallback<DemoStoreValue["updateServiceJobStatus"]>(
    (jobId, status) => {
      const statusLabels: Record<ServiceJobStatus, string> = {
        pending: "পেন্ডিং",
        ongoing: "চলমান",
        completed: "সম্পন্ন",
        delivered: "ডেলিভার্ড",
      };
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === jobId);
      if (!target) return;

      const nowIso = new Date().toISOString();
      const updatedJob: PosServiceJob = {
        ...target,
        status,
        completedAt:
          status === "completed" || status === "delivered"
            ? target.completedAt || nowIso
            : target.completedAt,
      };

      const ntf: PosNotification = {
        id: makeId("ntf"),
        type: status === "completed" || status === "delivered" ? "completed" : "status_update",
        title: `সার্ভিসিং স্ট্যাটাস আপডেট (${target.jobNo})`,
        message: `${target.jobNo} (${target.customerName} — ${target.deviceName}) কাজের বর্তমান অবস্থা: ${statusLabels[status]}।`,
        serviceJobId: target.id,
        jobNo: target.jobNo,
        assignedStaffIds: target.staffIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      setState((curr) => ({
        ...curr,
        serviceJobs: curr.serviceJobs.map((j) => (j.id === jobId ? updatedJob : j)),
        notifications: [ntf, ...curr.notifications],
      }));

      void saveServiceJobWithNotifications({
        job: updatedJob,
        notifications: [ntf],
        isAdmin: currentUser.role === "admin",
      }).catch(() => {});

      toast(`সার্ভিসিং স্ট্যাটাস আপডেট হয়েছে: ${statusLabels[status]}`);
    },
    [currentUser.role, toast],
  );

  const logServiceJobParts = useCallback<DemoStoreValue["logServiceJobParts"]>(
    async (input) => {
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === input.jobId);
      if (!target) {
        toast("সার্ভিসিং কাজটি পাওয়া যায়নি");
        return false;
      }

      const selfKey = currentUser.staffId || currentUser.id;
      const isAssigned =
        currentUser.role === "admin" ||
        target.staffIds.includes(selfKey) ||
        target.staffIds.includes(currentUser.id);
      if (!isAssigned) {
        toast("এই সার্ভিসিং কাজে আপনার অনুমতি নেই");
        return false;
      }

      const mergedQtyByProduct = new Map<string, number>();
      for (const row of input.items) {
        const qty = Math.max(0, Math.round(row.qty));
        if (!row.productId || qty <= 0) continue;
        mergedQtyByProduct.set(row.productId, (mergedQtyByProduct.get(row.productId) ?? 0) + qty);
      }
      if (mergedQtyByProduct.size === 0) {
        toast("অন্তত ১টি পণ্য ও সঠিক পরিমাণ নির্বাচন করুন");
        return false;
      }

      const nowIso = new Date().toISOString();
      const addedParts: ServiceJobUsedPart[] = [];
      const productDeductions: { productId: string; nextPaidStock: number }[] = [];

      for (const [productId, qty] of mergedQtyByProduct.entries()) {
        const product = prev.products.find((p) => p.id === productId || p.sku === productId);
        if (!product) {
          toast("নির্বাচিত পণ্যটি পাওয়া যায়নি");
          return false;
        }
        if (product.paidStock < qty) {
          toast(`${product.name}-এর পর্যাপ্ত স্টক নেই (বর্তমানে ${product.paidStock} ${product.unit})`);
          return false;
        }
        const unitRate = Math.max(0, Math.round(product.saleRate));
        addedParts.push({
          id: makeId("prt"),
          productId: product.id,
          sku: product.sku,
          name: product.name,
          qty,
          unitRate,
          subtotal: qty * unitRate,
          addedAt: nowIso,
          addedByName: currentUser.name,
        });
        productDeductions.push({
          productId: product.id,
          nextPaidStock: Math.max(0, product.paidStock - qty),
        });
      }

      const nextPartsUsed = [...(target.partsUsed ?? []), ...addedParts];
      const nextPartsTotal = nextPartsUsed.reduce((sum, p) => sum + p.subtotal, 0);
      const grandTotal = (target.serviceCharge || 0) + nextPartsTotal;
      const paid = target.paidCharge || 0;
      const nextDue = Math.max(0, grandTotal - paid);
      const nextPayStatus: "paid" | "partial" | "due" =
        grandTotal > 0 && nextDue === 0 ? "paid" : paid > 0 ? "partial" : "due";

      const updatedJob: PosServiceJob = {
        ...target,
        partsUsed: nextPartsUsed,
        partsTotal: nextPartsTotal,
        dueCharge: nextDue,
        paymentStatus: nextPayStatus,
      };

      const summaryText = addedParts.map((p) => `${p.name} × ${p.qty}`).join(", ");
      const ntf: PosNotification = {
        id: makeId("ntf"),
        type: "status_update",
        title: `সার্ভিসিংয়ে ব্যবহৃত পণ্য যোগ (${target.jobNo})`,
        message: `${currentUser.name} — ${target.jobNo} (${target.customerName}) কাজে ব্যবহৃত পণ্য: ${summaryText} (মোট পণ্যমূল্য ৳${nextPartsTotal})।`,
        serviceJobId: target.id,
        jobNo: target.jobNo,
        assignedStaffIds: target.staffIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      try {
        await saveServiceJobPartsTransaction({
          job: updatedJob,
          productDeductions,
          notifications: [ntf],
        });
      } catch {
        toast("ব্যবহৃত পণ্য সংরক্ষণ করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।");
        return false;
      }

      const deductionMap = new Map(productDeductions.map((d) => [d.productId, d.nextPaidStock]));
      setState((curr) => ({
        ...curr,
        products: curr.products.map((p) =>
          deductionMap.has(p.id) ? { ...p, paidStock: deductionMap.get(p.id)! } : p,
        ),
        serviceJobs: curr.serviceJobs.map((j) => (j.id === target.id ? updatedJob : j)),
        notifications: [ntf, ...curr.notifications],
      }));

      toast("ব্যবহৃত পণ্য সংরক্ষণ হয়েছে");
      return true;
    },
    [currentUser.id, currentUser.name, currentUser.role, currentUser.staffId, toast],
  );

  const updateServiceJobFieldNotes = useCallback<DemoStoreValue["updateServiceJobFieldNotes"]>(
    async (jobId, fieldNotes, status) => {
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === jobId);
      if (!target) {
        toast("সার্ভিসিং কাজটি পাওয়া যায়নি");
        return false;
      }
      const selfKey = currentUser.staffId || currentUser.id;
      const isAssigned =
        currentUser.role === "admin" ||
        target.staffIds.includes(selfKey) ||
        target.staffIds.includes(currentUser.id);
      if (!isAssigned) {
        toast("এই সার্ভিসিং কাজে আপনার অনুমতি নেই");
        return false;
      }

      const nowIso = new Date().toISOString();
      const nextStatus = status ?? target.status;
      const cleanNote = fieldNotes.trim().slice(0, 950);
      const updatedJob: PosServiceJob = {
        ...target,
        status: nextStatus,
        fieldNotes: cleanNote,
        completedAt:
          nextStatus === "completed" || nextStatus === "delivered"
            ? target.completedAt || nowIso
            : target.completedAt,
      };

      const ntf: PosNotification = {
        id: makeId("ntf"),
        type: nextStatus === "completed" || nextStatus === "delivered" ? "completed" : "status_update",
        title: `ফিল্ড কাজের আপডেট (${target.jobNo})`,
        message: `${currentUser.name} — ${target.jobNo} (${target.customerName})${cleanNote ? `: ${cleanNote}` : ""}`,
        serviceJobId: target.id,
        jobNo: target.jobNo,
        assignedStaffIds: target.staffIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      try {
        await saveServiceJobWithNotifications({
          job: updatedJob,
          notifications: [ntf],
          isAdmin: currentUser.role === "admin",
        });
      } catch {
        toast("কাজের তথ্য আপডেট করতে সমস্যা হয়েছে");
        return false;
      }

      setState((curr) => ({
        ...curr,
        serviceJobs: curr.serviceJobs.map((j) => (j.id === target.id ? updatedJob : j)),
        notifications: [ntf, ...curr.notifications],
      }));

      toast("কাজের তথ্য আপডেট হয়েছে");
      return true;
    },
    [currentUser.id, currentUser.name, currentUser.role, currentUser.staffId, toast],
  );

  const completeServiceJob = useCallback<DemoStoreValue["completeServiceJob"]>(
    (input) => {
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === input.jobId);
      if (!target) return;

      const charge = Math.max(0, Math.round(input.serviceCharge));
      const partsTotal = Math.max(0, Math.round(target.partsTotal ?? 0));
      const grandTotal = charge + partsTotal;
      const paid = Math.max(0, Math.min(grandTotal, Math.round(input.paidAmount)));
      const due = Math.max(0, grandTotal - paid);
      const paymentStatus: "paid" | "partial" | "due" =
        grandTotal > 0 && due === 0 ? "paid" : paid > 0 ? "partial" : "due";
      const nextStatus: ServiceJobStatus = input.status || "completed";
      const nowIso = new Date().toISOString();

      const prevPaid = target.paidCharge || 0;
      const prevDue = target.dueCharge || 0;
      const paidDelta = Math.max(0, paid - prevPaid);
      const dueDelta = due - prevDue;

      const accountId = resolveAccountId(prev, input.accountId, input.method);
      const accounts =
        paidDelta > 0
          ? prev.accounts.map((acc) =>
              acc.id === accountId ? { ...acc, balance: acc.balance + paidDelta } : acc,
            )
          : prev.accounts;

      let updatedCustomer: DemoCustomer | undefined;
      const customers =
        dueDelta !== 0
          ? prev.customers.map((c) => {
              if (c.name !== target.customerName) return c;
              updatedCustomer = { ...c, due: Math.max(0, c.due + dueDelta) };
              return updatedCustomer;
            })
          : prev.customers;

      const newLedgerEntry: DemoLedgerEntry | undefined =
        paidDelta > 0
          ? {
              id: makeId("ldg"),
              party: `${target.customerName} (সার্ভিসিং)`,
              date: nowIso,
              amount: paidDelta,
              direction: "in",
              kind: "collection",
              note: `${target.jobNo} · ${target.deviceName} (${target.location})`,
            }
          : undefined;

      const updatedJob: PosServiceJob = {
        ...target,
        status: nextStatus,
        paymentStatus,
        serviceCharge: charge,
        paidCharge: paid,
        dueCharge: due,
        paymentMethod: input.method,
        accountId,
        completedAt: target.completedAt || nowIso,
      };

      const doneNotif: PosNotification = {
        id: makeId("ntf"),
        type: "completed",
        title: `সার্ভিসিং সম্পন্ন ও চার্জ এন্ট্রি (${target.jobNo})`,
        message: `${target.customerName} (${target.deviceName}) — চার্জ ৳${charge}, পরিশোধ ৳${paid}, বাকি ৳${due}।`,
        serviceJobId: target.id,
        jobNo: target.jobNo,
        assignedStaffIds: target.staffIds,
        createdAt: nowIso,
        readByUserIds: [],
      };

      const next: DemoState = {
        ...prev,
        accounts,
        customers,
        ledger: newLedgerEntry ? [newLedgerEntry, ...prev.ledger] : prev.ledger,
        serviceJobs: prev.serviceJobs.map((j) => (j.id === target.id ? updatedJob : j)),
        notifications: [doneNotif, ...prev.notifications],
      };

      setState(next);
      void saveServiceJobWithNotifications({
        job: updatedJob,
        notifications: [doneNotif],
        updatedCustomer,
        newLedgerEntry,
        nextStateForConfig: next,
        isAdmin: currentUser.role === "admin",
      }).catch(() => {});

      toast("সার্ভিসিং চার্জ ও স্ট্যাটাস আপডেট হয়েছে");
    },
    [currentUser.role, toast],
  );

  const linkServiceSale = useCallback<DemoStoreValue["linkServiceSale"]>(
    (jobId, invoiceId) => {
      const prev = stateRef.current;
      const target = prev.serviceJobs.find((j) => j.id === jobId);
      if (!target || target.linkedInvoiceIds.includes(invoiceId)) return;

      const updatedJob: PosServiceJob = {
        ...target,
        linkedInvoiceIds: [invoiceId, ...target.linkedInvoiceIds],
      };
      setState((curr) => ({
        ...curr,
        serviceJobs: curr.serviceJobs.map((j) => (j.id === jobId ? updatedJob : j)),
      }));
      void saveServiceJobWithNotifications({
        job: updatedJob,
        notifications: [],
        isAdmin: currentUser.role === "admin",
      }).catch(() => {});
    },
    [currentUser.role],
  );

  const markNotificationRead = useCallback<DemoStoreValue["markNotificationRead"]>(
    (notificationId) => {
      const prev = stateRef.current;
      const target = prev.notifications.find((n) => n.id === notificationId);
      if (!target || target.readByUserIds.includes(currentUser.id)) return;
      const updated: PosNotification = {
        ...target,
        readByUserIds: [...target.readByUserIds, currentUser.id],
      };
      setState((curr) => ({
        ...curr,
        notifications: curr.notifications.map((n) => (n.id === notificationId ? updated : n)),
      }));
      void saveNotificationsBatch([updated]).catch(() => {});
    },
    [currentUser.id],
  );

  const markAllNotificationsRead = useCallback<DemoStoreValue["markAllNotificationsRead"]>(() => {
    const prev = stateRef.current;
    const changed: PosNotification[] = [];
    const nextNotifications = prev.notifications.map((n) => {
      if (n.readByUserIds.includes(currentUser.id)) return n;
      const updated = { ...n, readByUserIds: [...n.readByUserIds, currentUser.id] };
      changed.push(updated);
      return updated;
    });
    if (changed.length === 0) return;
    setState((curr) => ({ ...curr, notifications: nextNotifications }));
    void saveNotificationsBatch(changed).catch(() => {});
    toast("সকল নোটিফিকেশন পঠিত হিসেবে চিহ্নিত হয়েছে");
  }, [currentUser.id, toast]);

  const addSupplier = useCallback<DemoStoreValue["addSupplier"]>(
    (input) => {
      const supplier: DemoSupplier = {
        id: makeId("sup"),
        name: input.name.trim(),
        mobile: input.mobile.trim(),
        area: input.area?.trim() || "ঢাকা",
        lastTxn: formatDateBn(new Date().toISOString()),
        due: Math.max(0, input.due ?? 0),
      };
      setState((prev) => ({
        ...prev,
        suppliers: [supplier, ...prev.suppliers],
      }));
      void saveSupplierDoc(supplier).catch(() => {});
      toast(`নতুন সাপ্লায়ার যোগ হয়েছে: ${supplier.name}`);
      return supplier;
    },
    [toast],
  );

  const addLedger = useCallback<DemoStoreValue["addLedger"]>(
    (input) => {
      const prev = stateRef.current;
      const entry: DemoLedgerEntry = {
        id: makeId("ldg"),
        party: input.party.trim() || "নগদ হিসাব",
        date: new Date().toISOString(),
        amount: Math.max(0, Math.round(input.amount)),
        direction: input.direction,
        kind: input.kind,
        note: input.note?.trim() || undefined,
      };

      const accountId = resolveAccountId(prev, input.accountId);
      const accounts = prev.accounts.map((acc) => {
        if (acc.id !== accountId) return acc;
        const delta = entry.direction === "in" ? entry.amount : -entry.amount;
        return { ...acc, balance: Math.max(0, acc.balance + delta) };
      });

      let updatedCustomer: DemoCustomer | undefined;
      const customers =
        entry.kind === "collection"
          ? prev.customers.map((c) => {
              if (c.name !== entry.party) return c;
              updatedCustomer = { ...c, due: Math.max(0, c.due - entry.amount) };
              return updatedCustomer;
            })
          : prev.customers;

      let updatedSupplier: DemoSupplier | undefined;
      const suppliers =
        entry.kind === "payment"
          ? prev.suppliers.map((s) => {
              if (s.name !== entry.party) return s;
              updatedSupplier = {
                ...s,
                due: Math.max(0, s.due - entry.amount),
                lastTxn: formatDateBn(entry.date),
              };
              return updatedSupplier;
            })
          : prev.suppliers;

      const next: DemoState = {
        ...prev,
        accounts,
        customers,
        suppliers,
        ledger: [entry, ...prev.ledger],
      };

      setState(next);
      void saveLedgerTransaction({
        entry,
        updatedCustomer,
        updatedSupplier,
        nextStateForConfig: next,
      }).catch(() => {});

      toast("হিসাব এন্ট্রি সংরক্ষণ হয়েছে");
      return entry;
    },
    [toast],
  );

  const advanceOrder = useCallback(
    (id: string, dsrId?: string) => {
      setState((prev) => ({
        ...prev,
        orders: prev.orders.map((ord) => {
          if (ord.id !== id) return ord;
          const idx = ORDER_PIPELINE.indexOf(ord.status);
          const nextStatus = ORDER_PIPELINE[Math.min(ORDER_PIPELINE.length - 1, idx + 1)];
          const assignedDsr = dsrId
            ? prev.staff.find((s) => s.id === dsrId)?.name ?? ord.dsrName
            : ord.dsrName;
          return { ...ord, status: nextStatus, dsrName: assignedDsr };
        }),
      }));
      toast("অর্ডার স্ট্যাটাস আপডেট হয়েছে");
    },
    [toast],
  );

  const addOrder = useCallback<DemoStoreValue["addOrder"]>(
    (input) => {
      const prev = stateRef.current;
      const seq = String(prev.orders.length + 201).padStart(4, "0");
      const order: DemoOrder = {
        id: makeId("ord"),
        number: `ORD-${seq}`,
        challanNo: `CH-${seq}`,
        customerName: input.customerName.trim(),
        area: input.area.trim() || "ঢাকা",
        total: Math.max(0, input.total),
        itemsCount: Math.max(1, input.itemsCount),
        due: Math.max(0, input.total),
        srName: input.srName || "অফিস",
        dsrName: "অ্যাসাইন বাকি",
        status: "submitted",
        source: "office",
        date: new Date().toISOString(),
      };
      setState((curr) => ({ ...curr, orders: [order, ...curr.orders] }));
      toast(`নতুন অর্ডার যোগ হয়েছে (${order.number})`);
      return order;
    },
    [toast],
  );

  const toggleVisit = useCallback(
    (customerId: string) => {
      setState((prev) => {
        const list = prev.visitedCustomerIds ?? [];
        const visited = list.includes(customerId)
          ? list.filter((id) => id !== customerId)
          : [...list, customerId];
        return { ...prev, visitedCustomerIds: visited };
      });
    },
    [],
  );

  const submitHandover = useCallback<DemoStoreValue["submitHandover"]>(
    (input) => {
      const handover: DemoHandover = {
        id: makeId("ho"),
        dsrName: input.dsrName,
        amount: Math.max(0, input.amount),
        count: Math.max(0, input.count),
        date: new Date().toISOString(),
        status: "submitted",
      };
      setState((prev) => ({
        ...prev,
        handovers: [handover, ...(prev.handovers ?? [])],
      }));
      toast("ক্যাশ হ্যান্ডওভার জমা হয়েছে");
      return handover;
    },
    [toast],
  );

  const addStaff = useCallback<DemoStoreValue["addStaff"]>(
    (input) => {
      const cleanName = input.name.trim();
      const rawHandle =
        input.handle?.trim() ||
        `@${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "staff"}.${input.role.toLowerCase()}`;
      const member: DemoStaff = {
        id: makeId("stf"),
        name: cleanName,
        handle: rawHandle.startsWith("@") ? rawHandle : `@${rawHandle}`,
        role: input.role,
        phone: input.phone.trim(),
        routeName: input.routeName.trim() || "ঢাকা রুট",
        active: true,
        orders: 0,
        value: 0,
        pending: 0,
      };
      setState((prev) => ({
        ...prev,
        staff: [member, ...prev.staff],
      }));
      toast(`নতুন ${member.role} যোগ হয়েছে: ${member.name}`);
      return member;
    },
    [toast],
  );

  const addRoute = useCallback<DemoStoreValue["addRoute"]>(
    (input) => {
      const prev = stateRef.current;
      const code = input.code?.trim() || `RT-0${prev.routes.length + 1}`;
      const route = {
        id: makeId("rt"),
        name: input.name.trim(),
        code,
        area: input.area.trim(),
        customers: 0,
        staffName: input.staffName?.trim() || "অ্যাসাইন বাকি",
      };
      setState((curr) => ({ ...curr, routes: [route, ...curr.routes] }));
      toast(`নতুন রুট তৈরি হয়েছে: ${route.name}`);
      return route;
    },
    [toast],
  );

  const updateBusiness = useCallback<DemoStoreValue["updateBusiness"]>(
    (patch) => {
      const prev = stateRef.current;
      const next: DemoState = {
        ...prev,
        orgs: prev.orgs.map((org) =>
          org.id === prev.activeOrgId ? { ...org, ...patch } : org,
        ),
      };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      toast("ব্যবসার তথ্য আপডেট হয়েছে");
    },
    [currentUser.role, toast],
  );

  const updateSettings = useCallback<DemoStoreValue["updateSettings"]>(
    (patch) => {
      const prev = stateRef.current;
      const next: DemoState = {
        ...prev,
        settings: { ...prev.settings, ...patch },
      };
      setState(next);
      if (currentUser.role === "admin") {
        void saveAppConfigDoc(next).catch(() => {});
      }
      toast("সেটিংস সংরক্ষণ হয়েছে");
    },
    [currentUser.role, toast],
  );

  const seedInitialData = useCallback<DemoStoreValue["seedInitialData"]>(async () => {
    if (currentUser.role !== "admin") {
      toast("শুধুমাত্র অ্যাডমিন প্রাথমিক পণ্য সিড করতে পারবেন");
      return false;
    }
    try {
      const seed = createState();
      await seedInitialInventoryToFirestore(seed);
      const refreshed = await loadInitialPosState(currentUser, seed);
      setState(refreshed);
      toast("প্রাথমিক ৪টি পণ্য (৩৩ পিস · ৳১৯,৮৩১) সিড সম্পন্ন হয়েছে");
      return true;
    } catch {
      toast("প্রাথমিক ডাটা সিড করতে সমস্যা হয়েছে");
      return false;
    }
  }, [createState, currentUser, toast]);

  const cleanupExpiredData = useCallback<DemoStoreValue["cleanupExpiredData"]>(async () => {
    if (currentUser.role !== "admin") {
      toast("শুধুমাত্র অ্যাডমিন ডাটা ক্লিনআপ চালাতে পারবেন");
      return 0;
    }
    try {
      const deletedCount = await cleanupExpiredFirestoreRecords();
      if (deletedCount > 0) {
        await refreshData();
        toast(`পুরানো ${deletedCount}টি রেকর্ড নিরাপদভাবে পরিষ্কার হয়েছে`);
      } else {
        toast("মুছে ফেলার মতো কোনো পুরানো রেকর্ড নেই");
      }
      return deletedCount;
    } catch {
      toast("ক্লিনআপ সম্পন্ন করা যায়নি");
      return 0;
    }
  }, [currentUser.role, refreshData, toast]);

  const resetDemo = useCallback(() => {
    void seedInitialData();
  }, [seedInitialData]);

  const logout = useCallback(() => {
    onLogout?.();
  }, [onLogout]);

  const value = useMemo<DemoStoreValue>(
    () => ({
      mode,
      role: activeRole,
      currentUser,
      activeStaff,
      basePath,
      subPath,
      go,
      openRoleModal,
      state,
      visibleServiceJobs,
      visibleNotifications,
      unreadNotificationsCount,
      activeOrg,
      capabilities,
      setOrgId,
      addSale,
      addPurchase,
      addCustomer,
      deleteCustomer,
      addProduct,
      updateProduct,
      addCategory,
      renameCategory,
      deleteCategory,
      updateProductCategory,
      addEmployee,
      updateEmployeePassword,
      updateAdminPassword,
      deleteEmployee,
      paySalary,
      addServiceJob,
      updateServiceJobStaff,
      updateServiceJobStatus,
      logServiceJobParts,
      updateServiceJobFieldNotes,
      completeServiceJob,
      linkServiceSale,
      markNotificationRead,
      markAllNotificationsRead,
      addSupplier,
      addLedger,
      advanceOrder,
      addOrder,
      toggleVisit,
      submitHandover,
      addStaff,
      addRoute,
      updateBusiness,
      updateSettings,
      seedInitialData,
      cleanupExpiredData,
      refreshData,
      resetDemo,
      logout,
      toast,
      toastMessage,
    }),
    [
      mode,
      activeRole,
      currentUser,
      activeStaff,
      basePath,
      subPath,
      go,
      openRoleModal,
      state,
      visibleServiceJobs,
      visibleNotifications,
      unreadNotificationsCount,
      activeOrg,
      capabilities,
      setOrgId,
      addSale,
      addPurchase,
      addCustomer,
      deleteCustomer,
      addProduct,
      updateProduct,
      addCategory,
      renameCategory,
      deleteCategory,
      updateProductCategory,
      addEmployee,
      updateEmployeePassword,
      updateAdminPassword,
      deleteEmployee,
      paySalary,
      addServiceJob,
      updateServiceJobStaff,
      updateServiceJobStatus,
      logServiceJobParts,
      updateServiceJobFieldNotes,
      completeServiceJob,
      linkServiceSale,
      markNotificationRead,
      markAllNotificationsRead,
      addSupplier,
      addLedger,
      advanceOrder,
      addOrder,
      toggleVisit,
      submitHandover,
      addStaff,
      addRoute,
      updateBusiness,
      updateSettings,
      seedInitialData,
      cleanupExpiredData,
      refreshData,
      resetDemo,
      logout,
      toast,
      toastMessage,
    ],
  );

  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoStoreValue {
  const ctx = useContext(DemoContext);
  if (!ctx) {
    throw new Error("useDemo must be used inside <DemoProvider>");
  }
  return ctx;
}
