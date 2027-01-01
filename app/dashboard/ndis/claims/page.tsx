import type { Metadata } from "next";

import { NdisClaimsBoard } from "@/components/ndis/ndis-claims-board";

export const metadata: Metadata = { title: "NDIS claims - BMS Pro Trade" };

export default function NdisClaimsPage() {
  return <div className="mx-auto w-full max-w-6xl"><NdisClaimsBoard /></div>;
}
