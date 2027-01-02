import { DSML_CLOSE_PREFIX, DSML_PREFIX, type ParsedToolCall } from "./types";

function cleanXmlParamValue(raw: string): string {
  let s = raw;
  if (s.startsWith("\r\n")) s = s.slice(2);
  else if (s.startsWith("\n")) s = s.slice(1);
  if (s.endsWith("\r\n")) s = s.slice(0, -2);
  else if (s.endsWith("\n")) s = s.slice(0, -1);
  return !s.includes("\n") ? s.trim() : s;
}

/**
 * Parses JSON strictly first; if an LLM accidentally left a raw newline/tab inside a long
 * JSON string literal, escapes control characters strictly inside double-quoted strings and retries.
 */
export function parseLenientJson(raw: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    // Fall through to control-char sanitization inside JSON strings
  }
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
    } else if (ch === "\\") {
      out += ch;
      escaped = true;
    } else if (ch === '"') {
      out += ch;
      inString = false;
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else {
      out += ch;
    }
  }
  try {
    return { ok: true, value: JSON.parse(out) };
  } catch {
    return { ok: false, value: undefined };
  }
}

function tryCoerceJsonValue(val: string): unknown {
  const trimmed = val.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    const parsed = parseLenientJson(trimmed);
    return parsed.ok ? parsed.value : val;
  }
  return val;
}

const RAW_CODE_PARAM_KEYS = new Set([
  "content",
  "codecontent",
  "code_content",
  "file_content",
  "filecontent",
  "target",
  "targetcontent",
  "target_content",
  "old_string",
  "oldstring",
  "old_text",
  "oldtext",
  "old_str",
  "oldstr",
  "replacement",
  "replacementcontent",
  "replacement_content",
  "new_string",
  "newstring",
  "new_text",
  "newtext",
  "new_str",
  "newstr",
  "options",
  "edits",
  "replacementchunks",
  "replacement_chunks",
  "questions",
  "html",
  "code",
  "script",
  "calls",
]);

