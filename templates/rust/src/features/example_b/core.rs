use crate::shared::text::normalize;

#[must_use]
pub fn label(name: &str, value: i32) -> String {
    format!("{}={value}", normalize(name))
}
