 "use strict";
/**
 * reboot.js v2.0  -  Safe Soft Reboot (uptime does NOT reset)
 * Author : Zihad
 *
 * restart = process exits and starts again   -> uptime starts from 0
 * reboot  = process stays alive, internals are refreshed -> uptime keeps running
 *
 * Commands:
 *   reboot            -> safe reboot (reload files, clear stuck state)
 *   reboot force      -> same, but also reloads files that run timers
 *   reboot full       -> reboot + reconnect the Facebook listener
 *   reboot check      -> find broken (syntax error) files without reloading
 *   reboot status     -> uptime, RAM, reboot count, auto state
 *   reboot auto on    -> bot reboots itself when there is a problem
 *   reboot auto off   -> turn auto off
 *
 * Safety built in:
 *   - every file is syntax-checked BEFORE it is reloaded (a broken file never
 *     replaces a working command, the old one keeps running)
 *   - files with setInterval/cron are kept as they are (no duplicate timers)
 *   - failed reloads are restored from a snapshot
 *   - global timeout so a reboot can never hang forever
 *   - auto mode has a cooldown and an hourly limit (no reboot loops)
 */

const fs = require("fs-extra");
const path = require("path");
const os = require("os");
const vm = require("vm");
const Module = require("module");

// ================= SETTINGS =================
const AUTO_RAM_MB = 0;            // MB limit. 0 = automatic (80% of the container limit, else 1000MB)
const AUTO_ERROR_LIMIT = 4;       // auto reboot when this many errors happen in the window
const AUTO_ERROR_WINDOW = 120000; // 2 minutes
const AUTO_COOLDOWN = 180000;     // minimum gap between two auto reboots (3 minutes)
const AUTO_MAX_PER_HOUR = 4;      // auto mode stops itself after this many reboots in 1 hour
const CHECK_EVERY = 15000;        // check every 15 seconds
const REBOOT_TIMEOUT = 45000;     // a reboot is cancelled if it takes longer than this
const RELOGIN_TIMEOUT = 30000;    // listener reconnect timeout
const KEEP_TIMER_FILES = true;    // do not reload files that use timers/cron
const SKIP_FILES = ["reboot.js"]; // never reloaded
// ============================================

const DB = path.join(__dirname, "cache", "reboot.json");
const TIMER_RX = /setInterval\s*\(|cron\.schedule|scheduleJob\s*\(|new\s+CronJob/;

// RAM limit used by auto mode
function ramLimit() {
  if (AUTO_RAM_MB > 0) return AUTO_RAM_MB;
  const files = ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"];
  for (const f of files) {
    try {
      const v = Number(fs.readFileSync(f, "utf8").trim());
      const mb = v / 1048576;
      if (isFinite(mb) && mb > 64 && mb < os.totalmem() / 1048576) return Math.round(mb * 0.8);
    } catch (e) {}
  }
  return 1000;
}

const S = global.__rebootState || (global.__rebootState = {
  busy: false, errors: [], lastAuto: 0, autoLog: [], ctx: null, timer: null, hooked: false
});

// ---------- small helpers ----------
function readDB() {
  const def = { auto: false, threadID: null, count: 0, last: null, reason: null };
  try { return Object.assign(def, fs.readJsonSync(DB)); }
  catch (e) { return def; }
}
function writeDB(d) {
  try {
    fs.ensureDirSync(path.dirname(DB));
    const tmp = DB + ".tmp";
    fs.writeJsonSync(tmp, d);
    fs.moveSync(tmp, DB, { overwrite: true });
  } catch (e) {}
}
function fmt(sec) {
  sec = Math.floor(sec);
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (d ? d + "d " : "") + h + "h " + m + "m " + s + "s";
}
function withTimeout(promise, ms, label) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + " timed out")), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}
const fallbackLang = (k) => k;

// returns null if OK, or the error message
function syntaxError(file) {
  try {
    const src = fs.readFileSync(file, "utf8");
    new vm.Script(Module.wrap(src), { filename: file });
    return null;
  } catch (e) {
    return String(e && e.message ? e.message : e).split("\n")[0].slice(0, 80);
  }
}
function listFiles() {
  const out = [];
  for (const folder of ["cmds", "events"]) {
    const dir = path.join(process.cwd(), "scripts", folder);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".js") || f.endsWith("eg.js") || SKIP_FILES.includes(f)) continue;
      out.push({ folder, name: f.slice(0, -3), file: path.join(dir, f) });
    }
  }
  return out;
}

