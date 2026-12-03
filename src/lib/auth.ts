import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User as FirebaseUser,
} from "firebase/auth";
import { doc, getDoc, setDoc, writeBatch } from "firebase/firestore";
import type { PosAuthUser, PosEmployee, PosUserRole } from "../demos/shared/demoTypes";
import { BUSINESS } from "./config";
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  sanitizeInternalDomain,
  testFirestoreConnection,
  withSecondaryAuth,
} from "./firebase";
import { toEnDigits } from "./global";

export const OWNER_PHONE = "01609099713";
export const INTERNAL_AUTH_DOMAIN = "growdeshit.com";

const INVALID_CREDENTIALS_ERROR = "মোবাইল নম্বর বা পাসওয়ার্ড সঠিক নয়। আবার চেষ্টা করুন।";
const NETWORK_OFFLINE_ERROR = "ইন্টারনেট সংযোগ নেই। অনলাইন সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।";

export interface AuthSession {
  token: string;
  user: PosAuthUser;
  loggedInAt: string;
}

export type LoginValidationResult =
  | { ok: true; normalizedPhone: string; user: PosAuthUser; token: string }
  | { ok: false; field: "phone" | "password" | "form"; error: string };

export interface UserProfileDoc {
  uid: string;
  name: string;
  phone: string;
  role: PosUserRole;
  staffId?: string;
  active: boolean;
  createdAt?: string;
  passwordUpdatedAt?: string;
}

let currentMemorySession: AuthSession | null = null;

/**
 * Normalizes a Bangladeshi phone number:
 * 1. Converts Bengali digits (০-৯) to English digits (0-9).
 * 2. Strips spaces, dashes, parentheses, and non-digit symbols.
 * 3. Normalizes optional +880 / 00880 / 880 / 88 prefixes into 11-digit local format (01XXXXXXXXX).
 */
export function normalizePhoneInput(raw: string): string {
  const en = toEnDigits(String(raw || "")).trim();
  const digits = en.replace(/\D+/g, "");
  if (!digits) return "";
  if (digits.startsWith("00880") && digits.length === 15) return `0${digits.slice(5)}`;
  if (digits.startsWith("880") && digits.length === 13) return `0${digits.slice(3)}`;
  if (digits.startsWith("88") && digits.length === 12 && digits[2] === "1") {
    return `0${digits.slice(2)}`;
  }
  if (/^1[3-9]\d{8}$/.test(digits)) return `0${digits}`;
  return digits;
}

/**
 * Normalizes password input (trims surrounding whitespace and converts Bengali digits).
 */
export function normalizePasswordInput(raw: string): string {
  return toEnDigits(String(raw || "")).trim();
}

/**
 * Silently maps a sanitized mobile number to the hidden internal Firebase Auth email.
 * NEVER expose this value in UI, staff lists, profiles, or error messages.
 */
export function phoneToInternalEmail(rawPhone: string): string {
  const clean = normalizePhoneInput(rawPhone);
  if (!clean || clean.length < 10) return "";
  return `${clean}@${INTERNAL_AUTH_DOMAIN}`;
}

/**
 * Extracts a clean digits-only phone number from an internal Firebase Auth email.
 */
export function internalEmailToPhone(email: string | null | undefined): string {
  if (!email) return "";
  const localPart = email.split("@")[0] ?? "";
  return normalizePhoneInput(localPart);
}

/**
 * Maps Firebase Auth errors to clean Bengali UI messages while guaranteeing
 * `@growdeshit.com` and raw provider internals are never shown to users.
 */
export function mapFirebaseAuthErrorBn(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code || "")
      : "";

  switch (code) {
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-email":
      return INVALID_CREDENTIALS_ERROR;
    case "auth/too-many-requests":
      return "অনেকবার ভুল চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।";
    case "auth/network-request-failed":
      return NETWORK_OFFLINE_ERROR;
    case "auth/user-disabled":
      return "এই অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।";
    case "auth/email-already-in-use":
      return "এই মোবাইল নম্বর দিয়ে ইতিমধ্যেই একটি অ্যাকাউন্ট তৈরি করা আছে।";
    case "auth/weak-password":
      return "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।";
    case "auth/requires-recent-login":
      return "নিরাপত্তার জন্য পুনরায় লগইন করে পাসওয়ার্ড পরিবর্তন করুন।";
    case "auth/operation-not-allowed":
      return "ইমেইল/পাসওয়ার্ড লগইন চালু নেই। Firebase Console থেকে সক্রিয় করুন।";
    default: {
      const msg = error instanceof Error ? sanitizeInternalDomain(error.message) : "";
      if (msg.toLowerCase().includes("offline") || msg.toLowerCase().includes("network")) {
        return NETWORK_OFFLINE_ERROR;
      }
      return INVALID_CREDENTIALS_ERROR;
    }
  }
}

