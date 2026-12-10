// railway.js v2 — GoatBot command: Railway FULL LIVE monitor
// Author: Zihad

const os = require("os");
const fs = require("fs");
const https = require("https");
const util = require("util");

// ================= CONFIG =================
const PLAN_RAM_MB = 0;            // Railway plan RAM in MB (e.g. 512). 0 = auto-detect
const PLAN_VCPU = 1;              // CPU % base when no cgroup limit is found
const RAILWAY_API_TOKEN = process.env.RAILWAY_API_TOKEN || ""; // optional (deploy / deploylogs)
const LIVE_INTERVAL = 5000;       // ms between live updates
const LIVE_MAX_MIN = 60;          // live auto-stops after this many minutes (0 = never)
const ALERT_COOLDOWN = 300000;    // ms between alerts
const LIMITS = { lag: 200, cpu: 85, ram: 85, ping: 1500, disk: 90 };
// ==========================================

const LIVE = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const push = (arr, v, max) => { arr.push(v); if (arr.length > max) arr.shift(); };

function whereOf(line) {
  for (const m of String(line).matchAll(/([\w.\-\/]+\.js):(\d+)(?::\d+)?/g)) {
    if (/node_modules|internal\//.test(m[1])) continue;
    return m[1].split("/").pop() + ":" + m[2];
  }
  return "";
}

function netBytes() {
  try {
    let rx = 0, tx = 0;
    for (const l of fs.readFileSync("/proc/net/dev", "utf8").split("\n").slice(2)) {
      const p = l.trim().split(/\s+/);
      if (!p[0] || p[0].startsWith("lo:")) continue;
      rx += Number(p[1]) || 0; tx += Number(p[9]) || 0;
    }
    return { rx, tx };
  } catch (e) { return null; }
}

function readNum(p) {
  try {
    const s = fs.readFileSync(p, "utf8").trim();
    if (s === "max") return null;
    const n = Number(s);
    return isFinite(n) ? n : null;
  } catch (e) { return null; }
}

function cpuCores() {
  try {
    const s = fs.readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(" ");
    if (s[0] !== "max") return Math.max(0.1, Number(s[0]) / Number(s[1]));
  } catch (e) {}
  return PLAN_VCPU || 1;
}

function memInfo() {
  const host = os.totalmem();
  let limit = readNum("/sys/fs/cgroup/memory.max");
  let used = readNum("/sys/fs/cgroup/memory.current");
  if (!limit || !used) {
    const l1 = readNum("/sys/fs/cgroup/memory/memory.limit_in_bytes");
    const u1 = readNum("/sys/fs/cgroup/memory/memory.usage_in_bytes");
    if (l1) limit = l1;
    if (u1) used = u1;
  }
  if (PLAN_RAM_MB > 0) limit = PLAN_RAM_MB * 1048576;
  if (!limit || limit > host) limit = host;
  const pm = process.memoryUsage();
  if (!used) used = pm.rss;
  return { used, limit, pct: Math.min(used / limit * 100, 100), rss: pm.rss, heap: pm.heapUsed, heapTotal: pm.heapTotal };
}

function diskInfo() {
  try {
    if (!fs.statfsSync) return null;
    const s = fs.statfsSync(process.cwd());
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    if (!total) return null;
    return { total, used: total - free, pct: (total - free) / total * 100 };
  } catch (e) { return null; }
}

function handles() {
  try { return process.getActiveResourcesInfo ? process.getActiveResourcesInfo().length : process._getActiveHandles().length; }
  catch (e) { return 0; }
}

function init() {
  if (global.__railwayMon2) return global.__railwayMon2;
  const mon = {
    hist: { cpu: [], ram: [], lag: [], net: [] },
    errors: [], logs: [], errCount: 0, warnCount: 0,
    msgTimes: [], msgTotal: 0, net: { rx: 0, tx: 0 },
    alertThreads: new Set(), lastAlert: 0, api: null
  };
  global.__railwayMon2 = mon;

  for (const k of ["log", "warn", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => {
      try {
        const line = a.map(x => typeof x === "string" ? x : (x && x.stack) || util.inspect(x, { depth: 1 }))
          .join(" ").replace(/\x1b\[[0-9;]*m/g, "").slice(0, 400);
        push(mon.logs, { t: Date.now(), k, line }, 80);
        if (k === "error") { push(mon.errors, { t: Date.now(), line, where: whereOf(line) }, 40); mon.errCount++; }
        if (k === "warn") mon.warnCount++;
      } catch (e) {}
      return orig(...a);
    };
  }
  process.on("uncaughtExceptionMonitor", e => {
    const line = "CRASH: " + ((e && e.stack) || e);
    push(mon.errors, { t: Date.now(), line, where: whereOf(line) }, 40); mon.errCount++;
  });
  if (process.listenerCount("unhandledRejection") > 0) {
    process.on("unhandledRejection", e => {
      const line = "REJECTION: " + ((e && e.stack) || e);
      push(mon.errors, { t: Date.now(), line, where: whereOf(line) }, 40); mon.errCount++;
    });
  }

  let lastCpu = process.cpuUsage(), lastT = process.hrtime.bigint(), lastTick = Date.now();
  let lastNet = netBytes(), lastNetT = Date.now();
  const iv = setInterval(() => {
    const now = Date.now();
    const lag = Math.max(0, now - lastTick - 2000); lastTick = now;
    const cu = process.cpuUsage(lastCpu);
    const t = process.hrtime.bigint();
    const el = Number(t - lastT) / 1000;
    lastCpu = process.cpuUsage(); lastT = t;
    const cpu = Math.min((cu.user + cu.system) / el / cpuCores() * 100, 100);
    const ram = memInfo().pct;
    push(mon.hist.cpu, cpu, 30); push(mon.hist.ram, ram, 30); push(mon.hist.lag, lag, 30);

    const nb = netBytes();
    if (nb && lastNet) {
      const sec = Math.max((now - lastNetT) / 1000, 0.1);
      mon.net = { rx: Math.max(0, nb.rx - lastNet.rx) / 1024 / sec, tx: Math.max(0, nb.tx - lastNet.tx) / 1024 / sec };
      push(mon.hist.net, mon.net.rx + mon.net.tx, 30);
    }
    lastNet = nb; lastNetT = now;

    try { checkAlert(mon); } catch (e) {}
  }, 2000);
  if (iv.unref) iv.unref();
  return mon;
}

function checkAlert(mon) {
  if (!mon.alertThreads.size || !mon.api) return;
  const now = Date.now();
  if (now - mon.lastAlert < ALERT_COOLDOWN) return;
  const avg3 = a => { const s = a.slice(-3); return s.length ? s.reduce((x, y) => x + y, 0) / s.length : 0; };
  const r = [];
  if (avg3(mon.hist.cpu) > LIMITS.cpu) r.push(`CPU ${avg3(mon.hist.cpu).toFixed(0)}% বেশি`);
  if (avg3(mon.hist.ram) > LIMITS.ram) r.push(`RAM ${avg3(mon.hist.ram).toFixed(0)}% প্রায় ভর্তি`);
  if (avg3(mon.hist.lag) > LIMITS.lag * 3) r.push(`বট খুব স্লো (lag ${avg3(mon.hist.lag).toFixed(0)}ms)`);
  const e60 = mon.errors.filter(e => e.t > now - 60000);
  if (e60.length >= 3) r.push(`১ মিনিটে ${e60.length}টি error` + (e60[e60.length - 1].where ? ` (${e60[e60.length - 1].where})` : ""));
  if (!r.length) return;
  mon.lastAlert = now;
  for (const tid of mon.alertThreads) {
    try { mon.api.sendMessage("🔴 RAILWAY ALERT\n" + r.join("\n"), tid); } catch (e) {}
  }
}

function ping(host) {
  return new Promise(res => {
    const t = Date.now();
    const r = https.request({ host, path: "/", method: "HEAD", timeout: 5000 }, rs => { rs.resume(); res(Date.now() - t); });
    r.on("timeout", () => { r.destroy(); res(-1); });
    r.on("error", () => res(-1));
    r.end();
  });
}

const mb = b => (b / 1048576).toFixed(0) + " MB";
const gb = b => (b / 1073741824).toFixed(1) + " GB";
const kbs = v => v >= 1024 ? (v / 1024).toFixed(1) + " MB/s" : v.toFixed(0) + " KB/s";
const bar = (p, w = 10) => { const f = Math.round(Math.min(100, Math.max(0, p)) / 100 * w); return "█".repeat(f) + "░".repeat(w - f); };
const spark = (arr, max) => {
  const c = "▁▂▃▄▅▆▇█";
  const m = Math.max(max, 1);
  return arr.slice(-20).map(v => c[Math.min(7, Math.floor(Math.min(v, m) / m * 7.99))]).join("") || "-";
};
const dur = s => {
  s = Math.floor(s);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return (d ? d + "d " : "") + (h ? h + "h " : "") + (m ? m + "m " : "") + (!d && !h ? sec + "s" : "");
};
const tm = t => new Date(t).toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka" });
const lastOf = a => a.length ? a[a.length - 1] : 0;
const avgOf = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;

const lvl = (p, lim = LIMITS.ram) => p >= lim ? "🟥" : p >= 60 ? "🟨" : "🟩";
const ebar = (p, w = 8, lim) => {
  let f = Math.min(w, Math.round(Math.max(0, p) / 100 * w));
  if (p >= 1 && f < 1) f = 1;
  return lvl(p, lim).repeat(f) + "⬜".repeat(w - f);
};
const trend = a => {
  if (a.length < 4) return "→";
  const n = avgOf(a.slice(-2)), o = avgOf(a.slice(-6, -2));
  return n > o * 1.15 + 1 ? "↗" : n < o * 0.85 - 1 ? "↘" : "→";
};

// Task-Manager style graph: 4 rows x 12 columns, newest sample on the right
const G_ROWS = 4, G_COLS = 12;
function graph(arr, lim) {
  const s = arr.slice(-G_COLS);
  while (s.length < G_COLS) s.unshift(0);
  const hs = s.map(v => v >= 1 ? Math.min(G_ROWS, Math.max(1, Math.ceil(v / 100 * G_ROWS))) : 0);
  const rows = [];
  for (let r = G_ROWS; r >= 1; r--) rows.push(hs.map((h, i) => h >= r ? lvl(s[i], lim) : "⬛").join(""));
  return rows;
}

// top processes inside the container (Linux /proc)
function procList() {
  try {
    const out = [];
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = fs.readFileSync(`/proc/${d}/status`, "utf8");
        const name = (st.match(/^Name:\s+(.+)$/m) || [])[1];
        const rss = (st.match(/^VmRSS:\s+(\d+)\s+kB/m) || [])[1];
        if (name && rss) out.push({ pid: Number(d), name, rss: Number(rss) * 1024 });
      } catch (e) {}
    }
    return out.sort((x, y) => y.rss - x.rss).slice(0, 3);
  } catch (e) { return []; }
}

async function snapshot(delay, liveTag) {
  const mon = init();
  const m = memInfo(), dk = diskInfo();
  const cpu = lastOf(mon.hist.cpu), lag = lastOf(mon.hist.lag);
  const [fb, net] = await Promise.all([ping("www.facebook.com"), ping("www.google.com")]);
  const now = Date.now();
  while (mon.msgTimes.length && mon.msgTimes[0] < now - 60000) mon.msgTimes.shift();
  const errHour = mon.errors.filter(x => x.t > now - 3600000).length;

  const problems = [], slow = [];
  if (cpu > LIMITS.cpu) problems.push(`CPU ${cpu.toFixed(0)}%`);
  if (m.pct > LIMITS.ram) problems.push(`RAM ${m.pct.toFixed(0)}%`);
  if (dk && dk.pct > LIMITS.disk) problems.push(`Disk ${dk.pct.toFixed(0)}%`);
  if (fb === -1) problems.push("Facebook নেই");
  else if (fb > LIMITS.ping) slow.push(`FB ${fb}ms`);
  if (net === -1) problems.push("নেট নেই");
  if (lag > LIMITS.lag) slow.push(`Lag ${lag}ms`);
  if (errHour >= 5) problems.push(`${errHour} error/ঘণ্টা`);
  if (delay != null && delay > 5000) slow.push(`মেসেজ ${(delay / 1000).toFixed(1)}s দেরি`);

  let state = "🟢 ভালো চলছে";
  if (slow.length) state = "🟡 স্লো: " + slow.join(", ");
  if (problems.length) state = "🔴 সমস্যা: " + problems.concat(slow).join(", ");

  const e = process.env;
  const onRailway = !!(e.RAILWAY_ENVIRONMENT || e.RAILWAY_SERVICE_NAME || e.RAILWAY_PROJECT_ID);
  const svc = onRailway
    ? `${e.RAILWAY_SERVICE_NAME || "service"} · ${e.RAILWAY_ENVIRONMENT_NAME || e.RAILWAY_ENVIRONMENT || "env"}` + (e.RAILWAY_REPLICA_REGION ? ` · ${e.RAILWAY_REPLICA_REGION}` : "")
    : "Railway নয় (লোকাল)";

  const L = [
    "╭──「 🖥 RAILWAY TASK MANAGER 」",
    `│ ${state}`,
    `│ 🛰 ${svc}`,
    `├──「 ⚙️ CPU  ${Math.round(cpu)}%  ${trend(mon.hist.cpu)} 」`
  ];
  for (const r of graph(mon.hist.cpu, LIMITS.cpu)) L.push(`│ ${r}`);
  L.push(`├──「 🧠 RAM  ${Math.round(m.pct)}%  ${trend(mon.hist.ram)} 」`);
  for (const r of graph(mon.hist.ram, LIMITS.ram)) L.push(`│ ${r}`);
  L.push(`│ ${mb(m.used)} / ${mb(m.limit)}`);
  if (dk) L.push(`│ 💾 Disk ${Math.round(dk.pct)}% ${ebar(dk.pct, 6, LIMITS.disk)}`);
  L.push(
    "├──「 🌐 Network 」",
    `│ ⬇ ${kbs(mon.net.rx)} · ⬆ ${kbs(mon.net.tx)}`,
    `│ FB ${fb === -1 ? "❌" : fb + "ms"} · Net ${net === -1 ? "❌" : net + "ms"} · Lag ${lag}ms`
  );
  const pl = procList();
  if (pl.length) {
    L.push("├──「 📋 Processes 」");
    for (const p of pl) L.push(`│ ${p.pid === process.pid ? "🤖" : "▫️"} ${String(p.name).slice(0, 12)} · ${mb(p.rss)}`);
  }
  L.push("├──「 ❗ Errors 」");
  const le = mon.errors[mon.errors.length - 1];
  if (!le) L.push("│ ✅ কোনো error নেই");
  else {
    L.push(`│ ${mon.errCount} total · ${errHour}/1h · ${mon.warnCount} warn`);
    L.push(`│ 📍 ${le.where || "?"} · ${tm(le.t)}`);
  }
  L.push(`╰─ ⏱ ${dur(process.uptime())} · 💬 ${mon.msgTimes.length}/min · 🕐 ${tm(now)}`);
  if (liveTag) L.push(liveTag);
  return L.join("\n");
}

function gql(query, variables) {
  return new Promise((res, rej) => {
    const body = JSON.stringify({ query, variables });
    const r = https.request({
      host: "backboard.railway.com", path: "/graphql/v2", method: "POST", timeout: 10000,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + RAILWAY_API_TOKEN, "Content-Length": Buffer.byteLength(body) }
    }, rs => {
      let d = ""; rs.on("data", c => d += c);
      rs.on("end", () => { try { res(JSON.parse(d)); } catch (er) { rej(new Error("Railway API bad response")); } });
    });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", rej);
    r.write(body); r.end();
  });
}

