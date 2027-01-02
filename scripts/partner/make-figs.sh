#!/usr/bin/env bash
# 重生成《业务 01 · 产品定位》的八张 SVG 插图。
#
# 图的来源是 scripts/partner/figs/*.json（archify 原生草图），
# 产物是 images/partner/*.svg，源稿里用 ![图注](figs/NN-xxx.svg) 引用。
#
# 三步：archify finalize 出 HTML → export-svg 导出 → make-archify-figs.cjs 加工
# （剥内嵌字体、主题色换成陶土色、给连线补一层流动动画）。
#
# 用法：bash scripts/partner/make-figs.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

ARCHIFY="${ARCHIFY_BIN:-/Users/lian/.claude/skills/archify/bin}"
FIGS="scripts/partner/figs"
WORK=".archify/partner"

mkdir -p "$WORK" images/partner

# 候选文件 → 产物文件名
PAIRS=(
  "01-layers.tree.json:01-layers"
  "02-mainchain.workflow.json:02-mainchain"
  "03-pilot-forms.tree.json:03-pilot-forms"
  "04-partner-model.tree.json:04-partner-model"
  "05-exec-modes.workflow.json:05-exec-modes"
  "06-governance.tree.json:06-governance"
  "07-rollout.workflow.json:07-rollout"
  "08-value-loop.workflow.json:08-value-loop"
)

for pair in "${PAIRS[@]}"; do
  src="${pair%%:*}"
  name="${pair##*:}"
  type="${src%.json}"
  type="${type##*.}"
  html="$WORK/$name.html"
  raw="$WORK/$name.raw.svg"

  rm -f "$html" "$raw" "$WORK/$name".*.json
  node "$ARCHIFY/archify.mjs" finalize "$type" "$FIGS/$src" "$html" --quality showcase --json >/dev/null
  node "$ARCHIFY/export-svg.mjs" "$html" "$raw" light >/dev/null
  node scripts/partner/make-archify-figs.cjs "$raw" "$name"
done

echo "八张插图已写入 images/partner/"
