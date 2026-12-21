use std::collections::BTreeSet;

use super::baseline::{Counts, compare_text, count_of};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    Strict {
        file: String,
        rule: String,
        count: u64,
    },
    New {
        file: String,
        rule: String,
        count: u64,
        allowed: u64,
    },
    Stale {
        file: String,
        rule: String,
        count: u64,
        allowed: u64,
    },
}

impl Problem {
    #[must_use]
    pub fn file(&self) -> &str {
        match self {
            Self::Strict { file, .. } | Self::New { file, .. } | Self::Stale { file, .. } => file,
        }
    }

    #[must_use]
    pub fn is_stale(&self) -> bool {
        matches!(self, Self::Stale { .. })
    }
}

#[must_use]
pub fn evaluate(current: &Counts, baseline: &Counts, changed: &BTreeSet<String>) -> Vec<Problem> {
    let mut problems = Vec::new();
    let mut files: Vec<String> = current.keys().chain(baseline.keys()).cloned().collect();
    files.sort_by(|left, right| compare_text(left, right));
    files.dedup();
    for file in files {
        let mut rules: Vec<String> = current
            .get(&file)
            .into_iter()
            .flat_map(|map| map.keys())
            .chain(baseline.get(&file).into_iter().flat_map(|map| map.keys()))
            .cloned()
            .collect();
        rules.sort_by(|left, right| compare_text(left, right));
        rules.dedup();
        for rule in rules {
            let count = count_of(current, &file, &rule);
            let allowed = count_of(baseline, &file, &rule);
            if changed.contains(&file) && count > 0 {
                problems.push(Problem::Strict {
                    file: file.clone(),
                    rule,
                    count,
                });
            } else if count > allowed {
                problems.push(Problem::New {
                    file: file.clone(),
                    rule,
                    count,
                    allowed,
                });
            } else if count < allowed {
                problems.push(Problem::Stale {
                    file: file.clone(),
                    rule,
                    count,
                    allowed,
                });
            }
        }
    }
    problems
}
