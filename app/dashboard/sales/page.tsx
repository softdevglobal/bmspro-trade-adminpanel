import type { Metadata } from "next";
import { SuperAdminGuard } from "@/components/super-admin-guard";
import { TradeSalesBoard } from "@/components/trade-sales-board";

export const metadata: Metadata = { title: "Sales - BMS Pro Trade" };
export default function SalesPage() {
  return <SuperAdminGuard><TradeSalesBoard /></SuperAdminGuard>;
}
