mod core;

#[must_use]
pub fn double_label(value: i32) -> String {
    core::label("Double", value * 2)
}
