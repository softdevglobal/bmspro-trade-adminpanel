"use client";

import { postSessionAudit } from "@/lib/audit/log-session-client";
import { auth, db } from "@/lib/firebase/client";
import { clearLocalCaches } from "@/lib/offline/local-cache";
import {
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";
export type AuthRole = "super_admin" | "business_owner" | "staff" | null;
type WebAppAuthRole = Exclude<AuthRole, "staff" | null>;

type AuthContextValue = {
  status: AuthStatus;
  user: User | null;
  role: AuthRole;
  businessId: string | null;
  login: (
    email: string,
    password: string,
    /** `remember: false` ends the session when the browser closes. */
    options?: { skipRedirect?: boolean; redirectTo?: string; remember?: boolean },
  ) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function canAccessWebApp(role: AuthRole): role is WebAppAuthRole {
  return role === "super_admin" || role === "business_owner";
}

async function verifySuperAdmin(user: User): Promise<boolean> {
  const snap = await getDoc(doc(db, "super_admins", user.uid));
  return snap.exists() && snap.data()?.isActive !== false;
}

/** Why a signed-in account cannot use the web app yet, when that is known from its token alone. */
type AccountBlock = "verify_email" | "finish_setup";

async function resolveAuthRole(
  user: User,
): Promise<{ role: AuthRole; businessId: string | null; blocked?: AccountBlock }> {
  // Check JWT claims first — avoids a Firestore round-trip for most business owners.
  const tokenResult = await user.getIdTokenResult();
  const businessId =
    typeof tokenResult.claims.businessId === "string"
      ? tokenResult.claims.businessId
      : null;
  const claimRole = tokenResult.claims.role;
  const superAdminClaim =
    tokenResult.claims.superAdmin === true || claimRole === "super_admin";

  if (
    businessId &&
    (claimRole === "owner" || claimRole === "admin")
  ) {
    return { role: "business_owner", businessId };
  }

  if (businessId && claimRole === "staff") {
    return { role: "staff", businessId };
  }

  if (superAdminClaim) {
    return { role: "super_admin", businessId: null };
  }

  // A new owner who has not verified their email yet, or a login made only to finish AI setup. The database refuses
  // these accounts, so say why here instead of reading it and showing a raw "insufficient permissions" error.
  if (claimRole === "pending_owner") {
    return { role: null, businessId: null, blocked: "verify_email" };
  }
  if (tokenResult.claims.onboardingOnly === true) {
    return { role: null, businessId: null, blocked: "finish_setup" };
  }

  const isSuperAdmin = await verifySuperAdmin(user);
  if (isSuperAdmin) {
    return { role: "super_admin", businessId: null };
  }

  return { role: null, businessId: null };
}

async function verifyBusinessActive(businessId: string): Promise<boolean> {
  const snap = await getDoc(doc(db, "businesses", businessId));
  if (!snap.exists()) return false;
  const data = snap.data();
  const status = typeof data?.status === "string" ? data.status.toLowerCase() : "";
  const commandCentreSetupAccess = data?.dashboardAccessEnabled === true &&
    data?.source === "command_centre_ai" && status === "pending_review";
  if (data?.isActive === false && !commandCentreSetupAccess) return false;
  if (status === "suspended") return false;
  return true;
}

async function ensureBusinessOwnerCanAccess(
  resolved: { role: AuthRole; businessId: string | null },
): Promise<boolean> {
  if (resolved.role !== "business_owner" || !resolved.businessId) {
    return true;
  }
  return verifyBusinessActive(resolved.businessId);
}

const AUTH_CACHE_KEY = "bms.auth.session";

type AuthSessionCache = {
  uid: string;
  role: AuthRole;
  businessId: string | null;
};

function readAuthCache(uid: string): AuthSessionCache | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSessionCache;
    if (parsed.uid !== uid || !canAccessWebApp(parsed.role)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeAuthCache(
  uid: string,
  role: AuthRole,
  businessId: string | null,
): void {
  if (typeof window === "undefined" || !role) return;
  try {
    sessionStorage.setItem(
      AUTH_CACHE_KEY,
      JSON.stringify({ uid, role, businessId }),
    );
  } catch {
    /* storage unavailable */
  }
}

function clearAuthCache(): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(AUTH_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

function waitForAuthSignedOut(): Promise<void> {
  if (!auth.currentUser) return Promise.resolve();

  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (!user) {
        unsubscribe();
        resolve();
      }
    });
  });
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<AuthRole>(null);
  const [businessId, setBusinessId] = useState<string | null>(null);
  const statusRef = useRef<AuthStatus>("loading");
  const userRef = useRef<User | null>(null);
  const loginInProgressRef = useRef(false);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setUser(null);
        setRole(null);
        setBusinessId(null);
        setStatus("unauthenticated");
        return;
      }

      if (
        userRef.current?.uid === firebaseUser.uid &&
        statusRef.current === "authenticated"
      ) {
        setUser(firebaseUser);
        return;
      }

      if (loginInProgressRef.current) {
        setUser(firebaseUser);
        setRole(null);
        setBusinessId(null);
        setStatus("loading");
        return;
      }

      const cached = readAuthCache(firebaseUser.uid);
      setUser(firebaseUser);
      if (cached) {
        setRole(cached.role);
        setBusinessId(cached.businessId);
        setStatus("authenticated");
      } else {
        setStatus("loading");
      }

      const applyResolved = async () => {
        try {
          const resolved = await resolveAuthRole(firebaseUser);
          if (!canAccessWebApp(resolved.role)) {
            clearAuthCache();
            await signOut(auth);
            await waitForAuthSignedOut();
            setUser(null);
            setRole(null);
            setBusinessId(null);
            setStatus("unauthenticated");
            return;
          }
          if (!(await ensureBusinessOwnerCanAccess(resolved))) {
            clearAuthCache();
            await signOut(auth);
            await waitForAuthSignedOut();
            setUser(null);
            setRole(null);
            setBusinessId(null);
            setStatus("unauthenticated");
            return;
          }
          writeAuthCache(
            firebaseUser.uid,
            resolved.role,
            resolved.businessId,
          );
          setRole(resolved.role);
          setBusinessId(resolved.businessId);
          setStatus("authenticated");
        } catch {
          clearAuthCache();
          await signOut(auth);
          await waitForAuthSignedOut();
          setUser(null);
          setRole(null);
          setBusinessId(null);
          setStatus("unauthenticated");
        }
      };

      if (cached) {
        void applyResolved();
      } else {
        await applyResolved();
      }
    });

    return () => unsubscribe();
  }, []);

  const login = useCallback(async (
    email: string,
    password: string,
    options?: { skipRedirect?: boolean; redirectTo?: string; remember?: boolean },
  ) => {
    clearAuthCache();
    setUser(null);
    setRole(null);
    setBusinessId(null);
    setStatus("loading");
    loginInProgressRef.current = true;

    try {
      // Firebase defaults to local persistence, which outlives the browser
      // session. "Keep me signed in" has to actually choose between the two, or
      // declining it on a shared workshop machine changes nothing.
      await setPersistence(
        auth,
        options?.remember === false
          ? browserSessionPersistence
          : browserLocalPersistence,
      );

      const credential = await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password
      );
      await credential.user.getIdToken(true);

      const resolved = await resolveAuthRole(credential.user);
      if (!canAccessWebApp(resolved.role)) {
        await signOut(auth);
        await waitForAuthSignedOut();
        setUser(null);
        setRole(null);
        setBusinessId(null);
        setStatus("unauthenticated");
        if (resolved.role === "staff") {
          throw new Error("STAFF_WEB_LOGIN_DISABLED");
        }
        if (resolved.blocked === "verify_email") throw new Error("ACCOUNT_NOT_VERIFIED");
        if (resolved.blocked === "finish_setup") throw new Error("SETUP_NOT_FINISHED");
        throw new Error("UNAUTHORIZED");
      }
      if (!(await ensureBusinessOwnerCanAccess(resolved))) {
        await signOut(auth);
        await waitForAuthSignedOut();
        setUser(null);
        setRole(null);
        setBusinessId(null);
        setStatus("unauthenticated");
        throw new Error("BUSINESS_SUSPENDED");
      }

      writeAuthCache(
        credential.user.uid,
        resolved.role,
        resolved.businessId,
      );
      setUser(credential.user);
      setRole(resolved.role);
      setBusinessId(resolved.businessId);
      setStatus("authenticated");
      if (resolved.role === "business_owner") {
        const token = await credential.user.getIdToken();
        void postSessionAudit(token, "login");
      }
      if (!options?.skipRedirect) {
        router.replace(options?.redirectTo ?? "/dashboard");
      }
    } catch (error) {
      if (!auth.currentUser) {
        setUser(null);
        setRole(null);
        setBusinessId(null);
        setStatus("unauthenticated");
      }
      throw error;
    } finally {
      loginInProgressRef.current = false;
    }
  }, [router]);

  const logout = useCallback(async () => {
    const currentUser = userRef.current;
    if (role === "business_owner" && currentUser) {
      const token = await currentUser.getIdToken();
      await postSessionAudit(token, "logout");
    }
    clearAuthCache();
    await signOut(auth);
    await waitForAuthSignedOut();
    setUser(null);
    setRole(null);
    setBusinessId(null);
    setStatus("unauthenticated");
    // Everything this device cached for the user goes with the session. Leaving
    // via a full page load rather than router.replace is required, not a style
    // choice: clearing Firestore's cache terminates the client, so the next
    // page has to start from a fresh one.
    await clearLocalCaches();
    window.location.replace("/login");
  }, [role]);

  const value = useMemo(
    () => ({ status, user, role, businessId, login, logout }),
    [status, user, role, businessId, login, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}
