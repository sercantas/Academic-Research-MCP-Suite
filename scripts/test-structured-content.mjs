#!/usr/bin/env node
/**
 * MCP client test for structuredContent fix (1.1.3)
 * Tests refine and generate tools with valid and invalid inputs.
 */

import { spawn } from "child_process";
import { createInterface } from "readline";

function startServer(bin) {
  const proc = spawn("node", [bin], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: proc.stdout });
  let msgId = 1;
  const pending = new Map();

  rl.on("line", (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    } catch {}
  });

  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = msgId++;
      pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      proc.stdin.write(payload);
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error("Timeout"));
        }
      }, 10000);
    });
  }

  async function init() {
    await send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    await send("notifications/initialized", {});
  }

  function stop() { proc.kill(); }

  return { send, init, stop };
}

function check(label, result, expectError = false) {
  const r = result?.result;
  const hasContent = Array.isArray(r?.content) && r.content.length > 0;
  const hasStructured = r?.structuredContent !== undefined;
  const isErrorFlagged = r?.isError === true;
  const rpcError = result?.error;

  const ok = !rpcError && hasContent && hasStructured && (!expectError || isErrorFlagged);

  const marks = [
    rpcError         ? "✗ RPC error: " + JSON.stringify(rpcError) : "✓ no RPC error",
    hasContent       ? "✓ content[]"       : "✗ missing content[]",
    hasStructured    ? "✓ structuredContent" : "✗ MISSING structuredContent",
    expectError
      ? (isErrorFlagged ? "✓ isError:true"  : "✗ MISSING isError:true")
      : "(success path, isError not expected)",
  ];

  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${label}`);
  marks.forEach(m => console.log("       " + m));

  if (!ok) {
    // Print the raw result for debugging
    console.log("       raw result:", JSON.stringify(r ?? result, null, 2).slice(0, 800));
  }
  return ok;
}

async function runAll() {
  let passed = 0;
  let failed = 0;

  // ── refine tool ──────────────────────────────────────────────────────────
  console.log("\n========= refine (research_initiator_developer_server) =========");
  const initiator = startServer("dist/research_initiator_developer_server.js");
  await initiator.init();

  // 1. Valid input
  const refineValid = await initiator.send("tools/call", {
    name: "refine",
    arguments: {
      project_id: "test-1",
      prompt: "How does volunteer engagement affect nonprofit performance?",
      references: ["smith2023.pdf", "jones2022.pdf"],
    },
  });
  check("refine — valid input", refineValid, false) ? passed++ : failed++;

  // 2. Invalid input (missing required field)
  const refineInvalid = await initiator.send("tools/call", {
    name: "refine",
    arguments: { project_id: "test-2" }, // missing prompt and references
  });
  check("refine — invalid input (isError)", refineInvalid, true) ? passed++ : failed++;

  initiator.stop();

  // ── generate tool ─────────────────────────────────────────────────────────
  console.log("\n========= generate (code_generator_v2) =========");
  const generator = startServer("dist/code_generator_v2.js");
  await generator.init();

  // 3. Valid input
  const genValid = await generator.send("tools/call", {
    name: "generate",
    arguments: {
      project_id: "test-3",
      cleaned_data: "data/cleaned.csv",
      hypotheses: ["H1: A affects B"],
      analysis_plan: ["descriptive statistics", "regression"],
    },
  });
  const genPass = check("generate — valid input", genValid, false);
  genPass ? passed++ : failed++;

  // Extra: verify the exploratory_findings no longer claims "data is ready for analysis"
  const findings = genValid?.result?.structuredContent?.exploratory_findings?.description ?? "";
  const badPhrase = "data is ready for analysis";
  const templatePhrase = findings.toLowerCase().includes("template");
  if (findings.toLowerCase().includes(badPhrase)) {
    console.log("  ✗ exploratory_findings still contains misleading phrase");
    failed++;
  } else if (templatePhrase) {
    console.log("  ✓ exploratory_findings correctly marked as template (no data inspected)");
    passed++;
  } else {
    console.log("  ? exploratory_findings wording:", findings.slice(0, 120));
    passed++;
  }

  // 4. Invalid input (wrong types)
  const genInvalid = await generator.send("tools/call", {
    name: "generate",
    arguments: { project_id: 999 }, // wrong type + missing fields
  });
  check("generate — invalid input (isError)", genInvalid, true) ? passed++ : failed++;

  generator.stop();

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log(`\n${"=".repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

runAll().catch(err => { console.error(err); process.exit(1); });
