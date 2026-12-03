import { deleteApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  doc,
  getDocFromServer,
  initializeFirestore,
  memoryLocalCache,
  type Firestore,
} from "firebase/firestore";

import firebaseAppletConfig from "../../firebase-applet-config.json";

/**
 * Provisioned Firebase configuration for Bismillah CCTV & Electronics (PRJ-104).
 * Loaded from `firebase-applet-config.json` — no external .env setup required.
 */
export const firebaseConfig = {
  apiKey: firebaseAppletConfig.apiKey,
  authDomain: firebaseAppletConfig.authDomain,
  projectId: firebaseAppletConfig.projectId,
  storageBucket: firebaseAppletConfig.storageBucket,
  messagingSenderId: firebaseAppletConfig.messagingSenderId,
  appId: firebaseAppletConfig.appId,
  ...(firebaseAppletConfig.measurementId
    ? { measurementId: firebaseAppletConfig.measurementId }
    : {}),
} as const;

export const FIREBASE_PROJECT_ID = firebaseAppletConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseAppletConfig.firestoreDatabaseId || "(default)";

const existingPrimary = getApps().find((a) => a.name === "[DEFAULT]");
export const firebaseApp: FirebaseApp = existingPrimary ?? initializeApp(firebaseConfig);

/**
 * Spark Free-Tier & Online-Only Firestore instance:
 * Uses `memoryLocalCache()` — NO IndexedDB offline persistence or sync queues.
 */
export const db: Firestore = initializeFirestore(
  firebaseApp,
  {
    localCache: memoryLocalCache(),
  },
  FIRESTORE_DATABASE_ID,
);

/**
 * Firebase Authentication instance (Email/Password ONLY — never Google Sign-In).
 */
export const auth: Auth = getAuth(firebaseApp);

/**
 * Creates a temporary, isolated secondary Firebase App + Auth instance
 * so an authenticated Admin can create new staff/servicing Auth accounts
 * without signing out their active Admin session.
 */
export async function withSecondaryAuth<T>(fn: (secondaryAuth: Auth) => Promise<T>): Promise<T> {
  const appName = `bismillah-staff-provisioner-${Date.now()}`;
  const secondaryApp = initializeApp(firebaseConfig, appName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    return await fn(secondaryAuth);
  } finally {
    await secondaryAuth.signOut().catch(() => {});
    await deleteApp(secondaryApp).catch(() => {});
  }
}

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerIds: string[];
  };
}

/**
 * Strips internal domain suffixes from any diagnostic or error message
 * so `@growdeshit.com` is never exposed to users.
 */
export function sanitizeInternalDomain(text: string): string {
  return String(text || "").replace(/@growdeshit\.com/gi, "");
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: sanitizeInternalDomain(rawMessage),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerIds:
        auth.currentUser?.providerData
          ?.map((p) => p.providerId)
          .filter((id): id is string => Boolean(id)) ?? [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error:", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionChecked = false;

/**
 * Lightweight startup connectivity check against the provisioned Firestore database.
 * Catches misconfiguration or offline states early without leaking errors to UI.
 */
export async function testFirestoreConnection(): Promise<boolean> {
  if (connectionChecked) return true;
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, "test", "connection"));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Firestore connection check: client appears offline or misconfigured.");
      return false;
    }
    // Permission denied on `test/connection` still confirms live connectivity to Firestore.
    return true;
  }
}
