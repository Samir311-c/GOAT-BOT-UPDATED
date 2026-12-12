const axios = require("axios");
const FormData = require("form-data");

// ====== EDIT THESE TWO LINES ======
const API_URL = "https://my-album-jabed.vercel.app"; // no trailing slash
const API_KEY = "JABED500";                        // same as ADMIN_KEY on Vercel
// ==================================

const http = axios.create({ baseURL: API_URL, timeout: 120000, headers: { "x-api-key": API_KEY } });
const isUrl = s => /^https?:\/\/\S+$/i.test(s || "");
const isCatbox = s => /^https?:\/\/([\w-]+\.)?catbox\.moe\//i.test(s || "");
const KIND = { video: "video", audio: "audio", photo: "photo", animated_image: "gif", sticker: "sticker", file: "file" };
const errText = e => (e.response && e.response.data && e.response.data.error) || e.message;

// 𝗕𝗼𝗹𝗱 𝗳𝗼𝗻𝘁 like your list design
function bold(s) {
  return String(s).replace(/[A-Za-z0-9]/g, c => {
    const n = c.charCodeAt(0);
    if (n >= 65 && n <= 90) return String.fromCodePoint(0x1d5d4 + n - 65);
    if (n >= 97 && n <= 122) return String.fromCodePoint(0x1d5ee + n - 97);
    return String.fromCodePoint(0x1d7ec + n - 48);
  });
}
const pad2 = n => (n < 10 ? "0" + n : "" + n);

function listText(folders) {
  const lines = folders.map((f, i) => `║ ${f.icon} ${bold(pad2(i + 1))}. ${bold(f.title)} 🐤`);
  return (
    "╔══════════════════════╗\n" +
    `║ 🎵 ${bold("Album Video List")} 🎶\n` +
    "╠══════════════════════╣\n" +
    lines.join("\n") + "\n" +
    "╚══════════════════════╝\n" +
    "🔰 নাম্বার লিখে রিপ্লাই দিন, অথবা লিখুন: album <নাম>"
  );
}

async function sendMedia(message, folder, n) {
  let data;
  try {
    data = (await http.get("/api/album", { params: { type: folder, n } })).data;
  } catch (e) {
    const msg = errText(e);
    return message.reply(`❌ ${msg}\n📂 ফোল্ডার লিস্ট দেখতে লিখুন: album`);
  }
  try {
    const stream = await global.utils.getStreamFromURL(data.url);
    return message.reply({
      body: `${data.icon} ${data.title}  •  #${data.number}/${data.total}`,
      attachment: stream
    });
  } catch (e) {
    return message.reply(`⚠️ মিডিয়া পাঠানো যায়নি (লিংক নষ্ট হতে পারে)।\n🔗 ${data.url}\n#${data.number} (${data.title})`);
  }
}