// ---------- the actual soft reboot ----------
async function runReboot(opts) {
  const res = { ok: true, loaded: 0, kept: 0, broken: [], failed: [], relogin: null };
  const G = global.GoatBot || {};
  const U = global.utils || {};
  const c = S.ctx || {};
  const api = c.api || G.fcaApi;
  const getLang = c.getLang || fallbackLang;

  // 1) clear stuck reply/reaction state
  for (const k of ["onReply", "onReaction"]) {
    try { if (G[k] && typeof G[k].clear === "function") G[k].clear(); } catch (e) {}
  }

  // 2) snapshot (restore if a reload goes wrong)
  const snap = {};
  for (const k of ["commands", "aliases", "eventCommands"]) {
    try { if (G[k] instanceof Map) snap[k] = new Map(G[k]); } catch (e) {}
  }

  // 3) reload files, safely
  if (typeof U.loadScripts === "function") {
    for (const it of listFiles()) {
      // 3a) syntax check first: a broken file never replaces a working one
      const bad = syntaxError(it.file);
      if (bad) { res.broken.push(it.name + " (" + bad + ")"); continue; }

      // 3b) timer/cron files are left running (avoids duplicate timers)
      if (KEEP_TIMER_FILES && !opts.force) {
        let src = "";
        try { src = fs.readFileSync(it.file, "utf8"); } catch (e) {}
        if (TIMER_RX.test(src)) { res.kept++; continue; }
      }

      try {
        if (typeof U.unloadScripts === "function") {
          try { U.unloadScripts(it.folder, it.name, G.configCommands, getLang); } catch (e) {}
        }
        const r = U.loadScripts(
          it.folder, it.name, U.log, G.configCommands, api,
          c.threadModel, c.userModel, c.dashBoardModel, c.globalModel,
          c.usersData, c.threadsData, c.dashBoardData, c.globalData, getLang
        );
        if (r && r.status === "failed") res.failed.push(it.name);
        else res.loaded++;
      } catch (e) {
        res.failed.push(it.name);
      }
    }
    // put back anything that disappeared
    for (const k of Object.keys(snap)) {
      try { for (const [key, val] of snap[k]) if (!G[k].has(key)) G[k].set(key, val); } catch (e) {}
    }
  }

  // 4) (full only) reconnect the Facebook listener
  if (opts.full) {
    if (typeof G.reLoginBot === "function") {
      try {
        if (G.Listening && typeof G.Listening.stopListening === "function") {
          try { G.Listening.stopListening(); } catch (e) {}
        }
        await withTimeout(Promise.resolve(G.reLoginBot()), RELOGIN_TIMEOUT, "Listener reconnect");
        res.relogin = true;
      } catch (e) { res.relogin = false; res.err = e.message; }
    } else res.relogin = false;
  }

  // 5) free memory (only works if started with --expose-gc)
  try { if (typeof global.gc === "function") global.gc(); } catch (e) {}
  S.errors = [];
  return res;
}

async function softReboot(reason, opts) {
  opts = opts || {};
  if (S.busy) return { ok: false, busy: true, loaded: 0, kept: 0, broken: [], failed: [] };
  S.busy = true;
  const t0 = Date.now();
  let res;
  try {
    res = await withTimeout(runReboot(opts), REBOOT_TIMEOUT, "Reboot");
  } catch (e) {
    res = { ok: false, err: e.message, loaded: 0, kept: 0, broken: [], failed: [] };
  }
  res.ms = Date.now() - t0;
  try {
    const d = readDB();
    d.count = (d.count || 0) + 1;
    d.last = Date.now();
    d.reason = reason || "manual";
    writeDB(d);
  } catch (e) {}
  S.busy = false;
  return res;
}

function resultText(r, reason) {
  if (r.busy) return "⏳ A reboot is already running, please wait a moment.";
  const lines = [
    r.ok ? "✅ Reboot complete" : "⚠️ Reboot problem: " + (r.err || "unknown"),
    "⏱ Uptime running: " + fmt(process.uptime()) + " (not reset)",
    "📦 Reloaded: " + r.loaded + " files" + (r.kept ? " | kept running: " + r.kept : "")
  ];
  if (r.broken.length) lines.push("🛑 Broken (old version kept): " + r.broken.slice(0, 4).join(", ") + (r.broken.length > 4 ? " +" + (r.broken.length - 4) : ""));
  if (r.failed.length) lines.push("❌ Failed: " + r.failed.slice(0, 5).join(", ") + (r.failed.length > 5 ? " +" + (r.failed.length - 5) : ""));
  if (r.relogin === true) lines.push("🔌 Listener: reconnected");
  if (r.relogin === false) lines.push("🔌 Listener: could not reconnect" + (r.err ? " (" + r.err + ")" : ""));
  lines.push("⚡ Took: " + r.ms + "ms");
  if (reason) lines.push("📝 Reason: " + reason);
  return lines.join("\n");
}

// ---------- Auto monitor ----------
function hookErrors() {
  if (S.hooked) return;
  S.hooked = true;
  try { process.on("uncaughtExceptionMonitor", () => S.errors.push(Date.now())); } catch (e) {}
  try { process.on("unhandledRejection", () => S.errors.push(Date.now())); } catch (e) {}
}

function sendTo(threadID, text) {
  try {
    const api = (S.ctx && S.ctx.api) || (global.GoatBot && global.GoatBot.fcaApi);
    if (api && threadID) api.sendMessage(text, threadID);
  } catch (e) {}
}

