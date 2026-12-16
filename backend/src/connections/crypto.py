"""Credential encryption using Fernet / MultiFernet (ADR-0003)."""

import os

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from src.connections.config import ConnectionsConfig

_KEY_GEN_CMD = (
    'python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"'
)


def _read_raw_key() -> str | None:
    # Check os.environ first so runtime/test overrides take effect immediately; fall back to .env.
    env_val = os.environ.get("DMG_SECRET_KEY")
    if env_val is not None:
        return env_val
    return ConnectionsConfig().DMG_SECRET_KEY


def build_fernet(raw_key: str | None = None) -> MultiFernet:
    """Parse ``DMG_SECRET_KEY`` (comma-separated for MultiFernet rotation) and return a cipher."""
    value = _read_raw_key() if raw_key is None else raw_key
    keys = [k.strip() for k in (value or "").split(",") if k.strip()]
    if not keys:
        raise RuntimeError(
            "DMG_SECRET_KEY is not set. Set DMG_SECRET_KEY in your environment or .env file "
            f"(generate one with: {_KEY_GEN_CMD})."
        )
    fernets: list[Fernet] = []
    for k in keys:
        try:
            fernets.append(Fernet(k.encode("ascii")))
        except (ValueError, TypeError, UnicodeEncodeError) as exc:
            raise RuntimeError(
                "DMG_SECRET_KEY contains an invalid Fernet key. "
                f"Generate a valid key with: {_KEY_GEN_CMD}."
            ) from exc
    return MultiFernet(fernets)


def validate_secret_key() -> None:
    """Fail fast at API startup if ``DMG_SECRET_KEY`` is missing or invalid."""
    build_fernet()


def encrypt_secret(plaintext: str) -> str:
    """Encrypt a credential with the primary Fernet key."""
    return build_fernet().encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(ciphertext: str) -> str:
    """Decrypt a stored credential using any configured MultiFernet key."""
    try:
        return build_fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise RuntimeError(
            "Failed to decrypt stored credential with the configured DMG_SECRET_KEY."
        ) from exc


def redact_secrets(text: str, *secrets: str | None) -> str:
    """Replace any non-empty secret values in ``text`` with ``[REDACTED]``."""
    out = text
    for secret in secrets:
        if secret:
            out = out.replace(secret, "[REDACTED]")
    return out
