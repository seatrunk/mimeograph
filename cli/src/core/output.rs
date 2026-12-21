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
        output.push_str("  │\n");
        push_formatted(&mut output, format_args!("{line} │ {first_line}\n"));
        output.push_str("  │ ");
        for _ in 0..diagnostic.col {
            output.push(' ');
        }
        let width = if diagnostic.end_line == diagnostic.line {
            diagnostic.end_col.saturating_sub(diagnostic.col).max(1)
        } else {
            first_line
                .chars()
                .count()
                .saturating_sub(diagnostic.col)
                .max(1)
        };
        for _ in 0..width {
            output.push('^');
        }
        output.push('\n');
    }
    output
}
