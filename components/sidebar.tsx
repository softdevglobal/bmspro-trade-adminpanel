"use client";

import { SignOutConfirmModal } from "@/components/sign-out-confirm-modal";
import { useAuth, type AuthRole } from "@/lib/auth/auth-context";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import { useEmailSending } from "@/lib/email-integration/client";
import { countPendingInspectionRequests } from "@/lib/inspection/request-counts";
import { useInspectionRequests } from "@/lib/inspection/use-inspection-requests";
import { useLeaveRequests } from "@/lib/leave/leave-requests-context";
import { useMissedCallsCount } from "@/lib/notifications/missed-calls-context";
import { useDueSalesFollowUps } from "@/lib/sales/use-due-follow-ups";
import { useSmsBalance } from "@/lib/sms/sms-balance-context";
import { useTenantSubscription } from "@/lib/subscription/tenant-subscription-context";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

function MissedCallsBadge({ expanded }: { expanded: boolean }) {
  const { unread } = useMissedCallsCount();
  if (!unread) return null;
  return (
    <span title="Unread missed calls" className={expanded ? "ml-auto shrink-0" : "absolute -right-1 -top-1"}>
      <span aria-hidden="true" className="block h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-on-background" />
      <span className="sr-only">, unread missed calls</span>
    </span>
  );
}

