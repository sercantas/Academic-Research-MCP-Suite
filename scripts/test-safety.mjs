// Checks that user text is never executed and that refine invents nothing.
import { spawn } from "child_process";
import { existsSync, rmSync } from "fs";

function call(bin, name, args) {
  return new Promise((resolve, reject) => {
    const p = spawn("node", [bin], { stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => { p.kill(); reject(new Error("timeout")); }, 10000);
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d;
      for (const line of buf.split("\n")) {
        try {
          const m = JSON.parse(line);
          if (m.id === 2) { clearTimeout(timer); p.kill(); resolve(JSON.parse(m.result.content[0].text)); }
        } catch {}
      }
    });
    const send = (m) => p.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  });
}

let failed = 0;
const check = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failed++; };

const marker = "injected_marker";
rmSync(marker, { force: true });
const orch = "dist/research_orchestrator.js";
for (const prompt of ["What shapes donors' behavior?", `x'; touch ${marker}; echo '`]) {
  const r = await call(orch, "initiate", { project_title: "t", user_prompt: prompt, references: [], raw_data: "d.csv" });
  check(`initiate succeeds and keeps text intact: ${prompt}`, r.status === "success" && r.next_tool_call.arguments.prompt === prompt);
}
check("command-like input was not executed", !existsSync(marker));

const q = "Why do donors give more to elite universities during crises?";
const r = await call("dist/research_initiator_developer_server.js", "refine", { project_id: "t", prompt: q, references: ["nonexistent_paper.pdf"] });
check("question returned unchanged", r.refined_question === q);
check("no invented hypotheses or definitions", r.hypotheses.length === 0 && Object.keys(r.operational_definitions).length === 0);
check("reference marked as not read", r.lit_review_notes.includes("nonexistent_paper.pdf (not read)"));
check("guiding questions returned", r.guiding_questions.length > 0);
process.exit(failed ? 1 : 0);
