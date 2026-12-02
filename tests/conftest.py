"""Keep every default database resolution inside a test-owned directory."""

from pathlib import Path
from collections.abc import Iterator

import pytest


@pytest.fixture(autouse=True)
def isolated_data_directory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Never read or change a developer's installed database during tests."""
    monkeypatch.setenv("DELIVERY_LENS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DELIVERY_LENS_STUDIO_DATABASE", raising=False)
    monkeypatch.delenv("DELIVERY_LENS_SIMULATOR_DATABASE", raising=False)
    monkeypatch.delenv("DELIVERY_LENS_SIMULATOR_URL", raising=False)
    yield
