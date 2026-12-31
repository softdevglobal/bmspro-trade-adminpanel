import type { Metadata } from "next";

import { CareCatalogueBoard } from "@/components/care-funding/care-catalogue-board";
import { SuperAdminGuard } from "@/components/super-admin-guard";

export const metadata: Metadata = { title: "Care catalogues - BMS Pro Trade" };

export default function CareCataloguePage() {
  return <SuperAdminGuard><CareCatalogueBoard /></SuperAdminGuard>;
}
