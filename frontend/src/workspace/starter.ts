const STARTER = `"""Generate and display a Fibonacci sequence."""

from typing import Iterator


def fibonacci(limit: int) -> Iterator[int]:
    """Yield the first limit Fibonacci numbers."""
    first, second = 0, 1
    for _ in range(limit):
        yield first
        first, second = second, first + second


def main() -> None:
    count = 10
    numbers = list(fibonacci(count))

    print(f"Fibonacci sequence ({count} terms):")
    print(", ".join(str(number) for number in numbers))


if __name__ == "__main__":
    main()
`

export const INITIAL_FILES = {
  'src/main.py': STARTER,
  'src/utils.py': 'def clamp(value: int, minimum: int, maximum: int) -> int:\n    """Keep a value within an inclusive range."""\n    return max(minimum, min(value, maximum))\n',
  'tests/__init__.py': '# Test package for unittest discovery.\n',
  'tests/test_main.py': 'import unittest\n\nfrom src.main import fibonacci\n\n\nclass FibonacciTests(unittest.TestCase):\n    def test_first_six_terms(self):\n        self.assertEqual(list(fibonacci(6)), [0, 1, 1, 2, 3, 5])\n\n    def test_zero_terms(self):\n        self.assertEqual(list(fibonacci(0)), [])\n\n\nif __name__ == "__main__":\n    unittest.main()\n',
  'README.md': '# Fibonacci Lab\n\nGenerate and test a Fibonacci sequence in the browser.\n\n- Ask the agent to run src/main.py.\n- Ask the agent to run tests/test_main.py to execute the unit tests.\n',
  'config.json': '{\n  "name": "fibonacci-lab",\n  "runtime": "python",\n  "entry": "src/main.py"\n}\n',
}
