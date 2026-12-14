import { NdisSetupBoard } from "@/components/ndis/ndis-setup-board";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "NDIS setup - BMS Pro Trade" };

/**
 * Owners run NDIS setup here; staff see read-only status (the API redacts
 * pairing details and blocks every change for non-owners).
 */
export default function NdisSetupPage() {
  return (
    <div className="mx-auto w-full max-w-6xl">
      <NdisSetupBoard />
    </div>
  );
}
