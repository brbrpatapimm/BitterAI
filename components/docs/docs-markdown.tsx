"use client";

import * as React from "react";
import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { Check, Copy, Link2 } from "lucide-react";

const GRAPHITE_PRISM_THEME: PrismTheme = {
  plain: {
    color: "#c8ced8",
    backgroundColor: "transparent",
  },
  styles: [
    {
      types: ["comment", "prolog", "doctype", "cdata"],
      style: { color: "#68707d", fontStyle: "italic" },
    },
    {
      types: ["punctuation", "operator"],
      style: { color: "#8c94a3" },
    },
    {
      types: ["keyword", "builtin", "tag", "boolean"],
      style: { color: "#d6dbe2" },
    },
    {
      types: ["string", "char", "attr-value", "regex"],
      style: { color: "#9eb8a6" },
    },
    {
      types: ["number", "constant", "symbol"],
      style: { color: "#b6bfd0" },
    },
    {
      types: ["function", "class-name"],
      style: { color: "#b8c3d4" },
    },
    {
      types: ["property", "attr-name", "variable"],
      style: { color: "#a5aebc" },
    },
  ],
};

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function stripInlineLocal(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyLocal(text: string): string {
  const cleaned = stripInlineLocal(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return cleaned || "section";
}

/**
 * Pure line-number-to-heading-id map computed once per markdown string.
 * Prevents SSR/hydration/StrictMode ID drift without mutating render state.
 */
function buildHeadingLineMap(markdown: string): Map<number, string> {
  const lines = markdown.split("\n");
  const seen = new Map<string, number>();
  const lineToId = new Map<number, string>();
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) activeFence = marker;
      else if (activeFence === marker) activeFence = null;
      continue;
    }
    if (activeFence) continue;

    const match = line.match(/^(#{2,3})\s+(.+?)\s*#*$/);
    if (!match) continue;
    const base = slugifyLocal(match[2]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    lineToId.set(i + 1, count === 0 ? base : `${base}-${count}`);
  }

  return lineToId;
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = React.useState(false);

  return (
    <div className="my-5 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#111318]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#14171d] px-3.5 py-2 text-[11px]">
        <span className="font-mono lowercase text-[#7e8694]">
          {language || "text"}
        </span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }}
          className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#181b22] px-2 py-0.5 text-[11px] text-[#a6adb9] transition-colors hover:border-white/[0.15] hover:text-[#dce0e7]"
        >
          {copied ? (
            <>
              <Check className="size-3 stroke-[1.7] text-[#8ab498]" />
              <span className="text-[#8ab498]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3 stroke-[1.6]" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto p-4 font-mono text-[12px] leading-[1.68]">
        <Highlight
          theme={GRAPHITE_PRISM_THEME}
          code={code}
          language={language || "text"}
        >
          {({ tokens, getLineProps, getTokenProps }) => (
            <pre className="m-0 bg-transparent p-0">
              {tokens.map((line, i) => (
                <div key={i} {...getLineProps({ line })}>
                  {line.map((token, key) => (
                    <span key={key} {...getTokenProps({ token })} />
                  ))}
                </div>
              ))}
            </pre>
          )}
        </Highlight>
      </div>
    </div>
  );
}

export function DocsMarkdown({ content }: { content: string }) {
  const components = React.useMemo<Components>(() => {
    const lineToId = buildHeadingLineMap(content);
    const resolveId = (
      line: number | undefined,
      children: React.ReactNode
    ) => {
      if (typeof line === "number") {
        const mapped = lineToId.get(line);
        if (mapped) return mapped;
      }
      return slugifyLocal(extractText(children));
    };

    return {
      h1: ({ children }) => (
        <h1 className="mb-3 text-[28px] leading-[1.15] font-medium tracking-[-0.028em] text-[#dde1e8] sm:text-[32px]">
          {children}
        </h1>
      ),
      h2: ({ node, children }) => {
        const id = resolveId(node?.position?.start?.line, children);
        return (
          <h2
            id={id}
            className="group mt-10 mb-3 flex scroll-mt-20 items-center gap-2 border-b border-white/[0.06] pb-2 text-[20px] leading-[1.25] font-medium tracking-[-0.02em] text-[#d6dbe2]"
          >
            <span>{children}</span>
            <a
              href={`#${id}`}
              aria-label={`Link to ${extractText(children)}`}
              className="opacity-0 transition-opacity group-hover:opacity-100"
            >
              <Link2 className="size-3.5 stroke-[1.6] text-[#6d7584] hover:text-[#c7cdd6]" />
            </a>
          </h2>
        );
      },
      h3: ({ node, children }) => {
        const id = resolveId(node?.position?.start?.line, children);
        return (
          <h3
            id={id}
            className="group mt-7 mb-2.5 flex scroll-mt-20 items-center gap-2 text-[16px] leading-[1.35] font-medium tracking-[-0.015em] text-[#cfd4dc]"
          >
            <span>{children}</span>
            <a
              href={`#${id}`}
              aria-label={`Link to ${extractText(children)}`}
              className="opacity-0 transition-opacity group-hover:opacity-100"
            >
              <Link2 className="size-3.5 stroke-[1.6] text-[#6d7584] hover:text-[#c7cdd6]" />
            </a>
          </h3>
        );
      },
      h4: ({ children }) => (
        <h4 className="mt-5 mb-2 text-[14px] font-medium text-[#c8cdd6]">
          {children}
        </h4>
      ),
      p: ({ children }) => (
        <p className="my-3.5 text-[14px] leading-[23px] text-[#9aa1ae]">
          {children}
        </p>
      ),
      ul: ({ children }) => (
        <ul className="my-3.5 list-disc space-y-1.5 pl-5 text-[14px] leading-[22px] text-[#9aa1ae] marker:text-[#5c6472]">
          {children}
        </ul>
      ),
      ol: ({ children }) => (
        <ol className="my-3.5 list-decimal space-y-1.5 pl-5 text-[14px] leading-[22px] text-[#9aa1ae] marker:text-[#6f7785]">
          {children}
        </ol>
      ),
      li: ({ children }) => <li className="pl-1">{children}</li>,
      strong: ({ children }) => (
        <strong className="font-medium text-[#cfd4dc]">{children}</strong>
      ),
      blockquote: ({ children }) => (
        <blockquote className="my-5 rounded-r-lg border-l-2 border-[#6e7787] bg-[#13161b] px-4 py-2.5 text-[13.5px] leading-[22px] text-[#a5adb9] [&>p]:my-1.5">
          {children}
        </blockquote>
      ),
      hr: () => <hr className="my-8 border-white/[0.07]" />,
      a: ({ href, children }) => {
        const url = href ?? "#";
        const isInternal = url.startsWith("/") || url.startsWith("#");
        if (isInternal) {
          return (
            <Link
              href={url}
              className="font-medium text-[#c7cdd6] underline decoration-white/25 underline-offset-4 transition-colors hover:text-[#e3e7ee] hover:decoration-white/50"
            >
              {children}
            </Link>
          );
        }
        return (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[#c7cdd6] underline decoration-white/25 underline-offset-4 transition-colors hover:text-[#e3e7ee] hover:decoration-white/50"
          >
            {children}
          </a>
        );
      },
      code: ({ className, children }) => {
        const match = /language-([\w-]+)/.exec(className || "");
        const raw = String(children).replace(/\n$/, "");
        if (match || raw.includes("\n")) {
          return <CodeBlock code={raw} language={match?.[1] || "text"} />;
        }
        return (
          <code className="rounded border border-white/[0.08] bg-[#161920] px-1.5 py-0.5 font-mono text-[12px] text-[#c7cdd6]">
            {children}
          </code>
        );
      },
      pre: ({ children }) => <>{children}</>,
      table: ({ children }) => (
        <div className="my-5 overflow-x-auto rounded-xl border border-white/[0.08] bg-[#111318]">
          <table className="w-full min-w-[440px] border-collapse text-left text-[12.5px]">
            {children}
          </table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className="border-b border-white/[0.07] bg-[#14171d] text-[11.5px] text-[#9ea6b4]">
          {children}
        </thead>
      ),
      tbody: ({ children }) => (
        <tbody className="divide-y divide-white/[0.05] text-[#9ea6b3]">
          {children}
        </tbody>
      ),
      th: ({ children }) => (
        <th className="px-4 py-2.5 font-medium">{children}</th>
      ),
      td: ({ children }) => (
        <td className="px-4 py-2.5 align-top">{children}</td>
      ),
    };
  }, [content]);

  return (
    <article className="min-w-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </article>
  );
}