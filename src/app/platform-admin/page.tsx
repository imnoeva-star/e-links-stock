import type { Metadata } from "next";
import { PlatformAdminPortal } from "@/components/platform-console";

export const metadata: Metadata = {
  title: "Console d’administration | E-Links",
  robots: { index: false, follow: false },
};

export default function PlatformAdminPage() {
  return <PlatformAdminPortal />;
}
