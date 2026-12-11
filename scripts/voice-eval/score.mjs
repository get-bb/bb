const HANGUL = /\p{Script=Hangul}/u;
const PUNCTUATION = /[^\p{L}\p{N}\s]/gu;

export function normalize(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(PUNCTUATION, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function hangulOnly(text) {
  return [...normalize(text)].filter((char) => HANGUL.test(char)).join("");
}

export function latinWords(text) {
  return normalize(text)
    .split(" ")
    .filter((word) => /^[a-z0-9]+$/u.test(word));
}

export function levenshtein(left, right) {
  const a = [...left];
  const b = [...right];
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current.push(
        Math.min(
          previous[j] + 1,
          current[j - 1] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

export function lcsLength(left, right) {
  const a = [...left];
  const b = [...right];
  if (a.length === 0 || b.length === 0) return 0;
  let previous = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1]
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[b.length];
}

export function segmentRecall(reference, hypothesis) {
  const ref = normalize(reference).replaceAll(" ", "");
  const hyp = normalize(hypothesis).replaceAll(" ", "");
  if (ref.length === 0) return 1;
  return Math.min(1, lcsLength(ref, hyp) / ref.length);
}

export function characterErrorRate(reference, hypothesis) {
  const ref = hangulOnly(reference);
  if (ref.length === 0) return null;
  return levenshtein(ref, hangulOnly(hypothesis)) / ref.length;
}

export function wordErrorRate(reference, hypothesis) {
  const ref = latinWords(reference);
  if (ref.length === 0) return null;
  return levenshtein(ref, latinWords(hypothesis)) / ref.length;
}

export function termRecall(terms, reference, hypothesis) {
  const spoken = terms.filter((term) =>
    normalize(reference)
      .replaceAll(" ", "")
      .includes(normalize(term).replaceAll(" ", "")),
  );
  if (spoken.length === 0) return null;
  const said = normalize(hypothesis).replaceAll(" ", "");
  const found = spoken.filter((term) =>
    said.includes(normalize(term).replaceAll(" ", "")),
  );
  return found.length / spoken.length;
}

export function rateAttempt(clip, hypothesis, terms) {
  const reference = clip.segments.map((segment) => segment.text).join(" ");
  const segmentScores = clip.segments.map((segment) =>
    segmentRecall(segment.text, hypothesis),
  );
  return {
    reference,
    hypothesis,
    hangulCer: characterErrorRate(reference, hypothesis),
    latinWer: wordErrorRate(reference, hypothesis),
    termRecall: termRecall(terms, reference, hypothesis),
    segmentRecall:
      segmentScores.reduce((sum, score) => sum + score, 0) /
      segmentScores.length,
    droppedSegments: segmentScores.filter((score) => score < 0.5).length,
    segmentScores,
  };
}

function maxOf(attempts, key) {
  const values = attempts
    .map((attempt) => attempt[key])
    .filter((value) => value !== null);
  if (values.length === 0) return null;
  return Math.max(...values);
}

function minOf(attempts, key) {
  const values = attempts
    .map((attempt) => attempt[key])
    .filter((value) => value !== null);
  if (values.length === 0) return null;
  return Math.min(...values);
}

export function rateClip(clip, hypotheses, terms) {
  const attempts = hypotheses.map((hypothesis) =>
    rateAttempt(clip, hypothesis, terms),
  );
  return {
    attempts,
    cleanAttempts: attempts.filter((attempt) => attempt.droppedSegments === 0)
      .length,
    hangulCer: maxOf(attempts, "hangulCer"),
    latinWer: maxOf(attempts, "latinWer"),
    termRecall: minOf(attempts, "termRecall"),
    segmentRecall: minOf(attempts, "segmentRecall"),
    droppedSegments: attempts.reduce(
      (sum, attempt) => sum + attempt.droppedSegments,
      0,
    ),
  };
}

export function summarize(results) {
  const scored = {};
  for (const result of results) {
    scored[result.id] = {
      tags: result.tags ?? [],
      runs: result.hypotheses.length,
      ...rateClip(result, result.hypotheses, result.terms ?? []),
    };
  }
  return scored;
}

function mean(values) {
  const present = values.filter((value) => value !== null);
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

export function aggregate(scored) {
  const clips = Object.values(scored);
  return {
    clips: clips.length,
    runs: clips.reduce((sum, clip) => sum + clip.runs, 0),
    hangulCer: mean(clips.map((clip) => clip.hangulCer)),
    latinWer: mean(clips.map((clip) => clip.latinWer)),
    termRecall: mean(clips.map((clip) => clip.termRecall)),
    segmentRecall: mean(clips.map((clip) => clip.segmentRecall)),
    droppedSegments: clips.reduce((sum, clip) => sum + clip.droppedSegments, 0),
  };
}

export function gate(scored, thresholds) {
  const failures = [];
  for (const [id, clip] of Object.entries(scored)) {
    if (clip.droppedSegments > 0) {
      failures.push(`${id}: ${clip.droppedSegments} dropped segment(s)`);
    }
    if (clip.hangulCer !== null && clip.hangulCer > thresholds.hangulCer) {
      failures.push(
        `${id}: hangulCer ${clip.hangulCer.toFixed(3)} > ${thresholds.hangulCer}`,
      );
    }
    if (clip.latinWer !== null && clip.latinWer > thresholds.latinWer) {
      failures.push(
        `${id}: latinWer ${clip.latinWer.toFixed(3)} > ${thresholds.latinWer}`,
      );
    }
  }
  return {
    ok: failures.length === 0,
    failures,
    summary: aggregate(scored),
  };
}

export function selfTest() {
  const clip = {
    id: "sample",
    segments: [
      { lang: "ko", text: "한국어 문장입니다." },
      { lang: "en", text: "An English sentence follows." },
    ],
  };
  const terms = ["Codex"];
  const exact = rateAttempt(
    clip,
    "한국어 문장입니다. An English sentence follows.",
    terms,
  );
  if (
    exact.hangulCer !== 0 ||
    exact.latinWer !== 0 ||
    exact.droppedSegments !== 0
  ) {
    throw new Error("exact transcript did not score zero");
  }
  const dropped = rateAttempt(clip, "한국어 문장입니다.", terms);
  if (dropped.droppedSegments !== 1 || dropped.latinWer !== 1) {
    throw new Error("dropped English segment was not detected");
  }
  const noisy = rateAttempt(
    clip,
    "한국어 문장입니다. An English sentance follows.",
    terms,
  );
  if (noisy.latinWer === 0 || noisy.latinWer >= 1) {
    throw new Error("single-word substitution did not produce a partial WER");
  }
  if (characterErrorRate("가나다", "가나") !== 1 / 3) {
    throw new Error("hangul CER is not distance over reference length");
  }
  const combined = rateClip(
    clip,
    ["한국어 문장입니다.", exact.hypothesis],
    terms,
  );
  if (combined.droppedSegments !== 1 || combined.cleanAttempts !== 1) {
    throw new Error("flaky attempts were not kept in the worst case");
  }
  const gated = gate(
    summarize([
      {
        ...clip,
        tags: [],
        terms,
        hypotheses: ["한국어 문장입니다."],
      },
    ]),
    { hangulCer: 0.15, latinWer: 0.35, termRecall: 0.8 },
  );
  if (gated.ok || gated.failures.length === 0) {
    throw new Error("gate accepted a clip with a dropped segment");
  }
  return "self-test passed";
}
