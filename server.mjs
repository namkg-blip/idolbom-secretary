// 아이돌봄 비서 MCP 서버 (Streamable HTTP, 외부 라이브러리 없음)
// 도구: 가정통신문 정리, 한 달 아이돌봄 신청표 계산, 캘린더(.ics) 만들기
// 계산은 engine.js / notice.js 규칙으로 하므로 같은 입력이면 항상 같은 결과가 나온다.
import http from "node:http";
import { readFileSync } from "node:fs";
import { recommend } from "./engine.js";
import { parseNotice, reminders, toOverrides } from "./notice.js";

const HOLIDAYS = JSON.parse(readFileSync(new URL("./holidays.json", import.meta.url), "utf8")).dates;
const PORT = Number(process.env.PORT || 8000);
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVICE = "https://namkg-blip.github.io/idolbom-secretary/";

const pairT = { type: "array", items: { type: "string" }, description: "[시작, 끝] HH:MM" };
const segT = { type: "array", items: pairT, description: "구간 목록 [[시작, 끝], ...]" };
const weekP = { type: "object", properties: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "weekdays"].map((d) => [d, pairT])) };
const weekC = { type: "object", properties: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "weekdays"].map((d) => [d, segT])) };
const week = { type: "object", description: "요일별 값. 키는 mon tue wed thu fri. 평일이 모두 같으면 weekdays 키 하나로 써도 된다(없는 요일은 그날 해당 없음)" };
const familySchema = {
  type: "object",
  description: "가족 일정. 시각은 24시간 HH:MM",
  properties: {
    travelMin: { type: "number", description: "부모 출퇴근 이동 시간(분). 출근 시각보다 이만큼 먼저 집을 나서고 퇴근 뒤 이만큼 늦게 도착" },
    ignoreGapMin: { type: "number", description: "기관과 기관 사이 짧은 공백을 무시할 기준(분), 기본 60" },
    parents: { type: "array", description: "부모 목록", items: { type: "object", properties: {
      name: { type: "string" }, week: { ...week, ...weekP, description: "요일별 [출근, 퇴근]. 예: {\"mon\":[\"08:00\",\"19:00\"]}. 재택·휴무 요일은 빼거나 null" } }, required: ["name", "week"] } },
    children: { type: "array", description: "아이 목록", items: { type: "object", properties: {
      name: { type: "string" },
      needFrom: { type: "string", description: "돌봄을 따지는 하루 시작 시각, 기본 06:00" },
      needTo: { type: "string", description: "돌봄을 따지는 하루 끝 시각, 기본 22:00" },
      week: { ...week, ...weekC, description: "요일별 기관(학교·어린이집·학원)에 있는 구간 목록. 예: {\"mon\":[[\"09:00\",\"13:30\"],[\"14:00\",\"16:30\"]]}" } }, required: ["name", "week"] } },
    overrides: { type: "object", description: "특정 날짜만 다른 일정. 예: {\"2026-12-24\":{\"children\":{\"첫째\":[[\"09:00\",\"12:30\"]]}}}" },
  },
  required: ["parents", "children"],
};