function decodeXmlParamEntities(key: string, val: string): string {
  if (RAW_CODE_PARAM_KEYS.has(key.toLowerCase())) return val;
  const trimmed = val.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return val;
  if (!/&(?:amp|lt|gt|quot|apos|#39|#x27);/i.test(val)) return val;
  return val
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'");
}

const STRIPPABLE_XML_WRAPPER_PARAM_KEYS = new Set([
  "content",
  "codecontent",
  "code_content",
  "file_content",
  "filecontent",
  "target",
  "targetcontent",
  "target_content",
  "old_string",
  "oldstring",
  "old_text",
  "oldtext",
  "old_str",
  "oldstr",
  "replacement",
  "replacementcontent",
  "replacement_content",
  "new_string",
  "newstring",
  "new_text",
  "newtext",
  "new_str",
  "newstr",
  "command",
  "commandline",
  "cmd",
]);

const TRAILING_CONTROL_CLOSERS = [
  "parameter",
  "function",
  "tool_call",
  "invoke",
  "function_calls",
  "calls",
] as const;

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripUnmatchedTrailingParamTag(key: string, val: string): string {
  const keyLower = key.toLowerCase();
  const wrapperTags: string[] = [];
  if (STRIPPABLE_XML_WRAPPER_PARAM_KEYS.has(keyLower)) {
    wrapperTags.push(key);
    if (keyLower !== key) wrapperTags.push(keyLower);
  }

  let cur = val;
  let changed = true;
  let iterations = 0;
  while (changed && iterations < 4) {
    changed = false;
    iterations += 1;
    // Wrapper parameter tags match case-sensitively so PascalCase JSX/MSBuild tags (e.g. `</Target>`) are never stripped
    for (const tag of wrapperTags) {
      const escaped = escapeRegexLiteral(tag);
      const trailingRe = new RegExp(`(?:(?:\\r?\\n)?[ \\t]*)?<\\/${escaped}\\s*>\\s*$`);
      if (!trailingRe.test(cur)) continue;
      const openRe = new RegExp(`<${escaped}\\b[^>]*>`);
      if (openRe.test(cur)) continue;
      cur = cur.replace(trailingRe, "");
      changed = true;
      break;
    }
    if (changed) continue;
    for (const tag of TRAILING_CONTROL_CLOSERS) {
      const escaped = escapeRegexLiteral(tag);
      const suffixPattern =
        tag === "parameter"
          ? "(?:[_-][a-zA-Z0-9_.-]+|\\s*=\\s*[\"']?[a-zA-Z0-9_.-]+[\"']?|\\s+name\\s*=\\s*(?:[\"'][^\"']+[\"']|[a-zA-Z0-9_.-]+))?"
          : "";
      const trailingRe = new RegExp(`(?:(?:\\r?\\n)?[ \\t]*)?<\\/${escaped}${suffixPattern}\\s*>\\s*$`, "i");
      if (!trailingRe.test(cur)) continue;
      const openRe = new RegExp(`<${escaped}\\b[^>]*>`, "i");
      if (openRe.test(cur)) continue;
      cur = cur.replace(trailingRe, "");
      changed = true;
      break;
    }
  }
  return cur;
}

function unwrapXmlValueEnvelope(raw: string): string {
  const trimmed = raw.trim();
  const m = /^<value\b[^>]*>([\s\S]*?)<\/value>$/i.exec(trimmed);
  if (!m) return raw;
  // Only unwrap when the outer <value>...</value> is a single wrapper envelope (no nested <value>)
  if (/<value\b/i.test(m[1])) return raw;
  return cleanXmlParamValue(m[1]);
}

function extractParamAttrValue(attrStr: string | undefined): string | null {
  if (!attrStr) return null;
  const m = /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrStr);
  if (!m) return null;
  return m[1] ?? m[2] ?? "";
}

function assignXmlParam(
  args: Record<string, unknown>,
  key: string,
  rawValue: string,
  forceString: boolean
): void {
  const unwrapped = unwrapXmlValueEnvelope(cleanXmlParamValue(rawValue));
  const cleanedRaw = stripUnmatchedTrailingParamTag(
    key,
    decodeXmlParamEntities(key, unwrapped)
  );
  const isPathKey = /^(?:path|file_?path|target_?file|filename|file)$/i.test(key);
  const cleaned = isPathKey
    ? cleanedRaw
        .replace(/^<\/?\s*value\b[^>]*>/i, "")
        .replace(/<\/?\s*(?:value|path|file_?path|target_?file|filename|file|start_line|end_line|content|target|replacement|parameter|function|invoke|tool_call)\b[\s\S]*$/i, "")
        .trim()
    : cleanedRaw;
  if (!cleaned && !forceString && rawValue === "") return;
  const keyLower = key.toLowerCase();
  args[key] =
    forceString || (RAW_CODE_PARAM_KEYS.has(keyLower) && keyLower !== "edits" && keyLower !== "options" && keyLower !== "questions" && keyLower !== "replacementchunks" && keyLower !== "replacement_chunks" && keyLower !== "calls")
      ? cleaned
      : tryCoerceJsonValue(cleaned);
}

const XML_PARAM_HEAD = "<(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?parameter";
const XML_PARAM_CLOSE =
  "<\\/(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?parameter(?:[_-][a-zA-Z0-9_.-]+|\\s*=\\s*[\"']?[a-zA-Z0-9_.-]+[\"']?|\\s+name\\s*=\\s*(?:[\"'][^\"']+[\"']|[a-zA-Z0-9_.-]+))?\\s*>";

function parseUnclosedRemainderParams(remainder: string, args: Record<string, unknown>): void {
  const openRe = new RegExp(
    `${XML_PARAM_HEAD}(?:\\s*=\\s*["']?([a-zA-Z0-9_.-]+)["']?|\\s+name\\s*=\\s*(?:["']([^"']+)["']|([a-zA-Z0-9_.-]+)))([^>]*)>`,
    "gi"
  );
  const opens: Array<{
    key: string;
    forceString: boolean;
    attrVal: string | null;
    selfClosing: boolean;
    valueStart: number;
    tagStart: number;
  }> = [];
  let om: RegExpExecArray | null;
  while ((om = openRe.exec(remainder)) !== null) {
    const key = (om[1] || om[2] || om[3] || "").trim();
    if (!key) continue;
    const attrs = om[4] || "";
    opens.push({
      key,
      forceString: /string\s*=\s*["']?true["']?/i.test(attrs),
      attrVal: extractParamAttrValue(attrs),
      selfClosing: /\/\s*$/.test(attrs),
      valueStart: openRe.lastIndex,
      tagStart: om.index,
    });
  }
    const trailingCloseRe = new RegExp(
      `(?:${XML_PARAM_CLOSE}|<\\/(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?(?:function|tool_call|invoke|function_calls|calls)\\s*>)\\s*$`,
      "gi"
    );
  for (let i = 0; i < opens.length; i++) {
    const cur = opens[i];
    if (cur.selfClosing && cur.attrVal !== null) {
      assignXmlParam(args, cur.key, cur.attrVal, cur.forceString);
      continue;
    }
    const valueEnd = i + 1 < opens.length ? opens[i + 1].tagStart : remainder.length;
    const rawSlice = remainder.slice(cur.valueStart, valueEnd);
    const hadExplicitClose = trailingCloseRe.test(rawSlice);
    trailingCloseRe.lastIndex = 0;
    let rawVal = rawSlice.replace(trailingCloseRe, "");
    if (/>>\s*$/.test(rawVal)) rawVal = rawVal.replace(/>\s*$/, "");
    if (!rawVal.trim() && cur.attrVal !== null) {
      rawVal = cur.attrVal;
    }
    const cleaned = stripUnmatchedTrailingParamTag(
      cur.key,
      decodeXmlParamEntities(cur.key, unwrapXmlValueEnvelope(cleanXmlParamValue(rawVal)))
    );
    if (cleaned || hadExplicitClose || cur.attrVal !== null) {
      assignXmlParam(args, cur.key, rawVal, cur.forceString || (!cleaned && hadExplicitClose));
    }
  }
}

function parseXmlParameters(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const closedRe = new RegExp(
    `${XML_PARAM_HEAD}(?:\\s*=\\s*["']?([a-zA-Z0-9_.-]+)["']?|\\s+name\\s*=\\s*(?:["']([^"']+)["']|([a-zA-Z0-9_.-]+)))([^>]*)>([\\s\\S]*?)${XML_PARAM_CLOSE}`,
    "gi"
  );
  const inlineNextParamOpenRe = new RegExp(
    `(?:(?:^|\\r?\\n)[ \\t]*|<\\/(?:\\s*(?:[｜|]\\s*){1,2}DSML\\s*(?:[｜|]\\s*){1,2})?parameter(?:[_-][a-zA-Z0-9_.-]+)?\\s*>\\s*)${XML_PARAM_HEAD}(?:\\s*=|\\s+name\\s*=)`,
    "i"
  );
  const openCount = (body.match(new RegExp(`${XML_PARAM_HEAD}(?:\\s*=|\\s+name\\s*=)`, "gi")) ?? []).length;
  const closeCount = (body.match(new RegExp(XML_PARAM_CLOSE, "gi")) ?? []).length;
  const hasUnbalancedParamTags = openCount > closeCount;

  let lastIndex = 0;
  let m: RegExpExecArray | null;
  let unclosedSplitStart: number | null = null;
  while ((m = closedRe.exec(body)) !== null) {
    if (hasUnbalancedParamTags && inlineNextParamOpenRe.test(m[5])) {
      // An earlier `<parameter=...>` lacked its closing `</parameter>` tag and swallowed
      // a subsequent line-anchored parameter tag; split only from this match onward so
      // previously cleanly-closed parameters (like `path`) are preserved.
      unclosedSplitStart = m.index;
      break;
    }
    const key = (m[1] || m[2] || m[3] || "").trim();
    const attrs = m[4] || "";
    const forceString = /string\s*=\s*["']?true["']?/i.test(attrs);
    if (key) {
      const attrVal = extractParamAttrValue(attrs);
      const effectiveVal = !m[5].trim() && attrVal !== null ? attrVal : m[5];
      assignXmlParam(args, key, effectiveVal, forceString || effectiveVal === "");
    }
    lastIndex = closedRe.lastIndex;
  }

  if (unclosedSplitStart !== null) {
    parseUnclosedRemainderParams(body.slice(unclosedSplitStart), args);
  } else {
    const remainder = body.slice(lastIndex);
    if (remainder.trim()) {
      parseUnclosedRemainderParams(remainder, args);
    }
  }

  // Fallback 1: JSON object placed directly inside <function=name>{...}</function>
  if (Object.keys(args).length === 0) {
    const trimmedBody = body.trim();
    if (trimmedBody.startsWith("{") && trimmedBody.endsWith("}")) {
      const parsedJson = parseLenientJson(trimmedBody);
      if (
        parsedJson.ok &&
        parsedJson.value &&
        typeof parsedJson.value === "object" &&
        !Array.isArray(parsedJson.value)
      ) {
        Object.assign(args, parsedJson.value as Record<string, unknown>);
      }
    }
  }

  // Fallback 2: direct child XML tags such as <path>foo.ts</path> or <content>...</content>
  // Runs both when no <parameter> tags matched OR when a parallel block dropped path/content tags.
  const hasNonEmptyKey = (keys: string[]) =>
    keys.some((k) => {
      const v = args[k];
      return Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim().length > 0 : v !== undefined && v !== null;
    });
  const hasAnyPath = hasNonEmptyKey([
    "path", "Path", "filePath", "file_path", "target_file", "targetFile", "TargetFile", "AbsolutePath", "filename",
  ]);
  const hasAnyPayload = hasNonEmptyKey([
    "content", "Content", "CodeContent", "target", "Target", "TargetContent",
    "old_string", "oldString", "edits", "Edits", "ReplacementChunks",
    "start_anchor", "insert_after", "code", "calls", "query",
  ]);
  if (Object.keys(args).length === 0 || !hasAnyPath || !hasAnyPayload) {
    const RESERVED_TAGS = new Set(["function", "tool_call", "function_call", "invoke", "parameter"]);
    const directTagRe = /<([a-zA-Z][a-zA-Z0-9_.-]{0,40})>([\s\S]*?)<\/\1>/g;
    let dm: RegExpExecArray | null;
    while ((dm = directTagRe.exec(body)) !== null) {
      const key = dm[1].trim();
      if (!key || RESERVED_TAGS.has(key.toLowerCase())) continue;
      if (key in args && String(args[key] ?? "").length > 0) continue;
      assignXmlParam(args, key, dm[2], false);
    }
  }

  // Recover native-DSL tail drift on huge `write_file` blocks
  if (typeof args.content === "string" && !args.path && !args.Path && !args.filePath && !args.file_path) {
    const dslTailRe =
      /\r?\n?,\s*(?:Overwrite\s*:\s*(?:true|false)\s*,\s*)?Path\s*:\s*"?([^"\r\n}]+?)"?\s*\}?\s*$/;
    const tailMatch = dslTailRe.exec(args.content);
    if (tailMatch && tailMatch[1].trim()) {
      args.path = tailMatch[1].trim();
      args.content = args.content.slice(0, tailMatch.index);
    }
  }

  return args;
}

