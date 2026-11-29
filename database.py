"""Local SQLite setup for the EKPAthon backend. No remote DB connections."""

from __future__ import annotations

import os
import sqlite3
import ctypes
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


def data_directory() -> Path:
    override = os.environ.get("EKPATHON_DATA_DIR")
    if override:
        if os.name == "nt" and (override.startswith("\\\\") or override.startswith("//")):
            raise ValueError("EKPATHON_DATA_DIR must be on a local disk, not a network share")
        target = Path(override).expanduser().resolve()
        if os.name == "nt":
            drive, _ = os.path.splitdrive(str(target))
            if drive and ctypes.windll.kernel32.GetDriveTypeW(drive + "\\") == 4:  # DRIVE_REMOTE
                raise ValueError("EKPATHON_DATA_DIR must be on a local disk, not a mapped network drive")
        return target
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
        return base / "EKPAthon"
    return Path.home() / ".local" / "share" / "ekpathon"


def database_path() -> Path:
    return data_directory() / "ekpathon.sqlite3"


def _validated_path(path: str | Path | None = None) -> Path:
    """Reject remote paths for both default and explicitly supplied DB locations."""
    target = Path(path).expanduser() if path is not None else database_path()
    if os.name == "nt":
        raw = str(target)
        if raw.startswith(("\\\\", "//")):
            raise ValueError("SQLite database must be on a local disk, not a network share")
        resolved = target.resolve()
        drive, _ = os.path.splitdrive(str(resolved))
        if drive and ctypes.windll.kernel32.GetDriveTypeW(drive + "\\") == 4:  # DRIVE_REMOTE
            raise ValueError("SQLite database must be on a local disk, not a mapped network drive")
        return resolved
    return target.resolve()


def connect_db(path: str | Path | None = None) -> sqlite3.Connection:
    """Open a local database file with foreign keys and conservative durability."""
    target = _validated_path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(target, timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    connection.execute("PRAGMA journal_mode = WAL")
    connection.execute("PRAGMA synchronous = FULL")
    connection.execute("PRAGMA secure_delete = ON")
    if os.name != "nt":
        try:
            target.chmod(0o600)
            target.parent.chmod(0o700)
        except OSError:
            connection.close()
            raise
    return connection


@contextmanager
def db_session(path: str | Path | None = None) -> Iterator[sqlite3.Connection]:
    """Commit or roll back and always close a local SQLite connection."""
    connection = connect_db(path)
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database(path: str | Path | None = None) -> Path:
    """Apply the starter schema once. Existing tables are preserved by IF NOT EXISTS."""
    schema_path = Path(__file__).with_name("schema_sqlite.sql")
    if not schema_path.is_file():
        raise FileNotFoundError(f"SQLite schema not found: {schema_path}")
    target = _validated_path(path)
    with db_session(target) as connection:
        connection.executescript(schema_path.read_text(encoding="utf-8"))
    return target.resolve()
