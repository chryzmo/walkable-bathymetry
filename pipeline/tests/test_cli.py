import pytest

from walkable_bathymetry.cli import main


def test_help_exits_cleanly() -> None:
    with pytest.raises(SystemExit) as exc:
        main(["--help"])
    assert exc.value.code == 0


def test_stub_commands_report_not_implemented(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["inspect", "somewhere"]) == 2
    assert "not implemented" in capsys.readouterr().err


def test_build_requires_location() -> None:
    with pytest.raises(SystemExit) as exc:
        main(["build", "--name", "x"])
    assert exc.value.code == 2
