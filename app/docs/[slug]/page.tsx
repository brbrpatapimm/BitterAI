import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsReaderShell } from "@/components/docs/docs-reader-shell";
import {
  DOCS_CATALOG,
  getAdjacentDocs,
  getDocEntry,
} from "@/lib/docs/catalog";
import { loadDocBySlug } from "@/lib/docs/loader";

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS_CATALOG.map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const entry = getDocEntry(slug);
  if (!entry) {
    return { title: "Not found" };
  }
  return {
    title: entry.title,
    description: entry.description,
  };
}

export default async function DocDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const loaded = await loadDocBySlug(slug);
  if (!loaded) {
    notFound();
  }

  const { prev, next } = getAdjacentDocs(slug);

  return (
    <DocsReaderShell
      entry={loaded.entry}
      content={loaded.content}
      headings={loaded.headings}
      readMinutes={loaded.readMinutes}
      githubUrl={loaded.githubUrl}
      rawUrl={loaded.rawUrl}
      prev={prev}
      next={next}
    />
  );
}