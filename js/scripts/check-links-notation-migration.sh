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
  rm -rf "$scratch"
}
trap restore_inputs EXIT

check_release() {
  local version=$1
  node -e "require('node:assert/strict').equal(require('./js/node_modules/links-notation/package.json').version, process.argv[1])" "$version"
  cargo tree --locked --manifest-path rust/Cargo.toml -i "links-notation@$version"
  node --test --test-concurrency=1 js/tests/translation{,-arrays,-strings}.test.js
  node --test --test-name-pattern='the LiNo grammar CST carries' js/tests/lino-grammar.test.js
  cargo test --manifest-path rust/Cargo.toml --locked --no-fail-fast --test unit -- \
    lino_grammar:: translation_arrays:: translation_strings::
}

# The two releases share their grammar. Exercise each actual implementation.
npm install --prefix "$scratch" --ignore-scripts --no-audit --no-fund links-notation@0.33.0
cmp js/node_modules/links-notation/src/grammar.pegjs "$scratch/node_modules/links-notation/src/grammar.pegjs"
mv js/node_modules/links-notation "$scratch/current"
ln -s "$scratch/node_modules/links-notation" js/node_modules/links-notation
sed -i 's/^links-notation = { version = "0.34.0"/links-notation = { version = "=0.33.0"/' rust/Cargo.toml
cargo update --manifest-path rust/Cargo.toml -p links-notation --precise 0.33.0
check_release 0.33.0
restore_inputs
trap - EXIT
check_release 0.34.0