function extractXmlBlocksByRegex(
  rawText: string,
  re: RegExp,
  idFactory: (index: number) => string
): ParsedToolCall[] {
  const results: ParsedToolCall[] = [];
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawText)) !== null) {
    const fnName = m[1].trim();
    if (!fnName) continue;
    const parsedArgs = parseXmlParameters(m[2]);
    // Skip empty/malformed parallel write_file, read_file, or edit_file blocks whose args dropped
    if (
      (fnName === "write_file" || fnName === "read_file" || fnName === "edit_file") &&
      Object.keys(parsedArgs).length === 0
    ) {
      continue;
    }
    results.push({
      id: idFactory(idx++),
      name: fnName,
      arguments: JSON.stringify(parsedArgs),
    });
  }
  return results;
}

function extractJsonTagBlocks(
  rawText: string,
  idFactory: (index: number) => string
): ParsedToolCall[] {
  const results: ParsedToolCall[] = [];
  let idx = 0;
  const jsonTagRe =
    /<(?:tool_call|function_call)\b[^>]*>\s*(\{[\s\S]*?\})\s*<\/(?:tool_call|function_call)>/gi;
  let m: RegExpExecArray | null;
  while ((m = jsonTagRe.exec(rawText)) !== null) {
    try {
      const parsed = JSON.parse(m[1]) as {
        name?: string;
        function?: { name?: string; arguments?: unknown };
        arguments?: unknown;
        parameters?: unknown;
      };
      const fnName = (parsed.name || parsed.function?.name || "").trim();
      const rawArgs = parsed.arguments ?? parsed.function?.arguments ?? parsed.parameters ?? {};
      const argStr = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs);
      if (fnName) results.push({ id: idFactory(idx++), name: fnName, arguments: argStr });
    } catch {
      // Ignore malformed JSON block
    }
  }
  return results;
}