const TOOLS = [
  {
    name: "parse_notice",
    description: "가정통신문 본문에서 준비물, 제출, 행사, 등하원 변경(단축수업, 방학 등) 항목과 날짜를 뽑고 미리 알림 시각 목록을 돌려준다. 알림 규칙: 준비물과 행사는 전날 19:00과 당일 07:30, 제출은 이틀 전 19:00과 전날 19:00.",
    inputSchema: { type: "object", properties: {
      text: { type: "string", description: "가정통신문 본문 그대로" },
      year: { type: "number", description: "통신문을 받은 해" },
      month: { type: "number", description: "통신문을 받은 달(1~12)" },
      child: { type: "string", description: "어느 아이의 통신문인지(아이 이름)" } }, required: ["text", "year", "month"] },
  },
  {
    name: "recommend_schedule",
    description: "부모 출퇴근과 아이 기관 일정으로 한 달 동안 부모 둘 다 집에 없고 아이가 기관에도 없는 시간(돌봄 공백)을 계산해 아이돌봄 신청표를 돌려준다. 신청 규칙: 30분 단위, 1회 최소 2시간, 두 아이가 겹치는 시간은 동시돌봄으로 표시. 기본 설정: 할증 없는 평일 06시~22시만 계산하고 주말과 공휴일은 뺀다, 기관 사이 60분 미만 공백은 신청하지 않는다. notices 에 통신문을 넣으면 단축수업 같은 하원 변경을 그날 일정에 반영한다.",
    inputSchema: { type: "object", properties: {
      family: familySchema,
      year: { type: "number" }, month: { type: "number", description: "신청할 달(1~12)" },
      holidays: { type: "array", items: { type: "string" }, description: "공휴일 YYYY-MM-DD 목록. 비우면 내장 공휴일 목록 사용" },
      notices: { type: "array", description: "반영할 가정통신문 목록", items: { type: "object", properties: {
        child: { type: "string" }, text: { type: "string" } }, required: ["child", "text"] } } },
      required: ["family", "year", "month"] },
  },
  {
    name: "make_calendar",
    description: "한 달 아이돌봄 신청표를 계산해 캘린더 파일(.ics) 텍스트로 돌려준다. 같은 아이와 시각의 신청은 매주 반복 일정(RRULE, 빠지는 날 EXDATE)으로 묶는다. 입력 형식은 recommend_schedule 과 같다.",
    inputSchema: { type: "object", properties: {
      family: familySchema, year: { type: "number" }, month: { type: "number" },
      holidays: { type: "array", items: { type: "string" } },
      notices: { type: "array", items: { type: "object", properties: { child: { type: "string" }, text: { type: "string" } } } } },
      required: ["family", "year", "month"] },
  },
];


// 모델이 넘기는 여러 표기를 엔진 형식(mon~fri 키, "HH:MM")으로 맞춘다.
const DAYS = ["mon", "tue", "wed", "thu", "fri"];
const ALIAS = { mon: ["mon", "monday", "월", "월요일"], tue: ["tue", "tuesday", "화", "화요일"], wed: ["wed", "wednesday", "수", "수요일"],
  thu: ["thu", "thursday", "목", "목요일"], fri: ["fri", "friday", "금", "금요일"] };
const ALL = ["weekdays", "weekday", "평일", "all", "default", "매일"];
// 도구 호출 중간 단계가 객체나 배열을 JSON 문자열로 바꿔 넘기는 경우가 있어 먼저 풀어 둔다.
function unjson(v) {
  if (typeof v === "string") { const t = v.trim(); if (/^[\[{]/.test(t)) { try { return unjson(JSON.parse(t)); } catch { return v; } } return v; }
  if (Array.isArray(v)) return v.map(unjson);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unjson(x)]));
  return v;
}
function hm(t) {
  if (typeof t === "number") t = String(t);
  if (typeof t !== "string") return null;
  const m = t.trim().match(/^(\d{1,2})(?::|시\s*)?(\d{2})?/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2] || 0);
  if (h > 24 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}
function pair(v) {
  if (v == null) return null;
  if (typeof v === "string") { const parts = v.split(/\s*[~\-]\s*/); return parts.length === 2 ? pair(parts) : null; }
  const isT = (x) => typeof x === "number" || (typeof x === "string" && /^\s*\d{1,2}(:\d{2}|시(\s*\d{2}분?)?)?\s*$/.test(x));
  if (Array.isArray(v) && v.length === 2 && isT(v[0]) && isT(v[1])) { const a = hm(v[0]), b = hm(v[1]); return a && b ? [a, b] : null; }
  if (typeof v === "object" && !Array.isArray(v)) return pair([v.start ?? v.from ?? v.begin, v.end ?? v.to ?? v.until]);
  return null;
}
function segs(v) {
  if (v == null || v === false) return null;
  const one = pair(v);
  if (one) return [one];
  if (Array.isArray(v)) return v.map(pair).filter(Boolean);
  return null;
}
function weekOf(w, kind) {
  const out = {};
  if (w == null) return out;
  const val = (x) => (kind === "parent" ? (segs(x) || [])[0] || null : segs(x));
  if (Array.isArray(w) || typeof w === "string") { const v = val(w); if (v) for (const d of DAYS) out[d] = v; return out; }
  const keys = Object.keys(w);
  for (const k of keys) if (ALL.includes(k.toLowerCase())) { const v = val(w[k]); if (v) for (const d of DAYS) out[d] = v; }
  for (const d of DAYS) for (const k of keys) if (ALIAS[d].includes(k.toLowerCase())) { const v = val(w[k]); if (v) out[d] = v; else delete out[d]; }
  return out;
}
function normFamily(f) {
  const fam = unjson(f);
  if (!fam || !Array.isArray(fam.parents) || !Array.isArray(fam.children)) throw new Error("family.parents 와 family.children 이 필요합니다");
  fam.travelMin = Number(fam.travelMin) || 0;
  fam.parents = fam.parents.map((p, i) => ({ ...p, name: p.name || `부모${i + 1}`, week: weekOf(p.week ?? p.schedule ?? p.work, "parent") }));
  fam.children = fam.children.map((c, i) => ({ ...c, name: c.name || `아이${i + 1}`, needFrom: hm(c.needFrom) || undefined, needTo: hm(c.needTo) || undefined,
    week: weekOf(c.week ?? c.schedule ?? c.institutions, "child") }));
  const bad = fam.parents.filter((p) => !Object.keys(p.week).length).map((p) => p.name);
  if (bad.length === fam.parents.length) throw new Error(`부모 출퇴근 시각을 읽지 못했습니다(${bad.join(", ")}). parents[].week 를 {"mon":["08:00","19:00"], ...} 또는 {"weekdays":["08:00","19:00"]} 처럼 넣어 주세요`);
  return fam;
}

