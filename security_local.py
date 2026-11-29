"""Offline-only authentication and field encryption for the EKPAthon pilot.

Nothing in this module calls Apple, Google, a cloud KMS, or a remote service.
Local password verifiers and the AES data key live in the operating system's
credential vault, not SQLite. Sensitive payloads are encrypted before storage.
"""

from __future__ import annotations

import base64
import json
import os
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

import keyring
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from filelock import FileLock


AUTH_SERVICE = "ekpathon.local.auth"
DATA_KEY_SERVICE = "ekpathon.local.data-key"

# Argon2id: 64 MiB, 3 passes, 2 lanes. Re-tune only after benchmarking target devices.
_password_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=2,
    hash_len=32,
    salt_len=16,
    type=Type.ID,
)
# Used for unknown handles so login response timing does not reveal account existence.
_dummy_verifier = _password_hasher.hash(os.urandom(32).hex())


class LocalAuthError(ValueError):
    """Generic authentication error; callers should not reveal which input failed."""


def _secure_local_keyring() -> None:
    """Fail closed if Python keyring resolves to a plaintext or null backend."""
    backend = keyring.get_keyring()
    module = type(backend).__module__
    allowed = (
        "keyring.backends.Windows",
        "keyring.backends.macOS",
        "keyring.backends.SecretService",
        "keyring.backends.kwallet",
    )
    if not any(module.startswith(prefix) for prefix in allowed):
        raise RuntimeError(
            "No supported OS credential vault is available. Configure Windows Credential Locker, "
            "macOS Keychain, Secret Service, or KDE Wallet; the app will not fall back to plaintext."
        )


def validate_password(password: str) -> None:
    if not isinstance(password, str) or len(password) < 12:
        raise ValueError("Use a passphrase with at least 12 characters")
    if len(password.encode("utf-8")) > 1024:
        raise ValueError("Passphrase is too long")


class LocalCredentialStore:
    """Stores Argon2id verifiers in the local OS vault, indexed by credential_ref."""

    def __init__(self) -> None:
        _secure_local_keyring()

    def set_password(self, credential_ref: str, password: str) -> None:
        validate_password(password)
        verifier = _password_hasher.hash(password)
        try:
            keyring.set_password(AUTH_SERVICE, credential_ref, verifier)
        except keyring.errors.KeyringError as exc:
            raise RuntimeError("The OS credential vault is unavailable") from exc

    def verify_password(self, credential_ref: str, password: str) -> bool:
        """Return False for a missing/incorrect credential without leaking details."""
        try:
            verifier = keyring.get_password(AUTH_SERVICE, credential_ref)
            if verifier is None:
                _password_hasher.verify(_dummy_verifier, password)
                return False
            valid = _password_hasher.verify(verifier, password)
            if valid and _password_hasher.check_needs_rehash(verifier):
                keyring.set_password(AUTH_SERVICE, credential_ref, _password_hasher.hash(password))
            return bool(valid)
        except (VerifyMismatchError, VerificationError, InvalidHashError, ValueError):
            return False
        except keyring.errors.KeyringError as exc:
            raise RuntimeError("The OS credential vault is unavailable") from exc

    @staticmethod
    def verify_dummy_password(password: str) -> None:
        """Spend normal Argon2id work for unknown or disabled login names."""
        try:
            _password_hasher.verify(_dummy_verifier, password)
        except (VerifyMismatchError, VerificationError, InvalidHashError, ValueError):
            pass

    def delete(self, credential_ref: str) -> None:
        try:
            keyring.delete_password(AUTH_SERVICE, credential_ref)
        except keyring.errors.KeyringError:
            pass


class KeyProvider(Protocol):
    def current_key_version(self) -> str: ...

    def get_data_key(self, key_version: str) -> bytes: ...


class LocalOSKeyringProvider:
    """Reads a pre-provisioned key from the current OS user's protected credential vault."""

    def __init__(self, current_version: str = "local-v1") -> None:
        _secure_local_keyring()
        if not current_version or len(current_version) > 40:
            raise ValueError("Invalid key version")
        self._current_version = current_version
        try:
            if keyring.get_password(DATA_KEY_SERVICE, current_version) is None:
                raise RuntimeError(
                    f"Encryption key {current_version!r} is missing. Provision it explicitly before use."
                )
        except keyring.errors.KeyringError as exc:
            raise RuntimeError("The OS credential vault is unavailable") from exc

    def current_key_version(self) -> str:
        return self._current_version

    def get_data_key(self, key_version: str) -> bytes:
        encoded = keyring.get_password(DATA_KEY_SERVICE, key_version)
        if encoded is None:
            raise RuntimeError(f"Encryption key version {key_version!r} is not available in the OS vault")
        key = base64.b64decode(encoded, validate=True)
        if len(key) != 32:
            raise RuntimeError("OS vault contains an invalid AES-256 key")
        return key


