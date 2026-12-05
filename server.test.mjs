// node server.test.mjs: MCP 서버 시험(초기화, 도구 목록, 도구 호출, 같은 입력 같은 결과)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
const PORT = 18765;
const p = spawn(process.execPath, ["server.mjs"], { env: { ...process.env, PORT: String(PORT) }, cwd: new URL(".", import.meta.url) });
await new Promise((r) => p.stdout.once("data", r));
const rpc = async (method, params, id = 1) => (await (await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).json());
try {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  assert.equal(init.result.serverInfo.name, "idolbom-secretary");
  const n = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  assert.equal(n.status, 202);
  const list = await rpc("tools/list", {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ["parse_notice", "recommend_schedule", "make_calendar"]);
  const W = (v) => ({ mon: v, tue: v, wed: v, thu: v, fri: v });
  const family = { travelMin: 20,
    parents: [{ name: "엄마", week: W(["08:00", "19:00"]) }, { name: "아빠", week: W(["08:00", "19:00"]) }],
    children: [{ name: "첫째", week: W([["09:00", "13:30"], ["14:00", "16:30"]]) }, { name: "둘째", week: W([["09:00", "16:30"]]) }] };
  const notice = "3. 12월 24일(목)은 단축수업으로 12시 30분에 하교합니다.";
  const args = { family, year: 2026, month: 12, notices: [{ child: "첫째", text: notice }] };
  const a = await rpc("tools/call", { name: "recommend_schedule", arguments: args });
  const b = await rpc("tools/call", { name: "recommend_schedule", arguments: args }, 2);
  assert.equal(a.result.isError, false);
  assert.equal(a.result.content[0].text, b.result.content[0].text, "같은 입력 같은 결과");
  assert.ok(/\] 1일: 2026-12-24\(목\)\n(  - .*\n)*  - 첫째 12:30~14:30/.test(a.result.content[0].text), "통신문 단축수업 반영");
  assert.equal(a.result.structuredContent.summary.days, 22);
  assert.equal(a.result.structuredContent.summary.applications, 89, "단축수업 날 학원은 그대로, 하교~학원 사이 1건 추가");
  const late = { ...family, parents: family.parents.map((x) => ({ ...x, week: W(["08:00", "21:00"]) })) };
  const lr = await rpc("tools/call", { name: "recommend_schedule", arguments: { family: late, year: 2026, month: 12 } }, 4);
  assert.ok(lr.result.content[0].text.includes("16:30~21:30"), "21시 퇴근이면 21:30까지 신청(기본 범위 06~22시)");
  const pn = await rpc("tools/call", { name: "parse_notice", arguments: { text: "체험학습 참가 동의서는 12월 4일(금)까지 제출해 주세요.", year: 2026, month: 12, child: "첫째" } });
  assert.ok(pn.result.content[0].text.includes("2026-12-02 19:00"));
  const ics = await rpc("tools/call", { name: "make_calendar", arguments: args });
  assert.ok(ics.result.content[0].text.startsWith("BEGIN:VCALENDAR"));
  // 반복 일정을 펼치면 신청표와 같은 날짜·시각 88건
  const want = (await rpc("tools/call", { name: "recommend_schedule", arguments: args }, 3)).result;
  const evs = ics.result.content[0].text.split("BEGIN:VEVENT").slice(1);
  const got = [];
  const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  for (const e of evs) {
    const st = e.match(/DTSTART;TZID=Asia\/Seoul:(\d{8})T(\d{4})/), en = e.match(/DTEND;TZID=Asia\/Seoul:\d{8}T(\d{4})/);
    const child = e.match(/SUMMARY:아이돌봄 (\S+)/)[1];
    const iso = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const rr = e.match(/RRULE:FREQ=WEEKLY;BYDAY=([A-Z,]+);UNTIL=(\d{8})/);
    const ex = new Set((e.match(/EXDATE;TZID=Asia\/Seoul:([\dT,]+)/)?.[1] || "").split(",").filter(Boolean).map((x) => iso(x)));
    const dates = [];
    if (!rr) dates.push(iso(st[1]));
    else for (let t = Date.parse(`${iso(st[1])}T00:00:00Z`); t <= Date.parse(`${iso(rr[2])}T00:00:00Z`); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (rr[1].split(",").includes(DAYS[new Date(t).getUTCDay()]) && !ex.has(d)) dates.push(d);
    }
    for (const d of dates) got.push(`${d} ${child} ${st[2]}-${en[1]}`);
  }
  assert.equal(got.length, want.structuredContent.summary.applications);
  const rowsWant = want.structuredContent.groups.flatMap((g) => g.dates.flatMap((d) => g.items.map((x) => `${d} ${x.split(" ")[0]} ${x.split(" ")[1].replace(/:/g, "").replace("~", "-")}`)));
  assert.deepEqual(got.sort(), rowsWant.sort(), "캘린더 일정과 신청표 일치");
  const bad = await rpc("tools/call", { name: "recommend_schedule", arguments: { year: 2026, month: 12 } });
  assert.equal(bad.result.isError, true);
  console.log("OK", a.result.content[0].text.split("\n")[0]);
} finally { p.kill(); }