// Upload a file straight to catbox from the bot (no size limit here, the bot is not on Vercel)
async function uploadCatbox(buffer, kind, url) {
  const valid = ["mp4", "mov", "webm", "mkv", "3gp", "mp3", "m4a", "ogg", "wav", "opus", "aac", "gif", "jpg", "jpeg", "png", "webp"];
  let ext = "";
  try { ext = (new URL(url).pathname.split(".").pop() || "").toLowerCase(); } catch (e) {}
  if (!valid.includes(ext)) ext = { video: "mp4", audio: "mp3", gif: "gif", photo: "jpg" }[kind] || "jpg";
  const fd = new FormData();
  fd.append("reqtype", "fileupload");
  fd.append("fileToUpload", buffer, { filename: "media_" + Date.now() + "." + ext });
  const up = await axios.post("https://catbox.moe/user/api.php", fd, {
    headers: fd.getHeaders(), maxBodyLength: Infinity, maxContentLength: Infinity, timeout: 600000
  });
  const link = String(up.data).trim();
  if (!/^https?:\/\//.test(link)) throw new Error("catbox: " + link.slice(0, 100));
  return link;
}

// Save one media. Order: 1) your own storage via the server  2) small direct upload  3) catbox from the bot.
// Catbox links are always saved as they are.
async function saveToServer(folder, att) {
  if (isCatbox(att.url)) {
    const r = await http.post("/api/add", { category: folder, url: att.url, kind: att.kind, fetch: false });
    return Object.assign({ via: "catbox link" }, r.data);
  }
  const errors = [];
  try {
    const r = await http.post("/api/add", { category: folder, url: att.url, kind: att.kind, fetch: true });
    return Object.assign({ via: "own storage" }, r.data);
  } catch (e) { errors.push("storage: " + errText(e)); }

  let buf = null;
  try {
    const dl = await axios.get(att.url, { responseType: "arraybuffer", timeout: 300000, maxContentLength: Infinity });
    buf = Buffer.from(dl.data);
  } catch (e) { errors.push("download: " + errText(e)); }

  if (buf && buf.length <= 4 * 1024 * 1024) {
    try {
      const ext = { video: "mp4", audio: "mp3", gif: "gif", photo: "jpg" }[att.kind] || "bin";
      const r = await http.post("/api/upload", buf, {
        params: { category: folder, name: "media_" + Date.now() + "." + ext },
        headers: { "Content-Type": "application/octet-stream" }, maxBodyLength: Infinity
      });
      return Object.assign({ via: "own storage" }, r.data);
    } catch (e) { errors.push("direct: " + errText(e)); }
  }

  if (buf) {
    try {
      const link = await uploadCatbox(buf, att.kind, att.url);
      const r = await http.post("/api/add", { category: folder, url: link, kind: att.kind, fetch: false });
      return Object.assign({ via: "catbox" }, r.data);
    } catch (e) { errors.push("catbox: " + errText(e)); }
  }
  throw new Error(errors.join(" | "));
}

module.exports = {
  config: {
    name: "album",
    version: "3.0.0",
    role: 0,
    author: "JABED VAO",
    countDown: 5,
    description: "Own album: folders of videos / voices / photos saved on my own server",
    category: "media",
    guide: {
      en:
        "{pn} → folder list\n" +
        "{pn} <folder> → random media\n" +
        "{pn} <folder> <number> → media by number\n" +
        "{pn} add <folder> (reply to media) → save permanently\n" +
        "{pn} add <folder> <link> → save by link (catbox etc.)\n" +
        "{pn} stats → totals by type\n" +
        "{pn} create <folder> → new folder\n" +
        "{pn} delete <folder> confirm → delete folder\n" +
        "{pn} remove <folder> <number> → delete one media\n" +
        "(add/create/delete/remove: bot admin only)"
    }
  },

  onStart: async function ({ api, event, args, message, role }) {
    const sub = (args[0] || "").toLowerCase();

    // ---- folder list ----
    if (!args[0] || sub === "list") {
      let folders;
      try {
        folders = (await http.get("/api/folders")).data;
      } catch (e) {
        return message.reply("❌ সার্ভারে কানেক্ট করা যাচ্ছে না: " + errText(e));
      }
      if (!folders.length) return message.reply("📭 এখনো কোনো ফোল্ডার নেই।\n➕ বানাতে: album create <নাম>");
      const info = await message.reply(listText(folders));
      global.GoatBot.onReply.set(info.messageID, {
        commandName: this.config.name,
        messageID: info.messageID,
        author: event.senderID,
        folders: folders.map(f => f.key)
      });
      return;
    }

    // ---- totals by type ----
    if (sub === "stats" || sub === "info") {
      try {
        const db = (await http.get("/api/all")).data;
        const names = { video: "🎬 Video", photo: "🖼️ Photo", audio: "🎵 Audio", gif: "🎞️ GIF", sticker: "😀 Sticker", file: "📄 Other" };
        const count = {}; let total = 0;
        Object.keys(db.categories).forEach(k => db.categories[k].forEach(it => { const t = names[it.kind] ? it.kind : "file"; count[t] = (count[t] || 0) + 1; total++; }));
        const lines = Object.keys(names).map(t => `${names[t]}: ${count[t] || 0}`);
        return message.reply(`📊 Album Stats\n━━━━━━━━━━━━━━━\n📁 Folders: ${Object.keys(db.categories).length}\n📦 Total: ${total}\n${lines.join("\n")}`);
      } catch (e) {
        return message.reply("❌ " + errText(e));
      }
    }

    // ---- create folder ----
    if (sub === "create" || sub === "new") {
      if (role < 2) return message.reply("❌ শুধু বটের অ্যাডমিন ফোল্ডার বানাতে পারবে।");
      let parts = args.slice(1);
      let icon = "📁";
      if (parts.length > 1 && /\p{Extended_Pictographic}/u.test(parts[parts.length - 1])) icon = parts.pop();
      const title = parts.join(" ").trim();
      if (!title) return message.reply("⚠️ ফোল্ডারের নাম দিন। উদাহরণ: album create Cricket Video 🏏");
      try {
        const r = (await http.post("/api/folder", { title, icon })).data;
        return message.reply(`✅ ফোল্ডার তৈরি হয়েছে: ${r.icon} ${r.title}`);
      } catch (e) {
        return message.reply("❌ " + errText(e));
      }
    }

    // ---- delete folder ----
    if (sub === "delete") {
      if (role < 2) return message.reply("❌ শুধু বটের অ্যাডমিন ফোল্ডার মুছতে পারবে।");
      let parts = args.slice(1);
      const confirmed = parts.length && parts[parts.length - 1].toLowerCase() === "confirm";
      if (confirmed) parts.pop();
      const name = parts.join(" ").trim();
      if (!name) return message.reply("⚠️ ফোল্ডারের নাম দিন।");
      if (!confirmed) return message.reply(`⚠️ "${name}" ফোল্ডার আর এর সব মিডিয়া মুছে যাবে।\nনিশ্চিত হলে লিখুন: album delete ${name} confirm`);
      try {
        await http.delete("/api/category", { params: { name } });
        return message.reply(`🗑️ "${name}" ফোল্ডার মুছে ফেলা হয়েছে।`);
      } catch (e) {
        return message.reply("❌ " + errText(e));
      }
    }

    // ---- add media ----
    if (sub === "add") {
      if (role < 2) return message.reply("❌ শুধু বটের অ্যাডমিন মিডিয়া যোগ করতে পারবে।");

      let rest = args.slice(1);
      let link = null;
      if (rest.length && isUrl(rest[rest.length - 1])) link = rest.pop();
      const folder = rest.join(" ").trim();
      if (!folder) return message.reply("⚠️ ফোল্ডারের নাম দিন।\nউদাহরণ: album add cricket (মিডিয়ায় রিপ্লাই দিয়ে)\nঅথবা: album add anime <লিংক>");

      const items = [];
      if (link) {
        items.push({ url: link, kind: undefined });
      } else {
        const atts = (event.messageReply && event.messageReply.attachments) || [];
        for (const a of atts) {
          const url = a.url || a.previewUrl;
          if (url) items.push({ url, kind: KIND[a.type] });
        }
      }
      if (!items.length) return message.reply("⚠️ কোনো ভিডিও/ভয়েস/ছবিতে রিপ্লাই দিন, অথবা শেষে লিংক দিন।");

      await message.reply(`⏳ ${items.length}টা মিডিয়া "${folder}" এ সেভ হচ্ছে...`);

      let ok = 0, fail = 0, lastErr = "", created = false;
      const numbers = [], via = new Set();
      for (const it of items) {
        try {
          const r = await saveToServer(folder, it);
          numbers.push("#" + r.number);
          if (r.via) via.add(r.via);
          if (r.created) created = true;
          ok++;
        } catch (e) {
          fail++;
          lastErr = errText(e);
        }
      }
      let txt = `✅ সেভ হয়েছে: ${ok}টা → ${folder}`;
      if (created) txt += "\n📁 নতুন ফোল্ডার তৈরি হয়েছে";
      if (numbers.length) txt += `\n🔢 নাম্বার: ${numbers.join(", ")}`;
      if (via.size) txt += `\n📦 কোথায় সেভ: ${[...via].join(", ")}`;
      if (fail) txt += `\n❌ ব্যর্থ: ${fail}টা (${lastErr})`;
      return message.reply(txt);
    }

    // ---- remove one media ----
    if (sub === "remove" || sub === "del") {
      if (role < 2) return message.reply("❌ শুধু বটের অ্যাডমিন মুছতে পারবে।");
      const rest = args.slice(1);
      const num = parseInt(rest[rest.length - 1], 10);
      if (rest.length < 2 || !Number.isFinite(num)) return message.reply("⚠️ উদাহরণ: album remove cricket 3");
      const folder = rest.slice(0, -1).join(" ");
      try {
        const m = (await http.get("/api/album", { params: { type: folder, n: num } })).data;
        await http.delete("/api/item", { params: { id: m.id } });
        return message.reply(`🗑️ মুছে ফেলা হয়েছে: ${m.title} #${m.number}\n(এর পরের মিডিয়ার নাম্বার ১ করে কমে গেছে)`);
      } catch (e) {
        return message.reply("❌ " + errText(e));
      }
    }

    // ---- show media: album <folder> [number] ----
    let parts = args.slice();
    let n;
    if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) n = parseInt(parts.pop(), 10);
    return sendMedia(message, parts.join(" "), n);
  },

  onReply: async function ({ api, event, Reply, message }) {
    if (event.senderID !== Reply.author) return;
    const n = parseInt((event.body || "").trim(), 10);
    const key = Reply.folders[n - 1];
    if (!key) return message.reply(`⚠️ 1 থেকে ${Reply.folders.length} এর মধ্যে একটা নাম্বার লিখুন।`);
    try { api.unsendMessage(Reply.messageID); } catch (e) {}
    return sendMedia(message, key);
  }
};
