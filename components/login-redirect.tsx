"use client";

import { useAuth } from "@/lib/auth/auth-context";
import { loginReturnPath } from "@/lib/auth/return-path";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function LoginRedirect() {
  const { status, role } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (
      status === "authenticated" &&
      (role === "business_owner" || role === "super_admin")
    ) {
      router.replace(loginReturnPath(window.location.search) ?? "/dashboard");
    }
  }, [status, role, router]);

  return null;
}
