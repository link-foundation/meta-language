#!/usr/bin/env bash
# Called after both package roots have their new versions and before Git commit.
set -euo pipefail
cd "$(dirname "$0")/../.."
npm --prefix js ci --ignore-scripts
node js/scripts/external-grammar-cache.mjs \
  --asset parity/grammars/links-notation-0.22.0.pegjs \
  --asset parity/grammars/links-notation-0.34.0.pegjs --materialize
node experiments/grammar-outcome-network/native-transport/diagnostic-order/generate.mjs --write
node js/scripts/generate-ci-integration-source-history.mjs
node js/scripts/generate-dependency-workflow-source-history.mjs
npm --prefix js run acceptance:issue-195:refresh
node js/scripts/check-issue-195-acceptance.mjs --scope-baseline HEAD

# Refuse an unqualified release before either registry can receive it.
node --test --test-name-pattern='shared JavaScript dependencies accept|assertion corrections execute|native diagnostic fixture authenticates' \
  js/tests/grammar-native-outcome-runner-experiment.test.js \
  js/tests/issue-195-evidence-assertion-corrections.test.js \
  js/tests/issue-195-evidence-automated-translation-pause.test.js
git add -- parity/fixtures/grammar-selection-diagnostic-order.lino \
  parity/self-translation/ci-integration-source-history.lino \
  parity/self-translation/dependency-workflow-source-history.lino \
  js/scripts/ci-integration-source-history.mjs \
  js/scripts/dependency-workflow-source-history.mjs \
  parity/issue-195-requirements.lino
