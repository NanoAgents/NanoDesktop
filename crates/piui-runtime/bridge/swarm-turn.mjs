// One heavy command at a time for the agents of all swarms on this computer
// (ADR-113): node swarm-turn.mjs "<command line>"
// The turn is a named pipe or socket, so it ends with the process that holds it.
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

// Together under the ten minutes an agent's tool allows one command.
const WAIT_MS = Number(process.env.NANO_TURN_WAIT_MS) || 240_000;
const RUN_MS = Number(process.env.NANO_TURN_RUN_MS) || 330_000;
const NAME = process.env.NANO_TURN_NAME || "nano-swarm-turn";
const NO_TURN = 75;
const windows = process.platform === "win32";
// The line is read by the shell the agent wrote it for.
const shell = windows && process.env.MSYSTEM ? "bash" : true;
const place = windows ? `\\\\.\\pipe\\${NAME}-${userInfo().username}` : join(tmpdir(), `${NAME}-${userInfo().uid}.sock`);

const say = (text) => writeSync(2, `${text}\n`);

const take = () => new Promise((resolve, reject) => {
  const server = createServer((socket) => socket.destroy());
  server.once("error", (error) => (error.code === "EADDRINUSE" ? resolve(false) : reject(error)));
  server.listen(place, () => resolve(true));
});

// A socket file outlives a killed holder; a pipe does not.
const abandoned = () => new Promise((resolve) => {
  if (windows) return resolve(false);
  const socket = connect(place);
  socket.once("connect", () => { socket.destroy(); resolve(false); });
  socket.once("error", (error) => resolve(error.code === "ECONNREFUSED"));
});

function stop(root) {
  if (windows) {
    spawnSync("taskkill", ["/pid", String(root), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "";
  const pairs = listed.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [root];
  for (const parent of tree) for (const [pid, of] of pairs) if (of === parent && !tree.includes(pid)) tree.push(pid);
  for (const pid of tree) try { process.kill(pid, "SIGKILL"); } catch { /* ended by itself */ }
}

const command = process.argv.slice(2);
if (!command.length) {
  say('Usage: node swarm-turn.mjs "<command line>"');
  process.exit(64);
}
const line = command.length === 1 ? command[0] : command.map((part) => (/^[\w@%+=:,./\\-]+$/.test(part) ? part : windows && shell === true ? `"${part}"` : `'${part.replaceAll("'", "'\\''")}'`)).join(" ");

const deadline = Date.now() + WAIT_MS;
try {
  while (!await take()) {
    if (await abandoned()) { rmSync(place, { force: true }); continue; }
    if (Date.now() >= deadline) {
      say("BUSY: heavy commands of other agents are running. Go on without this one and name it in your report.");
      process.exit(NO_TURN);
    }
    await new Promise((resolve) => setTimeout(resolve, 300 + Math.random() * 700));
  }
} catch {
  say("The queue cannot be reached from here. Go on without this command and name it in your report.");
  process.exit(NO_TURN);
}

const child = spawn(line, { shell, stdio: "inherit", windowsHide: true });
const limit = setTimeout(() => {
  say(`STOPPED: the command ran longer than ${Math.round(RUN_MS / 1000)} s.`);
  stop(child.pid);
}, RUN_MS);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { stop(child.pid); process.exit(1); });
child.once("error", () => { say("The command could not be started."); process.exit(127); });
child.once("exit", (code) => { clearTimeout(limit); process.exit(code ?? 1); });
