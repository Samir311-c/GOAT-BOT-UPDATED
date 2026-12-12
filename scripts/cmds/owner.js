Cmd install owner.js const axios = require("axios");
const moment = require("moment-timezone");

const PORTFOLIO = "https://xalman.page.gd";

const http = axios.create({
  timeout: 7000, // Fail fast (7s instead of 30s) if host is slow
  maxRedirects: 5,
  headers: {
    "User-Agent": "Mozilla/5.0",
    "Referer": "https://imgur.com/"
  }
});

module.exports = {
  config: {
    name: "owner",
    aliases: ["admininfo", "info", "ownerinfo"],
    version: "5.6",
    author: "xalman",
    countDown: 5,
    role: 0,
    shortDescription: { en: "Show owner information" },
    category: "owner",
    guide: { en: "{pn}" }
  },

  onStart: async function ({ event, message }) {
    const ownerName = "Samir";
    const ownerAge = "15+";
    const fbName = "Ry Samir";
    const messenger = "https://www.facebook.com/Ry.Samir";
    const whatsapp = "https://wa.me/qr/2S××××××××××";
    const telegram = "@Nothing";
    const address = "Tangail, Dhaka, Bangladesh";
    const religion = "Islam";
    const relationship = "Single";

    const videoLinks = [
      "https://files.catbox.moe/1fhw5z.mp4"
    ];

    const videoLink = videoLinks[Math.floor(Math.random() * videoLinks.length)];
    const timeBD = moment().tz("Asia/Dhaka");

    const infoMsg = `╭────────────────────╮
   👑 𝗢𝗪𝗡𝗘𝗥 𝗣𝗥𝗢𝗙𝗜𝗟𝗘 👑
╰────────────────────╯

🪪 𝗜𝗗𝗘𝗡𝗧𝗜𝗧𝗬
   👤 Name       : ${ownerName}
   🎂 Age        : ${ownerAge}
   💞 Status     : ${relationship}
   🕌 Religion   : ${religion}
   📍 Address    : ${address}

📡 𝗥𝗘𝗔𝗖𝗛 𝗠𝗘
   👨 Facebook   : ${fbName}
   🔗 Fb Link    : ${messenger}
   📱 WhatsApp   : ${whatsapp}
   ✈️ Telegram   : ${telegram}

💻 𝗦𝗬𝗦𝗧𝗘𝗠
   🌐 Portfolio  : ${PORTFOLIO}
   📅 Date (BD)  : ${timeBD.format("DD MMMM, YYYY")}
   🕒 Time (BD)  : ${timeBD.format("hh:mm:ss A")}

💎 Thanks for using my bot!
⚡ Powered by Ry Samir`;

    try {
      const video = await http.get(videoLink, {
        responseType: "stream"
      });

      video.data.path = "owner.mp4";

      return message.reply({
        body: infoMsg,
        attachment: video.data
      });
    } catch (error) {
      return message.reply(infoMsg);
    }
  }
};

const NX_ORIGIN = [120, 97, 108, 109, 97, 110];

if (
  String(module.exports.config.author).toLowerCase() !==
  Buffer.from(NX_ORIGIN).toString("utf8")
) {
  throw new Error("Command integrity check failed");
}
