"use client";

import { useAuth } from "@/lib/auth/auth-context";
import { ForgotPasswordModal } from "@/components/forgot-password-modal";
import { loginReturnPath } from "@/lib/auth/return-path";
import { SIGNUP_EMAIL_KEY } from "@/lib/onboarding/signup-draft";
import { useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";

type FirebaseAuthError = { code?: string; message?: string };

function describeAuthError(error: unknown): string {
  if (
    error instanceof Error &&
    error.message === "STAFF_WEB_LOGIN_DISABLED"
  ) {
    return "Staff accounts cannot sign in to this web app.";
  }

  if (error instanceof Error && error.message === "UNAUTHORIZED") {
    return "This account is not authorized. Use an owner or admin login.";
  }

  if (error instanceof Error && error.message === "ACCOUNT_NOT_VERIFIED") {
    return "Please verify your email first. Open the email we sent you and click the link, then sign in. No email? Use Forgot password to get a new one.";
  }

  if (error instanceof Error && error.message === "SETUP_NOT_FINISHED") {
    return "Your business setup is not finished yet. Open your setup link to carry on.";
  }

  if (error instanceof Error && error.message === "BUSINESS_SUSPENDED") {
    return "This business account has been suspended. Contact support for assistance.";
  }

  const code = (error as FirebaseAuthError).code;
  switch (code) {
    case "auth/invalid-email":
      return "That email address looks invalid.";
    case "auth/user-disabled":
      return "This account has been disabled. Contact support.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "Incorrect email or password.";
    case "auth/too-many-requests":
      return "Too many failed attempts. Please try again later.";
    case "auth/network-request-failed":
      return "Network error. Check your connection and try again.";
    default:
      return (error as FirebaseAuthError).message ?? "Something went wrong. Please try again.";
  }
}

export function LoginForm() {
  const { login } = useAuth();
  const formRef = useRef<HTMLFormElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  // Set by the sign-up form after it creates the account: "1", or "ndis" when NDIS was chosen.
  const created = useSearchParams().get("created");
  const emailRef = useRef<HTMLInputElement>(null);

  // The sign-up form leaves the new account's email for this tab only, so the person does not type it again.
  useEffect(() => {
    try {
      const email = window.sessionStorage.getItem(SIGNUP_EMAIL_KEY);
      window.sessionStorage.removeItem(SIGNUP_EMAIL_KEY);
      if (email && emailRef.current && !emailRef.current.value) emailRef.current.value = email;
    } catch {
      // Storage can be blocked (private browsing). The person types the email instead.
    }
  }, []);

  async function handleLogin(email: string, password: string, remember: boolean) {
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const redirectTo = loginReturnPath(window.location.search) ?? undefined;
      await login(email, password, { remember, redirectTo });
    } catch (error) {
      setErrorMessage(describeAuthError(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    const remember = formData.get("remember") === "on";
    void handleLogin(email, password, remember);
  }

  function submitFromEnter() {
    if (isSubmitting) return;
    formRef.current?.requestSubmit();
  }

  return (
    <>
    <form
      ref={formRef}
      className="flex flex-col gap-4"
      onSubmit={handleSubmit}
      noValidate
    >
      {created && !errorMessage && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2.5 font-body text-[13px] text-emerald-900">
          <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-emerald-600">
            mark_email_read
          </span>
          <span>
            <span className="font-semibold">Your account has been created.</span> We have sent you an email. Click the link in it to verify your account, then sign in here.
            {created === "ndis" ? " After signing in, open NDIS setup to confirm your services and connect CarePlus." : " After signing in, you can choose your subscription."}
          </span>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-start gap-2 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2.5 font-body text-[13px] text-on-error-container">
          <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-error">
            error
          </span>
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="email"
          className="font-body text-[13px] font-semibold tracking-wide text-on-surface-variant"
        >
          Email Address
        </label>
        <div className="relative">
          <span className="material-symbols-outlined pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[20px] text-outline">
            mail
          </span>
          <input
            ref={emailRef}
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder="admin@business.com"
            enterKeyHint="next"
            suppressHydrationWarning
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                const passwordInput = document.getElementById(
                  "password"
                ) as HTMLInputElement | null;
                if (passwordInput?.value.trim()) {
                  submitFromEnter();
                } else {
                  passwordInput?.focus();
                }
              }
            }}
            className="h-11 w-full rounded-lg border border-outline-variant bg-surface-container-low pl-12 pr-3 font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="password"
            className="font-body text-[13px] font-semibold tracking-wide text-on-surface-variant"
          >
            Password
          </label>
          <button
            type="button"
            onClick={() => setForgotOpen(true)}
            className="font-body text-[13px] font-semibold text-primary hover:text-primary/70 transition-colors"
          >
            Forgot password?
          </button>
        </div>
        <div className="relative">
          <span className="material-symbols-outlined pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[20px] text-outline">
            lock
          </span>
          <input
            id="password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            placeholder="Enter your password"
            enterKeyHint="go"
            suppressHydrationWarning
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitFromEnter();
              }
            }}
            className="h-11 w-full rounded-lg border border-outline-variant bg-surface-container-low pl-12 pr-11 font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
          />
          <button
            type="button"
            onClick={() => setShowPassword((current) => !current)}
            className="absolute right-2 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-outline hover:bg-surface-container hover:text-primary transition-colors"
            aria-label={showPassword ? "Hide password" : "Show password"}
          >
            <span className="material-symbols-outlined text-[18px]">
              {showPassword ? "visibility_off" : "visibility"}
            </span>
          </button>
        </div>
      </div>

      <label className="-mt-0.5 inline-flex cursor-pointer select-none items-center gap-2">
        <input
          type="checkbox"
          name="remember"
          className="h-4 w-4 rounded border-outline-variant text-primary focus:ring-2 focus:ring-primary/20 focus:ring-offset-0"
        />
        <span className="font-body text-[13px] text-on-surface-variant">
          Keep me signed in on this device
        </span>
      </label>

      <button
        type="submit"
        disabled={isSubmitting}
        className="mt-1 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-6 font-body text-[14px] font-semibold tracking-wide text-on-primary shadow-md shadow-primary/20 transition-all hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70"
      >
        {isSubmitting ? (
          <>
            <span className="material-symbols-outlined animate-spin text-[18px]">
              progress_activity
            </span>
            Signing in...
          </>
        ) : (
          <>
            Sign In
            <span className="material-symbols-outlined text-[18px]">
              arrow_forward
            </span>
          </>
        )}
      </button>

      {/* On large screens these links sit in the blue panel; the panel is hidden on small ones. */}
      <p className="text-center font-body text-[13px] leading-relaxed text-on-surface-variant lg:hidden">
        By signing in you agree to our
        <br />
        <a
          href="/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block whitespace-nowrap py-1 font-medium text-primary underline underline-offset-2 hover:text-primary/80"
        >
          Terms of Service
        </a>{" "}
        and{" "}
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block whitespace-nowrap py-1 font-medium text-primary underline underline-offset-2 hover:text-primary/80"
        >
          Privacy Policy
        </a>
      </p>
    </form>

    <ForgotPasswordModal
      open={forgotOpen}
      onClose={() => setForgotOpen(false)}
    />
    </>
  );
}