def provision_local_data_key(current_version: str = "local-v1") -> bool:
    """Explicitly create a key version once; never recreate a key used by existing ciphertext."""
    _secure_local_keyring()
    if not current_version or len(current_version) > 40:
        raise ValueError("Invalid key version")
    from database import data_directory, db_session, initialize_database

    initialize_database()
    lock_path = data_directory() / ".ekpathon-key-provision.lock"
    with FileLock(str(lock_path), timeout=30):
        if keyring.get_password(DATA_KEY_SERVICE, current_version) is not None:
            return False
        with db_session() as connection:
            if connection.execute(
                "SELECT 1 FROM encrypted_private_records WHERE key_version = ? LIMIT 1",
                (current_version,),
            ).fetchone():
                raise RuntimeError("This key version is referenced by existing ciphertext; refusing to replace it")
        keyring.set_password(
            DATA_KEY_SERVICE,
            current_version,
            base64.b64encode(os.urandom(32)).decode("ascii"),
        )
    return True


@dataclass(frozen=True)
class EncryptedPayload:
    algorithm: str
    key_version: str
    nonce: bytes
    ciphertext: bytes
    aad_version: int = 1


class LocalEnvelopeCrypto:
    """AES-256-GCM with random nonces and owner/record-bound associated data."""

    algorithm = "AES-256-GCM"

    def __init__(self, key_provider: KeyProvider | None = None) -> None:
        version = os.environ.get("EKPATHON_DATA_KEY_VERSION", "local-v1")
        self._keys = key_provider or LocalOSKeyringProvider(version)

    @staticmethod
    def _aad(owner_user_id: UUID, record_id: UUID, record_kind: str, version: int) -> bytes:
        aad = {
            "aad_version": version,
            "owner_user_id": str(owner_user_id),
            "record_id": str(record_id),
            "record_kind": record_kind,
        }
        return json.dumps(aad, sort_keys=True, separators=(",", ":")).encode("utf-8")

    def encrypt_json(
        self,
        *,
        owner_user_id: UUID,
        record_id: UUID,
        record_kind: str,
        value: dict,
    ) -> EncryptedPayload:
        version = self._keys.current_key_version()
        key = self._keys.get_data_key(version)
        if len(key) != 32:
            raise RuntimeError("Key provider must return a 32-byte AES-256 key")
        nonce = os.urandom(12)
        plaintext = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        aad = self._aad(owner_user_id, record_id, record_kind, 1)
        ciphertext = AESGCM(key).encrypt(nonce, plaintext, aad)
        return EncryptedPayload(self.algorithm, version, nonce, ciphertext, 1)

    def decrypt_json(
        self,
        *,
        owner_user_id: UUID,
        record_id: UUID,
        record_kind: str,
        payload: EncryptedPayload,
    ) -> dict:
        if payload.algorithm != self.algorithm or payload.aad_version != 1:
            raise ValueError("Unsupported encryption format")
        key = self._keys.get_data_key(payload.key_version)
        aad = self._aad(owner_user_id, record_id, record_kind, payload.aad_version)
        plaintext = AESGCM(key).decrypt(payload.nonce, payload.ciphertext, aad)
        result = json.loads(plaintext.decode("utf-8"))
        if not isinstance(result, dict):
            raise ValueError("Private payload must be a JSON object")
        return result


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Local EKPAthon OS-vault key management")
    subparsers = parser.add_subparsers(dest="command", required=True)
    init_parser = subparsers.add_parser("init-key", help="Create a local encryption key once")
    init_parser.add_argument("--version", default="local-v1")
    rotate_parser = subparsers.add_parser("rotate-key", help="Re-encrypt local private rows to a new key version")
    rotate_parser.add_argument("version", help="New unique version label, e.g. local-v2")
    args = parser.parse_args()
    if args.command == "init-key":
        created = provision_local_data_key(args.version)
        print("Created local key version." if created else "That key version already exists; left unchanged.")
    elif args.command == "rotate-key":
        from private_records import rotate_data_key

        print(f"Re-encrypted {rotate_data_key(args.version)} private record(s).")
