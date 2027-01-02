import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractPdfTextFromBuffer, extractPdfWithLocalOcr } from "@/lib/doc-extract";
import type { ScrapeWebUrlResult } from "./scrape";

const MAX_SCRAPE_CHARS = 18_000;
const MAX_REMOTE_PDF_BYTES = 12_000_000;
const MAX_AUTO_OCR_PDF_BYTES = 5_000_000;

/**
 * Extracts text from a remote PDF response:
 * 1. Fast text-layer pass via `extractPdfTextFromBuffer` (never blocks with 30-page OCR).
 * 2. If sparse/scanned and `<= 5 MB`, runs bounded 5-page local OCR inside an exclusive temp dir.
 * 3. Otherwise returns an actionable `empty_shell` result directing the caller to `ocr_pdf`.
 */
export async function tryExtractRemotePdf(
  res: Response,
  finalUrl: string,
  contentType: string
): Promise<ScrapeWebUrlResult | null> {
  const contentLen = Number(res.headers.get("content-length") || "0");
  if (contentLen > MAX_REMOTE_PDF_BYTES) {
    return {
      url: finalUrl,
      error: `Remote PDF is too large (${Math.round(contentLen / 1_048_576)} MB; max 12 MB).`,
    };
  }
  const pdfBuf = Buffer.from(await res.arrayBuffer());
  if (pdfBuf.length > MAX_REMOTE_PDF_BYTES) {
    return { url: finalUrl, error: "Remote PDF exceeds 12 MB extraction limit." };
  }
  const isPdfMagic = pdfBuf.subarray(0, 5).toString("ascii").startsWith("%PDF");
  if (!contentType.includes("application/pdf") && !isPdfMagic) {
    return null;
  }

  let pdfFileName = "document.pdf";
  try {
    pdfFileName = decodeURIComponent(path.basename(new URL(finalUrl).pathname || "document.pdf")) || "document.pdf";
  } catch {
    pdfFileName = "document.pdf";
  }

  const pdfText = extractPdfTextFromBuffer(pdfBuf).trim();
  const pageCountEstimate = Math.max(
    1,
    (pdfBuf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length
  );

  if (!pdfText || (pdfText.length < 40 && pdfBuf.length > 24_000)) {
    if (pdfBuf.length <= MAX_AUTO_OCR_PDF_BYTES && process.env.VITEST !== "true") {
      let tmpDir = "";
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-pdf-ocr-"));
        const tmpPdf = path.join(tmpDir, "source.pdf");
        fs.writeFileSync(tmpPdf, pdfBuf, { flag: "wx", mode: 0o600 });
        const ocrText = (extractPdfWithLocalOcr(tmpPdf, 5) || "").trim();
        if (ocrText.length >= 40) {
          const ocrHeader = `[PDF Document: ${pdfFileName} · ~${pageCountEstimate} page(s) · auto-OCR extracted (first 5 pages)]\n\n`;
          const fullOcr = `${ocrHeader}${ocrText}`;
          return {
            url: finalUrl,
            title: pdfFileName,
            content:
              fullOcr.length > MAX_SCRAPE_CHARS
                ? `${fullOcr.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)`
                : fullOcr,
            renderedVia: "pdf-extract",
            qualityStatus: "ok",
          };
        }
      } catch {
        // Fall through to actionable scanned-PDF error below
      } finally {
        if (tmpDir) {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            // Non-fatal temp dir cleanup
          }
        }
      }
    }
    return {
      url: finalUrl,
      title: pdfFileName,
      qualityStatus: "empty_shell",
      failureCategory: "extraction_failed",
      error: `Scanned or image-only PDF detected (~${pageCountEstimate} page(s), ${Math.round(pdfBuf.length / 1024)} KB) with little embedded text. Download locally and run \`ocr_pdf\` or inspect visually for accurate page-level OCR.`,
    };
  }

  const header = `[PDF Document: ${pdfFileName} · ~${pageCountEstimate} page(s) · text-layer extracted]\n\n`;
  const full = `${header}${pdfText}`;
  return {
    url: finalUrl,
    title: pdfFileName,
    content: full.length > MAX_SCRAPE_CHARS ? `${full.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : full,
    renderedVia: "pdf-extract",
    qualityStatus: "ok",
  };
}
