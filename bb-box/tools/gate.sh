#!/bin/bash
# Runs bb box's whole check on omarchy instead of bee.
#
#   gate.sh <worktree> <rev> <tag> [steps]
#
# Default: map the diff against origin/bb-box; explicit steps override the map. Or:
#   BBX_POST_MERGE=1: all suites, all engines and real-length tests, on the merged hash.
#   BBX_GATE_PAIR=1: two complete, separate gates under one resource budget. Fail on either.
# Never modify the previous runner or its running scripts. Jobs share its queue lock.
set -uo pipefail
HOST=${BBX_OMARCHY_HOST:-omarchy}
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=6 "$HOST")

usage() { echo "usage: $0 <worktree> <rev> <tag> [steps: check package docode web]" >&2; exit 2; }
[ $# -ge 3 ] || usage
wt=$1 rev=$2 tag=$3
shift 3
pair=${BBX_GATE_PAIR:-0}; extended=${BBX_POST_MERGE:-0}
[[ $pair =~ ^[01]$ && $extended =~ ^[01]$ ]] || usage
steps=$(echo "${*:-check package docode web}" | tr ',' ' ' | xargs)
[[ $tag =~ ^[A-Za-z0-9._-]+$ ]] || { echo "tag: letters, digits, . _ - only" >&2; exit 2; }
for s in $steps; do case $s in check | package | docode | web) ;; *) echo "unknown step: $s" >&2; usage ;; esac; done
[[ $rev =~ ^[A-Za-z0-9._-]+$ ]] || { echo "use a revision without path separators" >&2; exit 2; }
commit=$(git -C "$wt" rev-parse --verify --quiet "$rev^{commit}") || { echo "no commit $rev in $wt" >&2; exit 2; }
git -C "$wt" cat-file -e "$commit:bb-box" 2>/dev/null || { echo "$rev has no bb-box/" >&2; exit 2; }

if [[ $extended == 1 || $pair == 1 ]]; then
  steps="check package docode web"
