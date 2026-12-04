// A backend whose health answer comes after it has exited: a server outside its process group
// answers /bb/health 800 ms late, and the backend itself exits after 300 ms. The server ends
// itself after three seconds.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "server") {
  createServer((_, response) => {
    console.log("health asked");
    setTimeout(() => response.end("ok"), 800);
  }).listen(Number(process.env.PORT), "127.0.0.1");
  setTimeout(() => process.exit(0), 3000);
} else {
  spawn(process.execPath, [fileURLToPath(import.meta.url), "server"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
  }).unref();
  setTimeout(() => process.exit(0), 300);
}
