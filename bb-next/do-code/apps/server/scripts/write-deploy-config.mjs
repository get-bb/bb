#!/usr/bin/env node
// Writes apps/server/wrangler.deploy.jsonc (ignored by git) from the generic wrangler.jsonc plus
// one deployment's values, read from the environment. The deploy workflow runs it; so can a
// deploy from a machine. Nothing about any one deployment is kept in the repository.
//
//   WORKER_NAME             the Worker's name, which must be the name in wrangler.jsonc
//   D1_DATABASE_ID          the id of the D1 database `do-code`
//   DOCODE_BASE_URL         the address people open (https://...)
//   DOCODE_DOMAIN           optional: a Custom Domain for the Worker; workers.dev stays on beside it
//   DOCODE_SANDBOX          optional: where threads work
//   DOCODE_SANDBOX_KINDS    optional: the kinds of machine on offer
//   DOCODE_GITHUB_CLIENT_ID optional: the GitHub OAuth app (not a secret)
//
// Run from apps/server: the config's paths are relative to it.
import { readFileSync, writeFileSync } from "node:fs"

const env = process.env
const required = (name) => {
  const value = env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

// JSON with comments and trailing commas, read without a dependency.
const parse = (text) => {
  let out = ""
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === "\\") out += text[++i]
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i) + 1
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"))
}

const config = parse(readFileSync("wrangler.jsonc", "utf8"))
const workerName = required("WORKER_NAME")
if (config.name !== workerName)
  throw new Error(`wrangler.jsonc names ${config.name}, not ${workerName}`)
if (config.d1_databases.length !== 1 || config.d1_databases[0].database_name !== "do-code") {
  throw new Error("unexpected D1 databases in wrangler.jsonc")
}
if (config.r2_buckets.length !== 1 || config.r2_buckets[0].bucket_name !== "do-code") {
  throw new Error("unexpected R2 buckets in wrangler.jsonc")
}

config.d1_databases[0].database_id = required("D1_DATABASE_ID")
config.workers_dev = true
config.preview_urls = false
delete config.routes
if (env.DOCODE_DOMAIN) config.routes = [{ pattern: env.DOCODE_DOMAIN, custom_domain: true }]
config.vars = {
  ...config.vars,
  DOCODE_SIGNUP: "invite",
  DOCODE_BASE_URL: required("DOCODE_BASE_URL"),
  ...(env.DOCODE_SANDBOX ? { DOCODE_SANDBOX: env.DOCODE_SANDBOX } : {}),
  ...(env.DOCODE_SANDBOX_KINDS ? { DOCODE_SANDBOX_KINDS: env.DOCODE_SANDBOX_KINDS } : {}),
  // The OAuth app people connect their GitHub account through (the device flow). The same app
  // signs people in, once GITHUB_CLIENT_SECRET is set as a Worker secret.
  ...(env.DOCODE_GITHUB_CLIENT_ID
    ? {
        DOCODE_GITHUB_CLIENT_ID: env.DOCODE_GITHUB_CLIENT_ID,
        GITHUB_CLIENT_ID: env.DOCODE_GITHUB_CLIENT_ID,
      }
    : {}),
}

writeFileSync("wrangler.deploy.jsonc", JSON.stringify(config, null, 2) + "\n")
console.log("wrote wrangler.deploy.jsonc")