async function deployInfo() {
  const e = process.env;
  const B = [
    "╭───「 🚀 DEPLOY 」",
    `│ Deployment : ${e.RAILWAY_DEPLOYMENT_ID ? e.RAILWAY_DEPLOYMENT_ID.slice(0, 8) : "-"}`,
    `│ Commit     : ${e.RAILWAY_GIT_COMMIT_SHA ? e.RAILWAY_GIT_COMMIT_SHA.slice(0, 7) : "-"}`,
    `│ Domain     : ${e.RAILWAY_PUBLIC_DOMAIN || "-"}`,
    `│ Region     : ${e.RAILWAY_REPLICA_REGION || "-"}`
  ];
  if (!RAILWAY_API_TOKEN) {
    B.push("╰─ ℹ️ deploy history চাইলে RAILWAY_API_TOKEN দাও");
    return B.join("\n");
  }
  try {
    const r = await gql(
      "query($input: DeploymentListInput!){ deployments(first:5, input:$input){ edges{ node{ id status createdAt } } } }",
      { input: { projectId: e.RAILWAY_PROJECT_ID, serviceId: e.RAILWAY_SERVICE_ID, environmentId: e.RAILWAY_ENVIRONMENT_ID } }
    );
    if (r.errors) throw new Error(r.errors[0].message);
    B.push("├─ শেষ ৫টি deploy");
    for (const { node } of r.data.deployments.edges) {
      const ic = node.status === "SUCCESS" ? "✅" : /FAIL|CRASH/.test(node.status) ? "❌" : "⏳";
      B.push(`│ ${ic} ${node.status} · ${tm(node.createdAt)} ${new Date(node.createdAt).toLocaleDateString("en-GB", { timeZone: "Asia/Dhaka" })}`);
    }
    B.push("╰─────");
  } catch (err) { B.push(`╰─ ❌ API error: ${String(err.message).slice(0, 80)}`); }
  return B.join("\n");
}

