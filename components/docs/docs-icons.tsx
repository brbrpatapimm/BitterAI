import {
  BookOpen,
  Cpu,
  GitBranch,
  Layers,
  Lock,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Wrench,
  type LucideProps,
} from "lucide-react";
import type { DocIconName } from "@/lib/docs/catalog";

const ICON_MAP: Record<DocIconName, React.ComponentType<LucideProps>> = {
  "book-open": BookOpen,
  layers: Layers,
  wrench: Wrench,
  lock: Lock,
  "terminal-square": TerminalSquare,
  cpu: Cpu,
  sparkles: Sparkles,
  "git-branch": GitBranch,
  "shield-check": ShieldCheck,
};

export function DocIcon({
  name,
  className,
}: {
  name: DocIconName;
  className?: string;
}) {
  const Icon = ICON_MAP[name];
  return <Icon className={className} />;
}