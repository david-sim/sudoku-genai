"""sudoku-genai BFF — session token cryptography (T-003).

AES-256-GCM encryption of Supabase OAuth tokens / PKCE code verifiers at rest
in ``app_private.bff_sessions`` / ``app_private.oauth_states``
(docs/ARCHITECTURE.md §5.1; TECHNICAL_SPEC.md §16.10.3.1; REQ-083).

Guarantees implemented here:

* AES-256-GCM with a fresh 96-bit nonce per encryption (NIST SP 800-38D).
* Associated Authenticated Data (AAD) binds every ciphertext to its database
  row (``id_hash``) and token type, so ciphertexts cannot be moved between
  rows or columns without detection (§16.10.3.1).
* Self-describing ciphertext blobs embed the encryption ``key_id`` so a key
  can be rotated (deploy new key beside the old, re-encrypt active rows, then
  retire the old key).
* Fail-closed: malformed input, unknown key ids, tampering or wrong AAD raise
  :class:`TokenCryptoError`; nothing ever decrypts to partial/attacker data.
* Helper routines for the opaque S1 session id (32 CSPRNG bytes, base64url)
  and its SHA-256 hash, and the per-session CSRF token — the DB stores only
  hashes (§16.10.3.1, REQ-083).

This module performs no I/O: it never reads environment variables or files.
Key material comes from :mod:`api.lib.config`.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
from dataclasses import dataclass
from typing import Mapping

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

# --- approved parameters (§16.10.3.1 / §16.10.8) --------------------------------

KEY_BYTES = 32          # AES-256
NONCE_BYTES = 12        # 96-bit GCM nonce
GCM_TAG_BYTES = 16
BLOB_VERSION = 1
# Domain separator so blobs can never be confused with other AES-GCM users.
_AAD_DOMAIN = b"sudoku-genai.bff.token.v1"

# Token types whose ciphertexts are AAD-bound. Adding a type is a design change.
TOKEN_TYPES = frozenset({"access_token", "refresh_token", "code_verifier"})


class TokenCryptoError(Exception):
    """Fail-closed crypto error. Never carries plaintext/token material."""


# --- key handling ----------------------------------------------------------------


def generate_key_b64() -> str:
    """Generate new 32-byte key material, base64-encoded (operator tooling)."""
    return base64.b64encode(secrets.token_bytes(KEY_BYTES)).decode("ascii")


def parse_key_b64(value: str, *, field: str = "key") -> bytes:
    """Strictly decode a base64 32-byte key. Raises TokenCryptoError otherwise."""
    if not isinstance(value, str):
        raise TokenCryptoError(f"{field}: must be a string")
    candidate = value.strip()
    if not candidate:
        raise TokenCryptoError(f"{field}: empty")
    try:
        raw = base64.b64decode(candidate, validate=True)
    except Exception as exc:  # binascii.Error etc. — never echo the value
        raise TokenCryptoError(f"{field}: not valid base64") from exc
    if len(raw) != KEY_BYTES:
        raise TokenCryptoError(f"{field}: must decode to exactly {KEY_BYTES} bytes")
    return raw


# --- S1 opaque identifiers (REQ-083) ----------------------------------------------


def new_opaque_token() -> str:
    """32 CSPRNG bytes, base64url (no padding) — ≥256-bit opaque value.

    Used for the ``__Host-session`` id and the CSRF token. Callers must store
    ONLY ``sha256_hex(value)`` server-side and send the value once (cookie /
    authenticated session-bootstrap response).
    """
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")


def sha256_hex(value: str) -> str:
    """Lowercase hex SHA-256 — the ``id_hash`` / ``csrf_token_hash`` form."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def hmac_sha256_hex(key: bytes, message: str) -> str:
    """Keyed hash for rate-limit bucket keys (IP hashes). Raw IPs never stored."""
    import hmac  # local import keeps the module surface small

    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).hexdigest()


# --- AAD binding -------------------------------------------------------------------


def aad_for(*, row_hash: str, token_type: str) -> bytes:
    """AAD binding a ciphertext to its row (id_hash/state_hash) and token type.

    ``row_hash`` is the SHA-256 hex stored as the primary key; a ciphertext
    copied to another row or another column fails to decrypt (§16.10.3.1).
    """
    if not isinstance(row_hash, str) or not row_hash:
        raise TokenCryptoError("row_hash required for AAD binding")
    if token_type not in TOKEN_TYPES:
        raise TokenCryptoError(f"unknown token_type {token_type!r}")
    return b"|".join((_AAD_DOMAIN, row_hash.encode("ascii"), token_type.encode("ascii")))


# --- blob format --------------------------------------------------------------------
#
#   byte 0        : version (0x01)
#   byte 1        : key_id byte length n (1..255)
#   bytes 2..2+n  : key_id (utf-8)
#   next 12 bytes : GCM nonce
#   remainder     : ciphertext || 16-byte GCM tag
#
# Stored in ``bytea`` columns; the ``*_key_id`` text columns duplicate the
# embedded id so the batch re-encryption job can SELECT without decrypting.

