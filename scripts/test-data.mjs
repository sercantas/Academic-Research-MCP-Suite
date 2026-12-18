// Checks that the data processor never invents, shifts or drops data.
import { spawn } from "child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";

const server = path.resolve("dist/data_wrangler.js");
const dir = mkdtempSync(path.join(tmpdir(), "dw-"));

function run(raw_data) {
  return new Promise((resolve, reject) => {
    const p = spawn("node", [server], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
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
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "process", arguments: { project_id: "t", refined_question: "q", hypotheses: [], operational_definitions: {}, raw_data } } });
  });
}

let failed = 0;
const check = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failed++; };

const file = (name, text) => { const f = path.join(dir, name); writeFileSync(f, text); return f; };

let r = await run(path.join(dir, "does_not_exist.csv"));
check("missing file is an error", r.status === "error" && r.cleaned_data === "");

const good = 'id,city,score\r\n1,"Austin, TX",10\r\n2,"said ""yes""\nthen left",\r\n2,"said ""yes""\nthen left",\r\n';
r = await run(file("good.csv", good));
check("quoted commas and line breaks are read", r.status === "success" && r.decision_rationale.includes("Total Rows: 3") && r.decision_rationale.includes("Total Columns: 3"));
check("duplicates reported, not removed", r.decision_rationale.includes("Duplicate Rows Found (kept): 1"));
check("output is identical to input", r.status === "success" && readFileSync(path.join(dir, r.cleaned_data), "utf-8") === good);

r = await run(file("short.csv", "a,b\n1\n"));
check("row with too few values is an error", r.status === "error" && r.errors[0].includes("data row 1"));
r = await run(file("quote.csv", 'a,b\n1,"oops\n'));
check("unclosed quote is an error", r.status === "error");
process.exit(failed ? 1 : 0);
