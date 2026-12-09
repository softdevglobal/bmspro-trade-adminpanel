import { BusinessOwnerGuard } from "@/components/business-owner-guard";
import { OwnerAiPackagesBoard } from "@/components/owner-ai-packages-board";
export const metadata = { title: "AI Packages - BMS Pro Trade" };
export default function Page() { return <BusinessOwnerGuard><OwnerAiPackagesBoard /></BusinessOwnerGuard>; }
