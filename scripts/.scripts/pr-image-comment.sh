#!/usr/bin/env bash
# pr-image-comment.sh -- post local images as a comment on a GitHub PR.
#
# The GitHub API cannot attach an image to a comment, and a public host
# (Vercel Blob, a gist) exposes internal details to anyone with the URL. So
# the images go to a `<user>/pr-assets` branch in the PR's own repo, and the
# comment links them with `blob/<sha>/...?raw=true`: they render for anyone
# with repo access and nobody else. The branch has no shared history with
# main and only ever gets plain pushes.
#
# Usage:
#   pr-image-comment.sh <pr> <image>... [--body <text> | --body-file <file>]
#                       [--repo owner/name] [--dry-run]
#
#   Run inside the repo, or pass --repo. Images land at pr-<n>/<basename>.
#   The body goes above the images. Prints the comment URL.
set -euo pipefail

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit "${1:-0}"; }

pr="" repo="" body="" dry=0
images=()
while (($#)); do
  case "$1" in
    --repo) repo="$2"; shift 2 ;;
    --body) body="$2"; shift 2 ;;
    --body-file) body="$(cat "$2")"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage 0 ;;
    *) if [[ -z "$pr" ]]; then pr="$1"; else images+=("$1"); fi; shift ;;
  esac
done
[[ "$pr" =~ ^[0-9]+$ && ${#images[@]} -gt 0 ]] || usage 1
for img in "${images[@]}"; do
  [[ -f "$img" ]] || { echo "[ERROR] no such file: $img" >&2; exit 1; }
done

repo="${repo:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
user="$(gh api user -q .login)"
branch="$user/pr-assets"
url="https://github.com/$repo.git"

if ((dry)); then
  echo "[INFO] would push ${#images[@]} image(s) to $repo:$branch under pr-$pr/ and comment on #$pr"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if git ls-remote --exit-code --heads "$url" "$branch" >/dev/null 2>&1; then
  git clone -q --depth 1 --single-branch -b "$branch" "$url" "$work"
else
  git -C "$work" init -q
  git -C "$work" checkout -q --orphan "$branch"
  git -C "$work" remote add origin "$url"
fi

paths=()
mkdir -p "$work/pr-$pr"
for img in "${images[@]}"; do
  dest="pr-$pr/$(basename "$img")"
  cp "$img" "$work/$dest"
  paths+=("$dest")
done
git -C "$work" add -A
git -C "$work" commit -qm "chore: add review images for #$pr"
git -C "$work" push -q origin "HEAD:refs/heads/$branch"
sha="$(git -C "$work" rev-parse HEAD)"

comment="$body"
for p in "${paths[@]}"; do
  comment+=$'\n\n'"![$(basename "$p")](https://github.com/$repo/blob/$sha/$p?raw=true)"
done
printf '%s\n' "$comment" | gh pr comment "$pr" --repo "$repo" --body-file -
