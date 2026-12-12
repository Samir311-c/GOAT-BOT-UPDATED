const os = require("os");
const fs = require("fs-extra");
const path = require("path");
const { createCanvas } = require("canvas");

// RAM history for the chart (one sample per minute)
const history = [];
const sample = () => {
  const t = os.totalmem();
  history.push(((t - os.freemem()) / t) * 100);
  if (history.length > 7) history.shift();
};
sample();
setInterval(sample, 60 * 1000).unref();

function rr(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function glass(c, x, y, w, h, r, a = 0.1) {
  rr(c, x, y, w, h, r);
  const g = c.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, `rgba(255,255,255,${a + 0.08})`);
  g.addColorStop(1, `rgba(255,255,255,${a * 0.5})`);
  c.fillStyle = g;
  c.fill();
  c.lineWidth = 1.5;
  c.strokeStyle = "rgba(255,255,255,0.28)";
  c.stroke();
}

function glow(c, x, y, r, color) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = g;
  c.fillRect(x - r, y - r, r * 2, r * 2);
}

function cut(s, n) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

async function draw(d) {
  const W = 980, H = 700;
  const canvas = createCanvas(W, H);
  const c = canvas.getContext("2d");

  // background
  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#04171e");
  bg.addColorStop(0.5, "#0e4a5c");
  bg.addColorStop(1, "#1d7f95");
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  glow(c, 150, 120, 320, "rgba(120,220,240,0.35)");
  glow(c, 820, 600, 340, "rgba(40,160,150,0.35)");
  glow(c, 500, 350, 260, "rgba(190,255,60,0.07)");

  // vertical glass bar
  glass(c, 40, 100, 100, 500, 28, 0.1);
  c.save();
  c.translate(105, 350);
  c.rotate(-Math.PI / 2);
  c.fillStyle = "rgba(255,255,255,0.4)";
  c.font = "bold 62px sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText("UPTIME", 0, 0);
  c.restore();

  // ---------- phone 1: system ----------
  const p1 = { x: 180, y: 50, w: 360, h: 600 };
  glass(c, p1.x, p1.y, p1.w, p1.h, 44, 0.09);
  c.fillStyle = "#02090c";
  rr(c, p1.x + p1.w / 2 - 45, p1.y + 14, 90, 24, 12);
  c.fill();

  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillStyle = "#fff";
  c.font = "bold 26px sans-serif";
  c.fillText("System", p1.x + 28, p1.y + 85);
  c.font = "14px sans-serif";
  c.fillStyle = "rgba(255,255,255,0.6)";
  c.fillText("Live stats of your bot host", p1.x + 28, p1.y + 108);

  // add-pill
  c.fillStyle = "rgba(190,255,60,0.9)";
  rr(c, p1.x + p1.w - 120, p1.y + 62, 92, 30, 15);
  c.fill();
  c.fillStyle = "#0b2a1a";
  c.font = "bold 13px sans-serif";
  c.textAlign = "center";
  c.fillText("● ONLINE", p1.x + p1.w - 74, p1.y + 82);

  const tiles = [
    ["CPU", `${d.cores} cores`, cut(d.cpu, 18), true],
    ["RAM", `${d.usedMem} MB`, `of ${d.totalMem} MB`, false],
    ["Platform", d.platform, d.arch, false],
    ["Node.js", d.node, `Prefix  ${d.prefix}`, false]
  ];
  tiles.forEach((t, i) => {
    const tx = p1.x + 24 + (i % 2) * 160;
    const ty = p1.y + 140 + Math.floor(i / 2) * 190;
    glass(c, tx, ty, 150, 175, 24, t[3] ? 0.35 : 0.1);
    const dark = t[3];
    c.textAlign = "left";
    c.fillStyle = dark ? "#0b2a33" : "rgba(255,255,255,0.65)";
    c.font = "bold 14px sans-serif";
    c.fillText(t[0], tx + 16, ty + 30);
    c.fillStyle = dark ? "#04171e" : "#fff";
    c.font = "bold 24px sans-serif";
    c.fillText(cut(String(t[1]), 9), tx + 16, ty + 100);
    c.fillStyle = dark ? "#1b4a57" : "rgba(255,255,255,0.55)";
    c.font = "12px sans-serif";
    c.fillText(cut(String(t[2]), 18), tx + 16, ty + 125);
    // toggle
    c.fillStyle = dark ? "rgba(0,0,0,0.35)" : "rgba(255,255,255,0.25)";
    rr(c, tx + 100, ty + 130, 32, 26, 13);
    c.fill();
    c.fillStyle = "#fff";
    c.beginPath();
    c.arc(tx + 116, ty + 143, 8, 0, Math.PI * 2);
    c.fill();
  });

  // nav
  glass(c, p1.x + 24, p1.y + p1.h - 70, p1.w - 48, 48, 24, 0.12);
  c.fillStyle = "#c4ff3d";
  rr(c, p1.x + 100, p1.y + p1.h - 64, 110, 36, 18);
  c.fill();
  c.fillStyle = "#0b2a1a";
  c.font = "bold 14px sans-serif";
  c.textAlign = "center";
  c.fillText("Device", p1.x + 155, p1.y + p1.h - 41);

  // ---------- phone 2: uptime ----------
  const p2 = { x: 580, y: 50, w: 360, h: 600 };
  glass(c, p2.x, p2.y, p2.w, p2.h, 44, 0.09);
  c.fillStyle = "#02090c";
  rr(c, p2.x + p2.w / 2 - 45, p2.y + 14, 90, 24, 12);
  c.fill();

  c.textAlign = "left";
  c.fillStyle = "#fff";
  c.font = "bold 28px sans-serif";
  c.fillText("Hi, Admin", p2.x + 28, p2.y + 85);
  c.font = "14px sans-serif";
  c.fillStyle = "rgba(255,255,255,0.6)";
  c.fillText("Welcome to your GoatBot", p2.x + 28, p2.y + 108);

  // uptime card
  glass(c, p2.x + 24, p2.y + 130, p2.w - 48, 150, 26, 0.1);
  c.fillStyle = "#fff";
  c.font = "bold 18px sans-serif";
  c.fillText("Bot 
