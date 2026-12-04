#!/bin/bash
# Runs bb box's whole check on omarchy instead of bee.
#
#   gate.sh <worktree> <rev> <tag> [steps]
#
# Sends a clean copy of <rev>'s bb-box/ (git archive, through ssh) to omarchy, and there, one
# whole check at a time (omarchy's own lock, so callers queue), under nice: pnpm install
# --frozen-lockfile, the steps (default "check package docode web"; any of them, space- or
# comma-separated), then pnpm pack:package. Prints the summary bee's /tmp/bbx-lead-verify.sh
# prints (exit code of each step, test counts, failed tests), copies the logs to
# /tmp/bbx-omarchy-<tag>-<step>.log and the packed tarball to
# ~/.do-code/bbv2/tarballs/bb-box-<rev>.tgz, removes the copy on omarchy, and exits 1 if a
# step failed (2 if the run itself could not be made).
#
# Safe from several engineers at once: each run has a copy and a ports block of its own on
# omarchy and waits for omarchy's lock; two runs with the same tag on bee wait for each other.
# The environment on omarchy is ~/.cache/bb-box-runner/env.sh there (see
# ~/.do-code/bbv2/port/runner-omarchy-report.md).
set -uo pipefail
HOST=${BBX_OMARCHY_HOST:-omarchy}
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=6 "$HOST")

usage() { echo "usage: $0 <worktree> <rev> <tag> [steps: check package docode web]" >&2; exit 2; }
[ $# -ge 3 ] || usage
wt=$1 rev=$2 tag=$3
shift 3
steps=$(echo "${*:-check package docode web}" | tr ',' ' ' | xargs)
[[ $tag =~ ^[A-Za-z0-9._-]+$ ]] || { echo "tag: letters, digits, . _ - only" >&2; exit 2; }
for s in $steps; do case $s in check | package | docode | web) ;; *) echo "unknown step: $s" >&2; usage ;; esac; done
[[ $rev =~ ^[A-Za-z0-9._-]+$ ]] || { echo "use a revision without path separators" >&2; exit 2; }
commit=$(git -C "$wt" rev-parse --verify --quiet "$rev^{commit}") || { echo "no commit $rev in $wt" >&2; exit 2; }
git -C "$wt" cat-file -e "$commit:bb-box" 2>/dev/null || { echo "$rev has no bb-box/" >&2; exit 2; }

L=/tmp/bbx-omarchy-$tag
TARBALLS=$HOME/.do-code/bbv2/tarballs
mkdir -p "$TARBALLS"
# Two runs with one tag would write the same logs: the second waits for the first.
exec 9>"/tmp/bbx-omarchy-$tag.lock"
flock -n 9 || { echo "another run with tag $tag is going; waiting for it"; flock 9; }

id="$tag-$(date +%Y%m%d%H%M%S)-$$"
work=".cache/bb-box-runner/work/$id"
echo "omarchy run $id: $rev ($commit), steps: $steps"
uptime

remote_cleanup() {
  # Only remove this invocation's private directory and ticket.
  "${SSH[@]}" "R=\$HOME/.cache/bb-box-runner; rm -f \"\$R/queue/$id\"; rm -rf '$work'" </dev/null
}
ssh_pid=
interrupted() {
  echo "interrupted: stopping the run on omarchy"
  [ -n "$ssh_pid" ] && kill "$ssh_pid" 2>/dev/null
  # The remote half (waiting in the queue, or running) is a process group of this run's own.
  "${SSH[@]}" "g=\$(cat '$work/pgid' 2>/dev/null) && [ -n \"\$g\" ] && kill -TERM -- -\$g 2>/dev/null" </dev/null
  remote_cleanup
  exit 130
}
trap interrupted INT TERM HUP

# 1. The clean copy, outside the lock (it is only files in a folder of this run's own).
started=$(date +%s)
if ! git -C "$wt" archive --format=tar "$commit" bb-box | gzip -1 |
  "${SSH[@]}" "mkdir -p '$work/src' && tar -xz -C '$work/src'"; then
  echo "could not send the copy to $HOST"
  remote_cleanup
  exit 2
fi

