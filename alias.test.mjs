// 모델이 흔히 쓰는 표기(평일 키, 한글 요일, "09:00~13:30" 문자열)도 같은 결과가 나오는지 확인
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
const PORT = 18766;
const srv = spawn(process.execPath, ["server.mjs"], { env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 600));
const call = async (args) => (await (await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recommend_schedule", arguments: args } }) })).json()).result;
try {
  const std = { travelMin: 20, parents: [{ name: "엄마", week: Object.fromEntries(["mon","tue","wed","thu","fri"].map((d) => [d, ["08:00","19:00"]])) }, { name: "아빠", week: Object.fromEntries(["mon","tue","wed","thu","fri"].map((d) => [d, ["08:00","19:00"]])) }],
    children: [{ name: "첫째", week: Object.fromEntries(["mon","tue","wed","thu","fri"].map((d) => [d, [["09:00","13:30"],["14:00","16:30"]]])) }, { name: "둘째", week: Object.fromEntries(["mon","tue","wed","thu","fri"].map((d) => [d, [["09:00","16:30"]]])) }] };
  const alt = { travelMin: "20", parents: [{ name: "엄마", week: { 평일: "8:00~19:00" } }, { name: "아빠", week: { weekdays: { start: "08:00", end: "19:00" } } }],
    children: [{ name: "첫째", week: { 월: ["09:00~13:30", "14:00~16:30"], 화: ["09:00~13:30", "14:00~16:30"], 수: ["09:00~13:30", "14:00~16:30"], 목: ["09:00~13:30", "14:00~16:30"], 금: ["09:00~13:30", "14:00~16:30"] } },
      { name: "둘째", week: { weekdays: ["09:00", "16:30"] } }] };
  const a = await call({ family: std, year: 2026, month: 12 }), b = await call({ family: alt, year: "2026", month: "12" });
  assert.deepEqual(b.structuredContent.summary, a.structuredContent.summary);
  assert.equal(a.structuredContent.summary.applications, 88);
  const bad = await call({ family: { parents: [{ name: "엄마", week: { foo: 1 } }], children: [{ name: "첫째", week: {} }] }, year: 2026, month: 12 });
  assert.equal(bad.isError, true);
  console.log("OK", b.content[0].text.split("\n").slice(0, 3).join(" | "));
} finally { srv.kill(); }