async function deployLogs(n) {
  if (!RAILWAY_API_TOKEN) return "ℹ️ Railway এর নিজের log দেখতে RAILWAY_API_TOKEN লাগবে (ফাইলের উপরে বা Railway Variables এ দাও)।";
  const id = process.env.RAILWAY_DEPLOYMENT_ID;
  if (!id) return "❌ RAILWAY_DEPLOYMENT_ID পাওয়া যায়নি — বট Railway তে চলছে তো?";
  try {
    const r = await gql("query($id:String!,$limit:Int){ deploymentLogs(deploymentId:$id, limit:$limit){ timestamp message severity } }", { id, limit: n });
    if (r.errors) throw new Error(r.errors[0].message);
    const rows = r.data.deploymentLogs || [];
    if (!rows.length) return "📜 কোনো log নেই।";
    return "📜 Railway Deploy Logs\n\n" + rows.map(l =>
      `${/error/i.test(l.severity) ? "❌" : /warn/i.test(l.severity) ? "⚠️" : "•"} ${tm(l.timestamp)} ${String(l.message).replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 110)}`).join("\n");
  } catch (err) { return "❌ API error: " + String(err.message).slice(0, 100); }
}

async function runLive(api, message, event) {
  const tid = event.threadID, token = {};
  LIVE.set(tid, token); // replaces any older live in this thread
  const canEdit = typeof api.editMessage === "function";
  const stopAt = LIVE_MAX_MIN > 0 ? Date.now() + LIVE_MAX_MIN * 60000 : Infinity;
  const tag = n => `🔴 LIVE #${n} · বন্ধ: railway stop`;
  const first = await message.reply(await snapshot(Date.now() - Number(event.timestamp || Date.now()), tag(1), true));
  let mid = first && first.messageID;
  for (let i = 2; ; i++) {
    await sleep(LIVE_INTERVAL);
    if (LIVE.get(tid) !== token) return;
    if (Date.now() > stopAt) {
      LIVE.delete(tid);
      return message.reply(`⏹ Live ${LIVE_MAX_MIN} মিনিট পর বন্ধ হয়েছে। আবার চালাতে: railway live`);
    }
    let text;
    try { text = await snapshot(null, tag(i), true); } catch (er) { continue; }
    if (LIVE.get(tid) !== token) return;
    if (canEdit && mid) {
      try { await new Promise((ok, no) => api.editMessage(text, mid, er => er ? no(er) : ok())); continue; } catch (er) {}
    }
    try { if (mid) await api.unsendMessage(mid); } catch (er) {}
    try { const s = await message.reply(text); mid = s && s.messageID; } catch (er) {}
  }
}

