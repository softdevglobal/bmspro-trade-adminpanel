import type { Metadata } from "next";
import { BusinessOwnerGuard } from "@/components/business-owner-guard";
import { TechSupportBoard } from "@/components/tech-support-board";

export const metadata: Metadata = { title: "Tech support - BMS Pro Trade" };

export default function TechSupportPage() {
  return (
    <BusinessOwnerGuard>
      <TechSupportBoard />
    </BusinessOwnerGuard>
  );
}
