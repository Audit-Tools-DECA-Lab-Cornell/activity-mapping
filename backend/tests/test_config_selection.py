from pathlib import Path
from types import SimpleNamespace

import pytest

from fieldmaps_api import config


@pytest.mark.parametrize(
    ("variables", "expected"),
    [
        ({"DECAMARK_CONFIG": "config.render.json"}, "config.render.json"),
        ({"AM_CONFIG": "config.render.json"}, "config.render.json"),
        (
            {"DECAMARK_CONFIG": "config.render.json", "AM_CONFIG": "config.local.json"},
            "config.render.json",
        ),
        (
            {"DECAMARK_CONFIG": " \t ", "AM_CONFIG": " config.render.json "},
            "config.render.json",
        ),
        ({}, "config.local.json"),
    ],
)
def test_config_selection_preserves_the_deployed_key(
    monkeypatch: pytest.MonkeyPatch, variables: dict[str, str], expected: str
) -> None:
    """Run the config selector with synthetic settings and no process environment access."""
    monkeypatch.setattr(config, "os", SimpleNamespace(environ=variables))

    assert config.configured_path() == Path(expected)
