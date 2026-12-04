#!/usr/bin/env bash
set -euo pipefail

SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
DEFAULT_MGMT_DIR="$(cd -P "$SCRIPT_DIR/.." >/dev/null 2>&1 && pwd)"

MGMT_DIR="${MGMT_DIR:-${HEY_REPO_ROOT:-$DEFAULT_MGMT_DIR}}"
MGMT_DIR="$(cd -P "$MGMT_DIR" >/dev/null 2>&1 && pwd)"

export GIT_TERMINAL_PROMPT=0

die() {
  echo "mgmt-sync: $*" >&2
  exit 1
}

file_mtime() {
  local target="$1"
  if [ ! -e "$target" ]; then
    echo 0
    return 0
  fi
  stat -f %m "$target" 2>/dev/null || stat -c %Y "$target" 2>/dev/null || echo 0
}

read_env_var() {
  local key="$1"
  local env_file="$MGMT_DIR/.env"
  if [ ! -f "$env_file" ]; then
    return 0
  fi
  awk -F= -v k="$key" '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    {
      lhs = $1
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", lhs)
      if (lhs == k) {
        val = substr($0, index($0, "=") + 1)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
        print val
        exit
      }
    }
  ' "$env_file"
}

git_mgmt() {
  git -C "$MGMT_DIR" "$@"
}

require_main_branch() {
  local branch
  branch="$(git_mgmt symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ "$branch" != "main" ]; then
    die "mgmt repo ($MGMT_DIR) is on branch '${branch:-detached HEAD}', expected 'main'. Run: git -C \"$MGMT_DIR\" checkout main"
  fi
}

STASH_BEFORE=""
STASH_CREATED=0

guarded_stash_push() {
  STASH_BEFORE="$(git_mgmt rev-parse -q --verify refs/stash 2>/dev/null || true)"
  STASH_CREATED=0
  if git_mgmt diff --quiet && git_mgmt diff --cached --quiet; then
    return 0
  fi
  git_mgmt stash push -m "mgmt-bridge-auto-$(date +%s)" >/dev/null
  local stash_after
  stash_after="$(git_mgmt rev-parse -q --verify refs/stash 2>/dev/null || true)"
  if [ -n "$stash_after" ] && [ "$stash_after" != "$STASH_BEFORE" ]; then
    STASH_CREATED=1
  fi
}

guarded_stash_pop() {
  if [ "$STASH_CREATED" -eq 1 ]; then
    if ! git_mgmt stash pop >/dev/null; then
      die "failed to pop auto-stash in $MGMT_DIR; your local changes are preserved in git stash (run 'git -C \"$MGMT_DIR\" stash list')"
    fi
    STASH_CREATED=0
  fi
}

usage() {
  cat <<'EOF'
Usage: mgmt-sync.sh <subcommand> [options]

Subcommands:
  status [--json] [--fetch]
      Show mgmt repo branch, member, dirty/ahead/behind counts, and skill count.
  pull [--force] [--min-interval <sec>] [--no-index] [--quiet]
      Pull origin/main with guarded stash (default min-interval: 300s).
  push --message <msg> --paths <p1> [p2 ...] [--no-pull] [--allow-any] [--skip-validate]
      Validate, commit ONLY --paths (under content/ or workspace/), rebase, and push to origin/main.
  run [--force-pull] [--no-pull] [--min-interval <sec>] [--] <hey args...>
      Auto-pull (best-effort) and run ./hey with HEY_REPO_ROOT=$MGMT_DIR from any CWD.
  skills [--json]
      List available skills in the mgmt repository.
EOF
}

