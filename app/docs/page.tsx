import type { Metadata } from "next";
import { DocsPortalHub } from "@/components/docs/docs-portal-hub";
import { loadDocsSearchIndex } from "@/lib/docs/loader";

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "Browse Bitter AI guides, architecture overview, benchmark captures, harness invariants, privacy notes, and release history.",
};

export default async function DocsPage() {
  const records = await loadDocsSearchIndex();
  return <DocsPortalHub records={records} />;
}