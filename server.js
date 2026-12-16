const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  const filePath = path.join(__dirname, "public", "index.html");
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end("Ошибка загрузки игры");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(content);
  });
});

const wss = new WebSocket.Server({ server });
const players = new Map();
const worldChanges = new Map();
let nextId = 1;

function broadcast(data, exceptWs = null) {
  const msg = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== exceptWs && client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

wss.on("connection", (ws) => {
  const playerId = String(nextId++);
  players.set(playerId, { id: playerId, nick: `Игрок_${playerId}`, x: 0, y: 2.1, z: 6, yaw: 0, dim: "overworld" });

  ws.send(JSON.stringify({
    type: "init",
    id: playerId,
    players: Array.from(players.values()),
    changes: Array.from(worldChanges.values())
  }));

  broadcast({ type: "player_join", player: players.get(playerId) }, ws);

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const p = players.get(playerId);
    if (!p) return;

    if (msg.type === "set_nick") {
      p.nick = String(msg.nick || `Игрок_${playerId}`).slice(0, 16);
      broadcast({ type: "player_update", player: p });
    }
    if (msg.type === "move") {
      Object.assign(p, { x: msg.x, y: msg.y, z: msg.z, yaw: msg.yaw, dim: msg.dim });
      broadcast({ type: "player_update", player: p }, ws);
    }
    if (msg.type === "block_place") {
      const record = { action: "place", x: msg.x, y: msg.y, z: msg.z, id: msg.id, data: msg.data || {} };
      worldChanges.set(`${msg.x},${msg.y},${msg.z}`, record);
      broadcast({ type: "block_place", ...record }, ws);
    }
    if (msg.type === "block_break") {
      const record = { action: "break", x: msg.x, y: msg.y, z: msg.z };
      worldChanges.set(`${msg.x},${msg.y},${msg.z}`, record);
      broadcast({ type: "block_break", ...record }, ws);
    }
    if (msg.type === "chat") {
      const text = String(msg.text || "").trim().slice(0, 100);
      if (text) broadcast({ type: "chat", nick: p.nick, text });
    }
  });

  ws.on("close", () => {
    players.delete(playerId);
    broadcast({ type: "player_leave", id: playerId });
  });
});

server.listen(PORT, () => console.log("Сервер запущен на порту", PORT));