cmd_status() {
  local json=0
  local do_fetch=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --json) json=1 ;;
      --fetch) do_fetch=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown status option: $1" ;;
    esac
    shift
  done

  if [ "$do_fetch" -eq 1 ]; then
    git_mgmt fetch origin main --quiet || true
  fi

  local branch member language dirty_tracked untracked ahead behind fetch_head mtime now age skills_count
  branch="$(git_mgmt symbolic-ref --short HEAD 2>/dev/null || echo 'detached')"
  member="$(read_env_var MEMBER)"
  language="$(read_env_var LANGUAGE)"
  dirty_tracked="$(git_mgmt diff --name-only | wc -l | tr -d ' ')"
  local staged_tracked
  staged_tracked="$(git_mgmt diff --cached --name-only | wc -l | tr -d ' ')"
  dirty_tracked="$((dirty_tracked + staged_tracked))"
  untracked="$(git_mgmt ls-files --others --exclude-standard | wc -l | tr -d ' ')"

  ahead=0
  behind=0
  if git_mgmt rev-parse --verify origin/main >/dev/null 2>&1; then
    local counts
    counts="$(git_mgmt rev-list --left-right --count HEAD...origin/main 2>/dev/null || echo '0	0')"
    ahead="$(echo "$counts" | awk '{print $1}')"
    behind="$(echo "$counts" | awk '{print $2}')"
  fi

  local git_dir
  git_dir="$(git_mgmt rev-parse --git-dir)"
  case "$git_dir" in
    /*) ;;
    *) git_dir="$MGMT_DIR/$git_dir" ;;
  esac
  fetch_head="$git_dir/FETCH_HEAD"
  mtime="$(file_mtime "$fetch_head")"
  now="$(date +%s)"
  if [ "$mtime" -gt 0 ]; then
    age="$((now - mtime))"
  else
    age=-1
  fi

  skills_count=0
  local skills_root=""
  if [ -d "$MGMT_DIR/skills" ]; then
    skills_root="$MGMT_DIR/skills"
  elif [ -d "$MGMT_DIR/.agents/skills" ]; then
    skills_root="$MGMT_DIR/.agents/skills"
  fi
  if [ -n "$skills_root" ]; then
    skills_count="$(find -L "$skills_root" -maxdepth 2 -name SKILL.md 2>/dev/null | wc -l | tr -d ' ')"
  fi

  if [ "$json" -eq 1 ]; then
    node -e '
      console.log(JSON.stringify({
        mgmt_dir: process.argv[1],
        branch: process.argv[2],
        member: process.argv[3] || null,
        language: process.argv[4] || null,
        dirty_tracked: Number(process.argv[5]),
        untracked: Number(process.argv[6]),
        ahead: Number(process.argv[7]),
        behind: Number(process.argv[8]),
        last_fetch_age_sec: Number(process.argv[9]),
        skills_count: Number(process.argv[10]),
      }, null, 2));
    ' "$MGMT_DIR" "$branch" "$member" "$language" "$dirty_tracked" "$untracked" "$ahead" "$behind" "$age" "$skills_count"
  else
    echo "hey-mgmt: $MGMT_DIR"
    echo "  branch: $branch | member: ${member:-<unset>} | language: ${language:-<unset>}"
    echo "  git: ahead=$ahead behind=$behind dirty_tracked=$dirty_tracked untracked=$untracked last_fetch_age=${age}s"
    echo "  skills: $skills_count"
  fi
}

cmd_pull() {
  local force=0
  local min_interval=300
  local no_index=0
  local quiet=0

  while [ $# -gt 0 ]; do
    case "$1" in
      --force) force=1 ;;
      --min-interval)
        shift
        [ $# -gt 0 ] || die "--min-interval requires a number"
        min_interval="$1"
        ;;
      --no-index) no_index=1 ;;
      --quiet) quiet=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown pull option: $1" ;;
    esac
    shift
  done

  require_main_branch

  local git_dir fetch_head mtime now age
  git_dir="$(git_mgmt rev-parse --git-dir)"
  case "$git_dir" in
    /*) ;;
    *) git_dir="$MGMT_DIR/$git_dir" ;;
  esac
  fetch_head="$git_dir/FETCH_HEAD"
  mtime="$(file_mtime "$fetch_head")"
  now="$(date +%s)"
  age="$((now - mtime))"

  if [ "$force" -eq 0 ] && [ "$mtime" -gt 0 ] && [ "$age" -lt "$min_interval" ]; then
    if [ "$quiet" -eq 0 ]; then
      echo "mgmt-sync: pull skipped (fetched ${age}s ago < ${min_interval}s; pass --force to override)"
    fi
    return 0
  fi

  local old_head new_head
  old_head="$(git_mgmt rev-parse HEAD)"

  guarded_stash_push
  local pull_flags=()
  if [ "$quiet" -eq 1 ]; then
    pull_flags+=(--quiet)
  fi
  if ! git_mgmt pull --rebase origin main ${pull_flags[@]+"${pull_flags[@]}"}; then
    git_mgmt rebase --abort 2>/dev/null || true
    guarded_stash_pop || true
    die "git pull --rebase origin main failed in $MGMT_DIR (conflict aborted). Resolve manually in $MGMT_DIR."
  fi
  guarded_stash_pop

  new_head="$(git_mgmt rev-parse HEAD)"
  if [ "$new_head" != "$old_head" ] && [ "$no_index" -eq 0 ]; then
    HEY_REPO_ROOT="$MGMT_DIR" "$MGMT_DIR/hey" index build >/dev/null 2>&1 || true
  fi

  if [ "$quiet" -eq 0 ]; then
    if [ "$new_head" = "$old_head" ]; then
      echo "mgmt-sync: up to date ($(git_mgmt rev-parse --short HEAD))"
    else
      echo "mgmt-sync: updated ${old_head:0:7}..${new_head:0:7}"
    fi
  fi
}

normalize_rel_path() {
  local raw="$1"
  local rel=""
  case "$raw" in
    "$MGMT_DIR"/*)
      rel="${raw#"$MGMT_DIR"/}"
      ;;
    "$MGMT_DIR")
      die "cannot pass repo root itself as a path: $raw"
      ;;
    /*)
      die "absolute path is outside mgmt repo ($MGMT_DIR): $raw"
      ;;
    *)
      rel="${raw#./}"
      ;;
  esac

  case "$rel" in
    ""|*../*|..|*/..|*/../*)
      die "invalid relative path: $raw"
      ;;
  esac
  echo "$rel"
}

cmd_push() {
  local msg=""
  local no_pull=0
  local allow_any=0
  local skip_validate=0
  local paths=()

  while [ $# -gt 0 ]; do
    case "$1" in
      --message|-m)
        shift
        [ $# -gt 0 ] || die "--message requires a value"
        msg="$1"
        ;;
      --paths)
        shift
        while [ $# -gt 0 ]; do
          case "$1" in
            --*) break ;;
            *) paths+=("$1"); shift ;;
          esac
        done
        continue
        ;;
      --no-pull) no_pull=1 ;;
      --allow-any) allow_any=1 ;;
      --skip-validate) skip_validate=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown push option: $1" ;;
    esac
    shift
  done

  require_main_branch
  [ -n "$msg" ] || die "--message is required"
  [ "${#paths[@]}" -gt 0 ] || die "--paths requires at least one path"

  local rel_paths=()
  local p rel
  for p in "${paths[@]}"; do
    rel="$(normalize_rel_path "$p")"
    if [ "$rel" = ".env" ] || [[ "$rel" == .env.* ]]; then
      die "refusing to commit env file: $rel"
    fi
    if [ "$allow_any" -eq 0 ]; then
      case "$rel" in
        content/*|workspace/*) ;;
        *) die "path '$rel' is outside content/ and workspace/ (pass --allow-any to override)" ;;
      esac
    fi
    rel_paths+=("$rel")
  done

  if [ "$skip_validate" -eq 0 ]; then
    if ! HEY_REPO_ROOT="$MGMT_DIR" "$MGMT_DIR/hey" validate >/dev/null; then
      echo "mgmt-sync: ./hey validate failed; re-running with output:" >&2
      HEY_REPO_ROOT="$MGMT_DIR" "$MGMT_DIR/hey" validate >&2 || true
      die "aborting push due to validation errors"
    fi
  fi

  local pending
  pending="$(git_mgmt status --porcelain -- "${rel_paths[@]}")"
  if [ -z "$pending" ]; then
    echo "mgmt-sync: no changes in specified paths; nothing to commit or push"
    return 0
  fi

  git_mgmt add -- "${rel_paths[@]}"
  if ! git_mgmt commit --only -m "$msg" -- "${rel_paths[@]}" >/dev/null; then
    die "git commit failed in $MGMT_DIR"
  fi

  local committed_sha
  committed_sha="$(git_mgmt rev-parse --short HEAD)"

  guarded_stash_push
  if [ "$no_pull" -eq 0 ]; then
    if ! git_mgmt pull --rebase origin main --quiet; then
      git_mgmt rebase --abort 2>/dev/null || true
      guarded_stash_pop || true
      die "git pull --rebase origin main failed (conflict aborted). Your commit ($committed_sha) remains on local main; resolve manually in $MGMT_DIR."
    fi
  fi

  if ! git_mgmt push origin main --quiet; then
    if [ "$no_pull" -eq 0 ]; then
      if ! git_mgmt pull --rebase origin main --quiet; then
        git_mgmt rebase --abort 2>/dev/null || true
        guarded_stash_pop || true
        die "retry pull --rebase failed after push rejection. Commit ($committed_sha) remains on local main."
      fi
      if ! git_mgmt push origin main --quiet; then
        guarded_stash_pop || true
        die "git push origin main failed on retry. Commit ($committed_sha) remains on local main."
      fi
    else
      guarded_stash_pop || true
      die "git push origin main failed (--no-pull set). Commit ($committed_sha) remains on local main."
    fi
  fi

  guarded_stash_pop
  local pushed_sha
  pushed_sha="$(git_mgmt rev-parse --short HEAD)"
  echo "mgmt-sync: pushed $pushed_sha to origin/main (${rel_paths[*]})"
}

cmd_run() {
  local force_pull=0
  local no_pull=0
  local min_interval=300

  while [ $# -gt 0 ]; do
    case "$1" in
      --force-pull) force_pull=1; shift ;;
      --no-pull) no_pull=1; shift ;;
      --min-interval)
        shift
        [ $# -gt 0 ] || die "--min-interval requires a value"
        min_interval="$1"
        shift
        ;;
      --) shift; break ;;
      -*) die "unknown run option: $1 (use -- before hey flags if needed)" ;;
      *) break ;;
    esac
  done

  [ $# -gt 0 ] || die "run requires a hey subcommand (e.g. mgmt-sync.sh run stats)"

  if [ "$no_pull" -eq 0 ]; then
    local pull_args=(--quiet --min-interval "$min_interval")
    if [ "$force_pull" -eq 1 ]; then
      pull_args+=(--force)
    fi
    if ! cmd_pull "${pull_args[@]}"; then
      echo "mgmt-sync: warning: auto-pull failed; continuing with local copy" >&2
    fi
  fi

  export HEY_REPO_ROOT="$MGMT_DIR"
  exec "$MGMT_DIR/hey" "$@"
}

cmd_skills() {
  local json=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --json) json=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown skills option: $1" ;;
    esac
    shift
  done

  node -e '
    import("node:fs").then(({ readdirSync, readFileSync, existsSync }) => {
      import("node:path").then(({ resolve }) => {
        const mgmtDir = process.argv[1];
        const jsonMode = process.argv[2] === "1";
        const primarySkills = resolve(mgmtDir, "skills");
        const fallbackSkills = resolve(mgmtDir, ".agents", "skills");
        const skillsDir = existsSync(primarySkills) ? primarySkills : fallbackSkills;
        if (!existsSync(skillsDir)) {
          if (jsonMode) console.log("[]");
          process.exit(0);
        }
        const entries = readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        const items = [];
        for (const e of entries) {
          if (!e.isDirectory() && !e.isSymbolicLink()) continue;
          const p = resolve(skillsDir, e.name, "SKILL.md");
          if (!existsSync(p)) continue;
          const raw = readFileSync(p, "utf8");
          const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
          let desc = "";
          let appliesRaw = "";
          let appliesArr = [];
          if (fm) {
            const d = fm[1].match(/^description:\s*(.+)$/m);
            const a = fm[1].match(/^applies_to:\s*(.+)$/m);
            if (d) desc = d[1].trim().replace(/^["'\'']|["'\'']$/g, "");
            if (a) {
              appliesRaw = a[1].trim();
              if (appliesRaw.startsWith("[") && appliesRaw.endsWith("]")) {
                appliesArr = appliesRaw.slice(1, -1).split(",").map((s) => s.trim().replace(/^["'\'']|["'\'']$/g, "")).filter(Boolean);
              } else if (appliesRaw) {
                appliesArr = [appliesRaw];
              }
            }
          }
          if (jsonMode) {
            items.push({ name: e.name, description: desc, applies_to: appliesArr, path: p });
          } else {
            console.log(`${e.name}${appliesRaw ? " " + appliesRaw : ""}${desc ? " — " + desc : ""}`);
          }
        }
        if (jsonMode) console.log(JSON.stringify(items, null, 2));
      });
    });
  ' "$MGMT_DIR" "$json"
}

main() {
  if [ $# -eq 0 ]; then
    usage
    exit 1
  fi
  local sub="$1"
  shift
  case "$sub" in
    status) cmd_status "$@" ;;
    pull) cmd_pull "$@" ;;
    push) cmd_push "$@" ;;
    run) cmd_run "$@" ;;
    skills) cmd_skills "$@" ;;
    -h|--help|help) usage ;;
    *) die "unknown subcommand: $sub" ;;
  esac
}

main "$@"
