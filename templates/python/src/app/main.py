import sys

from app.features.example_b import describe_double


def main() -> None:
    sys.stdout.write(f"{describe_double(21)}\n")


if __name__ == "__main__":
    main()
