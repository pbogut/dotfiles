#!/usr/bin/env python3

import os
import sys
from pathlib import Path


def resolve_cli(cache_home):
    packages = cache_home / "opencode/npm/@slkiser/opencode-quota@latest"
    candidates = [
        path
        for path in packages.glob(
            "*/node_modules/@slkiser/opencode-quota/dist/bin/opencode-quota.js"
        )
        if path.parents[5].name.isdecimal() and path.is_file()
    ]
    if not candidates:
        raise FileNotFoundError(f"No installed quota CLI in {packages}")
    return max(candidates, key=lambda path: int(path.parents[5].name))


if __name__ == "__main__":
    cache_home = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    try:
        cli = resolve_cli(cache_home)
        os.execvp("node", ["node", str(cli), *sys.argv[1:]])
    except OSError as error:
        print(f"Herdr quota: {error}", file=sys.stderr)
        sys.exit(1)
