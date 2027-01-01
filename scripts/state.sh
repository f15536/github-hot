#!/usr/bin/env bash
# 歷史資料放在 data 分支，而且永遠只有一個 commit，repo 才不會越長越大。GitHub Actions 專用。
#   scripts/state.sh load   把 data 分支的內容放進 state/
#   scripts/state.sh save   把 state/ 存回 data 分支
set -euo pipefail
cd "$(dirname "$0")/.."

branch=refs/heads/data
gitdir=$(git rev-parse --absolute-git-dir)
base=$gitdir/state-base # 記下載入時的版本，存回去時確認中間沒有別人改過

case "${1:-}" in
load)
  if [ -e state ]; then echo 'state/ 已經存在，不覆蓋' >&2; exit 1; fi
  code=0
  git ls-remote --exit-code origin "$branch" > /dev/null || code=$?
  if [ "$code" -eq 0 ]; then
    git fetch --quiet --depth=1 origin "$branch"
    git rev-parse FETCH_HEAD > "$base"
    mkdir state
    git -c core.autocrlf=false archive FETCH_HEAD | tar -x -C state
  elif [ "$code" -eq 2 ]; then
    echo '還沒有 data 分支，這是第一次執行'
    : > "$base"
    mkdir state
  else
    # 連不上不等於沒有資料。當成第一次執行的話，會把 30 天的歷史蓋掉。
    echo '讀不到 data 分支，先停下來' >&2
    exit 1
  fi
  ;;
save)
  export GIT_INDEX_FILE=$gitdir/state-index
  export GIT_AUTHOR_NAME='github-actions[bot]' GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
  export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  git read-tree --empty
  git --git-dir="$gitdir" --work-tree=state -c core.autocrlf=false add --all
  commit=$(git commit-tree "$(git write-tree)" -m "資料 $(date -u +%F)")
  git push --quiet --force-with-lease="$branch:$(cat "$base")" origin "$commit:$branch"
  echo "$commit" > "$base"
  ;;
*)
  echo '用法：scripts/state.sh load 或 save' >&2
  exit 1
  ;;
esac
