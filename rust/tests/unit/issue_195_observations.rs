//! Shared writer of issue #195 execution records.
//!
//! The evidence runner (`js/scripts/run-issue-195-evidence.mjs`) sets
//! `ISSUE_195_OBSERVATION_FILE` and `ISSUE_195_COMMIT`, runs the suites, and
//! accepts a requirement cell only when every declared assertion has a passed
//! record for every fixture. Tests call [`record`] after their assertions
//! hold, so a failing test never produces a record. Mirrors
//! `js/tests/support/issue-195-observations.js`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use meta_language::structured_data_records::structured_data_record_to_lino;
use sha2::{Digest, Sha256};

/// The shared four-language corpus: semantics, transformations, renames,
/// translations, shared concepts, and parity.
pub const FOUR_LANGUAGE_FIXTURE: &str = "parity/fixtures/four-language-conformance.json";
// Suites adopt these as their requirement cells gain evidence.
#[allow(dead_code)]
/// External conformance, generative, and native-validation evidence.
pub const EVIDENCE_FIXTURE: &str = "parity/fixtures/issue-195-evidence.json";
/// The pinned upstream corpora, real projects and native CLI trees of the
/// four-language conformance suite.
pub const CONFORMANCE_FIXTURE: &str = "parity/fixtures/issue-195-conformance/manifest.json";
/// The seeded property, fuzz, metamorphic and edit-sequence cases of the
/// generative suite, with native CLI trees and kept reproducers.
pub const GENERATIVE_FIXTURE: &str = "parity/fixtures/issue-195-generative/manifest.json";
/// The grammar importer corpus.
pub const GRAMMAR_IMPORTER_FIXTURE: &str = "parity/fixtures/grammar-importers.json";
/// The Links Notation compatibility matrix: releases, features and upstream
/// regressions.
pub const LINO_MATRIX_FIXTURE: &str = "parity/fixtures/lino-compatibility-matrix.json";

struct Journal {
    digests: HashMap<&'static str, String>,
    recorded: HashSet<(String, String, String)>,
}

fn journal() -> &'static Mutex<Journal> {
    static JOURNAL: OnceLock<Mutex<Journal>> = OnceLock::new();
    JOURNAL.get_or_init(|| {
        Mutex::new(Journal {
            digests: HashMap::new(),
            recorded: HashSet::new(),
        })
    })
}

/// Mirrors `slug` in `js/scripts/issue-195-requirements.mjs` for the ASCII
/// names the requirement catalog uses.
#[must_use]
pub fn slug(value: &str) -> String {
    let normalized = value
        .to_ascii_lowercase()
        .replace('+', "-plus")
        .replace('#', "-sharp");
    let mut slug = String::new();
    for character in normalized.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            slug.push(character);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.trim_matches('-').to_owned()
}

fn fixture_digest(journal: &mut Journal, fixture_file: &'static str) -> String {
    journal
        .digests
        .entry(fixture_file)
        .or_insert_with(|| {
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join(fixture_file);
            let path = super::project_data::resolve_project_data_path(path)
                .expect("observation fixture storage resolves");
            let bytes = fs::read(&path)
                .unwrap_or_else(|error| panic!("{} is readable: {error}", path.display()));
            Sha256::digest(bytes)
                .iter()
                .fold(String::with_capacity(64), |mut hex, byte| {
                    use std::fmt::Write as _;
                    let _ = write!(hex, "{byte:02x}");
                    hex
                })
        })
        .clone()
}

/// One verification cell: the records it produces are
/// `${requirement_id}-rust-${suffix}` × `assertions` for `fixture_id`.
pub struct Observation<'a> {
    pub requirement_id: &'a str,
    pub suffix: &'a str,
    pub fixture_id: &'a str,
    pub fixture_file: &'static str,
    pub assertions: &'a [&'a str],
    pub test_name: &'a str,
}

/// Records that the observation's assertions passed. Repeated records of the
/// same cell are written once, because the runner rejects duplicates.
pub fn record(observation: &Observation<'_>) {
    let Some(path) = std::env::var_os("ISSUE_195_OBSERVATION_FILE") else {
        return;
    };
    let commit = std::env::var("ISSUE_195_COMMIT").expect("observation commit");
    write_observation(Path::new(&path), &commit, observation);
}

/// Also retain selected observations in the regular native test job's artifacts.
pub(super) fn record_in_native_test_artifacts(observation: &Observation<'_>) {
    if std::env::var_os("ISSUE_195_OBSERVATION_FILE").is_some() {
        record(observation);
        return;
    }
    if std::env::var("GITHUB_ACTIONS").as_deref() != Ok("true")
        || std::env::var("META_LANGUAGE_SHARD_PROFILE").as_deref() != Ok("test")
    {
        return;
    }
    static EXECUTED_COMMIT: OnceLock<String> = OnceLock::new();
    let workspace = PathBuf::from(std::env::var_os("GITHUB_WORKSPACE").expect("CI workspace"));
    let commit = EXECUTED_COMMIT.get_or_init(|| {
        let output = Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(&workspace)
            .output()
            .expect("resolve the executed checkout");
        assert!(output.status.success(), "resolve the executed checkout");
        let commit = String::from_utf8(output.stdout).expect("Git commit is UTF-8");
        let commit = commit.trim();
        assert_eq!(std::env::var("GITHUB_SHA").as_deref(), Ok(commit));
        commit.to_owned()
    });
    let directory = workspace.join("issue-195-artifacts/source-native-observations");
    fs::create_dir_all(&directory).expect("create the native observations directory");
    write_observation(&directory.join("link-structure.lino"), commit, observation);
}

fn write_observation(path: &Path, commit: &str, observation: &Observation<'_>) {
    let test_id =
        format!("{}-rust-{}", observation.requirement_id, observation.suffix).to_ascii_lowercase();
    let lines = {
        let mut journal = journal().lock().expect("observation journal lock");
        let fixture_digest = fixture_digest(&mut journal, observation.fixture_file);
        let mut lines = String::new();
        for assertion_id in observation.assertions {
            let key = (
                test_id.clone(),
                (*assertion_id).to_owned(),
                observation.fixture_id.to_owned(),
            );
            if !journal.recorded.insert(key) {
                continue;
            }
            let record = serde_json::json!({
                "testId": test_id,
                "assertionId": assertion_id,
                "fixtureId": observation.fixture_id,
                "fixtureDigest": fixture_digest,
                "runtime": "rust",
                "commit": commit,
                "outcome": "passed",
                "testName": observation.test_name,
            });
            lines.push_str(
                &structured_data_record_to_lino(&record)
                    .expect("observation Links record serializes"),
            );
        }
        drop(journal);
        lines
    };
    if lines.is_empty() {
        return;
    }
    // One `write` call, so records of the concurrently running JavaScript and
    // Rust suites never interleave within a line.
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .expect("observation file opens");
    let written = file
        .write(lines.as_bytes())
        .expect("observation records write");
    assert_eq!(written, lines.len(), "observation records write at once");
}
