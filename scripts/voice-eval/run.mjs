#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gate, selfTest, summarize } from "./score.mjs";

const scriptDir = fileURLToPath(new URL(".", import.meta.url));

function bb(args) {
  try {
    return execFileSync("bb", args, { encoding: "utf8" });
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`bb ${args.join(" ")} failed: ${detail}`);
  }
}

function currentVoiceService() {
  const parsed = JSON.parse(bb(["settings", "ai-services", "show", "--json"]));
  const voice = parsed.selections?.voice;
  if (voice?.mode === "service" && typeof voice.serviceId === "string") {
    return voice.serviceId;
  }
  if (voice?.mode === "automatic" || voice?.mode === "off") {
    return voice.mode;
  }
  throw new Error("could not read the current voice service from bb settings");
}

function setVoiceService(service) {
  bb(["settings", "ai-services", "set", "voice", service, "--json"]);
  const applied = currentVoiceService();
  if (applied !== service) {
    throw new Error(`voice service is ${applied} after selecting ${service}`);
  }
}

function transcribe(path, mime) {
  const startedAt = Date.now();
  const parsed = JSON.parse(
    bb(["voice", "transcribe", path, "--type", mime, "--json"]),
  );
  return { text: parsed.text ?? "", latencyMs: Date.now() - startedAt };
}

function clipFile(clip, corpusDir) {
  const name = clip.file ?? `${clip.id}.m4a`;
  const path = join(corpusDir, name);
  if (!existsSync(path)) {
    throw new Error(
      `missing audio ${path}; run "node scripts/voice-eval/build-corpus.mjs" or pass --corpus`,
    );
  }
  return {
    path,
    mime: clip.mime ?? (name.endsWith(".wav") ? "audio/wav" : "audio/mp4"),
  };
}

function percent(value) {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function runService(service, manifest, corpusDir, repeat) {
  const results = [];
  for (const clip of manifest.clips) {
    const { path, mime } = clipFile(clip, corpusDir);
    const hypotheses = [];
    const latencies = [];
    for (let attempt = 0; attempt < repeat; attempt += 1) {
      const outcome = transcribe(path, mime);
      hypotheses.push(outcome.text);
      latencies.push(outcome.latencyMs);
    }
    results.push({
      id: clip.id,
      tags: clip.tags ?? [],
      terms: manifest.terms ?? [],
      segments: clip.segments,
      hypotheses,
      latencies,
    });
  }
  const scored = summarize(results);
  const verdict = gate(scored, manifest.thresholds);
  return { service, clips: scored, ...verdict };
}

function markdown(report) {
  const lines = [
    "# Voice transcription eval",
    "",
    `Corpus: \`${report.corpus}\``,
    "",
    `${report.repeat} run(s) per clip; error rates are the worst run, dropped segments are summed over runs.`,
    "",
    "| service | hangul CER | latin WER | term recall | segment recall | dropped | clean clips | gate |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const run of report.services) {
    const clips = Object.values(run.clips);
    const clean = clips.filter(
      (clip) => clip.droppedSegments === 0 && clip.cleanAttempts === clip.runs,
    ).length;
    lines.push(
      `| ${run.service} | ${percent(run.summary.hangulCer)} | ${percent(run.summary.latinWer)} | ${percent(run.summary.termRecall)} | ${percent(run.summary.segmentRecall)} | ${run.summary.droppedSegments} | ${clean}/${clips.length} | ${run.ok ? "pass" : "fail"} |`,
    );
  }
  lines.push("", "## Clips", "");
  for (const run of report.services) {
    lines.push(`### ${run.service}`, "");
    lines.push(
      "| clip | worst hangul CER | worst latin WER | dropped | clean runs | worst transcript |",
    );
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const [id, clip] of Object.entries(run.clips)) {
      const worst = [...clip.attempts].sort(
        (left, right) =>
          (right.hangulCer ?? 0) +
          (right.latinWer ?? 0) +
          right.droppedSegments -
          ((left.hangulCer ?? 0) + (left.latinWer ?? 0) + left.droppedSegments),
      )[0];
      lines.push(
        `| ${id} | ${percent(clip.hangulCer)} | ${percent(clip.latinWer)} | ${clip.droppedSegments} | ${clip.cleanAttempts}/${clip.runs} | ${worst.hypothesis.replaceAll("|", "\\|").replaceAll("\n", " ")} |`,
      );
    }
    if (!run.ok) {
      lines.push("", `Failures: ${run.failures.join("; ")}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { values } = parseArgs({
    options: {
      service: { type: "string", multiple: true },
      corpus: { type: "string" },
      manifest: { type: "string" },
      out: { type: "string" },
      repeat: { type: "string", default: "3" },
      json: { type: "boolean", default: false },
      "self-test": { type: "boolean", default: false },
    },
  });
  if (values["self-test"]) {
    console.log(selfTest());
    return;
  }
  const repeat = Number(values.repeat);
  if (!Number.isSafeInteger(repeat) || repeat < 1) {
    throw new Error("--repeat must be a positive integer");
  }
  const manifestPath = resolve(
    values.manifest ?? join(scriptDir, "manifest.json"),
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const corpusDir = resolve(values.corpus ?? join(scriptDir, "fixtures"));
  const requested = values.service ?? [];
  const previous = currentVoiceService();
  const report = {
    corpus: corpusDir,
    manifest: manifestPath,
    repeat,
    services: [],
  };
  try {
    for (const service of requested.length > 0 ? requested : [previous]) {
      setVoiceService(service);
      report.services.push(runService(service, manifest, corpusDir, repeat));
    }
  } finally {
    setVoiceService(previous);
  }
  const outPath = resolve(
    values.out ?? join(scriptDir, ".cache", `report-${Date.now()}.json`),
  );
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    process.stdout.write(markdown(report));
    console.log(`Report: ${outPath}`);
  }
  if (report.services.some((run) => !run.ok)) {
    process.exitCode = 1;
  }
}

main();
