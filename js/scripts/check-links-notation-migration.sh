#!/usr/bin/env bash
# Run only on a disposable Linux CI checkout with the parity dependencies installed.
set -euo pipefail
cd "$(dirname "$0")/../.."
test "${CI:-}" = true
unset ISSUE_195_OBSERVATION_FILE
scratch=$(mktemp -d)
cp rust/Cargo.{toml,lock} "$scratch/"
restore_inputs() {
  cp "$scratch"/Cargo.{toml,lock} rust/
  if test -d "$scratch/current"; then
    if test -L js/node_modules/links-notation; then unlink js/node_modules/links-notation; fi
    mv "$scratch/current" js/node_modules/links-notation
  fi
}
trap 'restore_inputs; rm -rf "$scratch"' EXIT

check_release() {
  local version=$1
  node -e "require('node:assert/strict').equal(require('./js/node_modules/links-notation/package.json').version, process.argv[1])" "$version"
  cargo tree --locked --manifest-path rust/Cargo.toml -i "links-notation@$version"
  node --test --test-concurrency=1 js/tests/translation{,-arrays,-strings}.test.js
  node --test --test-name-pattern='the LiNo grammar CST carries' js/tests/lino-grammar.test.js
  local modules=(lino_grammar translation_rules translation_arrays translation_string_predicates
    translation_string_maps translation_string_length translation_string_trim_semantics)
  local module log
  log="$scratch/results-$version"
  cargo test --manifest-path rust/Cargo.toml --locked --no-fail-fast --test unit -- \
    "${modules[@]/%/::}" --format pretty | tee "$log"
  for module in "${modules[@]}"; do
    grep -Eq "^test ${module}::.* \.\.\. ok$" "$log"
  done
}

# Exercise every historical implementation and the installed release.
for previous in 0.33.0 0.34.0 0.35.0 0.35.1; do
  npm install --prefix "$scratch" --ignore-scripts --no-audit --no-fund "links-notation@$previous"
  cmp js/node_modules/links-notation/src/grammar.pegjs "$scratch/node_modules/links-notation/src/grammar.pegjs"
  mv js/node_modules/links-notation "$scratch/current"
  ln -s "$scratch/node_modules/links-notation" js/node_modules/links-notation
  sed -i 's/^links-notation = { version = "0\.36\.0"/links-notation = { version = "='"$previous"'"/' rust/Cargo.toml
  cargo update --manifest-path rust/Cargo.toml -p links-notation --precise "$previous"
  check_release "$previous"
  restore_inputs
done
trap 'rm -rf "$scratch"' EXIT
check_release 0.36.0