_MIN_BLOB = 1 + 1 + 1 + NONCE_BYTES + GCM_TAG_BYTES


@dataclass(frozen=True)
class EncryptedBlob:
    key_id: str
    nonce: bytes
    ciphertext: bytes  # includes the 16-byte GCM tag

    def to_bytes(self) -> bytes:
        kid = self.key_id.encode("utf-8")
        if not 1 <= len(kid) <= 255:
            raise TokenCryptoError("key_id too long")
        return bytes((BLOB_VERSION, len(kid))) + kid + self.nonce + self.ciphertext


def _parse_blob(blob: bytes) -> EncryptedBlob:
    if not isinstance(blob, (bytes, bytearray)):
        raise TokenCryptoError("blob must be bytes")
    data = bytes(blob)
    if len(data) < _MIN_BLOB:
        raise TokenCryptoError("blob truncated")
    version = data[0]
    if version != BLOB_VERSION:
        raise TokenCryptoError(f"unsupported blob version {version}")
    kid_len = data[1]
    if kid_len == 0 or 2 + kid_len + NONCE_BYTES + GCM_TAG_BYTES > len(data):
        raise TokenCryptoError("blob malformed")
    try:
        key_id = data[2 : 2 + kid_len].decode("utf-8")
    except UnicodeDecodeError as exc:
        raise TokenCryptoError("blob key_id not utf-8") from exc
    nonce = data[2 + kid_len : 2 + kid_len + NONCE_BYTES]
    ciphertext = data[2 + kid_len + NONCE_BYTES :]
    return EncryptedBlob(key_id=key_id, nonce=nonce, ciphertext=ciphertext)


# --- cipher --------------------------------------------------------------------------


class TokenCipher:
    """AES-256-GCM token cipher with multi-key (rotation) support.

    ``keys`` maps ``key_id -> 32-byte key``. ``current_key_id`` is used for
    new encryptions; previously issued blobs decrypt as long as their key id
    remains present (rotation window, §16.10.3.1).
    """

    def __init__(self, keys: Mapping[str, bytes], current_key_id: str) -> None:
        if not keys:
            raise TokenCryptoError("at least one key is required")
        if current_key_id not in keys:
            raise TokenCryptoError("current_key_id missing from key ring")
        normalized: dict[str, bytes] = {}
        for kid, material in keys.items():
            if not isinstance(kid, str) or not 1 <= len(kid) <= 64:
                raise TokenCryptoError("key_id must be 1..64 chars")
            if not isinstance(material, (bytes, bytearray)):
                raise TokenCryptoError(f"key {kid}: material must be bytes")
            if len(material) != KEY_BYTES:
                raise TokenCryptoError(f"key {kid}: must be exactly {KEY_BYTES} bytes")
            normalized[kid] = bytes(material)
        self._keys = normalized
        self._current_key_id = current_key_id

    @property
    def current_key_id(self) -> str:
        return self._current_key_id

    def encrypt(self, plaintext: str | bytes, *, aad: bytes) -> bytes:
        """Encrypt and return the self-describing blob bytes for bytea storage."""
        if isinstance(plaintext, str):
            data = plaintext.encode("utf-8")
        elif isinstance(plaintext, (bytes, bytearray)):
            data = bytes(plaintext)
        else:
            raise TokenCryptoError("plaintext must be str or bytes")
        if not data:
            raise TokenCryptoError("refusing to encrypt empty token")
        if not aad:
            raise TokenCryptoError("aad required (row + token-type binding)")
        key = self._keys.get(self._current_key_id)
        if key is None:  # defensive; __init__ checks
            raise TokenCryptoError("current key unavailable")
        nonce = secrets.token_bytes(NONCE_BYTES)
        ciphertext = AESGCM(key).encrypt(nonce, data, aad)
        blob = EncryptedBlob(
            key_id=self._current_key_id, nonce=nonce, ciphertext=ciphertext
        )
        return blob.to_bytes()

    def decrypt(self, blob: bytes, *, aad: bytes) -> str:
        """Decrypt a blob. Fail-closed: any tampering/wrong AAD/unknown key raises."""
        parsed = _parse_blob(blob)
        key = self._keys.get(parsed.key_id)
        if key is None:
            raise TokenCryptoError("unknown encryption key id (retired?)")
        try:
            data = AESGCM(key).decrypt(parsed.nonce, parsed.ciphertext, aad)
        except InvalidTag as exc:
            raise TokenCryptoError("authentication tag mismatch") from exc
        except Exception as exc:
            raise TokenCryptoError("decryption failed") from exc
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError as err:
            raise TokenCryptoError("plaintext not utf-8") from err
