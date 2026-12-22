use std::collections::BTreeSet;
use std::fs;

use ast_grep_core::AstGrep;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_language::SupportLang;
use regex::Regex;

use crate::core::error::CoreError;
use crate::packs::PackContext;

use super::support::{sort_texts, source_files, walk_script_files, without_symlinks};

pub(super) fn find(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    let files = source_files(ctx);
    if let Some(filtered) = &files
        && filtered.is_empty()
    {
        return Ok(Vec::new());
    }
    let targets = match files {
        Some(filtered) => without_symlinks(&ctx.root, &ctx.source_root, &filtered)?,
        None => walk_script_files(&ctx.root, "")?,
    };
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let first_letter = Regex::new(r"\p{L}").map_err(|error| CoreError::new(error.to_string()))?;
    let mut found: BTreeSet<String> = BTreeSet::new();
    for file in &targets {
        let source = fs::read_to_string(ctx.root.join(file))
            .map_err(|error| CoreError::new(error.to_string()))?;
        let document = StrDoc::<SupportLang>::try_new(source.as_str(), SupportLang::Tsx)
            .map_err(|message| CoreError::new(format!("failed to parse document: {message}")))?;
        let root = AstGrep::doc(document);
        let has_suppression = root.root().dfs().any(|node| {
            let kind = node.kind();
            if !matches!(kind.as_ref(), "comment" | "html_comment" | "hash_bang_line") {
                return false;
            }
            let text = node.text();
            is_suppression_comment(&text, &first_letter)
        });
        if has_suppression {
            found.insert(file.clone());
        }
    }
    let mut result: Vec<String> = found.into_iter().collect();
    sort_texts(&mut result);
    Ok(result)
}

fn is_suppression_comment(text: &str, first_letter: &Regex) -> bool {
    match first_letter.find(text) {
        Some(found) => text[found.start()..].starts_with("ast-grep-ignore"),
        None => false,
    }
}
