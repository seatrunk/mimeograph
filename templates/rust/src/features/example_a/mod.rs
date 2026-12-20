use crate::features::example_b::double_label;

#[must_use]
pub fn describe_double(value: i32) -> String {
    let label = double_label(value);
    format!("result {label}")
}
