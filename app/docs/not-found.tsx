import Link from "next/link";
import { BookOpen, ChevronLeft } from "lucide-react";

export default function DocsNotFound() {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center px-6 py-20 text-center">
      <span className="inline-flex size-10 items-center justify-center rounded-xl border border-white/[0.09] bg-[#14161b] text-[#9ea6b4]">
        <BookOpen className="size-4 stroke-[1.6]" />
      </span>
      <h1 className="mt-5 text-[24px] font-medium tracking-[-0.02em] text-[#dde1e8]">
        Documentation page not found
      </h1>
      <p className="mt-2 text-[14px] text-[#8b93a1]">
        This guide does not exist in the current catalog. Browse the full documentation hub to find the page you need.
      </p>
      <Link
        href="/docs"
        className="mt-6 inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#cfd4dc] px-4 text-[13px] font-medium text-[#111317] transition-colors hover:bg-[#dfe3e9]"
      >
        <ChevronLeft className="size-4 stroke-[1.7]" />
        <span>Back to Docs Hub</span>
      </Link>
    </div>
  );
}