/**
 * Loads the authenticated user's RBAC profile from `users/{uid}`.
 * If this is the very first login by the shop owner (`01609099713`), automatically
 * bootstraps their `users/{uid}` admin profile document in Firestore.
 */
export async function resolveUserProfile(fbUser: FirebaseUser): Promise<PosAuthUser | null> {
  const uid = fbUser.uid;
  const fallbackPhone = internalEmailToPhone(fbUser.email);
  const profileRef = doc(db, "users", uid);

  let snap;
  try {
    snap = await getDoc(profileRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  if (snap.exists()) {
    const data = snap.data() as Partial<UserProfileDoc>;
    if (data.active === false) {
      return null;
    }
    const role: PosUserRole = data.role === "admin" ? "admin" : "staff";
    return {
      id: uid,
      name: data.name || (role === "admin" ? BUSINESS.ownerBn : "স্টাফ"),
      phone: normalizePhoneInput(data.phone || fallbackPhone),
      role,
      staffId: data.staffId || (role !== "admin" ? uid : undefined),
    };
  }

  // First-time Owner bootstrap when Admin account is created in Firebase Console
  if (fallbackPhone === OWNER_PHONE) {
    const nowIso = new Date().toISOString();
    const ownerProfile: UserProfileDoc = {
      uid,
      name: BUSINESS.ownerBn,
      phone: OWNER_PHONE,
      role: "admin",
      active: true,
      createdAt: nowIso,
      passwordUpdatedAt: nowIso,
    };
    try {
      await setDoc(profileRef, ownerProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }
    return {
      id: uid,
      name: ownerProfile.name,
      phone: ownerProfile.phone,
      role: "admin",
    };
  }

  return null;
}

/**
 * Authenticates via Firebase Auth Email/Password ONLY using the hidden
 * `<sanitized_mobile>@growdeshit.com` mapping. Never uses Google Sign-In.
 */
export async function loginWithFirebase(
  phoneInput: string,
  passwordInput: string,
): Promise<LoginValidationResult> {
  const phone = normalizePhoneInput(phoneInput);
  const password = normalizePasswordInput(passwordInput);

  if (!phone || phone.length < 10) {
    return { ok: false, field: "phone", error: "সঠিক মোবাইল নম্বর লিখুন" };
  }
  if (!password) {
    return { ok: false, field: "password", error: "পাসওয়ার্ড লিখুন" };
  }

  const hiddenEmail = phoneToInternalEmail(phone);
  if (!hiddenEmail) {
    return { ok: false, field: "phone", error: "সঠিক মোবাইল নম্বর লিখুন" };
  }

  try {
    const credential = await signInWithEmailAndPassword(auth, hiddenEmail, password);
    const profile = await resolveUserProfile(credential.user);
    if (!profile) {
      await signOut(auth).catch(() => {});
      return {
        ok: false,
        field: "form",
        error: "এই অ্যাকাউন্টটি নিষ্ক্রিয় বা অনুমোদিত নয়। অ্যাডমিনের সাথে যোগাযোগ করুন।",
      };
    }

    const token = await credential.user.getIdToken();
    saveAuthSession(profile, token);

    return {
      ok: true,
      normalizedPhone: profile.phone,
      user: profile,
      token,
    };
  } catch (error) {
    return {
      ok: false,
      field: "form",
      error: mapFirebaseAuthErrorBn(error),
    };
  }
}

/**
 * Provisions a new Field Staff Firebase Auth account using an isolated
 * secondary Firebase App instance so the logged-in Admin stays signed in,
 * and atomically writes BOTH `users/{uid}` and `employees/{uid}` in one batch.
 */
export async function provisionStaffFirebaseAccount(input: {
  name: string;
  phone: string;
  password: string;
  address?: string;
  monthlySalary?: number;
  roleType?: "staff";
  staffId?: string;
}): Promise<
  { ok: true; uid: string; phone: string; employee: PosEmployee } | { ok: false; error: string }
> {
  const cleanPhone = normalizePhoneInput(input.phone);
  const cleanPassword = normalizePasswordInput(input.password);
  const cleanName = input.name.trim();

  if (!cleanName) {
    return { ok: false, error: "কর্মীর নাম লিখুন" };
  }
  if (!cleanPhone || cleanPhone.length < 10) {
    return { ok: false, error: "সঠিক মোবাইল নম্বর লিখুন" };
  }
  if (cleanPassword.length < 6) {
    return { ok: false, error: "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে" };
  }

  const hiddenEmail = phoneToInternalEmail(cleanPhone);
  try {
    const newUid = await withSecondaryAuth(async (secondaryAuth) => {
      const cred = await createUserWithEmailAndPassword(secondaryAuth, hiddenEmail, cleanPassword);
      return cred.user.uid;
    });

    const nowIso = new Date().toISOString();
    const profile: UserProfileDoc = {
      uid: newUid,
      name: cleanName,
      phone: cleanPhone,
      role: "staff",
      staffId: input.staffId || newUid,
      active: true,
      createdAt: nowIso,
      passwordUpdatedAt: nowIso,
    };

    const employee: PosEmployee = {
      id: newUid,
      authUid: newUid,
      name: cleanName,
      phone: cleanPhone,
      address: input.address?.trim() || "—",
      monthlySalary: Math.max(0, Math.round(Number(input.monthlySalary) || 0)),
      joinedAt: nowIso,
      active: true,
      role: "staff",
      roleType: "staff",
      passwordUpdatedAt: nowIso,
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "users", newUid), profile);
      batch.set(doc(db, "employees", newUid), employee);
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${newUid}+employees/${newUid}`);
    }

    return { ok: true, uid: newUid, phone: cleanPhone, employee };
  } catch (error) {
    return { ok: false, error: mapFirebaseAuthErrorBn(error) };
  }
}

/**
 * Updates the currently signed-in Admin's own Firebase Auth password.
 */
export async function updateCurrentAdminPassword(
  newPassword: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const cleanPassword = normalizePasswordInput(newPassword);
  if (cleanPassword.length < 6) {
    return { ok: false, error: "নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে" };
  }
  const currentFbUser = auth.currentUser;
  if (!currentFbUser) {
    return { ok: false, error: "সেশন পাওয়া যায়নি। অনুগ্রহ করে পুনরায় লগইন করুন।" };
  }

  try {
    await updatePassword(currentFbUser, cleanPassword);
    const nowIso = new Date().toISOString();
    const profileRef = doc(db, "users", currentFbUser.uid);
    const existing = await getDoc(profileRef);
    if (existing.exists()) {
      await setDoc(
        profileRef,
        {
          ...existing.data(),
          passwordUpdatedAt: nowIso,
        },
        { merge: true },
      );
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: mapFirebaseAuthErrorBn(error) };
  }
}

/**
 * Subscribes to Firebase Auth session changes and resolves Firestore `users/{uid}`.
 */
export function subscribeAuthSession(
  onChange: (state: { loading: boolean; session: AuthSession | null }) => void,
): () => void {
  void testFirestoreConnection();

  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      clearLocalAuthSession();
      onChange({ loading: false, session: null });
      return;
    }

    try {
      const profile = await resolveUserProfile(fbUser);
      if (!profile) {
        await signOut(auth).catch(() => {});
        clearLocalAuthSession();
        onChange({ loading: false, session: null });
        return;
      }
      const token = await fbUser.getIdToken();
      const session = saveAuthSession(profile, token);
      onChange({ loading: false, session });
    } catch {
      clearLocalAuthSession();
      onChange({ loading: false, session: null });
    }
  });
}

export function loadAuthSession(): AuthSession | null {
  return currentMemorySession;
}

export function saveAuthSession(user: PosAuthUser, token: string): AuthSession {
  const cleanUser: PosAuthUser = {
    ...user,
    phone: normalizePhoneInput(user.phone),
  };
  const session: AuthSession = {
    token: token.trim(),
    user: cleanUser,
    loggedInAt: new Date().toISOString(),
  };
  currentMemorySession = session;
  return session;
}

export function clearLocalAuthSession(): void {
  currentMemorySession = null;
}

export async function logoutFromFirebase(): Promise<void> {
  clearLocalAuthSession();
  await signOut(auth).catch(() => {});
}

/**
 * Returns the default landing route for each role:
 * - admin -> "/" (Dashboard)
 * - staff -> "/servicing" (Assigned field/home-visit servicing jobs)
 */
export function getDefaultRouteForRole(role: PosUserRole): string {
  return role === "admin" ? "/" : "/servicing";
}

export function isRouteAllowedForRole(subPath: string, role: PosUserRole): boolean {
  const clean = resolveRetailPosSubPath(subPath);
  if (role === "admin") return true;

  // Strict 2-role RBAC: Field Staff can access ONLY Servicing and Notifications
  const allowedPrefixes = ["/servicing", "/notifications"];
  return allowedPrefixes.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
  );
}

/**
 * Strict 2-role RBAC: ONLY Admin can view/edit Stock, purchase prices, and stock valuation.
 */
export function canEditStockForRole(role: PosUserRole): boolean {
  return role === "admin";
}

/**
 * Resolves both root paths ("/sales") and legacy "/demo/retail-pos/*" paths
 * into clean Retail POS subroutes.
 */
export function resolveRetailPosSubPath(pathname: string): string {
  const clean = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  const legacyPrefix = "/demo/retail-pos";
  if (clean === legacyPrefix) return "/";
  if (clean.startsWith(`${legacyPrefix}/`)) {
    return clean.slice(legacyPrefix.length) || "/";
  }
  return clean;
}