init();

module.exports = {
  config: {
    name: "railway",
    aliases: ["rw", "rail"],
    version: "2.2",
    author: "Zihad",
    countDown: 5,
    role: 0,
    shortDescription: { en: "Railway task manager (live)" },
    longDescription: { en: "Non-stop live CPU, RAM, speed, traffic, errors (with location) and logs of the bot on Railway" },
    category: "system",
    guide: { en: "{pn} | {pn} live | {pn} stop | {pn} errors | {pn} logs | {pn} deploy | {pn} deploylogs | {pn} alert on/off | {pn} restart" }
  },

  // counts every message so the monitor can show messages/min
  onChat: async function ({ api, event }) {
    const mon = init();
    mon.api = api;
    mon.msgTimes.push(Date.now());
    mon.msgTotal++;
  },

  onStart: async function ({ api, event, args, message }) {
    const sub = (args[0] || "").toLowerCase();
    const mon = init();
    mon.api = api;
    const admins = ((global.GoatBot && global.GoatBot.config && global.GoatBot.config.adminBot) || []).map(String);
    const isAdmin = admins.includes(String(event.senderID));

    try {
      if (sub === "live") return await runLive(api, message, event);

      if (sub === "stop") {
        LIVE.delete(event.threadID);
        return message.reply("⏹ Live বন্ধ করা হয়েছে।");
      }

      if (sub === "errors" || sub === "error") {
        if (!mon.errors.length) return message.reply("✅ এখনো কোনো error ধরা পড়েনি।");
        const out = mon.errors.slice(-8).reverse().map((x, i) =>
          `${i + 1}. ⏰ ${tm(x.t)}${x.where ? "  📍 " + x.where : ""}\n   ${x.line.split("\n")[0].slice(0, 160)}`);
        return message.reply(`❗ শেষ ${out.length}টি error (মোট ${mon.errCount})\n\n` + out.join("\n\n"));
      }

      if (sub === "logs" || sub === "log") {
        const n = Math.min(Math.max(parseInt(args[1]) || 12, 1), 30);
        if (!mon.logs.length) return message.reply("📜 এখনো কোনো log নেই।");
        const out = mon.logs.slice(-n).map(l =>
          `${l.k === "error" ? "❌" : l.k === "warn" ? "⚠️" : "•"} ${tm(l.t)} ${l.line.split("\n")[0].slice(0, 110)}`);
        return message.reply("📜 শেষ logs\n\n" + out.join("\n"));
      }

      if (sub === "deploy" || sub === "info") return message.reply(await deployInfo());
      if (sub === "deploylogs" || sub === "dlogs") return message.reply(await deployLogs(Math.min(parseInt(args[1]) || 15, 30)));

      if (sub === "alert") {
        if (!isAdmin) return message.reply("⛔ শুধু বট অ্যাডমিন।");
        const on = (args[1] || "").toLowerCase();
        if (on === "on") { mon.alertThreads.add(event.threadID); return message.reply("🔔 এই গ্রুপে Alert চালু। CPU/RAM/স্লো/error বাড়লেই এখানে জানাবো।"); }
        if (on === "off") { mon.alertThreads.delete(event.threadID); return message.reply("🔕 এই গ্রুপে Alert বন্ধ।"); }
        return message.reply(`🔔 Alert: ${mon.alertThreads.has(event.threadID) ? "চালু" : "বন্ধ"}\nrailway alert on / off`);
      }

      if (sub === "clear") {
        if (!isAdmin) return message.reply("⛔ শুধু বট অ্যাডমিন।");
        mon.errors.length = 0; mon.logs.length = 0; mon.errCount = 0; mon.warnCount = 0;
        return message.reply("🧹 Error/log কাউন্টার পরিষ্কার হয়েছে।");
      }

      if (sub === "restart") {
        if (!isAdmin) return message.reply("⛔ শুধু বট অ্যাডমিন restart করতে পারবে।");
        await message.reply("🔄 বট restart হচ্ছে...");
        return setTimeout(() => process.exit(2), 1500);
      }

      if (sub === "help") {
        return message.reply(
          "🚂 RAILWAY কমান্ড\n\n" +
          "railway — এখনকার অবস্থা\n" +
          "railway live — নন-স্টপ লাইভ (থামাতে: railway stop)\n" +
          "railway errors — error + কোন ফাইল/লাইনে\n" +
          "railway logs [সংখ্যা] — বটের শেষ log\n" +
          "railway deploy — deploy তথ্য\n" +
          "railway deploylogs — Railway এর নিজের log (token লাগে)\n" +
          "railway alert on/off — সমস্যা হলে নিজে জানাবে (অ্যাডমিন)\n" +
          "railway restart / clear — অ্যাডমিন"
        );
      }

      return message.reply(await snapshot(Date.now() - Number(event.timestamp || Date.now()), null, true));
    } catch (err) {
      return message.reply("❌ railway error: " + String(err.message || err).slice(0, 150));
    }
  }
};
