// A backend whose /bb/health answers with a redirect to a page that answers 200.
import { createServer } from "node:http";

createServer((request, response) => {
  if (request.url === "/bb/health") {
    console.log("health asked");
    response.writeHead(302, { location: "/fine" });
    return response.end();
  }
  response.end("ok");
}).listen(Number(process.env.PORT), "127.0.0.1");
