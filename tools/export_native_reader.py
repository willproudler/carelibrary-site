"""Export the current Mac reading components into this Beta checkout."""

from argparse import ArgumentParser
from pathlib import Path
import sys


def main() -> None:
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("desktop_workspace", type=Path, help="CARE desktop source directory")
    options = parser.parse_args()
    sys.path.insert(0, str(options.desktop_workspace.resolve(strict=True)))

    from care_platform.beta_reader_assets import export_native_assets

    site = Path(__file__).resolve().parents[1]
    for name in export_native_assets(site):
        print(name)


if __name__ == "__main__":
    main()
