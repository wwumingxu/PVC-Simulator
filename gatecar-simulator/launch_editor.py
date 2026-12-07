"""Open the workshop using the simulator's shared environment and local service."""
import subprocess
import sys
from pathlib import Path


if __name__ == '__main__':
    launcher = Path(__file__).with_name('start.py')
    raise SystemExit(subprocess.call([sys.executable, str(launcher), '--editor-home', *sys.argv[1:]]))