const DOWKO = { mon: "월", tue: "화", wed: "수", thu: "목", fri: "금", sat: "토", sun: "일" };

function plan(args) {
  args = unjson(args);
  const { family, year, month } = args;
  const fam = normFamily(family);
  const Y = Number(year), M = Number(month);
  if (!(Y >= 2020 && Y <= 2100 && M >= 1 && M <= 12)) throw new Error("year 와 month(1~12)를 숫자로 넣어 주세요");
  const applied = [];
  for (const n of args.notices || []) {
    const items = parseNotice(n.text || "", { year: Y, month: M, child: n.child || "" });
    const ov = toOverrides(items, fam);
    for (const [date, v] of Object.entries(ov)) {
      fam.overrides = fam.overrides || {};
      fam.overrides[date] = fam.overrides[date] || {};
      fam.overrides[date].children = { ...(fam.overrides[date].children || {}), ...v.children };
      for (const [c, segs] of Object.entries(v.children)) applied.push(`${date} ${c} 기관 일정 ${segs.map((s) => s.join("~")).join(", ")} 로 변경(통신문)`);
    }
  }
  const hol = args.holidays && args.holidays.length ? args.holidays : HOLIDAYS;
  const r = recommend(fam, Y, M, hol);
  return { ...r, fam, applied, holidaysUsed: hol.filter((d) => d.startsWith(`${Y}-${String(M).padStart(2, "0")}`)) };
}

// 날짜별 신청 줄이 같은 날을 한 묶음으로: 도구 결과를 짧게 해 빌더에서 잘리지 않게 한다
function groupRows(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, { dow: r.dow, items: [] });
    byDate.get(r.date).items.push(`${r.child} ${r.start}~${r.end}${r.together.length ? ` 동시돌봄 ${r.together.join(",")}` : ""}`);
  }
  const groups = new Map();
  for (const [date, v] of byDate) {
    const key = v.items.join("|");
    if (!groups.has(key)) groups.set(key, { items: v.items, dates: [] });
    groups.get(key).dates.push({ date, dow: v.dow });
  }
  const label = (d, short) => `${short ? d.date.slice(5) : d.date}(${DOWKO[d.dow]})`;
  const next = (a, b) => (Date.parse(b.date) - Date.parse(a.date)) === 86400000;
  return [...groups.values()].map((g) => {
    const ranges = [];
    let st = g.dates[0], prev = g.dates[0];
    for (const d of [...g.dates.slice(1), null]) {
      if (d && next(prev, d)) { prev = d; continue; }
      ranges.push(st === prev ? label(st) : `${label(st)}~${label(prev, true)}`);
      st = prev = d;
    }
    return { items: g.items, dates: g.dates.map((d) => d.date), ranges };
  });
}

