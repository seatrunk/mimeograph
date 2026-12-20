#[test]
fn app_run_matches_the_example_output() -> Result<(), core::str::Utf8Error> {
    let expected = core::str::from_utf8(b"result double=42\n")?;
    let output = app::run();
    let rendered = format!("{output}\n");
    assert_eq!(rendered.as_str(), expected);
    Ok(())
}
