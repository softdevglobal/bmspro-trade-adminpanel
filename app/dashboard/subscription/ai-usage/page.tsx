import { AiUsageBoard } from "@/components/ai-usage-board";
import { BusinessOwnerGuard } from "@/components/business-owner-guard";
export const metadata = { title: "AI Time Usage - BMS Pro Trade" };
export default function Page() { return <BusinessOwnerGuard><AiUsageBoard /></BusinessOwnerGuard>; }
