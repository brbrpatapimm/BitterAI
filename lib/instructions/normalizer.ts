export type ClauseSpeechAct =
  | "directive"
  | "meta_quote"
  | "question"
  | "double_negative_positive";

export interface NormalizationTransform {
  from: string;
  to: string;
  index: number;
}

export interface NormalizedDirectiveResult {
  original: string;
  analysisText: string;
  protectedSpans: string[];
  transforms: NormalizationTransform[];
}

const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const URL_RE = /https?:\/\/[^\s<>)"']+/gi;
const PATH_LIKE_RE =
  /(?:["'](?:\.?[\\/])?(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+(?:\.[a-zA-Z0-9]{1,10}|[\\/])["']|(?<![\p{L}\p{N}_./\\-])(?:\.?[\\/])?(?:[\p{L}\p{N}_.-]+[\\/])+[\p{L}\p{N}_.-]+(?:\.[a-zA-Z0-9]{1,10}|[\\/])?(?![\p{L}\p{N}_/\\-])|(?<![\p{L}\p{N}_./\\-])[\p{L}\p{N}_.-]+\.[a-zA-Z0-9]{1,10}(?![\p{L}\p{N}_/\\-]))/gu;

const META_QUOTE_RE =
  /^\s*(?:jelaskan(?:\s+arti|\s+maksud)?\s+(?:kalimat|teks|frasa|aturan|pesan)?|arti\s+(?:kalimat|frasa)|cetak\s+literal\s*:?|tulis\s+literal\s*:?|print\s+literal(?:ly)?\s*:?|output\s+literal(?:ly)?\s*:?|quote\s*:?|contoh\s*:?|example\s*:?|explain\s+(?:the\s+)?(?:meaning\s+of|sentence|phrase|quote)|what\s+does\s+.+\s+mean)/i;

const LITERAL_QUOTED_PHRASE_RE = /["“”][^"“”\n]{6,}["“”]/;

const QUESTION_RE =
  /(?:\?\s*$|^\s*(?:bolehkah|boleh\s+(?:saya|aku|kita)|gimana\s+kalau|bagaimana\s+(?:jika|kalau)|apakah\s+(?:boleh|bisa)|can\s+i|may\s+i|could\s+we|what\s+if\s+(?:we|i)|should\s+(?:we|i))\b)/i;

const DOUBLE_NEGATIVE_POSITIVE_RE =
  /\b(?:jangan\s+(?:pernah\s+)?lupa|jgn\s+lupa|do\s+not\s+forget|don't\s+forget|never\s+forget)(?![^.?!;\n]{0,80}\b(?:tidak|jangan|dilarang|tanpa|not\s+to|never\s+to|do\s+not|don't|never|without)\b)(?:\s+(?:[^.,;!?\n]{0,60}\s+)?(?:untuk|buat|to)\s+|\s+)(?:edit|ubah|update|fix|perbaiki|tulis|write|buat|create|hapus|delete|cek|check|run|jalankan|test|tes|pakai|gunakan|use|apply|terapkan|push|commit|review)\b/i;

const INFORMAL_WORD_REPLACEMENTS: Array<{ re: RegExp; to: string }> = [
  { re: /\b(?:nggak|gak|ga|gk|nda|ndak|tak)\b/gi, to: "tidak" },
  { re: /\bjgn\b/gi, to: "jangan" },
  { re: /\bblm\b/gi, to: "belum" },
  { re: /\baja\b/gi, to: "saja" },
  { re: /\bpake\b/gi, to: "pakai" },
  { re: /\briview\b/gi, to: "review" },
  { re: /\breviu\b/gi, to: "review" },
  { re: /\bdiutak[- ]atik\b/gi, to: "diubah" },
  { re: /\butak[- ]atik\b/gi, to: "ubah" },
  { re: /\bngepush\b/gi, to: "push" },
  { re: /\bnge[- ]?edit\b/gi, to: "edit" },
  { re: /\bngubah\b/gi, to: "ubah" },
  { re: /\bngedit\b/gi, to: "edit" },
  { re: /\bketimpa\b/gi, to: "overwrite" },
  { re: /\bdgn\b/gi, to: "dengan" },
  { re: /\bskrg\b/gi, to: "sekarang" },
  { re: /\butk\b/gi, to: "untuk" },
  { re: /\byg\b/gi, to: "yang" },
  { re: /\bsampe\b/gi, to: "sampai" },
  { re: /\btdk\b/gi, to: "tidak" },
  { re: /\bdl\b/gi, to: "dulu" },
  { re: /\bberkas\b/gi, to: "file" },
  { re: /\bmengubah\b/gi, to: "ubah" },
  { re: /\bmengedit\b/gi, to: "edit" },
  { re: /\bmenyentuh\b/gi, to: "sentuh" },
  { re: /\bmenulis\b/gi, to: "tulis" },
  { re: /\bmenghapus\b/gi, to: "hapus" },
  { re: /\bmembuat\b/gi, to: "buat" },
  { re: /\bmengutip\b/gi, to: "kutip" },
  { re: /\bmemasang\b/gi, to: "pasang" },
  { re: /\bmenginstal\b/gi, to: "instal" },
  { re: /\bmembuka\b/gi, to: "buka" },
  { re: /\bmengirim\b/gi, to: "kirim" },
  { re: /\bdiedit\b/gi, to: "edit" },
];

export function isInformalNormalizerEnabled(): boolean {
  return process.env.BITTER_INFORMAL_NORMALIZER !== "0";
}

export function isTemporaryOverrideClause(clause: string): boolean {
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return /\b(?:untuk\s+(?:demo|sesi|percakapan|chat|giliran|turn|kali)\s+ini\s+saja|khusus\s+(?:demo|sesi|percakapan|chat|turn)\s+ini|sementara\s+ini\s+saja|for\s+this\s+(?:demo|session|conversation|chat|turn)\s+only|just\s+for\s+(?:this\s+demo|now|this\s+turn))\b/i.test(
    norm
  );
}

export function isAmbiguousDeicticDirective(clause: string): boolean {
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return /\b(?:yang\s+itu|yang\s+tadi|file\s+itu|berkas\s+itu|that\s+one)\b/i.test(norm) &&
    /\b(?:biarkan|jangan|tidak\s+usah|ubah|edit|hapus|saja)\b/i.test(norm);
}

/**
 * Normalizes informal Indonesian/English directive wording on a separate analysis
 * copy while preserving code blocks, inline code, URLs, file paths, package names,
 * and the exact original user message intact.
 */
export function normalizeInformalDirectiveText(raw: string): NormalizedDirectiveResult {
  const original = raw || "";
  const protectedSpans: string[] = [];
  const stash = (match: string): string => {
    const idx = protectedSpans.length;
    protectedSpans.push(match);
    return `\uE000${idx}\uE001`;
  };

  let working = original
    .replace(FENCED_CODE_RE, stash)
    .replace(INLINE_CODE_RE, stash)
    .replace(URL_RE, stash)
    .replace(PATH_LIKE_RE, stash);

  const transforms: NormalizationTransform[] = [];
  for (const rule of INFORMAL_WORD_REPLACEMENTS) {
    working = working.replace(rule.re, (match, offset: number) => {
      if (match.toLowerCase() !== rule.to.toLowerCase()) {
        transforms.push({ from: match, to: rule.to, index: offset });
      }
      return rule.to;
    });
  }

  const analysisText = working.replace(/\uE000(\d+)\uE001/g, (_, idx: string) => {
    return protectedSpans[Number(idx)] ?? "";
  });

  return {
    original,
    analysisText,
    protectedSpans,
    transforms,
  };
}

/**
 * Classifies whether a clause is an actionable directive, a meta-quote/literal
 * example, a question (which never grants or revokes permission), or a double
 * negative that actually instructs a positive action (e.g., "Jangan lupa edit").
 */
export function classifyClauseSpeechAct(clause: string): ClauseSpeechAct {
  const trimmed = (clause || "").trim();
  if (!trimmed) return "directive";
  const norm = normalizeInformalDirectiveText(trimmed).analysisText;

  if (META_QUOTE_RE.test(norm)) return "meta_quote";
  if (
    LITERAL_QUOTED_PHRASE_RE.test(trimmed) &&
    /\b(?:kalimat|teks|frasa|quote|sentence|literal|arti|maksud|meaning)\b/i.test(norm)
  ) {
    return "meta_quote";
  }
  if (QUESTION_RE.test(norm)) return "question";
  if (DOUBLE_NEGATIVE_POSITIVE_RE.test(norm)) return "double_negative_positive";
  return "directive";
}

export function isInformalProhibitionClause(clause: string): boolean {
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  if (classifyClauseSpeechAct(clause) !== "directive") return false;

  // Exclude negated package/tool preference statements (handled as preference/correction, not edit lock)
  if (/\btidak\s+(?:usah|perlu)\s+pakai\s+(?:npm|pnpm|bun|yarn|jest|vitest|pytest)\b/i.test(norm)) {
    return false;
  }

  // Exclude deictic rejection of a chat option/output (e.g. "jangan yang ini deh", "not this one")
  // when no concrete file path or edit/push/deploy verb is present.
  const hasFileOrMutationVerb =
    /\b(?:edit|ubah|sentuh|touch|modify|tulis|write|overwrite|hapus|delete|push|deploy|publish|install|instal)\b/i.test(norm) ||
    /\.[a-z0-9]{1,8}\b/i.test(norm) ||
    /[\\/]/.test(norm);
  if (
    !hasFileOrMutationVerb &&
    /\b(?:jangan|bukan|not)\s+(?:yang\s+(?:ini|itu|tadi)|this\s+one|that\s+one)\b/i.test(norm)
  ) {
    return false;
  }

  return (
    /\b(?:do\s+not|don't|never|jangan|dilarang|must\s+not|forbidden)\b/i.test(norm) ||
    /\btidak\s+(?:usah|perlu|boleh)\s+(?:di)?(?:edit|ubah|sentuh|touch|modify|tulis|write|coding|ganti|hapus|delete|push|deploy|overwrite)\b/i.test(norm) ||
    /\bbelum\s+(?:usah|boleh|diizinkan)\s+(?:di)?(?:edit|ubah|sentuh|coding|tulis|write|push|deploy|hapus|delete|buat|create)\b/i.test(norm) ||
    /\b(?:not\s+allowed\s+to|cannot|do\s+not)\s+(?:edit|modify|write|delete|push|deploy)\b.{0,30}\byet\b/i.test(norm) ||
    /\bno\s+edits?\s+yet\b/i.test(norm) ||
    /\b(?:leave|biarkan)\s+.{1,120}\s+(?:untouched|tidak\s+diubah|apa\s+adanya)\b/i.test(norm) ||
    /\b(?:jangan\s+sampai|do\s+not\s+let|don't\s+let)\s+(?:.+?\s+)?(?:overwrite|tertimpa|diubah|terhapus)\b/i.test(norm) ||
    /\b(?:tanpa|without)\s+(?:edit|editing|mutasi|mutation|tulis|write|writing|perubahan|ubah|push|deploy|publish|commit|instal(?:asi)?|install(?:ing)?|jaringan|network|akses\s+luar)\b/i.test(norm)
  );
}

/**
 * True when a prohibition explicitly marks itself permanent so a later
 * implementation go-ahead may not lift it.
 */
export function isPermanentRestrictionClause(clause: string): boolean {
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return /\b(?:permanen|permanent|permanently|selamanya|forever|tetap\s+dilarang|sepanjang\s+sesi)\b/i.test(norm);
}

/**
 * True when a user clause explicitly grants a global edit or implementation
 * go-ahead (never matches prohibitions, questions, or meta-quotes).
 */
export function isImplementationGoAheadClause(clause: string): boolean {
  if (classifyClauseSpeechAct(clause) !== "directive") return false;
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  if (/\b(?:jangan|dilarang|belum|tidak|sampai|hingga|sebelum|do\s+not|don't|never|until|before|not\s+yet)\b/i.test(norm)) {
    return false;
  }
  return (
    /\b(?:sekarang|silakan|silahkan|mulai|langsung(?:\s+saja)?|ayo|gas)\s+(?:boleh\s+|bisa\s+|silakan\s+|lanjut\s+)?(?:edit|ubah|implementasi(?:kan)?|terapkan|perbaiki|audit\s+dan\s+perbaiki|kerjakan|coding|fix|commit)\b/i.test(norm) ||
    /\b(?:boleh|sudah\s+boleh|bebas)\s+(?:di)?(?:edit|ubah|implementasi(?:kan)?)\b/i.test(norm) ||
    /\b(?:now|please\s+now)\s+(?:go\s+ahead\s+and\s+|you\s+may\s+)?(?:implement|edit|modify|apply|fix|code|commit)\b/i.test(norm) ||
    /\b(?:go\s+ahead\s+and|you\s+may\s+now|you\s+can\s+now|allowed\s+to|proceed\s+(?:with|to))\s+(?:edit|modify|implement(?:ation)?|apply|fix|commit)\b/i.test(norm)
  );
}

export function isReadOnlyDirectiveClause(clause: string): boolean {
  if (classifyClauseSpeechAct(clause) !== "directive") return false;
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return (
    /\bcukup\s+(?:di)?baca(?:\s+saja)?\b/i.test(norm) ||
    /\b(?:cek|lihat|periksa|baca|review)\s+(?:[^.,;!?]{1,60}\s+)?(?:doang|saja|only)\b/i.test(norm) ||
    /\bread\s+.{0,80}\s+only\b/i.test(norm) ||
    /\b(?:please\s+)?review\s+only\b/i.test(norm) ||
    /\b(?:jangan|tidak\s+usah|tidak\s+perlu|belum\s+usah)\s+(?:di)?(?:coding|write|tulis|edit|ubah)\s*(?:apa\s+pun|dulu|saja)?\b/i.test(norm) &&
      /\b(?:review|cek|jelasin|jelaskan|analisis|analisa|audit|read|baca)\b/i.test(norm) ||
    /\btidak\s+perlu\s+diubah\s+dulu\b/i.test(norm) ||
    /\b(?:no[- ]?write|read[- ]?only)\b/i.test(norm)
  );
}

export function isExceptionAllowClause(clause: string): boolean {
  if (classifyClauseSpeechAct(clause) !== "directive") return false;
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return /^\s*(?:kecuali|except(?:\s+for)?)\b/i.test(norm) &&
    /\b(?:boleh|allow|allowed|may|bisa|dapat|ok|diperbolehkan)\b/i.test(norm);
}

export function isContinuationOnlyMessage(clause: string): boolean {
  const norm = normalizeInformalDirectiveText(clause).analysisText.replace(/[.!,\s]+/g, " ").trim().toLowerCase();
  return /^(?:lanjut|lanjutkan|gas|teruskan|continue|go ahead|proceed|ok|oke|ya|yes)$/.test(norm);
}

export function isPackageManagerPreferenceClause(clause: string): boolean {
  if (classifyClauseSpeechAct(clause) !== "directive") return false;
  const norm = normalizeInformalDirectiveText(clause).analysisText;
  return (
    /\b(?:pakai|gunakan|use|pilih|prefer|switch\s+to|ganti\s+ke|mulai\s+sekarang\s+(?:pakai|gunakan))\s+(?:pnpm|npm|bun|yarn)\b/i.test(norm) ||
    /\b(?:pnpm|npm|bun|yarn)\s+saja\b/i.test(norm) ||
    /\b(?:bukan|instead\s+of|not)\s+(?:pnpm|npm|bun|yarn)\b/i.test(norm)
  );
}