elif [[ $# == 0 ]]; then
  if base=$(git -C "$wt" rev-parse --verify origin/bb-box) && git -C "$wt" merge-base --is-ancestor "$base" "$commit"; then
    # Read the mapping from the candidate, not an engineer's edited working tree. Missing or
    # broken mapping: run everything. Include both sides of a move with --no-renames.
    if mapper=$(git -C "$wt" show "$commit:bb-box/tools/gate-map.sh") && mapped=$(git -C "$wt" diff --no-renames --name-only -z "$base" "$commit" | bash -c "$mapper") && [[ $mapped =~ ^(check|package|docode|web)(\ (check|package|docode|web))*$ ]]; then steps=$mapped; fi
  fi
fi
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
  # Only PIDs belonging to this invocation: the remote shell and its waiting child, or
  # the workload in this invocation's scope. No matching by process name.
  "${SSH[@]}" bash -s -- "$work" "$id" <<'STOP'
pid=$(cat "$1/pid" 2>/dev/null) || exit 0
cg=$(systemctl --user show "bbr-$2.scope" -p ControlGroup --value 2>/dev/null)
if [[ $cg == */bbr-$2.scope && -r /sys/fs/cgroup$cg/cgroup.procs ]]; then
  while read -r child; do kill -TERM "$child" 2>/dev/null || :; done <"/sys/fs/cgroup$cg/cgroup.procs"
fi
if [[ $pid =~ ^[0-9]+$ ]]; then
  for child in $(ps --ppid "$pid" -o pid=); do kill -TERM "$child" 2>/dev/null || :; done
  kill -TERM "$pid" 2>/dev/null || :
fi
STOP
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
id=$1 steps=$2 tag=$3 rev=$4 pair=$5 extended=$6
R=$HOME/.cache/bb-box-runner
W=$R/work/$id
mkdir -p "$R/queue" "$W/out"
echo $$ >"$W/pid"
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
bases=()
for b in 21900 22200 22500 22800 23100; do
  if ! ss -ltnH | awk '{print $4}' | sed 's/.*://' | awk -v b="$b" '$1 >= b && $1 < b + 300 { f = 1 } END { exit !f }'; then
    bases+=("$b")
    (( ${#bases[@]} >= 1 + pair )) && break
  fi
done
base=${bases[0]:-}
(( ${#bases[@]} >= 1 + pair )) || { echo "no free block of ports on omarchy"; exit 3; }

cat >"$W/steps.sh" <<'STEPS'
set -u
W=$1 steps=$2 base=$3 id=$4 extended=$5
. "$HOME/.cache/bb-box-runner/env.sh"
export BBX_MACHINES_PORT=$((base + 160)) BBX_DOCODE_APP_PORT=$((base + 230))
export BB_BOX_TEST_PORT=$base DO_CODE_FRAME_PORT=$((base + 100)) DO_CODE_JOIN_PORT=$((base + 110))
export DOCODE_PREVIEW_TEST_PORT=$((base + 97)) DOCODE_PANEL_TEST_PORT=$((base + 98))
export TMPDIR=$W/tmp NODE_COMPILE_CACHE=$W/node-cache
export BB_BOX_EXTENDED=$extended BB_BOX_ENGINES=chromium DOCODE_BROWSER_TEST_PORT=$((base+96))
[[ $extended == 0 ]] || export BB_BOX_ENGINES=chromium,firefox,webkit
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
{ echo "node $(node --version), pnpm $(pnpm --version), ports $base-$((base + 299)), nice $(nice), whole-run CPU 800%"; uptime; } >"$O/env.txt"
if step install pnpm install --frozen-lockfile; then
  GATE_LOG_DIR="$O" node check-all.ts $steps && step pack npm pack ./package/dist --silent --pack-destination "$O" && mv "$O"/*.tgz "$O/package.tgz"
fi
# Fail closed on a missing result, including an install, build or tarball lost to a signal.
rc=0
for name in install build $steps pack; do grep -q "^$name=0 " "$O/status" || rc=1; done
[ -s "$O/package.tgz" ] || rc=1
exit $rc
STEPS
if [[ $pair == 1 ]]; then
  mkdir -p "$W/peer/out" && cp -a "$W/src" "$W/peer/src" || exit 2
fi
cat >"$W/group.sh" <<'GROUP'
set -u
W=$1 steps=$2 id=$3 extended=$4; shift 4
# Worker pools size themselves to CPUs they can use. Two default-size pools can exceed the
# desktop's memory even at a low CPU quota. Partition eight logical CPUs for a paired run.
# omarchy has cores 0..7 with SMT siblings 8..15. The whole scope is also quota/weight capped.
rc=0
if [[ $# == 2 ]]; then
  export BBX_PAIRED_COPY=1
  taskset -c 0-3 bash "$W/steps.sh" "$W" "$steps" "$1" "$id" "$extended" & a=$!
  taskset -c 4-7 bash "$W/steps.sh" "$W/peer" "$steps" "$2" "$id" "$extended" & b=$!
  wait "$a" || rc=1; wait "$b" || rc=1
  cp "$W/peer/out/status" "$W/out/peer-status.log" || rc=1
  for f in "$W/peer/out/"*.log; do cp "$f" "$W/out/peer-${f##*/}" || rc=1; done
else
  taskset -c 0-7 bash "$W/steps.sh" "$W" "$steps" "$1" "$id" "$extended" || rc=1
fi
O=$W/out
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
exit $rc
GROUP

echo "running on omarchy, ports $base-$((base + 299))"
systemd-run --user --scope --quiet --collect --unit="bbr-$id" -p CPUWeight=25 -p CPUQuota=800% \
  nice -n 10 ionice -c 2 -n 7 bash "$W/group.sh" "$W" "$steps" "$id" "$extended" "${bases[@]}"
rc=$?
# Whatever the steps left running (in this run's scope only) is stopped.
# Stop only children this invocation started, by PID, inside its private scope.
cg=$(systemctl --user show "bbr-$id.scope" -p ControlGroup --value 2>/dev/null)
if [[ $cg == */bbr-$id.scope && -r /sys/fs/cgroup$cg/cgroup.procs ]]; then
  while read -r pid; do kill -TERM "$pid" 2>/dev/null || :; done <"/sys/fs/cgroup$cg/cgroup.procs"
fi

rm -f "$R/running"
echo "queue_wait=$((waited_until - queued_at))s" >>"$W/out/status"
exit $rc
REMOTE
}
# In the background and waited for, so that an interruption is handled at once.
"${SSH[@]}" bash -s -- "$(printf '%q ' "$id" "$steps" "$tag" "$rev" "$pair" "$extended")" < <(remote) &
ssh_pid=$!
wait $ssh_pid
rc_remote=$?

# 3. Logs and the tarball back to bee, then the copy on omarchy goes.
rm -f "$L"-*.log "$L-status.txt" "$L-env.txt"
copy_failed=0
got_tarball=0
for f in $("${SSH[@]}" "cd '$work/out' 2>/dev/null && ls" </dev/null); do
  case $f in
    *.log) scp -q "$HOST:$work/out/$f" "$L-$f" || copy_failed=1 ;;
    status) scp -q "$HOST:$work/out/status" "$L-status.txt" || copy_failed=1 ;;
    env.txt) scp -q "$HOST:$work/out/env.txt" "$L-env.txt" || copy_failed=1 ;;
    package.tgz)
      [[ $rc_remote == 0 ]] || continue
      scp -q "$HOST:$work/out/package.tgz" "$TARBALLS/.bb-box-$rev.tgz.$$" &&
        mv -f "$TARBALLS/.bb-box-$rev.tgz.$$" "$TARBALLS/bb-box-$rev.tgz" && got_tarball=1 || copy_failed=1
      ;;
  esac
done
trap - INT TERM HUP
remote_cleanup

# 4. The summary.
[ -f "$L-status.txt" ] || { echo "the run on omarchy made no status (ssh exit $rc_remote)"; exit 2; }
failed=$copy_failed
[ "$got_tarball" = 1 ] || failed=1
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
