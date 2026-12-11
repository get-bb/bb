#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const scriptDir = fileURLToPath(new URL(".", import.meta.url));

function readChunks(buffer) {
  if (buffer.toString("ascii", 0, 4) !== "RIFF") {
    throw new Error("not a RIFF file");
  }
  if (buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("not a WAVE file");
  }
  const chunks = new Map();
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    chunks.set(id, buffer.subarray(start, start + size));
    offset = start + size + (size % 2);
  }
  return chunks;
}

function readPcm(path, sampleRate) {
  const chunks = readChunks(readFileSync(path));
  const format = chunks.get("fmt ");
  const data = chunks.get("data");
  if (format === undefined || data === undefined) {
    throw new Error(`${path} has no fmt or data chunk`);
  }
  const channels = format.readUInt16LE(2);
  const rate = format.readUInt32LE(4);
  const bits = format.readUInt16LE(14);
  if (channels !== 1 || bits !== 16 || rate !== sampleRate) {
    throw new Error(
      `${path} is ${channels}ch/${bits}bit/${rate}Hz, expected 1ch/16bit/${sampleRate}Hz`,
    );
  }
  return data;
}

function writeWav(path, pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  writeFileSync(path, Buffer.concat([header, pcm]));
}

function silence(ms, sampleRate) {
  return Buffer.alloc(((sampleRate * ms) / 1000) * 2);
}

function synthesize(segment, voice, sampleRate, workDir, index) {
  const path = join(workDir, `segment-${index}.wav`);
  execFileSync("/usr/bin/say", [
    "-v",
    voice,
    "--data-format=LEI16@16000",
    "-o",
    path,
    segment,
  ]);
  return readPcm(path, sampleRate);
}

function buildClip(clip, manifest, outDir, workDir) {
  const sampleRate = manifest.sampleRate;
  const lead = silence(manifest.silenceMs.lead, sampleRate);
  const between = silence(manifest.silenceMs.between, sampleRate);
  const tail = silence(manifest.silenceMs.tail, sampleRate);
  const frames = [lead];
  clip.segments.forEach((segment, index) => {
    const voice = manifest.voices[segment.lang];
    if (voice === undefined) {
      throw new Error(`clip ${clip.id} uses unknown language ${segment.lang}`);
    }
    frames.push(synthesize(segment.text, voice, sampleRate, workDir, index));
    frames.push(between);
  });
  frames.push(tail);
  const wavPath = join(outDir, `${clip.id}.wav`);
  const m4aPath = join(outDir, `${clip.id}.m4a`);
  writeWav(wavPath, Buffer.concat(frames), sampleRate);
  execFileSync("/usr/bin/afconvert", [
    "-f",
    "m4af",
    "-d",
    "aac",
    wavPath,
    m4aPath,
  ]);
  rmSync(wavPath);
  return m4aPath;
}

function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      only: { type: "string", multiple: true },
      force: { type: "boolean", default: false },
    },
  });
  for (const command of ["/usr/bin/say", "/usr/bin/afconvert"]) {
    if (!existsSync(command)) {
      throw new Error(
        `${command} is required; corpus building runs on macOS only`,
      );
    }
  }
  const manifestPath = join(scriptDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const outDir = resolve(values.out ?? join(scriptDir, "fixtures"));
  mkdirSync(outDir, { recursive: true });
  const only = values.only ?? manifest.clips.map((clip) => clip.id);
  const clips = manifest.clips.filter((clip) => only.includes(clip.id));
  const missing = only.filter((id) => !clips.some((clip) => clip.id === id));
  if (missing.length > 0) {
    throw new Error(`unknown clip ids: ${missing.join(", ")}`);
  }
  const existing = clips
    .map((clip) => join(outDir, `${clip.id}.m4a`))
    .filter((path) => existsSync(path));
  if (existing.length > 0 && !values.force) {
    throw new Error(
      `refusing to overwrite ${existing.length} fixture(s); pass --force to rebuild`,
    );
  }
  const workDir = mkdtempSync(join(tmpdir(), "bb-voice-eval-"));
  try {
    for (const clip of clips) {
      const path = buildClip(clip, manifest, outDir, workDir);
      console.log(`${clip.id}\t${path}`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
