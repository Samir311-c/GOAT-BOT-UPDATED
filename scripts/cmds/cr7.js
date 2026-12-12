Cmd install cr7.js const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");

const UA = "GoatBotCR7/1.0 (chat bot; contact: bot-owner)";

const CAPTIONS = [
	"🐐 5x Ballon d'Or winner. Still hungry.",
	"🏆 5x Champions League winner. Big stage, big player.",
	"🇵🇹 Euro 2016 champion with Portugal. The captain delivered.",
	"🚀 That overhead kick vs Juventus in 2018. Even their fans applauded.",
	"⚽ Portugal's all-time top international scorer.",
	"🔥 Real Madrid's all-time top scorer. Legend status.",
	"💪 Discipline, work ethic, mentality. That's CR7.",
	"👑 SIUUUU! The celebration the whole world copies."
];

const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function getPhotoUrl() {
	const base = "https://commons.wikimedia.org/w/api.php";
	const common = {
		action: "query",
		prop: "imageinfo",
		iiprop: "url|mime|size",
		iiurlwidth: 1000,
		format: "json"
	};

	const tries = [
		{ generator: "categorymembers", gcmtitle: "Category:Cristiano Ronaldo", gcmtype: "file", gcmlimit: 100 },
		{ generator: "search", gsrsearch: "Cristiano Ronaldo", gsrnamespace: 6, gsrlimit: 50 }
	];

	for (const extra of tries) {
		try {
			const { data } = await axios.get(base, {
				params: { ...common, ...extra },
				headers: { "User-Agent": UA },
				timeout: 15000
			});
			const pages = Object.values(data?.query?.pages || {});
			const photos = pages
				.map(p => p.imageinfo && p.imageinfo[0])
				.filter(i => i && i.mime === "image/jpeg" && i.width >= 600 && i.height >= 600 * 0.6)
				.map(i => i.thumburl || i.url);
			if (photos.length) return rand(photos);
		} catch (e) {}
	}
	return null;
}

module.exports = {
	config: {
		name: "cr7",
		aliases: ["ronaldo", "cristiano"],
		version: "1.1",
		author: "GoatBot",
		countDown: 5,
		role: 0,
		shortDescription: "Real Cristiano Ronaldo photos and iconic moments",
		longDescription: "Sends a real photo of Cristiano Ronaldo with an iconic moment caption.",
		category: "fun",
		guide: "{pn}"
	},

	onStart: async function ({ message }) {
		return sendCR7(message);
	}
};

async function sendCR7(message) {
	const cacheDir = path.join(__dirname, "cache");
	await fs.ensureDir(cacheDir);
	const file = path.join(cacheDir, `cr7_${Date.now()}.jpg`);

	try {
		const url = await getPhotoUrl();
		if (!url) throw new Error("no photo");

		const res = await axios.get(url, {
			responseType: "arraybuffer",
			headers: { "User-Agent": UA },
			timeout: 20000
		});
		await fs.writeFile(file, res.data);

		await message.reply({
			body: `${rand(CAPTIONS)}\n\n🐐 𝗖𝗥𝟳 • 𝗖𝗿𝗶𝘀𝘁𝗶𝗮𝗻𝗼 𝗥𝗼𝗻𝗮𝗹𝗱𝗼`,
			attachment: fs.createReadStream(file)
		});
	} catch (err) {
		await message.reply("❌ Couldn't load a CR7 photo right now. Try again!");
	} finally {
		fs.remove(file).catch(() => {});
	}
}
