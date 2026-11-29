"""Helpers for explicitly retained, user-owned sensitive payloads.

Do not expose these functions through an API route until lawful basis, consent,
retention, and per-request access rules for the feature have been approved.
"""

from __future__ import annotations

import os
from datetime import datetime
from uuid import UUID, uuid4

from database import db_session
from security_local import (
    EncryptedPayload,
    LocalEnvelopeCrypto,
    LocalOSKeyringProvider,
    provision_local_data_key,
)

ALLOWED_KINDS = {
    "user_note",
    "accessibility_accommodation",
    "therapist_note",
    "saved_transcript",
}


def save_private_record(
    *,
    owner_user_id: UUID,
    record_kind: str,
    value: dict,
    expires_at: str | None,
    crypto: LocalEnvelopeCrypto | None = None,
) -> str:
    """Encrypt then store one payload owned by the specified local user."""
    if record_kind not in ALLOWED_KINDS:
        raise ValueError("Unsupported private record kind")
    if record_kind == "saved_transcript" and expires_at is None:
        raise ValueError("Saved transcripts require an explicit expiry")
    if expires_at is not None:
        # Require a parseable timestamp so retention jobs can safely compare it.
        datetime.fromisoformat(expires_at.replace("Z", "+00:00"))

    record_id = uuid4()
    payload = (crypto or LocalEnvelopeCrypto()).encrypt_json(
        owner_user_id=owner_user_id,
        record_id=record_id,
        record_kind=record_kind,
        value=value,
    )
    with db_session() as connection:
        connection.execute(
            "INSERT INTO encrypted_private_records(id, owner_user_id, record_kind, algorithm, key_version, "
            "nonce, ciphertext, aad_version, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (str(record_id), str(owner_user_id), record_kind, payload.algorithm, payload.key_version,
             payload.nonce, payload.ciphertext, payload.aad_version, expires_at),
        )
    return str(record_id)


def load_private_record(
    *,
    requesting_user_id: UUID,
    record_id: UUID,
    crypto: LocalEnvelopeCrypto | None = None,
) -> dict:
    """Decrypt only a record owned by the requesting user; no implicit therapist access."""
    with db_session() as connection:
        row = connection.execute(
            "SELECT owner_user_id, record_kind, algorithm, key_version, nonce, ciphertext, aad_version "
            "FROM encrypted_private_records WHERE id = ? AND owner_user_id = ? "
            "AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            (str(record_id), str(requesting_user_id)),
        ).fetchone()
    if row is None:
        raise LookupError("Private record not found")
    payload = EncryptedPayload(
        algorithm=row["algorithm"],
        key_version=row["key_version"],
        nonce=bytes(row["nonce"]),
        ciphertext=bytes(row["ciphertext"]),
        aad_version=row["aad_version"],
    )
    return (crypto or LocalEnvelopeCrypto()).decrypt_json(
        owner_user_id=requesting_user_id,
        record_id=record_id,
        record_kind=row["record_kind"],
        payload=payload,
    )


def delete_expired_private_records() -> int:
    """Remove expired ciphertext rows; call from a local maintenance task."""
    with db_session() as connection:
        cursor = connection.execute(
            "DELETE FROM encrypted_private_records WHERE expires_at IS NOT NULL "
            "AND expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
        )
        return cursor.rowcount


def rotate_data_key(new_version: str) -> int:
    """Re-encrypt all local private rows under a newly provisioned version.

    Stop the API and make a protected backup before running. The old key is kept
    in the OS vault so older backups remain recoverable; retire it only after
    backup expiry and restore checks are complete.
    """
    current_version = os.environ.get("EKPATHON_DATA_KEY_VERSION", "local-v1")
    if new_version == current_version:
        raise ValueError("Choose a new, different key version for rotation")
    provision_local_data_key(new_version)
    new_crypto = LocalEnvelopeCrypto(LocalOSKeyringProvider(new_version))
    with db_session() as connection:
        rows = connection.execute(
            "SELECT id, owner_user_id, record_kind, algorithm, key_version, nonce, ciphertext, aad_version "
            "FROM encrypted_private_records ORDER BY id"
        ).fetchall()
        for row in rows:
            owner_id = UUID(row["owner_user_id"])
            record_id = UUID(row["id"])
            old_payload = EncryptedPayload(
                algorithm=row["algorithm"], key_version=row["key_version"],
                nonce=bytes(row["nonce"]), ciphertext=bytes(row["ciphertext"]),
                aad_version=row["aad_version"],
            )
            old_crypto = LocalEnvelopeCrypto(LocalOSKeyringProvider(row["key_version"]))
            clear = old_crypto.decrypt_json(
                owner_user_id=owner_id, record_id=record_id,
                record_kind=row["record_kind"], payload=old_payload,
            )
            new_payload = new_crypto.encrypt_json(
                owner_user_id=owner_id, record_id=record_id,
                record_kind=row["record_kind"], value=clear,
            )
            # Verify the new ciphertext before replacing the old row.
            if new_crypto.decrypt_json(
                owner_user_id=owner_id, record_id=record_id,
                record_kind=row["record_kind"], payload=new_payload,
            ) != clear:
                raise RuntimeError("Key rotation verification failed")
            connection.execute(
                "UPDATE encrypted_private_records SET algorithm = ?, key_version = ?, nonce = ?, "
                "ciphertext = ?, aad_version = ? WHERE id = ?",
                (new_payload.algorithm, new_payload.key_version, new_payload.nonce,
                 new_payload.ciphertext, new_payload.aad_version, row["id"]),
            )
    return len(rows)
