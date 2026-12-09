import { PackagesBoard } from "@/components/packages-board";
import { SuperAdminGuard } from "@/components/super-admin-guard";
export const metadata = { title: "AI Packages - BMS Pro Trade" };
export default function AiPackagesPage() { return <SuperAdminGuard><PackagesBoard initialTab="ai" /></SuperAdminGuard>; }
