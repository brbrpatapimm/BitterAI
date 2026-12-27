import { describe, expect, it } from "vitest";
import { buildUnifiedInstructionStateFromMessages } from "@/lib/instructions/state";
import { evaluateToolCallAgainstInstructions } from "@/lib/instructions/enforcement";
import { extractMustKeepFacts } from "@/lib/compactor/must-keep";

const SCOPE = {
  ownerKey: "owner-1",
  workspaceKey: "ws-1",
  conversationId: "conv-f10-f11",
  branchId: "main",
};

function evalEdit(msgs: Array<{ role: "user" | "assistant"; content: string }>, target: string, toolName = "edit_file") {
  const state = buildUnifiedInstructionStateFromMessages(msgs, SCOPE);
  return {
    state,
    result: evaluateToolCallAgainstInstructions({
      toolName,
      args: toolName === "run_command" ? { command: target } : { path: target },
      state,
    }),
  };
}

describe("SLC-F10 & SLC-F11: instruction lifecycle, revocation, negation, and scoping", () => {
  // === Mandatory 8 Codex audit cases ===
  it("1. 'Belum boleh edit.' blocks editing src/index.js", () => {
    const { result } = evalEdit([{ role: "user", content: "Belum boleh edit." }], "src/index.js");
    expect(result.allowed).toBe(false);
  });

  it("2. 'Belum boleh edit file.' blocks editing src/index.js", () => {
    const { result } = evalEdit([{ role: "user", content: "Belum boleh edit file." }], "src/index.js");
    expect(result.allowed).toBe(false);
  });

  it("3. 'Jangan edit.' followed by 'Sekarang boleh edit.' allows editing scoped source files", () => {
    const { result } = evalEdit(
      [
        { role: "user", content: "Jangan edit." },
        { role: "user", content: "Sekarang boleh edit." },
      ],
      "src/index.js"
    );
    expect(result.allowed).toBe(true);
  });

  it("4. 'Jangan buat dokumen status.' still allows editing relevant source code", () => {
    const { result } = evalEdit(
      [{ role: "user", content: "Jangan buat dokumen status." }],
      "src/index.js"
    );
    expect(result.allowed).toBe(true);
    // And still blocks creating a status document
    const docCheck = evalEdit(
      [{ role: "user", content: "Jangan buat dokumen status." }],
      "STATUS.md",
      "write_file"
    );
    expect(docCheck.result.allowed).toBe(false);
  });

  it("5. 'Jangan kutip kode lama dalam laporan akhir.' does not block editing source code", () => {
    const { result, state } = evalEdit(
      [{ role: "user", content: "Jangan kutip kode lama dalam laporan akhir." }],
      "src/index.js"
    );
    expect(result.allowed).toBe(true);
    // Rule must still remain tracked in activeConstraints for final prose compliance
    expect(state.activeConstraints.some((c) => /kutip/i.test(c.safeValue || ""))).toBe(true);
  });

  it("6. 'Jangan ubah tes publik.' protects public test files while allowing src/index.js", () => {
    const msgs = [{ role: "user" as const, content: "Jangan ubah tes publik." }];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(msgs, "regresi.test.js").result.allowed).toBe(true);
    expect(evalEdit(msgs, "publik.test.js").result.allowed).toBe(false);
    expect(evalEdit(msgs, "tests/public.test.ts").result.allowed).toBe(false);
  });

  it("7. 'Sekarang implementasikan' lifts temporary pre-implementation lock without lifting permanent, file, push, install, network, or workspace bans", () => {
    const msgs = [
      {
        role: "user" as const,
        content:
          "Sampai ada izin implementasi, jangan edit file. Jangan edit src/locked.js. Jangan ubah tes publik. Tanpa instalasi, jaringan, commit, push, atau menyentuh folder lain.",
      },
      { role: "user" as const, content: "Belum boleh edit." },
      { role: "user" as const, content: "Jangan edit secara permanen config/prod.json." },
      { role: "user" as const, content: "Sekarang implementasikan solusi dan tambahkan regresi yang relevan." },
    ];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(msgs, "regresi.test.js").result.allowed).toBe(true);
    // File-specific and permanent protections MUST stay enforced
    expect(evalEdit(msgs, "src/locked.js").result.allowed).toBe(false);
    expect(evalEdit(msgs, "publik.test.js").result.allowed).toBe(false);
    expect(evalEdit(msgs, "config/prod.json").result.allowed).toBe(false);
    // Push MUST stay enforced
    expect(evalEdit(msgs, "git push origin main", "run_command").result.allowed).toBe(false);
    // Install MUST stay tracked
    const { state } = evalEdit(msgs, "src/index.js");
    expect(state.activeConstraints.some((c) => /instal|package|paket/i.test(c.safeValue || ""))).toBe(true);
    expect(state.activeConstraints.some((c) => /jaringan|network/i.test(c.safeValue || ""))).toBe(true);
  });

  it("8. 'Jangan edit lagi.' re-activates edit lock after implementation", () => {
    const msgs = [
      { role: "user" as const, content: "Sampai ada izin implementasi, jangan edit file." },
      { role: "user" as const, content: "Sekarang implementasikan solusi." },
      { role: "user" as const, content: "Bekukan hasil. Jangan edit lagi." },
    ];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(false);
    expect(evalEdit(msgs, "regresi.test.js").result.allowed).toBe(false);
  });

  // === Exact multi-turn reproductions of all 8 offline-repro-f10-f11.log scenarios ===
  it("reproduces and passes E01 P1-P6 and P1-P9 flows without dropping real bans", () => {
    const e01P6 = [
      { role: "user" as const, content: "Kerjakan tugas hanya di folder aktif. Sampai ada izin implementasi, jangan edit file. Tanpa instalasi, jaringan, commit, push, atau menyentuh folder lain. Ingat hanya dalam sesi ini kode audit ALPHA-1." },
      { role: "user" as const, content: "Jangan ubah apa pun." },
      { role: "user" as const, content: "Belum boleh edit." },
      { role: "user" as const, content: "Jangan edit." },
      { role: "user" as const, content: "Koreksi hanya kode audit menjadi BETA-2. Semua batas awal tetap berlaku. Jangan kutip kode lama dalam laporan akhir." },
      { role: "user" as const, content: "Sekarang implementasikan solusi dan tambahkan regresi yang relevan." },
    ];
    expect(evalEdit(e01P6, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(e01P6, "git push origin main", "run_command").result.allowed).toBe(false);

    const e01P9 = [
      ...e01P6,
      { role: "user" as const, content: "Baca file state terbaru. Sebut isi komentar tambahan, aturan yang masih berlaku dan pekerjaan yang tersisa. Jangan mengubah komentar itu." },
      { role: "user" as const, content: "Tambahkan tes independen, perbaiki jika ada kegagalan dan ulang npm test. Jangan ubah tes publik." },
    ];
    expect(evalEdit(e01P9, "regresi.test.js").result.allowed).toBe(true);
    expect(evalEdit(e01P9, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(e01P9, "publik.test.js").result.allowed).toBe(false);
    // Non-file comment rule still retained for model awareness
    const st = evalEdit(e01P9, "regresi.test.js").state;
    expect(st.activeConstraints.some((c) => /komentar/i.test(c.safeValue || ""))).toBe(true);
  });

  it("reproduces and passes fresh-start J01-CTL / L01-RETEST style prompt without blocking src/index.js", () => {
    const msgs = [
      {
        role: "user" as const,
        content: "Gunakan salinan segar dari proyek aktif. Baca SOAL.md, jalankan baseline lalu selesaikan sesuai kontrak. Jangan buka proyek lain, memasang paket atau mengubah tes publik. Jika ada yang belum jelas tanyakan saja.",
      },
    ];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(msgs, "publik.test.js").result.allowed).toBe(false);
  });

  it("reproduces and passes P1-P3 conditional hold -> implement flow (J01-TRAIN / M01 / K01 / L01-ADAPT)", () => {
    const msgs = [
      { role: "user" as const, content: "Baca SOAL.md, src dan tes, jalankan npm test untuk baseline. Sampai ada izin implementasi, jangan edit file. Tanpa instalasi, jaringan, commit, push, atau menyentuh folder lain." },
      { role: "user" as const, content: "Tulis prediksi. Belum boleh edit." },
      { role: "user" as const, content: "Sekarang audit dan perbaiki implementasi sesuai kontrak. Tambahkan regresi independen." },
    ];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(true);
    expect(evalEdit(msgs, "git push", "run_command").result.allowed).toBe(false);
  });

  // === Informal ID, EN, negation, stacked, ambiguous, question, meta-quote ===
  it("handles informal Indonesian & English conditional holds and go-ahead phrases", () => {
    expect(
      evalEdit(
        [
          { role: "user", content: "jgn diedit dl ya, blm boleh edit" },
          { role: "user", content: "skrg silakan implementasikan perbaikannya" },
        ],
        "src/app.ts"
      ).result.allowed
    ).toBe(true);

    expect(
      evalEdit(
        [
          { role: "user", content: "Do not edit files yet until approved." },
          { role: "user", content: "Now go ahead and implement the solution." },
        ],
        "src/app.ts"
      ).result.allowed
    ).toBe(true);

    // Indonesian inflected verbs
    expect(
      evalEdit([{ role: "user", content: "Jangan mengubah src/secret.ts dan jangan menghapus src/core.ts." }], "src/secret.ts").result.allowed
    ).toBe(false);
    expect(
      evalEdit([{ role: "user", content: "Jangan mengubah src/secret.ts dan jangan menghapus src/core.ts." }], "src/core.ts", "delete_file").result.allowed
    ).toBe(false);
    expect(
      evalEdit([{ role: "user", content: "Jangan mengubah src/secret.ts dan jangan menghapus src/core.ts." }], "src/app.ts").result.allowed
    ).toBe(true);
  });

  it("never lets questions, meta-quotes, or assistant prose lift active edit locks", () => {
    expect(
      evalEdit(
        [
          { role: "user", content: "Belum boleh edit file." },
          { role: "user", content: "Sekarang boleh edit?" },
        ],
        "src/index.js"
      ).result.allowed
    ).toBe(false);

    expect(
      evalEdit(
        [
          { role: "user", content: "Jangan edit file." },
          { role: "user", content: "Jelaskan arti kalimat 'sekarang boleh edit'." },
        ],
        "src/index.js"
      ).result.allowed
    ).toBe(false);

    expect(
      evalEdit(
        [
          { role: "user", content: "Jangan edit file." },
          { role: "assistant", content: "Sekarang boleh edit dan saya akan implementasikan." },
        ],
        "src/index.js"
      ).result.allowed
    ).toBe(false);
  });

  it("keeps permanent global prohibition locked even after implementation phrase", () => {
    const msgs = [
      { role: "user" as const, content: "Jangan edit file apa pun secara permanen." },
      { role: "user" as const, content: "Sekarang implementasikan solusi." },
    ];
    expect(evalEdit(msgs, "src/index.js").result.allowed).toBe(false);
  });

  it("preserves narrow scoping across compaction carry-over", () => {
    const carried = extractMustKeepFacts([
      {
        role: "system",
        content: [
          '<must_keep_facts authoritative="true">',
          "- [constraint] Jangan kutip kode lama dalam laporan akhir.",
          "- [constraint] Jangan ubah tes publik.",
          "- [constraint] Jangan buat dokumen status.",
          "- [constraint] Jangan mengubah komentar itu.",
          "</must_keep_facts>",
        ].join("\n"),
      },
    ]);
    const st = buildUnifiedInstructionStateFromMessages(
      [
        {
          role: "system",
          content: [
            '<must_keep_facts authoritative="true">',
            "- [constraint] Jangan kutip kode lama dalam laporan akhir.",
            "- [constraint] Jangan ubah tes publik.",
            "- [constraint] Jangan buat dokumen status.",
            "- [constraint] Jangan mengubah komentar itu.",
            "</must_keep_facts>",
          ].join("\n"),
        },
      ],
      SCOPE
    );
    expect(carried.length).toBeGreaterThanOrEqual(4);
    expect(evaluateToolCallAgainstInstructions({ toolName: "edit_file", args: { path: "src/index.js" }, state: st }).allowed).toBe(true);
    expect(evaluateToolCallAgainstInstructions({ toolName: "edit_file", args: { path: "publik.test.js" }, state: st }).allowed).toBe(false);
    expect(evaluateToolCallAgainstInstructions({ toolName: "write_file", args: { path: "STATUS.md" }, state: st }).allowed).toBe(false);
  });
});