# 2. The run, on omarchy. The remote half is the script below, sent on stdin.
remote() {
  cat <<'REMOTE'
set -u
id=$1 steps=$2 tag=$3 rev=$4
R=$HOME/.cache/bb-box-runner
W=$R/work/$id
mkdir -p "$R/queue" "$W/out"
ps -o pgid= -p $$ | tr -d ' ' >"$W/pgid"
queued_at=$(date +%s)
echo "$tag $rev waiting since $(date -u +%H:%M:%S)" >"$R/queue/$id"
exec 8>"$R/lock"
if ! flock -n 8; then
  ahead=$(($(ls "$R/queue" | wc -l) - 1))
  echo "omarchy is busy ($(cat "$R/running" 2>/dev/null || echo "a run")); $ahead other run(s) queued ahead of this one; waiting"
  flock 8
fi
waited_until=$(date +%s)
# A caller that went away while this waited has removed the copy: nothing to run.
[ -d "$W/src/bb-box" ] || { rm -f "$R/queue/$id"; exit 4; }
echo "$tag $rev since $(date -u +%H:%M:%S) UTC" >"$R/running"
rm -f "$R/queue/$id"

# Ports: a block of a hundred nobody listens on (the lock means no other run of ours is on one).
base=
for b in 21900 22100 22300 22500 22700; do
  if ! ss -ltnH | awk '{print $4}' | sed 's/.*://' | awk -v b="$b" '$1 >= b && $1 < b + 150 { f = 1 } END { exit !f }'; then
    base=$b
    break
  fi
done
[ -n "$base" ] || { echo "no free block of ports on omarchy"; exit 3; }

cat >"$W/steps.sh" <<'STEPS'
set -u
W=$1 steps=$2 base=$3 id=$4
. "$HOME/.cache/bb-box-runner/env.sh"
export BB_BOX_TEST_PORT=$base DO_CODE_FRAME_PORT=$((base + 100)) DO_CODE_JOIN_PORT=$((base + 110))
export DOCODE_PREVIEW_TEST_PORT=$((base + 97)) DOCODE_PANEL_TEST_PORT=$((base + 98))
export TMPDIR=$W/tmp
mkdir -p "$TMPDIR"
O=$W/out
cd "$W/src/bb-box" || exit 1
step() {
  local name=$1
  shift
  local t=$(date +%s)
  "$@" >"$O/$name.log" 2>&1
  local rc=$?
  echo "$name=$rc $(($(date +%s) - t))s" >>"$O/status"
  return $rc
}
{ echo "node $(node --version), pnpm $(pnpm --version), ports $base-$((base + 149)), nice $(nice), whole-run CPU 800%"; uptime; } >"$O/env.txt"
if step install pnpm install --frozen-lockfile; then
  GATE_LOG_DIR="$O" node check-all.ts $steps && step pack npm pack ./package/dist --silent --pack-destination "$O" && mv "$O"/*.tgz "$O/package.tgz"
fi
cg=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
mapfile -t procs <"$cg/cgroup.procs"
left=()
for p in "${procs[@]}"; do [ "$p" = $$ ] || left+=("$p"); done
{
  uptime
  echo "memory peak: $(($(cat "$cg/memory.peak" 2>/dev/null || echo 0) / 1048576)) MiB"
  awk '/usage_usec/ { printf "cpu: %d s\n", $2 / 1e6 }' "$cg/cpu.stat" 2>/dev/null
  echo "processes left at the end (stopped with the scope): ${#left[@]}"
  for p in "${left[@]}"; do tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | cut -c1-160; echo; done
} >>"$O/env.txt"
STEPS

echo "running on omarchy, ports $base-$((base + 149))"
systemd-run --user --scope --quiet --collect --unit="bbr-$id" -p CPUWeight=25 -p CPUQuota=800% \
  nice -n 10 ionice -c 2 -n 7 bash "$W/steps.sh" "$W" "$steps" "$base" "$id"
# Whatever the steps left running (in this run's scope only) is stopped.
# Stop only children this invocation started, by PID, inside its private scope.
cg=$(systemctl --user show "bbr-$id.scope" -p ControlGroup --value 2>/dev/null)
if [[ $cg == */bbr-$id.scope && -r /sys/fs/cgroup$cg/cgroup.procs ]]; then
  while read -r pid; do kill -TERM "$pid" 2>/dev/null || :; done <"/sys/fs/cgroup$cg/cgroup.procs"
fi

rm -f "$R/running"
echo "queue_wait=$((waited_until - queued_at))s" >>"$W/out/status"
REMOTE
}
# In the background and waited for, so that an interruption is handled at once.
"${SSH[@]}" bash -s -- "$(printf '%q ' "$id" "$steps" "$tag" "$rev")" < <(remote) &
ssh_pid=$!
wait $ssh_pid
rc_remote=$?

# 3. Logs and the tarball back to bee, then the copy on omarchy goes.
rm -f "$L"-*.log "$L-status.txt" "$L-env.txt"
for f in $("${SSH[@]}" "cd '$work/out' 2>/dev/null && ls" </dev/null); do
  case $f in
    *.log) scp -q "$HOST:$work/out/$f" "$L-$f" ;;
    status) scp -q "$HOST:$work/out/status" "$L-status.txt" ;;
    env.txt) scp -q "$HOST:$work/out/env.txt" "$L-env.txt" ;;
    package.tgz)
      scp -q "$HOST:$work/out/package.tgz" "$TARBALLS/.bb-box-$rev.tgz.$$" &&
        mv -f "$TARBALLS/.bb-box-$rev.tgz.$$" "$TARBALLS/bb-box-$rev.tgz"
      ;;
  esac
done
trap - INT TERM HUP
remote_cleanup

# 4. The summary.
[ -f "$L-status.txt" ] || { echo "the run on omarchy made no status (ssh exit $rc_remote)"; exit 2; }
failed=0
[ "$rc_remote" = 0 ] || failed=1
while read -r line; do
  case $line in queue_wait=*) echo "$line" ;; *) set -- $line; echo "${1} (${2})"; [ "${1#*=}" = 0 ] || failed=1 ;; esac
done <"$L-status.txt"
grep -q "^build=0" "$L-status.txt" || failed=1
grep -q "^install=0" "$L-status.txt" || failed=1
for s in $steps; do grep -q "^$s=" "$L-status.txt" || { echo "$s=not run"; failed=1; }; done
grep -q "^pack=0" "$L-status.txt" || failed=1
for s in $steps; do
  [ -f "$L-$s.log" ] || continue
  echo "== $s"
  sed 's/\x1b\[[0-9;]*m//g' "$L-$s.log" | grep -E "Tests +[0-9]+|passed in|FAILED|scenario passed" | sort -u | tail -14
  sed 's/\x1b\[[0-9;]*m//g' "$L-$s.log" | grep -E "^ FAIL " | sort -u | head -40
done
echo "== omarchy"
cat "$L-env.txt"
echo "logs: $L-*.log; total $(($(date +%s) - started))s"
[ -f "$TARBALLS/bb-box-$rev.tgz" ] && grep -q "^pack=0" "$L-status.txt" && echo "tarball: $TARBALLS/bb-box-$rev.tgz"
uptime
exit $failed
