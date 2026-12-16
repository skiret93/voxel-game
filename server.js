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

// Серверный список общих животных
let nextAnimalId = 1;
const serverAnimals = new Map();

function initServerAnimals() {
  const initial = [
    { type: "cow", x: -4, z: -1, scale: 1, dim: "overworld" },
    { type: "pig", x: -1.5, z: -1, scale: 1, dim: "overworld" },
    { type: "sheep", x: 1, z: -1, scale: 1, dim: "overworld" },
    { type: "chicken", x: -4, z: 2, scale: 1, dim: "overworld" },
    { type: "rabbit", x: -1.5, z: 2, scale: 1, dim: "overworld" },
    { type: "horse", x: 1, z: 2, scale: 1, dim: "overworld" },
    { type: "fox", x: -3, z: 4, scale: 1, dim: "overworld" },
    { type: "fox", x: 2, z: 2, scale: 1, dim: "nether" }
  ];
  initial.forEach((a) => {
    const id = String(nextAnimalId++);
    serverAnimals.set(id, {
      id,
      type: a.type,
      x: a.x,
      y: 0.5,
      z: a.z,
      yaw: 0,
      scale: a.scale,
      dim: a.dim,
      hp: 3,
      grabbedBy: null,
      turned: false
    });
  });
}
initServerAnimals();

function broadcast(data, exceptWs = null) {
  const msg = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== exceptWs && client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

// Серверное блуждание свободных животных (обновляется 10 раз в секунду)
setInterval(() => {
  const updates = [];
  for (const a of serverAnimals.values()) {
    if (a.grabbedBy) continue; // Схваченными животными управляет игрок, который их держит
    if (Math.random() < 0.08) {
      a.yaw = Math.random() * Math.PI * 2;
    }
    const nx = a.x + Math.sin(a.yaw) * 0.12;
    const nz = a.z + Math.cos(a.yaw) * 0.12;
    if (Math.abs(nx) < 13 && Math.abs(nz) < 13) {
      a.x = nx;
      a.z = nz;
    } else {
      a.yaw += Math.PI;
    }
    updates.push(a);
  }
  if (updates.length > 0 && wss.clients.size > 0) {
    broadcast({ type: "animals_sync", animals: updates });
  }
}, 100);

wss.on("connection", (ws) => {
  const playerId = String(nextId++);
  players.set(playerId, {
    id: playerId,
    nick: `Игрок_${playerId}`,
    x: 0,
    y: 2.1,
    z: 6,
    yaw: 0,
    pitch: 0,
    dim: "overworld"
  });

  ws.send(JSON.stringify({
    type: "init",
    id: playerId,
    players: Array.from(players.values()),
    changes: Array.from(worldChanges.values()),
    animals: Array.from(serverAnimals.values())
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
      Object.assign(p, {
        x: msg.x,
        y: msg.y,
        z: msg.z,
        yaw: msg.yaw,
        pitch: msg.pitch ?? 0,
        dim: msg.dim
      });
      broadcast({ type: "player_update", player: p }, ws);
    }

    if (msg.type === "block_place") {
      const key = `${msg.x},${msg.y},${msg.z}`;
      const record = { action: "place", x: msg.x, y: msg.y, z: msg.z, id: msg.id, data: msg.data || {} };
      worldChanges.set(key, record);
      broadcast({ type: "block_place", ...record }, ws);
    }

    if (msg.type === "block_break") {
      const key = `${msg.x},${msg.y},${msg.z}`;
      const record = { action: "break", x: msg.x, y: msg.y, z: msg.z };
      worldChanges.set(key, record);
      broadcast({ type: "block_break", ...record }, ws);
    }

    if (msg.type === "chat") {
      const text = String(msg.text || "").trim().slice(0, 100);
      if (text) broadcast({ type: "chat", nick: p.nick, text });
    }

    // События животных по сети
    if (msg.type === "animal_update") {
      const a = serverAnimals.get(msg.id);
      if (a) {
        Object.assign(a, msg.patch);
        broadcast({ type: "animal_patched", id: a.id, patch: msg.patch }, ws);
      }
    }

    if (msg.type === "animal_spawn") {
      const id = String(nextAnimalId++);
      const newAnimal = {
        id,
        type: msg.animalType,
        x: msg.x,
        y: 0.5,
        z: msg.z,
        yaw: 0,
        scale: msg.scale || 0.55,
        dim: msg.dim || "overworld",
        hp: 3,
        grabbedBy: null,
        turned: false
      };
      serverAnimals.set(id, newAnimal);
      broadcast({ type: "animal_added", animal: newAnimal });
    }

    if (msg.type === "animal_remove") {
      if (serverAnimals.delete(msg.id)) {
        broadcast({ type: "animal_removed", id: msg.id });
      }
    }

    if (msg.type === "animal_pet") {
      broadcast({ type: "animal_petted", x: msg.x, y: msg.y, z: msg.z }, ws);
    }
  });

  ws.on("close", () => {
    players.delete(playerId);
    // Отпускаем животных, которых держал вышедший игрок
    for (const a of serverAnimals.values()) {
      if (a.grabbedBy === playerId) {
        a.grabbedBy = null;
        a.y = 0.5;
        a.turned = false;
        broadcast({ type: "animal_patched", id: a.id, patch: { grabbedBy: null, y: 0.5, turned: false } });
      }
    }
    broadcast({ type: "player_leave", id: playerId });
  });
});

server.listen(PORT, () => console.log("Сервер запущен на порту", PORT));