// 같은 아이·같은 시각 신청을 매주 반복 일정 하나로(RRULE, 빠지는 날은 EXDATE): 88건이어도 몇 개 일정으로 짧게
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
function compactICS(rows, title = "아이돌봄") {
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//idolbom-secretary//KO", "CALSCALE:GREGORIAN",
    "BEGIN:VTIMEZONE", "TZID:Asia/Seoul", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:KST", "END:STANDARD", "END:VTIMEZONE"];
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.child}|${r.start}|${r.end}`;
    if (!groups.has(k)) groups.set(k, { r, dates: [] });
    groups.get(k).dates.push(r.date);
  }
  const ymd = (d) => d.replace(/-/g, "");
  const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  for (const { r, dates } of groups.values()) {
    dates.sort();
    const days = [...new Set(dates.map(dow))].sort();
    const have = new Set(dates);
    const ex = [];
    for (let t = Date.parse(`${dates[0]}T00:00:00Z`); t <= Date.parse(`${dates.at(-1)}T00:00:00Z`); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (days.includes(dow(d)) && !have.has(d)) ex.push(d);
    }
    const hm = (x) => x.replace(":", "") + "00";
    L.push("BEGIN:VEVENT", `UID:${ymd(dates[0])}-${r.start.replace(":", "")}-${encodeURIComponent(r.child)}@idolbom-secretary`,
      `DTSTART;TZID=Asia/Seoul:${ymd(dates[0])}T${hm(r.start)}`, `DTEND;TZID=Asia/Seoul:${ymd(dates[0])}T${hm(r.end)}`);
    if (dates.length > 1) L.push(`RRULE:FREQ=WEEKLY;BYDAY=${days.map((x) => BYDAY[x]).join(",")};UNTIL=${ymd(dates.at(-1))}T145959Z`);
    if (ex.length) L.push(`EXDATE;TZID=Asia/Seoul:${ex.map((d) => `${ymd(d)}T${hm(r.start)}`).join(",")}`);
    L.push(`SUMMARY:${title} ${r.child} ${r.start}-${r.end}`, `DESCRIPTION:${dates.length}건`, "END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.join(String.fromCharCode(13, 10));
}

function weekLine(w) {
  const fmt = (v) => (Array.isArray(v[0]) ? v.map((x) => x.join("~")).join("+") : v.join("~"));
  const parts = DAYS.map((d) => (w[d] ? fmt(w[d]) : "없음"));
  return parts.every((x) => x === parts[0]) ? `평일 ${parts[0]}` : DAYS.map((d, i) => `${DOWKO[d]} ${parts[i]}`).join(", ");
}

// 웹 화면으로 넘기는 링크: 가족 일정과 통신문 변경을 주소 뒤 조각(#plan=)에 담는다. 조각은 서버로 보내지지 않는다.
function planLink(fam, year, month) {
  const plan = { y: Number(year), m: Number(month), travelMin: fam.travelMin || 0, ignoreGapMin: fam.ignoreGapMin ?? 60,
    parents: fam.parents.map((x) => ({ name: x.name, week: x.week })),
    children: fam.children.map((c) => ({ name: c.name, needFrom: c.needFrom, needTo: c.needTo, week: c.week })),
    overrides: fam.overrides || {} };
  return `${SERVICE}#plan=${Buffer.from(JSON.stringify(plan), "utf8").toString("base64url")}`;
}

// 최소 2시간 규칙 때문에 신청이 다음 기관 시작 뒤까지 이어지는 줄을 알린다(계산은 그대로)
function overlapNotes(p) {
  const notes = [];
  for (const r of p.rows) {
    const c = p.fam.children.find((x) => x.name === r.child);
    const inst = p.fam.overrides?.[r.date]?.children?.[r.child] || c?.week?.[r.dow] || [];
    const hit = inst.find(([is, ie]) => r.start < ie && r.end > is);
    if (hit) notes.push(`참고: ${r.date} ${r.child} ${r.start}~${r.end} 신청은 1회 최소 2시간 규칙 때문에 기관 시작(${hit[0]}) 뒤까지 이어집니다. 돌보미가 기관까지 데려다주는 시간이 들어 있습니다.`);
  }
  return notes;
}

// 한국 시각 'YYYY-MM-DD HH:MM' (지난 알림 표시용, 계산 결과에는 쓰지 않음)
function seoulNow() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " "); }

