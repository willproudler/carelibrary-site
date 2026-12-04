"""Copy the maintained Mac room renderers into the Beta browser bundle."""
from argparse import ArgumentParser
import json
from pathlib import Path
import sys


def export(workspace: Path, native: Path) -> None:
    workspace = workspace.resolve(strict=True)
    sys.path.insert(0, str(workspace))
    from care_platform.source_desk_component import source_desk_controls, source_desk_css, source_desk_js
    from care_platform.run_terminal_component import TERMINAL_CSS, TERMINAL_JS

    from care_platform.run_room_table_component import TABLE_CSS, table_payload

    platform = workspace / 'care_platform'
    lineage = platform / 'lineage_assets'
    modules = [platform / 'writing_editor/library_pane_history.js', *(lineage / name for name in (
        'reader.js', 'axiom-map.js', 'atlas-layout.js', 'atlas-view.js', 'board.js',
    ))]
    outputs = {
        'lineage-board.mjs': '\n'.join(path.read_text(encoding='utf-8') for path in modules),
        'lineage-board.css': '\n'.join((lineage / name).read_text(encoding='utf-8') for name in (
            'board.css', 'reader.css', 'axiom-map.css', 'atlas-view.css',
        )),
        'source-desk.mjs': source_desk_js() + '\nexport const sourceDeskControls = ' + json.dumps(source_desk_controls()) + ';\n',
        'source-desk.css': source_desk_css(),
        'run-terminal.mjs': TERMINAL_JS,
        'run-terminal.css': TERMINAL_CSS,
        'run-ledger.css': TABLE_CSS,
        'empty-run-ledgers.mjs': 'export default ' + json.dumps({
            view: table_payload([], '', view=view, empty_message=message)['html']
            for view, message in [('now', 'No running builds.'), ('needs_you', 'No paused builds.'), ('finished', 'No completed builds.')]
        }) + ';\n',
    }
    for name, contents in outputs.items():
        (native / name).write_text(contents, encoding='utf-8')


if __name__ == '__main__':
    cli = ArgumentParser(description=__doc__)
    cli.add_argument('desktop_workspace', type=Path)
    export(cli.parse_args().desktop_workspace, Path(__file__).resolve().parents[1] / 'native')
