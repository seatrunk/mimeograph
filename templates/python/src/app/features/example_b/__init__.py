from app.features.example_a import double


def describe_double(value: int) -> str:
    return f"result {double(value)}"
