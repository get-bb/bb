import dns from "node:dns";
import { Server } from "node:net";

const listen = Server.prototype.listen;
Server.prototype.listen = function (port, ...args) {
  if (port !== 0) throw new Error("Expected a free conformance port");
  const lookup = dns.lookup;
  dns.lookup = (host, options, callback) => {
    if (host !== "127.0.0.1" || !options.all)
      throw new Error("Expected a numeric loopback lookup");
    callback(null, [{ address: host, family: 4 }]);
  };
  try {
    return listen.call(this, 0, "127.0.0.1", ...args);
  } finally {
    dns.lookup = lookup;
  }
};