/** Today is /dashboard only — not parent of other /dashboard/* routes. */
function isNavItemActive(
  pathname: string,
  href: string,
  exact = false,
): boolean {
  if (href === "#") return false;
  if (href === "/dashboard") {
    return pathname === "/dashboard";
  }
  if (exact) {
    return pathname === href;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

type NavItem = {
  href: string;
  label: string;
  icon: string;
  exact?: boolean;
  superAdmin?: boolean;
  businessOwner?: boolean;
  /** When set, only these dashboard roles see the link. */
  roles?: Exclude<AuthRole, null>[];
  /** Hidden unless business-mailbox sending is enabled for this business. */
  requiresEmailSending?: boolean;
  children?: Array<{
    href: string;
    label: string;
    icon: string;
    superAdmin?: boolean;
    businessOwner?: boolean;
    requiresNdisClaims?: boolean;
    /** When true, only an exact path match counts as active (not sub-routes). */
    exact?: boolean;
  }>;
};

function filterNavChildren(
  children: NonNullable<NavItem["children"]>,
  role: AuthRole | null,
) {
  return children.filter((child) => {
    if (child.superAdmin && role !== "super_admin") return false;
    if (child.businessOwner && role !== "business_owner") return false;
    if (child.requiresNdisClaims && process.env.NEXT_PUBLIC_NDIS_CLAIMS_ENABLED !== "true") return false;
    return true;
  });
}

function isNavItemVisible(item: NavItem, role: AuthRole | null) {
  if (item.roles) {
    return role != null && item.roles.includes(role);
  }
  const childItems = item.children ?? [];
  if (childItems.length > 0) {
    return filterNavChildren(childItems, role).length > 0;
  }
  if (item.superAdmin && role !== "super_admin") return false;
  if (item.businessOwner && role !== "business_owner") return false;
  return true;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Today", icon: "calendar_today" },
  {
    href: "/dashboard/calendar",
    label: "Calendar",
    icon: "calendar_month",
    businessOwner: true,
  },
  {
    href: "/dashboard/requests",
    label: "Site inspections",
    icon: "event_available",
    businessOwner: true,
  },
  {
    href: "/dashboard/quotations",
    label: "Quotations",
    icon: "request_quote",
    businessOwner: true,
  },
  {
    href: "/dashboard/jobs",
    label: "Jobs",
    icon: "assignment",
    businessOwner: true,
  },
  {
    href: "/dashboard/invoices",
    label: "Invoices",
    icon: "receipt_long",
    businessOwner: true,
  },
  {
    href: "/dashboard/expenses",
    label: "Expenses",
    icon: "payments",
    businessOwner: true,
  },
  {
    href: "/dashboard/emails",
    label: "Emails",
    icon: "forward_to_inbox",
    businessOwner: true,
    requiresEmailSending: true,
  },
  { href: "/dashboard/services", label: "Services", icon: "settings_suggest" },
  {
    href: "/dashboard/team",
    label: "Team",
    icon: "groups",
    businessOwner: true,
    children: [
      {
        href: "/dashboard/team/management",
        label: "Team management",
        icon: "manage_accounts",
      },
      {
        href: "/dashboard/team/attendance",
        label: "Attendance",
        icon: "schedule",
      },
      {
        href: "/dashboard/team/leave-requests",
        label: "Leave requests",
        icon: "beach_access",
      },
    ],
  },
  {
    href: "/dashboard/customers",
    label: "Customers",
    icon: "group",
    businessOwner: true,
  },
  {
    href: "/dashboard/items",
    label: "Item list",
    icon: "inventory_2",
    businessOwner: true,
  },
  {
    href: "/dashboard/ai/knowledge",
    label: "AI knowledge",
    icon: "menu_book",
    businessOwner: true,
  },
  {
    href: "/dashboard/tech-support",
    label: "Tech support",
    icon: "build",
    businessOwner: true,
  },
  {
    href: "/dashboard/call-recordings",
    label: "Calls",
    icon: "record_voice_over",
    businessOwner: true,
  },
  {
    href: "/dashboard/sms",
    label: "SMS",
    icon: "sms",
    children: [
      {
        href: "/dashboard/sms",
        label: "SMS Credits",
        icon: "account_balance_wallet",
        businessOwner: true,
        exact: true,
      },
      {
        href: "/dashboard/sms/log",
        label: "SMS log",
        icon: "history",
        businessOwner: true,
      },
      {
        href: "/dashboard/sms/custom-messages",
        label: "Custom messages",
        icon: "campaign",
        businessOwner: true,
      },
      {
        href: "/dashboard/sms-packages",
        label: "SMS Packages",
        icon: "inventory_2",
        superAdmin: true,
        exact: true,
      },
      {
        href: "/dashboard/sms-packages/usage",
        label: "Usage & purchases",
        icon: "assignment",
        superAdmin: true,
      },
      {
        href: "/dashboard/sms-packages/log",
        label: "SMS log",
        icon: "history",
        superAdmin: true,
      },
    ],
  },
  {
    href: "/dashboard/subscription",
    label: "Packages",
    icon: "workspace_premium",
    businessOwner: true,
    children: [
      { href: "/dashboard/subscription", label: "Subscription", icon: "workspace_premium", businessOwner: true, exact: true },
      { href: "/dashboard/subscription/ai-packages", label: "AI packages", icon: "inventory_2", businessOwner: true },
      { href: "/dashboard/subscription/ai-usage", label: "AI time usage", icon: "timer", businessOwner: true },
    ],
  },
  {
    href: "/dashboard/tenants",
    label: "Tenants",
    icon: "domain",
    superAdmin: true,
  },
  {
    href: "/dashboard/sales",
    label: "Sales",
    icon: "handshake",
    superAdmin: true,
  },
  {
    href: "/dashboard/did-mappings",
    label: "DID mappings",
    icon: "phone_forwarded",
    superAdmin: true,
  },
  {
    href: "/dashboard/careplus",
    label: "CarePlus records",
    icon: "health_and_safety",
    superAdmin: true,
  },
  {
    href: "/dashboard/care-catalogue",
    label: "Care catalogues",
    icon: "price_check",
    superAdmin: true,
  },
  {
    href: "/dashboard/careplus-records",
    label: "CarePlus",
    icon: "health_and_safety",
    roles: ["business_owner"],
    children: [
      {
        href: "/dashboard/ndis",
        label: "NDIS setup",
        icon: "diversity_1",
        businessOwner: true,
        exact: true,
      },
      {
        href: "/dashboard/careplus-records",
        label: "CarePlus records",
        icon: "folder_open",
      },
      {
        href: "/dashboard/ndis/claims",
        label: "NDIS claims",
        icon: "receipt_long",
        businessOwner: true,
        requiresNdisClaims: true,
      },
    ],
  },
  {
    href: "/dashboard/packages",
    label: "Packages",
    icon: "inventory_2",
    children: [
      {
        href: "/dashboard/packages",
        label: "Software packages",
        icon: "workspace_premium",
        superAdmin: true,
        exact: true,
      },
      {
        href: "/dashboard/packages/ai",
        label: "AI packages",
        icon: "smart_toy",
        superAdmin: true,
      },
      {
        href: "/dashboard/packages/usage",
        label: "Usage & purchases",
        icon: "assignment",
        superAdmin: true,
      },
      {
        href: "/dashboard/packages/ai-usage",
        label: "AI time usage",
        icon: "timer",
        superAdmin: true,
      },
    ],
  },
  {
    href: "/dashboard/custom-messages",
    label: "Custom messages",
    icon: "campaign",
    superAdmin: true,
  },
  {
    href: "/dashboard/audit-log",
    label: "Audit logs",
    icon: "history",
    roles: ["super_admin", "business_owner", "staff"],
  },
  { href: "/dashboard/settings", label: "Settings", icon: "settings" },
];

type SidebarProps = {
  isExpanded: boolean;
  isMobileOpen: boolean;
  onToggleExpand: () => void;
  onCloseMobile: () => void;
};

export function Sidebar({
  isExpanded,
  isMobileOpen,
  onToggleExpand,
  onCloseMobile,
}: SidebarProps) {
  const pathname = usePathname();
  const { user, logout, role, businessId } = useAuth();
  const { enabled: emailSendingEnabled } = useEmailSending({
    skip: role !== "business_owner",
  });
  const business = useBusinessProfile();
  const { requests } = useInspectionRequests();
  const pendingRequestCount = useMemo(
    () => countPendingInspectionRequests(requests),
    [requests],
  );
  const { pendingCount: pendingLeaveCount } = useLeaveRequests();
  const dueSalesFollowUps = useDueSalesFollowUps(role === "super_admin");
  const { balance: smsBalance, remaining: smsRemaining, isLow: smsIsLow } =
    useSmsBalance();
  const { accessBlocked: subscriptionAccessBlocked } = useTenantSubscription();
  const brandName = business?.businessName?.trim() || "BMS Pro Trade";
  const brandLogo =
    role === "business_owner" ? (business?.logoUrl ?? null) : null;

  const roleLabel =
    role === "super_admin"
      ? "Super Admin"
      : role === "business_owner"
        ? "Business Owner"
        : role === "staff"
          ? "Staff"
          : "User";
  const [careplusConnectedBusinessId, setCareplusConnectedBusinessId] =
    useState<string | null>(null);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [openNavGroups, setOpenNavGroups] = useState<Record<string, boolean>>({});
  const [flyoutGroup, setFlyoutGroup] = useState<string | null>(null);

  useEffect(() => {
    if (role !== "business_owner" || !businessId || !user) {
      setCareplusConnectedBusinessId(null);
      return;
    }
    let active = true;
    let requestId = 0;
    const refreshConnection = () => {
      const currentRequest = ++requestId;
      void user
        .getIdToken()
        .then((token) =>
          fetch("/api/careplus/connection", {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          }),
        )
        .then(async (response) => (response.ok ? response.json() : null))
        .then((result) => {
          if (active && currentRequest === requestId) {
            setCareplusConnectedBusinessId(result?.connected === true ? businessId : null);
          }
        })
        .catch(() => {
          if (active && currentRequest === requestId) setCareplusConnectedBusinessId(null);
        });
    };
    refreshConnection();
    window.addEventListener("careplus-connection-changed", refreshConnection);
    window.addEventListener("focus", refreshConnection);
    return () => {
      active = false;
      window.removeEventListener("careplus-connection-changed", refreshConnection);
      window.removeEventListener("focus", refreshConnection);
    };
  }, [role, businessId, user, pathname]);
  const showLabels = isExpanded || isMobileOpen;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (pathname.startsWith("/dashboard/team")) {
        setOpenNavGroups((current) => current.Team ? current : { ...current, Team: true });
      }
      if (pathname.startsWith("/dashboard/sms") || pathname.startsWith("/dashboard/sms-packages")) {
        setOpenNavGroups((current) => current.SMS ? current : { ...current, SMS: true });
      }
      if (pathname.startsWith("/dashboard/packages") || pathname.startsWith("/dashboard/subscription")) {
        setOpenNavGroups((current) => current.Packages ? current : { ...current, Packages: true });
      }
      if (pathname.startsWith("/dashboard/careplus-records") || pathname.startsWith("/dashboard/ndis")) {
        setOpenNavGroups((current) => current.CarePlus ? current : { ...current, CarePlus: true });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    onCloseMobile();
    const timer = window.setTimeout(() => setFlyoutGroup(null), 0);
    return () => window.clearTimeout(timer);
  }, [pathname, onCloseMobile]);

  function isGroupOpen(label: string) {
    return openNavGroups[label] === true;
  }

  function toggleNavGroup(label: string) {
    setOpenNavGroups((current) => ({
      ...current,
      [label]: !current[label],
    }));
  }

  async function confirmSignOut() {
    setIsSigningOut(true);
    try {
      await logout();
    } finally {
      setIsSigningOut(false);
      setSignOutOpen(false);
    }
  }

  function navItemClass(isActive: boolean, isChild = false) {
    const padding = isChild ? "pl-9 pr-3" : "px-3";
    const base = `box-border flex h-10 min-h-10 max-h-10 w-full shrink-0 items-center justify-start gap-2.5 rounded-xl ${padding} text-left transition-[background-color,color,box-shadow] duration-300 ease-out`;
    if (showLabels) {
      return isActive
        ? `${base} bg-on-primary-fixed-variant text-primary-fixed-dim shadow-sm`
        : `${base} bg-transparent text-outline-variant hover:bg-on-secondary-fixed-variant/80 hover:text-surface-bright`;
    }
    return isActive
      ? "box-border flex h-11 min-h-11 max-h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-on-primary-fixed-variant text-primary-fixed-dim shadow-sm transition-[background-color,color,box-shadow] duration-300 ease-out"
      : "box-border flex h-11 min-h-11 max-h-11 w-11 shrink-0 items-center justify-center rounded-xl text-outline-variant transition-[background-color,color] duration-300 ease-out hover:bg-on-secondary-fixed-variant/80 hover:text-surface-bright";
  }

  function navIconClass(isActive: boolean, isChild = false) {
    return `material-symbols-outlined block shrink-0 ${
      isChild ? "text-[20px]" : "text-[22px]"
    } ${isActive ? "material-symbols-filled" : ""}`;
  }

  function navLabelClass(isChild = false) {
    return `min-w-0 flex-1 truncate font-body font-medium ${
      isChild ? "text-[13px]" : "text-[14px]"
    }`;
  }

  return (
    <>
      {/* Mobile backdrop */}
      <button
        type="button"
        aria-label="Close menu"
        onClick={onCloseMobile}
        className={`fixed inset-0 z-40 bg-on-background/60 backdrop-blur-sm transition-opacity lg:hidden ${
          isMobileOpen
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0"
        }`}
      />

      <aside
        className={`fixed left-0 top-0 z-50 flex h-full flex-col bg-on-background py-base text-inverse-on-surface transition-[width,transform] duration-300 ease-in-out ${
          isMobileOpen ? "translate-x-0" : "-translate-x-full"
        } lg:translate-x-0 ${
          showLabels ? "w-[240px]" : "w-sidebar-width"
        }`}
      >
        {/* Header: logo + expand toggle (desktop) */}
        <div
          className={`mb-4 mt-2 flex shrink-0 items-center px-3 ${
            showLabels ? "justify-between gap-2" : "justify-center"
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-container text-on-primary">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/bms_pro_blue.jpeg"
                alt={brandName}
                className="h-full w-full object-cover"
              />
            </div>
            {showLabels && (
              <span className="truncate font-display text-[15px] font-bold text-inverse-primary">
                {brandName}
              </span>
            )}
          </div>

          {showLabels && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-outline-variant hover:bg-on-secondary-fixed-variant lg:hidden"
              aria-label="Close menu"
            >
              <span className="material-symbols-outlined">close</span>
            </button>
          )}
        </div>

        <nav
          className={`sidebar-scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto [scrollbar-gutter:stable] ${
            showLabels ? "px-3" : "items-center px-2"
          }`}
        >
          {NAV_ITEMS.filter((item) => {
            if (role === "business_owner" && subscriptionAccessBlocked) {
              return item.href === "/dashboard/subscription";
            }
            if (
              item.href === "/dashboard/careplus-records" &&
              (!businessId || careplusConnectedBusinessId !== businessId)
            ) return false;
            if (item.requiresEmailSending && !emailSendingEnabled) return false;
            return isNavItemVisible(item, role);
          }).map((item) => {
            const childItems = filterNavChildren(item.children ?? [], role);
            const hasChildren = childItems.length > 0;
            const isActive = hasChildren
              ? false
              : isNavItemActive(pathname, item.href, item.exact);
            const groupOpen = hasChildren ? isGroupOpen(item.label) : false;
            const badgeCount =
              item.href === "/dashboard/requests"
                ? pendingRequestCount
                : item.href === "/dashboard/team"
                  ? pendingLeaveCount
                  : item.href === "/dashboard/sales"
                    ? dueSalesFollowUps
                    : 0;
            const showPendingBadge = badgeCount > 0;
            const isSmsNav =
              item.label === "SMS" && role === "business_owner";
            const showSmsLowWarning =
              isSmsNav && role === "business_owner" && smsIsLow;
            const showSmsCount =
              showSmsLowWarning &&
              smsBalance &&
              !smsBalance.isUnlimited &&
              smsRemaining !== null;
            const smsCountLabel =
              showSmsCount && smsRemaining !== null
                ? String(smsRemaining)
                : null;
            const showSmsLowDot = showSmsLowWarning;
            const showMissedCallsBadge = item.href === "/dashboard/call-recordings" && role === "business_owner" && user && businessId;

            const inner = (
              <>
                <span className="relative shrink-0">
                  <span className={navIconClass(isActive)}>{item.icon}</span>
                  {showMissedCallsBadge && !showLabels ? <MissedCallsBadge key={user.uid + ":" + businessId} expanded={false} /> : null}
                  {showSmsLowDot ? (
                    <span
                      className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-on-background"
                      aria-hidden
                    />
                  ) : null}
                  {showPendingBadge && !showLabels ? (
                    <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1 font-body text-[9px] font-bold text-white ring-2 ring-on-background">
                      {badgeCount > 9 ? "9+" : badgeCount}
                    </span>
                  ) : null}
                  {showSmsCount && !showLabels && smsCountLabel ? (
                    <span className="absolute -bottom-1.5 -right-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 font-body text-[9px] font-bold text-on-primary ring-2 ring-on-background">
                      {smsCountLabel}
                    </span>
                  ) : null}
                </span>
                {showLabels && (
                  <span className={navLabelClass()}>
                    {item.href === "/dashboard" && role === "super_admin"
                      ? "Overview"
                      : item.label}
                  </span>
                )}
                {showMissedCallsBadge && showLabels ? <MissedCallsBadge key={user.uid + ":" + businessId} expanded /> : null}
                {showPendingBadge && showLabels ? (
                  <span
                    className={`inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-amber-500 px-1.5 font-body text-[10px] font-bold tabular-nums text-white ${
                      hasChildren ? "mr-1" : "ml-auto"
                    }`}
                  >
                    {badgeCount > 99 ? "99+" : badgeCount}
                  </span>
                ) : null}
                {showSmsCount && showLabels && smsCountLabel ? (
                  <span className="ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-body text-[10px] font-bold tabular-nums text-on-primary">
                    {smsCountLabel}
                  </span>
                ) : null}
                {hasChildren && showLabels ? (
                  <span className="material-symbols-outlined ml-auto shrink-0 text-[22px] leading-none">
                    {groupOpen ? "expand_less" : "expand_more"}
                  </span>
                ) : null}
                {!showLabels && (
                  <span className="sr-only">
                    {item.href === "/dashboard" && role === "super_admin"
                      ? "Overview"
                      : item.label}
                    {showPendingBadge
                      ? item.href === "/dashboard/sales"
                        ? `, ${badgeCount} follow-up${badgeCount === 1 ? "" : "s"} due`
                        : `, ${badgeCount} pending${badgeCount === 1 ? "" : ""}`
                      : ""}
                    {showSmsLowDot ? ", low SMS balance" : ""}
                    {showSmsCount && smsCountLabel
                      ? `, ${smsCountLabel} SMS remaining`
                      : ""}
                  </span>
                )}
              </>
            );

            const className = navItemClass(isActive);

            if (item.href === "#") {
              return (
                <span
                  key={item.label}
                  title={`${item.label} (coming soon)`}
                  className={`${className} cursor-not-allowed opacity-40`}
                >
                  {inner}
                </span>
              );
            }

            if (hasChildren) {
              const childLinks = childItems.map((child) => {
                const childActive = isNavItemActive(
                  pathname,
                  child.href,
                  child.exact === true,
                );
                return (
                  <Link
                    key={child.href}
                    href={child.href}
                    title={child.label}
                    onClick={() => {
                      onCloseMobile();
                      setFlyoutGroup(null);
                    }}
                    className={navItemClass(childActive, true)}
                  >
                    <span className={navIconClass(childActive, true)}>
                      {child.icon}
                    </span>
                    <span className={navLabelClass(true)}>{child.label}</span>
                    {child.href === "/dashboard/team/leave-requests" &&
                    pendingLeaveCount > 0 ? (
                      <span className="ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-amber-500 px-1.5 font-body text-[10px] font-bold tabular-nums text-white">
                        {pendingLeaveCount > 99 ? "99+" : pendingLeaveCount}
                      </span>
                    ) : null}
                    {child.href === "/dashboard/sms" && showSmsCount ? (
                      <span className="ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-body text-[10px] font-bold tabular-nums text-on-primary">
                        {smsCountLabel}
                      </span>
                    ) : null}
                  </Link>
                );
              });

              return (
                <div key={item.label} className="relative flex flex-col gap-0.5">
                  <button
                    type="button"
                    title={item.label}
                    aria-expanded={groupOpen || flyoutGroup === item.label}
                    onClick={() => {
                      if (showLabels) {
                        toggleNavGroup(item.label);
                        return;
                      }
                      setFlyoutGroup((current) =>
                        current === item.label ? null : item.label,
                      );
                    }}
                    className={`${className} m-0 cursor-pointer border-0 font-inherit leading-none outline-none focus-visible:ring-2 focus-visible:ring-primary/30`}
                  >
                    {inner}
                  </button>

                  {showLabels && groupOpen ? (
                    <div className="ml-1 flex flex-col gap-0.5 border-l border-on-secondary-fixed-variant/30 pl-1">
                      {childLinks}
                    </div>
                  ) : null}

                  {!showLabels && flyoutGroup === item.label ? (
                    <>
                      <button
                        type="button"
                        aria-label={`Close ${item.label} menu`}
                        className="fixed inset-0 z-40 lg:hidden"
                        onClick={() => setFlyoutGroup(null)}
                      />
                      <div className="absolute left-full top-0 z-50 ml-2 min-w-[210px] rounded-xl border border-on-secondary-fixed-variant/30 bg-on-background py-2 shadow-xl">
                        <p className="px-4 pb-2 font-body text-[11px] font-bold uppercase tracking-wider text-outline-variant">
                          {item.label}
                        </p>
                        {childItems.map((child) => {
                          const childActive = isNavItemActive(
                            pathname,
                            child.href,
                            child.exact === true,
                          );
                          return (
                            <Link
                              key={child.href}
                              href={child.href}
                              title={child.label}
                              onClick={() => {
                                onCloseMobile();
                                setFlyoutGroup(null);
                              }}
                              className={navItemClass(childActive, true)}
                            >
                              <span className={navIconClass(childActive, true)}>
                                {child.icon}
                              </span>
                              <span className={navLabelClass(true)}>
                                {child.label}
                              </span>
                              {child.href ===
                                "/dashboard/team/leave-requests" &&
                              pendingLeaveCount > 0 ? (
                                <span className="ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-amber-500 px-1.5 font-body text-[10px] font-bold tabular-nums text-white">
                                  {pendingLeaveCount > 99
                                    ? "99+"
                                    : pendingLeaveCount}
                                </span>
                              ) : null}
                              {child.href === "/dashboard/sms" && showSmsCount ? (
                                <span className="ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-body text-[10px] font-bold tabular-nums text-on-primary">
                                  {smsCountLabel}
                                </span>
                              ) : null}
                            </Link>
                          );
                        })}
                      </div>
                    </>
                  ) : null}
                </div>
              );
            }

            return (
              <Link
                key={item.label}
                href={item.href}
                title={item.label}
                className={className}
                onClick={onCloseMobile}
              >
                {inner}
              </Link>
            );
          })}
        </nav>

        {/* Expand / collapse — desktop only */}
        <div className={`mb-2 px-3 ${showLabels ? "" : "flex justify-center"}`}>
          <button
            type="button"
            onClick={onToggleExpand}
            className={`hidden items-center gap-2 rounded-lg text-outline-variant transition-colors hover:bg-on-secondary-fixed-variant hover:text-surface-bright lg:flex ${
              showLabels
                ? "h-10 w-full justify-center px-3"
                : "h-10 w-10 justify-center"
            }`}
            aria-label={isExpanded ? "Collapse sidebar" : "Expand sidebar"}
            title={isExpanded ? "Collapse menu" : "Show menu names"}
          >
            <span className="material-symbols-outlined text-[22px]">
              {isExpanded ? "chevron_left" : "chevron_right"}
            </span>
            {showLabels && (
              <span className="font-body text-[13px] font-medium">
                Collapse 
              </span>
            )}
          </button>
        </div>

        <div
          className={`flex shrink-0 flex-col gap-1 border-t border-on-secondary-fixed-variant/30 pt-3 ${
            showLabels ? "px-3" : "items-center px-2"
          }`}
        >
          <button
            type="button"
            onClick={() => setSignOutOpen(true)}
            title="Sign out"
            className={
              showLabels
                ? "flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-outline-variant transition-[background-color,color] duration-300 ease-out hover:bg-on-secondary-fixed-variant/80 hover:text-surface-bright"
                : "flex h-11 w-11 items-center justify-center rounded-xl text-outline-variant transition-[background-color,color] duration-300 ease-out hover:bg-on-secondary-fixed-variant/80 hover:text-surface-bright"
            }
          >
            <span className="material-symbols-outlined shrink-0 text-[22px]">
              logout
            </span>
            {showLabels && (
              <span className="font-body text-[14px] font-medium">Sign out</span>
            )}
            {!showLabels && <span className="sr-only">Sign out</span>}
          </button>

          <div
            className={`flex items-center gap-3 ${showLabels ? "px-1 pb-2" : "pb-4"}`}
          >
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-outline-variant bg-primary-container font-body text-[14px] font-bold text-on-primary"
              title={brandLogo ? brandName : (user?.email ?? "Admin")}
            >
              {brandLogo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={brandLogo}
                  alt={brandName}
                  className="h-full w-full object-cover"
                />
              ) : (
                (user?.email?.[0] ?? "A").toUpperCase()
              )}
            </div>
            {showLabels && (
              <div className="min-w-0 flex-1">
                <p className="truncate font-body text-[13px] font-semibold text-inverse-on-surface">
                  {brandLogo ? brandName : roleLabel}
                </p>
                <p className="truncate font-body text-[11px] text-outline-variant">
                  {user?.email ?? ""}
                </p>
              </div>
            )}
          </div>
        </div>
      </aside>

      <SignOutConfirmModal
        open={signOutOpen}
        onCancel={() => setSignOutOpen(false)}
        onConfirm={() => void confirmSignOut()}
        isLoading={isSigningOut}
      />
    </>
  );
}
