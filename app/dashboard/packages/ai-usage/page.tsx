import { AiUsageBoard } from "@/components/ai-usage-board";
import { SuperAdminGuard } from "@/components/super-admin-guard";
export const metadata = { title: "AI Time Usage - BMS Pro Trade" };
export default function Page() { return <SuperAdminGuard><AiUsageBoard admin /></SuperAdminGuard>; }
