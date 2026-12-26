import { describe, expect, it } from "vitest";
import { detectMonologueLoop } from "@/lib/stream-guard/turn-detectors";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";
import { isEditAlreadySatisfied } from "@/lib/chat/turn-outcome/persist-helper";
import { SemanticStuckDetector } from "@/lib/swe-diagnostics";

describe("beta.33 Cycle 1 smoke hardening fixes", () => {
  it("C1-BUG-1: multi-file audits with repeated file:/// links do not trip repetitive_degeneration", () => {
    const auditReply = [
      "Audit of all 7 modules in `pygraph/` confirms all constraints hold:",
      "- [graph.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/graph.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [scc.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/scc.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [shortest.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/shortest.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [maxflow.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/maxflow.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [matching.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/matching.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [sat.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/sat.py): stdlib-only, `from __future__ import annotations`, typed.",
      "- [coloring.py](file:///C:/Users/Administrator/AppData/Local/Temp/bitter-cycle1-beta32/c1-02-pygraph-solver/pygraph/coloring.py): stdlib-only, `from __future__ import annotations`, typed.",
    ].join("\n");
    expect(detectMonologueLoop(auditReply).isLoop).toBe(false);

    // Genuine runaway prose repetition still triggers!
    const runaway = Array.from({ length: 18 }, () => "I will check the file again now and verify what happened.").join(" ");
    expect(detectMonologueLoop(runaway).isLoop).toBe(true);
  });

  it("C1-BUG-2: 'no code changes needed' and 'fix every failing test' with passing verification mark alreadySatisfied", () => {
    expect(
      isEditAlreadySatisfied(
        "edit",
        0,
        0,
        0,
        "`npm test` is completely green with no code changes needed: 45/45 tests passed.",
        {
          message: "Run npm test and fix every failing test until completely green.",
          verification: {
            status: "passed",
            command: "npm test",
            exitCode: 0,
            ranAt: new Date().toISOString(),
            kind: "test",
            reason: null,
            stale: false,
          },
        }
      )
    ).toBe(true);
  });

  it("C1-BUG-3: 2-cycle source+test co-editing does not false-trigger oscillation_ab_loop", () => {
    const det = new SemanticStuckDetector();
    det.recordAction("edit_file", "src/frame-stream.js");
    det.recordAction("edit_file", "test/netproto.test.js");
    det.recordAction("edit_file", "src/frame-stream.js");
    det.recordAction("edit_file", "test/netproto.test.js");
    expect(det.checkOscillationOrReadLoop().stuck).toBe(false);

    det.recordAction("edit_file", "src/frame-stream.js");
    det.recordAction("edit_file", "test/netproto.test.js");
    expect(det.checkOscillationOrReadLoop().stuck).toBe(true);
  });

  it("C1-BUG-4: xml-parser preserves TargetContent/ReplacementContent strings and does not run HTML direct-tag fallback on valid edit_file", () => {
    const raw = `<tool_call><function=edit_file><parameter=path>public/index.html</parameter><parameter=TargetContent><div>hello</div></parameter><parameter=ReplacementContent><div>world</div></parameter></function></tool_call>`;
    const calls = extractFallbackToolCalls(raw);
    expect(calls).toHaveLength(1);
    const args = JSON.parse(calls[0].arguments) as Record<string, unknown>;
    expect(args.path).toBe("public/index.html");
    expect(args.TargetContent).toBe("<div>hello</div>");
    expect(args.ReplacementContent).toBe("<div>world</div>");
    expect(args.div).toBeUndefined();
  });
});
