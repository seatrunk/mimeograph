from app.features.example_b import describe_double


def check_equal(actual: str, expected: str) -> None:
    if actual != expected:
        message = f"expected {expected!r}, got {actual!r}"
        raise AssertionError(message)


def test_describe_double_uses_the_public_feature_entry_point() -> None:
    check_equal(describe_double(3), "result double=6")
