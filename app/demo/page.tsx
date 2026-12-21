import type { Metadata } from "next";
import { Suspense } from "react";

import { DemoWorkspace } from "@/components/sales-demo/demo-workspace";

// A private practice page reached only from a link. It is kept out of search results.
export const metadata: Metadata = {
  title: "BMS Pro Trade demo",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function DemoPage() {
  return (
    <Suspense fallback={null}>
      <DemoWorkspace />
    </Suspense>
  );
}