/**
 * Extracts leaked XML, DSML, or JSON text-based tool calls from raw model output
 * so Bitter AI executes them seamlessly instead of printing raw markup in chat.
 */
export function extractFallbackToolCalls(
  rawText: string,
  idFactory: (index: number) => string = (i) => `xml_tc_${Date.now()}_${i}`
): ParsedToolCall[] {
  if (!rawText) return [];

  const fnResults = extractXmlBlocksByRegex(
    rawText,
    /<function\s*=\s*["']?([a-zA-Z0-9_:-]+)["']?\s*>([\s\S]*?)(?:<\/function>|<\/tool_call>|$)/gi,
    idFactory
  );
  if (fnResults.length > 0) return fnResults;

  const dsmlResults = extractXmlBlocksByRegex(
    rawText,
    new RegExp(
      `${DSML_PREFIX}invoke\\s+name\\s*=\\s*["']([^"']+)["'][^>]*>([\\s\\S]*?)(?:${DSML_CLOSE_PREFIX}invoke\\s*>|$)`,
      "gi"
    ),
    idFactory
  );
  if (dsmlResults.length > 0) return dsmlResults;

  const invokeResults = extractXmlBlocksByRegex(
    rawText,
    /<invoke\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)(?:<\/invoke>|$)/gi,
    idFactory
  );
  if (invokeResults.length > 0) return invokeResults;

  return extractJsonTagBlocks(rawText, idFactory);
}
