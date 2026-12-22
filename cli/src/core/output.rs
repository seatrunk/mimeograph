use crate::engine::ScanMatch;

fn push_formatted(output: &mut String, args: std::fmt::Arguments<'_>) {
    if std::fmt::Write::write_fmt(output, args).is_err() {
        output.clear();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AstDiagnostic {
    pub file: String,
    pub rule_id: String,
    pub message: String,
    pub line: usize,
    pub col: usize,
    pub end_line: usize,
    pub end_col: usize,
    pub text: String,
    pub severity: Severity,
}

impl AstDiagnostic {
    #[must_use]
    pub fn from_scan_match(file: &str, matched: &ScanMatch) -> Self {
        Self {
            file: file.to_owned(),
            rule_id: matched.rule_id.clone(),
            message: matched.message.clone(),
            line: matched.line,
            col: matched.col,
            end_line: matched.end_line,
            end_col: matched.end_col,
            text: matched.text.clone(),
            severity: Severity::Error,
        }
    }
}

fn display_column(line: &str, column: usize) -> usize {
    let char_count = line.chars().count();
    if column <= char_count {
        return column;
    }
    if column <= line.len() {
        return line
            .char_indices()
            .take_while(|(index, _)| *index < column)
            .count();
    }
    column
}

#[must_use]
pub fn format_ast_diagnostic(diagnostic: &AstDiagnostic) -> String {
    let label = match diagnostic.severity {
        Severity::Error => "error",
        Severity::Warning => "warning",
    };
    let line = diagnostic.line + 1;
    let col = diagnostic.col + 1;
    let rule_id = &diagnostic.rule_id;
    let message = &diagnostic.message;
    let file = &diagnostic.file;
    let mut output = format!("{label}[{rule_id}]: {message}\n");
    push_formatted(&mut output, format_args!("  ┌─ {file}:{line}:{col}\n"));
    if !diagnostic.text.is_empty() {
        let first_line = diagnostic.text.split('\n').next().unwrap_or("");
        let start_column = display_column(first_line, diagnostic.col);
        output.push_str("  │\n");
        push_formatted(&mut output, format_args!("{line} │ {first_line}\n"));
        output.push_str("  │ ");
        for _ in 0..start_column {
            output.push(' ');
        }
        let width = if diagnostic.end_line == diagnostic.line {
            let end_column = display_column(first_line, diagnostic.end_col);
            end_column.saturating_sub(start_column).max(1)
        } else {
            first_line
                .chars()
                .count()
                .saturating_sub(start_column)
                .max(1)
        };
        for _ in 0..width {
            output.push('^');
        }
        output.push('\n');
    }
    output
}

#[cfg(test)]
mod tests {
    use super::{AstDiagnostic, Severity, format_ast_diagnostic};

    fn diagnostic(text: &str, col: usize, end_col: usize) -> AstDiagnostic {
        AstDiagnostic {
            file: "src/a.py".to_owned(),
            rule_id: "py-no-comments".to_owned(),
            message: "comment".to_owned(),
            line: 0,
            col,
            end_line: 0,
            end_col,
            text: text.to_owned(),
            severity: Severity::Error,
        }
    }

    #[test]
    fn caret_indent_counts_characters_on_multibyte_lines() {
        let output = format_ast_diagnostic(&diagnostic("café café café x", 18, 19));
        let lines: Vec<&str> = output.lines().collect();
        assert_eq!(lines[1], "  ┌─ src/a.py:1:19");
        assert_eq!(lines[3], "1 │ café café café x");
        let indent = " ".repeat(15);
        assert_eq!(lines[4], format!("  │ {indent}^"));
    }

    #[test]
    fn caret_width_counts_emoji_and_accent_characters() {
        let output = format_ast_diagnostic(&diagnostic("🚀 ação", 0, 6));
        let lines: Vec<&str> = output.lines().collect();
        assert_eq!(lines[3], "1 │ 🚀 ação");
        assert_eq!(lines[4], "  │ ^^^^^^");
    }
}
