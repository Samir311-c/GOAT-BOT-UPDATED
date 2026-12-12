const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");

const VIDEO_URL = "https://files.catbox.moe/ynm14f.mp4";
const VIDEO_PATH = path.join(__dirname, "cache", "help_video.mp4");
const ADMIN_NAME = "Ry Samir";

const ICONS = {
  ai: "🤖", anime: "🌸", "box chat": "💬", economy: "💰", "fun & social": "🎉",
  fun: "🎉", games: "🎮", game: "🎮", image: "🖼️", islamic: "🕌", love: "💖",
  media: "🎵", owner: "👑", rank: "🏆", system: "⚙️", tools: "🛠️", tts: "🗣️",
  utility: "🧰", info: "📊"
};

// downloads the video once and keeps it on disk
async function downloadVideo() {
  if (fs.existsSync(VIDEO_PATH)) return;
  await fs.ensureDir(path.dirname(VIDEO_PATH));
  const res = await axios.get(VIDEO_URL, { responseType: "arraybuffer", timeout: 60000 });
  await fs.writeFile(VIDEO_PATH, res.data);
}

// menu text cache: rebuilt only when role, prefix or command count changes
const menuCache = new Map();

function buildMenu(role, prefix) {
  const commands = global.GoatBot.commands;
  const key = `${role}|${prefix}|${commands.size}`;
  if (menuCache.has(key)) return menuCache.get(key);

  const groups = {};
  for (const [name, cmd] of commands) {
    if (cmd.config.role > role) continue;
    const cat = (cmd.config.category || "other").toLowerCase();
    (groups[cat] = groups[cat] || []).push(name);
  }

  let body = "╭━━━━━〔 ✨ NX AI MENU ✨ 〕━━━━━╮\n┃\n";
  let total = 0;
  for (const cat of Object.keys(groups).sort()) {
    const list = groups[cat].sort();
    total += list.length;
    body += `┣━━〔 ${ICONS[cat] || "📁"} ${cat.toUpperCase()} (${list.length}) 〕\n`;
    body += `┃ ${list.map(n => `〘 ${n} 〙`).join(" ")}\n┃\n`;
  }
  body += "┣━━〔 📊 INFO 〕━━━━━━━━━━━━━┫\n┃\n";
  body += `┃ 👑 Admin    : ${ADMIN_NAME}\n`;
  body += `┃ 💠 Prefix    : ${prefix}\n`;
  body += `┃ 📦 Commands  : ${total}\n`;
  body += "╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n";
  body += `💡 Tip: ${prefix}help <command> for details`;

  menuCache.clear();
  menuCache.set(key, body);
  return body;
}

module.exports = {
  config: {
    name: "help",
    aliases: ["menu", "cmds"],
    version: "3.1",
    author: "NX",
    countDown: 2,
    role: 0,
    description: { en: "Show the command menu with a video" },
    category: "system",
    guide: { en: "{pn} | {pn} <command>" }
  },

  // runs once when the bot starts: pre-download the video
  onLoad: async function () {
    try { await downloadVideo(); } catch (e) { console.error("help video preload failed:", e.message); }
  },

  onStart: async function ({ message, args, event, role }) {
    const prefix = global.utils.getPrefix(event.threadID) || global.GoatBot.config.prefix;

    // ---------- /help <command> ----------
    if (args[0]) {
      const name = args[0].toLowerCase();
      const commands = global.GoatBot.commands;
      const cmd = commands.get(name) || commands.get(global.GoatBot.aliases.get(name));
      if (!cmd) return message.reply(`❌ Command "${name}" not found.`);

      const c = cmd.config;
      const desc = typeof c.description === "object" ? (c.description.en || "") : (c.description || "");
      let guide = c.guide ? (c.guide.en || c.guide) : "";
      if (typeof guide === "string") guide = guide.replace(/\{pn\}/g, prefix + c.name);
      const roleText = ["Everyone", "Group admin", "Bot admin"][c.role] || "Everyone";

      return message.reply(
        `╭──── 📖 ${c.name.toUpperCase()} ────╮\n` +
        `┃ 📝 ${desc || "No description"}\n` +
        `┃ 📂 Category: ${c.category || "n/a"}\n` +
        `┃ 🔁 Aliases: ${(c.aliases || []).join(", ") || "none"}\n` +
        `┃ ⏱️ Cooldown: ${c.countDown || 1}s\n` +
        `┃ 🔐 Role: ${roleText}\n` +
        `┃ 💡 Usage: ${guide || prefix + c.name}\n` +
        `╰──────────────────╯`
      );
    }

    // ---------- main menu ----------
    const body = buildMenu(role, prefix);

    // video is on disk: send everything instantly
    if (fs.existsSync(VIDEO_PATH)) {
      try {
        return await message.reply({ body, attachment: fs.createReadStream(VIDEO_PATH) });
      } catch (e) {
        console.error("help send failed:", e.message);
        return message.reply(body);
      }
    }

    // video not cached yet: send the menu right away, download for next time
    downloadVideo().catch(() => {});
    return message.reply(body);
  }
};
