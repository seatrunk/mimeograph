pub mod features;
pub mod shared;

#[must_use]
pub fn run() -> String {
    let sample = 21;
    crate::features::example_a::describe_double(sample)
}