function callTool(name, args = {}) {
  args = unjson(args);
  if (name === "parse_notice") {
    const items = parseNotice(String(args.text || ""), { year: Number(args.year), month: Number(args.month), child: args.child || "" });
    const rem = reminders(items);
    const lines = items.map((i) => `- [${i.kind}] ${i.date || "날짜 없음"}${i.until ? `~${i.until}` : ""}${i.time ? ` ${i.time}` : ""}: ${i.text}`);
    const now = seoulNow();
    const rl = rem.map((x) => `- ${x.at} ${x.item.kind}: ${x.item.text}${x.at < now ? " (이미 지난 시각)" : ""}`);
    const late = items.filter((i) => i.date && i.date < now.slice(0, 10));
    if (late.length) rl.push(`참고: 오늘(${now.slice(0, 10)}) 기준으로 날짜가 지난 항목 ${late.length}개`);
    const text = `통신문 항목 ${items.length}개\n${lines.join("\n")}\n\n미리 알림 ${rem.length}개\n${rl.join("\n")}`;
    return { text, data: { items, reminders: rem } };
  }
  if (name === "recommend_schedule") {
    const p = plan(args);
    const s = p.summary;
    const hours = Object.entries(s.hoursByChild).map(([c, h]) => `${c} ${h}시간`).join(", ");
    const groups = groupRows(p.rows);
    const rows = groups.flatMap((g, i) => [`[신청 묶음 ${i + 1}] ${g.dates.length}일: ${g.ranges.join(", ")}`, ...g.items.map((x) => `  - ${x}`)]);
    const text = [`${args.year}년 ${args.month}월 아이돌봄 신청 ${s.applications}건, ${s.days}일, ${hours}`,
      p.holidaysUsed.length ? `제외한 공휴일: ${p.holidaysUsed.join(", ")}` : "이 달 공휴일 없음(주말만 제외)",
      `읽은 입력: 이동 ${p.fam.travelMin}분 / ` + p.fam.parents.map((x) => `${x.name} ${weekLine(x.week)}`).join(" / ") + " / " + p.fam.children.map((x) => `${x.name} ${weekLine(x.week)}`).join(" / "),
      p.applied.length ? `통신문 반영: ${p.applied.join(" / ")}` : "통신문 반영: 없음",
      ...overlapNotes(p),
      `아래 묶음은 같은 시간으로 신청하는 날짜를 모은 것입니다. 날짜마다 각 줄을 1건씩 신청합니다(합계 ${s.applications}건).`,
      "", ...rows, "", `같은 신청표를 웹 화면에서 열기(표, 캘린더 파일 내려받기, 누리집 입력 도우미): ${planLink(p.fam, args.year, args.month)}`,
      "누리집 로그인과 제출 버튼은 부모가 직접 누릅니다."].join("\n");
    return { text, data: { summary: s, groups: groups.map((g) => ({ dates: g.dates, items: g.items })), applied: p.applied } };
  }
  if (name === "make_calendar") {
    const p = plan(args);
    const ics = compactICS(p.rows);
    const text = `${ics}

같은 신청표를 웹 화면에서 열기(표, 캘린더 파일 내려받기, 누리집 입력 도우미): ${planLink(p.fam, args.year, args.month)}`;
    return { text, data: { events: p.rows.length } };
  }
  throw Object.assign(new Error(`없는 도구: ${name}`), { code: -32602 });
}

function handle(msg) {
  const { id, method, params = {} } = msg || {};
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return err(-32600, "Invalid Request");
  if (id === undefined) return null; // 알림(notifications/*)은 응답 없음
  switch (method) {
    case "initialize": {
      const v = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return ok({ protocolVersion: v, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "idolbom-secretary", version: "1.9.0" } });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      try {
        const r = callTool(params.name, params.arguments || {});
        return ok({ content: [{ type: "text", text: r.text }], structuredContent: r.data, isError: false });
      } catch (e) {
        if (e.code === -32602) return err(-32602, e.message);
        return ok({ content: [{ type: "text", text: `입력 오류: ${e.message}` }], isError: true });
      }
    }
    default: return err(-32601, `Method not found: ${method}`);
  }
}

const server = http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (req.method === "GET" && (path === "/health" || path === "/healthz")) { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("ok"); }
  if (path !== "/mcp" && path !== "/") { res.writeHead(404); return res.end(); }
  if (req.method === "DELETE") { res.writeHead(200); return res.end(); }
  if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }); return res.end(); }
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 2e6) req.destroy(); });
  req.on("end", () => {
    let msg;
    try { msg = JSON.parse(body); } catch { res.writeHead(400, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })); }
    const out = Array.isArray(msg) ? msg.map(handle).filter(Boolean) : handle(msg);
    if (out === null || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(out));
  });
});
server.listen(PORT, "0.0.0.0", () => console.log(`idolbom-secretary MCP on :${PORT}/mcp`));
