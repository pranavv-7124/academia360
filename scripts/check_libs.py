"""Checks that every library the app and the model need can actually load on this computer.

Windows Smart App Control (or a company's application control policy) can block
compiled library files even after pip installs them. Each library is imported in
its own process so one blocked file doesn't hide the others.

Prints one line per library: "ok <name>", "blocked <name>" or "missing <name> <error>".
Exit code 0 when everything loads.
"""
import subprocess
import sys

LIBS = ["sqlalchemy", "pydantic_core", "bcrypt", "numpy", "cv2", "PIL", "fitz", "docx", "pandas", "pyarrow",
        "sklearn", "scipy", "rapidfuzz", "torch", "transformers", "datasets", "tokenizers", "matplotlib"]


def check(name: str) -> tuple[str, str]:
    code = f"import {name}" + ("\nimport sqlalchemy.util._collections" if name == "sqlalchemy" else "")
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    if r.returncode == 0:
        return "ok", ""
    err = (r.stderr.strip().splitlines() or [""])[-1]
    if "Application Control" in err or "blocked" in err.lower():
        return "blocked", err
    return "missing", err


def main() -> int:
    bad = 0
    for name in (sys.argv[1:] or LIBS):
        state, err = check(name)
        print(f"{state} {name} {err}".rstrip(), flush=True)
        bad += state != "ok"
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
