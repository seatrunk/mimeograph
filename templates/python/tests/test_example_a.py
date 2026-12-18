from app.features.example_a import double


def check_equal(actual: str, expected: str) -> None:
    if actual != expected:
        message = f"expected {expected!r}, got {actual!r}"
        raise AssertionError(message)


def test_double_doubles_the_value() -> None:
    check_equal(double(4), "double=8")
