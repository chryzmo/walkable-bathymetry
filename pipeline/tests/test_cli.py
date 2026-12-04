import json
from pathlib import Path

import pytest

from walkable_bathymetry import synthetic
from walkable_bathymetry.bundle import validate_bundle, write_bundle
from walkable_bathymetry.cli import main


@pytest.fixture
def arenas(tmp_path: Path) -> Path:
    root = tmp_path / "arenas"
    write_bundle(synthetic.synthetic_bundle(), root / synthetic.NAME)
    return root


def test_help_exits_cleanly() -> None:
    with pytest.raises(SystemExit) as exc:
        main(["--help"])
    assert exc.value.code == 0


def test_build_requires_location() -> None:
    with pytest.raises(SystemExit) as exc:
        main(["build", "--name", "x"])
    assert exc.value.code == 2


def test_build_rejects_half_a_manual_tide(capsys: pytest.CaptureFixture[str]) -> None:
    code = main(["build", "--lat", "41", "--lon", "-71", "--name", "x", "--tide-mllw", "-0.5"])
    assert code == 1
    assert "together" in capsys.readouterr().err


def test_inspect(arenas: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["inspect", str(arenas / synthetic.NAME)]) == 0
    out = capsys.readouterr().out
    assert "Synthetic test arena" in out
    assert "500 px x 2 m = 1000 m square" in out
    assert "measured" in out


def test_inspect_invalid_bundle(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["inspect", str(tmp_path)]) == 1
    assert "manifest.json" in capsys.readouterr().err


def test_preview_writes_valid_png(arenas: Path) -> None:
    arena = arenas / synthetic.NAME
    assert main(["preview", str(arena)]) == 0
    assert (arena / "preview.png").is_file()
    assert validate_bundle(arena) == []


def test_index_skips_dev_arenas_by_default(arenas: Path) -> None:
    assert main(["index", str(arenas)]) == 0
    assert json.loads((arenas / "index.json").read_text()) == {"arenas": []}


def test_index_include_dev_with_preview(arenas: Path) -> None:
    main(["preview", str(arenas / synthetic.NAME)])
    assert main(["index", str(arenas), "--include-dev"]) == 0
    index = json.loads((arenas / "index.json").read_text())
    assert index == {
        "arenas": [
            {
                "name": "_synthetic",
                "title": "Synthetic test arena",
                "path": "_synthetic",
                "preview": "_synthetic/preview.png",
            }
        ]
    }


def test_index_fails_on_invalid_bundle(arenas: Path, capsys: pytest.CaptureFixture[str]) -> None:
    broken = arenas / "broken"
    broken.mkdir()
    (broken / "manifest.json").write_text("{}")
    assert main(["index", str(arenas)]) == 1
    assert "broken" in capsys.readouterr().err