function startMonitor() {
  hookErrors();
  if (S.timer) clearInterval(S.timer);
  S.timer = setInterval(async () => {
    try {
      const d = readDB();
      if (!d.auto) return;
      const now = Date.now();
      S.errors = S.errors.filter(t => now - t < AUTO_ERROR_WINDOW);
      S.autoLog = S.autoLog.filter(t => now - t < 3600000);
      const rss = process.memoryUsage().rss / 1048576;

      let why = null;
      if (rss > ramLimit()) why = "RAM too high (" + rss.toFixed(0) + "MB)";
      else if (S.errors.length >= AUTO_ERROR_LIMIT) why = S.errors.length + " errors happened";

      if (!why || S.busy || now - S.lastAuto < AUTO_COOLDOWN) return;

      // loop protection: too many auto reboots in one hour -> stop auto mode
      if (S.autoLog.length >= AUTO_MAX_PER_HOUR) {
        d.auto = false; writeDB(d);
        clearInterval(S.timer); S.timer = null;
        sendTo(d.threadID, "🛑 Auto Reboot turned OFF\n" + AUTO_MAX_PER_HOUR +
          " auto reboots happened in 1 hour, so the problem is not fixed by rebooting.\nCheck the bot logs, then use: reboot auto on");
        return;
      }

      S.lastAuto = now;
      S.autoLog.push(now);
      const r = await softReboot("auto: " + why, {});
      sendTo(d.threadID, "🤖 Auto Reboot\n" + resultText(r, why));
    } catch (e) {}
  }, CHECK_EVERY);
}

// ---------- Command ----------
module.exports = {
  config: {
    name: "reboot",
    aliases: ["rb", "softrestart"],
    version: "2.0",
    author: "Zihad",
    countDown: 5,
    role: 2,
    description: { en: "Safe soft reboot - fixes the bot without resetting uptime" },
    category: "owner",
    guide: {
      en: "{pn} | {pn} force | {pn} full | {pn} check | {pn} status | {pn} auto on/off"
    }
  },

  onLoad: function (ctx) {
    try { if (ctx && ctx.api) S.ctx = Object.assign({}, S.ctx || {}, ctx); } catch (e) {}
    hookErrors();
    if (readDB().auto) startMonitor();
  },

  onStart: async function (ctx) {
    const { api, message, event, args } = ctx;
    S.ctx = Object.assign({}, S.ctx || {}, ctx); // keep what reload needs

    const sub = (args[0] || "").toLowerCase();

    // ---- check (syntax check only, nothing is reloaded) ----
    if (sub === "check") {
      const files = listFiles();
      const bad = [];
      for (const it of files) {
        const e = syntaxError(it.file);
        if (e) bad.push(it.name + " (" + e + ")");
      }
      return message.reply(bad.length
        ? "🛑 " + bad.length + " broken file(s) out of " + files.length + ":\n" + bad.slice(0, 15).join("\n")
        : "✅ All " + files.length + " files are OK (no syntax errors).");
    }

    // ---- status ----
    if (sub === "status" || sub === "info") {
      const d = readDB();
      const rss = process.memoryUsage().rss / 1048576;
      return message.reply([
        "📊 Reboot Status",
        "⏱ Uptime: " + fmt(process.uptime()),
        "🔁 Total reboots: " + (d.count || 0),
        "🕒 Last reboot: " + (d.last ? new Date(d.last).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }) : "none"),
        "💾 Bot RAM: " + rss.toFixed(0) + "MB / auto-reboot limit " + ramLimit() + "MB",
        "🖥 Server free RAM: " + (os.freemem() / 1048576).toFixed(0) + "MB",
        "🤖 Auto reboot: " + (d.auto ? "ON ✅" : "OFF ❌")
      ].join("\n"));
    }

    // ---- auto on/off ----
    if (sub === "auto") {
      const v = (args[1] || "").toLowerCase();
      const d = readDB();
      if (v === "on") {
        d.auto = true; d.threadID = event.threadID; writeDB(d);
        S.autoLog = [];
        startMonitor();
        return message.reply(
          "✅ Auto Reboot is ON\n" +
          "• When RAM goes above " + ramLimit() + "MB\n" +
          "• When " + AUTO_ERROR_LIMIT + " errors happen within 2 minutes\n" +
          "The bot reboots itself (uptime will not reset) and reports in this chat.\n" +
          "Safety: it turns itself off after " + AUTO_MAX_PER_HOUR + " auto reboots in 1 hour."
        );
      }
      if (v === "off") {
        d.auto = false; writeDB(d);
        if (S.timer) { clearInterval(S.timer); S.timer = null; }
        return message.reply("❌ Auto Reboot is OFF.");
      }
      return message.reply("Usage: reboot auto on / reboot auto off");
    }

    // ---- reboot / force / full ----
    const full = sub === "full";
    const force = sub === "force";
    const wait = await message.reply(full ? "🔄 Full reboot in progress..." : "🔄 Rebooting...");
    const r = await softReboot("manual", { full, force });
    try { if (wait && wait.messageID) await api.unsendMessage(wait.messageID); } catch (e) {}
    return message.reply(resultText(r));
  }
};
